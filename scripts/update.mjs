// Xboxセール情報 自動更新スクリプト（依存ライブラリなし / Node 18+）
// 1. カタログユニバース（catalog-universe.json: browse-all の親＋アドオン全件）＋
//    xbox.com セールチャンネル（gamedeals、新着補完）から対象商品IDを取得（和集合）。
//    旧方式（MSストア セールページ走査＋親ごとのアドオン列挙）へは環境変数 SCAN_MODE=legacy で戻せる。
// 2. DisplayCatalog API で全件価格チェックし、割引>0 のものだけ掲載する
// 3. index.html の ITEMS / PREV_IDS / 日時・件数・出典表記を差し替える
// 4. 価格履歴（price-history.json）に今日の価格を記録し、グラフ用データを index.html へ埋め込む
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = join(ROOT, 'index.html');

const DEALS_URL = 'https://www.microsoft.com/ja-jp/store/deals/games/xbox';
const DEALS_URL_US = 'https://www.microsoft.com/en-us/store/deals/games/xbox';
const CATALOG = 'https://displaycatalog.mp.microsoft.com/v7.0/products';
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Accept-Language': 'ja-JP' };
// セール発見方式。既定はカタログ全件価格チェック（catalog）。
// 旧方式（MSストア セールページ＋親ごとのアドオン列挙）へ戻すときは SCAN_MODE=legacy。
const SCAN_MODE = process.env.SCAN_MODE === 'legacy' ? 'legacy' : 'catalog';
const T0 = Date.now();
const elapsed = () => `${((Date.now() - T0) / 1000).toFixed(0)}s`;
const FULL_SWEEP = process.env.ADDON_UNIVERSE === 'full';

// 表紙の掲載が見送られた商品（内容チェックで弾かれたもの）。タイトル表示のプレースホルダになる
const NO_COVER = new Set(['9PGL25P5ZCSJ', '9PF0B4L7Q9D6', '9NLJVL7RC4JR', '9N951JR9T3FX', '9NSW13NTBJHW', '9MSVPJCHHRPR', 'C52WCN7GNXR3']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchRetry(url, opts = {}, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, opts);
      if (res.ok) return res;
      last = new Error(`HTTP ${res.status} ${url}`);
    } catch (e) { last = e; }
    await sleep(1000 * (i + 1));
  }
  throw last;
}

// 文字列内を考慮しながら [ ... ] の範囲を取り出す
function extractArray(html, marker) {
  const start = html.indexOf(marker);
  if (start < 0) throw new Error(`marker not found: ${marker}`);
  const open = html.indexOf('[', start);
  let depth = 0, inStr = false, esc = false;
  for (let i = open; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return { text: html.slice(open, i + 1), open, close: i };
  }
  throw new Error(`array not closed: ${marker}`);
}

// ---- ソース: Microsoft Store セール一覧ページ ----
async function fetchDealsIds(baseUrl = DEALS_URL) {
  // MS側の応答で totalProducts が揺れる（例: 2275 と 2181 が混在し、ページの並びも
  // 応答ごとにずれる）ため、1回の走査では取りこぼす。最大3回走査して和集合を取る。
  const ids = [];
  const seen = new Set();
  let total = 0;
  for (let sweep = 0; sweep < 3; sweep++) {
    const before = seen.size;
    for (let skip = 0; skip < 10000 && (total === 0 || skip <= total); skip += 50) {
      const url = skip === 0 ? baseUrl : `${baseUrl}?skip=${skip}`;
      const res = await fetchRetry(url, { headers: UA });
      const html = await res.text();
      const t = Number(html.match(/"totalProducts":(\d+)/)?.[1] || 0);
      if (t > total) total = t;
      for (const m of html.matchAll(/\\?"productId\\?":\\?"([0-9A-Za-z]{12})\\?"/g)) {
        const id = m[1].toUpperCase();
        if (!seen.has(id)) { seen.add(id); ids.push(id); }
      }
    }
    if (seen.size === before) break;
  }
  return { ids, total: total || ids.length };
}

// ---- DisplayCatalog で商品情報を補完 ----
function isGpDeal(av) {
  return (av.Properties?.MerchandisingTags || []).includes('LegacyDiscountGold');
}
function pickPriceAndDates(product, currency = 'JPY') {
  let best = null;
  for (const dsa of product.DisplaySkuAvailabilities || []) {
    if (dsa.Sku?.SkuType !== 'full') continue;
    for (const av of dsa.Availabilities || []) {
      if (isGpDeal(av)) continue;
      const price = av.Price || av.OrderManagementData?.Price;
      if (!price || price.CurrencyCode !== currency || !(price.MSRP > 0)) continue;
      if (!(av.Actions || []).includes('Purchase')) continue;
      if (!best || price.ListPrice < best.price.ListPrice) best = { price, cond: av.Conditions || {} };
    }
  }
  return best;
}
function pickGpPrice(product, currency = 'JPY') {
  let best = null;
  for (const dsa of product.DisplaySkuAvailabilities || []) {
    if (dsa.Sku?.SkuType !== 'full') continue;
    for (const av of dsa.Availabilities || []) {
      if (!isGpDeal(av)) continue;
      const price = av.Price || av.OrderManagementData?.Price;
      if (!price || price.CurrencyCode !== currency || !(price.MSRP > 0)) continue;
      if (!(av.Actions || []).includes('Purchase')) continue;
      if (!best || price.ListPrice < best.price.ListPrice) best = { price, cond: av.Conditions || {} };
    }
  }
  return best;
}
// PC専用（Windowsのみで遊べる）商品かどうかをカタログのプラットフォーム情報で判定する。
// 優先順位: SKUパッケージの PlatformDependencies → 機能属性の ApplicablePlatforms → タイトル表記。
// Xbox 側の痕跡があれば PC専用ではない（Play Anywhere 等）。判定材料が無いものは本体側に残す。
function pickPcOnly(product, jaTitle, enTitle) {
  const pkg = new Set();
  for (const dsa of product.DisplaySkuAvailabilities || []) {
    for (const pk of dsa?.Sku?.Properties?.Packages || []) {
      for (const dep of pk.PlatformDependencies || []) pkg.add(dep.PlatformName);
    }
  }
  if (pkg.size) return pkg.has('Windows.Desktop') && !pkg.has('Windows.Xbox');
  const attr = new Set();
  for (const a of product.Properties?.Attributes || []) {
    for (const v of a.ApplicablePlatforms || []) attr.add(v);
  }
  if (attr.size) return attr.has('Desktop') && !attr.has('Xbox');
  return /windows|\(pc\)|pc版/i.test(jaTitle || '') || /windows pc|\(pc\)/i.test(enTitle || '');
}

// xbox.com の商品データ（emerald）から「一緒にプレイする」欄 = availableOn を一括取得する。
// Ubisoft の PC版エディション SKU など、DisplayCatalog のプラットフォーム情報では
// Xbox 側の痕跡が残ってしまう商品を、ストア表示どおりの対応機種で判定するための補助材料。
// 取得に失敗した分は判定材料なしとして扱い、従来ルールのみで継続する。
async function fetchAvailableOnMap(ids) {
  const map = new Map();
  let next = 0;
  const worker = async () => {
   while (next < ids.length) {
    const k = next; next += 25;
    try {
      const res = await fetchRetry('https://emerald.xboxservices.com/xboxcomfd/products?locale=ja-JP', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-MS-API-Version': '1.0',
          'MS-CV': 'q8vT2kLm9xR4sN6p.0',
          'x-xbl-client-name': 'xbox.com',
          'x-xbl-client-type': 'web',
          'X-XBL-Contract-Version': '3',
          'x-xbl-market': 'JP',
          Origin: 'https://www.xbox.com',
          Referer: 'https://www.xbox.com/ja-JP/games',
          'User-Agent': UA['User-Agent'],
        },
        body: JSON.stringify({ productIds: ids.slice(k, k + 25) }),
      });
      const data = await res.json();
      for (const s of data?.productSummaries || []) {
        if (s.productId && Array.isArray(s.availableOn)) map.set(String(s.productId).toUpperCase(), s.availableOn);
      }
    } catch { /* このバッチは材料なしで継続 */ }
   }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return map;
}
// availableOn が PC のみ（Xbox 本体が無い）なら PC専用。XCloud / Handheld は本体扱いしない。
function availableOnPcOnly(a) {
  return Array.isArray(a) && a.includes('PC') && !a.includes('XboxOne') && !a.includes('XboxSeriesX');
}

// ---- ソース追加: xbox.com セールチャンネル（DynamicChannel.gamedeals） ----
// emerald FD の browse を EncodedCT でページングして全IDを取る。MSストアの
// セール一覧に載らない DLC / PC版などが含まれるため、呼び出し側で和集合にする。
const CHANNEL_URL = 'https://emerald.xboxservices.com/xboxcomfd/browse';
async function fetchChannelPage(locale, market, ct, channelId = 'DynamicChannel.gamedeals', channelKey = 'DYNAMICCHANNEL.GAMEDEALS') {
  // 応答に channels が欠けることがあるため、パースまで含めて再試行する
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetchRetry(`${CHANNEL_URL}?locale=${locale}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-MS-API-Version': '1.1',
          'MS-CV': 'q8vT2kLm9xR4sN6p.0',
          'x-xbl-client-name': 'xbox.com',
          'x-xbl-client-type': 'web',
          'X-XBL-Contract-Version': '3',
          'x-xbl-market': market,
          Origin: 'https://www.xbox.com',
          Referer: `https://www.xbox.com/${locale}/games/browse/${channelId}`,
          'User-Agent': UA['User-Agent'],
        },
        body: JSON.stringify({
          ChannelId: channelId,
          Filters: null,
          ReturnFilters: false,
          ChannelKeyToBeUsedInResponse: channelKey,
          EncodedCT: ct,
        }),
      });
      const data = await res.json();
      // キーは "DYNAMICCHANNEL.GAMEDEALS" のようなドット込みの1つの文字列
      const ch = data?.channels?.[channelKey];
      if (ch) return ch;
      last = new Error('チャンネル応答に channels がありません');
    } catch (e) { last = e; }
    await sleep(1000 * (i + 1));
  }
  throw last;
}
async function fetchChannelIds(locale = 'ja-JP', market = 'JP', channelId = 'DynamicChannel.gamedeals', channelKey = 'DYNAMICCHANNEL.GAMEDEALS') {
  const ids = [];
  const seen = new Set();
  let ct = null;
  for (let page = 0; page < 200; page++) {
    const ch = await fetchChannelPage(locale, market, ct, channelId, channelKey);
    for (const p of ch.products || []) {
      const id = String(p.productId || '').toUpperCase();
      if (id && !seen.has(id)) { seen.add(id); ids.push(id); }
    }
    ct = ch.encodedCT || null;
    if (!ct) break;
    let hasMore = false;
    try { hasMore = !!JSON.parse(Buffer.from(ct, 'base64').toString('utf8')).HasMore; } catch { hasMore = false; }
    if (!hasMore) break;
    await sleep(300);
  }
  return ids;
}
function unionIds(base, extra) {
  const seen = new Set(base);
  let added = 0;
  for (const id of extra) {
    if (!seen.has(id)) { seen.add(id); base.push(id); added++; }
  }
  return added;
}

