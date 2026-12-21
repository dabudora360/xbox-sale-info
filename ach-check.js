/* XBOX実績チェックタブ (2026-12-17 前倒し公開)
   データ: ach-check-index.json (タイトル一覧) / ach/<pid>.json (実績一覧) /
           ach-names.json (実績名検索用・遅延読込) / ach-changes.json (新着・追加、無ければ空) /
           ach-addon.json (過去分の追加実績区分: 確定分のみ表示。推定は表示しない 2026-12-17指示)
   土曜の全カタログ統合後は ach-check-index.json を差し替えるだけで対象が広がる。 */
(function () {
  "use strict";
  var VER = "20261221i";
  var LS = { pin: "xbox-ach-pins", recent: "xbox-ach-recent", set: "xbox-ach-settings" };
  var settings = { secret: "blur", sort: "new", platform: "all", badge: "all", lang: "ja" };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(LS.set) || "{}")); } catch (e) {}
  delete settings.compact; // 情報量減らす廃止（2026-12-21）: 保存済みcompact=trueでも通常表示に戻す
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
    ".ach-counts{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:13px;color:var(--ink-2);margin:6px 0}",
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
    ".ach-enname{color:var(--ink-3);font-size:12px;font-weight:400;margin-left:6px}",
    ".ach-group{font-weight:700;margin:14px 0 4px;color:var(--ink-2)}",
    ".ach-other{margin-top:8px;display:flex;gap:8px;flex-wrap:wrap}",
    ".ach-other[hidden]{display:none}",
    ".ach-maker{font-size:12.5px;color:var(--ink-2);margin:2px 0}",
    "#achItems.ach-poster{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px}",
    "#achItems.ach-poster .ach-item{flex-direction:column;margin:0}",
    "#achItems.ach-poster .ach-item img.ic{width:100%;height:auto;aspect-ratio:16/9;object-fit:contain;background:var(--surface-2)}",
    "#achItems.ach-poster .ach-group{grid-column:1/-1}",
    ".ach-row .ttl,.ach-row img.pkg{cursor:pointer}",
    ".ach-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;margin:8px 0}",
    ".ach-card{border:1px solid var(--line);border-radius:12px;padding:8px;background:var(--surface);display:flex;flex-direction:column;min-width:0}",
    ".ach-card img.pkg{width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:8px;background:var(--surface-2);cursor:pointer}",
    ".ach-card .noimg{width:100%;aspect-ratio:2/3;border-radius:8px;background:var(--surface-2);display:flex;align-items:center;justify-content:center;color:var(--ink-3);font-size:12px;cursor:pointer}",
    ".ach-card .ttl{font-weight:700;font-size:14px;line-height:1.35;margin-top:7px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;cursor:pointer;min-height:3.9em}",
    ".ach-card .ach-counts{font-size:12px;margin:4px 0}",
    ".ach-card .ach-maker{font-size:11.5px}",
    ".ach-card .acts{display:flex;flex-direction:column;gap:6px;margin-top:auto;padding-top:6px}",
    ".ach-card .acts .ach-btn{padding:6px 10px;font-size:12px;width:100%}",
    ".ach-imgwrap{position:relative}",
    ".ach-newbadge{position:absolute;top:6px;left:6px;background:#2e9e4f;color:#fff;font-size:11px;font-weight:800;border-radius:6px;padding:2px 7px;z-index:2}",
    ".ach-newbadge.hot{background:#ff5c39}",
    ".ach-counts{flex-direction:column;gap:0}",
    ".ach-archive-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin:10px 0;padding:10px;border:1px solid var(--line);border-radius:12px;background:var(--surface)}",
    ".ach-archive-tools label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink-2);font-weight:700}",
    ".ach-archive-tools input[type=search]{min-width:210px;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-size:14px}",
    ".ach-archive-tools select{padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--ink)}",
    ".ach-archive-letters{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}",
    ".ach-archive-letters .ach-btn{padding:7px 10px;min-width:38px;font-size:13px}",
    ".ach-pager{display:flex;align-items:center;justify-content:center;gap:14px;margin:26px 0 6px;flex-wrap:wrap}",
    ".ach-pager button{padding:8px 20px;font-size:15px;font-weight:700;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);cursor:pointer}",
    ".ach-pager button:disabled{opacity:.4;cursor:default}",
    ".ach-pager .pageno{font-size:14px;color:var(--ink-2);font-variant-numeric:tabular-nums}",
    ".ach-pager select{padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--ink)}",
    ".ach-pager .pagejump{font-size:13px;color:var(--ink-2);display:flex;align-items:center;gap:6px}",
    "@media(max-width:560px){.ach-row img.pkg,.ach-row .noimg{width:72px;height:72px}.ach-cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}}"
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

  var titles = null;      // [pid,title,img,n,g,secret,platform,titleId,enTitle,achKey]
  var byPid = {};
  var saleSet = {}, gpSet = {}, enTitle = {}, liveImg = {}, modalSet = {};
  function collectLive() {
    function scan(arr, set) { (arr || []).forEach(function (it) { if (it && it.id) { if (set) set[it.id] = 1; if (it.en) enTitle[it.id] = it.en; if (it.img && !liveImg[it.id]) liveImg[it.id] = it.img; } }); }
    try { scan(window.ITEMS, saleSet); scan(window.ITEMS_PC, saleSet); scan(window.ITEMS_US, null); } catch (e) {}
    try { scan(window.ITEMS_GPCAT, gpSet); scan(window.ITEMS_GP, gpSet); } catch (e) {}
    // その他モーダル（index.html側 openModal / ALL_BY_ID）が開けるpid集合
    try { [window.ITEMS, window.ITEMS_US, window.ITEMS_GP, window.ITEMS_PC, window.ITEMS_GPCAT, window.ITEMS_UBIP, window.ITEMS_GP_US, window.ITEMS_FPD_US, window.ITEMS_FREE, window.ITEMS_FREE_US].forEach(function (a) { scan(a, modalSet); }); } catch (e) {}
  }
  var changes = null;     // {newTitles:[{pid,date}], added:[{pid,date,ach:[name...]}]}
  var meta = {};          // pid -> [publisher, developer, releaseDate]
  var metaLoaded = false;
  function loadMeta() {
    if (metaLoaded) return Promise.resolve();
    return fetchJson("ach-meta.json?v=" + VER).then(function (d) { meta = d.meta || {}; metaLoaded = true; })
      .catch(function () { meta = {}; metaLoaded = true; });
  }
  function metaOf(t) { return meta[t[0]] || ["", "", ""]; }
  function titleOf(t) { return settings.lang === "en" ? (t[8] || enTitle[t[0]] || t[1]) : t[1]; }
  function langBtnHtml(id) {
    return '<button type="button" class="ach-btn" id="' + id + '">言語切り替え <span style="font-size:11px;opacity:.75">(' + (settings.lang === "en" ? "English" : "日本語") + ')</span></button>';
  }
  function toggleLang() { settings.lang = settings.lang === "en" ? "ja" : "en"; saveSettings(); panel.innerHTML = ""; render(); }
  function todayJst() { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }
  function defaultArchive() { return { q: "", letter: "all", kana: "all", platform: "all", filter: "all" }; }
  var PAGE_SIZE = 100;
  var view = { kind: "new", q: "", mode: "title", page: 1, pid: null, hl: -1, poster: true, maker: "", dev: "", archive: defaultArchive(), backKind: "", back: null };
  var listCache = {};

  function fetchJson(url) {
    var root = location.pathname.replace(/(game-pass|achievements|news)\/?$/, "");
    return fetch(root + url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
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
      // 実績が同じゲームは1つだけ表示（2026-12-17孝太指示「区別するのはストアのidじゃなくて実績のid」）。
      // 同一判定は「同一titleId」または「同一achKey（実績リスト内容ハッシュ）＋タイトル一致」。
      // achKeyだけだと年次スポーツやテンプレ実績の別ゲームまで統合してしまうため、
      // タイトル（英語タイトル含む、正規化後）が一致する場合に限る。
      // 実績が違う行は同名でも全部表示。実績数0の行はachKey無しで従来ルール通り。
      // 残す行の優先: 実績あり > セール中/GP入り > 画像あり > 日本語タイトル > 通常版 > タイトルが短い > 先行行
      var parent = titles.map(function (_, i) { return i; });
      function findRoot(x) {
        while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
        return x;
      }
      function unionRows(a, b) {
        var ra = findRoot(a), rb = findRoot(b);
        if (ra !== rb) parent[rb] = ra;
      }
      function canonTitle(s) {
        return String(s || "").normalize("NFKC").toLowerCase()
          .replace(/[™®©]/g, "")
          .replace(/\([^)]*\)/g, " ")
          .replace(/\b(game of the year|goty|complete|definitive|deluxe|ultimate|premium|standard|edition|bundle|collection|remastered|hd|for windows|windows|xbox one|xbox series|pc)\b/g, " ")
          .replace(/(エディション|デラックス|バンドル|完全版|コレクション|リマスター|日本版)/g, " ")
          .replace(/[^0-9a-z\u3040-\u30ff\u4e00-\u9fff]/g, "");
      }
      var byTid = {};
      titles.forEach(function (t) { if (t[7]) (byTid[t[7]] = byTid[t[7]] || []).push(t); });
      Object.keys(byTid).forEach(function (tid) {
        var rows = byTid[tid];
        for (var i = 1; i < rows.length; i++) unionRows(rows[0]._i, rows[i]._i);
      });
      var byKey = {};
      titles.forEach(function (t) { if (t[9]) (byKey[t[9]] = byKey[t[9]] || []).push(t); });
      Object.keys(byKey).forEach(function (key) {
        var rows = byKey[key];
        if (rows.length < 2) return;
        var byCanon = {};
        rows.forEach(function (t) {
          [canonTitle(t[1]), canonTitle(t[8])].forEach(function (c) {
            if (c) (byCanon[c] = byCanon[c] || []).push(t);
          });
        });
        Object.keys(byCanon).forEach(function (c) {
          var same = byCanon[c];
          for (var i = 1; i < same.length; i++) unionRows(same[0]._i, same[i]._i);
        });
      });
      function repScore(t) {
        return (t[3] > 0 ? 16 : 0) + ((saleSet[t[0]] || gpSet[t[0]]) ? 8 : 0) +
          (t[2] ? 4 : 0) + (/[\u3040-\u30ff\u4e00-\u9fff]/.test(t[1]) ? 2 : 0) -
          (/edition|エディション|deluxe|デラックス|bundle|バンドル/i.test(t[1]) ? 3 : 0);
      }
      var byGroup = {};
      titles.forEach(function (t) { (byGroup[findRoot(t._i)] = byGroup[findRoot(t._i)] || []).push(t); });
      Object.keys(byGroup).forEach(function (g) {
        var rows = byGroup[g];
        if (rows.length < 2) return;
        var rep = rows.slice().sort(function (a, b) {
          return repScore(b) - repScore(a) || a[1].length - b[1].length || a._i - b._i;
        })[0];
        rows.forEach(function (t) { if (t !== rep) { t._dup = true; t._rep = rep[0]; } });
        var mp = modalSet[rep[0]] ? rep[0] : (rows.filter(function (t) { return modalSet[t[0]]; }).sort(function (a, b) { return repScore(b) - repScore(a); })[0] || [])[0];
        if (mp) rep._modalPid = mp;
      });
      // 同名・同実績数・同Gの別pid行（地域/エディション違いでachKeyが異なる等）へ、
      // 確定済み追加区分とモーダルpidを引き継ぐための別名グループ。
      // 表示の統合はしない（実績idが違う行は従来通り全部表示）。
      var aliasGroups = {};
      titles.forEach(function (t) {
        if (!(t[3] > 0)) return;
        var keys = {};
        [canonTitle(t[1]), canonTitle(t[8])].forEach(function (c) { if (c) keys[c] = 1; });
        Object.keys(keys).forEach(function (c) {
          var k = c + "|" + t[3] + "|" + t[4] + "|" + t[6];
          (aliasGroups[k] = aliasGroups[k] || []).push(t);
        });
      });
      Object.keys(aliasGroups).forEach(function (k) {
        var rows = aliasGroups[k];
        if (rows.length < 2) return;
        var pids = rows.map(function (t) { return t[0]; });
        var mp = (rows.filter(function (t) { return modalSet[t[0]]; })[0] || [])[0];
        rows.forEach(function (t) {
          t._aliasPids = pids;
          if (mp && !t._modalPid) t._modalPid = mp;
        });
      });
      view.total = titles.filter(function (t) { return !t._dup && t[3] > 0; }).length;
      view.updated = d.generated || "";
    });
  }
  var addon = null;       // pid -> {b:本体件数, bg:本体G, kind:"est"|"confirmed"|"none", tier}
  function loadAddon() {
    if (addon) return Promise.resolve();
    // 確定ジョブが毎日更新するため、URLに日付を入れて当日分を確実に読む
    return fetchJson("ach-addon.json?v=" + VER + "-" + todayJst().replace(/-/g, "")).then(function (d) { addon = d.titles || {}; })
      .catch(function () { addon = {}; });
  }
  function addonEntry(t) {
    if (!addon || !t) return null;
    var e = addon[t[0]];
    if (e && e.kind === "confirmed") return e;
    var pids = t._aliasPids || [];
    for (var i = 0; i < pids.length; i++) {
      var a = addon[pids[i]];
      if (a && a.kind === "confirmed") return a;
    }
    return e || null;
  }
  // 過去分の追加実績区分（2026-12-17指示: 推定は表示せず、確定したものだけ「追加実績」と付ける）。
  // ach-addon.json の kind="confirmed"（TA確定・検知確定）のみ表示対象。
  // kind="est"（累計1000G推定）とクライアント側推定は表示しない。
  function addonInfo(t, list) {
    if (!t || t[6] !== "current") return null;
    var e = addonEntry(t);
    return e && e.kind === "confirmed" ? e : null;
  }
  function loadChanges() {
    if (changes) return Promise.resolve();
    return fetchJson("ach-changes.json?v=" + VER).then(function (d) { changes = d; })
      .catch(function () { changes = { newTitles: [], added: [] }; });
  }
  function loadList(pid) {
    if (listCache[pid]) return Promise.resolve(listCache[pid]);
    var jp = fetchJson("ach/" + encodeURIComponent(pid) + ".json").then(function (d) { return (d && d.list) || []; });
    var en = fetchJson("ach/" + encodeURIComponent(pid) + ".en.json").then(function (d) { return (d && d.list) || null; }).catch(function () { return null; });
    return Promise.all([jp, en]).then(function (r) {
      var v = { list: r[0], en: r[1] };
      listCache[pid] = v; return v;
    });
  }
  function addedMap() {
    var m = {};
    if (!changes) return m;
    (changes.added || []).forEach(function (x) {
      if (!within100(x.date)) return;
      m[x.pid] = m[x.pid] || { count: 0, names: {}, dlc: {} };
      (x.ach || []).forEach(function (n) {
        var nm = typeof n === "string" ? n : n.name;
        m[x.pid].names[nm] = x.date; m[x.pid].count++;
        var dlc = (typeof n === "object" && n.dlc) || x.dlc;
        if (dlc) m[x.pid].dlc[nm] = dlc;
      });
    });
    return m;
  }
  function daysAgo(dateStr) {
    var d = new Date(dateStr); if (isNaN(d)) return "";
    var n = Math.floor((Date.now() - d.getTime()) / 86400000);
    return n <= 0 ? "今日" : n + "日前";
  }
  function within100(dateStr) { var d = new Date(dateStr); return !isNaN(d) && (Date.now() - d.getTime()) < 100 * 86400000; }

  function headerHtml() {
    function actBtn(act, label) {
      return '<button type="button" class="ach-btn' + (view.kind === act ? ' on' : '') + '" data-act="' + act + '">' + label + '</button>';
    }
    return '<div class="ach-bar">' +
      actBtn("new", "新着実績") + actBtn("added", "追加実績") +
      actBtn("upcoming", "ストア新着") + actBtn("released", "新発売") + actBtn("archive", "実績アーカイブ") +
      '<button type="button" class="ach-btn" data-act="pins">ピン留め</button>' +
      '<button type="button" class="ach-btn" data-act="recent">最近見た</button>' +
      '<label style="font-size:13px;color:var(--ink-2)">シークレット実績 <select id="achSecret">' +
      '<option value="hide">隠す</option><option value="blur">ぼかしてタップで開く</option><option value="show">表示</option></select></label>' +
      '<span class="sp"></span>' +
      '<button type="button" class="ach-btn" data-act="gacha">実績10連ガチャ</button></div>' +
      // アーカイブ表示中は上部の検索窓一式を出さない（アーカイブ内のキーワード欄で足りるため）
      (view.kind === "archive" && !view.pid ? "" :
      '<div class="ach-search">' +
      '<select id="achMode"><option value="title">タイトル検索</option><option value="ach">実績名検索</option></select>' +
      '<input type="search" id="achQ" placeholder="タイトルを入力" autocomplete="off" value="' + esc(view.q) + '">' +
      '<button type="button" class="ach-btn ach-big" data-act="search">検索</button>' +
      '<button type="button" class="ach-btn" data-act="top">トップ</button></div>') +
      '</div><div id="achBody"></div>' +
      '<div class="ach-foot">非公式ファンサイトです。XboxはMicrosoftの商標です。実績データ出典: Xbox Live API（取得時点のスナップショット）。' +
      (view.updated ? 'データ更新日: ' + esc(view.updated) : '') + '</div>';
  }
  function bindHeader() {
    document.getElementById("achSecret").value = settings.secret;
    var modeEl = document.getElementById("achMode"), qEl = document.getElementById("achQ");
    if (modeEl) modeEl.value = view.mode;
    document.getElementById("achSecret").addEventListener("change", function (e) { settings.secret = e.target.value; saveSettings(); render(); });
    if (qEl) qEl.addEventListener("keydown", function (e) { if (e.key === "Enter") doSearch(); });
    if (qEl) qEl.addEventListener("input", function (e) { view.q = e.target.value; });
    if (modeEl) modeEl.addEventListener("change", function (e) { view.mode = e.target.value; });
    panel.querySelectorAll("[data-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var a = b.getAttribute("data-act");
        if (a === "search") doSearch();
        else if (a === "top") { view.kind = "new"; view.pid = null; view.q = ""; view.page = 1; panel.innerHTML = ""; pushHash(); render(); }
        else { view.kind = a; view.pid = null; view.page = 1; pushHash(); render(); }
      });
    });
  }
  function doSearch() {
    view.q = document.getElementById("achQ").value.trim();
    view.mode = document.getElementById("achMode").value;
    view.kind = "list"; view.pid = null; view.page = 1;
    pushHash(); render();
  }
  function appRootPath() { return location.pathname.replace(/(game-pass|achievements|news)\/?$/, ""); }
  function isAchUrl() { return /\/achievements\/?$/.test(location.pathname) || (location.hash || "").indexOf("#ach") === 0; }
  function archiveHash() {
    var a = view.archive || defaultArchive(), params = [];
    if (a.q) params.push("q=" + encodeURIComponent(a.q));
    if (a.letter && a.letter !== "all") params.push("letter=" + encodeURIComponent(a.letter));
    if (a.letter === "ja" && a.kana && a.kana !== "all") params.push("kana=" + encodeURIComponent(a.kana));
    if (a.platform && a.platform !== "all") params.push("platform=" + encodeURIComponent(a.platform));
    if (a.filter && a.filter !== "all") params.push("filter=" + encodeURIComponent(a.filter));
    if (view.page > 1) params.push("page=" + view.page);
    return "#ach/archive" + (params.length ? "?" + params.join("&") : "");
  }
  function currentHash() {
    var h = "#ach";
    if (view.pid) h += "/t/" + encodeURIComponent(view.pid) + (view.hl >= 0 ? "/" + view.hl : "");
    else if (view.kind === "archive") h = archiveHash();
    else if (view.kind === "maker" || view.kind === "dev") {
      h += "/" + view.kind + "/" + encodeURIComponent(view.kind === "maker" ? view.maker : view.dev);
      if (view.page > 1) h += "?page=" + view.page;
    }
    else if (view.kind !== "list") {
      h += "/" + view.kind;
      if (view.page > 1) h += "?page=" + view.page;
    }
    else if (view.q) {
      h += "/s/" + view.mode + "/" + encodeURIComponent(view.q);
      if (view.page > 1) h += "?page=" + view.page;
    }
    return h;
  }
  // ページネーション（2026-12-21指示: 段階表示廃止、セールチェックと同じページボタン）
  function pageSlice(rows) {
    var pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    if (!(view.page >= 1)) view.page = 1;
    if (view.page > pages) view.page = pages;
    var start = (view.page - 1) * PAGE_SIZE;
    return { pages: pages, start: start, rows: rows.slice(start, start + PAGE_SIZE) };
  }
  function rangeText(total, pg) {
    if (!total) return "0件";
    return "全" + total.toLocaleString() + "件中 " + (pg.start + 1).toLocaleString() + "〜" +
      (pg.start + pg.rows.length).toLocaleString() + "件";
  }
  function pagerHtml(pg) {
    if (pg.pages <= 1) return "";
    var opts = "";
    for (var i = 1; i <= pg.pages; i++) opts += '<option value="' + i + '"' + (i === view.page ? " selected" : "") + '>' + i + '</option>';
    return '<nav class="ach-pager" aria-label="ページ送り">' +
      '<button type="button" data-ach-page="prev"' + (view.page <= 1 ? " disabled" : "") + '>← 前へ</button>' +
      '<span class="pageno">' + view.page + ' / ' + pg.pages + ' ページ</span>' +
      '<label class="pagejump">ページ<select data-ach-page-jump aria-label="ページ番号で移動">' + opts + '</select></label>' +
      '<button type="button" data-ach-page="next"' + (view.page >= pg.pages ? " disabled" : "") + '>次へ →</button></nav>';
  }
  function bindPager(scope, redraw) {
    function go(n) {
      view.page = n;
      pushHash();
      redraw();
      var body = document.getElementById("achBody");
      if (body && body.scrollIntoView) body.scrollIntoView({ block: "start" });
      else window.scrollTo(0, 0);
    }
    scope.querySelectorAll("[data-ach-page]").forEach(function (b) {
      b.addEventListener("click", function () {
        go(view.page + (b.getAttribute("data-ach-page") === "next" ? 1 : -1));
      });
    });
    var sel = scope.querySelector("[data-ach-page-jump]");
    if (sel) sel.addEventListener("change", function () { go(parseInt(sel.value, 10) || 1); });
  }
  function pushHash() {
    try { history.pushState(null, "", appRootPath() + "achievements/" + currentHash()); } catch (e) {}
  }
  function replaceHash() {
    try { history.replaceState(null, "", appRootPath() + "achievements/" + currentHash()); } catch (e) {}
  }
  function badges(t) {
    var b = "";
    if (saleSet[t[0]]) b += '<button type="button" class="ach-badge sale" data-goto="modeSale" style="cursor:pointer;background:none">セール中</button>';
    if (gpSet[t[0]]) b += '<button type="button" class="ach-badge gp" data-goto="modeGp" style="cursor:pointer;background:none">Game Pass</button>';
    if (t[6] && t[6] !== "current") b += '<span class="ach-badge">' + esc({ "360": "Xbox 360", wp: "Windows Phone", gfwl: "GFWL" }[t[6]] || t[6]) + '</span>';
    return b ? '<div class="ach-badges">' + b + '</div>' : "";
  }
  function addedCountText(t) {
    var m = addedMap()[t[0]];
    return m && m.count ? "追加実績 " + m.count + " " : "";
  }
  function platformLabel(t) {
    return { current: "Xbox（現行機）", "360": "Xbox 360", wp: "Windows Phone", gfwl: "Games for Windows LIVE" }[t[6]] || t[6] || "";
  }
  function isRealStorePid(t) {
    // 合成ID（tid- / x360- / wp- / gfwl-）と旧機種はストアURLを作らない。
    return t[6] === "current" && /^[A-Z0-9]{12}$/.test(t[0] || "");
  }
  function storeUrl(t) {
    if (!isRealStorePid(t)) return "";
    var slug = String(t[8] || enTitle[t[0]] || t[1] || "game").normalize("NFKC").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "game";
    return "https://www.xbox.com/ja-JP/games/store/" + slug + "/" + t[0];
  }
  function englishTitle(t) { return t[8] || enTitle[t[0]] || t[1]; }
  var galleryCache = null;
  function loadGalleryData() {
    if (!galleryCache) {
      galleryCache = fetchJson("gallery.json?v=" + VER).then(function (d) { return d || {}; })
        .catch(function () { return {}; });
    }
    return galleryCache;
  }
  // gallery.json はセール/GP掲載中心（約2,945件）で、実績チェックの全ストアタイトルは入っていない。
  // 無い実pidは DisplayCatalog から直接スクリーンショットを取る（CORS許可あり、2026-12-21確認）。
  var galleryPidCache = {};
  function fetchCatalogGallery(pid, market, lang) {
    var url = "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" +
      encodeURIComponent(pid) + "&market=" + market + "&languages=" + lang;
    return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        var p = (d.Products || [])[0] || {};
        var lp = (p.LocalizedProperties || [])[0] || {};
        var seen = {}, out = [];
        (lp.Images || []).forEach(function (i) {
          if (i.ImagePurpose !== "Screenshot" || !i.Uri || seen[i.Uri]) return;
          seen[i.Uri] = 1;
          out.push(i.Uri.indexOf("//") === 0 ? "https:" + i.Uri : i.Uri);
        });
        return out.slice(0, 12);
      }).catch(function () { return []; });
  }
  function loadGalleryImages(pid) {
    if (galleryPidCache[pid]) return galleryPidCache[pid];
    galleryPidCache[pid] = loadGalleryData().then(function (gal) {
      var imgs = gal && gal[pid];
      if (imgs && imgs.length) return imgs;
      return fetchCatalogGallery(pid, "JP", "ja-jp").then(function (jp) {
        if (jp.length) return jp;
        return fetchCatalogGallery(pid, "US", "en-us");
      });
    });
    return galleryPidCache[pid];
  }
  function gallerySectionHtml(pid) {
    return '<div class="msec"><h4>ギャラリー</h4><button type="button" class="linkbtn" data-ach-gallery="' +
      esc(pid) + '">ギャラリーを表示</button><div class="galbox" data-galbox hidden></div></div>';
  }
  // index側モーダルの data-gallery は gallery.json しか見ないため、
  // 実績チェック経由で開いた場合は自前ハンドラ（DisplayCatalogフォールバック付き）に差し替える。
  function patchModalGallery() {
    var mbody = document.getElementById("mbody");
    if (!mbody) return;
    mbody.querySelectorAll("[data-gallery]").forEach(function (b) {
      b.setAttribute("data-ach-gallery", b.getAttribute("data-gallery"));
      b.removeAttribute("data-gallery");
    });
  }
  document.addEventListener("click", function (e) {
    var gb = e.target.closest ? e.target.closest("[data-ach-gallery]") : null;
    if (!gb) return;
    var box = gb.parentElement.querySelector("[data-galbox]");
    if (!box) return;
    if (!box.hidden) { box.hidden = true; return; }
    box.hidden = false;
    if (box.getAttribute("data-loaded")) return;
    box.innerHTML = '<div class="taline"><span>読み込み中…</span></div>';
    loadGalleryImages(gb.getAttribute("data-ach-gallery")).then(function (imgs) {
      box.setAttribute("data-loaded", "1");
      if (!imgs || !imgs.length) {
        box.innerHTML = '<div class="taline"><span>ギャラリーはありません</span></div>';
        return;
      }
      box.innerHTML = imgs.map(function (u) {
        return '<a href="' + esc(u) + '" target="_blank" rel="noopener"><img loading="lazy" src="' + esc(u) + '?w=1080" alt=""></a>';
      }).join("");
    });
  });
  // modalSetに無いタイトルでも、既存の豊富版モーダル（#mback/#mbody）と同じ見た目・構成で開く。
  // 簡易版（タイトル/メーカー/G・件/TA/閉じるだけ）は廃止。modalSet有無で見た目を変えないための単一経路。
  function openOtherRich(t) {
    var mback = document.getElementById("mback");
    var mbody = document.getElementById("mbody");
    if (!mback || !mbody) return false;
    var m = metaOf(t);
    var en = englishTitle(t);
    var store = storeUrl(t);
    var today = todayJst();
    var release = m[2] ? ((m[2] > today ? "発売予定 " : "発売日 ") + m[2]) : "発売日不明";
    var addN = 0;
    var e = addonEntry(t);
    if (e && e.kind === "confirmed" && e.b < t[3]) addN = t[3] - e.b;
    var am = addedMap()[t[0]];
    if (am && am.count > addN) addN = am.count;
    var achLine = t[3] > 0
      ? "全" + t[3] + "件 ・ 合計 " + t[4].toLocaleString() + "G" +
        (t[5] ? " ・ シークレット実績 " + t[5] + "件" : "") +
        (addN ? " ・ 追加実績 " + addN + "件" : "")
      : "実績なし／未収集（0件・0G）";
    var html = "";
    if (t[2]) {
      html += store
        ? '<a href="' + esc(store) + '" target="_blank" rel="noopener"><img class="mcover" src="' + esc(t[2]) + '" alt=""></a>'
        : '<img class="mcover" src="' + esc(t[2]) + '" alt="">';
    }
    html += '<h3>' + esc(titleOf(t)) + '</h3>';
    if (store) {
      html += '<div class="price-row"><span class="price" style="font-size:16px;">' +
        (m[2] && m[2] > today ? "発売予定" : "Xboxストア掲載") +
        '</span><a class="mstore" href="' + esc(store) + '" target="_blank" rel="noopener">ストアで見る</a></div>';
    }
    html += '<div style="font-size:12.5px;color:var(--ink-2);margin-top:2px;">' + esc(release) + '</div>';
    if (platformLabel(t)) html += '<div style="font-size:12.5px;color:var(--ink-2);margin-top:2px;">プラットフォーム ' + esc(platformLabel(t)) + '</div>';
    if (m[0]) html += '<div style="font-size:12.5px;color:var(--ink-2);margin-top:2px;">メーカー ' + esc(m[0]) + '</div>';
    if (m[1] && m[1] !== m[0]) html += '<div style="font-size:12.5px;color:var(--ink-2);margin-top:2px;">開発元 ' + esc(m[1]) + '</div>';
    html += '<div class="msec"><h4>実績</h4><div class="taline"><span>' + esc(achLine) + '</span></div></div>';
    html += '<div class="msec"><h4>実績一覧</h4><button type="button" class="linkbtn" data-achlist="' + esc(t[0]) + '">実績一覧を表示</button><div class="achlist" data-achbox hidden></div></div>';
    // 実pid（ストア掲載）はセールモーダル同様に常時ギャラリーボタンを出す。
    // 360/WP/GFWL・tid-等の合成IDはストア画像が無いので出さない。
    if (isRealStorePid(t)) html += gallerySectionHtml(t[0]);
    html += '<div class="msec"><h4>リンク</h4><div class="links">' +
      (store ? '<a class="store" href="' + esc(store) + '" target="_blank" rel="noopener">ストアで見る</a>' : "") +
      '<a href="https://www.trueachievements.com/search-results?search=' + encodeURIComponent(en) + '" target="_blank" rel="noopener">TrueAchievements</a>' +
      '<a href="https://howlongtobeat.com/?q=' + encodeURIComponent(en) + '" target="_blank" rel="noopener">HowLongToBeat</a>' +
      '<a href="https://www.dekudeals.com/search?q=' + encodeURIComponent(en) + '" target="_blank" rel="noopener">Deku Deals</a>' +
      '<a href="https://www.metacritic.com/search/' + encodeURIComponent(en) + '/" target="_blank" rel="noopener">Metacritic</a>' +
      '<a href="https://open.spotify.com/search/' + encodeURIComponent(en + " soundtrack") + '" target="_blank" rel="noopener">Spotify</a>' +
      '<a href="https://www.youtube.com/results?search_query=' + encodeURIComponent(en + " Xbox") + '" target="_blank" rel="noopener">YouTubeで検索</a>' +
      '</div></div>';
    mbody.innerHTML = html;
    mback.hidden = false;
    document.body.style.overflow = "hidden";
    return true;
  }
  function makerHtml(t) {
    var m = metaOf(t), parts = [];
    if (m[0]) parts.push('メーカー ' + esc(m[0]));
    if (m[1] && m[1] !== m[0]) parts.push('開発元 ' + esc(m[1]));
    return parts.length ? '<div class="ach-maker">' + parts.join(' ／ ') + '</div>' : "";
  }
  function countsHtml(t) {
    var addN = 0;
    var e = addonEntry(t);
    if (e && e.kind === "confirmed" && e.b < t[3]) addN = t[3] - e.b;
    var m = addedMap()[t[0]];
    if (m && m.count > addN) addN = m.count;
    return '<div class="ach-counts"><span>' + t[4].toLocaleString() + 'G</span><span>' + t[3] + '件' +
      (t[3] === 0 ? "（実績なし／未収集）" : "") + '</span>' +
      (addN ? '<span>追加実績' + addN + '件</span>' : "") + '</div>';
  }
  function actsHtml(t, isCard, opts) {
    opts = opts || {};
    var pins = lsGet(LS.pin, []);
    var pinned = pins.indexOf(t[0]) >= 0;
    var mp = t._modalPid || (modalSet[t[0]] ? t[0] : "");
    // その他: モーダルデータがあれば index.html 側 openModal、無ければ openOtherRich。
    // どちらも同じ豊富版ウィンドウで、modalSet有無で見た目を変えない（簡易版は廃止）。
    // カードのみ中段に「実績を表示」（2026-12-17孝太指示。セールチェック側は「ストアで見る」のまま）。
    // 行形式（ピン・最近見た）はピン留め／その他。実績一覧ヘッダのみピン留め／共有／その他（2026-12-21指示）。
    return '<div class="acts">' +
      '<button type="button" class="ach-btn" data-ach-pin="' + esc(t[0]) + '">' + (pinned ? "ピン留め解除" : "ピン留め") + '</button>' +
      (isCard ? '<button type="button" class="ach-btn" data-ach-open="' + esc(t[0]) + '">実績を表示</button>' : '') +
      (opts.share ? '<button type="button" class="ach-btn" data-ach-share="' + esc(t[0]) + '">共有</button>' : '') +
      '<button type="button" class="ach-btn" data-other="' + esc(t[0]) + '"' + (mp ? ' data-open="' + esc(mp) + '"' : '') + '>その他</button>' +
      '</div>';
  }
  function newBadgeHtml(dateStr) {
    if (!dateStr) return "";
    var d = new Date(dateStr); if (isNaN(d)) return "";
    var age = Date.now() - d.getTime();
    if (age < -86400000 || age >= 5 * 86400000) return "";
    return '<span class="ach-newbadge' + (age < 36 * 3600000 ? ' hot' : '') + '">NEW</span>';
  }
  function rowHtml(t, extra, opts) {
    return '<div class="ach-row">' +
      (t[2] ? '<img class="pkg" loading="lazy" data-ach-open="' + esc(t[0]) + '" src="' + esc(t[2]) + '" alt="">' : '<div class="noimg" data-ach-open="' + esc(t[0]) + '">画像なし</div>') +
      '<div class="body"><div class="ttl" data-ach-open="' + esc(t[0]) + '">' + esc(titleOf(t)) + '</div>' + badges(t) + makerHtml(t) +
      (extra || "") + countsHtml(t) + actsHtml(t, false, opts) + '</div></div>';
  }
  // タイトル検索・4ボタン（新着実績/追加実績/新着ゲーム/新発売ゲーム）用カード。セールチェック風グリッド
  function cardHtml(t, extra, opts) {
    opts = opts || {};
    return '<div class="ach-card"><div class="ach-imgwrap">' + (opts.badge || "") +
      (t[2] ? '<img class="pkg" loading="lazy" data-ach-open="' + esc(t[0]) + '" src="' + esc(t[2]) + '" alt="">' : '<div class="noimg" data-ach-open="' + esc(t[0]) + '">画像なし</div>') + '</div>' +
      '<div class="ttl" data-ach-open="' + esc(t[0]) + '">' + esc(titleOf(t)) + '</div>' + badges(t) +
      (extra ? '<div class="ach-extra">' + extra + '</div>' : "") + countsHtml(t) + actsHtml(t, true) + '</div>';
  }
  function bindRows(body) {
    body.querySelectorAll("[data-ach-open]").forEach(function (b) {
      b.addEventListener("click", function () { openTitle(b.getAttribute("data-ach-open"), -1); });
    });
    body.querySelectorAll("[data-ach-share]").forEach(function (b) {
      b.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var t = byPid[b.getAttribute("data-ach-share")];
        if (t) shareTitle(t, b);
      });
    });
    body.querySelectorAll("[data-other]").forEach(function (b) {
      b.addEventListener("click", function (ev) {
        // その他は必ず豊富版ウィンドウを開く（2026-12-20修正、2026-12-21簡易版再発で単一経路化）。
        // モーダルデータがあるタイトルはindex.html側openModalを直接呼び、
        // 無い／開かなかった場合は openOtherRich で同じ豊富版を出す。
        ev.stopPropagation();
        var t = byPid[b.getAttribute("data-other")];
        var mp = b.getAttribute("data-open");
        if (mp && typeof window.openModal === "function") {
          try { window.openModal(mp); } catch (e) {}
          var mb = document.getElementById("mback");
          if (mb && !mb.hidden) { patchModalGallery(); return; }
        }
        if (t) openOtherRich(t);
      });
    });
    body.querySelectorAll("[data-goto]").forEach(function (b) {
      b.addEventListener("click", function () {
        var el = document.getElementById(b.getAttribute("data-goto"));
        if (el) el.click();
      });
    });
    body.querySelectorAll("[data-ach-pin]").forEach(function (b) {
      b.addEventListener("click", function () {
        var pins = lsGet(LS.pin, []), pid = b.getAttribute("data-ach-pin");
        var i = pins.indexOf(pid);
        if (i >= 0) pins.splice(i, 1); else pins.unshift(pid);
        lsSet(LS.pin, pins); render();
      });
    });
  }

  // 実績数0は例外なく非表示（2026-12-17孝太指示「実績0件は全部隠して」）。
  // 例外は新着ゲーム（発売前）のみで、そちらは visibleTitle を使わず !_dup で判定する。
  function visibleTitle(t) {
    if (t._dup) return false; // 実績が同じ重複行は代表行だけ表示
    return t[3] > 0;
  }
  function filtered() {
    var rows = titles.filter(function (t) {
      if (!visibleTitle(t)) return false; // 実績数0は全部非表示
      if (view.q && view.mode === "title" && !matchAll(t[1] + " " + (enTitle[t[0]] || ""), view.q)) return false;
      return true;
    });
    rows.sort(function (a, b) { return b._i - a._i; });
    return rows;
  }
  function renderList(body) {
    if (view.mode === "ach" && view.q) return renderAchSearch(body);
    var rows = filtered();
    var pg = pageSlice(rows);
    var html = '<p style="color:var(--ink-2);font-size:13px">' + rows.length.toLocaleString() + '件ヒット／' + rangeText(rows.length, pg) + '</p>';
    if (!rows.length) html += '<div class="ach-empty">条件に合うタイトルがありませんでした。</div>';
    if (rows.length) html += '<div class="ach-cards">' + pg.rows.map(function (t) { return cardHtml(t, ""); }).join("") + '</div>';
    html += pagerHtml(pg);
    body.innerHTML = html;
    bindRows(body);
    bindPager(body, function () { renderList(body); });
  }
  var namesData = null;
  function renderAchSearch(body) {
    body.innerHTML = '<div class="ach-empty">実績名インデックスを読み込み中…</div>';
    var p = namesData ? Promise.resolve() : fetchJson("ach-names.json?v=" + VER).then(function (d) { namesData = d; });
    p.then(function () {
      var hits = [];
      for (var i = 0; i < namesData.length && hits.length < 300; i++) {
        var g = namesData[i];
        if (typeof g[0] === "string") { // 旧形式 [名前, titleIndex, achIndex]
          if (matchAll(g[0], view.q)) hits.push(g);
          continue;
        }
        var ti = g[0], jp = g[1] || [], en = g[2] || [];
        for (var j = 0; j < jp.length && hits.length < 300; j++) {
          if (matchAll(jp[j], view.q) || (en[j] && matchAll(en[j], view.q))) {
            hits.push([settings.lang === "en" && en[j] ? en[j] : jp[j], ti, j]);
          }
        }
      }
      var pg = pageSlice(hits);
      var html = '<p style="color:var(--ink-2);font-size:13px">' + hits.length + '件ヒット' + (hits.length >= 300 ? "（300件まで）" : "") + '／' + rangeText(hits.length, pg) + '</p>';
      if (!hits.length) html += '<div class="ach-empty">条件に合う実績がありませんでした。</div>';
      html += pg.rows.map(function (h) {
        var t0 = titles[h[1]]; var t = (t0 && t0._rep && byPid[t0._rep]) || t0;
        return '<div class="ach-item"><div><div class="nm" data-jump="' + esc(t[0]) + '" data-idx="' + h[2] + '">' + esc(h[0]) + '</div>' +
          '<div class="ds">' + esc(titleOf(t)) + '</div></div></div>';
      }).join("") + pagerHtml(pg);
      body.innerHTML = html;
      bindPager(body, function () { renderAchSearch(body); });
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
      var seenPid = {};
      items = items.filter(function (x) {
        var t = byPid[x.pid];
        if (!within100(x.date) || !t) return false;
        if (t._rep) x = Object.assign({}, x, { pid: t._rep });
        if (seenPid[x.pid] || !visibleTitle(byPid[x.pid])) return false;
        seenPid[x.pid] = 1;
        x._pid = x.pid;
        return true;
      }).map(function (x) { return Object.assign({}, x, { pid: x._pid || x.pid }); });
      if (!items.length) {
        body.innerHTML = '<div class="ach-empty">' + (kind === "new" ? "新着実績はまだありません。" : "追加実績はまだありません。") + '</div>';
        return;
      }
      items.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
      var pg = pageSlice(items);
      body.innerHTML = '<p style="color:var(--ink-2);font-size:13px">' + (kind === "new" ? "新着実績" : "追加実績") + '：' + rangeText(items.length, pg) + '</p>' +
        '<div class="ach-cards">' + pg.rows.map(function (x) {
        // 日付（○日前）は新着実績のみ。追加実績には日付を付けない（2026-12-17指示）
        var extra = kind === "new" ? '<div style="font-size:12px;color:var(--ink-2)">' + daysAgo(x.date) + '</div>' : "";
        return cardHtml(byPid[x.pid], extra, { badge: newBadgeHtml(x.date) });
      }).join("") + '</div>' + pagerHtml(pg);
      bindRows(body);
      bindPager(body, function () { renderChanges(body, kind); });
    });
  }
  function renderMetaList(body, kind) {
    var today = todayJst();
    var rows, head;
    if (kind === "upcoming") {
      // 新着ゲーム: ストア登録済みで発売前（予約/ウィッシュリスト状態）。実績未実装（0件）も表示
      rows = titles.filter(function (t) { var d = metaOf(t)[2]; return !t._dup && d && d > today; });
      rows.sort(function (a, b) { return metaOf(a)[2].localeCompare(metaOf(b)[2]); });
      head = "ストア新着（発売予定・予約/ウィッシュリスト状態）";
    } else if (kind === "released") {
      var from = new Date(Date.now() + 9 * 3600 * 1000 - 29 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      rows = titles.filter(function (t) { var d = metaOf(t)[2]; return visibleTitle(t) && d && d >= from && d <= today; });
      rows.sort(function (a, b) { return metaOf(b)[2].localeCompare(metaOf(a)[2]); });
      head = "新発売（直近30日に発売開始）";
    } else if (kind === "maker") {
      rows = titles.filter(function (t) { return visibleTitle(t) && metaOf(t)[0] === view.maker; });
      head = "メーカー: " + view.maker;
    } else {
      rows = titles.filter(function (t) { return visibleTitle(t) && metaOf(t)[1] === view.dev; });
      head = "開発元: " + view.dev;
    }
    var pg = pageSlice(rows);
    var html = '<p style="color:var(--ink-2);font-size:13px">' + esc(head) + '：' + rangeText(rows.length, pg) + '</p>';
    if (!rows.length) html += '<div class="ach-empty">該当するタイトルがありませんでした。</div>';
    var useCard = (kind === "upcoming" || kind === "released");
    var listHtml = pg.rows.map(function (t) {
      var d = metaOf(t)[2];
      var extra = d ? '<div style="font-size:12px;color:var(--ink-2)">' +
        (kind === "upcoming" ? "発売予定 " : "発売日 ") + esc(d) + '</div>' : "";
      return useCard ? cardHtml(t, extra, { badge: newBadgeHtml(kind === "released" ? d : (d && (new Date(d) - Date.now()) < 5 * 86400000 ? new Date(Date.now() - 3600000).toISOString() : "")) }) : rowHtml(t, extra);
    }).join("");
    html += useCard ? '<div class="ach-cards">' + listHtml + '</div>' : listHtml;
    html += pagerHtml(pg);
    body.innerHTML = html;
    bindRows(body);
    bindPager(body, function () { renderMetaList(body, kind); });
  }

  function archiveAddedCount(t, amap) {
    var addN = 0;
    var e = addonEntry(t);
    if (e && e.kind === "confirmed" && e.b < t[3]) addN = t[3] - e.b;
    var m = amap[t[0]];
    if (m && m.count > addN) addN = m.count;
    return addN;
  }
  function archiveLetter(t) {
    // 表示タイトルがかな・漢字始まりなら「日本語」（五十音／漢字で探せるように）。
    // 数字始まりは「その他」。それ以外は英語タイトル優先。
    // 先頭記号を除き、The/A/An は次の語で判定する。
    var disp = String(t[1] || "").normalize("NFKC").trim().replace(/^[^A-Za-z0-9\u3040-\u30ff\u4e00-\u9fff]+/, "");
    if (/^[\u3040-\u30ff\u4e00-\u9fff]/.test(disp)) return "ja";
    if (/^[0-9]/.test(disp)) return "other";
    var title = String(t[8] || enTitle[t[0]] || t[1] || "").normalize("NFKC").trim();
    title = title.replace(/^[^A-Za-z0-9\u3040-\u30ff\u4e00-\u9fff]+/, "");
    title = title.replace(/^(the|a|an)\s+/i, "");
    var c = title.charAt(0).toUpperCase();
    return /^[A-Z]$/.test(c) ? c : "other";
  }
  function archiveKanaRow(t) {
    // 五十音判定は表示タイトル（日本語）優先。カタカナ→ひらがな、濁点・半濁点・小文字は清音行へ寄せる。
    var title = String(t[1] || "").normalize("NFKC").trim()
      .replace(/^[^A-Za-z0-9\u3040-\u30ff\u4e00-\u9fff]+/, "");
    var c = title.charAt(0);
    if (!c) return "other";
    if (/^[\u4e00-\u9fff]$/.test(c)) return "kanji"; // 漢字は読み不明のため行判定せず「漢字」へ
    var code = c.charCodeAt(0);
    if (code >= 0x30a1 && code <= 0x30f6) c = String.fromCharCode(code - 0x60); // カタカナ→ひらがな
    var small = { "ぁ": "あ", "ぃ": "い", "ぅ": "う", "ぇ": "え", "ぉ": "お", "っ": "つ", "ゃ": "や", "ゅ": "ゆ", "ょ": "よ", "ゎ": "わ" };
    if (small[c]) c = small[c];
    var rows = [
      ["a", "あいうえお"], ["k", "かきくけこがぎぐげご"], ["s", "さしすせそざじずぜぞ"],
      ["t", "たちつてとだぢづでど"], ["n", "なにぬねの"], ["h", "はひふへほばびぶべぼぱぴぷぺぽ"],
      ["m", "まみむめも"], ["y", "やゆよ"], ["r", "らりるれろ"], ["w", "わをん"]
    ];
    for (var i = 0; i < rows.length; i++) if (rows[i][1].indexOf(c) >= 0) return rows[i][0];
    return "other"; // 数字・記号始まり等
  }
  function archiveRows() {
    var a = view.archive || defaultArchive();
    var amap = addedMap();
    var rows = titles.filter(function (t) {
      if (!visibleTitle(t)) return false; // dedup済み・実績0件非表示
      if (a.letter && a.letter !== "all" && archiveLetter(t) !== a.letter) return false;
      if (a.letter === "ja" && a.kana && a.kana !== "all" && archiveKanaRow(t) !== a.kana) return false;
      if (a.platform !== "all" && t[6] !== a.platform) return false;
      if (a.filter === "sale" && !saleSet[t[0]]) return false;
      if (a.filter === "gp" && !gpSet[t[0]]) return false;
      if (a.filter === "added" && archiveAddedCount(t, amap) <= 0) return false;
      if (a.q) {
        var m = metaOf(t);
        var hay = t[1] + " " + (t[8] || "") + " " + (enTitle[t[0]] || "") + " " + (m[0] || "") + " " + (m[1] || "");
        if (!matchAll(hay, a.q)) return false;
      }
      return true;
    });
    // 並び替えUIは付けず、発売日新しい順固定（2026-12-21指示）。
    // 発売済み（新しい順）→ 発売予定（近い順）→ 発売日不明。同日はタイトル順。
    var today = todayJst();
    function relGroup(t) {
      var d = metaOf(t)[2] || "";
      if (!d) return 2; // 発売日不明は最後
      return d > today ? 1 : 0; // 発売予定は発売済みの後ろ
    }
    rows.sort(function (x, y) {
      var gx = relGroup(x), gy = relGroup(y);
      if (gx !== gy) return gx - gy;
      var dx = metaOf(x)[2] || "", dy = metaOf(y)[2] || "";
      if (dx !== dy) return gx === 1 ? (dx < dy ? -1 : 1) : (dx > dy ? -1 : 1);
      return titleOf(x).localeCompare(titleOf(y), "ja", { numeric: true, sensitivity: "base" }) || x._i - y._i;
    });
    return rows;
  }
  function renderArchive(body) {
    var a = view.archive || (view.archive = defaultArchive());
    function opt(v, label, cur) { return '<option value="' + esc(v) + '"' + (String(cur) === String(v) ? " selected" : "") + '>' + esc(label) + '</option>'; }
    body.innerHTML =
      '<p style="color:var(--ink-2);font-size:13px;margin:10px 0 0">実績アーカイブ：全実績タイトルから探せます</p>' +
      '<div class="ach-archive-tools">' +
      '<label>キーワード<input type="search" id="achArchiveQ" placeholder="タイトル／メーカー／開発元" autocomplete="off" value="' + esc(a.q) + '"></label>' +
      '<label>プラットフォーム<select id="achArchivePlatform">' +
        opt("all", "すべて", a.platform) + opt("current", "現行機", a.platform) + opt("360", "Xbox 360", a.platform) +
        opt("wp", "Windows Phone", a.platform) + opt("gfwl", "GFWL", a.platform) + '</select></label>' +
      '<label>絞り込み<select id="achArchiveFilter">' +
        opt("all", "すべて", a.filter) + opt("sale", "セール中", a.filter) + opt("gp", "Game Pass", a.filter) + opt("added", "追加実績あり", a.filter) + '</select></label>' +
      '<button type="button" class="ach-btn" id="achArchiveReset">リセット</button>' +
      '</div><div class="ach-archive-letters" id="achArchiveLetters">' +
      '<button type="button" class="ach-btn' + (a.letter === "all" ? ' on' : '') + '" data-archive-letter="all">すべて</button>' +
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(function (c) {
        return '<button type="button" class="ach-btn' + (a.letter === c ? ' on' : '') + '" data-archive-letter="' + c + '">' + c + '</button>';
      }).join("") +
      '<button type="button" class="ach-btn' + (a.letter === "ja" ? ' on' : '') + '" data-archive-letter="ja">日本語</button>' +
      '<button type="button" class="ach-btn' + (a.letter === "other" ? ' on' : '') + '" data-archive-letter="other">その他</button>' +
      '</div>' +
      (a.letter === "ja"
        ? '<div class="ach-archive-letters" id="achArchiveKana">' +
          [["all", "すべて"], ["a", "あ"], ["k", "か"], ["s", "さ"], ["t", "た"], ["n", "な"], ["h", "は"], ["m", "ま"], ["y", "や"], ["r", "ら"], ["w", "わ"], ["kanji", "漢字"]].map(function (kv) {
            return '<button type="button" class="ach-btn' + ((a.kana || "all") === kv[0] ? ' on' : '') + '" data-archive-kana="' + kv[0] + '">' + kv[1] + '</button>';
          }).join("") + '</div>'
        : "") +
      '<div id="achArchiveResults"></div>';
    function changed() {
      view.page = 1;
      replaceHash();
      drawArchiveResults(body);
    }
    document.getElementById("achArchiveQ").addEventListener("input", function (e) { a.q = e.target.value.trim(); changed(); });
    document.getElementById("achArchivePlatform").addEventListener("change", function (e) { a.platform = e.target.value; changed(); });
    document.getElementById("achArchiveFilter").addEventListener("change", function (e) { a.filter = e.target.value; changed(); });
    body.querySelectorAll("[data-archive-letter]").forEach(function (b) {
      b.addEventListener("click", function () {
        a.letter = b.getAttribute("data-archive-letter");
        if (a.letter !== "ja") a.kana = "all";
        view.page = 1;
        replaceHash();
        renderArchive(body); // 五十音列の表示/非表示を切り替える
      });
    });
    body.querySelectorAll("[data-archive-kana]").forEach(function (b) {
      b.addEventListener("click", function () {
        a.kana = b.getAttribute("data-archive-kana");
        body.querySelectorAll("[data-archive-kana]").forEach(function (x) {
          x.classList.toggle("on", x.getAttribute("data-archive-kana") === a.kana);
        });
        changed();
      });
    });
    document.getElementById("achArchiveReset").addEventListener("click", function () {
      view.archive = defaultArchive(); view.page = 1; replaceHash(); renderArchive(body);
    });
    drawArchiveResults(body);
  }
  function drawArchiveResults(body) {
    var box = document.getElementById("achArchiveResults");
    if (!box) return;
    var rows = archiveRows();
    var pg = pageSlice(rows);
    var today = todayJst();
    var html = '<p style="color:var(--ink-2);font-size:13px">' + rangeText(rows.length, pg) + '</p>';
    if (!rows.length) html += '<div class="ach-empty">条件に合うタイトルがありませんでした。</div>';
    if (rows.length) {
      html += '<div class="ach-cards">' + pg.rows.map(function (t) {
        var d = metaOf(t)[2] || "";
        var extra = '<div style="font-size:12px;color:var(--ink-2)">' +
          (d ? (d > today ? "発売予定 " : "発売日 ") + esc(d) : "発売日不明") + '</div>';
        return cardHtml(t, extra);
      }).join("") + '</div>';
    }
    html += pagerHtml(pg);
    box.innerHTML = html;
    bindRows(box);
    bindPager(box, function () { drawArchiveResults(body); });
  }
  function renderPinsRecent(body, kind) {
    var seenId = {};
    var ids = lsGet(kind === "pins" ? LS.pin : LS.recent, []).map(function (pid) {
      var t = byPid[pid]; return t && t._rep ? t._rep : pid;
    }).filter(function (pid) {
      if (seenId[pid] || !byPid[pid] || !visibleTitle(byPid[pid])) return false;
      seenId[pid] = 1; return true;
    });
    var pg = pageSlice(ids);
    var html = '<p style="color:var(--ink-2);font-size:13px">' + (kind === "pins" ? "ピン留め" : "最近見た") + '：' + rangeText(ids.length, pg) + '</p>';
    if (kind === "pins" && ids.length) html += '<div class="ach-bar"><button type="button" class="ach-btn" id="achPinClear">ピン留めクリア</button></div>';
    if (!ids.length) html += '<div class="ach-empty">' + (kind === "pins" ? "ピン留めしたタイトルはまだありません。" : "最近見たタイトルはまだありません。") + '</div>';
    html += pg.rows.map(function (pid) { return rowHtml(byPid[pid]); }).join("") + pagerHtml(pg);
    body.innerHTML = html;
    bindRows(body);
    bindPager(body, function () { renderPinsRecent(body, kind); });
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
    var pool = titles.filter(function (t) { return t[3] > 0 && !t._dup; });
    var picks = [];
    for (var i = 0; i < 10; i++) picks.push(pool[Math.floor(Math.random() * pool.length)]);
    Promise.all(picks.map(function (t) { return loadList(t[0]).catch(function () { return { list: [], en: null }; }); })).then(function (lists) {
      var html = '<div class="ach-bar"><strong>実績10連ガチャ</strong><button type="button" class="ach-btn" id="achGachaAgain">もう一度引く</button></div>';
      picks.forEach(function (t, i) {
        var l = lists[i].list, en = lists[i].en;
        var cand = l.map(function (a, j) { return j; }).filter(function (j) {
          return !(settings.secret === "hide" && l[j][4]);
        });
        if (!cand.length) return;
        var ai = cand[Math.floor(Math.random() * cand.length)];
        var a = l[ai];
        var aName = settings.lang === "en" && en && en[ai] ? en[ai][0] : a[0];
        html += '<div class="ach-item">' +
          (a[3] ? '<img class="ic" loading="lazy" data-art="' + esc(iconUrl(a[3], 0)) + '" data-cap="' + esc(aName) + '" src="' + esc(iconUrl(a[3], 128)) + '" alt="">' : "") +
          '<div><div class="nm" data-ach-open2="' + esc(t[0]) + '">' + esc(aName) + '</div>' +
          ((settings.lang === "en" && en && en[ai] ? en[ai][1] : a[2]) ? '<div class="ds">' + esc(settings.lang === "en" && en && en[ai] ? en[ai][1] : a[2]) + '</div>' : "") +
          '<div class="meta"><span class="ach-g">' + a[1] + 'G</span><span class="nm" data-ach-open2="' + esc(t[0]) + '">' + esc(titleOf(t)) + '</span></div></div></div>';
      });
      body.innerHTML = html;
      document.getElementById("achGachaAgain").addEventListener("click", function () { renderGacha(body); });
      body.querySelectorAll("[data-ach-open2]").forEach(function (el) {
        el.addEventListener("click", function () { openTitle(el.getAttribute("data-ach-open2"), -1); });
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
    if (view.kind !== "title") {
      view.backKind = view.kind;
      view.back = { kind: view.kind, page: view.page, q: view.q, mode: view.mode,
        maker: view.maker, dev: view.dev, archive: Object.assign({}, view.archive) };
    }
    view.kind = "title"; view.pid = pid; view.hl = hl;
    var rec = lsGet(LS.recent, []).filter(function (x) { return x !== pid; });
    rec.unshift(pid); lsSet(LS.recent, rec.slice(0, 30));
    pushHash(); render();
  }
  function shareUrl(t) {
    return "https://dabudora360.github.io/xbox-sale-info/achievements/#ach/t/" + encodeURIComponent(t[0]);
  }
  function copyShareUrl(url, btn) {
    function done() {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = "コピーしました";
      setTimeout(function () { btn.textContent = old; }, 2000);
    }
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = url; ta.setAttribute("readonly", "");
        ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        var ok = document.execCommand && document.execCommand("copy");
        ta.remove();
        if (ok) { done(); return; }
      } catch (e) {}
      try { window.prompt("共有URL", url); } catch (e) {}
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(fallback);
    } else fallback();
  }
  function shareTitle(t, btn) {
    var url = shareUrl(t);
    var title = titleOf(t) + " | XBOX実績チェック";
    if (navigator.share) {
      navigator.share({ title: title, text: title, url: url }).catch(function (e) {
        if (e && e.name === "AbortError") return; // 共有シートのキャンセルはエラー表示しない
        copyShareUrl(url, btn);
      });
    } else copyShareUrl(url, btn);
  }
  function renderTitle(body) {
    var t = byPid[view.pid];
    if (t && t._rep && byPid[t._rep]) t = byPid[t._rep];
    if (!t) { body.innerHTML = '<div class="ach-empty">タイトルが見つかりませんでした。</div>'; return; }
    body.innerHTML = '<div class="ach-empty">実績一覧を読み込み中…</div>';
    Promise.all([loadList(t[0]), loadChanges(), loadAddon()]).then(function (r) {
      var list = r[0].list, enList = r[0].en;
      var addedInfo = addedMap()[t[0]];
      var addonE = addonInfo(t, list); // 過去分の追加区分（確定のみ）。検知分（addedInfo）とは別枠
      var nameOf = function (i) { return settings.lang === "en" && enList && enList[i] ? enList[i][0] : list[i][0]; };
      var descOf = function (i) { return settings.lang === "en" && enList && enList[i] ? enList[i][1] : list[i][2]; };
      var hasRarity = list.some(function (a) { return a.length > 5 && a[5] != null; });
      var html = '<div class="ach-bar"><button type="button" class="ach-btn" id="achBack">← 一覧に戻る</button></div>' + rowHtml(t, "", { share: true }) +
        '<div class="ach-search"><input type="search" id="achInQ" placeholder="この一覧内を検索" autocomplete="off">' +
        (hasRarity ? '<select id="achInSort"><option value="def">標準順</option><option value="rare">解除率が低い順</option></select>' : "") +
        langBtnHtml("achLang2") +
        '<button type="button" class="ach-btn' + (view.poster ? ' on' : '') + '" id="achPoster">表示切替</button></div>' +
        '<div id="achItems" class="' + (view.poster ? 'ach-poster' : '') + '"></div>';
      body.innerHTML = html;
      bindRows(body);
      document.getElementById("achBack").addEventListener("click", function () {
        var b = view.back;
        if (b) {
          view.kind = b.kind; view.page = b.page || 1; view.q = b.q || ""; view.mode = b.mode || "title";
          view.maker = b.maker || ""; view.dev = b.dev || "";
          if (b.archive) view.archive = Object.assign(defaultArchive(), b.archive);
        } else {
          view.kind = view.backKind === "archive" ? "archive" : "list";
        }
        view.pid = null; view.hl = -1; pushHash(); render();
      });
      document.getElementById("achLang2").addEventListener("click", toggleLang);
      document.getElementById("achPoster").addEventListener("click", function () { view.poster = !view.poster; render(); });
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
        var lastGroup = null;
        order.forEach(function (i) {
          var a = list[i];
          var enName = enList && enList[i] ? enList[i][0] : "";
          if (q && !matchAll(a[0] + " " + (a[2] || "") + " " + enName, q)) return;
          var secret = a.length > 4 && a[4];
          if (secret && settings.secret === "hide") return;
          var blur = secret && settings.secret === "blur";
          var rarity = a.length > 5 && a[5] != null ? a[5] : null;
          var addedDate = addedInfo && addedInfo.names[a[0]];
          var isAddon = !addedDate && addonE && i >= addonE.b;
          if ((addedInfo || addonE) && !(sel && sel.value === "rare")) {
            var grp = addedDate ? "追加実績（DLC等で追加）"
              : isAddon ? "追加実績（DLC等で追加）"
              : "本体・既存実績";
            if (grp !== lastGroup) { out += '<div class="ach-group">' + grp + '</div>'; lastGroup = grp; }
          }
          var taQ = encodeURIComponent((settings.lang === "en" ? (enName || nameOf(i)) : (enName || a[0])) + " " + (settings.lang === "en" ? (t[8] || enTitle[t[0]] || t[1]) : (enTitle[t[0]] || t[1])));
          var taNameQ = encodeURIComponent(enName || nameOf(i)); // TA検索は実績名のみ（タイトルを付けると一致なしになる）
          out += '<div class="ach-item' + (i === view.hl ? " hl" : "") + '" id="achItem' + i + '">' +
            (a[3] ? '<img class="ic" loading="lazy" data-art="' + esc(iconUrl(a[3], 0)) + '" data-cap="' + esc(nameOf(i)) + '" data-idx="' + i + '" src="' + esc(iconUrl(a[3], 128)) + '" alt="">' : "") +
            '<div class="' + (blur ? "ach-blur" : "") + '" data-unblur="1"><div class="nm">' + esc(nameOf(i)) +
            (settings.lang !== "en" && enName && enName !== a[0] ? '<span class="ach-enname">' + esc(enName) + '</span>' : "") +
            (secret ? ' <span class="ach-badge">シークレット</span>' : "") +
            (addedDate ? ' <span class="ach-badge">追加実績' + ((addedInfo.dlc && addedInfo.dlc[a[0]]) ? '／' + esc(addedInfo.dlc[a[0]]) : '') + '</span>'
              : isAddon ? ' <span class="ach-badge">' + "追加実績" + '</span>' : "") + '</div>' +
            (descOf(i) ? '<div class="ds">' + esc(descOf(i)) + '</div>' : "") +
            '<div class="meta"><span class="ach-g">' + a[1] + 'G</span>' +
            (rarity != null ? '<span class="' + (rarity <= 10 ? "ach-rare" : "") + '">' + (rarity <= 10 ? "◆ " : "") + '解除率 ' + rarity + '%</span>' : "") +
            '<a target="_blank" rel="noopener" href="https://www.trueachievements.com/search-results?search=' + taNameQ + '">TAで検索</a>' +
            '<a target="_blank" rel="noopener" href="https://www.youtube.com/results?search_query=' + taQ + '">Youtubeで検索</a></div></div></div>';
        });
        document.getElementById("achItems").innerHTML = out || '<div class="ach-empty">表示できる実績がありません。</div>';
        var scope = document.getElementById("achItems");
        bindArt(scope, list, titleOf(t));
        scope.querySelectorAll("[data-unblur]").forEach(function (el) {
          el.addEventListener("click", function () { el.classList.remove("ach-blur"); });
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
    var wantSearch = !(view.kind === "archive" && !view.pid);
    if (!panel.querySelector("#achBody") || wantSearch !== !!panel.querySelector(".ach-search")) { panel.innerHTML = headerHtml(); bindHeader(); }
    var body = document.getElementById("achBody");
    body.innerHTML = '<div class="ach-empty">読み込み中…</div>';
    panel.querySelectorAll("[data-act]").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-act") === view.kind);
    });
    Promise.all([loadIndex(), loadChanges(), loadMeta(), loadAddon()]).then(function () {
      if (view.kind === "title") renderTitle(body);
      else if (view.kind === "new" || view.kind === "added") renderChanges(body, view.kind);
      else if (["upcoming", "released", "maker", "dev"].indexOf(view.kind) >= 0) renderMetaList(body, view.kind);
      else if (view.kind === "archive") renderArchive(body);
      else if (view.kind === "pins" || view.kind === "recent") renderPinsRecent(body, view.kind);
      else if (view.kind === "gacha") renderGacha(body);
      else renderList(body);
    }).catch(function () { body.innerHTML = retryHtml(); bindRetry(body); });
  }
  function activate() {
    var mb = document.getElementById("mback");
    if (mb && !mb.hidden) { mb.hidden = true; document.body.style.overflow = ""; }
    document.body.classList.add("mode-ach");
    document.body.classList.remove("mode-news", "mode-gp");
    ["modeSale", "modeGp", "modeNews"].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) { b.classList.remove("on"); b.setAttribute("aria-selected", "false"); }
    });
    tabBtn.classList.add("on"); tabBtn.setAttribute("aria-selected", "true");
    var h1 = document.querySelector("header.hero h1");
    if (h1) h1.innerHTML = '<span class="xbox">XBOX</span>実績チェック';
    document.title = "XBOX実績チェック | 実績一覧・新着実績・追加実績";
    var np = document.getElementById("newsPanel"); if (np) np.hidden = true;
    panel.hidden = false;
    render();
  }
  function deactivate() {
    if (!document.body.classList.contains("mode-ach")) return;
    document.body.classList.remove("mode-ach");
    tabBtn.classList.remove("on"); tabBtn.setAttribute("aria-selected", "false");
    panel.hidden = true;
    // 他タブのsetModeが先に見出しを更新済みの場合は触らない（戻る操作等で残った場合のみセール表記へ戻す）
    var h1 = document.querySelector("header.hero h1");
    if (h1 && h1.textContent.indexOf("実績チェック") >= 0) {
      // 戻る/進む・タブクリック後のURLに合わせて見出しを戻す
      var hh = location.hash || "";
      if (/\/game-pass\/?$/.test(location.pathname) || hh === "#gp") { h1.innerHTML = '<span class="xbox">XBOX</span> Game Pass チェック'; document.title = "XBOX Game Pass チェック | 収録タイトル・追加・終了予定"; }
      else if (/\/news\/?$/.test(location.pathname) || hh === "#news") { h1.innerHTML = '<span class="xbox">XBOX</span> ニュースチェック'; document.title = "XBOXニュースチェック | Xbox最新情報・実績情報・発売情報"; }
      else { h1.innerHTML = '<span class="xbox">XBOX</span>セールチェック'; document.title = "XBOXセールチェック | Xboxセール・Game Pass・実績・ニュース"; }
    }
  }
  tabBtn.addEventListener("click", function () { pushHash(); activate(); });
  ["modeSale", "modeGp", "modeNews"].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) b.addEventListener("click", deactivate);
  });
  function fromHash() {
    var h = location.hash || "";
    if (!isAchUrl()) { deactivate(); return; }
    var parts = h.split("/");
    view = { kind: "new", q: "", mode: "title", page: 1, pid: null, hl: -1, poster: true, maker: "", dev: "", archive: defaultArchive(), backKind: "", back: null };
    if (parts[1] === "t" && parts[2]) { view.kind = "title"; view.pid = decodeURIComponent(parts[2]); view.hl = parts[3] ? parseInt(parts[3], 10) : -1; }
    else if (parts[1] && parts[1].indexOf("archive") === 0) {
      view.kind = "archive";
      var qs = parts[1].indexOf("?") >= 0 ? parts[1].slice(parts[1].indexOf("?") + 1) : "";
      var params = {};
      qs.split("&").forEach(function (kv) {
        if (!kv) return;
        var i = kv.indexOf("=");
        var k = i >= 0 ? kv.slice(0, i) : kv;
        var v = i >= 0 ? kv.slice(i + 1) : "";
        try { params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " ")); } catch (e) { params[k] = v; }
      });
      if (params.q) view.archive.q = params.q;
      if (params.letter === "all" || params.letter === "ja" || params.letter === "other" || /^[A-Z]$/.test(params.letter || "")) view.archive.letter = params.letter;
      if (["a", "k", "s", "t", "n", "h", "m", "y", "r", "w", "kanji"].indexOf(params.kana) >= 0) {
        // 旧URL互換: letter=other&kana=a 等は日本語＋該当行として復元する。
        view.archive.kana = params.kana;
        view.archive.letter = "ja";
      } else if (params.kana === "other") {
        // 旧URL互換: 五十音の「数字・記号」は新しい「その他」へ寄せる。
        view.archive.kana = "all";
        view.archive.letter = "other";
      }
      if (["all", "current", "360", "wp", "gfwl"].indexOf(params.platform) >= 0) view.archive.platform = params.platform;
      // old URL compat: year= is ignored (release-year filter removed).
      if (["all", "sale", "gp", "added"].indexOf(params.filter) >= 0) view.archive.filter = params.filter;
      if (/^\d+$/.test(params.page || "")) view.page = Math.max(1, parseInt(params.page, 10));
    }
    else if (parts[1] && ["new", "added", "pins", "recent", "gacha", "upcoming", "released"].indexOf(parts[1].split("?")[0]) >= 0) {
      view.kind = parts[1].split("?")[0];
      var pm = /[?&]page=(\d+)/.exec(parts[1]);
      if (pm) view.page = Math.max(1, parseInt(pm[1], 10));
    }
    else if ((parts[1] === "maker" || parts[1] === "dev") && parts[2]) {
      view.kind = parts[1];
      var mv = parts[2].split("?")[0];
      try { mv = decodeURIComponent(mv); } catch (e) {}
      if (view.kind === "maker") view.maker = mv; else view.dev = mv;
      var mm = /[?&]page=(\d+)/.exec(parts[2]);
      if (mm) view.page = Math.max(1, parseInt(mm[1], 10));
    }
    else if (parts[1] === "s") {
      view.kind = "list"; view.mode = parts[2] || "title";
      var qv = (parts[3] || "").split("?")[0];
      try { view.q = decodeURIComponent(qv); } catch (e) { view.q = qv; }
      var sm = /[?&]page=(\d+)/.exec(parts[3] || "");
      if (sm) view.page = Math.max(1, parseInt(sm[1], 10));
    }
    panel.innerHTML = ""; // ヘッダ再生成（検索欄へ反映）
    activate();
  }
  // セール/GP側モーダルから実績チェックへの相互リンクを注入
  var mbodyEl = document.getElementById("mbody");
  if (mbodyEl && window.MutationObserver) {
    new MutationObserver(function () {
      var btn = mbodyEl.querySelector("[data-achlist]:not([data-achlink])");
      if (!btn) return;
      btn.setAttribute("data-achlink", "1");
      var a = document.createElement("a");
      a.className = "linkbtn";
      a.style.marginLeft = "8px";
      a.textContent = "XBOX実績チェックで開く";
      a.href = appRootPath() + "achievements/#ach/t/" + encodeURIComponent(btn.getAttribute("data-achlist"));
      btn.parentNode.insertBefore(a, btn.nextSibling);
    }).observe(mbodyEl, { childList: true });
  }
  window.addEventListener("hashchange", function () {
    if (isAchUrl() && !document.body.classList.contains("mode-ach")) fromHash();
    else if (!isAchUrl()) deactivate();
  });
  window.addEventListener("popstate", fromHash);
  if (isAchUrl()) fromHash();
})();
