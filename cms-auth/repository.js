export class StudioError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function check(condition, message) { if (!condition) throw new StudioError(message); }
export function bytes64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
export function from64(value) { return Uint8Array.from(atob(value.replace(/\s/g, "")), c => c.charCodeAt(0)); }
export function encode(value) { return bytes64(new TextEncoder().encode(value)); }
export function decode(value) { return new TextDecoder().decode(from64(value)); }
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
export function same(a, b) { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)); }
export async function fingerprint(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical(value))));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
export async function github(env, path, {method = "GET", body, optional = false} = {}) {
  if (!env.GITHUB_TOKEN) throw new StudioError("後台缺少 GITHUB_TOKEN，請在 Worker 的 Settings → Variables and Secrets 設定。", 503);
  const result = await fetch("https://api.github.com/repos/hujack153/Mason_Huiying_Web" + path, {
    method, headers: {
      Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Huiying-Studio", "Content-Type": "application/json",
    }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (optional && result.status === 404) return null;
  if (!result.ok) {
    if ([409, 422].includes(result.status)) throw new StudioError("內容已更新，請重新確認最新版本。", 409);
    throw new StudioError("暫時無法讀寫網站資料，請稍後重試或聯絡維護人員。", 502);
  }
  return result.json();
}
async function encryptionKey(env, legacy = false) {
  const material = legacy ? "huiying-draft-v1:" + env.GITHUB_TOKEN + ":" + env.ADMIN_PASSWORD :
    "huiying-private-v2:" + env.STUDIO_ENCRYPTION_KEY;
  if (!legacy) check(typeof env.STUDIO_ENCRYPTION_KEY === "string" && env.STUDIO_ENCRYPTION_KEY.length >= 32,
    "請先在 Worker 設定至少 32 字元的獨立 Secret：STUDIO_ENCRYPTION_KEY。");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function encryptPrivate(value, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({name: "AES-GCM", iv}, await encryptionKey(env),
    new TextEncoder().encode(JSON.stringify(value)));
  return {version: 2, iv: bytes64(iv), encrypted: bytes64(new Uint8Array(encrypted))};
}
export async function decryptPrivate(envelope, env) {
  check([1, 2].includes(envelope.version), "資料加密版本不支援。");
  const decrypted = await crypto.subtle.decrypt({name: "AES-GCM", iv: from64(envelope.iv)},
    await encryptionKey(env, envelope.version === 1), from64(envelope.encrypted));
  return JSON.parse(new TextDecoder().decode(decrypted));
}
export async function ensureBranch(env, branch, head) {
  if (await github(env, "/git/ref/heads/" + branch, {optional: true})) return;
  try { await github(env, "/git/refs", {method: "POST", body: {ref: "refs/heads/" + branch, sha: head}}); }
  catch (error) { if (error.status !== 409) throw error; }
}
export async function readPrivate(env, branch, path) {
  const file = await github(env, `/contents/${path}?ref=${encodeURIComponent(branch)}`, {optional: true});
  if (!file) return {value: null, revision: null};
  try {
    const envelope = JSON.parse(decode(file.content));
    return {value: await decryptPrivate(envelope, env), revision: file.sha, legacy: envelope.version === 1};
  } catch { return {value: null, revision: file.sha, unreadable: true}; }
}
export async function writePrivate(env, branch, path, value, revision, head, message) {
  const encrypted = JSON.stringify(await encryptPrivate(value, env));
  check(new TextEncoder().encode(encrypted).length <= 950000,
    "草稿內容太大，請先發布部分內容，再分次修改其餘資料。");
  await ensureBranch(env, branch, head);
  const result = await github(env, "/contents/" + path, {method: "PUT", body: {
    branch, message, content: encode(encrypted),
    ...(revision ? {sha: revision} : {}),
  }});
  return result.content.sha;
}