async function fetchGpDealIds(locale = 'ja-JP') {
  const res = await fetchRetry(`https://www.xbox.com/${locale}/xbox-game-pass/deals/JS/deals-bigids.js`, { headers: UA });
  const js = await res.text();
  const m = js.match(/fullGameArray\s*=\s*\[([^\]]*)\]/);
  if (!m) throw new Error('GPセールID一覧の形式が変わっています');
  return [...m[1].matchAll(/"([0-9A-Z]{12})"/g)].map((x) => x[1]);
}
function pickImage(lp) {
  const imgs = lp.Images || [];
  for (const purpose of ['Poster', 'BoxArt', 'FeaturePromotionalSquareArt']) {
    const hit = imgs.find((i) => i.ImagePurpose === purpose);
    if (hit?.Uri) return `https:${hit.Uri}?w=512`;
  }
  return null;
}
// コンパクト表示用の四角画像。製品IDで引ける形（SQIMG）で index.html に埋め込む。
// 共通プレフィックスと ?w=256 はクライアント側で付けるため省略して格納する。
const SQIMG = {};
function pickSquareImage(lp) {
  const imgs = lp.Images || [];
  for (const purpose of ['BoxArt', 'FeaturePromotionalSquareArt']) {
    const hit = imgs.find((i) => i.ImagePurpose === purpose);
    if (hit?.Uri) {
      const url = `https:${hit.Uri}`;
      const prefix = 'https://store-images.s-microsoft.com/image/apps.';
      return url.startsWith(prefix) ? url.slice(prefix.length) : url;
    }
  }
  return null;
}
function pickGallery(lp) {
  const seen = new Set();
  const out = [];
  for (const i of lp.Images || []) {
    if (i.ImagePurpose !== 'Screenshot' || !i.Uri) continue;
    if (seen.has(i.Uri)) continue;
    seen.add(i.Uri);
    out.push(`https:${i.Uri}`);
    if (out.length >= 12) break;
  }
  return out;
}
function pickRating(product) {
  const ud = product?.MarketProperties?.[0]?.UsageData || [];
  const all = ud.find((u) => u.AggregateTimeSpan === 'AllTime') || ud[ud.length - 1];
  if (!all || !Number(all.RatingCount)) return null;
  return [Math.round(Number(all.AverageRating) * 10) / 10, Number(all.RatingCount)];
}
function bundledIds(product) {
  for (const dsa of product?.DisplaySkuAvailabilities || []) {
    const bs = dsa.Sku?.Properties?.BundledSkus;
    if (Array.isArray(bs) && bs.length) return bs.map((b) => String(b.BigId || '').toUpperCase()).filter(Boolean);
  }
  return [];
}
// インストール容量（MB）。DisplayCatalog のパッケージ情報から最大値を取る。
// MaxInstallSizeInBytes は 0 のことが多く、実質は MaxDownloadSizeInBytes が容量の目安になる。
// バンドルやクロスエンタイトルメント商品はパッケージ情報が無く null（表示なし）。
function pickSizeMb(product) {
  let best = 0;
  for (const dsa of product?.DisplaySkuAvailabilities || []) {
    if (dsa.Sku?.SkuType !== 'full') continue;
    for (const pk of dsa.Sku?.Properties?.Packages || []) {
      const v = Math.max(Number(pk.MaxInstallSizeInBytes) || 0, Number(pk.MaxDownloadSizeInBytes) || 0);
      if (v > best) best = v;
    }
  }
  return best > 0 ? Math.round(best / 1e6) : null;
}
// 無料（ListPrice 0）で購入できる availability。Game Pass 会員価格（LegacyDiscountGold）は除く。
// サブスク収録タイトルにも価格0の availability（Purchase のみ）があるため、原則は
// Fulfill 付きの0円 availability があるものだけを無料とする（実測: GP100件中、真の無料2件のみ該当）。
// トップ無料ページ掲載分（allowNoFulfill）は、Warzone 等 Fulfill 無しの無料タイトルがあるため、
// 有料の購入 availability が無い場合に限って無料として扱う（Minecraft 等の有料＋GP収録を除外）。
function pickFreePrice(product, currency = 'JPY', allowNoFulfill = false) {
  let best = null;
  let bestNoFulfill = null;
  let hasPaid = false;
  for (const dsa of product.DisplaySkuAvailabilities || []) {
    if (dsa.Sku?.SkuType !== 'full') continue;
    for (const av of dsa.Availabilities || []) {
      if (isGpDeal(av)) continue;
      const price = av.Price || av.OrderManagementData?.Price;
      if (!price || price.CurrencyCode !== currency) continue;
      const actions = av.Actions || [];
      if (price.ListPrice > 0 && actions.includes('Purchase') && actions.includes('Fulfill')) hasPaid = true;
      if (price.ListPrice !== 0 || !actions.includes('Purchase')) continue;
      const cand = { price, cond: av.Conditions || {} };
      if (actions.includes('Fulfill')) {
        if (!best || (price.MSRP || 0) > (best.price.MSRP || 0)) best = cand;
      } else if (!bestNoFulfill || (price.MSRP || 0) > (bestNoFulfill.price.MSRP || 0)) {
        bestNoFulfill = cand;
      }
    }
  }
  if (best) return best;
  if (allowNoFulfill && !hasPaid) return bestNoFulfill;
  return null;
}
const saneDate = (iso, minYear = 2000) => {
  if (!iso) return '';
  const y = Number(String(iso).slice(0, 4));
  return y >= minYear && y <= 2100 ? iso : '';
};
// 無料リスト構築：候補ID（セール発見＋アドオン母集団＋トップ無料ページ）から
// 価格0で購入できるものを集める。並びはトップ無料ページ順を先頭に、残りはタイトル順。
function buildFreeItems(candidateIds, catMap, enMap, opts) {
  const { currency, localePath, addonSet, gpSet, extras, gallery, topOrder } = opts;
  const topIdx = new Map((topOrder || []).map((id, i) => [id, i]));
  const seen = new Set();
  const out = [];
  for (const id of candidateIds) {
    if (seen.has(id) || id.startsWith('CFQ7TTC0')) continue;
    seen.add(id);
    const p = catMap.get(id);
    const lp = p?.LocalizedProperties?.[0];
    if (!p || !lp) continue;
    const picked = pickFreePrice(p, currency, topIdx.has(id));
    if (!picked) continue;
    const enTitle = enMap?.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
    const msrp = picked.price.MSRP || 0;
    const item = {
      id,
      t: lp.ProductTitle,
      en: enTitle,
      pub: lp.PublisherName || '',
      p: 0,
      m: msrp,
      pct: msrp > 0 ? 100 : 0,
      end: saneDate(picked.cond.EndDate),
      url: `https://www.xbox.com/${localePath}/games/store/${slugify(enTitle)}/${id}`,
      start: saneDate(picked.cond.StartDate),
    };
    const img = NO_COVER.has(id) ? null : pickImage(lp);
    if (img) item.img = img;
    if (gallery && !gallery[id]) { const g = pickGallery(lp); if (g.length) gallery[id] = g; }
    if (gpSet && gpSet.has(id)) item.gp = 1;
    const rt = pickRating(p);
    if (rt) item.rt = rt;
    if ((addonSet && addonSet.has(id)) || isStandaloneDlc(lp.ProductTitle, enTitle)) item.dlc = 1;
    if (bundledIds(p).length) item.bnd = 1;
    const sz = pickSizeMb(p);
    if (sz) item.sz = sz;
    const x = extras && extras[id];
    if (x) item.x = x;
    out.push(item);
  }
  out.sort((a, b) => {
    const ai = topIdx.has(a.id) ? topIdx.get(a.id) : Infinity;
    const bi = topIdx.has(b.id) ? topIdx.get(b.id) : Infinity;
    if (ai !== bi) return ai - bi;
    return String(a.t).localeCompare(String(b.t), 'ja');
  });
  return out;
}
// Game Pass 終了予定日（公式 emerald 商品情報の passMetadata exitDateUTC）。
// まもなく終了 sigl には日付が無いため、終了予定タイトル分だけここから取る。
async function fetchPassExitMap(ids) {
  const map = new Map();
  for (let k = 0; k < ids.length; k += 25) {
    try {
      const res = await fetchRetry('https://emerald.xboxservices.com/xboxcomfd/products?locale=ja-JP', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-MS-API-Version': '1.0',
          'MS-CV': 'q8vT2kLm9xR4sN6p.0',
          'x-xbl-client-name': 'xbox.com',
          'x-xbl-client-type': 'web',
          'X-XBL-Contract-Version': '3',
          'x-xbl-market': 'JP',
          Origin: 'https://www.xbox.com',
          Referer: 'https://www.xbox.com/ja-JP/games',
          'User-Agent': UA['User-Agent'],
        },
        body: JSON.stringify({ productIds: ids.slice(k, k + 25) }),
      });
      const data = await res.json();
      for (const ps of data?.productSummaries || []) {
        const exits = Object.values(ps.passMetadataByPassProductId || {})
          .map((v) => v?.exitDateUTC)
          .filter((d) => d && new Date(d).getTime() > Date.now() - 86400000)
          .sort();
        if (ps.productId && exits.length) map.set(String(ps.productId).toUpperCase(), exits[0]);
      }
    } catch { /* 取れなければ日付なしで継続 */ }
  }
  return map;
}
function slugify(en) {
  const s = en.toLowerCase().replace(/[''’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'x';
}
async function fetchCatalog(ids, lang, market = 'JP') {
  // カタログ全件（約3万件）でも数分で終わるよう 6 並列で引く
  const map = new Map();
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const i = next; next += 50;
      const chunk = ids.slice(i, i + 50);
      const res = await fetchRetry(`${CATALOG}?bigIds=${chunk.join(',')}&market=${market}&languages=${lang}`, { headers: UA });
      const j = await res.json();
      for (const p of j.Products || []) {
        // 全件保持するとメモリを圧迫するため、使うフィールドだけ残す
        const lp0 = p.LocalizedProperties?.[0];
        if (lp0) p.LocalizedProperties = [{ ProductTitle: lp0.ProductTitle, PublisherName: lp0.PublisherName, DeveloperName: lp0.DeveloperName, Images: lp0.Images }];
        if (p.MarketProperties?.length > 1) p.MarketProperties = [p.MarketProperties[0]];
        map.set(p.ProductId, p);
        if (!NO_COVER.has(p.ProductId)) {
          const sq = pickSquareImage(p.LocalizedProperties?.[0] || {});
          if (sq) SQIMG[p.ProductId] = sq;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return map;
}

// ---- ソース追加: ゲームごとのアドオン（ProductAddOns_<商品ID>） ----
// 親ゲームごとに xbox.com の「このゲームのアドオン」コレクションを引き、
// アドオンの商品IDを和集合で集める。DLCセールは本体のセール一覧に載らない
// ことが多いための発見専用ソースで、価格・割引の判定は DisplayCatalog 側で行う。
async function fetchAddonIds(parentIds, locale = 'ja-JP', market = 'JP') {
  const found = new Set();
  const parentsWithAddons = new Set();
  let idx = 0, done = 0;
  const worker = async () => {
    while (idx < parentIds.length) {
      const pid = parentIds[idx++];
      const key = `PRODUCTADDONS_${pid}`;
      let ct = null;
      for (let page = 0; page < 20; page++) {
        let ch = null;
        for (let t = 0; t < 3 && !ch; t++) {
          try {
            const res = await fetchRetry(`${CHANNEL_URL}?locale=${locale}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-MS-API-Version': '1.1',
                'MS-CV': 'q8vT2kLm9xR4sN6p.0',
                'x-xbl-client-name': 'xbox.com',
                'x-xbl-client-type': 'web',
                'X-XBL-Contract-Version': '3',
                'x-xbl-market': market,
                Origin: 'https://www.xbox.com',
                Referer: `https://www.xbox.com/${locale}/games`,
                'User-Agent': UA['User-Agent'],
              },
              body: JSON.stringify({
                ChannelId: `ProductAddOns_${pid}`,
                Filters: null,
                ReturnFilters: false,
                ChannelKeyToBeUsedInResponse: key,
                EncodedCT: ct,
              }),
            });
            const data = await res.json();
            ch = data?.channels?.[key] || null;
          } catch { /* 応答が欠ける場合は再試行する */ }
          if (!ch) await sleep(500 * (t + 1));
        }
        if (!ch) break;
        for (const p of ch.products || []) {
          const id = String(p.productId || '').toUpperCase();
          if (id) found.add(id);
        }
        if ((ch.products || []).length > 0) parentsWithAddons.add(pid);
        ct = ch.encodedCT || null;
        if (!ct) break;
        let dec;
        try { dec = JSON.parse(Buffer.from(ct, 'base64').toString('utf8')); } catch { break; }
        if (!dec.HasMore) break;
      }
      if (++done % 1000 === 0) console.log(`DLC発見中: 親 ${done}/${parentIds.length} 件 / アドオン ${found.size} 件`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { found, parentsWithAddons };
}

// ---- 総当たり用: xbox.com「すべてのゲーム」ブラウズ全件の商品ID ----
// ブラウズページは ChannelId なし（fetchBrowseAll）で全カタログ（約17,000件）を返す。
// 週2回の総当たり実行（ADDON_UNIVERSE=full）でのみ使い、親ゲームの母集団に加える。
async function fetchBrowseAllIds(locale = 'ja-JP', market = 'JP') {
  // 並列化のため encodedCT を偽造して飛ばし読みすると約12%を取りこぼす（実測）のを確認済み。
  // 確実に全件そろう逐次ページング（返却された encodedCT をそのまま渡す）を使う。
  const ids = new Set();
  const key = 'BROWSE_CHANNELID=_FILTERS=';
  let ct = null;
  for (let page = 0; page < 1200; page++) {
    let ch = null;
    for (let t = 0; t < 3 && !ch; t++) {
      try {
        const res = await fetchRetry(`${CHANNEL_URL}?locale=${locale}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-MS-API-Version': '1.1',
            'MS-CV': 'q8vT2kLm9xR4sN6p.0',
            'x-xbl-client-name': 'xbox.com',
            'x-xbl-client-type': 'web',
            'X-XBL-Contract-Version': '3',
            'x-xbl-market': market,
            Origin: 'https://www.xbox.com',
            Referer: `https://www.xbox.com/${locale}/games/browse`,
            'User-Agent': UA['User-Agent'],
          },
          body: JSON.stringify({ ChannelId: null, Filters: null, ReturnFilters: false, ChannelKeyToBeUsedInResponse: key, EncodedCT: ct }),
        });
        const data = await res.json();
        ch = data?.channels?.[key] || null;
      } catch { /* 応答が欠ける場合は再試行する */ }
      if (!ch) await sleep(500 * (t + 1));
    }
    if (!ch) break;
    for (const p of ch.products || []) {
      const id = String(p.productId || '').toUpperCase();
      if (id) ids.add(id);
    }
    if (page % 200 === 199) console.log(`ブラウズ全件取得中: ${ids.size} 件`);
    ct = ch.encodedCT || null;
    if (!ct) break;
    let dec;
    try { dec = JSON.parse(Buffer.from(ct, 'base64').toString('utf8')); } catch { break; }
    if (!dec.HasMore) break;
  }
  return ids;
}

// ---- カタログユニバース（catalog-universe.json） ----
// parents: browse-all 全製品（JP/US 和集合）/ addons: 親ごとのアドオン列挙で発見済みの全アドオン。
// 日次スキャンはこの全ID＋gamedeals を DisplayCatalog で価格チェックする。
// 更新は週2回の総当たり（ADDON_UNIVERSE=full）だけが行う。旧 addon-universe.json は
// legacy 方式用に並行して書き続ける。
function loadCatalogUniverse() {
  try {
    const j = JSON.parse(readFileSync(join(ROOT, 'catalog-universe.json'), 'utf8'));
    return {
      parents: new Set((j.parents || []).map((x) => String(x).toUpperCase())),
      addons: new Set((j.addons || []).map((x) => String(x).toUpperCase())),
    };
  } catch { /* 無ければ旧 addon-universe.json からアドオンだけ引き継ぐ */ }
  let addons = new Set();
  try { addons = new Set(JSON.parse(readFileSync(join(ROOT, 'addon-universe.json'), 'utf8')).map((x) => String(x).toUpperCase())); } catch { addons = new Set(); }
  return { parents: new Set(), addons };
}
function saveCatalogUniverse(parents, addons) {
  writeFileSync(join(ROOT, 'catalog-universe.json'),
    JSON.stringify({ updated: new Date().toISOString(), parents: [...parents].sort(), addons: [...addons].sort() }));
  writeFileSync(join(ROOT, 'addon-universe.json'), JSON.stringify([...addons]));
  console.log(`カタログユニバース保存: 親 ${parents.size} 件 / アドオン ${addons.size} 件`);
}

// ---- Game Pass 収録タイトル（公式カタログのリスト群） ----
const GP_SIGLS = [
  'f6f1f99f-9b49-4ccd-b3bf-4d9767a77f5e', // コンソール全タイトル
  '609d944c-d395-4c0a-9ea4-e9f39b52c1ad', // PC 全タイトル
  'b8900d09-a491-44cc-916e-32b5acae621b', // EA Play（コンソール）
  '1d33fbb9-b895-4732-a8ca-a55c8b99fa2c', // EA Play（PC）
  'aed03b50-b954-4ee4-a426-fe1686b64f85', // Ubisoft+（コンソール）
  '7def2ea6-d4d8-405b-83cf-4e7229a7bf93', // Ubisoft+（PC）
];
async function fetchGamePassIds(market = 'JP', langTag = 'ja-jp') {
  const set = new Set();
  for (const id of GP_SIGLS) {
    try {
      const res = await fetchRetry(`https://catalog.gamepass.com/sigls/v2?id=${id}&language=${langTag}&market=${market}`, { headers: UA });
      const j = await res.json();
      for (const x of j || []) if (x && x.id) set.add(String(x.id).toUpperCase());
    } catch (e) { console.log(`Game Passリスト取得に失敗 (${id}): ${e.message}`); }
  }
  return set;
}

// ---- XBOX Game Pass チェック用：プラン別 sigl（xbox.com の xgpcatPopulate-2025.js の guidAmpt から取得） ----
// v2 応答は先頭が sigl メタ情報で、[1] 以降が {id} の配列。件数は 2026-12-06 に検証：
// Ultimate 97c6c862… 841件 = コンソール＋PC の和集合、Premium 09a72c0d… 522件、Essential 34031711… 97件。
// Essential ⊂ Premium ⊂ Ultimate（検証済み）。EA Play / Ubisoft+ は Ultimate に含まれる。
const GP_PLAN_SIGLS = {
  ult: ['97c6c862-d28a-4907-a3d5-c401f2296a53'],
  prem: ['09a72c0d-c466-426a-9580-b78955d8173a'],
  ess: ['34031711-5a70-4196-bab7-45757dc2294e'],
  pcgp: ['609d944c-d395-4c0a-9ea4-e9f39b52c1ad'],
  ea: ['b8900d09-a491-44cc-916e-32b5acae621b', '1d33fbb9-b895-4732-a8ca-a55c8b99fa2c'],
  ubi: ['aed03b50-b954-4ee4-a426-fe1686b64f85', '7def2ea6-d4d8-405b-83cf-4e7229a7bf93'],
};
// まもなく終了（公式「まもなく終了」リスト。sigl 応答に日付は無いため日付なしで表示）
const GP_LEAVING_SIGLS = ['393f05bf-e596-4ef6-9487-6d4fa0eab987', 'cc7fc951-d00f-410e-9e02-5e4628e04163'];
// 近日追加（公式 coming soon リスト。追加予定日は sigl 応答に無く、発売日が未来のものだけその日付を表示）
const GP_COMING_SIGLS = ['095bda36-f5cd-43f2-9ee1-0a72f371fb96', '4165f752-d702-49c8-886b-fb57936f6bae', 'f7534504-9c98-45aa-b8e9-95670783bc03'];
// Ubisoft+ Premium（単独プラン）の Xbox 向け対応ソフト。xbox.com の
// /games/all-games に IncludedInSubscription=CFQ7TTC0QH5H の絞り込みを掛けたものと
// 同じ emerald browse（Filters は Base64 化した JSON）で取得する。Game Pass の
// sigl には出てこないため別途取得する。2026-12-09 に検証：フィルタのみで
// UBISOFT-PLUS チャンネル 102件のうち 101件を再現（欠けた1件はページングの揺れの
// 可能性）。PlayWith を併記するとサーバー側 AND 扱いで Series X|S 専用タイトルが
// 落ちる（82件）ため付けない。

async function fetchSiglIds(id, market = 'JP', langTag = 'ja-jp') {
  const set = new Set();
  const res = await fetchRetry(`https://catalog.gamepass.com/sigls/v2?id=${id}&language=${langTag}&market=${market}`, { headers: UA });
  const j = await res.json();
  for (const x of j || []) if (x && x.id) set.add(String(x.id).toUpperCase());
  return set;
}
async function fetchGamePassPlans(market = 'JP', langTag = 'ja-jp') {
  const plans = {};
  for (const [key, ids] of Object.entries(GP_PLAN_SIGLS)) {
    const set = new Set();
    for (const id of ids) {
      try { for (const x of await fetchSiglIds(id, market, langTag)) set.add(x); }
      catch (e) { console.log(`Game Passプラン取得に失敗 (${key}/${id}): ${e.message}`); }
    }
    plans[key] = set;
    console.log(`Game Passプラン ${key}: ${set.size} 件`);
  }
  return plans;
}
async function fetchSiglUnion(ids, market = 'JP', langTag = 'ja-jp') {
  const set = new Set();
  for (const id of ids) {
    try { for (const x of await fetchSiglIds(id, market, langTag)) set.add(x); }
    catch (e) { console.log(`sigl取得に失敗 (${id}): ${e.message}`); }
  }
  return set;
}

// ---- DLC単品の推定（カタログに種別項目が無いためタイトルから判定。本体・バンドルは除外） ----
const DLC_KW = /(アップグレード|アドオン|シーズンパス|拡張|エクスパンション|追加コンテンツ|追加シナリオ|upgrade|add-on|add on|season pass|expansion|\bdlc\b)/i;
const BUNDLE_KW = /(バンドル|コレクション|bundle|collection)/i;
function isStandaloneDlc(title, enTitle) {
  const s = `${title} ${enTitle || ''}`;
  if (s.includes('+')) return false;
  if (BUNDLE_KW.test(s)) return false;
  return DLC_KW.test(s);
}

function nowJstLabel() {
  const parts = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${v.year}年${Number(v.month)}月${Number(v.day)}日 ${v.hour}:${v.minute}`;
}
const fmtNum = (n) => n.toLocaleString('en-US');

// JST の yyyy-mm-dd
function jstDateOf(date) {
  const parts = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${v.year}-${v.month}-${v.day}`;
}

// ---- XBOXニュース収集（XBOXニュースチェック用、2026-12-07 追加 / 2026-12-10 第1回拡張） ----
// 取得元: Xbox Wire（英/日RSS）・Pure Xbox（RSS）・Windows Central（RSS、Xbox関連のみ）・
// TrueAchievements / XboxAchievements（両サイトとも直RSSがCloudflareで弾かれるため Google News RSS 経由）・
// IGN Japan（feed.xml、Xbox関連のみ）・IGN（直RSSは Actions から 403 のため Google News RSS 経由）・4Gamer（RDF、Xbox関連のみ）・
// ファミ通（直RSSがないため Google News RSS 経由、site:famitsu.com Xbox）・GAME Watch（RDF、Xbox関連のみ）・
// AUTOMATON（Xboxカテゴリのみ）・doope（Xboxカテゴリのみ、Actions からは 0 件）・
// 分類: end=サーバー終了・配信終了 / ach=実績情報 / all=最新情報のみ。
// 保持期間 30日・上限400件。タイトル正規化による同一ストーリーのまとめ表示あり（代表記事に r として関連記事を保持）。
// サムネイルは media:thumbnail / media:content / enclosure / 本文内 img から取得し i に格納。
// 日本語ソースには j:1 を付与。NEWS_ONLY=1 で実行すると NEWS_ITEMS だけ再取得して差し替える（セール本体不変）。
const NEWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
function newsDecodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}
function newsStripTags(s) {
  let t = String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  // description にエスケープされた HTML（&lt;img ...&gt; 等）が入るため、デコード→タグ除去を繰り返す。
  // タグ除去を先にやると &lt;img ...&gt; がデコード後に生タグとして残ってしまう。
  for (let i = 0; i < 3; i++) t = newsDecodeEntities(t).replace(/<[^>]+>/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}
function newsTag(block, name) {
  const m = block.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1] : '';
}
function newsThumb(b) {
  let m = b.match(/<media:thumbnail[^>]*url="([^"]+)"/i);
  if (m) return m[1];
  m = b.match(/<media:content[^>]*(?:medium="image"|type="image\/[^"]*")[^>]*url="([^"]+)"/i)
    || b.match(/<media:content[^>]*url="([^"]+)"[^>]*(?:medium="image"|type="image\/[^"]*")/i);
  if (m) return m[1];
  m = b.match(/<enclosure[^>]*type="image\/[^"]*"[^>]*url="([^"]+)"/i)
    || b.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image\/[^"]*"/i);
  if (m) return m[1];
  const html = newsDecodeEntities(newsTag(b, 'content:encoded') || newsTag(b, 'description') || '');
  m = html.match(/<img[^>]+src="([^"]+)"/i);
  return m ? m[1] : '';
}
function parseNewsRss(xml) {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/g) || xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  for (const b of blocks) {
    let link = newsDecodeEntities(newsTag(b, 'link'));
    if (!link) { const lm = b.match(/<link[^>]*href="([^"]+)"/); if (lm) link = lm[1]; }
    const cats = [...b.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/g)].map((m) => newsStripTags(m[1]));
    for (const m of b.matchAll(/<dc:subject>([\s\S]*?)<\/dc:subject>/g)) cats.push(newsStripTags(m[1]));
    items.push({
      title: newsStripTags(newsTag(b, 'title')),
      link,
      date: newsTag(b, 'pubDate') || newsTag(b, 'updated') || newsTag(b, 'published') || newsTag(b, 'dc:date') || '',
      desc: newsStripTags(newsTag(b, 'description') || newsTag(b, 'summary') || ''),
      cats,
      sourceName: newsStripTags(newsTag(b, 'source')),
      img: newsThumb(b),
      raw: b,
    });
  }
  return items;
}
async function fetchNewsText(url, ms = 25000) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': NEWS_UA, Accept: 'application/rss+xml, application/json, text/html;q=0.8' }, signal: ctl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(to); }
}
const NEWS_END_RE = /(servers?\s+(are\s+)?(shut|clos|sunset)|shutting down|server closure|delist|leaving (xbox )?game pass|removed from (xbox )?game pass|online (services|features|support).{0,30}(end|clos|discontinu)|discontinu(e|ed|ing) (the )?(online|server)|will be removed|sunset(s|ting)?\b|closes? (its|their) servers|end of service)/i;
const NEWS_END_JA_RE = /(配信終了|サービス終了|サーバー終了|サーバー閉鎖|販売終了|配信を終了|サービスを終了)/;
const NEWS_ACH_RE = /(achievement|gamerscore|\b\d{3,4}g\b)/i;
const NEWS_ACH_JA_RE = /実績/;
// 第2回：新カテゴリ rev / free / upd / feat / jp
const NEWS_REV_RE = /(review|レビュー|クロスレビュー|verdict)/i;
const NEWS_FREE_RE = /(free play|フリープレイ|無料(プレイ|配布|体験|トライアル|で遊べる)|free weekend|週末無料|free to play|games with gold)/i;
const NEWS_UPD_RE = /(patch|パッチノート|アップデート|update|hotfix|シーズン|season \d|バージョンアップ)/i;
const NEWS_FEAT_RE = /(interview|インタビュー|特集|開発秘話|コラム|behind the scenes|deep dive|開発者)/i;
const NEWS_JP_RE = /(国内発売|日本発売|日本で発売|国内版|日本上陸|発売日決定)/;
const NEWS_JP_REL_RE = /(発売決定|発売日)/;
function classifyNews(title, desc, source) {
  const text = title + ' ' + (desc || '');
  if (NEWS_END_RE.test(text) || NEWS_END_JA_RE.test(text)) return 'end';
  if (NEWS_ACH_RE.test(title) || NEWS_ACH_JA_RE.test(title)) return 'ach';
  if (NEWS_REV_RE.test(title)) return 'rev';
  if (NEWS_FREE_RE.test(title)) return 'free';
  if (NEWS_UPD_RE.test(title)) return 'upd';
  if (NEWS_FEAT_RE.test(title)) return 'feat';
  if (NEWS_JP_RE.test(title)) return 'jp';
  if (NEWS_JP_SOURCES.has(source) && NEWS_JP_REL_RE.test(title)) return 'jp';
  return 'all';
}
// 日本語記事判定（ソース基準）。
const NEWS_JP_SOURCES = new Set(['Xbox Wire JA', 'IGN Japan', '4Gamer', 'ファミ通', 'GAME Watch', 'AUTOMATON', 'doope']);
function newsNormTitle(t) {
  return String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}
