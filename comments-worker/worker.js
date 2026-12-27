// XBOX実績チェック ゲーム毎コメント API (Cloudflare Worker + D1)
// 実績毎コメント・協力募集板は作らない（2026-12-27孝太指示）。
// 必須バインディング: DB (D1), ADMIN_TOKEN (secret), IP_SALT (secret)
// 秘密値はコード・リポジトリに書かない。Cloudflareのsecretとして設定する。

const ALLOWED_ORIGINS = new Set([
  "https://dabudora360.github.io",
  "http://localhost:8000",
  "http://localhost:3000",
  "http://127.0.0.1:8000",
]);

const MAX_NAME = 20;
const MAX_BODY = 1000;
const MAX_TITLE = 200;
const PAGE = 50;

// NGワード（正規化後・小文字で部分一致）。荒らし・宣伝・脅迫系のみに絞る。
const NG_WORDS = [
  "死ね", "殺してやる", "殺すぞ", "自殺しろ", "首吊",
  "無料で稼げる", "副業で稼", "出会い系", "アダルトサイト",
  "オンラインカジノ", "仮想通貨で稼", "line追加", "ライン追加",
  "telegramで", "whatsappで", "viagra", "casino bonus",
  "earn money fast", "work from home and earn", "crypto giveaway",
];

function corsHeaders(req) {
  const origin = req.headers.get("Origin") || "";
  const h = { "Vary": "Origin" };
  if (ALLOWED_ORIGINS.has(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-Admin-Token";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function json(req, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(req) },
  });
}
function err(req, status, message) { return json(req, { ok: false, error: message }, status); }

