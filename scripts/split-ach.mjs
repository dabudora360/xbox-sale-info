// 実績一覧マスター（ach-lists.json / .json.gz）を公開用の分割形式へ変換する。
// 公開物は ach/<productId>.json（ゲームごとの一覧、ref は解決済み）と
// ach-index.json（{productId: [実績数, 合計G]}、空リストは含めない）のみ。
// マスター本体はリポジトリに置かない（キット側で保持する）。
//
// 使い方:
//   node scripts/split-ach.mjs [マスターパス] [--only pid1,pid2,...] [--out 出力ルート] [--migrate]
//   - マスター省略時はリポジトリルートの ach-lists.json.gz → ach-lists.json の順に探す
//   - --only: 指定 pid の ach ファイルだけ書き直す（ach-index.json は全件で再生成）。
//     マスターに無い pid を指定すると、その ach ファイルを削除する（トップアップの差分公開用）
//   - --migrate: 生成後にリポジトリルートの ach-lists.json / ach-lists.json.gz を削除する
//     （分割移行ワークフロー専用。キットのマスターを指して実行する場合は付けない）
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

// 同一 titleId の重複 SKU は {"tid","ref":<代表pid>,"n","g"} で代表の list を参照する。
// 分割ファイルは単独で読めるよう、ここで解決して全文を書き出す。
const resolveAchList = (entry, depth = 0) => {
  if (!entry || depth > 5) return [];
  if (Array.isArray(entry.list)) return entry.list;
  if (entry.ref) return resolveAchList(achLists[entry.ref], depth + 1);
  return [];
};

const achDir = join(outRoot, 'ach');
mkdirSync(achDir, { recursive: true });

const index = {};
let totalAch = 0;
for (const [pid, entry] of Object.entries(achLists)) {
  const list = resolveAchList(entry);
  totalAch += list.length;
  if (list.length) {
    let g = 0;
    for (const a of list) g += a[1] || 0;
    index[pid] = [list.length, g];
  }
}

let written = 0;
let removed = 0;
const targets = only ?? Object.keys(achLists);
for (const pid of targets) {
  if (!/^[0-9A-Za-z]{12}$/.test(pid)) {
    console.log(`pid 形式でないためスキップ: ${pid}`);
    continue;
  }
  const file = join(achDir, pid + '.json');
  if (!Object.prototype.hasOwnProperty.call(achLists, pid)) {
    if (existsSync(file)) { unlinkSync(file); removed++; }
    continue;
  }
  writeFileSync(file, JSON.stringify({ list: resolveAchList(achLists[pid]) }));
  written++;
}
if (!only) {
  // マスターから消えたゲームの分割ファイルは残さない
  for (const f of readdirSync(achDir)) {
    if (f.endsWith('.json') && !Object.prototype.hasOwnProperty.call(achLists, f.slice(0, -5))) {
      unlinkSync(join(achDir, f));
      removed++;
    }
  }
}

const indexJson = JSON.stringify(index);
writeFileSync(join(outRoot, 'ach-index.json'), indexJson);

if (migrate) {
  for (const f of ['ach-lists.json', 'ach-lists.json.gz']) {
    const p = join(ROOT, f);
    if (existsSync(p)) { unlinkSync(p); console.log(`削除: ${f}`); }
  }
}

console.log(`マスター ${Object.keys(achLists).length} ゲーム / 実績総数 ${totalAch}`);
console.log(`ach/ 書き出し ${written} ファイル / 削除 ${removed} ファイル`);
console.log(`ach-index.json ${Object.keys(index).length} ゲーム / ${indexJson.length} bytes`);