async function fetchNewsItems() {
  const out = [];
  const push = (source, title, link, dateStr, desc, img) => {
    if (!title || !link) return;
    const d = new Date(dateStr);
    if (isNaN(d)) return;
    const n = { t: title, u: link, s: source, d: d.toISOString(), c: classifyNews(title, desc, source), p: (desc || '').slice(0, 140) };
    if (img) n.i = img;
    if (NEWS_JP_SOURCES.has(source)) n.j = 1;
    out.push(n);
  };
  for (const [url, label] of [['https://news.xbox.com/en-us/feed/', 'Xbox Wire'], ['https://news.xbox.com/ja-jp/feed/', 'Xbox Wire JA']]) {
    try {
      const items = parseNewsRss(await fetchNewsText(url));
      for (const it of items.slice(0, 20)) push(label, it.title, it.link, it.date, it.desc, it.img);
    } catch (e) { console.log(`ニュース取得失敗 (${label} ${url}): ${e.message}`); }
  }
  try {
    const items = parseNewsRss(await fetchNewsText('https://www.purexbox.com/feeds/news'));
    for (const it of items.slice(0, 30)) push('Pure Xbox', it.title, it.link, it.date, it.desc, it.img);
  } catch (e) { console.log(`ニュース取得失敗 (Pure Xbox): ${e.message}`); }
  try {
    const items = parseNewsRss(await fetchNewsText('https://www.windowscentral.com/rss'));
    const keep = items.filter((it) => /xbox|game ?pass/i.test(it.title + ' ' + it.desc + ' ' + it.cats.join(' ')));
    for (const it of keep.slice(0, 30)) push('Windows Central', it.title, it.link, it.date, it.desc, it.img);
  } catch (e) { console.log(`ニュース取得失敗 (Windows Central): ${e.message}`); }
  try {
    // IGN Japan は feed.xml、カテゴリ/キーワードで Xbox 関連のみ
    const items = parseNewsRss(await fetchNewsText('https://jp.ign.com/feed.xml'));
    const keep = items.filter((it) => it.cats.some((c) => /xbox/i.test(c)) || /xbox|エックスボックス|game ?pass/i.test(it.title + ' ' + it.desc));
    for (const it of keep.slice(0, 40)) push('IGN Japan', it.title, it.link, it.date, it.desc, it.img);
  } catch (e) { console.log(`ニュース取得失敗 (IGN Japan): ${e.message}`); }
  try {
    // 4Gamer は RDF 形式、キーワードで Xbox 関連のみ
    const items = parseNewsRss(await fetchNewsText('https://www.4gamer.net/rss/index.xml'));
    const keep = items.filter((it) => /xbox|エックスボックス|game ?pass/i.test(it.title + ' ' + it.desc));
    for (const it of keep.slice(0, 30)) push('4Gamer', it.title, it.link, it.date, it.desc, it.img);
  } catch (e) { console.log(`ニュース取得失敗 (4Gamer): ${e.message}`); }
  try {
    // GAME Watch は RDF 形式、キーワードで Xbox 関連のみ
    const items = parseNewsRss(await fetchNewsText('https://game.watch.impress.co.jp/data/rss/1.0/gmw/feed.rdf'));
    const keep = items.filter((it) => /xbox|エックスボックス|game ?pass/i.test(it.title + ' ' + it.desc));
    for (const it of keep.slice(0, 30)) push('GAME Watch', it.title, it.link, it.date, it.desc, it.img);
  } catch (e) { console.log(`ニュース取得失敗 (GAME Watch): ${e.message}`); }
  try {
    // AUTOMATON はタグ別フィードが古い内容で固定されるため、本体フィードから Xbox カテゴリの記事だけ拾う
    const items = parseNewsRss(await fetchNewsText('https://automaton-media.com/feed'));
    const keep = items.filter((it) => it.cats.some((c) => /xbox/i.test(c)) || /xbox|game ?pass/i.test(it.title));
    for (const it of keep.slice(0, 20)) push('AUTOMATON', it.title, it.link, it.date, it.desc, it.img);
  } catch (e) { console.log(`ニュース取得失敗 (AUTOMATON): ${e.message}`); }
  try {
    // doope はタグ別フィードが空のため、本体フィードから Xbox カテゴリ（XboxSX 等）の記事だけ拾う
    const items = parseNewsRss(await fetchNewsText('https://doope.jp/feed'));
    const keep = items.filter((it) => it.cats.some((c) => /xbox/i.test(c)) || /xbox|game ?pass/i.test(it.title));
    for (const it of keep.slice(0, 20)) push('doope', it.title, it.link, it.date, it.desc, it.img);
  } catch (e) { console.log(`ニュース取得失敗 (doope): ${e.message}`); }
  for (const [q, label, hl, gl, ceid, revOnly] of [['site:trueachievements.com', 'TrueAchievements', 'en-US', 'US', 'US:en'], ['site:xboxachievements.com', 'XboxAchievements', 'en-US', 'US', 'US:en'], ['site:famitsu.com Xbox', 'ファミ通', 'ja', 'JP', 'JP:ja'], ['site:ign.com Xbox', 'IGN', 'en-US', 'US', 'US:en'], ['site:ign.com/articles Xbox review', 'IGN', 'en-US', 'US', 'US:en', true]]) {
    try {
      const url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=' + hl + '&gl=' + gl + '&ceid=' + ceid;
      const items = parseNewsRss(await fetchNewsText(url));
      for (const it of items.slice(0, revOnly ? 100 : 40)) {
        let title = it.title;
        if (it.sourceName && title.endsWith(' - ' + it.sourceName)) title = title.slice(0, -(' - ' + it.sourceName).length).trim();
        // IGN レビュー用クエリはレビュー記事だけ採用する（それ以外は通常クエリと重複するため）
        if (revOnly && !NEWS_REV_RE.test(title)) continue;
        push(label, title, it.link, it.date, it.desc, it.img);
      }
    } catch (e) { console.log(`ニュース取得失敗 (${label}): ${e.message}`); }
  }
  const seen = new Set();
  const dedup = out.filter((n) => { if (seen.has(n.u)) return false; seen.add(n.u); return true; });
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  const fresh = dedup.filter((n) => new Date(n.d).getTime() >= cutoff).sort((a, b) => b.d.localeCompare(a.d));
  // タイトル正規化による同一ストーリーのまとめ表示（保守的に：正規化タイトル完全一致＋48時間以内＋10文字以上）。
  // 完全同一は代表記事1件にまとめ、別ソースの同一ストーリーは代表記事の r（関連記事）として保持する。
  const grouped = [];
  const reps = new Map();
  for (const n of fresh) {
    const key = newsNormTitle(n.t);
    const rep = key.length >= 10 ? reps.get(key) : undefined;
    if (rep && Math.abs(new Date(n.d).getTime() - new Date(rep.d).getTime()) <= 48 * 3600 * 1000) {
      (rep.r = rep.r || []).push({ s: n.s, u: n.u, t: n.t });
      if (rep.r.length > 5) rep.r.length = 5;
    } else {
      if (key.length >= 10 && !reps.has(key)) reps.set(key, n);
      grouped.push(n);
    }
  }
  return grouped.slice(0, 400);
}

// 第2回：YouTube 公式チャンネル（Xbox / Xbox Japan）の RSS から最新動画を取得する。
// チャンネルIDは 2026-12-10 にライブブラウザで実在確認済み（Xbox=UCjBp_7RuDBUYbd1LegWEJ8g、Xbox Japan=UCOyaNsdlvtootOaPFxQebtw）。
const YT_CHANNELS = [['UCjBp_7RuDBUYbd1LegWEJ8g', 'Xbox'], ['UCOyaNsdlvtootOaPFxQebtw', 'Xbox Japan']];
async function fetchTrailers() {
  const out = [];
  for (const [cid, label] of YT_CHANNELS) {
    try {
      const items = parseNewsRss(await fetchNewsText('https://www.youtube.com/feeds/videos.xml?channel_id=' + cid));
      for (const it of items.slice(0, 20)) {
        const vid = newsTag(it.raw, 'yt:videoId') || (it.link.match(/[?&]v=([^&]+)/) || [])[1] || '';
        if (!vid) continue;
        const d = new Date(it.date);
        if (isNaN(d)) continue;
        out.push({ t: it.title, v: vid, d: d.toISOString(), s: label, i: it.img || ('https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg') });
      }
    } catch (e) { console.log(`予告編取得失敗 (${label}): ${e.message}`); }
  }
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  const seen = new Set();
  return out.filter((n) => { if (seen.has(n.v)) return false; seen.add(n.v); return new Date(n.d).getTime() >= cutoff; })
    .sort((a, b) => b.d.localeCompare(a.d)).slice(0, 40);
}
function embedTrailerItems(html, trailers) {
  try {
    const span = extractArray(html, 'var TRAILER_ITEMS =');
    return html.slice(0, span.open) + JSON.stringify(trailers) + html.slice(span.close + 1);
  } catch {
    const anchor = html.indexOf('var NEWS_ITEMS =');
    if (anchor < 0) { console.log('TRAILER_ITEMS の埋め込み先がありません'); return html; }
    return html.slice(0, anchor) + 'var TRAILER_ITEMS = ' + JSON.stringify(trailers) + ';\n      ' + html.slice(anchor);
  }
}

// SEO基盤＋タブ別URL（2026-12-21孝太指示「見た目そのままでタブ別URLも追加して」）。
// 閲覧者の見た目・操作は変えず、検索結果・SNS共有・クローラー向けメタ情報と
// タブごとのURLだけを追加する。画面へSEO説明文は出さない。
// タブ別ページは8MB級index.htmlを複製せず、固有SEO headを持つ軽量シェルが
// 最新のroot index.htmlを読み込んで同じアプリを表示する方式。毎時ニュース更新で
// 4コピー分の巨大diffを作らないため。シェルとsitemapは毎回冪等に再生成する。
const SEO_SITE_URL = 'https://dabudora360.github.io/xbox-sale-info/';
const SEO_PAGES = {
  sale: {
    path: '',
    name: 'XBOXセールチェック',
    title: 'XBOXセールチェック | Xboxセール・Game Pass・実績・ニュース',
    description: 'Xboxのセール価格・過去最安・Game Pass収録タイトル・実績一覧・最新ニュースをまとめて確認できる非公式チェックサイト。日本ストアとUSストア、PCゲームにも対応。',
  },
  gpcat: {
    path: 'game-pass/',
    name: 'XBOX Game Pass チェック',
    title: 'XBOX Game Pass チェック | 収録タイトル・追加・終了予定',
    description: 'Xbox Game Passの収録タイトルをEssential・Premium・Ultimate、コンソール・PC別に確認できる非公式チェックサイト。EA PlayとUbisoft+ Premiumにも対応。',
  },
  ach: {
    path: 'achievements/',
    name: 'XBOX実績チェック',
    title: 'XBOX実績チェック | 実績一覧・新着実績・追加実績',
    description: 'Xbox・Xbox 360・Windows Phone・Games for Windows LIVEの実績一覧、新着実績、追加実績、解除率を検索できる非公式チェックサイト。',
  },
  news: {
    path: 'news/',
    name: 'XBOXニュースチェック',
    title: 'XBOXニュースチェック | Xbox最新情報・実績情報・発売情報',
    description: 'Xboxの最新ニュース、実績情報、Game Pass情報、発売情報をまとめて確認できる非公式チェックサイト。',
  },
};

function seoHeadBlock(pageKey) {
  const page = SEO_PAGES[pageKey] || SEO_PAGES.sale;
  const url = SEO_SITE_URL + page.path;
  const image = SEO_SITE_URL + 'og.png';
  const favicon = (page.path ? '../' : '') + 'favicon.svg';
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': SEO_SITE_URL + '#website',
        url: SEO_SITE_URL,
        name: 'XBOXセールチェック',
        inLanguage: 'ja',
      },
      {
        '@type': 'WebPage',
        '@id': url + '#webpage',
        url,
        name: page.title,
        description: page.description,
        inLanguage: 'ja',
        isPartOf: { '@id': SEO_SITE_URL + '#website' },
      },
      {
        '@type': 'WebApplication',
        '@id': url + '#app',
        url,
        name: page.name,
        description: page.description,
        applicationCategory: 'UtilitiesApplication',
        operatingSystem: 'Web',
        inLanguage: 'ja',
        isAccessibleForFree: true,
      },
    ],
  };
  return [
    '<!-- seo-base:start -->',
    `<meta name="description" content="${page.description}" />`,
    '<meta name="robots" content="index,follow,max-image-preview:large" />',
    '<meta name="google-site-verification" content="_kY03ueTqM9AeWGWAaq1_U4Mcs_zEBFfUmZg_y8Ldho" />',
    '<meta name="theme-color" content="#107c10" />',
    `<link rel="canonical" href="${url}" />`,
    `<link rel="icon" href="${favicon}" type="image/svg+xml" />`,
    '<meta property="og:type" content="website" />',
    '<meta property="og:locale" content="ja_JP" />',
    '<meta property="og:site_name" content="XBOXセールチェック" />',
    `<meta property="og:title" content="${page.title}" />`,
    `<meta property="og:description" content="${page.description}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${image}" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    `<meta property="og:image:alt" content="${page.name}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${page.title}" />`,
    `<meta name="twitter:description" content="${page.description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`,
    '<!-- seo-base:end -->',
  ].join('\n    ');
}

function ensureSeoHead(html, pageKey = 'sale') {
  const page = SEO_PAGES[pageKey] || SEO_PAGES.sale;
  let out = html.replace(/\s*<!-- seo-base:start -->[\s\S]*?<!-- seo-base:end -->/, '');
  out = out.replace(/<title>[\s\S]*?<\/title>/, `<title>${page.title}</title>`);
  out = out.replace(/<link rel="icon" href="data:," \/>\s*/, '');
  const block = seoHeadBlock(pageKey);
  if (out.includes('</title>')) return out.replace('</title>', `</title>\n    ${block}`);
  return out.replace('</head>', `    ${block}\n  </head>`);
}