function normalize(s) {
  return String(s == null ? "" : s).normalize("NFKC").replace(/\r\n?/g, "\n");
}
function hasUrl(s) {
  const t = normalize(s).toLowerCase().replace(/[。．]/g, ".").replace(/\s+/g, "");
  if (/(https?|hxxps?|ftp):\/\//.test(t)) return true;
  if (/www\./.test(t)) return true;
  // ドメインらしき文字列（例: example.com / example.co.jp）
  if (/[a-z0-9][a-z0-9-]*\.(com|net|org|jp|io|xyz|top|info|biz|me|gg|tv|co|site|online|link|click|live|fun|store|shop)(\.[a-z]{2})?(\/|$|[^a-z0-9])/.test(t)) return true;
  return false;
}
function hasNg(s) {
  const t = normalize(s).toLowerCase().replace(/[\s　・\-_]/g, "");
  return NG_WORDS.some((w) => t.includes(w.replace(/[\s　・\-_]/g, "")));
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
// 削除パスワードは PBKDF2-HMAC-SHA256 + ランダムソルトでハッシュ保存（平文保存しない）
async function hashPassword(password, saltHex) {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 30000 }, key, 256);
  return { salt: bytesToHex(salt), hash: bytesToHex(new Uint8Array(bits)) };
}
async function timingSafeEqual(a, b) {
  const [ha, hb] = await Promise.all([sha256Hex(String(a)), sha256Hex(String(b))]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

async function ipHash(req, env) {
  const ip = req.headers.get("CF-Connecting-IP") || req.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() || "unknown";
  // 生IPは保存しない。ソルト付きハッシュのみをレート制限・通報重複防止に使う。
  return sha256Hex((env.IP_SALT || "xbox-ach-comments") + "|" + ip);
}

async function readJson(req) {
  const text = await req.text();
  if (text.length > 8192) throw new Error("too large");
  return text ? JSON.parse(text) : {};
}

function publicRow(r, withTitle) {
  const out = { id: r.id, pid: r.pid, name: r.name || "名無し", body: r.body, created_at: r.created_at };
  if (withTitle) out.title = r.title || r.pid;
  return out;
}

// レート制限: kindごとに直近ウィンドウの件数を数える。超過なら true。
async function rateLimited(env, ip, kind, limits) {
  const now = Date.now();
  for (const [windowMs, max] of limits) {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM rate_events WHERE ip_hash=? AND kind=? AND created_at>?"
    ).bind(ip, kind, now - windowMs).first();
    if (row && row.n >= max) return true;
  }
  return false;
}
async function recordRate(env, ip, kind) {
  const now = Date.now();
  await env.DB.prepare("INSERT INTO rate_events(ip_hash,kind,created_at) VALUES(?,?,?)").bind(ip, kind, now).run();
  // 古いイベントはついでに掃除（1日より前）
  await env.DB.prepare("DELETE FROM rate_events WHERE created_at<?").bind(now - 86400000).run();
}

async function listComments(req, env, url) {
  const pid = url.searchParams.get("pid") || "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) return err(req, 400, "pidが不正です");
  const before = parseInt(url.searchParams.get("before") || "0", 10) || 0;
  const limit = Math.min(PAGE, Math.max(1, parseInt(url.searchParams.get("limit") || String(PAGE), 10) || PAGE));
  const rows = await env.DB.prepare(
    "SELECT id,pid,title,name,body,created_at FROM comments WHERE pid=? AND deleted_at IS NULL" +
    (before ? " AND id<?" : "") + " ORDER BY id DESC LIMIT ?"
  ).bind(...(before ? [pid, before, limit] : [pid, limit])).all();
  const cnt = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM comments WHERE pid=? AND deleted_at IS NULL").bind(pid).first();
  return json(req, { ok: true, count: cnt ? cnt.n : 0, comments: (rows.results || []).map((r) => publicRow(r, false)) });
}

async function recentComments(req, env, url) {
  const before = parseInt(url.searchParams.get("before") || "0", 10) || 0;
  const limit = Math.min(PAGE, Math.max(1, parseInt(url.searchParams.get("limit") || String(PAGE), 10) || PAGE));
  const rows = await env.DB.prepare(
    "SELECT id,pid,title,name,body,created_at FROM comments WHERE deleted_at IS NULL" +
    (before ? " AND id<?" : "") + " ORDER BY id DESC LIMIT ?"
  ).bind(...(before ? [before, limit] : [limit])).all();
  return json(req, { ok: true, comments: (rows.results || []).map((r) => publicRow(r, true)) });
}

async function postComment(req, env) {
  let data;
  try { data = await readJson(req); } catch { return err(req, 400, "送信データが不正です"); }
  if (data.website) return err(req, 400, "投稿できませんでした"); // honeypot
  const pid = String(data.pid || "");
  const title = normalize(data.title || "").trim().slice(0, MAX_TITLE);
  const name = normalize(data.name || "").trim();
  const body = normalize(data.body || "").trim();
  const password = String(data.password || "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) return err(req, 400, "タイトルが不正です");
  if (!body) return err(req, 400, "コメント本文を入力してください");
  if (body.length > MAX_BODY) return err(req, 400, `コメントは${MAX_BODY}文字までです`);
  if (name.length > MAX_NAME) return err(req, 400, `名前は${MAX_NAME}文字までです`);
  if (password.length < 4 || password.length > 64) return err(req, 400, "削除パスワードは4〜64文字で入力してください");
  if (hasUrl(body) || hasUrl(name) || hasUrl(title)) return err(req, 400, "URLを含む投稿はできません");
  if (hasNg(body) || hasNg(name)) return err(req, 400, "投稿できない言葉が含まれています");
  if (/(.)\1{19,}/.test(body)) return err(req, 400, "同じ文字の繰り返しが多すぎます");

  const ip = await ipHash(req, env);
  // 同一IP: 30秒に1件 / 10分に5件 / 1日に20件
  if (await rateLimited(env, ip, "post", [[30000, 1], [600000, 5], [86400000, 20]])) {
    return err(req, 429, "投稿間隔が短すぎます。少し待ってから投稿してください");
  }
  // 同一IP・同一本文の連投防止（直近1時間）
  const dup = await env.DB.prepare(
    "SELECT id FROM comments WHERE ip_hash=? AND body=? AND created_at>? AND deleted_at IS NULL LIMIT 1"
  ).bind(ip, body, Date.now() - 3600000).first();
  if (dup) return err(req, 400, "同じ内容のコメントが既に投稿されています");

  const { salt, hash } = await hashPassword(password);
  const now = Date.now();
  const res = await env.DB.prepare(
    "INSERT INTO comments(pid,title,name,body,pass_salt,pass_hash,ip_hash,created_at) VALUES(?,?,?,?,?,?,?,?)"
  ).bind(pid, title, name, body, salt, hash, ip, now).run();
  await recordRate(env, ip, "post");
  const id = res.meta && res.meta.last_row_id;
  return json(req, { ok: true, comment: { id, pid, title, name: name || "名無し", body, created_at: now } }, 201);
}

async function reportComment(req, env, id) {
  const ip = await ipHash(req, env);
  if (await rateLimited(env, ip, "report", [[86400000, 20]])) {
    return err(req, 429, "通報回数の上限に達しました");
  }
  const target = await env.DB.prepare("SELECT id FROM comments WHERE id=? AND deleted_at IS NULL").bind(id).first();
  if (!target) return err(req, 404, "コメントが見つかりません");
  const ins = await env.DB.prepare(
    "INSERT OR IGNORE INTO reports(comment_id,ip_hash,created_at) VALUES(?,?,?)"
  ).bind(id, ip, Date.now()).run();
  if (ins.meta && ins.meta.changes > 0) {
    await env.DB.prepare("UPDATE comments SET reports=reports+1 WHERE id=?").bind(id).run();
    await recordRate(env, ip, "report");
  }
  return json(req, { ok: true });
}

async function selfDelete(req, env, id) {
  let data;
  try { data = await readJson(req); } catch { return err(req, 400, "送信データが不正です"); }
  const password = String(data.password || "");
  if (!password) return err(req, 400, "削除パスワードを入力してください");
  const ip = await ipHash(req, env);
  if (await rateLimited(env, ip, "delete_try", [[600000, 10], [86400000, 30]])) {
    return err(req, 429, "試行回数が多すぎます。少し待ってください");
  }
  const row = await env.DB.prepare(
    "SELECT id,pass_salt,pass_hash FROM comments WHERE id=? AND deleted_at IS NULL").bind(id).first();
  if (!row) return err(req, 404, "コメントが見つかりません");
  const { hash } = await hashPassword(password, row.pass_salt);
  if (!(await timingSafeEqual(hash, row.pass_hash))) {
    await recordRate(env, ip, "delete_try");
    return err(req, 403, "削除パスワードが違います");
  }
  await env.DB.prepare(
    "UPDATE comments SET deleted_at=?, body='', name='', title='' WHERE id=?").bind(Date.now(), id).run();
  return json(req, { ok: true });
}

async function isAdmin(req, env) {
  if (!env.ADMIN_TOKEN) return false;
  const auth = req.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : (req.headers.get("X-Admin-Token") || "");
  if (!token) return false;
  return timingSafeEqual(token, env.ADMIN_TOKEN);
}

async function adminList(req, env, url) {
  if (!(await isAdmin(req, env))) return err(req, 401, "管理者トークンが違います");
  const reportedOnly = url.searchParams.get("reported") === "1";
  const rows = await env.DB.prepare(
    "SELECT id,pid,title,name,body,reports,created_at FROM comments WHERE deleted_at IS NULL" +
    (reportedOnly ? " AND reports>0" : "") + " ORDER BY " + (reportedOnly ? "reports DESC, id DESC" : "id DESC") + " LIMIT 100"
  ).all();
  return json(req, { ok: true, comments: rows.results || [] });
}

async function adminDelete(req, env, id) {
  if (!(await isAdmin(req, env))) return err(req, 401, "管理者トークンが違います");
  const res = await env.DB.prepare(
    "UPDATE comments SET deleted_at=?, body='', name='', title='' WHERE id=? AND deleted_at IS NULL"
  ).bind(Date.now(), id).run();
  if (!res.meta || !res.meta.changes) return err(req, 404, "コメントが見つかりません");
  return json(req, { ok: true });
}

const ADMIN_HTML = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>コメント管理 | XBOX実績チェック</title>
<style>body{font-family:sans-serif;max-width:800px;margin:20px auto;padding:0 14px;line-height:1.6}
input{padding:8px;width:min(420px,90%)}button{padding:8px 16px;cursor:pointer}
.c{border:1px solid #ccc;border-radius:10px;padding:10px;margin:10px 0}
.meta{color:#666;font-size:12px}.rep{color:#c00;font-weight:700}pre{white-space:pre-wrap;word-break:break-word;margin:6px 0}</style>
</head><body><h1>コメント管理</h1>
<p>管理者トークン（Cloudflareのsecret <code>ADMIN_TOKEN</code>）を入力してください。トークンはこのタブ内（sessionStorage）にのみ保持されます。</p>
<input type="password" id="tok" placeholder="管理者トークン" autocomplete="off">
<button id="loadRep">通報されたコメント</button> <button id="loadAll">新着100件</button>
<p id="msg"></p><div id="list"></div>
<script>
var tok=document.getElementById('tok'); tok.value=sessionStorage.getItem('cmtAdminToken')||'';
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function load(reported){
  sessionStorage.setItem('cmtAdminToken',tok.value);
  fetch('/api/admin/comments'+(reported?'?reported=1':''),{headers:{Authorization:'Bearer '+tok.value}})
  .then(function(r){return r.json()}).then(function(d){
    if(!d.ok){document.getElementById('msg').textContent=d.error||'エラー';return}
    document.getElementById('msg').textContent=d.comments.length+'件';
    document.getElementById('list').innerHTML=d.comments.map(function(c){
      return '<div class="c"><div class="meta">#'+c.id+' '+esc(c.title||c.pid)+' / '+esc(c.name||'名無し')+' / '+
      new Date(c.created_at).toLocaleString('ja-JP')+(c.reports?' <span class="rep">通報'+c.reports+'件</span>':'')+
      '</div><pre>'+esc(c.body)+'</pre><button data-del="'+c.id+'">削除</button></div>'}).join('')||'<p>ありません</p>';
    document.querySelectorAll('[data-del]').forEach(function(b){b.onclick=function(){
      if(!confirm('コメント #'+b.dataset.del+' を削除しますか？'))return;
      fetch('/api/admin/comments/'+b.dataset.del,{method:'DELETE',headers:{Authorization:'Bearer '+tok.value}})
      .then(function(r){return r.json()}).then(function(d){if(d.ok)load(reported);else alert(d.error||'エラー')});
    }});
  }).catch(function(){document.getElementById('msg').textContent='通信エラー'});
}
document.getElementById('loadRep').onclick=function(){load(true)};
document.getElementById('loadAll').onclick=function(){load(false)};
</script></body></html>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(req) });
    }
    try {
      if (path === "/" && req.method === "GET") {
        return json(req, { ok: true, service: "xbox-ach-comments" });
      }
      if (path === "/admin" && req.method === "GET") {
        return new Response(ADMIN_HTML, {
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
                     "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" },
        });
      }
      if (path === "/api/comments" && req.method === "GET") return listComments(req, env, url);
      if (path === "/api/comments" && req.method === "POST") return postComment(req, env);
      if (path === "/api/comments/recent" && req.method === "GET") return recentComments(req, env, url);
      if (path === "/api/admin/comments" && req.method === "GET") return adminList(req, env, url);
      let m = path.match(/^\/api\/comments\/(\d+)\/report$/);
      if (m && req.method === "POST") return reportComment(req, env, parseInt(m[1], 10));
      m = path.match(/^\/api\/comments\/(\d+)\/delete$/);
      if (m && req.method === "POST") return selfDelete(req, env, parseInt(m[1], 10));
      m = path.match(/^\/api\/admin\/comments\/(\d+)$/);
      if (m && req.method === "DELETE") return adminDelete(req, env, parseInt(m[1], 10));
      return err(req, 404, "not found");
    } catch (e) {
      return err(req, 500, "サーバーエラーが発生しました");
    }
  },
};
