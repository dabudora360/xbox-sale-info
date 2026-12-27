#!/usr/bin/env python3
"""既存タイトルの追加実績を自動検知するローテーション再チェック。

背景（2026-12-17 Halo: Campaign Evolved 漏れ）:
  トップアップの実績一覧取得は「ach-lists.json 未収録」分だけが対象で、
  収録済みタイトルに後から追加された実績は誰も再取得していなかった。
  本スクリプトは現行機タイトル（titleId単位、約12,000件）を
  優先度＋最終確認日の古い順にローテーションで再取得し、
  件数/G/名前の変化を検知してマスターへ反映する。

使い方（トップアップジョブから1日1回想定）:
  env -u no_proxy -u NO_PROXY ~/workspace/xboxlive_api/venv/bin/python \
    scripts/ach-recheck.py --batch 600 \
    --priority-pids ~/workspace/xbox_sale/ta_auto/priority_pids.json

  --batch          1回に確認する titleId 数（既定600。全件一巡は約20日）
  --priority-pids  セール中/GP等の pid 配列JSON。該当 titleId を毎回先頭で確認
                   （優先分が batch を超える場合は古い順に batch 件まで）
  --only-pids      指定 pid の titleId だけ確認（検証用、カンマ区切り）
  --dry-run        マスター/state を書き換えず、変化の有無だけ表示
  --prerelease-max 発売前先行検知で1回に試行する候補上限（既定10。
                   0で無制限＝保留キュー全件＋新規候補全件を試行し、
                   当日試行済み分も再試行する）
  --prerelease-interval
                   先行検知の候補試行間隔（秒、既定2.0。外部検索への負荷抑制）

出力:
  - マスター ach-lists.json を直接更新（変化があった titleId の全SKU）
  - state: hidden_files/ach-recheck/state.json（tid -> 最終確認日）
  - 結果: hidden_files/ach-recheck/last-run.json
      {date, checked, changedPids, addedRecords:[{pid,date,ach:[名前]}],
       newRecords:[...], addonUpdates:{pid:{b,bg,kind,tier}}}
    公開側は changedPids を split-ach.mjs --only で分割公開し、
    addedRecords を ach-changes.json へ、addonUpdates を ach-addon.json へ
    マージする（トップアップジョブ手順）。

API負荷: 1 titleId = JP 1コール（変化時のみ EN 追加1コール）。
  並行4・429で即停止（その日は終了、state は確認済み分まで保存）。
  実績数だけの軽量エンドポイントは公式APIに無いため一覧取得が最小単位。
  2026-12-17 の一括取得では1日11,873コールで429なしだった実績がある。
新規カタログ登録時の分類（2026-12-27孝太指示）:
  catalog-universe 差分で見つけた未収録タイトルは、登録前に
  `--classify-new-catalog newcomers.json`（[{pid,release,n}]）で分類すること。
  - backfill（発売日が古い／発売日なしで実績が既にある）: マスターへ登録だけ。
    newTitles（新着実績）へは絶対に入れない。初見＝新作ではない
    （2026-12-25 Colt Canyon 等10本を誤って新着記録した再発防止）。
  - store-new-unknown（発売日なし・実績0件）: ach-meta.json の
    storeNewUnknown へ {pid, fs:検知日} を追加し、ストア新着に発売日不明で出す
    （BioShockリメイク型）。発売日登録・実績出現で自動的に外れる。
  - upcoming/new（発売予定・直近発売）: 実績があれば newTitles 候補。
発売日なし新規登録の自動検知（2026-12-27孝太指示「もう起きないように」）:
  定例実行の前段で catalog_newcomer_scan が毎回走る。候補源は
  DynamicChannel.newgames（JP/US）と Google News RSS の Xbox Wire wishlist
  発表記事→ストア検索。master未収録＋titleIdあり＋購入/予約不可＋発売日が
  未定/未来/直近45日以内＋実績0件なら、空リストで master へ登録し
  ach-meta.json の storeNewUnknown へ自動追加する（手動登録不要）。
  実績あり・発売日が古い・購入可能な旧作は backfill として登録も新着記録も
  せず、hidden_files/ach-recheck/catalog-seen.json に記録して再試行しない。
  --catalog-only でこの検知だけ、--no-catalog-scan で無効化（検証用）。

トークンコスト: スクリプト実行のみでほぼゼロ。変化があった日だけ
  公開作業（ブラウザアップロード）にエージェントが関与する。
"""
import argparse
import asyncio
import datetime
import html as html_mod
import json
import os
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from urllib.parse import parse_qs, urlparse

os.environ.pop("no_proxy", None)
os.environ.pop("NO_PROXY", None)

import httpx
from xbox.webapi.api.client import XboxLiveClient
from xbox.webapi.api.language import DefaultXboxLiveLanguages
from xbox.webapi.authentication.manager import AuthenticationManager
from xbox.webapi.authentication.models import OAuth2TokenResponse
from xbox.webapi.common.signed_session import SignedSession
from xbox.webapi.scripts import CLIENT_ID, CLIENT_SECRET, REDIRECT_URI

XUID = "2533274803200596"
HOME = os.path.expanduser("~")
MASTER = os.path.join(HOME, "workspace/your_files/github-pages-kit/ach-lists.json")
TOKENS = os.path.join(HOME, "workspace/xboxlive_api/tokens.json")
STATE_DIR = os.path.join(
    HOME, "workspace/goals/xbox-sale-information-page/hidden_files/ach-recheck")
STATE = os.path.join(STATE_DIR, "state.json")
RESULT = os.path.join(STATE_DIR, "last-run.json")
QUEUE = os.path.join(STATE_DIR, "prerelease-queue.json")
META = os.path.join(HOME, "workspace/your_files/github-pages-kit/ach-meta.json")


def icon_token(a):
    for asset in a.get("mediaAssets") or []:
        if asset.get("type") != "Icon":
            continue
        token = parse_qs(urlparse(asset.get("url") or "").query).get("url", [""])[0]
        if token:
            return token
    return ""


