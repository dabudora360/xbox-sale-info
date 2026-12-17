#!/usr/bin/env python3
# HowLongToBeat の時間をスクリプトのみで取得する（トークンほぼゼロ運用）。
# 方式（2026-12-17 実測）:
#   GET  /api/search/site/init?t=<ms>  -> {token}（IP+UAに紐付く）
#   POST /api/search/site              -> 検索結果（comp_main/comp_plus/comp_100 は秒）
# トークンは接続元IPに紐付くため、init と検索は同一接続（keep-alive）で行う。
# プロキシ経由では接続ごとに egress IP が変わるので接続再利用が必須。
# また素の Node fetch / requests は Fastly のボット確認ページになるため、
# urllib 相当の SSL コンテキスト（http.client._create_https_context）を使う。
# 429 が出たら即停止する（取得済み分は保存して終了）。403 はトークン再取得を1回だけ試す。
#
# 使い方:
#   python3 scripts/fetch_hltb.py --targets targets.json --out hltb-extras.json [--miss hltb-miss.json] [--interval 1.1] [--limit N]
# targets.json: [{"id": "<productId>", "en": "<English title>"}, ...] または {productId: "English title"}
# 出力 hltb-extras.json: {productId: [mainH, mainExtraH, completionistH, hltbId]}（時間は小数1桁、無い値は null）
# 照合は正規化した完全一致のみ（game_name / game_alias）。曖昧（完全一致が複数）・不一致は採用しない。
import argparse, base64, http.client, json, os, re, ssl, sys, time, unicodedata
from urllib.parse import urlparse

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
HOST = 'howlongtobeat.com'

EDITION_WORDS = [
    'standard edition', 'deluxe edition', 'ultimate edition', 'premium edition',
    'complete edition', 'game of the year edition', 'goty edition', 'definitive edition',
    'enhanced edition', 'gold edition', 'special edition', 'collector\'s edition',
    'anniversary edition', 'digital deluxe edition', 'digital edition',
    'xbox series x|s edition', 'xbox one edition', 'for xbox one', 'for xbox',
    'xbox series x|s', 'xbox one', 'windows edition',
]

