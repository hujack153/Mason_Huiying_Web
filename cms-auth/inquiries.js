import {github, readPrivate, writePrivate, fingerprint, StudioError, check} from "./repository.js";

const BRANCH = "cms/inquiries";
const DIRECTORY = ".cms/inquiries";
const LEGACY_PATH = ".cms/inquiries.json";
const MAX_REQUEST_BYTES = 32 * 1024;
const WINDOW_SECONDS = 15 * 60;
const RATE_LIMIT = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIELDS = {company: 200, person: 200, phone: 200, email: 254, topic: 200, detail: 6000};
const UNAVAILABLE = "詢價服務暫時無法完成，請保留內容並稍後重試，或使用頁面下方的電子郵件與電話聯絡。";

function reply(value, status) {
  return new Response(JSON.stringify(value), {status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  }});
}

function configured(env) {
  if (!env.GITHUB_TOKEN || typeof env.STUDIO_ENCRYPTION_KEY !== "string" || env.STUDIO_ENCRYPTION_KEY.length < 32) {
    throw new StudioError(UNAVAILABLE, 503);
  }
}

function legacyEntries(index) {
  if (index.unreadable) throw new StudioError(UNAVAILABLE, 503);
  if (!index.value) return [];
  if (!Array.isArray(index.value.inquiries)) throw new StudioError(UNAVAILABLE, 503);
  return index.value.inquiries;
}

function validate(body) {
  check(body && typeof body === "object" && !Array.isArray(body), "請求格式錯誤，請重新開啟詢價頁。");
  const allowed = [...Object.keys(FIELDS), "requestId", "website", "lang"];
  check(Object.keys(body).every(field => allowed.includes(field)), "詢價包含不支援的欄位，請重新開啟詢價頁。");
  check(typeof body.requestId === "string" && UUID.test(body.requestId), "請重新開啟詢價頁後再送出。");
  check(body.website === "" || body.website === undefined, "請重新開啟詢價頁後再送出。");
  check(body.lang === "zh" || body.lang === "en", "請選擇網站提供的語言後再送出。");
  const data = {lang: body.lang};
  for (const [field, limit] of Object.entries(FIELDS)) {
    check(typeof body[field] === "string" && body[field].length <= limit && !body[field].includes("\0"),
      "詢價欄位格式錯誤或文字過長，請確認後再送出。");
    data[field] = body[field].trim();
  }
  check(data.company && data.person && data.phone, "請填寫公司／單位、聯絡人與聯絡電話。");
  const digits = data.phone.replace(/\D/g, "");
  check(digits.length >= 5 && digits.length <= 30, "請確認聯絡電話是否完整。");
  check(!data.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email), "請確認電子信箱格式。");
  return {requestId: body.requestId.toLowerCase(), data};
}

async function rateKey(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const bucket = Math.floor(Date.now() / (WINDOW_SECONDS * 1000));
  return new Request("https://huiying-inquiries.internal/" + await fingerprint(ip) + "/" + bucket);
}

async function recordAttempt(request) {
  if (typeof caches === "undefined" || !caches.default) return;
  const key = await rateKey(request);
  const cached = await caches.default.match(key);
  const count = cached ? Number(await cached.text()) || 0 : 0;
  if (count >= RATE_LIMIT) throw new StudioError("詢價送出次數較多，請 15 分鐘後再試，或直接來電聯絡。", 429);
  await caches.default.put(key, new Response(String(count + 1), {
    headers: {"Cache-Control": "max-age=" + WINDOW_SECONDS},
  }));
}