async def fetch_list(client, url, tid, sem, lang="ja-JP"):
    async with sem:
        lst, token = [], None
        while True:
            params = {"titleId": tid, "maxItems": 1000}
            if token:
                params["continuationToken"] = token
            resp = await client.session.get(
                url, params=params,
                headers={"x-xbl-contract-version": "2", "Accept-Language": lang})
            if resp.status_code == 429:
                raise RuntimeError("HTTP 429")
            resp.raise_for_status()
            data = resp.json()
            for a in data.get("achievements", []):
                g = 0
                for r in a.get("rewards") or []:
                    if r.get("type") == "Gamerscore":
                        g = int(r.get("value") or 0)
                lst.append([a.get("name") or "", g,
                            a.get("description") or a.get("lockedDescription") or "",
                            icon_token(a), 1 if a.get("isSecret") else 0])
            token = (data.get("pagingInfo") or {}).get("continuationToken")
            if not token:
                return lst


def resolve(master, entry, depth=0):
    if not entry or depth > 5:
        return []
    if isinstance(entry.get("list"), list):
        return entry["list"]
    if entry.get("ref"):
        return resolve(master, master.get(entry["ref"]), depth + 1)
    return []


def addon_update(old_list, new_list):
    """追加検知時の確定区分。旧リストが本体（累計ちょうど1000G等）なら確定。"""
    if not old_list or len(new_list) <= len(old_list):
        return None
    bg = sum(a[1] for a in old_list)
    # 旧分が新リストの先頭と名前一致する場合のみ境界確定とする
    if [a[0] for a in new_list[:len(old_list)]] != [a[0] for a in old_list]:
        return None
    return {"b": len(old_list), "bg": bg, "kind": "confirmed", "tier": "A"}


# --- 発売前タイトルの実績リスト先行公開検知（2026-12-17 GRASS: The Game） ---
# XCT.live はSPA＋推測API 404、サイトマップは463件のみで検知源に使えないため、
# 既存ニュース収集と同じ Google News RSS（XboxAchievements/TrueAchievements）の
# 「○○ Achievements」記事を候補とし、titleId は XCT ゲームページ
# （xct.live/game/<titleId>/<slug>）を検索エンジン経由で特定する。
# 特定できない候補は保留キューに残し翌日再試行する（既定1日最大10件、
# --prerelease-max 0 で無制限に全件試行できる）。

def norm_title(t):
    t = unicodedata.normalize("NFKC", t or "").lower()
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def http_get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(2000000).decode("utf-8", "ignore")


def prerelease_candidates():
    """ニュースRSSから「○○ Achievements」候補 {title: {n,g,source}} を抽出。"""
    out = {}
    for q, label in [("site:xboxachievements.com", "XboxAchievements"),
                     ("site:trueachievements.com", "TrueAchievements")]:
        url = ("https://news.google.com/rss/search?q=" + urllib.parse.quote(q)
               + "&hl=en-US&gl=US&ceid=US:en")
        try:
            rss = http_get(url)
        except Exception as e:  # noqa: BLE001
            print("prerelease rss failed", label, type(e).__name__, flush=True)
            continue
        for item in re.findall(r"<item>([\s\S]*?)</item>", rss):
            m = re.search(r"<title>([\s\S]*?)</title>", item)
            if not m:
                continue
            title = html_mod.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip()
            title = re.sub(r"\s+-\s+[^-]+$", "", title)  # 末尾の媒体名を除去
            mm = re.match(r"^(.+?)\s+Achievements(?:\s+List)?$", title)
            if not mm:
                continue
            game = mm.group(1).strip()
            if re.search(r"\b(dlc|update|expansion|season pass)\b", game, re.I):
                continue
            desc = html_mod.unescape(re.sub(r"<[^>]+>", " ", item))
            cm = re.search(r"(\d+)\s+achievements?\s+worth\s+([\d,]+)", desc, re.I)
            cand = out.setdefault(game, {"n": None, "g": None, "source": label})
            if cm:
                cand["n"] = int(cm.group(1))
                cand["g"] = int(cm.group(2).replace(",", ""))
        time.sleep(2)
    return out


_SITEMAP_CACHE = None  # 全件試行時に候補ごとの再取得を避ける


def resolve_title_id(game):
    """検索エンジン経由で XCT ゲームページから titleId を特定。取れなければ None。"""
    global _SITEMAP_CACHE
    slug = re.sub(r"[^a-z0-9]+", "-", norm_title(game)).strip("-")
    try:  # XCT サイトマップ（463件のみだが一致すれば確実）
        if _SITEMAP_CACHE is None:
            _SITEMAP_CACHE = http_get("https://xct.live/sitemap-games-1.xml")
        m = re.search(r"xct\.live/game/(\d+)/" + re.escape(slug) + r"(?:<|/)",
                      _SITEMAP_CACHE)
        if m:
            return m.group(1)
    except Exception:  # noqa: BLE001
        _SITEMAP_CACHE = ""  # 失敗時はこの実行中は再取得しない
    q = urllib.parse.quote(f'site:xct.live/game "{game}"')
    for url in (f"https://www.bing.com/search?q={q}",
                f"https://html.duckduckgo.com/html/?q={q}"):
        try:
            body = http_get(url, timeout=15)
        except Exception:  # noqa: BLE001
            continue
        body = urllib.parse.unquote(body)
        for tid, found_slug in re.findall(r"xct\.live/game/(\d+)/([a-z0-9-]+)", body):
            if found_slug == slug or slug in found_slug or found_slug in slug:
                return tid
        time.sleep(2)
    return None


# --- ストアカタログ経由の解決（2026-12-20 Panzer Dragoon Zwei: Remake 漏れ） ---
# XCT/検索だけでは、ストア登録済みでも XCT 未掲載の発売前タイトルを解決できない。
# xbox.com 検索ページ埋め込みの SEARCH_GAMES 商品ID列 → DisplayCatalog（JP/US）で
# タイトル正規化一致（完全一致のみ）した商品の AlternateIds XboxTitleId を取る。
# 実績未取得でも発売日が未来なら実pid＋空リスト＋ach-meta で先行登録し、
# 実績チェック「ストア新着」（発売日>今日、0件表示可）に出す。