def normalize(title):
    s = unicodedata.normalize('NFKD', str(title or ''))
    s = ''.join(c for c in s if not unicodedata.combining(c))
    s = s.lower().replace('&', ' and ')
    s = re.sub(r'[™®©]', '', s)
    s = re.sub(r'[^a-z0-9]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()

def strip_edition(title):
    s = re.sub(r'[™®©]', '', str(title or '')).strip()
    low = s.lower()
    changed = True
    while changed:
        changed = False
        for w in EDITION_WORDS:
            for sep in (' - ', ': ', ' '):
                suffix = sep + w
                if low.endswith(suffix):
                    s = s[:len(s) - len(suffix)].rstrip(' -:')
                    low = s.lower()
                    changed = True
    return s.strip()

class Hltb:
    def __init__(self):
        self.conn = None
        self.token = None
        self.connect()

    def connect(self):
        ctx = http.client._create_https_context(11) if hasattr(http.client, '_create_https_context') else ssl.create_default_context()
        proxy_url = os.environ.get('https_proxy') or os.environ.get('HTTPS_PROXY')
        if proxy_url:
            p = urlparse(proxy_url)
            self.conn = http.client.HTTPSConnection(p.hostname, p.port, timeout=30, context=ctx)
            headers = {'Host': f'{HOST}:443'}
            if p.username:
                auth = base64.b64encode(f'{p.username}:{p.password or ""}'.encode()).decode()
                headers['Proxy-Authorization'] = 'Basic ' + auth
            self.conn.set_tunnel(HOST, 443, headers=headers)
        else:
            self.conn = http.client.HTTPSConnection(HOST, 443, timeout=30, context=ctx)
        self.token = None

    def request(self, method, path, body=None, headers=None):
        h = {'Accept-Encoding': 'identity', 'User-Agent': UA, 'Referer': f'https://{HOST}/'}
        if headers:
            h.update(headers)
        self.conn.request(method, path, body=body, headers=h)
        r = self.conn.getresponse()
        return r.status, r.read().decode('utf-8', 'replace')

    def init_token(self):
        st, data = self.request('GET', f'/api/search/site/init?t={int(time.time() * 1000)}')
        if st != 200 or not data.startswith('{'):
            raise RuntimeError(f'init failed: HTTP {st}')
        self.token = json.loads(data)['token']

    def search(self, title):
        if not self.token:
            self.init_token()
        terms = [t for t in re.sub(r'[™®©]', '', title).split() if t]
        body = {
            'searchType': 'games', 'searchTerms': terms, 'searchPage': 1, 'size': 20,
            'searchOptions': {
                'games': {'userId': 0, 'platform': '', 'sortCategory': 'popular', 'rangeCategory': 'main',
                          'rangeTime': {'min': 0, 'max': 0},
                          'gameplay': {'perspective': {'mode': 'include', 'values': []},
                                       'flow': {'mode': 'include', 'values': []},
                                       'genre': {'mode': 'include', 'values': []}},
                          'year': '', 'modifier': ''},
                'users': {'sortCategory': 'postcount'}, 'lists': {'sortCategory': 'follows'},
                'filter': '', 'sort': 0, 'randomizer': 0},
            'useCache': True,
        }
        st, data = self.request('POST', '/api/search/site', body=json.dumps(body),
                                 headers={'Content-Type': 'application/json', 'x-auth-token': self.token})
        if st == 403:
            # トークン失効の可能性: 同一接続で再取得して1回だけ再試行
            self.init_token()
            st, data = self.request('POST', '/api/search/site', body=json.dumps(body),
                                     headers={'Content-Type': 'application/json', 'x-auth-token': self.token})
        return st, data

def hours(sec):
    try:
        sec = float(sec or 0)
    except (TypeError, ValueError):
        return None
    return round(sec / 3600, 1) if sec > 0 else None

def match(results, title):
    """正規化完全一致がちょうど1件ならその行、複数なら 'ambiguous'、無ければ None。"""
    want = normalize(title)
    hits = []
    for d in results:
        names = [d.get('game_name') or '']
        if d.get('game_alias'):
            names.append(d['game_alias'])
        if any(normalize(n) == want for n in names):
            hits.append(d)
    if len(hits) == 1:
        return hits[0]
    if len(hits) > 1:
        # 時間データがあるものが1件だけならそれを採用、それ以外は曖昧として不採用
        timed = [d for d in hits if (d.get('comp_main') or d.get('comp_plus') or d.get('comp_100'))]
        if len(timed) == 1:
            return timed[0]
        return 'ambiguous'
    return None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--targets', required=True)
    ap.add_argument('--out', default='hltb-extras.json')
    ap.add_argument('--miss', default=None)
    ap.add_argument('--interval', type=float, default=1.1)
    ap.add_argument('--limit', type=int, default=0)
    args = ap.parse_args()

    raw = json.load(open(args.targets, encoding='utf-8'))
    if isinstance(raw, dict):
        targets = [{'id': k, 'en': v} for k, v in raw.items()]
    else:
        targets = raw
    out = {}
    if os.path.exists(args.out):
        out = json.load(open(args.out, encoding='utf-8'))
    miss = {}
    if args.miss and os.path.exists(args.miss):
        miss = json.load(open(args.miss, encoding='utf-8'))

    todo = [t for t in targets if t['id'] not in out and t['id'] not in miss]
    if args.limit:
        todo = todo[:args.limit]
    print(f'対象 {len(targets)} 件 / 取得済み {len(out)} 件 / 今回 {len(todo)} 件', flush=True)

    def save():
        with open(args.out, 'w', encoding='utf-8') as f:
            json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
        if args.miss:
            with open(args.miss, 'w', encoding='utf-8') as f:
                json.dump(miss, f, ensure_ascii=False, separators=(',', ':'))

    h = Hltb()
    stats = {'hit': 0, 'hit_no_time': 0, 'miss': 0, 'ambiguous': 0, 'error': 0}
    stopped = None
    for i, t in enumerate(todo, 1):
        title = t.get('en') or ''
        try:
            st, data = h.search(title)
            if st == 429:
                stopped = '429 rate limited'
                break
            if st != 200:
                stats['error'] += 1
                miss[t['id']] = f'http{st}'
                print(f'[{i}/{len(todo)}] HTTP {st} {title}', flush=True)
                if st == 403:
                    stopped = '403 after token refresh'
                    break
            else:
                results = json.loads(data).get('data') or []
                m = match(results, title)
                if m is None:
                    stripped = strip_edition(title)
                    if stripped and normalize(stripped) != normalize(title):
                        time.sleep(args.interval)
                        st, data = h.search(stripped)
                        if st == 429:
                            stopped = '429 rate limited'
                            break
                        if st == 200:
                            results = json.loads(data).get('data') or []
                            m = match(results, stripped)
                if m == 'ambiguous':
                    stats['ambiguous'] += 1
                    miss[t['id']] = 'ambiguous'
                elif m is None:
                    stats['miss'] += 1
                    miss[t['id']] = 'no-match'
                else:
                    vals = [hours(m.get('comp_main')), hours(m.get('comp_plus')), hours(m.get('comp_100')), m.get('game_id')]
                    if any(v is not None for v in vals[:3]):
                        out[t['id']] = vals
                        stats['hit'] += 1
                    else:
                        stats['hit_no_time'] += 1
                        miss[t['id']] = 'matched-no-time'
        except Exception as e:
            stats['error'] += 1
            print(f'[{i}/{len(todo)}] error {title}: {e}', flush=True)
            # 接続が切れたら張り直す（IPが変わるためトークンも再取得される）
            try:
                h.connect()
            except Exception:
                pass
            if stats['error'] >= 10:
                stopped = 'too many errors'
                break
        if i % 25 == 0:
            save()
        if i % 100 == 0:
            print(f'[{i}/{len(todo)}] hit {stats["hit"]} miss {stats["miss"]} ambiguous {stats["ambiguous"]} error {stats["error"]}', flush=True)
        time.sleep(args.interval)
    save()
    print(json.dumps({'stats': stats, 'stopped': stopped, 'total_saved': len(out)}, ensure_ascii=False), flush=True)
    return 2 if stopped else 0

if __name__ == '__main__':
    sys.exit(main())