// root index.htmlのタブ切替をハッシュ方式からパス方式へ移行する。
// 既存 #gp / #news / #ach/... は互換として読み取り、表示後に該当パスへ置き換える。
function ensureTabRouting(html) {
  if (html.includes('function tabPathFor(m)')) return html;
  let out = html;
  const replacements = [
    [
      `      // タブとURLハッシュの同期 (2026-12-20): セール=なし / GP=#gp / ニュース=#news / 実績=#ach/...(ach-check.js側)
      function tabHashFor(m) { return m === "gpcat" ? "#gp" : m === "news" ? "#news" : ""; }`,
      `      // タブとURLの同期 (2026-12-21): セール=/ / GP=/game-pass/ / 実績=/achievements/ / ニュース=/news/
      // 既存 #gp / #news / #ach/... も互換として受け付ける。
      function appRootPath() { return location.pathname.replace(/(game-pass|achievements|news)\\/?$/, ""); }
      function tabPathFor(m) { return appRootPath() + (m === "gpcat" ? "game-pass/" : m === "news" ? "news/" : ""); }
      function tabModeFromUrl() {
        var h = location.hash || "";
        if (h.indexOf("#ach") === 0) return "ach";
        if (/\\/game-pass\\/?$/.test(location.pathname) || h === "#gp") return "gpcat";
        if (/\\/news\\/?$/.test(location.pathname) || h === "#news") return "news";
        if (/\\/achievements\\/?$/.test(location.pathname)) return "ach";
        return "sale";
      }`,
    ],
    [
      `      function syncTabHash(m, replace) {
        var h = tabHashFor(m);
        if ((location.hash || "") === h) return;
        try { history[replace ? "replaceState" : "pushState"](null, "", h || location.pathname + location.search); } catch (e) {}
      }`,
      `      function syncTabHash(m, urlMode) {
        if (urlMode === true) return; // URLから適用中（戻る/進む・直接アクセス）
        var target = tabPathFor(m);
        if (location.pathname === target && !location.hash) return;
        try { history[urlMode === "replace" ? "replaceState" : "pushState"](null, "", target); } catch (e) {}
      }`,
    ],
    [
      '        syncTabHash(m, urlMode === "replace");',
      '        syncTabHash(m, urlMode);',
    ],
    [
      '        document.title = news ? "XBOXニュースチェック" : gp ? "XBOX Game Pass チェック" : "XBOXセールチェック";',
      '        document.title = news ? "XBOXニュースチェック | Xbox最新情報・実績情報・発売情報" : gp ? "XBOX Game Pass チェック | 収録タイトル・追加・終了予定" : "XBOXセールチェック | Xboxセール・Game Pass・実績・ニュース";',
    ],
    [
      `      function applyTabHash() {
        var h = location.hash || "";
        if (h.indexOf("#ach") === 0) return; // 実績チェック側が処理
        var m = h === "#gp" ? "gpcat" : h === "#news" ? "news" : "sale";
        if (state.mode !== m) setMode(m, true); else markTab(m);
      }`,
      `      function applyTabHash() {
        var m = tabModeFromUrl();
        if (m === "ach") return; // 実績チェック側が処理
        if (state.mode !== m || document.body.classList.contains("mode-ach")) setMode(m, true); else markTab(m);
        if (location.hash === "#gp" || location.hash === "#news") syncTabHash(m, "replace");
      }`,
    ],
    [
      '      (function () { var h = location.hash || ""; if (h.indexOf("#ach") === 0) return; if (h === "#gp") { setMode("gpcat", true); return; } if (h === "#news") { setMode("news", true); return; } var m = null; try { m = localStorage.getItem("xbox-sale-mode"); } catch (e) {} if (m === "gpcat" || m === "news") setMode(m, "replace"); })();',
      '      (function () { var m = tabModeFromUrl(); if (m === "ach") return; if (m === "gpcat" || m === "news") { setMode(m, true); if (location.hash) syncTabHash(m, "replace"); return; } var saved = null; try { saved = localStorage.getItem("xbox-sale-mode"); } catch (e) {} if (saved === "gpcat" || saved === "news") setMode(saved, "replace"); })();',
    ],
  ];
  replacements.push(
    ['fetch("ach/" + id + ".json")', 'fetch(appRootPath() + "ach/" + id + ".json")'],
    ['fetch("gallery.json")', 'fetch(appRootPath() + "gallery.json")'],
    ['fetch("bundles.json")', 'fetch(appRootPath() + "bundles.json")'],
    ['fetch("ach-recent.json?v="', 'fetch(appRootPath() + "ach-recent.json?v="'],
  );
  let missing = 0;
  for (const [from, to] of replacements) {
    if (!out.includes(from)) { missing++; continue; }
    out = out.replace(from, to);
  }
  if (missing) console.log(`タブ別URLパッチ: 置換できない箇所が${missing}件あります（index.html側の形式変更を確認）`);
  return out;
}

function tabShellHtml(pageKey) {
  const page = SEO_PAGES[pageKey];
  return `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <base href="../" />
    <title>${page.title}</title>
    ${seoHeadBlock(pageKey)}
    <style>
      html { background: #f4f5f3; }
      @media (prefers-color-scheme: dark) { html { background: #10130e; } }
    </style>
  </head>
  <body>
    <script>
      // 軽量シェル: 固有SEO headを保ったまま、最新rootアプリを同じ画面として読み込む。
      (function () {
        function fail() {
          document.body.innerHTML = '<p style="font-family:sans-serif;padding:24px">読み込みに失敗しました。<a href="../">トップへ戻る</a></p>';
        }
        fetch(new URL('../index.html', location.href), { cache: 'no-cache' }).then(function (r) {
          if (!r.ok) throw new Error(r.status);
          return r.text();
        }).then(function (html) {
          var doc = new DOMParser().parseFromString(html, 'text/html');
          doc.querySelectorAll('head style').forEach(function (style) {
            document.head.appendChild(document.importNode(style, true));
          });
          var scripts = Array.prototype.slice.call(doc.querySelectorAll('body script'));
          scripts.forEach(function (script) { script.remove(); });
          document.body.className = doc.body.className;
          document.body.innerHTML = doc.body.innerHTML;
          var chain = Promise.resolve();
          scripts.forEach(function (old) {
            chain = chain.then(function () {
              return new Promise(function (resolve, reject) {
                var script = document.createElement('script');
                Array.prototype.forEach.call(old.attributes, function (attr) {
                  if (attr.name !== 'src') script.setAttribute(attr.name, attr.value);
                });
                if (old.getAttribute('src')) {
                  script.src = old.getAttribute('src');
                  script.onload = resolve;
                  script.onerror = reject;
                  document.body.appendChild(script);
                } else {
                  script.textContent = old.textContent;
                  document.body.appendChild(script);
                  resolve();
                }
              });
            });
          });
          return chain;
        }).catch(fail);
      })();
    </script>
  </body>
</html>
`;
}