def _title_variants(game):
    base = re.sub(r"\s*\([^)]*\)\s*$", "", game or "").strip()
    out = []
    for t in (game, base, re.sub(r"\s+xbox$", "", base, flags=re.I)):
        n = norm_title(t)
        if n and n not in out:
            out.append(n)
    return out


def _store_search_pids(game):
    pids = []
    for locale in ("en-US", "ja-JP"):
        url = (f"https://www.xbox.com/{locale}/Search/Results?q="
               + urllib.parse.quote(game))
        try:
            body = http_get(url, timeout=25)
        except Exception:  # noqa: BLE001
            continue
        for m in re.finditer(r"SEARCH_GAMES_SEARCHQUERY=[^\"]*\":\{\"type\":2,\"data\":\{\"products\":\[(.*?)\]\}", body):
            for pid in re.findall(r'\"productId\":\"([0-9A-Za-z]{12})\"', m.group(1)):
                pid = pid.upper()
                if pid not in pids:
                    pids.append(pid)
        if pids:
            break
        time.sleep(1)
    return pids[:24]


def _display_catalog(pids, market, lang):
    out = {}
    for i in range(0, len(pids), 20):
        url = (f"https://displaycatalog.mp.microsoft.com/v7.0/products"
               f"?market={market}&languages={lang}&bigIds=" + ",".join(pids[i:i + 20]))
        try:
            data = json.loads(http_get(url, timeout=25))
        except Exception:  # noqa: BLE001
            continue
        for prod in data.get("Products") or []:
            out[str(prod.get("ProductId") or "").upper()] = prod
    return out


def _catalog_info(prod):
    lp = (prod.get("LocalizedProperties") or [{}])[0]
    tid = ""
    for alt in prod.get("AlternateIds") or []:
        if alt.get("IdType") == "XboxTitleId":
            tid = str(alt.get("Value") or "")
    img = ""
    for im in lp.get("Images") or []:
        if im.get("ImagePurpose") in ("Poster", "BoxArt") and im.get("Uri"):
            img = "https:" + im["Uri"] + "?w=512"
            break
    rel = ((prod.get("MarketProperties") or [{}])[0].get("OriginalReleaseDate") or "")[:10]
    return {"title": lp.get("ProductTitle") or "", "tid": tid, "img": img,
            "publisher": lp.get("PublisherName") or "",
            "developer": lp.get("DeveloperName") or "",
            "release": rel if rel[:4] < "2100" else ""}


def resolve_store(game):
    """ストア検索→DisplayCatalogで解決。完全一致が一意な場合のみ dict を返す。"""
    variants = _title_variants(game)
    pids = _store_search_pids(game)
    if not pids:
        return None
    hits = {}
    for market, lang in (("US", "en-US"), ("JP", "ja-JP")):
        for pid, prod in _display_catalog(pids, market, lang).items():
            info = _catalog_info(prod)
            if norm_title(info["title"]) not in variants:
                continue
            cur = hits.setdefault(pid, {"pid": pid})
            if market == "JP":
                cur.update({k: v for k, v in info.items() if v})
                cur["title"] = info["title"] or cur.get("title", "")
            else:
                for k, v in info.items():
                    cur.setdefault(k, v)
                cur["enTitle"] = info["title"]
    hits = {pid: h for pid, h in hits.items() if h.get("tid")}
    if len(hits) != 1:
        return None
    return next(iter(hits.values()))


def update_meta(pid, store):
    """ach-meta.json（メーカー/開発元/発売日）へ反映。ファイルが無ければ作らない。"""
    if not os.path.exists(META):
        print("ach-meta.json not found, meta update skipped:", pid, flush=True)
        return False
    try:
        data = json.load(open(META))
    except Exception:  # noqa: BLE001
        return False
    entry = [store.get("publisher") or "", store.get("developer") or "",
             store.get("release") or ""]
    if data.setdefault("meta", {}).get(pid) == entry:
        return False
    data["meta"][pid] = entry
    tmp = META + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, META)
    return True


def classify_catalog_newcomer(release, n, today, purchasable=True):
    """新規カタログ登録タイトルの分類。backfill は新着記録禁止。

    purchasable=False（購入・予約アクションも価格も無い＝ウィッシュリスト
    のみ）は発売日未定の新規登録。DisplayCatalog の OriginalReleaseDate が
    発表日（直近の過去日）になっている型（2026-12-27 The Simpsons: Hit & Run
    漏れ）も、実績0件なら store-new-unknown とする。発売日が古い／購入可能
    ／実績が既にあるものは旧作バックフィルとして新着扱いしない。
    """
    release = (release or "")[:10]
    if release and release[:4] >= "2100":
        release = ""
    if release > today:
        return "upcoming"
    if release:
        try:
            age = (datetime.date.fromisoformat(today)
                   - datetime.date.fromisoformat(release)).days
        except ValueError:
            return "backfill"
        if age > 45:
            return "backfill"
        if not purchasable:
            return "store-new-unknown"
        return "new" if age <= 30 else "backfill"
    # 発売日なし＋購入不可＝発売日未定の新規登録（ウィッシュリストのみ。
    # 実績リストが先行公開されていても旧作ではない）。
    # 発売日なし＋購入可能＋実績あり＝旧作の未収録分（バックフィル）。
    if not purchasable:
        return "store-new-unknown"
    return "store-new-unknown" if not n else "backfill"


def classify_catalog_newcomers(newcomers, today):
    out = {"backfill": [], "store-new-unknown": [], "upcoming": [], "new": []}
    for e in newcomers:
        kind = classify_catalog_newcomer(
            e.get("release"), e.get("n") or 0, today,
            purchasable=e.get("purchasable", True))
        out[kind].append(e.get("pid"))
    return out


