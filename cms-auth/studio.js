import {StudioError, check, encode, decode, fingerprint} from "./repository.js";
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
function escape(value) {
  return String(value).replace(/[&<>"']/g, char => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[char]);
}
function rich(value) { return escape(value).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>"); }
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
function seriesRows(series, lang) {
  const labels = lang === "zh" ? ["產品特性", "適用部位", "參考規格"] : ["Characteristics", "Applications", "Reference"];
  return series.map((item, index) => {
    const features = item.feat.map(value => "<li>" + rich(value) + "</li>").join("");
    const spec = item.spec.map(row => "<div><span>" + rich(row.k) + "</span><b>" + rich(row.v) + "</b></div>").join("");
    const separator = lang === "zh" ? "。" : ". ";
    const cut = item.desc.indexOf(separator);
    const brief = cut < 0 ? item.desc : item.desc.slice(0, cut + separator.length);
    return `<details class="acc" id="${item.id}"><summary><span class="k">${String(index + 1).padStart(2, "0")}</span>
      <span class="t"><h3>${rich(item.name)}</h3><span class="role">${rich(item.tagline)}</span></span>
      <span class="brief">${rich(brief)}</span><span class="tg" aria-hidden="true"></span></summary>
      <div class="rb"><p>${rich(item.desc)}</p><div class="cols">
      <div><h5>${labels[0]}</h5><ul class="marks">${features}</ul></div>
      <div><h5>${labels[1]}</h5><p class="use">${rich(item.use)}</p></div>
      <div><h5>${labels[2]}</h5><div class="data">${spec}</div></div></div></div></details>`;
  }).join("");
}
async function preview(request, env, body) {
  check(["home", "waterproofing"].includes(body.page) && LANGS.includes(body.lang), "未知的預覽頁面。");
  const asset = await previewAsset(request, env, `/admin/preview/${body.page}_${body.lang}.html`);
  if (!asset.ok) throw new StudioError("預覽尚未準備完成，請稍後重試。", 503);
  const count = body.data.waterproofing.zh.series.filter(item => !item.archived).length;
  const zhNumbers = "零一二三四五六七八九十";
  const zh = count <= 10 ? zhNumbers[count] : count < 20 ? "十" + zhNumbers[count - 10] : String(count);
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
  const en = words[count] || String(count);
  const series = body.data.waterproofing[body.lang].series.filter(item => !item.archived);
  const replacements = {
    "__STUDIO_HERO__": (() => {
      const path = body.data.media?.home?.[body.lang]?.hero || "/assets/img/photo/hero-2.jpg";
      return path.startsWith("/assets/img/uploads/") ? "admin/api/media?path=" + encodeURIComponent(path) : path.replace(/^\//, "");
    })(),
    "__STUDIO_ALT__": escape(body.data.media?.home?.[body.lang]?.alt || ""),
    "__STUDIO_TITLE__": escape(body.data.home[body.lang].h1).replace(/\r?\n/g, "<br>"),
    "__STUDIO_LEAD__": escape(body.data.home[body.lang].lead),
    "__STUDIO_JUMP__": series.map(item => `<a href="#${item.id}">${rich(item.name)}</a>`).join(""),
    "__STUDIO_ROWS__": seriesRows(series, body.lang),
    "__STUDIO_COUNT__": String(count), "__STUDIO_COUNT_ZH__": zh,
    "__STUDIO_COUNT_EN__": en[0].toUpperCase() + en.slice(1), "__STUDIO_COUNT_EN_LOWER__": en,
  };
  const html = (await asset.text()).replace(/__STUDIO_[A-Z_]+__/g, name => replacements[name] ?? name);
  return new Response(html, {headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
    "Content-Security-Policy": "script-src 'none'; object-src 'none'; frame-ancestors 'self'",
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
    return new Response(asset.body, {status: asset.status, headers});
  } catch (error) {
    return json({error: error instanceof StudioError ? error.message : "後台暫時無法完成操作，請保留草稿並稍後重試。"},
      error instanceof StudioError ? error.status : 503);
  }
}