function ensureTabShells() {
  for (const key of ['gpcat', 'ach', 'news']) {
    const dir = join(ROOT, SEO_PAGES[key].path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), tabShellHtml(key));
  }
  const urls = Object.values(SEO_PAGES).map((page) =>
    `  <url>\n    <loc>${SEO_SITE_URL}${page.path}</loc>\n    <changefreq>daily</changefreq>\n    <priority>${page.path ? '0.9' : '1.0'}</priority>\n  </url>`);
  writeFileSync(join(ROOT, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  writeFileSync(join(ROOT, 'robots.txt'),
    `User-agent: *\nAllow: /\n\nSitemap: ${SEO_SITE_URL}sitemap.xml\n`);
}

// 2026-12-27孝太指示（来週作業前倒し項目1・2・4）: index.html側UIへの冪等パッチ。
// root index.html は毎回この関数を通るので、手動アップロードなしで反映・維持される。
// - カード「コンプ時間」→「プレイ時間目安」（その他内はHowLongToBeat表記維持）
// - プレイ時間の検索/絞り込み項目（hSel）を削除
// - 日本/USストアボタンを「ストア切り替え（日本/US）」トグル1つに統合
// - 小さく目立たない管理者リンク
// - ニュース「今週発売のゲーム」削除（新発売と重複）
// - タブ切替バグ修正: 実績→ニュース往復2回目で state.mode が news のまま残り
//   setMode が呼ばれず、ニュース見出しの下にセール内容が出ていた。
// - セールトップ用 state.saleTop（描画は ach-check.js 側）
function ensureBatch20261227(html) {
  if (html.includes('id="storeToggle"') && html.includes('プレイ時間目安 約') &&
      html.includes('管理者dabudora360') && !html.includes('hSel') &&
      !html.includes('今週発売のゲーム') && html.includes('class="achi" loading="lazy" alt="" onerror')) return html;
  let out = html;
  const reps = [
    // カード表記（その他内の withScore 分岐は触らない）
    [`s += '<span>コンプ時間 約' + fmtH(hv) + '時間</span>';`,
     `s += '<span>プレイ時間目安 約' + fmtH(hv) + '時間</span>';`],
    // ストア切り替えトグル
    [`<button type="button" id="storeJp" class="tgl on" aria-pressed="true">日本ストア</button>
            <button type="button" id="storeUs" class="tgl" aria-pressed="false">USストア</button>`,
     `<button type="button" id="storeToggle" class="tgl" aria-pressed="false">ストア切り替え（日本）</button>`],
    [`var btnOn = { storeJp: s === "jp", storeUs: s === "us", storeFree:`,
     `var btnOn = { storeFree:`],
    [`document.getElementById("storeJp").addEventListener("click", function () { if (state.store !== "jp") setStore("jp"); });
      document.getElementById("storeUs").addEventListener("click", function () { if (state.store !== "us") setStore("us"); });`,
     `// ストア切り替え: 現在のリージョンを表示し、押すと日本⇔USを切り替える。
      // 無料/Deals With Game Pass/Free Play Days/PCゲーム表示中は同じリストのリージョンだけ替える。
      function syncStoreToggle() {
        var b = document.getElementById("storeToggle");
        if (!b) return;
        var us = isUsStore();
        b.textContent = us ? "ストア切り替え（US）" : "ストア切り替え（日本）";
        b.classList.toggle("on", us);
        b.setAttribute("aria-pressed", us ? "true" : "false");
      }
      document.getElementById("storeToggle").addEventListener("click", function () {
        var cur = state.store;
        var next;
        if (cur === "jp") next = "us";
        else if (cur === "us") next = "jp";
        else if (/_us$/.test(cur)) next = cur.replace(/_us$/, "");
        else next = cur + "_us";
        setStore(next);
        syncStoreToggle();
      });`],
    // setStore 内でトグル表示を同期（保存済みストア復元・USのみ等からも）
    [`        buildById();
        buildPubs();
        document.getElementById("meta-count").textContent = curItems().length + "件";
        if (!skipSave) { try { localStorage.setItem("xbox-sale-store", s); } catch (e) {} }`,
     `        buildById();
        buildPubs();
        document.getElementById("meta-count").textContent = curItems().length + "件";
        if (typeof syncStoreToggle === "function") syncStoreToggle();
        if (!skipSave) { try { localStorage.setItem("xbox-sale-store", s); } catch (e) {} }`],
    // 管理者リンク（小さく目立たない場所: ページ末尾）
    [`    <div class="mback" id="mback" hidden>`,
     `    <footer style="margin:24px 0 8px;text-align:center;font-size:11px;color:var(--ink-3);"><a href="https://x.com/dabudora360" target="_blank" rel="noopener" style="color:var(--ink-3);text-decoration:none;">管理者dabudora360</a></footer>
    <div class="mback" id="mback" hidden>`],
    // ニュース「今週発売のゲーム」ボタン削除
    [`          <button type="button" class="tgl" data-ntab="week" aria-pressed="false">今週発売のゲーム</button>\n`, ``],
    [`        if (nf) nf.hidden = (newsTab === "sale" || newsTab === "trailer" || newsTab === "week");`,
     `        if (nf) nf.hidden = (newsTab === "sale" || newsTab === "trailer");`],
    [`        if (newsTab === "week") { renderWeekReleases(); return; }\n`, ``],
    // タブ切替バグ修正（実績表示中は state.mode が前タブのままなので必ず setMode する）
    [`document.getElementById("modeSale").addEventListener("click", function () { syncTabHash("sale"); markTab("sale"); if (state.mode !== "sale") setMode("sale"); });`,
     `document.getElementById("modeSale").addEventListener("click", function () { syncTabHash("sale"); markTab("sale"); if (state.mode !== "sale" || document.body.classList.contains("mode-ach")) setMode("sale"); else { state.saleTop = true; render(); } });`],
    [`document.getElementById("modeGp").addEventListener("click", function () { syncTabHash("gpcat"); markTab("gpcat"); if (state.mode !== "gpcat") setMode("gpcat"); });`,
     `document.getElementById("modeGp").addEventListener("click", function () { syncTabHash("gpcat"); markTab("gpcat"); if (state.mode !== "gpcat" || document.body.classList.contains("mode-ach")) setMode("gpcat"); });`],
    [`document.getElementById("modeNews").addEventListener("click", function () { syncTabHash("news"); markTab("news"); if (state.mode !== "news") setMode("news"); });`,
     `document.getElementById("modeNews").addEventListener("click", function () { syncTabHash("news"); markTab("news"); if (state.mode !== "news" || document.body.classList.contains("mode-ach")) setMode("news"); });`],
    // セールトップ状態
    [`var state = { q: "", mode: "sale",`,
     `var state = { q: "", mode: "sale", saleTop: true,`],
    [`      function setMode(m, urlMode) {
        if (m === "gpcat" && !ITEMS_GPCAT.length) m = "sale";`,
     `      function setMode(m, urlMode) {
        if (m === "gpcat" && !ITEMS_GPCAT.length) m = "sale";
        if (m === "sale") state.saleTop = true;`],
    // プレイ時間フィルタのリスナー削除
    [`      document.getElementById("hSel").addEventListener("change", function (e) { state.hBand = e.target.value; syncHHide(); render(); });
      function syncHHide() { var chk = document.getElementById("hHideChk"), lbl = document.getElementById("hHideLbl"); if (!state.hBand) { chk.checked = false; chk.disabled = true; state.hHide = false; lbl.textContent = "時間以上を隠す"; } else { chk.disabled = false; lbl.textContent = state.hBand.split("-")[0] + "時間以上を隠す"; } }
      document.getElementById("hHideChk").addEventListener("change", function (e) { state.hHide = e.target.checked; render(); });
`, ``],
  ];
  let missing = 0;
  for (const [from, to] of reps) {
    if (!out.includes(from)) { missing++; continue; }
    out = out.replace(from, to);
  }
  // その他モーダルの実績アイコンも壊れ画像を出さない（360アイコン404対策）
  out = out.replace(
    `var icon = a[3] ? '<img class="achi" loading="lazy" alt="" src="https://images-eds-ssl.xboxlive.com/image?url=' + encodeURIComponent(a[3]) + '&w=128&h=128&format=jpg">' : '';`,
    `var icon = a[3] ? '<img class="achi" loading="lazy" alt="" onerror="this.remove()" src="' + (/^https?:\\/\\//.test(a[3]) ? a[3] : "https://images-eds-ssl.xboxlive.com/image?url=" + encodeURIComponent(a[3]) + "&w=128&h=128&format=jpg") + '">' : '';`);
  // プレイ時間フィルタUI（hSel一式）と絞り込みロジックを除去
  out = out.replace(/\s*<span class="pctctl"><label for="hSel">[\s\S]*?<\/label><\/span>/, '');
  out = out.replace(/if \(state\.hBand\) \{[\s\S]*?\} if \(state\.taHide/, 'if (state.taHide');
  // 今週発売の描画関数を除去（ach-recent.json 依存も一緒に消える）
  out = out.replace(/ {6}\/\/ 今週発売のゲーム：[\s\S]*?(?= {6}function populateNewsSrc)/, '');
  if (missing) console.log(`20261227バッチパッチ: 置換できない箇所が${missing}件あります（index.html側の形式変更を確認）`);
  return out;
}

// 2026-12-27孝太指示（スクショ）: 「トップページ」ボタン方式へ変更。
// - セールチェックタブは従来通りセール一覧表示（トップへ行かない）
// - トップへは ach-check.js が「メニューを閉じる」の左に置くボタンから
// - 初回表示はセールトップのまま（state.saleTop 初期値 true を維持）
function ensureTopPageButton(html) {
  let out = html;
  out = out.replace(
    `document.getElementById("modeSale").addEventListener("click", function () { syncTabHash("sale"); markTab("sale"); if (state.mode !== "sale" || document.body.classList.contains("mode-ach")) setMode("sale"); else { state.saleTop = true; render(); } });`,
    `document.getElementById("modeSale").addEventListener("click", function () { syncTabHash("sale"); markTab("sale"); state.saleTop = false; if (state.mode !== "sale" || document.body.classList.contains("mode-ach")) setMode("sale"); else render(); });`);
  out = out.replace(`        if (m === "sale") state.saleTop = true;\n`, ``);
  return out;
}

async function main() {
  ensureTabShells();
  let html = ensureTopPageButton(ensureBatch20261227(ensureTabRouting(ensureSeoHead(readFileSync(INDEX, 'utf8')))));
  // XBOX実績チェックタブ（2026-12-17前倒し公開）
  if (!html.includes('ach-check.js')) html = html.replace('</body>', '<script src="/xbox-sale-info/ach-check.js?v=20261227c"></script>\n  </body>');
  html = html.replace(/src="(?:\.\/|\/xbox-sale-info\/)?ach-check\.js\?v=[0-9a-zA-Z]+"/, 'src="/xbox-sale-info/ach-check.js?v=20261227c"');
  const itemsSpan = extractArray(html, 'var ITEMS =');
  const oldItems = JSON.parse(itemsSpan.text);
  let oldUsItems = [];
  try { oldUsItems = JSON.parse(extractArray(html, 'var ITEMS_US =').text); } catch { oldUsItems = []; }
  let oldGpItems = [];
  try { oldGpItems = JSON.parse(extractArray(html, 'var ITEMS_GP =').text); } catch { oldGpItems = []; }
  let oldFpdItems = [];
  try { oldFpdItems = JSON.parse(extractArray(html, 'var ITEMS_FPD =').text); } catch { oldFpdItems = []; }
  let oldGpUsDealItems = [];
  try { oldGpUsDealItems = JSON.parse(extractArray(html, 'var ITEMS_GP_US =').text); } catch { oldGpUsDealItems = []; }
  let oldFpdUsItems = [];
  try { oldFpdUsItems = JSON.parse(extractArray(html, 'var ITEMS_FPD_US =').text); } catch { oldFpdUsItems = []; }
  let oldFreeItems = [];
  try { oldFreeItems = JSON.parse(extractArray(html, 'var ITEMS_FREE =').text); } catch { oldFreeItems = []; }
  let oldFreeUsItems = [];
  try { oldFreeUsItems = JSON.parse(extractArray(html, 'var ITEMS_FREE_US =').text); } catch { oldFreeUsItems = []; }
  let oldPcItems = [];
  try { oldPcItems = JSON.parse(extractArray(html, 'var ITEMS_PC =').text); } catch { oldPcItems = []; }
  let oldGpCatItems = [];
  try { oldGpCatItems = JSON.parse(extractArray(html, 'var ITEMS_GPCAT =').text); } catch { oldGpCatItems = []; }
  let oldGpUsItems = [];
  try { oldGpUsItems = JSON.parse(extractArray(html, 'var ITEMS_GPUS =').text); } catch { oldGpUsItems = []; }
  let oldGpSoon = [];
  try { oldGpSoon = JSON.parse(extractArray(html, 'var GP_SOON =').text); } catch { oldGpSoon = []; }
  let oldUbipItems = [];
  try { oldUbipItems = JSON.parse(extractArray(html, 'var ITEMS_UBIP =').text); } catch { oldUbipItems = []; }
  let oldNewsItems = [];
  try { oldNewsItems = JSON.parse(extractArray(html, 'var NEWS_ITEMS =').text); } catch { oldNewsItems = []; }
  let oldTrailers = [];
  try { oldTrailers = JSON.parse(extractArray(html, 'var TRAILER_ITEMS =').text); } catch { oldTrailers = []; }
  // ニュース専用モード（NEWS_ONLY=1）：NEWS_ITEMS だけ再取得して差し替え、セール本体・日時・件数には触らない
  if (process.env.NEWS_ONLY === '1') {
    let newsItems = oldNewsItems;
    try {
      const fetchedNews = await fetchNewsItems();
      if (fetchedNews.length >= 5) { newsItems = fetchedNews; console.log(`ニュース: ${fetchedNews.length} 件`); }
      else console.log(`ニュース取得が ${fetchedNews.length} 件と少ないため前回分を維持します`);
    } catch (e) { console.log(`ニュース取得に失敗（前回分を維持）: ${e.message}`); }
    try {
      const spanNews = extractArray(html, 'var NEWS_ITEMS =');
      html = html.slice(0, spanNews.open) + JSON.stringify(newsItems) + html.slice(spanNews.close + 1);
    } catch { console.log('NEWS_ITEMS の埋め込み先がありません'); }
    // 予告編（TRAILER_ITEMS）もニュース専用ワークフローの更新対象にする
    try {
      const fetchedTrailers = await fetchTrailers();
      if (fetchedTrailers.length >= 1) { html = embedTrailerItems(html, fetchedTrailers); console.log(`予告編: ${fetchedTrailers.length} 件`); }
      else console.log('予告編取得が 0 件のため前回分を維持します');
    } catch (e) { console.log(`予告編取得に失敗（前回分を維持）: ${e.message}`); }
  writeFileSync(INDEX, html);
    console.log(`ニュース専用更新完了: ${newsItems.length} 件`);
    return;
  }
  let oldUsCov = [0, 0, 0];
  const covM = html.match(/var US_COV = \[([\d,\s]*)\];/);
  if (covM) oldUsCov = covM[1].split(',').map((v) => Number(v.trim()) || 0);
  const oldIds = oldItems.map((it) => it.id);
  const oldTs = html.match(/(\d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d{2})（日本時間）/)?.[1];
  if (!oldTs) throw new Error('現在のデータ日時が見つかりません');

  // 実績データ（ta-extras.json があればマージする）
  let extras = {};
  try { extras = JSON.parse(readFileSync(join(ROOT, 'ta-extras.json'), 'utf8')); } catch { extras = {}; }
  const gpSet = await fetchGamePassIds();
  console.log(`Game Pass収録リスト ${gpSet.size} 件`);
  console.log(`セール発見方式: ${SCAN_MODE}${FULL_SWEEP ? '（総当たり: ユニバース更新）' : ''}`);

  // ids: JP 価格チェック対象 / addonSet: アドオン由来ID（dlc=1 の権威フラグ）
  // freeCandidateIds: 無料リストの ¥0 抽出候補（従来の発見範囲に合わせる）
  let ids = [];
  let total = 0;
  const addonSet = new Set();
  let freeCandidateIds = null;
  let catalogUniverse = loadCatalogUniverse();
  let universeAddons = catalogUniverse.addons;

  if (SCAN_MODE === 'catalog') {
    // ---- カタログ全件価格チェック方式（2026-12-17 切り替え） ----
    // ユニバース（親＋アドオン）全ID＋gamedeals（新着補完）を DisplayCatalog で判定する。
    // MSストア セールページ走査・親ごとのアドオン列挙・Beyond Black Friday チャンネルは日次から外した
    // （いずれもカタログ全件でカバーされる）。
    if (FULL_SWEEP || catalogUniverse.parents.size < 1000) {
      // 週2回の総当たり（またはユニバース未作成時の初回）: browse-all＋親ごとのアドオン列挙でユニバースを更新
      try {
        const [jpParents, usParents] = await Promise.all([fetchBrowseAllIds('ja-JP', 'JP'), fetchBrowseAllIds('en-US', 'US')]);
        const parents = new Set([...jpParents, ...usParents]);
        console.log(`総当たり: ブラウズ全件 JP ${jpParents.size} 件 / US ${usParents.size} 件 / 和集合 ${parents.size} 件`);
        if (parents.size >= 1000) catalogUniverse.parents = parents;
      } catch (e) { console.log(`総当たり: ブラウズ全件の取得に失敗（保存済みユニバースで継続）: ${e.message}`); }
      if (!process.env.ADDON_SKIP && catalogUniverse.parents.size) {
        try {
          const parentSet = new Set(catalogUniverse.parents);
          for (const g of gpSet) parentSet.add(g);
          for (const k of Object.keys(extras)) parentSet.add(k.toUpperCase());
          let parentIds = [...parentSet];
          if (process.env.ADDON_PARENTS_LIMIT) parentIds = parentIds.slice(0, Number(process.env.ADDON_PARENTS_LIMIT));
          const addonRes = await fetchAddonIds(parentIds);
          for (const a of addonRes.found) catalogUniverse.addons.add(a);
          console.log(`総当たり: 親 ${parentIds.length} 件 / アドオン発見 ${addonRes.found.size} 件 / ユニバース内アドオン ${catalogUniverse.addons.size} 件`);
        } catch (e) { console.log(`総当たり: アドオン列挙に失敗（保存済みアドオンで継続）: ${e.message}`); }
      }
      if (catalogUniverse.parents.size >= 1000) saveCatalogUniverse(catalogUniverse.parents, catalogUniverse.addons);
      universeAddons = catalogUniverse.addons;
    }
    if (catalogUniverse.parents.size < 1000) throw new Error('カタログユニバース（親）が取得できませんでした。中断します');
    // 前回掲載分（セール/無料、JP/PC/US）がユニバースに無ければ取り込む。
    // 総当たりのアドオン列挙で拾えなかったDLC等が翌日消えるのを防ぎ、ユニバースが自己修復する。
    let universeSeeded = 0;
    for (const it of [...oldItems, ...oldPcItems, ...oldUsItems, ...oldFreeItems, ...oldFreeUsItems]) {
      const id = String(it.id || '').toUpperCase();
      if (!id || catalogUniverse.parents.has(id) || catalogUniverse.addons.has(id)) continue;
      (it.dlc ? catalogUniverse.addons : catalogUniverse.parents).add(id);
      universeSeeded++;
    }
    if (universeSeeded) {
      console.log(`ユニバースへ前回掲載分から ${universeSeeded} 件を取り込み`);
      saveCatalogUniverse(catalogUniverse.parents, catalogUniverse.addons);
      universeAddons = catalogUniverse.addons;
    }
    for (const a of catalogUniverse.addons) addonSet.add(a);
    const idSet = new Set([...catalogUniverse.parents, ...catalogUniverse.addons]);
    ids = [...idSet];
    let gamedealsJp = [];
    try {
      gamedealsJp = await fetchChannelIds('ja-JP', 'JP');
      const added = unionIds(ids, gamedealsJp);
      console.log(`ソース追加: xbox.com セールチャンネル(JP) ${gamedealsJp.length} 件 / 新規追加 ${added} 件`);
    } catch (e) {
      console.log(`セールチャンネル(JP)取得失敗（ユニバースのみで継続）: ${e.message}`);
    }
    total = ids.length;
    freeCandidateIds = [...gamedealsJp, ...addonSet, ...oldFreeItems.map((it) => it.id)];
    console.log(`ソース: カタログユニバース 親 ${catalogUniverse.parents.size} 件 / アドオン ${catalogUniverse.addons.size} 件 / 価格チェック対象 ${ids.length} 件`);
  } else {
    // ---- 旧方式（SCAN_MODE=legacy）: MSストア セールページ＋gamedeals＋BBF＋親ごとのアドオン列挙 ----
    const deals = await fetchDealsIds();
    ids = deals.ids; total = deals.total;
    console.log(`ソース: Microsoft Store セール一覧 / 対象 ${total} 件 / ID取得 ${ids.length} 件`);
    try {
      const chan = await fetchChannelIds('ja-JP', 'JP');
      const added = unionIds(ids, chan);
      console.log(`ソース追加: xbox.com セールチャンネル(JP) ${chan.length} 件 / 新規追加 ${added} 件`);
    } catch (e) {
      console.log(`セールチャンネル(JP)取得失敗（MS一覧のみで継続）: ${e.message}`);
    }
    if (jstDateOf(new Date()) <= '2026-12-18') {
      try {
        const bbf = await fetchChannelIds('ja-JP', 'JP', 'BEYOND-BLACK-FRIDAY', 'BEYOND-BLACK-FRIDAY');
        const addedBbf = unionIds(ids, bbf);
        console.log(`ソース追加: Beyond Black Friday チャンネル(JP) ${bbf.length} 件 / 新規追加 ${addedBbf} 件`);
      } catch (e) {
        console.log(`Beyond Black Friday チャンネル(JP)取得失敗（他のソースで継続）: ${e.message}`);
      }
    }
    if (ids.length < 10) throw new Error('商品IDをほとんど取得できませんでした。中断します');
    if (!process.env.ADDON_SKIP) {
      try {
        const parentSet = new Set(ids);
        for (const g of gpSet) parentSet.add(g);
        for (const k of Object.keys(extras)) parentSet.add(k.toUpperCase());
        if (FULL_SWEEP) {
          try {
            const [jpParents, usParents] = await Promise.all([fetchBrowseAllIds('ja-JP', 'JP'), fetchBrowseAllIds('en-US', 'US')]);
            for (const g of jpParents) parentSet.add(g);
            for (const g of usParents) parentSet.add(g);
            catalogUniverse.parents = new Set([...jpParents, ...usParents]);
            console.log(`総当たり: ブラウズ全件 ${catalogUniverse.parents.size} 件を親に追加`);
          } catch (e) { console.log(`総当たり: ブラウズ全件の取得に失敗（通常の親で継続）: ${e.message}`); }
        }
        let parentIds = [...parentSet];
        if (process.env.ADDON_PARENTS_LIMIT) parentIds = parentIds.slice(0, Number(process.env.ADDON_PARENTS_LIMIT));
        const addonRes = await fetchAddonIds(parentIds);
        const addonIds = addonRes.found;
        const idSet = new Set(ids);
        let addedAddon = 0;
        for (const a of addonIds) {
          addonSet.add(a);
          if (!idSet.has(a)) { idSet.add(a); ids.push(a); addedAddon++; }
        }
        console.log(`DLC発見: 親 ${parentIds.length} 件 / アドオン ${addonIds.size} 件 / ID新規追加 ${addedAddon} 件`);
        if (universeAddons.size) {
          let addedUni = 0;
          for (const a of universeAddons) {
            addonSet.add(a);
            if (!idSet.has(a)) { idSet.add(a); ids.push(a); addedUni++; }
          }
          console.log(`総当たり発見済みアドオン: ${universeAddons.size} 件 / ID新規追加 ${addedUni} 件`);
        }
        if (FULL_SWEEP) {
          for (const a of addonIds) catalogUniverse.addons.add(a);
          universeAddons = catalogUniverse.addons;
          if (catalogUniverse.parents.size >= 1000) saveCatalogUniverse(catalogUniverse.parents, catalogUniverse.addons);
          else writeFileSync(join(ROOT, 'addon-universe.json'), JSON.stringify([...universeAddons]));
        }
      } catch (e) {
        console.log(`DLC発見に失敗（ゲームのみで継続）: ${e.message}`);
      }
    }
  }

  // JP カタログは全件、英語タイトルは掲載（割引あり）＋無料候補の分だけ引く
  const ja = await fetchCatalog(ids, 'ja-JP');
  const enIds = ids.filter((id) => {
    const p = ja.get(id);
    if (!p) return false;
    const picked = pickPriceAndDates(p);
    if (picked && Math.round((1 - picked.price.ListPrice / picked.price.MSRP) * 100) > 0) return true;
    return false;
  });
  {
    const enSet = new Set(enIds);
    for (const id of (freeCandidateIds ?? ids)) {
      if (!enSet.has(id) && ja.has(id) && pickFreePrice(ja.get(id))) { enSet.add(id); enIds.push(id); }
    }
  }
  const en = await fetchCatalog(enIds, 'en-US');
  console.log(`DisplayCatalog(JP): 対象 ${ids.length} 件 / 取得 ${ja.size} 件 / 英語タイトル ${en.size} 件（経過 ${elapsed()}）`);

  const items = [];
  const gallery = {};
  let dropped = 0;
  for (const id of ids) {
    const p = ja.get(id);
    const lp = p?.LocalizedProperties?.[0];
    const picked = p ? pickPriceAndDates(p) : null;
    if (!p || !lp || !picked) { dropped++; continue; }
    const price = picked.price.ListPrice;
    const msrp = picked.price.MSRP;
    const pct = Math.round((1 - price / msrp) * 100);
    if (pct <= 0) { dropped++; continue; }
    const enTitle = en.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
    const item = {
      id,
      t: lp.ProductTitle,
      en: enTitle,
      pub: lp.PublisherName || '',
      p: price,
      m: msrp,
      pct,
      end: picked.cond.EndDate,
      url: `https://www.xbox.com/ja-JP/games/store/${slugify(enTitle)}/${id}`,
      start: picked.cond.StartDate,
    };
    const img = NO_COVER.has(id) ? null : pickImage(lp);
    if (img) item.img = img;
    const gal = pickGallery(lp);
    if (gal.length) gallery[id] = gal;
    if (gpSet.has(id)) item.gp = 1;
    const rt = pickRating(p);
    if (rt) item.rt = rt;
    if (addonSet.has(id) || isStandaloneDlc(lp.ProductTitle, enTitle)) item.dlc = 1;
    if (bundledIds(p).length) item.bnd = 1;
    const szJp = pickSizeMb(p);
    if (szJp) item.sz = szJp;
    if (pickPcOnly(p, lp.ProductTitle, enTitle)) item.pc = 1;
    items.push(item);
  }
  console.log(`掲載 ${items.length} 件 / 除外 ${dropped} 件`);
  if (items.length < 100) throw new Error('掲載件数が異常に少ないため中断します（ページを守るための安全装置）');

  // 「一緒にプレイする」(availableOn) が PC のみの商品も PC専用へ寄せる（従来ルールとの和集合）
  try {
    const availMap = await fetchAvailableOnMap(items.map((it) => it.id));
    let moved = 0;
    for (const it of items) {
      if (!it.pc && availableOnPcOnly(availMap.get(it.id.toUpperCase()))) { it.pc = 1; moved++; }
    }
    console.log(`availableOn 取得 ${availMap.size} 件 / PC専用へ追加移動 ${moved} 件`);
  } catch (e) {
    console.log(`availableOn 取得失敗（従来ルールのみで継続）: ${e.message}`);
  }

  // 実績データを各アイテムへ付与
  let taCount = 0;
  for (const it of items) {
    const x = extras[it.id];
    if (x) { it.x = x; taCount++; }
  }
  console.log(`実績データ付与 ${taCount} 件`);

  // 過去最安データ（deku-extras.json があればマージする）
  let dekuExtras = {};
  try { dekuExtras = JSON.parse(readFileSync(join(ROOT, 'deku-extras.json'), 'utf8')); } catch { dekuExtras = {}; }
  let dekuCount = 0;
  for (const it of items) {
    const low = dekuExtras[it.id];
    if (low) { it.dlow = low; dekuCount++; }
  }
  console.log(`過去最安データ付与 ${dekuCount} 件`);
  console.log(`Game Pass付与 ${items.filter((it) => it.gp).length} 件 / DLC単品推定 ${items.filter((it) => it.dlc).length} 件 / バンドルフラグ ${items.filter((it) => it.bnd).length} 件`);

  // ---- 無料リスト（JP）：トップ無料ページ＋発見済み全IDから価格0を抽出 ----
  let freeItems = null;
  try {
    const topFree = await fetchDealsIds('https://www.microsoft.com/ja-jp/store/top-free/games/xbox');
    const missingTop = topFree.ids.filter((id) => !ja.has(id));
    if (missingTop.length) {
      const [topJa, topEn] = [await fetchCatalog(missingTop, 'ja-JP'), await fetchCatalog(missingTop, 'en-US')];
      for (const [k, v] of topJa) ja.set(k, v);
      for (const [k, v] of topEn) en.set(k, v);
    }
    const builtFree = buildFreeItems([...topFree.ids, ...(freeCandidateIds ?? ids)], ja, en, {
      currency: 'JPY', localePath: 'ja-JP', addonSet, gpSet, extras, gallery, topOrder: topFree.ids,
    });
    if (builtFree.length >= 10) freeItems = builtFree;
    console.log(`無料(JP): トップ無料 ${topFree.ids.length} 件 / 掲載 ${builtFree.length} 件（うちDLC ${builtFree.filter((it) => it.dlc).length} 件）`);
  } catch (e) {
    console.log(`無料(JP)取得に失敗（前回分を維持）: ${e.message}`);
  }

  // ---- バンドル逆引き（このゲームが含まれるセール中のバンドル） ----
  const bundles = {};
  const jpIdSet = new Set(items.map((it) => it.id));
  for (const it of items) {
    for (const cid of bundledIds(ja.get(it.id))) {
      if (cid === it.id || !jpIdSet.has(cid)) continue;
      const arr = (bundles[cid] ||= []);
      if (!arr.includes(it.id)) arr.push(it.id);
    }
  }

  // JP カタログ全件はここまでで不要（US 分と同時に保持するとメモリ不足になる）
  ja.clear(); en.clear();
  // ---- USストア分（ユニバース全件を market=US で価格チェック。失敗したら前回分を維持） ----
  let usItems = null;
  let usCov = null;
  let freeUsItems = null;
  try {
    const usGp = await fetchGamePassIds('US', 'en-us');
    console.log(`US: Game Pass収録リスト ${usGp.size} 件`);
    let us;
    const usAddonSet = new Set();
    let freeCandidateUsIds = null;
    if (SCAN_MODE === 'catalog') {
      // JP と同じユニバース全ID＋gamedeals(US) を market=US で価格チェック
      for (const a of catalogUniverse.addons) usAddonSet.add(a);
      const usIds = [...new Set([...catalogUniverse.parents, ...catalogUniverse.addons])];
      let gamedealsUs = [];
      try {
        gamedealsUs = await fetchChannelIds('en-US', 'US');
        const addedUs = unionIds(usIds, gamedealsUs);
        console.log(`US: セールチャンネル ${gamedealsUs.length} 件 / 新規追加 ${addedUs} 件`);
      } catch (e) {
        console.log(`US: セールチャンネル取得失敗（ユニバースのみで継続）: ${e.message}`);
      }
      us = { ids: usIds, total: usIds.length };
      freeCandidateUsIds = [...gamedealsUs, ...usAddonSet, ...oldFreeUsItems.map((it) => it.id)];
      console.log(`US: カタログユニバース 価格チェック対象 ${usIds.length} 件`);
    } else {
      us = await fetchDealsIds(DEALS_URL_US);
      console.log(`US: 対象 ${us.total} 件 / ID取得 ${us.ids.length} 件`);
      try {
        const chanUs = await fetchChannelIds('en-US', 'US');
        const addedUs = unionIds(us.ids, chanUs);
        console.log(`US: セールチャンネル ${chanUs.length} 件 / 新規追加 ${addedUs} 件`);
      } catch (e) {
        console.log(`US: セールチャンネル取得失敗（MS一覧のみで継続）: ${e.message}`);
      }
      if (jstDateOf(new Date()) <= '2026-12-18') {
        try {
          const bbfUs = await fetchChannelIds('en-US', 'US', 'BEYOND-BLACK-FRIDAY', 'BEYOND-BLACK-FRIDAY');
          const addedBbfUs = unionIds(us.ids, bbfUs);
          console.log(`US: Beyond Black Friday チャンネル ${bbfUs.length} 件 / 新規追加 ${addedBbfUs} 件`);
        } catch (e) {
          console.log(`US: Beyond Black Friday チャンネル取得失敗（他のソースで継続）: ${e.message}`);
        }
      }
      if (!process.env.ADDON_US_SKIP) {
        try {
          const usParentSet = new Set(us.ids);
          for (const g of usGp) usParentSet.add(g);
          for (const k of Object.keys(extras)) usParentSet.add(k.toUpperCase());
          let usParentIds = [...usParentSet];
          if (process.env.ADDON_PARENTS_LIMIT) usParentIds = usParentIds.slice(0, Number(process.env.ADDON_PARENTS_LIMIT));
          const usAddonIds = (await fetchAddonIds(usParentIds, 'en-US', 'US')).found;
          const usIdSet0 = new Set(us.ids);
          let addedUsAddon = 0;
          for (const a of usAddonIds) {
            usAddonSet.add(a);
            if (!usIdSet0.has(a)) { usIdSet0.add(a); us.ids.push(a); addedUsAddon++; }
          }
          console.log(`US: DLC発見: 親 ${usParentIds.length} 件 / アドオン ${usAddonIds.size} 件 / ID新規追加 ${addedUsAddon} 件`);
        } catch (e) {
          console.log(`US: DLC発見に失敗（ゲームのみで継続）: ${e.message}`);
        }
      }
      if (universeAddons.size) {
        const usIdSet1 = new Set(us.ids);
        let addedUniUs = 0;
        for (const a of universeAddons) {
          usAddonSet.add(a);
          if (!usIdSet1.has(a)) { usIdSet1.add(a); us.ids.push(a); addedUniUs++; }
        }
        console.log(`US: 総当たり発見済みアドオン: ${universeAddons.size} 件 / ID新規追加 ${addedUniUs} 件`);
      }
    }
    const usCat = await fetchCatalog(us.ids, 'en-US', 'US');
    console.log(`DisplayCatalog(US): 対象 ${us.ids.length} 件 / 取得 ${usCat.size} 件（経過 ${elapsed()}）`);
    const built = [];
    let usDropped = 0;
    for (const id of us.ids) {
      const p = usCat.get(id);
      const lp = p?.LocalizedProperties?.[0];
      const picked = p ? pickPriceAndDates(p, 'USD') : null;
      if (!p || !lp || !picked) { usDropped++; continue; }
      const price = picked.price.ListPrice;
      const msrp = picked.price.MSRP;
      const pct = Math.round((1 - price / msrp) * 100);
      if (pct <= 0) { usDropped++; continue; }
      const title = lp.ProductTitle;
      const item = {
        id,
        t: title,
        en: title,
        pub: lp.PublisherName || '',
        p: price,
        m: msrp,
        pct,
        end: picked.cond.EndDate,
        url: `https://www.xbox.com/en-US/games/store/${slugify(title)}/${id}`,
        start: picked.cond.StartDate,
      };
      const img = NO_COVER.has(id) ? null : pickImage(lp);
      if (img) item.img = img;
      if (!gallery[id]) { const g2 = pickGallery(lp); if (g2.length) gallery[id] = g2; }
      if (usGp.has(id)) item.gp = 1;
      const rt2 = pickRating(p);
      if (rt2) item.rt = rt2;
      if (usAddonSet.has(id) || isStandaloneDlc(title, title)) item.dlc = 1;
      if (bundledIds(p).length) item.bnd = 1;
      const szUs = pickSizeMb(p);
      if (szUs) item.sz = szUs;
      if (pickPcOnly(p, title, title)) item.pc = 1;
      const x = extras[id];
      if (x) item.x = x;
      built.push(item);
    }
    console.log(`US: 掲載 ${built.length} 件 / 除外 ${usDropped} 件`);
    console.log(`US: DLCフラグ ${built.filter((it) => it.dlc).length} 件 / バンドルフラグ ${built.filter((it) => it.bnd).length} 件`);
    // US版 PCゲーム用：availableOn が PC のみの商品にも pc フラグを付ける（JPと同じ和集合ルール）
    try {
      const availMapUsSale = await fetchAvailableOnMap(built.map((it) => it.id));
      let movedUs = 0;
      for (const it of built) {
        if (!it.pc && availableOnPcOnly(availMapUsSale.get(it.id.toUpperCase()))) { it.pc = 1; movedUs++; }
      }
      console.log(`US: PC専用 ${built.filter((it) => it.pc).length} 件（availableOn 追加移動 ${movedUs} 件）`);
    } catch (e) {
      console.log(`US: availableOn 取得失敗（従来ルールのみで継続）: ${e.message}`);
    }
    // ---- 無料リスト（US）：トップ無料ページ＋発見済み全IDから価格0を抽出 ----
    try {
      const topFreeUs = await fetchDealsIds('https://www.microsoft.com/en-us/store/top-free/games/xbox');
      const missingTopUs = topFreeUs.ids.filter((id) => !usCat.has(id));
      if (missingTopUs.length) {
        const topUsCat = await fetchCatalog(missingTopUs, 'en-US', 'US');
        for (const [k, v] of topUsCat) usCat.set(k, v);
      }
      const builtFreeUs = buildFreeItems([...topFreeUs.ids, ...(freeCandidateUsIds ?? us.ids)], usCat, usCat, {
        currency: 'USD', localePath: 'en-US', addonSet: usAddonSet, gpSet: usGp, extras, gallery, topOrder: topFreeUs.ids,
      });
      if (builtFreeUs.length >= 10) freeUsItems = builtFreeUs;
      console.log(`無料(US): トップ無料 ${topFreeUs.ids.length} 件 / 掲載 ${builtFreeUs.length} 件（うちDLC ${builtFreeUs.filter((it) => it.dlc).length} 件）`);
    } catch (e) {
      console.log(`無料(US)取得に失敗（前回分を維持）: ${e.message}`);
    }
    const usIdSet = new Set(built.map((x) => x.id));
    for (const bit of built) {
      for (const cid of bundledIds(usCat.get(bit.id))) {
        if (cid === bit.id) continue;
        if (!usIdSet.has(cid) && !jpIdSet.has(cid)) continue;
        const arr = (bundles[cid] ||= []);
        if (!arr.includes(bit.id)) arr.push(bit.id);
      }
    }
    if (built.length >= 100) { usItems = built; usCov = [us.total, usDropped, built.length]; }
    else console.log('US: 掲載件数が異常に少ないため前回分を維持します');
  } catch (e) {
    console.log(`USストア取得に失敗（前回分を維持）: ${e.message}`);
  }

  // ---- Deal With Game Pass（xbox.com のGPセール第1セクションのみ） ----
  let gpItems = null;
  try {
    const gpIds = await fetchGpDealIds();
    const gpJa = await fetchCatalog(gpIds, 'ja-JP');
    const gpEn = await fetchCatalog(gpIds, 'en-US');
    const builtGp = [];
    for (const id of gpIds) {
      const gp = gpJa.get(id);
      const lp = gp?.LocalizedProperties?.[0];
      const picked = gp ? pickGpPrice(gp) : null;
      if (!gp || !lp || !picked) continue;
      const price = picked.price.ListPrice;
      const msrp = picked.price.MSRP;
      const pct = Math.round((1 - price / msrp) * 100);
      if (pct <= 0) continue;
      const enTitle = gpEn.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
      const item = {
        id,
        t: lp.ProductTitle,
        en: enTitle,
        pub: lp.PublisherName || '',
        p: price,
        m: msrp,
        pct,
        end: picked.cond.EndDate,
        url: `https://www.xbox.com/ja-JP/games/store/${slugify(enTitle)}/${id}`,
        start: picked.cond.StartDate,
      };
      const img = NO_COVER.has(id) ? null : pickImage(lp);
      if (img) item.img = img;
      const gal = pickGallery(lp);
      if (gal.length && !gallery[id]) gallery[id] = gal;
      const rt = pickRating(gp);
      if (rt) item.rt = rt;
      if (gpSet.has(id)) item.gp = 1;
      if (isStandaloneDlc(lp.ProductTitle, enTitle)) item.dlc = 1;
      if (bundledIds(gp).length) item.bnd = 1;
      const szGpDeal = pickSizeMb(gp);
      if (szGpDeal) item.sz = szGpDeal;
      const x = extras[id];
      if (x) item.x = x;
      builtGp.push(item);
    }
    const gpIdSet = new Set(builtGp.map((x) => x.id));
    for (const bit of builtGp) {
      for (const cid of bundledIds(gpJa.get(bit.id))) {
        if (cid === bit.id) continue;
        if (!jpIdSet.has(cid) && !gpIdSet.has(cid)) continue;
        const arr = (bundles[cid] ||= []);
        if (!arr.includes(bit.id)) arr.push(bit.id);
      }
    }
    if (builtGp.length >= 1) gpItems = builtGp;
    console.log(`GPセール: 対象 ${gpIds.length} 件 / 掲載 ${builtGp.length} 件`);
  } catch (e) {
    console.log(`GPセール取得に失敗（前回分を維持）: ${e.message}`);
  }

  // ---- Deals With Game Pass（US版：en-US の deals-bigids → USカタログで会員価格USD） ----
  let gpUsDealItems = null;
  try {
    const gpUsIds = await fetchGpDealIds('en-US');
    const gpUsCat = await fetchCatalog(gpUsIds, 'en-US', 'US');
    const usGpSet2 = await fetchGamePassIds('US', 'en-us');
    const builtGpUsDeal = [];
    for (const id of gpUsIds) {
      const gp = gpUsCat.get(id);
      const lp = gp?.LocalizedProperties?.[0];
      const picked = gp ? pickGpPrice(gp, 'USD') : null;
      if (!gp || !lp || !picked) continue;
      const price = picked.price.ListPrice;
      const msrp = picked.price.MSRP;
      const pct = Math.round((1 - price / msrp) * 100);
      if (pct <= 0) continue;
      const title = lp.ProductTitle;
      const item = {
        id,
        t: title,
        en: title,
        pub: lp.PublisherName || '',
        p: price,
        m: msrp,
        pct,
        end: picked.cond.EndDate,
        url: `https://www.xbox.com/en-US/games/store/${slugify(title)}/${id}`,
        start: picked.cond.StartDate,
      };
      const img = NO_COVER.has(id) ? null : pickImage(lp);
      if (img) item.img = img;
      const gal = pickGallery(lp);
      if (gal.length && !gallery[id]) gallery[id] = gal;
      const rt = pickRating(gp);
      if (rt) item.rt = rt;
      if (usGpSet2.has(id)) item.gp = 1;
      if (isStandaloneDlc(title, title)) item.dlc = 1;
      if (bundledIds(gp).length) item.bnd = 1;
      const szGpUsDeal = pickSizeMb(gp);
      if (szGpUsDeal) item.sz = szGpUsDeal;
      const x = extras[id];
      if (x) item.x = x;
      builtGpUsDeal.push(item);
    }
    if (builtGpUsDeal.length >= 1) gpUsDealItems = builtGpUsDeal;
    console.log(`GPセール(US): 対象 ${gpUsIds.length} 件 / 掲載 ${builtGpUsDeal.length} 件`);
  } catch (e) {
    console.log(`GPセール(US)取得に失敗（前回分を維持）: ${e.message}`);
  }

  // ---- Free Play Days（xbox.com の Free Play Days チャンネル。週替わり） ----
  // チャンネルには Game Pass 会員権そのものの SKU（CFQ7TTC0KHS0/P85B/K5DJ）も混ざるため除外する。
  // 価格は通常価格（pickPriceAndDates。無料期間中も通常価格で表示）。割引が無くても掲載する。
  let fpdItems = null;
  try {
    const fpdIdsAll = await fetchChannelIds('en-US', 'US', 'FREE-PLAY-DAYS', 'FREE-PLAY-DAYS');
    const fpdIds = fpdIdsAll.filter((id) => !['CFQ7TTC0KHS0', 'CFQ7TTC0P85B', 'CFQ7TTC0K5DJ'].includes(id));
    const fpdJa = await fetchCatalog(fpdIds, 'ja-JP');
    const fpdEn = await fetchCatalog(fpdIds, 'en-US');
    const builtFpd = [];
    for (const id of fpdIds) {
      const fp = fpdJa.get(id);
      const lp = fp?.LocalizedProperties?.[0];
      const picked = fp ? pickPriceAndDates(fp) : null;
      if (!fp || !lp || !picked) continue;
      const price = picked.price.ListPrice;
      const msrp = picked.price.MSRP;
      const enTitle = fpdEn.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
      const item = {
        id,
        t: lp.ProductTitle,
        en: enTitle,
        pub: lp.PublisherName || '',
        p: price,
        m: msrp,
        pct: Math.round((1 - price / msrp) * 100),
        end: picked.cond.EndDate,
        url: `https://www.xbox.com/ja-JP/games/store/${slugify(enTitle)}/${id}`,
        start: picked.cond.StartDate,
      };
      const img = NO_COVER.has(id) ? null : pickImage(lp);
      if (img) item.img = img;
      const gal = pickGallery(lp);
      if (gal.length && !gallery[id]) gallery[id] = gal;
      const rt = pickRating(fp);
      if (rt) item.rt = rt;
      if (gpSet.has(id)) item.gp = 1;
      if (isStandaloneDlc(lp.ProductTitle, enTitle)) item.dlc = 1;
      if (bundledIds(fp).length) item.bnd = 1;
      const szFpd = pickSizeMb(fp);
      if (szFpd) item.sz = szFpd;
      const x = extras[id];
      if (x) item.x = x;
      builtFpd.push(item);
    }
    const fpdIdSet = new Set(builtFpd.map((x) => x.id));
    for (const bit of builtFpd) {
      for (const cid of bundledIds(fpdJa.get(bit.id))) {
        if (cid === bit.id) continue;
        if (!jpIdSet.has(cid) && !fpdIdSet.has(cid)) continue;
        const arr = (bundles[cid] ||= []);
        if (!arr.includes(bit.id)) arr.push(bit.id);
      }
    }
    // 取得成功で対象0件（期間終了後など）は空リストを公開する。前回保持は取得失敗時のみ。
    // 対象があるのに1件も構築できない場合は異常とみなして前回分を維持する。
    if (fpdIds.length === 0) fpdItems = [];
    else if (builtFpd.length >= 1) fpdItems = builtFpd;
    console.log(`Free Play Days: 対象 ${fpdIds.length} 件 / 掲載 ${builtFpd.length} 件`);
  } catch (e) {
    console.log(`Free Play Days取得に失敗（前回分を維持）: ${e.message}`);
  }

  // ---- Free Play Days（US版：同じチャンネルを USカタログで USD 価格） ----
  let fpdUsItems = null;
  try {
    const fpdUsIdsAll = await fetchChannelIds('en-US', 'US', 'FREE-PLAY-DAYS', 'FREE-PLAY-DAYS');
    const fpdUsIds = fpdUsIdsAll.filter((id) => !['CFQ7TTC0KHS0', 'CFQ7TTC0P85B', 'CFQ7TTC0K5DJ'].includes(id));
    const fpdUsCat = await fetchCatalog(fpdUsIds, 'en-US', 'US');
    const builtFpdUs = [];
    for (const id of fpdUsIds) {
      const fp = fpdUsCat.get(id);
      const lp = fp?.LocalizedProperties?.[0];
      const picked = fp ? pickPriceAndDates(fp, 'USD') : null;
      if (!fp || !lp || !picked) continue;
      const price = picked.price.ListPrice;
      const msrp = picked.price.MSRP;
      const title = lp.ProductTitle;
      const item = {
        id,
        t: title,
        en: title,
        pub: lp.PublisherName || '',
        p: price,
        m: msrp,
        pct: Math.round((1 - price / msrp) * 100),
        end: picked.cond.EndDate,
        url: `https://www.xbox.com/en-US/games/store/${slugify(title)}/${id}`,
        start: picked.cond.StartDate,
      };
      const img = NO_COVER.has(id) ? null : pickImage(lp);
      if (img) item.img = img;
      const gal = pickGallery(lp);
      if (gal.length && !gallery[id]) gallery[id] = gal;
      const rt = pickRating(fp);
      if (rt) item.rt = rt;
      if (isStandaloneDlc(title, title)) item.dlc = 1;
      if (bundledIds(fp).length) item.bnd = 1;
      const szFpdUs = pickSizeMb(fp);
      if (szFpdUs) item.sz = szFpdUs;
      const x = extras[id];
      if (x) item.x = x;
      builtFpdUs.push(item);
    }
    if (fpdUsIds.length === 0) fpdUsItems = [];
    else if (builtFpdUs.length >= 1) fpdUsItems = builtFpdUs;
    console.log(`Free Play Days(US): 対象 ${fpdUsIds.length} 件 / 掲載 ${builtFpdUs.length} 件`);
  } catch (e) {
    console.log(`Free Play Days(US)取得に失敗（前回分を維持）: ${e.message}`);
  }

  const prevSet = new Set(oldIds);
  const newCount = items.filter((it) => !prevSet.has(it.id)).length;
  console.log(`新着 ${newCount} 件`);

  // ---- 価格履歴の記録 ----
  // { id: [[yyyy-mm-dd, price], ...] }。初出はセール開始日（60日以内なら）を、その後は価格が変わった日だけ点を打つ
  let hist = {};
  try { hist = JSON.parse(readFileSync(join(ROOT, 'price-history.json'), 'utf8')); } catch { hist = {}; }
  const today = jstDateOf(new Date());
  let histNew = 0, histChanged = 0;
  for (const it of items) {
    const pts = hist[it.id];
    if (!Array.isArray(pts) || !pts.length) {
      let seed = today;
      if (it.start) {
        const sd = jstDateOf(new Date(it.start));
        const days = Math.round((new Date(today) - new Date(sd)) / 86400000);
        if (days >= 0 && days <= 60) seed = sd;
      }
      hist[it.id] = [[seed, it.p]];
      histNew++;
    } else if (pts[pts.length - 1][1] !== it.p) {
      pts.push([today, it.p]);
      histChanged++;
    }
  }
  writeFileSync(join(ROOT, 'price-history.json'), JSON.stringify(hist));
  writeFileSync(join(ROOT, 'gallery.json'), JSON.stringify(gallery));
  writeFileSync(join(ROOT, 'bundles.json'), JSON.stringify(bundles));
  console.log(`バンドル逆引き: ${Object.keys(bundles).length} 件`);
  console.log(`ギャラリー: ${Object.keys(gallery).length} 件`);
  console.log(`価格履歴: 新規 ${histNew} 件 / 価格変更 ${histChanged} 件 / 累計 ${Object.keys(hist).length} 件`);

  // ---- XBOX Game Pass チェック用カタログ（公式 sigl のプラン別リスト） ----
  // 失敗してもセール側を止めない。失敗時や掲載が異常に少ない回は前回分を維持する。
  let gpCatItems = null;
  let gpSoonItems = null;
  let gpUsItems = null;
  try {
    const plans = await fetchGamePassPlans();
    const leavingSet = await fetchSiglUnion(GP_LEAVING_SIGLS);
    const comingIds = await fetchSiglUnion(GP_COMING_SIGLS);
    // まもなく消えるは公式カタログ（終了 sigl）基準。終了日は emerald 商品情報の exitDateUTC から取る
    const leavingExit = await fetchPassExitMap([...leavingSet]);
    console.log(`GP: まもなく終了 ${leavingSet.size} 件（終了日取得 ${leavingExit.size} 件） / 近日追加 ${comingIds.size} 件`);
    const gpUnion = [...plans.ult];
    const [gpJa, gpEn] = [await fetchCatalog(gpUnion, 'ja-JP'), await fetchCatalog(gpUnion, 'en-US')];
    // 追加日トラッキング（gp-history.json。消えたIDは残し、再追加で初出日がリセットされない）
    let gpHist = {};
    try { gpHist = JSON.parse(readFileSync(join(ROOT, 'gp-history.json'), 'utf8')); } catch { gpHist = {}; }
    let gpHistNew = 0;
    // 追加日の外部ソース: コミュニティ管理の Game Pass Master List（u/ABattleVet のスプレッドシート）。
    // 新規タイトルはまずここで追加日を引く。EA Play 作品の 2020-11-10 より前の日付は EA ボルト時代の
    // 日付の可能性が高いため採用しない（Game Pass 参加は EA Play 統合の 2020-11-10 以降）。
    // 表記ゆれ吸収: 年号・版表記・プラットフォーム接尾辞・日本版タイトル（BIOHAZARD等）を正規化して照合する。
    // ただしカタログ側とシート側で異なる年号が付いている場合は別作品（リメイク等）とみなして照合しない。
    const gpSheetYear = (s) => { const m = (s || '').match(/\b(19|20)\d{2}\b/); return m ? m[0] : null; };
    const gpSheetNorm = (s) => {
      let x = (s || '').toLowerCase().replace(/[™®©]/g, '').replace(/&/g, ' and ').replace(/['’]/g, "'").replace(/biohazard/g, 'resident evil').replace(/psychobreak/g, 'evil within').replace(/[^a-z0-9]+/g, ' ');
      x = ' ' + x + ' ';
      x = x.replace(/\b(19|20)\d{2}\b/g, ' ');
      x = x.replace(/\b(z|ver|re|version)\b/g, ' ');
      const pats = [/ (xbox one|xbox series x s|series x s) *$/, / (for windows|for xbox) *$/, / (windows 10|windows|pc) *$/, / (standard edition|digital standard edition|standard|anniversary edition|year \d+ edition|year \d+|game of the year edition|ultimate edition|definitive edition|complete edition|ea play edition|edition) *$/, / (game preview|preview) *$/];
      let prev = ''; let guard = 0;
      while (prev !== x && guard++ < 8) { prev = x; for (const p of pats) x = x.replace(p, ' '); }
      x = x.replace(/^ the /, ' ');
      return x.replace(/\s+/g, ' ').trim();
    };
    const gpSheetByTitle = new Map();
    const gpSheetByFlat = new Map();
    try {
      const gviz = await (await fetch('https://docs.google.com/spreadsheets/d/1kspw-4paT-eE5-mrCrc4R9tg70lH2ZTFrJOUmOtOytg/gviz/tq?tqx=out:json&gid=0')).text();
      const table = JSON.parse(gviz.replace(/^\/\*O_o\*\/\ngoogle\.visualization\.Query\.setResponse\(/, '').replace(/\);\s*$/, '')).table;
      for (const row of table.rows.slice(2)) {
        const c = row.c || [];
        const game = c[0]?.v;
        const addedRaw = c[4]?.v;
        if (!game || typeof addedRaw !== 'string') continue;
        const m = addedRaw.match(/Date\((\d+),(\d+),(\d+)\)/);
        if (!m) continue;
        const added = `${m[1]}-${String(+m[2] + 1).padStart(2, '0')}-${String(+m[3]).padStart(2, '0')}`;
        const entry = { added, year: gpSheetYear(game) };
        const k1 = gpSheetNorm(game);
        if (!gpSheetByTitle.has(k1)) gpSheetByTitle.set(k1, entry);
        const k2 = k1.replace(/ /g, '');
        if (!gpSheetByFlat.has(k2)) gpSheetByFlat.set(k2, entry);

      }
      console.log(`GP追加日シート: ${gpSheetByTitle.size} 件`);
    } catch (e) {
      console.log('GP追加日シートの取得に失敗（追加日は本日で記録）:', e.message);
    }
    // そろそろ消えるかもはシートの Likely Leaving タブに一致させる（在籍期間の長い Active タイトル上位の予測リスト）。
    // まもなく消えるは公式カタログ（終了 sigl＋exitDateUTC）基準で、シートは使わない（2026-12-13 変更）。
    const gpLikelyByTitle = new Map();
    const gpLikelyByFlat = new Map();
    async function fetchGpSheetTab(sheetName, put) {
      try {
        const gviz = await (await fetch(`https://docs.google.com/spreadsheets/d/1kspw-4paT-eE5-mrCrc4R9tg70lH2ZTFrJOUmOtOytg/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(sheetName)}`)).text();
        const table = JSON.parse(gviz.replace(/^\/\*O_o\*\/\ngoogle\.visualization\.Query\.setResponse\(/, '').replace(/\);\s*$/, '')).table;
        let n = 0;
        for (const row of table.rows.slice(2)) {
          const c = row.c || [];
          const game = c[0]?.v;
          if (!game) continue;
          const k1 = gpSheetNorm(game);
          const k2 = k1.replace(/ /g, '');
          put(k1, k2, c, game);
          n++;
        }
        console.log(`GPシート「${sheetName}」: ${n} 件`);
      } catch (e) {
        console.log(`GPシート「${sheetName}」の取得に失敗:`, e.message);
      }
    }
    await fetchGpSheetTab('Likely Leaving', (k1, k2) => {
      if (!gpLikelyByTitle.has(k1)) gpLikelyByTitle.set(k1, true);
      if (!gpLikelyByFlat.has(k2)) gpLikelyByFlat.set(k2, true);
    });
    const gpSheetDateFor = (enTitle, jpTitle, isEa) => {
      const year = gpSheetYear(enTitle) || gpSheetYear(jpTitle);
      const hit = gpSheetByTitle.get(gpSheetNorm(enTitle)) || gpSheetByTitle.get(gpSheetNorm(jpTitle)) || gpSheetByFlat.get(gpSheetNorm(enTitle).replace(/ /g, '')) || gpSheetByFlat.get(gpSheetNorm(jpTitle).replace(/ /g, ''));
      if (!hit) return null;
      if (year && hit.year && year !== hit.year) return null;
      if (isEa && hit.added < '2020-11-10') return null;
      return hit.added;
    };
    const gpSheetLikelyFor = (enTitle, jpTitle) => {
      const year = gpSheetYear(enTitle) || gpSheetYear(jpTitle);
      const hit = gpLikelyByTitle.get(gpSheetNorm(enTitle)) || gpLikelyByTitle.get(gpSheetNorm(jpTitle)) || gpLikelyByFlat.get(gpSheetNorm(enTitle).replace(/ /g, '')) || gpLikelyByFlat.get(gpSheetNorm(jpTitle).replace(/ /g, ''));
      if (!hit) return false;
      return true;
    };
    const builtGpCat = [];
    for (const id of gpUnion) {
      const p = gpJa.get(id);
      const lp = p?.LocalizedProperties?.[0];
      if (!p || !lp) continue;
      const enTitle = gpEn.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
      if (!gpHist[id]) { gpHist[id] = today; gpHistNew++; }
      const pl = [];
      if (plans.ess.has(id)) pl.push('ess');
      else if (plans.prem.has(id)) pl.push('prem');
      else pl.push('ult');
      if (plans.pcgp.has(id)) pl.push('pcgp');
      if (plans.ea.has(id)) pl.push('ea');
      if (plans.ubi.has(id)) pl.push('ubi');
      const item = {
        id,
        t: lp.ProductTitle,
        en: enTitle,
        pub: lp.PublisherName || '',
        url: `https://www.xbox.com/ja-JP/games/store/${slugify(enTitle)}/${id}`,
        start: gpHist[id],
        pl,
        ad: gpHist[id],
      };
      const img = NO_COVER.has(id) ? null : pickImage(lp);
      if (img) item.img = img;
      const gal = pickGallery(lp);
      if (gal.length && !gallery[id]) gallery[id] = gal;
      const rt = pickRating(p);
      if (rt) item.rt = rt;
      if (leavingSet.has(id)) {
        item.lv = 1;
        if (leavingExit.get(id)) item.lvd = leavingExit.get(id);
      }
      if (gpSheetLikelyFor(enTitle, lp.ProductTitle)) item.lk = 1;
      if (bundledIds(p).length) item.bnd = 1;
      const szGpCat = pickSizeMb(p);
      if (szGpCat) item.sz = szGpCat;
      if (pickPcOnly(p, lp.ProductTitle, enTitle)) item.pco = 1;
      const x = extras[id];
      if (x) item.x = x;
      builtGpCat.push(item);
    }
    // ---- GP 海外だけ（US sigl カタログ − JP カタログ。US専用タイトル） ----
    // タイトルは US カタログ基準（日本語タイトルがあればそれも付ける）。GPカードは価格を
    // 表示しないため価格は持たない。追加日はシート照合→無ければ当日。ストアURLは US 版。
    try {
      const usPlans = await fetchGamePassPlans('US', 'en-us');
      const usOnlyIds = [...usPlans.ult].filter((id) => !plans.ult.has(id));
      const [usJa, usEn] = [await fetchCatalog(usOnlyIds, 'ja-JP'), await fetchCatalog(usOnlyIds, 'en-US', 'US')];
      const builtGpUs = [];
      for (const id of usOnlyIds) {
        const p = usEn.get(id) || usJa.get(id);
        const lp = p?.LocalizedProperties?.[0];
        if (!p || !lp) continue;
        const enTitle = usEn.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
        const jpTitle = usJa.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
        const ad = gpHist[id] || today;
        if (!gpHist[id]) { gpHist[id] = ad; }
        const pl = [];
        if (usPlans.ess.has(id)) pl.push('ess');
        else if (usPlans.prem.has(id)) pl.push('prem');
        else pl.push('ult');
        if (usPlans.pcgp.has(id)) pl.push('pcgp');
        if (usPlans.ea.has(id)) pl.push('ea');
        if (usPlans.ubi.has(id)) pl.push('ubi');
        const item = {
          id,
          t: jpTitle,
          en: enTitle,
          pub: lp.PublisherName || '',
          url: `https://www.xbox.com/en-US/games/store/${slugify(enTitle)}/${id}`,
          start: ad,
          pl,
          ad,
        };
        const img = NO_COVER.has(id) ? null : pickImage(lp);
        if (img) item.img = img;
        const gal = pickGallery(lp);
        if (gal.length && !gallery[id]) gallery[id] = gal;
        const rt = pickRating(p);
        if (rt) item.rt = rt;
        if (gpSheetLikelyFor(enTitle, jpTitle)) item.lk = 1;
        if (bundledIds(p).length) item.bnd = 1;
        const szGpUs = pickSizeMb(p);
        if (szGpUs) item.sz = szGpUs;
        if (pickPcOnly(p, jpTitle, enTitle)) item.pco = 1;
        const x = extras[id];
        if (x) item.x = x;
        builtGpUs.push(item);
      }
      try {
        const availMapUs = await fetchAvailableOnMap(builtGpUs.map((it) => it.id));
        for (const it of builtGpUs) {
          if (!it.pco && availableOnPcOnly(availMapUs.get(it.id.toUpperCase()))) it.pco = 1;
        }
      } catch { /* 判定材料なしとして継続 */ }
      if (builtGpUs.length >= 1) {
        gpUsItems = builtGpUs;
        console.log(`GP海外だけ: 掲載 ${builtGpUs.length} 件`);
      } else {
        console.log('GP海外だけ: 掲載 0 件のため前回分を維持します');
      }
    } catch (e) {
      console.log(`GP海外だけ取得に失敗（前回分を維持）: ${e.message}`);
    }

    // 「一緒にプレイする」(availableOn) が PC のみの商品も PC専用へ寄せる（セール側と同じ和集合ルール）
    try {
      const availMapGp = await fetchAvailableOnMap(builtGpCat.map((it) => it.id));
      for (const it of builtGpCat) {
        if (!it.pco && availableOnPcOnly(availMapGp.get(it.id.toUpperCase()))) it.pco = 1;
      }
    } catch { /* 判定材料なしとして継続 */ }
    if (builtGpCat.length >= 100) {
      writeFileSync(join(ROOT, 'gp-history.json'), JSON.stringify(gpHist));
      gpCatItems = builtGpCat;
      console.log(`GPカタログ: 掲載 ${builtGpCat.length} 件 / 新規追加日 ${gpHistNew} 件 / まもなく終了 ${builtGpCat.filter((it) => it.lv).length} 件 / 容量取得 ${builtGpCat.filter((it) => it.sz).length} 件`);
      console.log(`GPカタログ: プラン別 エッセンシャル ${builtGpCat.filter((it) => it.pl.includes('ess')).length} / プレミアム ${builtGpCat.filter((it) => it.pl.includes('prem')).length} / Ultimate ${builtGpCat.filter((it) => it.pl.includes('ult')).length} / PC Game Pass ${builtGpCat.filter((it) => it.pl.includes('pcgp')).length} / EA Play ${builtGpCat.filter((it) => it.pl.includes('ea')).length} / Ubisoft+ ${builtGpCat.filter((it) => it.pl.includes('ubi')).length}`);
    } else {
      console.log(`GPカタログ: 掲載 ${builtGpCat.length} 件と少ないため前回分を維持します`);
    }
    // 近日追加：カタログからタイトル・カバーを付け、発売日が未来のものだけ日付を表示
    const [csJa, csEn] = [await fetchCatalog([...comingIds], 'ja-JP'), await fetchCatalog([...comingIds], 'en-US')];
    const builtSoon = [];
    for (const id of comingIds) {
      const p = csJa.get(id);
      const lp = p?.LocalizedProperties?.[0];
      if (!p || !lp) continue;
      const enTitle = csEn.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
      const rel = p.MarketProperties?.[0]?.OriginalReleaseDate || '';
      // 9998-12-30 は発売日未定のプレースホルダーのため日付なしとする
      const dt = rel && rel.slice(0, 10) > today && rel.slice(0, 4) < '2100' ? rel.slice(0, 10) : '';
      const sItem = { id, t: lp.ProductTitle, en: enTitle, url: `https://www.xbox.com/ja-JP/games/store/${slugify(enTitle)}/${id}`, dt };
      const img2 = NO_COVER.has(id) ? null : pickImage(lp);
      if (img2) sItem.img = img2;
      builtSoon.push(sItem);
    }
    gpSoonItems = builtSoon;
    console.log(`GP近日追加: ${builtSoon.length} 件`);
  } catch (e) {
    console.log(`GPカタログ取得に失敗（前回分を維持）: ${e.message}`);
  }

// IncludedInSubscription フィルタで xbox.com all-games ブラウズを取得する。
// Filters は filters オブジェクトの JSON を Base64 化したもの（文字列・生オブジェクトでは 400/500 になる）。
async function fetchIncludedInSubscriptionIds(locale, market, subId = 'CFQ7TTC0QH5H') {
  const filters = Buffer.from(JSON.stringify({ IncludedInSubscription: { id: 'IncludedInSubscription', choices: [{ id: subId }] } })).toString('base64');
  const key = `BROWSE_CHANNELID=_FILTERS=INCLUDEDINSUBSCRIPTION=${subId}`;
  const ids = new Set();
  let ct = null;
  for (let page = 0; page < 200; page++) {
    let ch = null;
    for (let t = 0; t < 3 && !ch; t++) {
      try {
        const res = await fetchRetry(`${CHANNEL_URL}?locale=${locale}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-MS-API-Version': '1.1',
            'MS-CV': 'q8vT2kLm9xR4sN6p.0',
            'x-xbl-client-name': 'xbox.com',
            'x-xbl-client-type': 'web',
            'X-XBL-Contract-Version': '3',
            'x-xbl-market': market,
            Origin: 'https://www.xbox.com',
            Referer: `https://www.xbox.com/${locale}/games/all-games/console?IncludedInSubscription=${subId}`,
            'User-Agent': UA['User-Agent'],
          },
          body: JSON.stringify({ ChannelId: null, Filters: filters, ReturnFilters: true, ChannelKeyToBeUsedInResponse: key, EncodedCT: ct }),
        });
        const data = await res.json();
        ch = data?.channels?.[key] || null;
      } catch { /* 応答が欠ける場合は再試行する */ }
      if (!ch) await sleep(500 * (t + 1));
    }
    if (!ch) break;
    for (const p of ch.products || []) {
      const id = String(p.productId || '').toUpperCase();
      if (id) ids.add(id);
    }
    ct = ch.encodedCT || null;
    if (!ct) break;
    let dec;
    try { dec = JSON.parse(Buffer.from(ct, 'base64').toString('utf8')); } catch { break; }
    if (!dec.HasMore) break;
    await sleep(300);
  }
  return [...ids];
}

  // ---- Ubisoft+ Premium対応ソフト（GPモードの「Ubisoft+ Premium」ボタン用） ----
  // Game Pass カタログには出てこない単独プランの対応ソフト。xbox.com all-games の
  // IncludedInSubscription=CFQ7TTC0QH5H フィルタ（JP＋US の和集合）から取り、
  // DisplayCatalog でタイトル・価格等を付ける。
  // 失敗してもセール側・GP側を止めない。失敗時や掲載が異常に少ない回は前回分を維持する。
  let ubipItems = null;
  try {
    const ubipIds = [...new Set([
      ...(await fetchIncludedInSubscriptionIds('ja-JP', 'JP')),
      ...(await fetchIncludedInSubscriptionIds('en-US', 'US')),
    ])];
    const [ubJa, ubEn] = [await fetchCatalog(ubipIds, 'ja-JP'), await fetchCatalog(ubipIds, 'en-US')];
    const builtUbip = [];
    for (const id of ubipIds) {
      const p = ubJa.get(id) || ubEn.get(id);
      const lp = p?.LocalizedProperties?.[0];
      if (!p || !lp) continue;
      // JP購入価格が無いタイトル（サブスク専用 availability で価格0）も漏らさず掲載する。
      // 価格は表示しないため、取れない場合は 0 のままにする（2026-12-13 調査で31件の漏れを確認）。
      const picked = pickPriceAndDates(p);
      const enTitle = ubEn.get(id)?.LocalizedProperties?.[0]?.ProductTitle || lp.ProductTitle;
      const price = picked ? picked.price.ListPrice : 0;
      const msrp = picked ? picked.price.MSRP : 0;
      const item = {
        id,
        t: lp.ProductTitle,
        en: enTitle,
        pub: lp.PublisherName || '',
        p: price,
        m: msrp,
        pct: msrp > 0 ? Math.round((1 - price / msrp) * 100) : 0,
        end: picked ? picked.cond.EndDate : '',
        url: `https://www.xbox.com/ja-JP/games/store/${slugify(enTitle)}/${id}`,
        ubip: 1,
      };
      const img = NO_COVER.has(id) ? null : pickImage(lp);
      if (img) item.img = img;
      const gal = pickGallery(lp);
      if (gal.length && !gallery[id]) gallery[id] = gal;
      const rt = pickRating(p);
      if (rt) item.rt = rt;
      if (bundledIds(p).length) item.bnd = 1;
      const szUbip = pickSizeMb(p);
      if (szUbip) item.sz = szUbip;
      const x = extras[id];
      if (x) item.x = x;
      builtUbip.push(item);
    }
    if (builtUbip.length >= 10) {
      ubipItems = builtUbip;
      console.log(`Ubisoft+ Premium: 対象 ${ubipIds.length} 件 / 掲載 ${builtUbip.length} 件（JP価格なし ${builtUbip.filter((it) => !it.m).length} 件）`);
    } else {
      console.log(`Ubisoft+ プレミアム: 掲載 ${builtUbip.length} 件と少ないため前回分を維持します`);
    }
  } catch (e) {
    console.log(`Ubisoft+ Premium取得に失敗（前回分を維持）: ${e.message}`);
  }
  // GPカタログ分のギャラリーも gallery.json に反映する（上の書き出しより後で集めた分）
  writeFileSync(join(ROOT, 'gallery.json'), JSON.stringify(gallery));

  // PC専用タイトルは ITEMS_PC へ分離する（価格履歴・新着判定は分離前の全件で行う）。
  // 判定が異常に少ない回は分離せず、前回の ITEMS_PC を維持する（安全装置）。
  let pcItems = items.filter((it) => it.pc);
  let jpItems = items.filter((it) => !it.pc);
  if (pcItems.length < 10) {
    console.log(`PC専用判定が ${pcItems.length} 件と少ないため分離しません`);
    pcItems = oldPcItems;
    jpItems = items;
  } else {
    console.log(`PC専用分離: ${pcItems.length} 件`);
  }

  // XBOXニュース収集（失敗・少量時は前回分を維持）
  let newsItems = oldNewsItems;
  try {
    const fetchedNews = await fetchNewsItems();
    if (fetchedNews.length >= 5) { newsItems = fetchedNews; console.log(`ニュース: ${fetchedNews.length} 件`); }
    else console.log(`ニュース取得が ${fetchedNews.length} 件と少ないため前回分を維持します`);
  } catch (e) { console.log(`ニュース取得に失敗（前回分を維持）: ${e.message}`); }

  // 実績一覧（2026-12-13 実績アート対応、2026-12-17 分割移行）:
  // 公開物は ach/<productId>.json（ゲームごとの一覧、モーダルを開いた時だけ取得）と
  // ach-index.json（{productId: [実績数, 合計G, 独自スコア?]}）のみ。マスター ach-lists.json は
  // リポジトリに置かずキット側で保持し、分割は scripts/split-ach.mjs が行う。
  // カードの実績数/G/独自スコア表示は ach-index.json から各アイテムへ ac として埋め込む。
  // NEWS_ONLY 実行はここへ到達する前に return するので処理しない。
  try {
    let achCount = null;
    if (existsSync(join(ROOT, 'ach-index.json'))) {
      achCount = JSON.parse(readFileSync(join(ROOT, 'ach-index.json'), 'utf8'));
    } else {
      // 移行前のフォールバック: マスターから分割生成と実績数集計を行う（旧方式）
      const achLists = JSON.parse(readFileSync(join(ROOT, 'ach-lists.json'), 'utf8'));
      // 同一titleIdの重複SKUは {"tid","ref":<代表pid>,"n","g"} で代表のlistを参照する
      const resolveAchList = (entry, depth = 0) => {
        if (!entry || depth > 5) return [];
        if (Array.isArray(entry.list)) return entry.list;
        if (entry.ref) return resolveAchList(achLists[entry.ref], depth + 1);
        return [];
      };
      const achDir = join(ROOT, 'ach');
      mkdirSync(achDir, { recursive: true });
      achCount = {};
      let achFiles = 0;
      for (const [pid, entry] of Object.entries(achLists)) {
        const list = resolveAchList(entry);
        if (list.length) {
          let g = 0;
          for (const a of list) g += a[1] || 0;
          achCount[pid] = [list.length, g];
        }
        if (/^[0-9A-Za-z]{12}$/.test(pid)) {
          writeFileSync(join(achDir, pid + '.json'), JSON.stringify({ list }));
          achFiles++;
        }
      }
      // 正本から消えたゲームの分割ファイルは残さない
      for (const f of readdirSync(achDir)) {
        if (f.endsWith('.json') && !Object.prototype.hasOwnProperty.call(achLists, f.slice(0, -5))) {
          unlinkSync(join(achDir, f));
        }
      }
      console.log(`実績一覧分割（旧方式）: ach/ に ${achFiles} ファイル生成`);
    }
    const applyAc = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const it of arr) {
        if (it && achCount[it.id]) it.ac = achCount[it.id];
        else if (it) delete it.ac;
      }
    };
    [jpItems, pcItems, usItems, oldUsItems, gpItems, oldGpItems, fpdItems, oldFpdItems,
     gpUsDealItems, oldGpUsDealItems, fpdUsItems, oldFpdUsItems, freeItems, oldFreeItems,
     freeUsItems, oldFreeUsItems, gpCatItems, oldGpCatItems, gpUsItems, oldGpUsItems,
     gpSoonItems, oldGpSoon, ubipItems, oldUbipItems].forEach(applyAc);
    // taCov は従来クライアント表示（JP掲載分のうち公式リスト or TAデータがある件数）に合わせる
    taCount = jpItems.filter((it) => it.ac || it.x).length;
    console.log(`実績数埋め込み: ach-index ${Object.keys(achCount).length} ゲーム`);
  } catch (e) {
    console.log(`実績数の埋め込みに失敗（セール本体は継続）: ${e.message}`);
  }

  // HowLongToBeat 時間（2026-12-17 追加、同日HLTB統一）: コンプ時間はHLTBを正とし、
  // TA時間があっても埋め込む（表示・フィルタ側でHLTB優先、HLTB未取得のみTA時間を暫定表示）。
  // hltb-extras.json は {productId: [メインH, メイン+サブH, コンプH, hltbId]} で
  // scripts/fetch_hltb.py（トップアップ時にスクリプト実行、トークンほぼゼロ）が更新する。
  // DLC には付けない。
  try {
    let hltbExtras = {};
    try { hltbExtras = JSON.parse(readFileSync(join(ROOT, 'hltb-extras.json'), 'utf8')); } catch { hltbExtras = {}; }
    let hltbCount = 0;
    const applyHltb = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const it of arr) {
        if (!it) continue;
        const hl = hltbExtras[it.id];
        if (hl && !it.dlc && hl.some((v, i) => i < 3 && v != null)) {
          if (!it.hl) hltbCount++;
          it.hl = hl;
        } else {
          delete it.hl;
        }
      }
    };
    [jpItems, pcItems, usItems, oldUsItems, gpItems, oldGpItems, fpdItems, oldFpdItems,
     gpUsDealItems, oldGpUsDealItems, fpdUsItems, oldFpdUsItems, freeItems, oldFreeItems,
     freeUsItems, oldFreeUsItems, gpCatItems, oldGpCatItems, gpUsItems, oldGpUsItems,
     gpSoonItems, oldGpSoon, ubipItems, oldUbipItems].forEach(applyHltb);
    console.log(`HLTB時間埋め込み: ${hltbCount} ゲーム（hltb-extras ${Object.keys(hltbExtras).length} 件）`);
  } catch (e) {
    console.log(`HLTB時間の埋め込みに失敗（セール本体は継続）: ${e.message}`);
  }

  // PREV_IDS ← 差し替え前の ITEMS のID一覧
  const prevSpan = extractArray(html, 'var PREV_IDS =');
  html = html.slice(0, prevSpan.open) + JSON.stringify(oldIds) + html.slice(prevSpan.close + 1);
  // ITEMS 差し替え（PREV 差し替えで位置がずれるため再取得）
  const span2 = extractArray(html, 'var ITEMS =');
  html = html.slice(0, span2.open) + JSON.stringify(jpItems) + html.slice(span2.close + 1);
  // ITEMS_US 差し替え（取得できなかった回は前回分をそのまま埋め戻す）
  const spanUs = extractArray(html, 'var ITEMS_US =');
  html = html.slice(0, spanUs.open) + JSON.stringify(usItems ?? oldUsItems) + html.slice(spanUs.close + 1);
  html = html.replace(/var US_COV = \[[\d,\s]*\];/, () => 'var US_COV = [' + (usCov ?? oldUsCov).join(', ') + '];');
  try {
    const spanGp = extractArray(html, 'var ITEMS_GP =');
    html = html.slice(0, spanGp.open) + JSON.stringify(gpItems ?? oldGpItems) + html.slice(spanGp.close + 1);
  } catch { console.log('ITEMS_GP の埋め込み先がありません'); }
  try {
    const spanFpd = extractArray(html, 'var ITEMS_FPD =');
    html = html.slice(0, spanFpd.open) + JSON.stringify(fpdItems ?? oldFpdItems) + html.slice(spanFpd.close + 1);
  } catch { console.log('ITEMS_FPD の埋め込み先がありません'); }
  const embedList = (marker, value) => {
    try {
      const span = extractArray(html, marker);
      html = html.slice(0, span.open) + JSON.stringify(value) + html.slice(span.close + 1);
    } catch (e) {
      console.log(marker + ' の埋め込みに失敗 (' + e.message + ')。US_COV の前に挿入します');
      const anchor = html.indexOf('var US_COV =');
      if (anchor >= 0) html = html.slice(0, anchor) + marker + ' ' + JSON.stringify(value) + ';\n      ' + html.slice(anchor);
      else console.log(marker + ' の挿入先もありません');
    }
  };
  embedList('var ITEMS_GP_US =', gpUsDealItems ?? oldGpUsDealItems);
  embedList('var ITEMS_FPD_US =', fpdUsItems ?? oldFpdUsItems);
  embedList('var ITEMS_FREE =', freeItems ?? oldFreeItems);
  embedList('var ITEMS_FREE_US =', freeUsItems ?? oldFreeUsItems);
  try {
    const spanPc = extractArray(html, 'var ITEMS_PC =');
    html = html.slice(0, spanPc.open) + JSON.stringify(pcItems) + html.slice(spanPc.close + 1);
  } catch { console.log('ITEMS_PC の埋め込み先がありません'); }
  try {
    const spanGpCat = extractArray(html, 'var ITEMS_GPCAT =');
    html = html.slice(0, spanGpCat.open) + JSON.stringify(gpCatItems ?? oldGpCatItems) + html.slice(spanGpCat.close + 1);
  } catch { console.log('ITEMS_GPCAT の埋め込み先がありません'); }
  try {
    const spanGpUs = extractArray(html, 'var ITEMS_GPUS =');
    html = html.slice(0, spanGpUs.open) + JSON.stringify(gpUsItems ?? oldGpUsItems) + html.slice(spanGpUs.close + 1);
  } catch (e) {
    console.log('ITEMS_GPUS の埋め込みに失敗 (' + e.message + ')。GP_SOON の前に挿入します');
    const anchor = html.indexOf('var GP_SOON =');
    if (anchor >= 0) html = html.slice(0, anchor) + 'var ITEMS_GPUS = ' + JSON.stringify(gpUsItems ?? oldGpUsItems) + ';\n      ' + html.slice(anchor);
    else console.log('ITEMS_GPUS の挿入先もありません');
  }
  try {
    const spanGpSoon = extractArray(html, 'var GP_SOON =');
    html = html.slice(0, spanGpSoon.open) + JSON.stringify(gpSoonItems ?? oldGpSoon) + html.slice(spanGpSoon.close + 1);
  } catch { console.log('GP_SOON の埋め込み先がありません'); }
  try {
    const spanUbip = extractArray(html, 'var ITEMS_UBIP =');
    html = html.slice(0, spanUbip.open) + JSON.stringify(ubipItems ?? oldUbipItems) + html.slice(spanUbip.close + 1);
  } catch { console.log('ITEMS_UBIP の埋め込み先がありません'); }
  // 四角画像マップ（コンパクト表示用）。掲載中の全リストのID分だけ埋め込む。
  try {
    let oldSq = {};
    const sqM = html.match(/var SQIMG = (\{[^\n]*\});/);
    if (sqM) { try { oldSq = JSON.parse(sqM[1]); } catch { oldSq = {}; } }
    const mergedSq = { ...oldSq, ...SQIMG };
    const sqIds = new Set();
    [jpItems, pcItems, usItems ?? oldUsItems, gpItems ?? oldGpItems, fpdItems ?? oldFpdItems,
     gpUsDealItems ?? oldGpUsDealItems, fpdUsItems ?? oldFpdUsItems, freeItems ?? oldFreeItems,
     freeUsItems ?? oldFreeUsItems, gpCatItems ?? oldGpCatItems, gpUsItems ?? oldGpUsItems,
     gpSoonItems ?? oldGpSoon, ubipItems ?? oldUbipItems].forEach((arr) => {
      if (Array.isArray(arr)) arr.forEach((it) => { if (it && it.id) sqIds.add(it.id); });
    });
    const sqOut = {};
    for (const id of sqIds) if (mergedSq[id]) sqOut[id] = mergedSq[id];
    const sqLine = 'var SQIMG = ' + JSON.stringify(sqOut) + ';';
    if (sqM) html = html.replace(/var SQIMG = \{[^\n]*\};/, () => sqLine);
    else {
      const anchor = html.indexOf('var US_COV =');
      if (anchor >= 0) html = html.slice(0, anchor) + sqLine + '\n      ' + html.slice(anchor);
    }
    console.log(`四角画像: ${Object.keys(sqOut).length} / ${sqIds.size} 件`);
  } catch (e) { console.log(`四角画像の埋め込みに失敗: ${e.message}`); }
  try {
    const spanNews = extractArray(html, 'var NEWS_ITEMS =');
    html = html.slice(0, spanNews.open) + JSON.stringify(newsItems) + html.slice(spanNews.close + 1);
  } catch { console.log('NEWS_ITEMS の埋め込み先がありません'); }
  // 予告編（TRAILER_ITEMS）も毎回更新する（失敗・0件時は前回分を維持）
  try {
    const fetchedTrailers = await fetchTrailers();
    if (fetchedTrailers.length >= 1) { html = embedTrailerItems(html, fetchedTrailers); console.log(`予告編: ${fetchedTrailers.length} 件`); }
    else console.log('予告編取得が 0 件のため前回分を維持します');
  } catch (e) { console.log(`予告編取得に失敗（前回分を維持）: ${e.message}`); }

  // 新着メモの「前回リスト」表記 ← いま差し替えた版の日時と件数（タイムスタンプ一括置換より先に退避）
  html = html.replace(/(<span id="prevTs">)[^<]*(<\/span>)/, `$1@@OLDTS@@$2`);
  html = html.replace(/(<span id="prevCount">)[^<]*(<\/span>)/, `$1${fmtNum(oldItems.length)}$2`);
  // データ日時の一括更新
  const newTs = nowJstLabel();
  html = html.split(oldTs).join(newTs);
  html = html.split('@@OLDTS@@').join(oldTs);

  // 出典表記と件数メモ
  const setSpan = (id, value) => { html = html.replace(new RegExp(`(<span id="${id}">)[^<]*(</span>)`), `$1${value}$2`); };
  setSpan('srcName', '');
  setSpan('covTotal', fmtNum(total));
  setSpan('covDropped', fmtNum(dropped));
  setSpan('covKept', fmtNum(jpItems.length));
  setSpan('taCov', fmtNum(taCount));

  // 価格履歴の埋め込み（現在の掲載分のみ）とスナップショット日
  const histEmbed = {};
  for (const it of items) if (hist[it.id]) histEmbed[it.id] = hist[it.id];
  html = html.replace(/var HIST = \{[^}]*\};/, () => 'var HIST = ' + JSON.stringify(histEmbed) + ';');
  html = html.replace(/var SNAP_DATE = "[^"]*";/, () => `var SNAP_DATE = "${today}";`);

  writeFileSync(INDEX, html);
  console.log(`更新完了: ${newTs} 時点 / 掲載 ${jpItems.length} 件（PC ${pcItems.length} 件） / 新着 ${newCount} 件（総所要 ${elapsed()}）`);
}

main().catch((e) => { console.error('更新失敗:', e); process.exit(1); });