# --- 発売日なし新規登録の自動検知（2026-12-27孝太指示「もう起きないように」） ---
# BioShockリメイク（発売日9998）／The Simpsons: Hit & Run（発表日が発売日に
# 入り、ブラウズ・newgames 両チャンネルに載らないウィッシュリストのみ）が
# ストア新着から漏れた再発防止。定例 ach-recheck の前段で毎回走らせ、
# 手動登録に頼らず storeNewUnknown へ自動登録する。候補源:
#   1. DynamicChannel.newgames（JP/US）: 発売日9998の本体が載る
#   2. Google News RSS の Xbox Wire wishlist 発表記事 → ストア検索で解決
#      （ブラウズに載らない型はこちらで拾う）
# 登録ゲート（旧作バックフィル誤登録防止）: master未収録＋titleIdあり＋
# titleId未収録＋購入/予約不可（価格なし）＋発売日が未定/未来/直近45日以内。
# 実績が既にある・発売日が古い・購入可能なものは backfill として登録せず、
# seen ファイルに記録して再試行しない。

CATALOG_SEEN = os.path.join(STATE_DIR, "catalog-seen.json")


def _http_post_json(url, body, headers):
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8", "ignore"))


def _channel_ids(locale, market, channel_id, max_pages=60):
    key = channel_id.upper()
    ids, ct = [], None
    for _ in range(max_pages):
        try:
            data = _http_post_json(
                f"https://emerald.xboxservices.com/xboxcomfd/browse?locale={locale}",
                {"ChannelId": channel_id, "Filters": None,
                 "ReturnFilters": False,
                 "ChannelKeyToBeUsedInResponse": key, "EncodedCT": ct},
                {"Accept": "application/json", "X-MS-API-Version": "1.1",
                 "MS-CV": "q8vT2kLm9xR4sN6p.0",
                 "x-xbl-client-name": "xbox.com",
                 "x-xbl-client-type": "web",
                 "X-XBL-Contract-Version": "3", "x-xbl-market": market,
                 "Origin": "https://www.xbox.com",
                 "Referer": f"https://www.xbox.com/{locale}/games/browse",
                 "User-Agent": "Mozilla/5.0"})
        except Exception as e:  # noqa: BLE001
            print("catalog channel failed", channel_id, locale,
                  type(e).__name__, flush=True)
            break
        ch = (data.get("channels") or {}).get(key)
        if not ch:
            break
        ids.extend(str(p.get("productId") or "").upper()
                   for p in ch.get("products") or [])
        ct = ch.get("encodedCT")
        if not ct:
            break
        try:
            import base64
            dec = json.loads(base64.b64decode(ct).decode())
        except Exception:  # noqa: BLE001
            break
        if not dec.get("HasMore"):
            break
    return [i for i in dict.fromkeys(ids) if i]


def _wishlist_headlines():
    """Xbox Wire 等の wishlist 発表記事見出し（Google News RSS経由）。"""
    out = []
    for q in ("site:news.xbox.com wishlist",
              'Xbox "wishlist now" announced'):
        url = ("https://news.google.com/rss/search?q="
               + urllib.parse.quote(q) + "&hl=en-US&gl=US&ceid=US:en")
        try:
            rss = http_get(url)
        except Exception as e:  # noqa: BLE001
            print("catalog rss failed", type(e).__name__, flush=True)
            continue
        for item in re.findall(r"<item>([\s\S]*?)</item>", rss):
            m = re.search(r"<title>([\s\S]*?)</title>", item)
            if not m:
                continue
            title = html_mod.unescape(
                re.sub(r"<[^>]+>", "", m.group(1))).strip()
            title = re.sub(r"\s+-\s+[^-]+$", "", title)
            if title and title not in out:
                out.append(title)
        time.sleep(2)
    return out[:25]


def _catalog_detail(prod):
    info = _catalog_info(prod)
    actions, prices = set(), []
    for sku in prod.get("DisplaySkuAvailabilities") or []:
        for a in sku.get("Availabilities") or []:
            actions.update(a.get("Actions") or [])
            price = ((a.get("OrderManagementData") or {}).get("Price")
                     or {}).get("ListPrice")
            if price is not None:
                prices.append(price)
    info["purchasable"] = bool(
        actions & {"Purchase", "PreOrder"} and any(p > 0 for p in prices))
    return info


def _merge_catalog(cur, info, market):
    """JP/US の DisplayCatalog 情報を統合。発売日は空でない方を優先
    （JP発売日なし・US発売予定の型を backfill と誤判定しない）。"""
    for k, v in info.items():
        if k == "purchasable":
            cur[k] = bool(cur.get(k) or v)
        elif k == "release":
            if v and (not cur.get(k) or v > cur[k]):
                cur[k] = v
        elif market == "JP" and v:
            cur[k] = v
        else:
            cur.setdefault(k, v)
    if market == "US":
        cur["enTitle"] = info["title"]
    if market == "JP":
        cur["jpRelease"] = info.get("release") or ""
        cur["jpPurchasable"] = bool(info.get("purchasable"))
    return cur


def _register_store_new_unknown(pid, store, today, dry_run):
    """ach-meta.json の meta＋storeNewUnknown へ自動登録（発売日は空欄）。"""
    if dry_run or not os.path.exists(META):
        return
    try:
        data = json.load(open(META))
    except Exception:  # noqa: BLE001
        return
    data.setdefault("meta", {})[pid] = [
        store.get("publisher") or "", store.get("developer") or "", ""]
    snu = data.get("storeNewUnknown") or []
    if pid not in [e.get("pid") if isinstance(e, dict) else e for e in snu]:
        snu.append({"pid": pid, "fs": today})
    data["storeNewUnknown"] = snu
    tmp = META + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, META)


