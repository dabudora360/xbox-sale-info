/* XBOX実績チェックタブ (2026-12-17 前倒し公開)
   データ: ach-check-index.json (タイトル一覧) / ach/<pid>.json (実績一覧) /
           ach-names.json (実績名検索用・遅延読込) / ach-changes.json (新着・追加、無ければ空)
   土曜の全カタログ統合後は ach-check-index.json を差し替えるだけで対象が広がる。 */
(function () {
  "use strict";
  var VER = "20261217";
  var LS = { pin: "xbox-ach-pins", recent: "xbox-ach-recent", set: "xbox-ach-settings" };
  var settings = { secret: "blur", sort: "new", platform: "all", badge: "all" };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(LS.set) || "{}")); } catch (e) {}
  function saveSettings() { try { localStorage.setItem(LS.set, JSON.stringify(settings)); } catch (e) {} }
  function lsGet(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  // 表記ゆれ吸収: 全角→半角、カタカナ→ひらがな、小文字化、記号・空白除去
  function norm(s) {
    s = String(s || "").normalize("NFKC").toLowerCase();
    s = s.replace(/[\u30a1-\u30f6]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0x60); });
    return s.replace(/[^a-z0-9\u3040-\u309f\u4e00-\u9fff]/g, "");
  }
  function matchAll(hay, query) {
    var words = String(query || "").split(/\s+/).filter(Boolean);
    var h = norm(hay);
    return words.every(function (w) { return h.indexOf(norm(w)) >= 0; });
  }

  var css = document.createElement("style");
  css.textContent = [
    "body.mode-ach .saleOnly{display:none!important}",
    "body.mode-ach #grid,body.mode-ach #count-line,body.mode-ach #pinstrip,body.mode-ach #gpSoonList,body.mode-ach #empty,body.mode-ach nav.pager,body.mode-ach #railL,body.mode-ach #gpNewsBox,body.mode-ach #newsPanel{display:none!important}",
    "body.mode-ach .controls>*:not(.modetabs){display:none!important}",
    "#achPanel{margin:12px 0}",
    ".ach-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0}",
    ".ach-bar .sp{flex:1}",
    ".ach-btn{padding:8px 14px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-weight:700;cursor:pointer;font-size:13.5px}",
    ".ach-btn.on{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}",
    ".ach-search{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}",
    ".ach-search input[type=search]{flex:1;min-width:180px;padding:9px 12px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-size:15px}",
    ".ach-search select,.ach-bar select{padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--ink)}",
    ".ach-row{display:flex;gap:12px;border:1px solid var(--line);border-radius:12px;padding:10px;margin:8px 0;background:var(--surface)}",
    ".ach-row img.pkg{width:96px;height:96px;object-fit:cover;border-radius:8px;background:var(--surface-2);flex:0 0 auto}",
    ".ach-row .noimg{width:96px;height:96px;border-radius:8px;background:var(--surface-2);flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:var(--ink-3);font-size:12px}",
    ".ach-row .body{flex:1;min-width:0}",
    ".ach-row .ttl{font-weight:700;font-size:15px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}",
    ".ach-badges{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0}",
    ".ach-badge{font-size:11px;font-weight:700;border:1px solid var(--line);border-radius:999px;padding:1px 8px;color:var(--ink-2)}",
    ".ach-badge.sale{color:#ffd75e;border-color:#a8842a}.ach-badge.gp{color:#7ee2a0;border-color:#2a7a44}",
    ".ach-counts{display:grid;grid-template-columns:repeat(2,minmax(110px,auto));gap:2px 16px;font-size:13px;color:var(--ink-2);margin:6px 0}",
    ".ach-row .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}",
    ".ach-big{padding:10px 22px;font-size:15px}",
    ".ach-item{display:flex;gap:12px;border:1px solid var(--line);border-radius:10px;padding:9px;margin:7px 0;background:var(--surface);align-items:flex-start}",
    ".ach-item.hl{outline:2px solid var(--accent)}",
    ".ach-item img.ic{width:64px;height:64px;border-radius:8px;object-fit:cover;background:var(--surface-2);cursor:pointer;flex:0 0 auto}",
    ".ach-item .nm{font-weight:700;cursor:pointer}",
    ".ach-item .ds{color:var(--ink-2);font-size:13px;margin-top:2px}",
    ".ach-item .meta{font-size:12px;color:var(--ink-3);margin-top:3px;display:flex;gap:10px;flex-wrap:wrap;align-items:center}",
    ".ach-g{font-weight:700;color:var(--ink)}",
    ".ach-rare{color:#ffd75e;font-weight:700}",
    ".ach-blur{filter:blur(6px);cursor:pointer}",
    ".ach-empty{color:var(--ink-2);padding:24px 8px;text-align:center}",
    ".ach-foot{color:var(--ink-3);font-size:12px;margin:20px 0 8px;line-height:1.7}",
    "#achArt{position:fixed;inset:0;background:rgba(0,0,0,.88);z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px}",
    "#achArt img{max-width:92vw;max-height:78vh;border-radius:10px}",
    "#achArt .cap{color:#fff;font-weight:700;text-align:center;padding:0 12px}",
    "#achArt .nav{display:flex;gap:10px}",
    "@media(max-width:560px){.ach-row img.pkg,.ach-row .noimg{width:72px;height:72px}}"
  ].join("\n");
  document.head.appendChild(css);

  // ---- タブボタン注入（ニュースチェックの左） ----
  var newsBtn = document.getElementById("modeNews");
  if (!newsBtn) return;
  var tabBtn = document.createElement("button");
  tabBtn.type = "button"; tabBtn.id = "modeAch"; tabBtn.className = "modetab";
  tabBtn.setAttribute("role", "tab"); tabBtn.setAttribute("aria-selected", "false");
  tabBtn.textContent = "XBOX実績チェック";
  newsBtn.parentNode.insertBefore(tabBtn, newsBtn);

  var panel = document.createElement("div");
  panel.id = "achPanel"; panel.hidden = true;
  var grid = document.getElementById("grid");
  grid.parentNode.insertBefore(panel, grid);

  var titles = null;      // [pid,title,img,n,g,secret,platform]
  var byPid = {};
  var saleSet = {}, gpSet = {}, enTitle = {}, liveImg = {};
  function collectLive() {
    function scan(arr, set) { (arr || []).forEach(function (it) { if (it && it.id) { if (set) set[it.id] = 1; if (it.en) enTitle[it.id] = it.en; if (it.img && !liveImg[it.id]) liveImg[it.id] = it.img; } }); }
    try { scan(window.ITEMS, saleSet); scan(window.ITEMS_PC, saleSet); scan(window.ITEMS_US, null); } catch (e) {}
    try { scan(window.ITEMS_GPCAT, gpSet); scan(window.ITEMS_GP, gpSet); } catch (e) {}
  }
  var changes = null;     // {newTitles:[{pid,date}], added:[{pid,date,ach:[name...]}]}
  var view = { kind: "list", q: "", mode: "title", shown: 100, pid: null, hl: -1 };
  var listCache = {};

  function fetchJson(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
  }
  function loadIndex() {
    if (titles) return Promise.resolve();
    return fetchJson("ach-check-index.json?v=" + VER).then(function (d) {
      titles = d.titles || [];
      collectLive();
      titles.forEach(function (t, i) {
        t._i = i;
        if (t[1] === t[0] && enTitle[t[0]]) t[1] = enTitle[t[0]];
        if (!t[2] && liveImg[t[0]]) t[2] = liveImg[t[0]];
        byPid[t[0]] = t;
      });
      view.updated = d.generated || "";
    });
  }
  function loadChanges() {
    if (changes) return Promise.resolve();
    return fetchJson("ach-changes.json?v=" + VER).then(function (d) { changes = d; })
      .catch(function () { changes = { newTitles: [], added: [] }; });
  }
  function loadList(pid) {
    if (listCache[pid]) return Promise.resolve(listCache[pid]);
    return fetchJson("ach/" + encodeURIComponent(pid) + ".json").then(function (d) {
      var l = (d && d.list) || [];
      listCache[pid] = l; return l;
    });
  }
  function daysAgo(dateStr) {
    var d = new Date(dateStr); if (isNaN(d)) return "";
    var n = Math.floor((Date.now() - d.getTime()) / 86400000);
    return n <= 0 ? "今日" : n + "日前";
  }
  function within100(dateStr) { var d = new Date(dateStr); return !isNaN(d) && (Date.now() - d.getTime()) < 100 * 86400000; }

  function headerHtml() {
    return '<div class="ach-bar">' +
      '<button type="button" class="ach-btn" data-act="new">新着実績</button>' +
      '<button type="button" class="ach-btn" data-act="added">追加実績</button>' +
      '<button type="button" class="ach-btn" data-act="pins">ピン留め</button>' +
      '<button type="button" class="ach-btn" data-act="recent">最近見た</button>' +
      '<label style="font-size:13px;color:var(--ink-2)">シークレット実績 <select id="achSecret">' +
      '<option value="hide">隠す</option><option value="blur">ぼかしてタップで開く</option><option value="show">表示</option></select></label>' +
      '<span class="sp"></span>' +
      '<button type="button" class="ach-btn" data-act="gacha">実績10連ガチャ</button></div>' +
      '<div class="ach-search">' +
      '<select id="achMode"><option value="title">タイトル検索</option><option value="ach">実績名検索</option></select>' +
      '<input type="search" id="achQ" placeholder="タイトルを入力" autocomplete="off" value="' + esc(view.q) + '">' +
      '<button type="button" class="ach-btn ach-big" data-act="search">検索</button></div>' +
      '<div class="ach-bar">' +
      '<label style="font-size:13px;color:var(--ink-2)">並び替え <select id="achSort">' +
      '<option value="new">新着順</option><option value="count">実績数多い順</option><option value="g">合計G多い順</option></select></label>' +
      '<label style="font-size:13px;color:var(--ink-2)">プラットフォーム <select id="achPlat">' +
      '<option value="all">すべて</option><option value="current">現行機</option><option value="360">Xbox 360</option><option value="wp">Windows Phone</option><option value="gfwl">Games for Windows LIVE</option></select></label>' +
      '<label style="font-size:13px;color:var(--ink-2)">絞り込み <select id="achBadge">' +
      '<option value="all">すべて</option><option value="sale">セール中</option><option value="gp">Game Pass入り</option><option value="secret">シークレットあり</option></select></label>' +
      '<label style="font-size:13px;color:var(--ink-2)">実績数 <input type="number" id="achMinN" min="0" style="width:64px" placeholder="以上"></label>' +
      '<label style="font-size:13px;color:var(--ink-2)">合計G <input type="number" id="achMinG" min="0" style="width:72px" placeholder="以上"></label>' +
      '</div><div id="achBody"></div>' +
      '<div class="ach-foot">非公式ファンサイトです。XboxはMicrosoftの商標です。実績データ出典: Xbox Live API（取得時点のスナップショット）。' +
      (view.updated ? 'データ更新日: ' + esc(view.updated) : '') + '</div>';
  }
  function bindHeader() {
    document.getElementById("achSecret").value = settings.secret;
    document.getElementById("achSort").value = settings.sort;
    document.getElementById("achPlat").value = settings.platform;
    document.getElementById("achBadge").value = settings.badge;
    document.getElementById("achMode").value = view.mode;
    document.getElementById("achSecret").addEventListener("change", function (e) { settings.secret = e.target.value; saveSettings(); render(); });
    document.getElementById("achSort").addEventListener("change", function (e) { settings.sort = e.target.value; saveSettings(); view.shown = 100; render(); });
    document.getElementById("achPlat").addEventListener("change", function (e) { settings.platform = e.target.value; saveSettings(); view.shown = 100; render(); });
    document.getElementById("achBadge").addEventListener("change", function (e) { settings.badge = e.target.value; saveSettings(); view.shown = 100; render(); });
    document.getElementById("achQ").addEventListener("keydown", function (e) { if (e.key === "Enter") doSearch(); });
    panel.querySelectorAll("[data-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var a = b.getAttribute("data-act");
        if (a === "search") doSearch();
        else { view.kind = a; view.pid = null; view.shown = 100; pushHash(); render(); }
      });
    });
  }
  function doSearch() {
    view.q = document.getElementById("achQ").value.trim();
    view.mode = document.getElementById("achMode").value;
    view.kind = "list"; view.pid = null; view.shown = 100;
    pushHash(); render();
  }
  function pushHash() {
    var h = "#ach";
    if (view.pid) h += "/t/" + encodeURIComponent(view.pid) + (view.hl >= 0 ? "/" + view.hl : "");
    else if (view.kind !== "list") h += "/" + view.kind;
    else if (view.q) h += "/s/" + view.mode + "/" + encodeURIComponent(view.q);
    try { history.pushState(null, "", h); } catch (e) {}
  }
  function badges(t) {
    var b = "";
    if (saleSet[t[0]]) b += '<span class="ach-badge sale">セール中</span>';
    if (gpSet[t[0]]) b += '<span class="ach-badge gp">Game Pass</span>';
    if (t[6] && t[6] !== "current") b += '<span class="ach-badge">' + esc({ "360": "Xbox 360", wp: "Windows Phone", gfwl: "GFWL" }[t[6]] || t[6]) + '</span>';
    return b ? '<div class="ach-badges">' + b + '</div>' : "";
  }
  function rowHtml(t, extra) {
    var pins = lsGet(LS.pin, []);
    var pinned = pins.indexOf(t[0]) >= 0;
    return '<div class="ach-row">' +
      (t[2] ? '<img class="pkg" loading="lazy" src="' + esc(t[2]) + '" alt="">' : '<div class="noimg">画像なし</div>') +
      '<div class="body"><div class="ttl">' + esc(t[1]) + '</div>' + badges(t) +
      (extra || "") +
      '<div class="ach-counts"><span>実績数 ' + t[3] + '</span><span>合計 ' + t[4].toLocaleString() + 'G</span>' +
      '<span>シークレット ' + t[5] + '</span><span>' + (t[3] === 0 ? "実績なし／未収集" : "") + '</span></div>' +
      '<div class="acts"><button type="button" class="ach-btn ach-big" data-open="' + esc(t[0]) + '">実績一覧</button>' +
      '<button type="button" class="ach-btn" data-pin="' + esc(t[0]) + '">' + (pinned ? "ピン留め解除" : "ピン留め") + '</button>' +
      '<a class="ach-btn" style="text-decoration:none" target="_blank" rel="noopener" href="https://www.xbox.com/ja-JP/games/store/_/' + esc(t[0]) + '">その他（ストア）</a>' +
      '</div></div></div>';
  }
  function bindRows(body) {
    body.querySelectorAll("[data-open]").forEach(function (b) {
      b.addEventListener("click", function () { openTitle(b.getAttribute("data-open"), -1); });
    });
    body.querySelectorAll("[data-pin]").forEach(function (b) {
      b.addEventListener("click", function () {
        var pins = lsGet(LS.pin, []), pid = b.getAttribute("data-pin");
        var i = pins.indexOf(pid);
        if (i >= 0) pins.splice(i, 1); else pins.unshift(pid);
        lsSet(LS.pin, pins); render();
      });
    });
  }
  function filtered() {
    var minN = parseInt((document.getElementById("achMinN") || {}).value, 10) || 0;
    var minG = parseInt((document.getElementById("achMinG") || {}).value, 10) || 0;
    var rows = titles.filter(function (t) {
      if (settings.platform !== "all" && t[6] !== settings.platform) return false;
      if (settings.badge === "sale" && !saleSet[t[0]]) return false;
      if (settings.badge === "gp" && !gpSet[t[0]]) return false;
      if (settings.badge === "secret" && !t[5]) return false;
      if (t[3] < minN || t[4] < minG) return false;
      if (view.q && view.mode === "title" && !matchAll(t[1] + " " + (enTitle[t[0]] || ""), view.q)) return false;
      return true;
    });
    if (settings.sort === "count") rows.sort(function (a, b) { return b[3] - a[3]; });
    else if (settings.sort === "g") rows.sort(function (a, b) { return b[4] - a[4]; });
    else rows.sort(function (a, b) { return b._i - a._i; });
    return rows;
  }
  function renderList(body) {
    if (view.mode === "ach" && view.q) return renderAchSearch(body);
    var rows = filtered();
    var html = '<p style="color:var(--ink-2);font-size:13px">' + rows.length.toLocaleString() + '件ヒット（全' + titles.length.toLocaleString() + 'タイトル）</p>';
    if (!rows.length) html += '<div class="ach-empty">条件に合うタイトルがありませんでした。</div>';
    html += rows.slice(0, view.shown).map(function (t) { return rowHtml(t); }).join("");
    if (rows.length > view.shown) html += '<div style="text-align:center;margin:12px"><button type="button" class="ach-btn ach-big" id="achMore">もっと見る</button></div>';
    body.innerHTML = html;
    bindRows(body);
    var more = document.getElementById("achMore");
    if (more) more.addEventListener("click", function () { view.shown += 100; renderList(body); });
  }
  var namesData = null;
  function renderAchSearch(body) {
    body.innerHTML = '<div class="ach-empty">実績名インデックスを読み込み中…</div>';
    var p = namesData ? Promise.resolve() : fetchJson("ach-names.json?v=" + VER).then(function (d) { namesData = d; });
    p.then(function () {
      var hits = [];
      for (var i = 0; i < namesData.length && hits.length < 300; i++) {
        if (matchAll(namesData[i][0], view.q)) hits.push(namesData[i]);
      }
      var html = '<p style="color:var(--ink-2);font-size:13px">' + hits.length + '件ヒット' + (hits.length >= 300 ? "（300件まで表示）" : "") + '</p>';
      if (!hits.length) html += '<div class="ach-empty">条件に合う実績がありませんでした。</div>';
      html += hits.map(function (h) {
        var t = titles[h[1]];
        return '<div class="ach-item"><div><div class="nm" data-jump="' + esc(t[0]) + '" data-idx="' + h[2] + '">' + esc(h[0]) + '</div>' +
          '<div class="ds">' + esc(t[1]) + '</div></div></div>';
      }).join("");
      body.innerHTML = html;
      body.querySelectorAll("[data-jump]").forEach(function (el) {
        el.addEventListener("click", function () { openTitle(el.getAttribute("data-jump"), parseInt(el.getAttribute("data-idx"), 10)); });
      });
    }).catch(function () { body.innerHTML = retryHtml(); bindRetry(body); });
  }
  function retryHtml() { return '<div class="ach-empty">データの読み込みに失敗しました。<br><button type="button" class="ach-btn" id="achRetry">再試行</button></div>'; }
  function bindRetry(body) { var b = document.getElementById("achRetry"); if (b) b.addEventListener("click", render); }

  function renderChanges(body, kind) {
    loadChanges().then(function () {
      var items = (kind === "new" ? changes.newTitles : changes.added) || [];
      items = items.filter(function (x) { return within100(x.date) && byPid[x.pid]; });
      if (!items.length) {
        body.innerHTML = '<div class="ach-empty">' + (kind === "new" ? "新着実績はまだありません。" : "追加実績はまだありません。") + '</div>';
        return;
      }
      body.innerHTML = items.map(function (x) {
        var extra = '<div style="font-size:13px;color:var(--ink-2)">' + daysAgo(x.date) +
          (kind === "added" && x.ach ? "／追加: " + esc(x.ach.join("、")) : "") + '</div>';
        return rowHtml(byPid[x.pid], extra);
      }).join("");
      bindRows(body);
    });
  }
  function renderPinsRecent(body, kind) {
    var ids = lsGet(kind === "pins" ? LS.pin : LS.recent, []).filter(function (pid) { return byPid[pid]; });
    var html = "";
    if (kind === "pins" && ids.length) html += '<div class="ach-bar"><button type="button" class="ach-btn" id="achPinClear">ピン留めクリア</button></div>';
    if (!ids.length) html += '<div class="ach-empty">' + (kind === "pins" ? "ピン留めしたタイトルはまだありません。" : "最近見たタイトルはまだありません。") + '</div>';
    html += ids.map(function (pid) { return rowHtml(byPid[pid]); }).join("");
    body.innerHTML = html;
    bindRows(body);
    var c = document.getElementById("achPinClear");
    if (c) c.addEventListener("click", function () { lsSet(LS.pin, []); render(); });
  }
  function iconUrl(token, size) {
    if (!token) return "";
    if (/^https?:\/\//.test(token)) return token;
    return "https://images-eds-ssl.xboxlive.com/image?url=" + token + (size ? "&w=" + size + "&h=" + size + "&format=jpg" : "");
  }
  function renderGacha(body) {
    body.innerHTML = '<div class="ach-empty">ガチャを引いています…</div>';
    var pool = titles.filter(function (t) { return t[3] > 0; });
    var picks = [];
    for (var i = 0; i < 10; i++) picks.push(pool[Math.floor(Math.random() * pool.length)]);
    Promise.all(picks.map(function (t) { return loadList(t[0]).catch(function () { return []; }); })).then(function (lists) {
      var html = '<div class="ach-bar"><strong>実績10連ガチャ</strong><button type="button" class="ach-btn" id="achGachaAgain">もう一度引く</button></div>';
      picks.forEach(function (t, i) {
        var l = lists[i];
        if (!l.length) return;
        var a = l[Math.floor(Math.random() * l.length)];
        html += '<div class="ach-item">' +
          (a[3] ? '<img class="ic" loading="lazy" data-art="' + esc(iconUrl(a[3], 0)) + '" data-cap="' + esc(a[0]) + '" src="' + esc(iconUrl(a[3], 128)) + '" alt="">' : "") +
          '<div><div class="nm" data-open2="' + esc(t[0]) + '">' + esc(a[0]) + '</div>' +
          '<div class="meta"><span class="ach-g">' + a[1] + 'G</span><span>' + esc(t[1]) + '</span></div></div></div>';
      });
      body.innerHTML = html;
      document.getElementById("achGachaAgain").addEventListener("click", function () { renderGacha(body); });
      body.querySelectorAll("[data-open2]").forEach(function (el) {
        el.addEventListener("click", function () { openTitle(el.getAttribute("data-open2"), -1); });
      });
      bindArt(body);
    });
  }
  function bindArt(scope, list, title) {
    scope.querySelectorAll("img[data-art]").forEach(function (img) {
      img.addEventListener("click", function () {
        var idx = parseInt(img.getAttribute("data-idx"), 10);
        showArt(img.getAttribute("data-art"), img.getAttribute("data-cap"), list, idx, title);
      });
    });
  }
  function showArt(url, cap, list, idx, title) {
    var old = document.getElementById("achArt"); if (old) old.remove();
    var ov = document.createElement("div"); ov.id = "achArt";
    ov.innerHTML = '<img src="' + esc(url) + '" alt=""><div class="cap">' + esc(cap) + '</div>' +
      '<div class="nav">' + (list ? '<button type="button" class="ach-btn" id="achArtPrev">← 前へ</button><button type="button" class="ach-btn" id="achArtNext">次へ →</button>' : "") +
      '<button type="button" class="ach-btn" id="achArtClose">閉じる</button></div>';
    document.body.appendChild(ov);
    document.getElementById("achArtClose").addEventListener("click", function () { ov.remove(); });
    ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });
    function step(d) {
      if (!list) return;
      var n = idx + d;
      while (n >= 0 && n < list.length && !list[n][3]) n += d;
      if (n < 0 || n >= list.length) return;
      showArt(iconUrl(list[n][3], 0), list[n][0], list, n, title);
    }
    var pv = document.getElementById("achArtPrev"), nx = document.getElementById("achArtNext");
    if (pv) pv.addEventListener("click", function () { step(-1); });
    if (nx) nx.addEventListener("click", function () { step(1); });
  }
  function openTitle(pid, hl) {
    view.kind = "title"; view.pid = pid; view.hl = hl;
    var rec = lsGet(LS.recent, []).filter(function (x) { return x !== pid; });
    rec.unshift(pid); lsSet(LS.recent, rec.slice(0, 30));
    pushHash(); render();
  }
  function renderTitle(body) {
    var t = byPid[view.pid];
    if (!t) { body.innerHTML = '<div class="ach-empty">タイトルが見つかりませんでした。</div>'; return; }
    body.innerHTML = '<div class="ach-empty">実績一覧を読み込み中…</div>';
    loadList(t[0]).then(function (list) {
      var hasRarity = list.some(function (a) { return a.length > 5 && a[5] != null; });
      var html = '<div class="ach-bar"><button type="button" class="ach-btn" id="achBack">← 一覧に戻る</button></div>' + rowHtml(t) +
        '<div class="ach-search"><input type="search" id="achInQ" placeholder="この一覧内を検索" autocomplete="off">' +
        (hasRarity ? '<select id="achInSort"><option value="def">標準順</option><option value="rare">解除率が低い順</option></select>' : "") +
        '<button type="button" class="ach-btn" id="achCopy">テキストでコピー</button>' +
        '<button type="button" class="ach-btn" id="achSave">テキストで保存</button></div><div id="achItems"></div>';
      body.innerHTML = html;
      bindRows(body);
      document.getElementById("achBack").addEventListener("click", function () { view.kind = "list"; view.pid = null; view.hl = -1; pushHash(); render(); });
      function textAll() {
        return t[1] + "（実績" + t[3] + "件／合計" + t[4] + "G）\n" + list.map(function (a) {
          return a[0] + "（" + a[1] + "G）" + (a[2] ? " - " + a[2] : "");
        }).join("\n");
      }
      document.getElementById("achCopy").addEventListener("click", function () {
        if (navigator.clipboard) navigator.clipboard.writeText(textAll());
      });
      document.getElementById("achSave").addEventListener("click", function () {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([textAll()], { type: "text/plain" }));
        a.download = t[1].replace(/[\\/:*?"<>|]/g, "_") + "_実績一覧.txt"; a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      });
      function draw() {
        var q = document.getElementById("achInQ").value.trim();
        var order = list.map(function (a, i) { return i; });
        var sel = document.getElementById("achInSort");
        if (sel && sel.value === "rare") order.sort(function (x, y) {
          var rx = list[x].length > 5 && list[x][5] != null ? list[x][5] : 999;
          var ry = list[y].length > 5 && list[y][5] != null ? list[y][5] : 999;
          return rx - ry;
        });
        var out = "";
        order.forEach(function (i) {
          var a = list[i];
          if (q && !matchAll(a[0] + " " + (a[2] || ""), q)) return;
          var secret = a.length > 4 && a[4];
          if (secret && settings.secret === "hide") return;
          var blur = secret && settings.secret === "blur";
          var rarity = a.length > 5 && a[5] != null ? a[5] : null;
          var taQ = encodeURIComponent(a[0] + " " + (enTitle[t[0]] || t[1]));
          out += '<div class="ach-item' + (i === view.hl ? " hl" : "") + '" id="achItem' + i + '">' +
            (a[3] ? '<img class="ic" loading="lazy" data-art="' + esc(iconUrl(a[3], 0)) + '" data-cap="' + esc(a[0]) + '" data-idx="' + i + '" src="' + esc(iconUrl(a[3], 128)) + '" alt="">' : "") +
            '<div class="' + (blur ? "ach-blur" : "") + '" data-unblur="1"><div class="nm" data-copy="' + esc(a[0]) + '">' + esc(a[0]) + (secret ? ' <span class="ach-badge">シークレット</span>' : "") + '</div>' +
            (a[2] ? '<div class="ds">' + esc(a[2]) + '</div>' : "") +
            '<div class="meta"><span class="ach-g">' + a[1] + 'G</span>' +
            (rarity != null ? '<span class="' + (rarity <= 10 ? "ach-rare" : "") + '">' + (rarity <= 10 ? "◆ " : "") + '解除率 ' + rarity + '%</span>' : "") +
            '<a target="_blank" rel="noopener" href="https://www.trueachievements.com/searchresults.aspx?search=' + taQ + '">TAで検索</a></div></div></div>';
        });
        document.getElementById("achItems").innerHTML = out || '<div class="ach-empty">表示できる実績がありません。</div>';
        var scope = document.getElementById("achItems");
        bindArt(scope, list, t[1]);
        scope.querySelectorAll("[data-unblur]").forEach(function (el) {
          el.addEventListener("click", function () { el.classList.remove("ach-blur"); });
        });
        scope.querySelectorAll("[data-copy]").forEach(function (el) {
          el.addEventListener("click", function () { if (navigator.clipboard) navigator.clipboard.writeText(el.getAttribute("data-copy")); });
        });
        if (view.hl >= 0) {
          var target = document.getElementById("achItem" + view.hl);
          if (target) target.scrollIntoView({ block: "center" });
        }
      }
      document.getElementById("achInQ").addEventListener("input", draw);
      var sel2 = document.getElementById("achInSort");
      if (sel2) sel2.addEventListener("change", draw);
      draw();
    }).catch(function () { body.innerHTML = retryHtml(); bindRetry(body); });
  }
  function render() {
    if (!panel.querySelector("#achBody")) { panel.innerHTML = headerHtml(); bindHeader(); }
    var body = document.getElementById("achBody");
    body.innerHTML = '<div class="ach-empty">読み込み中…</div>';
    loadIndex().then(function () {
      if (view.kind === "title") renderTitle(body);
      else if (view.kind === "new" || view.kind === "added") renderChanges(body, view.kind);
      else if (view.kind === "pins" || view.kind === "recent") renderPinsRecent(body, view.kind);
      else if (view.kind === "gacha") renderGacha(body);
      else renderList(body);
    }).catch(function () { body.innerHTML = retryHtml(); bindRetry(body); });
  }
  function activate() {
    document.body.classList.add("mode-ach");
    document.body.classList.remove("mode-news", "mode-gp");
    ["modeSale", "modeGp", "modeNews"].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) { b.classList.remove("on"); b.setAttribute("aria-selected", "false"); }
    });
    tabBtn.classList.add("on"); tabBtn.setAttribute("aria-selected", "true");
    var np = document.getElementById("newsPanel"); if (np) np.hidden = true;
    panel.hidden = false;
    render();
  }
  function deactivate() {
    if (!document.body.classList.contains("mode-ach")) return;
    document.body.classList.remove("mode-ach");
    tabBtn.classList.remove("on"); tabBtn.setAttribute("aria-selected", "false");
    panel.hidden = true;
  }
  tabBtn.addEventListener("click", function () { pushHash(); activate(); });
  ["modeSale", "modeGp", "modeNews"].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) b.addEventListener("click", deactivate);
  });
  function fromHash() {
    var h = location.hash || "";
    if (h.indexOf("#ach") !== 0) { deactivate(); return; }
    var parts = h.split("/");
    view = { kind: "list", q: "", mode: "title", shown: 100, pid: null, hl: -1 };
    if (parts[1] === "t" && parts[2]) { view.kind = "title"; view.pid = decodeURIComponent(parts[2]); view.hl = parts[3] ? parseInt(parts[3], 10) : -1; }
    else if (["new", "added", "pins", "recent", "gacha"].indexOf(parts[1]) >= 0) view.kind = parts[1];
    else if (parts[1] === "s") { view.mode = parts[2] || "title"; view.q = decodeURIComponent(parts[3] || ""); }
    panel.innerHTML = ""; // ヘッダ再生成（検索欄へ反映）
    activate();
  }
  window.addEventListener("popstate", fromHash);
  if ((location.hash || "").indexOf("#ach") === 0) fromHash();
})();
