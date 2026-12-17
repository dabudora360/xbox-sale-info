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
トークンコスト: スクリプト実行のみでほぼゼロ。変化があった日だけ
  公開作業（ブラウザアップロード）にエージェントが関与する。
"""
import argparse
import asyncio
import datetime
import json
import os
import sys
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


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=600)
    ap.add_argument("--priority-pids")
    ap.add_argument("--only-pids")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    today = datetime.date.today().isoformat()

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
                       "newRecords": new_records, "addonUpdates": addon_updates},
                      f, ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