async def catalog_newcomer_scan(client, url, sem, master, today, dry_run):
    """発売日なし新規登録を自動検知して master＋storeNewUnknown へ登録。

    戻り値: (追加pid一覧, newRecords, 分類ログdict)
    """
    seen = {}
    if os.path.exists(CATALOG_SEEN):
        try:
            seen = json.load(open(CATALOG_SEEN))
        except Exception:  # noqa: BLE001
            seen = {}
    known_tids = {str(e["tid"]) for e in master.values() if e.get("tid")}
    candidate_pids = []
    channel_pids = set()
    for locale, market in (("ja-JP", "JP"), ("en-US", "US")):
        got = _channel_ids(locale, market, "DynamicChannel.newgames")
        channel_pids.update(got)
        candidate_pids.extend(got)
    # wishlist発表記事 → ストア検索（見出し語とタイトル語の重なりで絞る）
    headline_pids = {}
    for headline in _wishlist_headlines():
        for pid in _store_search_pids(headline):
            headline_pids.setdefault(pid, headline)
        time.sleep(0.5)
    candidate_pids.extend(headline_pids)
    # master収録済みでも titleId未解決（バンドル型pid等）の候補は、
    # 購入不可＋発売日未定なら storeNewUnknown へ登録してストア新着に出す
    # （The Simpsons: Hit & Run 型。本体pidが別に判明したらそちらが通常表示）。
    unresolved = [p for p in dict.fromkeys(candidate_pids)
                  if p in master and not master[p].get("tid")
                  and p not in seen]
    todo = [p for p in dict.fromkeys(candidate_pids)
            if p not in master and p not in seen]
    log = {"candidates": len(todo) + len(unresolved), "registered": [],
           "backfill": [], "skipped": []}
    if unresolved:
        ucatalog = {}
        for market, lang in (("JP", "ja-JP"), ("US", "en-US")):
            for pid, prod in _display_catalog(unresolved, market,
                                              lang).items():
                info = _catalog_detail(prod)
                cur = ucatalog.setdefault(pid, {"pid": pid})
                _merge_catalog(cur, info, market)
        for pid in unresolved:
            store = ucatalog.get(pid)
            if not store:
                continue
            if re.search(r"friend pass|フレンドパス|trial version|demo$", store.get("title") or "", re.I):
                continue
            kind = classify_catalog_newcomer(
                store.get("release"), 0, today,
                purchasable=store.get("purchasable", True))
            if kind != "store-new-unknown":
                continue
            print("catalog newcomer store-new-unknown (unresolved pid)",
                  pid, store.get("title"), flush=True)
            if not dry_run:
                _register_store_new_unknown(pid, store, today, dry_run)
            seen[pid] = {"date": today, "kind": kind,
                         "title": store.get("title")}
            log["registered"].append(pid)
    if not todo:
        if not dry_run and log["registered"]:
            os.makedirs(STATE_DIR, exist_ok=True)
            with open(CATALOG_SEEN, "w") as f:
                json.dump(seen, f, ensure_ascii=False, indent=1)
        print("catalog newcomer scan:", log["candidates"], "candidates /",
              len(log["registered"]), "registered", flush=True)
        return list(log["registered"]), [], log
    catalog = {}
    for market, lang in (("JP", "ja-JP"), ("US", "en-US")):
        for pid, prod in _display_catalog(todo, market, lang).items():
            info = _catalog_detail(prod)
            cur = catalog.setdefault(pid, {"pid": pid})
            _merge_catalog(cur, info, market)
    added, new_records = list(log["registered"]), []
    for pid in todo:
        store = catalog.get(pid)
        if not store or not store.get("tid"):
            # エディション/バンドル/DLC（titleIdなし）は対象外
            seen[pid] = {"date": today, "kind": "no-titleid"}
            log["skipped"].append(pid)
            continue
        if str(store["tid"]) in known_tids:
            seen[pid] = {"date": today, "kind": "known-titleid"}
            log["skipped"].append(pid)
            continue
        headline = headline_pids.get(pid) if pid not in channel_pids else None
        if headline:
            words = set(norm_title(store.get("enTitle")
                                     or store.get("title")).split())
            if words and not words & set(norm_title(headline).split()):
                seen[pid] = {"date": today, "kind": "headline-mismatch"}
                log["skipped"].append(pid)
                continue
        try:
            lst = await fetch_list(client, url, store["tid"], sem)
        except Exception as e:  # noqa: BLE001
            if "429" in str(e):
                raise
            print("catalog newcomer fetch failed", pid,
                  type(e).__name__, flush=True)
            continue  # seenに入れず翌日再試行
        # JP発売日なし＋JP購入不可は、USで予約購入できても発売日不明扱い
        eff_release = store.get("jpRelease")
        if eff_release is None:
            eff_release = store.get("release")
        elif not eff_release and (store.get("release") or "") > today:
            eff_release = store.get("release")
        eff_purchasable = store.get("jpPurchasable",
                                    store.get("purchasable", True))
        if pid not in channel_pids and not eff_release:
            # 見出し検索経由のみ: US発売日が古い旧作（JP未発売含む）を弾く。
            # newgamesチャンネル経由は新作キュレーションなので対象外。
            us_rel = store.get("release") or ""
            if us_rel and us_rel <= today:
                try:
                    age = (datetime.date.fromisoformat(today)
                           - datetime.date.fromisoformat(us_rel)).days
                except ValueError:
                    age = 9999
                if age > 45:
                    seen[pid] = {"date": today, "kind": "backfill",
                                 "title": store.get("title")}
                    log["backfill"].append(pid)
                    continue
        kind = classify_catalog_newcomer(
            eff_release, len(lst), today, purchasable=eff_purchasable)
        if kind == "backfill":
            seen[pid] = {"date": today, "kind": "backfill",
                         "title": store.get("title")}
            log["backfill"].append(pid)
            continue
        if kind == "new" and not lst:
            # 直近発売でも実績0件は登録しない（実績が出たら翌日以降に拾う。
            # 見出し検索経由の無関係な直近タイトルを混ぜないためのゲート）
            log["skipped"].append(pid)
            continue
        print("catalog newcomer", kind, pid, store.get("title"),
              store.get("release") or "発売日なし", f"ach={len(lst)}",
              flush=True)
        if not dry_run:
            master[pid] = {"tid": store["tid"], "list": lst,
                           "title": store.get("title") or pid,
                           "enTitle": store.get("enTitle") or "",
                           "img": store.get("img") or "",
                           "platform": "current", "fs": today,
                           "prerelease": True}
            if kind == "store-new-unknown":
                _register_store_new_unknown(pid, store, today, dry_run)
            else:
                update_meta(pid, store)
            if lst:
                en_lst = await fetch_list(client, url, store["tid"], sem,
                                          lang="en-US")
                en_pairs = [[a[0], a[2]] for a in en_lst]
                if en_pairs != [[a[0], a[2]] for a in lst]:
                    master[pid]["en"] = en_pairs
                new_records.append({"pid": pid, "date": today})
        seen[pid] = {"date": today, "kind": kind,
                     "title": store.get("title")}
        known_tids.add(str(store["tid"]))
        added.append(pid)
        log["registered"].append(pid)
    if not dry_run:
        os.makedirs(STATE_DIR, exist_ok=True)
        with open(CATALOG_SEEN, "w") as f:
            json.dump(seen, f, ensure_ascii=False, indent=1)
    print("catalog newcomer scan:", log["candidates"], "candidates /",
          len(log["registered"]), "registered /",
          len(log["backfill"]), "backfill", flush=True)
    return added, new_records, log