export async function receiveInquiry(request, env) {
  let english = false;
  try {
    if (request.method === "GET") return reply({available: Boolean(env.GITHUB_TOKEN &&
      typeof env.STUDIO_ENCRYPTION_KEY === "string" && env.STUDIO_ENCRYPTION_KEY.length >= 32)}, 200);
    if (request.method !== "POST") return reply({error: "請從詢價表單送出內容。"}, 405);
    const origin = new URL(request.url).origin;
    if (request.headers.get("Origin") !== origin) return reply({error: "請從本站詢價表單送出內容。"}, 403);
    check((request.headers.get("Content-Type") || "").split(";")[0] === "application/json", "請求格式錯誤。");
    check(Number(request.headers.get("Content-Length") || 0) <= MAX_REQUEST_BYTES, "詢價內容過長，請縮短後再送出。");
    const raw = await request.text();
    check(new TextEncoder().encode(raw).length <= MAX_REQUEST_BYTES, "詢價內容過長，請縮短後再送出。");
    let body;
    try { body = JSON.parse(raw); } catch { throw new StudioError("請求格式錯誤。"); }
    english = body?.lang === "en";
    const {requestId, data} = validate(body);
    configured(env);
    const payloadHash = await fingerprint(data);
    const legacy = legacyEntries(await readPrivate(env, BRANCH, LEGACY_PATH));
    const old = legacy.find(item => item.requestId === requestId);
    if (old) {
      if (old.payloadHash !== payloadHash) throw new StudioError("這筆詢價編號已用於其他內容，請重新開啟詢價頁。", 409);
      return reply({receipt: old.receipt}, 200);
    }
    const path = DIRECTORY + "/" + requestId + ".json";
    let counted = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const stored = await readPrivate(env, BRANCH, path);
      if (stored.unreadable) throw new StudioError(UNAVAILABLE, 503);
      const previous = stored.value;
      if (previous) {
        if (previous.requestId !== requestId || previous.payloadHash !== payloadHash) {
          throw new StudioError("這筆詢價的送出編號已使用，請重新開啟詢價頁後再送出修改後的內容。", 409);
        }
        return reply({receipt: previous.receipt}, 200);
      }
      if (!counted) {
        await recordAttempt(request);
        counted = true;
      }
      const createdAt = new Date().toISOString();
      const receipt = "HY-" + createdAt.slice(0, 10).replaceAll("-", "") + "-" + requestId.replaceAll("-", "").slice(0, 12).toUpperCase();
      const value = {requestId, payloadHash, receipt, createdAt, ...data};
      const head = await github(env, "/git/ref/heads/main");
      try {
        await writePrivate(env, BRANCH, path, value, stored.revision, head.object.sha, "詢價受理：" + requestId);
        return reply({receipt}, 201);
      } catch (error) {
        if (error.status !== 409) throw error;
        if (attempt === 2) throw new StudioError(UNAVAILABLE, 503);
      }
    }
    throw new StudioError(UNAVAILABLE, 503);
  } catch (error) {
    if (error instanceof StudioError && [400, 403, 405, 409, 429].includes(error.status)) {
      const messages = {
        400: "Please check the form fields and submit again.",
        403: "Please submit your enquiry from this website.",
        405: "Please use the enquiry form to submit your details.",
        409: "This enquiry identifier has already been used. Please reopen the form to submit changed details.",
        429: "Several enquiries have been submitted recently. Please try again in 15 minutes or call us.",
      };
      return reply({error: english ? messages[error.status] : error.message}, error.status);
    }
    return reply({error: english ? "The enquiry service is temporarily unavailable. Please keep your details and try again, or contact us by email or telephone." : UNAVAILABLE}, 503);
  }
}

export async function listInquiries(env, page = 1) {
  configured(env);
  check(Number.isInteger(page) && page >= 1 && page <= 10000, "請選擇有效的詢價頁數。");
  const ref = await github(env, "/git/ref/heads/" + BRANCH, {optional: true});
  if (!ref) return {inquiries: [], page, hasMore: false};
  const head = ref.object.sha;
  const query = "/commits?sha=" + head + "&path=" + encodeURIComponent(DIRECTORY) + "&per_page=20&page=";
  const commits = await github(env, query + page);
  const ids = new Set();
  for (const commit of commits) {
    const message = commit.commit.message.split("\n")[0];
    if (!message.startsWith("詢價受理：")) continue;
    const id = message.slice("詢價受理：".length);
    if (UUID.test(id)) ids.add(id.toLowerCase());
  }
  const inquiries = [];
  await Promise.all(Array.from(ids, async id => {
    const stored = await readPrivate(env, head, DIRECTORY + "/" + id + ".json");
    if (stored.unreadable || !stored.value) throw new StudioError(UNAVAILABLE, 503);
    inquiries.push(stored.value);
  }));
  if (page === 1) {
    const old = legacyEntries(await readPrivate(env, head, LEGACY_PATH));
    for (const inquiry of old) if (!ids.has(inquiry.requestId)) inquiries.push(inquiry);
  }
  inquiries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const next = commits.length === 20 ? await github(env, query + (page + 1)) : [];
  return {inquiries, page, hasMore: next.length > 0};
}
