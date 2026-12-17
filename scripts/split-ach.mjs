// 実績一覧マスター（ach-lists.json / .json.gz）を公開用の分割形式へ変換する。
// 公開物:
//   ach/<key>.json        ゲームごとの一覧（ref は解決済み。key はストア productId、
//                          360/WP/GFWL は x360-<HEX> / wp-<HEX> / gfwl-<HEX> の合成キー）
//   ach/<key>.en.json     英語の名前+説明（JPと同一のタイトルは作らない）
//   ach-index.json        {productId: [実績数, 合計G]}（ストア分のみ、空リストは含めない）
//   ach-check-index.json  XBOX実績チェック用タイトル一覧
//   ach-names.json        実績名検索用（タイトルごとにグループ化）
//   ach-changes.json      新着・追加（無ければベースライン空で新規作成、既存は上書きしない）
// マスター本体はリポジトリに置かない（キット側で保持する）。
//
// 使い方:
//   node scripts/split-ach.mjs [マスターパス] [--only key1,key2,...] [--out 出力ルート] [--migrate]
//   - マスター省略時はリポジトリルートの ach-lists.json.gz → ach-lists.json の順に探す
//   - --only: 指定 key の ach ファイルだけ書き直す（各インデックスは全件で再生成）。
//     マスターに無い key を指定すると、その ach ファイルを削除する（トップアップの差分公開用）
//   - --migrate: 生成後にリポジトリルートの ach-lists.json / ach-lists.json.gz /
//     ach-lists.json.gz.part* を削除する（分割生成ワークフロー専用）
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let masterPath = null;
let only = null;
let outRoot = ROOT;
let migrate = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--only') only = args[++i].split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--out') outRoot = resolve(args[++i]);
  else if (a === '--migrate') migrate = true;
  else if (!a.startsWith('--')) masterPath = resolve(a);
  else throw new Error(`不明な引数: ${a}`);
}
if (!masterPath) {
  if (existsSync(join(ROOT, 'ach-lists.json.gz'))) masterPath = join(ROOT, 'ach-lists.json.gz');
  else if (existsSync(join(ROOT, 'ach-lists.json'))) masterPath = join(ROOT, 'ach-lists.json');
  else throw new Error('マスター（ach-lists.json.gz / ach-lists.json）が見つかりません');
}

const raw = readFileSync(masterPath);
const achLists = JSON.parse(masterPath.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8'));

const resolveEntry = (entry, depth = 0) => {
  if (!entry || depth > 5) return null;
  if (Array.isArray(entry.list)) return entry;
  if (entry.ref) return resolveEntry(achLists[entry.ref], depth + 1);
  return entry;
};
const resolveAchList = (entry) => {
  const e = resolveEntry(entry);
  return e && Array.isArray(e.list) ? e.list : [];
};
const resolveEn = (entry) => {
  const e = resolveEntry(entry);
  return e && Array.isArray(e.en) && e.en.length ? e.en : null;
};
const KEY_RE = /^[0-9A-Za-z][0-9A-Za-z-]*$/;
const STORE_PID_RE = /^[0-9A-Za-z]{12}$/;

const achDir = join(outRoot, 'ach');
mkdirSync(achDir, { recursive: true });

const index = {};
let totalAch = 0;
for (const [pid, entry] of Object.entries(achLists)) {
  const list = resolveAchList(entry);
  totalAch += list.length;
  if (list.length && STORE_PID_RE.test(pid)) {
    let g = 0;
    for (const a of list) g += a[1] || 0;
    index[pid] = [list.length, g];
  }
}

let written = 0;
let writtenEn = 0;
let removed = 0;
const targets = only ?? Object.keys(achLists);
for (const pid of targets) {
  if (!KEY_RE.test(pid)) {
    console.log(`key 形式でないためスキップ: ${pid}`);
    continue;
  }
  const file = join(achDir, pid + '.json');
  const enFile = join(achDir, pid + '.en.json');
  if (!Object.prototype.hasOwnProperty.call(achLists, pid)) {
    if (existsSync(file)) { unlinkSync(file); removed++; }
    if (existsSync(enFile)) { unlinkSync(enFile); removed++; }
    continue;
  }
  writeFileSync(file, JSON.stringify({ list: resolveAchList(achLists[pid]) }));
  written++;
  const en = resolveEn(achLists[pid]);
  if (en) {
    writeFileSync(enFile, JSON.stringify({ list: en }));
    writtenEn++;
  } else if (existsSync(enFile)) {
    unlinkSync(enFile);
    removed++;
  }
}
if (!only) {
  // マスターから消えたゲームの分割ファイルは残さない
  for (const f of readdirSync(achDir)) {
    if (!f.endsWith('.json')) continue;
    const key = f.endsWith('.en.json') ? f.slice(0, -8) : f.slice(0, -5);
    if (!Object.prototype.hasOwnProperty.call(achLists, key)) {
      unlinkSync(join(achDir, f));
      removed++;
    }
  }
}

const indexJson = JSON.stringify(index);
writeFileSync(join(outRoot, 'ach-index.json'), indexJson);

// --- XBOX実績チェック用インデックス ---
// titles: [key, タイトル, 画像, 実績数, 合計G, シークレット数, platform]
// 並びはレガシー→現行（タブの新着順 = 逆順表示で現行の新しい分が先に来る）
const entries = Object.entries(achLists);
const ordered = [
  ...entries.filter(([, e]) => (e.platform || 'current') !== 'current'),
  ...entries.filter(([, e]) => (e.platform || 'current') === 'current'),
];
const titles = [];
const names = []; // [titleIndex, [JP実績名...], [EN実績名...]|null]
for (const [pid, entry] of ordered) {
  const list = resolveAchList(entry);
  let g = 0;
  let secret = 0;
  for (const a of list) {
    g += a[1] || 0;
    if (a[4]) secret++;
  }
  const ti = titles.length;
  titles.push([
    pid,
    entry.title || pid,
    entry.img || '',
    list.length,
    g,
    secret,
    entry.platform || 'current',
  ]);
  if (list.length) {
    const en = resolveEn(entry);
    names.push([
      ti,
      list.map((a) => a[0]),
      en ? en.map((a) => a[0]) : null,
    ]);
  }
}
const generated = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
const checkIndexJson = JSON.stringify({ generated, titles });
writeFileSync(join(outRoot, 'ach-check-index.json'), checkIndexJson);
const namesJson = JSON.stringify(names);
writeFileSync(join(outRoot, 'ach-names.json'), namesJson);

const changesPath = join(outRoot, 'ach-changes.json');
if (!existsSync(changesPath)) {
  writeFileSync(changesPath, JSON.stringify({ baseline: generated, newTitles: [], added: [] }));
  console.log('ach-changes.json をベースライン空で新規作成');
}

if (migrate) {
  for (const f of readdirSync(ROOT)) {
    if (f === 'ach-lists.json' || f === 'ach-lists.json.gz' || f.startsWith('ach-lists.json.gz.part')) {
      unlinkSync(join(ROOT, f));
      console.log(`削除: ${f}`);
    }
  }
}

console.log(`マスター ${Object.keys(achLists).length} ゲーム / 実績総数 ${totalAch}`);
console.log(`ach/ 書き出し ${written} ファイル（EN ${writtenEn}） / 削除 ${removed} ファイル`);
console.log(`ach-index.json ${Object.keys(index).length} ゲーム / ${indexJson.length} bytes`);
console.log(`ach-check-index.json ${titles.length} タイトル / ${checkIndexJson.length} bytes`);
console.log(`ach-names.json ${names.length} タイトル分 / ${namesJson.length} bytes`);