def write_queue_meta(queue, master, today):
    """発売前検知キューと発売日不明の先行収録分を ach-meta.json へ書き出す。

    実績チェック「ストア新着」が、発売日確定分（発売日>今日）の後ろに
    「発売日不明」として並べるための表示用データ（2026-12-20孝太指示
    「発売日不明表記で載せて」）。毎回の prerelease_scan で再生成するので、
    ストア解決・発売日取得が進めば自動で差し替わる:
      - キュー分が解決して発売日（未来）が付く → 実pid＋ach-meta発売日で
        通常の発売日付きカードになり、キュー側は pid 一致で表示側が除外
        （二重表示なし）。実績まで取得できればキューから消える。
      - 発売日不明の先行収録分（GRASS等）に発売日が登録される →
        unknownRelease から外れ、未来日なら通常位置へ、過去日なら
        ストア新着から消える。
    既に実績収録済みのタイトル（JP名/enTitle一致・pidのリストあり）は
    キュー表示から除外する。"""
    if not os.path.exists(META):
        print("ach-meta.json not found, queue meta skipped", flush=True)
        return False
    try:
        data = json.load(open(META))
    except Exception:  # noqa: BLE001
        return False
    known = {norm_title(e.get(k)) for e in master.values()
             for k in ("title", "enTitle")
             if isinstance(e.get("list"), list) and e["list"] and e.get(k)}
    entries = []
    for game in sorted(queue, key=lambda g: (queue[g].get("firstSeen", ""), g)):
        e = queue[game]
        pid = e.get("pid") or ""
        if norm_title(game) in known:
            continue
        cur = master.get(pid) if pid else None
        if cur and isinstance(cur.get("list"), list) and cur["list"]:
            continue
        entries.append({"t": game, "fs": e.get("firstSeen") or "",
                        "n": e.get("n"), "g": e.get("g"),
                        "pid": pid, "rel": e.get("release") or ""})
    meta = data.get("meta") or {}
    unknown = sorted(
        pid for pid, e in master.items()
        if e.get("prerelease") and not (meta.get(pid) or ["", "", ""])[2])
    # 発売日なし新規登録（storeNewUnknown）: 発売日が登録されたタイトルは
    # 通常表示（発売予定・新発売等）へ移るのでここから外す。実績リストが
    # 先行公開されていても、発売日未定の間は発売日不明表示を維持する。
    store_new_unknown = []
    for e in data.get("storeNewUnknown") or []:
        pid = e.get("pid") if isinstance(e, dict) else e
        if not pid:
            continue
        if (meta.get(pid) or ["", "", ""])[2]:
            continue
        store_new_unknown.append(
            {"pid": pid, "fs": e.get("fs") or ""} if isinstance(e, dict)
            else {"pid": pid, "fs": ""})
    if (data.get("queue") == entries and data.get("unknownRelease") == unknown
            and data.get("storeNewUnknown") == store_new_unknown):
        return False
    data["queue"] = entries
    data["unknownRelease"] = unknown
    data["storeNewUnknown"] = store_new_unknown
    tmp = META + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, META)
    print("queue meta written:", len(entries), "queue /",
          len(unknown), "unknownRelease /",
          len(store_new_unknown), "storeNewUnknown", flush=True)
    return True


def merge_synthetic(master):
    """ストア登録済み（実pid）と同じ titleId の合成pid tid-<tid> を統合削除。"""
    real_tids = {str(e["tid"]) for p, e in master.items()
                 if e.get("tid") and not p.startswith("tid-")}
    merged = [p for p, e in list(master.items())
              if p.startswith("tid-") and str(e.get("tid")) in real_tids]
    for p in merged:
        del master[p]
    return merged


