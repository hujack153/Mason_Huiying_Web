import {StudioError, check, encode, decode, fingerprint, github} from "./repository.js";
import {renderPreview} from "./preview.js";
import {LANGS, validate} from "./content-model.js";
import {getState, save, discard, publish, history, restore, upload, media} from "./studio-data.js";
import {listInquiries} from "./inquiries.js";
export {fingerprint, validate};
const COOKIE = "__Host-huiying-studio";
const MAX_BYTES = 512 * 1024;

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff",
  }});
}
function redirect(path, cookie) {
  const headers = {"Location": path, "Cache-Control": "no-store"};
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(null, {status: 303, headers});
}
async function key(env) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode("studio:" + env.ADMIN_PASSWORD),
    {name: "HMAC", hash: "SHA-256"}, false, ["sign", "verify"]);
}
async function sessionCookie(env, origin) {
  const payload = encode(JSON.stringify({expires: Date.now() + 28800000, origin}));
  const signature = await crypto.subtle.sign("HMAC", await key(env), new TextEncoder().encode(payload));
  const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
  return `${COOKIE}=${payload}.${hex}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`;
}
async function authenticated(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const cookie = (request.headers.get("Cookie") || "").split(";").map(part => part.trim())
    .find(part => part.startsWith(COOKIE + "="));
  if (!cookie) return false;
  const [payload, signature] = cookie.slice(COOKIE.length + 1).split(".");
  if (!payload || !/^[a-f0-9]{64}$/.test(signature || "")) return false;
  try {
    const valid = await crypto.subtle.verify("HMAC", await key(env),
      Uint8Array.from(signature.match(/../g), byte => parseInt(byte, 16)), new TextEncoder().encode(payload));
    const session = JSON.parse(decode(payload));
    return valid && Number.isFinite(session.expires) && session.expires > Date.now() &&
      session.origin === new URL(request.url).origin;
  } catch { return false; }
}
async function previewAsset(request, env, path) {
  let url = new URL(path, request.url);
  for (let attempt = 0; attempt < 4; attempt++) {
    const asset = await env.ASSETS.fetch(new Request(url));
    const location = asset.headers.get("Location");
    if (asset.status < 300 || asset.status >= 400 || !location) return asset;
    const next = new URL(location, url);
    if (next.origin !== url.origin || !next.pathname.startsWith("/admin/preview/")) break;
    url = next;
  }
  throw new StudioError("預覽暫時無法載入，請稍後重試。", 503);
}
async function preview(request, env, body) {
  check(LANGS.includes(body.lang), "請選擇預覽語言。");
  const asset = await previewAsset(request, env, `/admin/preview/templates_${body.lang}.json`);
  if (!asset.ok) throw new StudioError("預覽尚未準備完成，請稍後重試。", 503);
  const html = renderPreview(await asset.json(), body);
  return new Response(html, {headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'none'; object-src 'none'; form-action 'none'; connect-src 'none'; frame-ancestors 'self'",
    "X-Robots-Tag": "noindex, nofollow",
  }});
}
async function api(request, env) {
  const url = new URL(request.url);
  const action = url.pathname.slice("/admin/api/".length);
  if (request.method === "GET") {
    if (action === "state") {
      const state = await getState(env);
      const manifest = await env.ASSETS.fetch(new Request(new URL("/admin/deployment.json", request.url)));
      if (manifest.ok) state.references = (await manifest.json()).references || {};
      return json(state);
    }
    if (action === "connection") {
      const configured = Boolean(env.ADMIN_PASSWORD && env.GITHUB_TOKEN && typeof env.STUDIO_ENCRYPTION_KEY === "string" && env.STUDIO_ENCRYPTION_KEY.length >= 32);
      let readable = false;
      try { readable = Boolean((await github(env, "/git/ref/heads/main")).object?.sha); } catch {}
      return json({configured, readable, writeVerified: false,
        message: readable ? "可以讀取網站內容。實際儲存成功後才能確認寫入權限。" : "暫時無法讀取網站內容，請維護人員檢查 GitHub 憑證及權限。"});
    }
    if (action === "history") return json(await history(env));
    if (action === "inquiries") {
      const page = Number(url.searchParams.get("page") || 1);
      check(Number.isSafeInteger(page) && page > 0 && page <= 10000, "詢價頁碼不正確。");
      return json(await listInquiries(env, page));
    }
    if (action === "media") return media(env, url.searchParams.get("path"));
    if (action === "deployment") {
      const asset = await env.ASSETS.fetch(new Request(new URL("/admin/deployment.json", request.url)));
      if (!asset.ok) throw new StudioError("正在準備網站版本資訊，請稍後再確認。", 503);
      return json(await asset.json());
    }
    return json({error: "找不到這個操作。"}, 404);
  }
  if (request.method !== "POST") return json({error: "不支援這個操作。"}, 405);
  if (request.headers.get("Origin") !== url.origin) return json({error: "請從後台操作。"}, 403);
  check((request.headers.get("Content-Type") || "").split(";")[0] === "application/json", "請求格式錯誤。");
  const limit = action === "upload" ? 1500000 : MAX_BYTES;
  check(Number(request.headers.get("Content-Length") || 0) <= limit, "資料太大，請縮短文字或壓縮圖片。");
  const raw = await request.text();
  check(new TextEncoder().encode(raw).length <= limit, "資料太大，請縮短文字或壓縮圖片。");
  let body;
  try { body = JSON.parse(raw); } catch { throw new StudioError("請求格式錯誤。"); }
  check(body && typeof body === "object", "請求格式錯誤。");
  if (action === "check" || action === "preview") {
    validate(body.data, action === "check", body.sections);
    return action === "check" ? json({valid: true}) : preview(request, env, body);
  }
  if (action === "save") return json(await save(env, body));
  if (action === "reconcile") return json(await save(env, body, true));
  if (action === "discard") return json(await discard(env, body));
  if (action === "publish") return json(await publish(env, body));
  if (action === "restore") return json(await restore(env, body));
  if (action === "upload") return json(await upload(env, body));
  return json({error: "找不到這個操作。"}, 404);
}
export async function handleStudio(request, env, helpers) {
  const url = new URL(request.url);
  try {
    if (url.pathname === "/admin") return redirect("/admin/");
    if (url.pathname === "/admin/login.js" && request.method === "GET") {
      const asset = await env.ASSETS.fetch(request);
      return new Response(asset.body, {status: asset.status, headers: {
        "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
      }});
    }
    if (url.pathname === "/admin/login") {
      if (request.method === "GET") {
        return await authenticated(request, env) ? redirect("/admin/") :
          helpers.html(helpers.loginPage("").replace("</head>", '<meta name="huiying-studio" content="online-v1"></head>'));
      }
      if (request.method !== "POST" || request.headers.get("Origin") !== url.origin) return json({error: "請從登入頁操作。"}, 403);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if (await helpers.isLocked(ip)) return helpers.html(helpers.loginPage("請 15 分鐘後再試。"), 429);
      const missing = ["ADMIN_PASSWORD", "GITHUB_TOKEN", "STUDIO_ENCRYPTION_KEY"].filter(name => !env[name]);
      if (missing.length) return helpers.html(helpers.loginPage("請在 Worker 的 Settings → Variables and Secrets 設定：" + missing.join("、")), 503);
      if (env.STUDIO_ENCRYPTION_KEY.length < 32) return helpers.html(helpers.loginPage("STUDIO_ENCRYPTION_KEY 請設定至少 32 字元。"), 503);
      const form = await request.formData();
      if (!await helpers.safeEqual(String(form.get("password") || ""), env.ADMIN_PASSWORD)) {
        await helpers.recordFail(ip);
        return helpers.html(helpers.loginPage("密碼錯誤，請重新輸入。"), 401);
      }
      await helpers.clearFails(ip);
      return redirect("/admin/", await sessionCookie(env, url.origin));
    }
    if (!await authenticated(request, env)) {
      return url.pathname.startsWith("/admin/api/") ? json({error: "登入已逾時，請重新登入後再儲存。"}, 401) : redirect("/admin/login");
    }
    if (url.pathname === "/admin/logout" && request.method === "POST") {
      if (request.headers.get("Origin") !== url.origin) return json({error: "請從後台操作。"}, 403);
      return redirect("/admin/login", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
    }
    if (url.pathname.startsWith("/admin/api/")) return await api(request, env);
    const asset = await env.ASSETS.fetch(request);
    const headers = new Headers(asset.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("X-Frame-Options", "SAMEORIGIN");
    if (url.pathname === "/admin/demo" || url.pathname.startsWith("/admin/demo/")) {
      headers.set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'");
    }
    return new Response(asset.body, {status: asset.status, headers});
  } catch (error) {
    return json({error: error instanceof StudioError ? error.message : "後台暫時無法完成操作，請保留草稿並稍後重試。",
      ...(error instanceof StudioError && error.fieldPath ? {fieldPath: error.fieldPath} : {})},
      error instanceof StudioError ? error.status : 503);
  }
}