async def prerelease_scan(client, url, sem, master, today, dry_run, seed=None,
                          max_candidates=10, interval=2.0):
    """候補抽出→既収録除外→titleId特定→公式API取得→公表値照合→合成pid追加。
    max_candidates=0 は無制限（保留キュー全件＋新規候補全件、当日試行済みも再試行）。
    戻り値: (追加pid一覧, newRecords, キュー状態dict)"""
    queue = {}
    if os.path.exists(QUEUE):
        queue = json.load(open(QUEUE))
    known = {norm_title(e.get(k)) for e in master.values()
             for k in ("title", "enTitle")
             if isinstance(e.get("list"), list) and e["list"] and e.get(k)}
    known_tids = {str(e["tid"]) for e in master.values()
                  if e.get("tid") and isinstance(e.get("list"), list) and e["list"]}
    cands = prerelease_candidates()
    if seed:
        parts = seed.split("|")
        cands[parts[0]] = {"n": int(parts[1]) if len(parts) > 1 else None,
                           "g": int(parts[2]) if len(parts) > 2 else None,
                           "source": "seed"}
    for game, cand in cands.items():
        if norm_title(game) in known:
            queue.pop(game, None)
            continue
        entry = queue.setdefault(game, {"firstSeen": today, "tries": 0})
        entry.update({k: v for k, v in cand.items() if v is not None})
    added_pids, new_records = [], []
    tried = 0
    unlimited = max_candidates == 0
    for game in sorted(queue, key=lambda g: queue[g].get("firstSeen", "")):
        if not unlimited and tried >= max_candidates:
            break
        entry = queue[game]
        if entry.get("lastTry") == today and not seed and not unlimited:
            continue
        if tried and interval > 0:
            time.sleep(interval)  # 外部検索への負荷抑制
        tried += 1
        entry["lastTry"] = today
        entry["tries"] = entry.get("tries", 0) + 1
        store = resolve_store(game)
        tid = (store or {}).get("tid") or entry.get("tid") or resolve_title_id(game)
        if store:
            entry["pid"] = store["pid"]
            entry["release"] = store.get("release") or ""
        if not tid:
            entry["reason"] = "titleId-unresolved"
            print("prerelease pending (titleId unresolved):", game, flush=True)
            continue
        entry["tid"] = tid
        if tid in known_tids:
            del queue[game]
            continue
        try:
            lst = await fetch_list(client, url, tid, sem)
        except Exception as e:  # noqa: BLE001
            entry["reason"] = f"fetch-failed:{type(e).__name__}"
            print("prerelease fetch failed:", game, type(e).__name__, flush=True)
            continue
        g = sum(a[1] for a in lst)
        if not lst or (entry.get("n") is not None
                       and (len(lst) != entry["n"] or g != entry.get("g"))):
            entry["reason"] = f"count-mismatch:{len(lst)}/{g}"
            print("prerelease mismatch:", game, len(lst), g,
                  "expected", entry.get("n"), entry.get("g"), flush=True)
            # 実績未取得でも、ストア実在＋発売日が未来なら実pid・空リストで
            # 先行登録して「ストア新着」に出す（キューには残して再試行する）
            if store and (store.get("release") or "") > today:
                pid = store["pid"]
                if pid not in added_pids:
                    added_pids.append(pid)
                if not dry_run:
                    cur = master.get(pid) or {}
                    if not (isinstance(cur.get("list"), list) and cur["list"]):
                        master[pid] = {"tid": tid, "list": [],
                                       "title": store.get("title") or game,
                                       "enTitle": store.get("enTitle") or "",
                                       "img": store.get("img") or "",
                                       "platform": "current", "fs": today,
                                       "prerelease": True}
                    update_meta(pid, store)
                print("prerelease store-new placeholder:", game, pid,
                      store.get("release"), flush=True)
            continue
        pid = store["pid"] if store else f"tid-{tid}"
        print("prerelease added:", game, pid, len(lst), g, flush=True)
        if not dry_run:
            en_lst = await fetch_list(client, url, tid, sem, lang="en-US")
            en_pairs = [[a[0], a[2]] for a in en_lst]
            if en_pairs == [[a[0], a[2]] for a in lst]:
                en_pairs = None
            master[pid] = {"tid": tid, "list": lst,
                           "title": (store or {}).get("title") or game,
                           "enTitle": (store or {}).get("enTitle") or "",
                           "img": (store or {}).get("img") or "",
                           "platform": "current", "fs": today, "prerelease": True}
            if store:
                update_meta(pid, store)
            if en_pairs:
                master[pid]["en"] = en_pairs
        if pid not in added_pids:
            added_pids.append(pid)
            new_records.append({"pid": pid, "date": today})
        del queue[game]
    if not dry_run:
        os.makedirs(STATE_DIR, exist_ok=True)
        with open(QUEUE, "w") as f:
            json.dump(queue, f, ensure_ascii=False, indent=1)
        # 「ストア新着」発売日不明表示用データを毎回再生成（解決・発売日
        # 登録が進んだ分はここで通常表示へ差し替わり、二重表示しない）
        write_queue_meta(queue, master, today)
    return added_pids, new_records, queue


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=600)
    ap.add_argument("--priority-pids")
    ap.add_argument("--only-pids")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-prerelease", action="store_true",
                    help="発売前タイトル先行検知を行わない")
    ap.add_argument("--no-catalog-scan", action="store_true",
                    help="発売日なし新規登録の自動検知を行わない")
    ap.add_argument("--catalog-only", action="store_true",
                    help="発売日なし新規登録の自動検知だけ実行（検証用）")
    ap.add_argument("--prerelease-only", action="store_true",
                    help="先行検知だけ実行（検証用）")
    ap.add_argument("--prerelease-seed",
                    help="候補を手動投入 'タイトル|実績数|合計G'（検証用）")
    ap.add_argument("--prerelease-max", type=int, default=10,
                    help="先行検知で1回に試行する候補上限（既定10、0で無制限に全件試行）")
    ap.add_argument("--prerelease-interval", type=float, default=2.0,
                    help="先行検知の候補試行間隔（秒、既定2.0）")
    ap.add_argument("--classify-new-catalog",
                    help="新規カタログ [{pid,release,n}] JSONを分類して終了"
                         "（backfillは新着記録禁止）")
    args = ap.parse_args()
    if args.prerelease_max < 0:
        ap.error("--prerelease-max は0以上（0=無制限）")
    if args.prerelease_interval < 0:
        ap.error("--prerelease-interval は0以上")
    today = datetime.date.today().isoformat()
    if args.classify_new_catalog:
        newcomers = json.load(open(args.classify_new_catalog))
        print(json.dumps(classify_catalog_newcomers(newcomers, today),
                         ensure_ascii=False, indent=1))
        return 0

    master = json.load(open(MASTER))
    # 現行機 titleId -> pid一覧
    tid_pids = {}
    for pid, e in master.items():
        if (e.get("platform") or "current") == "current" and e.get("tid"):
            tid_pids.setdefault(str(e["tid"]), []).append(pid)

    state = {}
    if os.path.exists(STATE):
        state = json.load(open(STATE))

    if args.only_pids:
        targets = []
        for pid in args.only_pids.split(","):
            tid = str((master.get(pid.strip()) or {}).get("tid") or "")
            if tid and tid not in targets:
                targets.append(tid)
    else:
        priority_tids = set()
        if args.priority_pids and os.path.exists(args.priority_pids):
            for pid in json.load(open(args.priority_pids)):
                tid = str((master.get(pid) or {}).get("tid") or "")
                if tid:
                    priority_tids.add(tid)
        # EN/JP件数不一致は旧JPの疑いが強いので最優先（Halo型の漏れ）
        mismatch_tids = set()
        for pid, e in master.items():
            if (isinstance(e.get("list"), list) and e.get("en")
                    and len(e["en"]) != len(e["list"]) and e.get("tid")):
                mismatch_tids.add(str(e["tid"]))
        ordered = sorted(
            tid_pids,
            key=lambda t: (0 if t in mismatch_tids else 1 if t in priority_tids else 2,
                           state.get(t, "0000-00-00")))
        targets = ordered[:args.batch]
    print(f"targets: {len(targets)} titleIds / all {len(tid_pids)}")

    changed_pids, added_records, new_records, addon_updates = [], [], [], {}
    prerelease_added, merged_pids, queue = [], [], {}
    catalog_added, catalog_log = [], {}
    checked = 0
    stopped = None
    async with SignedSession() as session:
        session.timeout = httpx.Timeout(90.0)
        mgr = AuthenticationManager(session, CLIENT_ID, CLIENT_SECRET, REDIRECT_URI)
        with open(TOKENS) as f:
            mgr.oauth = OAuth2TokenResponse.model_validate_json(f.read())
        await mgr.refresh_tokens()
        with open(TOKENS, "w") as f:
            f.write(mgr.oauth.model_dump_json())
        os.chmod(TOKENS, 0o600)
        client = XboxLiveClient(mgr, language=DefaultXboxLiveLanguages.Japan)
        url = f"https://achievements.xboxlive.com/users/xuid({XUID})/achievements"
        sem = asyncio.Semaphore(4)

        # ストア登録済みタイトルへの合成pid統合（先行追加分の後始末）
        merged_pids = merge_synthetic(master)
        if merged_pids:
            print("prerelease merged into store pids:", merged_pids, flush=True)
            changed_pids.extend(merged_pids)
        # 発売日なし新規登録の自動検知（storeNewUnknownへ自動登録）
        if not args.no_catalog_scan:
            try:
                catalog_added, cat_new, catalog_log = \
                    await catalog_newcomer_scan(
                        client, url, sem, master, today, args.dry_run)
                changed_pids.extend(catalog_added)
                new_records.extend(cat_new)
            except Exception as e:  # noqa: BLE001
                if "429" in str(e):
                    raise
                print("catalog newcomer scan failed",
                      type(e).__name__, str(e)[:120], flush=True)
        # 発売前タイトルの実績リスト先行公開検知（既定1日最大10候補、0で無制限）
        if not args.no_prerelease and not args.catalog_only:
            prerelease_added, pre_new, queue = await prerelease_scan(
                client, url, sem, master, today, args.dry_run,
                seed=args.prerelease_seed,
                max_candidates=args.prerelease_max,
                interval=args.prerelease_interval)
            changed_pids.extend(prerelease_added)
            new_records.extend(pre_new)
        if args.prerelease_only or args.catalog_only:
            targets = []

        async def worker(tid):
            nonlocal checked, stopped
            if stopped:
                return
            pids = tid_pids[tid]
            old_list = resolve(master, master[pids[0]])
            try:
                lst = await fetch_list(client, url, tid, sem)
            except Exception as e:  # noqa: BLE001
                if "429" in str(e):
                    stopped = "429"
                print(tid, "FAILED:", type(e).__name__, str(e)[:100], flush=True)
                return
            checked += 1
            state[tid] = today
            old_sig = [(a[0], a[1]) for a in old_list]
            new_sig = [(a[0], a[1]) for a in lst]
            if old_sig == new_sig:
                return
            if not lst and old_list:
                print(tid, "-> 0 (kept existing)", flush=True)
                return
            print(tid, pids[0], f"{len(old_list)}->{len(lst)} achievements", flush=True)
            if args.dry_run:
                changed_pids.extend(pids)
                return
            en_lst = await fetch_list(client, url, tid, sem, lang="en-US") if lst else []
            en_pairs = [[a[0], a[2]] for a in en_lst]
            if en_pairs == [[a[0], a[2]] for a in lst]:
                en_pairs = None
            rarity = {a[0]: a[5] for a in old_list if len(a) > 5 and a[5] is not None}
            new_list = [list(a) + [rarity[a[0]]] if a[0] in rarity else list(a) for a in lst]
            old_names = {a[0] for a in old_list}
            added = [a[0] for a in lst if a[0] not in old_names]
            au = addon_update(old_list, lst)
            for pid in pids:
                entry = dict(master[pid])
                entry.pop("ref", None)
                entry.pop("n", None)
                entry.pop("g", None)
                entry["list"] = new_list
                if en_pairs:
                    entry["en"] = en_pairs
                else:
                    entry.pop("en", None)
                master[pid] = entry
                changed_pids.append(pid)
                if au:
                    addon_updates[pid] = au
                if added and old_list:
                    added_records.append({"pid": pid, "date": today, "ach": added})
                elif added and not old_list:
                    new_records.append({"pid": pid, "date": today})

        await asyncio.gather(*(worker(t) for t in targets))

    print(f"checked {checked} / changed pids {len(changed_pids)}"
          + (f" / stopped: {stopped}" if stopped else ""))
    if not args.dry_run:
        os.makedirs(STATE_DIR, exist_ok=True)
        if changed_pids:
            tmp = MASTER + ".tmp"
            with open(tmp, "w") as f:
                json.dump(master, f, ensure_ascii=False, separators=(",", ":"))
            os.replace(tmp, MASTER)
        with open(STATE, "w") as f:
            json.dump(state, f, ensure_ascii=False, separators=(",", ":"))
        with open(RESULT, "w") as f:
            json.dump({"date": today, "checked": checked, "stopped": stopped,
                       "changedPids": changed_pids, "addedRecords": added_records,
                       "newRecords": new_records, "addonUpdates": addon_updates,
                       "prereleaseAdded": prerelease_added,
                       "catalogAdded": catalog_added,
                       "catalogLog": catalog_log,
                       "mergedPids": merged_pids,
                       "prereleaseQueue": queue},
                      f, ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
