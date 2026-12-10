import {
  StudioError, check, github, encode, decode, from64, fingerprint, same, readPrivate, writePrivate, ensureBranch,
} from "./repository.js";
import {SECTIONS, schemas, sourceFromFiles, filesFromSource, contentPath, validate, selectedSections} from "./content-model.js";

const BRANCH = "cms/studio";
const PATH = ".cms/studio-draft.json";
const MEDIA_BRANCH = "cms/media";
export async function readSnapshot(env, head) {
  const cacheKey = new Request("https://studio-cache.internal/source-v3/" + head);
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached.json();
  const tree = await github(env, `/git/trees/${head}?recursive=1`);
  check(!tree.truncated, "網站內容清單過大，請聯絡維護人員。");
  const paths = tree.tree.filter(item => item.type === "blob" && contentPath(item.path));
  const files = {};
  await Promise.all(paths.map(async item => {
    const file = await github(env, `/contents/${item.path}?ref=${head}`);
    files[item.path] = JSON.parse(decode(file.content));
  }));
  const data = sourceFromFiles(files);
  const result = {data, head, baseline: await fingerprint(data),
    fileShas: Object.fromEntries(tree.tree.filter(item => item.type === "blob").map(item => [item.path, item.sha]))};
  await caches.default.put(cacheKey, new Response(JSON.stringify(result), {headers: {"Cache-Control": "max-age=86400"}}));
  return result;
}
export async function readMain(env) {
  const ref = await github(env, "/git/ref/heads/main");
  return readSnapshot(env, ref.object.sha);
}
export function readDraft(env) { return readPrivate(env, BRANCH, PATH); }
export function writeDraft(env, value, revision, head) {
  return writePrivate(env, BRANCH, PATH, value, revision, head, "後台儲存草稿");
}
export function activeDraft(draft, source) {
  if (draft.unreadable) return {data: source.data, baseline: "unreadable", unreadable: true};
  if (!draft.value?.data || draft.value.status === "completed" || same(draft.value.data, source.data)) return null;
  // Old two-section drafts are retained while new content groups inherit the current source.
  return {...draft.value, data: {...source.data, ...draft.value.data}};
}
export async function getState(env) {
  const [source, draft] = await Promise.all([readMain(env), readDraft(env)]);
  return {source: source.data, baseline: source.baseline, draft: activeDraft(draft, source),
    revision: draft.revision, schemas, references: {}, online: true};
}
function draftValue(data, source, extra = {}) {
  return {status: "active", data, baseData: source.data, baseline: source.baseline, saved_at: new Date().toISOString(), ...extra};
}
export async function save(env, body, reconcile = false) {
  const [source, draft] = await Promise.all([readMain(env), readDraft(env)]);
  if (body.baseline !== source.baseline || body.revision !== draft.revision) {
    throw new StudioError("內容已有更新，請使用「合併最新修改」確認要保留的內容。", 409);
  }
  if (!reconcile && activeDraft(draft, source)?.baseline !== undefined &&
      activeDraft(draft, source).baseline !== source.baseline) {
    throw new StudioError("草稿需要先合併最新內容。", 409);
  }
  const data = {...source.data, ...body.data};
  validate(data);
  const value = draftValue(data, source);
  const revision = await writeDraft(env, value, draft.revision, source.head);
  return {revision, saved_at: value.saved_at, baseData: source.data};
}
export async function discard(env, body) {
  const [source, draft] = await Promise.all([readMain(env), readDraft(env)]);
  if (body.baseline !== source.baseline || body.revision !== draft.revision) throw new StudioError("內容已更新，請先合併最新修改。", 409);
  const revision = await writeDraft(env, {status: "completed", data: null}, draft.revision, source.head);
  return {source: source.data, baseline: source.baseline, revision};
}
function imagePaths(value, paths = new Set()) {
  if (typeof value === "string" && /^(?:\/assets\/img\/)?uploads\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(value)) paths.add("assets/img/" + value.replace(/^\/assets\/img\//, ""));
  else if (Array.isArray(value)) value.forEach(item => imagePaths(item, paths));
  else if (value && typeof value === "object") Object.values(value).forEach(item => imagePaths(item, paths));
  return paths;
}
async function commitSource(env, source, candidate, message) {
  const before = filesFromSource(source.data), after = filesFromSource(candidate);
  const tree = [];
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (same(before[path], after[path])) continue;
    tree.push({path, mode: "100644", type: "blob", ...(after[path] === undefined ? {sha: null} :
      {content: JSON.stringify(after[path], null, 2) + "\n"})});
  }
  for (const path of imagePaths(candidate)) {
    if (source.fileShas[path]) continue;
    const file = await github(env, `/contents/${path}?ref=${encodeURIComponent(MEDIA_BRANCH)}`, {optional: true});
    check(file, "有上傳圖片尚未保存，請重新上傳該圖片。");
    tree.push({path, mode: "100644", type: "blob", sha: file.sha});
  }
  if (!tree.length) return source.head;
  const parent = await github(env, "/git/commits/" + source.head);
  const nextTree = await github(env, "/git/trees", {method: "POST", body: {base_tree: parent.tree.sha, tree}});
  const commit = await github(env, "/git/commits", {method: "POST",
    body: {message, tree: nextTree.sha, parents: [source.head]}});
  await github(env, "/git/refs/heads/main", {method: "PATCH", body: {sha: commit.sha, force: false}});
  return commit.sha;
}
export async function publish(env, body) {
  const [source, draft] = await Promise.all([readMain(env), readDraft(env)]);
  const sections = selectedSections(body.data, body.sections);
  const requestHash = await fingerprint({data: body.data, sections, baseline: body.baseline});
  if (draft.value?.published?.requestHash === requestHash) return draft.value.published;
  if (body.revision !== draft.revision || body.baseline !== source.baseline ||
      (activeDraft(draft, source) && draft.value.baseline !== source.baseline)) {
    throw new StudioError("發布前發現其他修改，請先合併最新內容。", 409);
  }
  check(draft.value?.data && same(draft.value.data, {...source.data, ...body.data}), "請先儲存目前的草稿。");
  const candidate = {...source.data};
  for (const section of sections) candidate[section] = body.data[section];
  validate(candidate, true, sections);
  const commit = await commitSource(env, source, candidate, "後台發布網站內容");
  const baseline = await fingerprint(candidate);
  const published = {commit, baseline, requestHash};
  // Compare-and-swap cleanup never overwrites a newer draft saved during publication.
  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = await readDraft(env);
    const remaining = latest.value?.data;
    if (!remaining) break;
    const value = draftValue(remaining, {data: candidate, baseline}, {published});
    if (same(remaining, candidate)) { value.data = null; value.status = "completed"; }
    try { await writeDraft(env, value, latest.revision, commit); break; }
    catch (error) { if (error.status !== 409) throw error; }
  }
  return published;
}
export async function history(env) {
  const commits = await github(env, "/commits?sha=main&path=content&per_page=20");
  return {versions: commits.map(commit => ({sha: commit.sha, date: commit.commit.author.date,
    message: commit.commit.message.split("\n")[0]}))};
}
export async function restore(env, body) {
  check(typeof body.commit === "string" && /^[a-f0-9]{40}$/.test(body.commit), "請選擇有效的發布版本。");
  const versions = await history(env);
  check(versions.versions.some(version => version.sha === body.commit), "這個版本不在目前可還原的紀錄內。");
  const [source, draft] = await Promise.all([readMain(env), readDraft(env)]);
  if (body.baseline !== source.baseline || body.revision !== draft.revision) throw new StudioError("內容已更新，請先合併最新修改。", 409);
  const snapshot = await readSnapshot(env, body.commit);
  validate(snapshot.data);
  const value = draftValue(snapshot.data, source, {restoredFrom: body.commit});
  const revision = await writeDraft(env, value, draft.revision, source.head);
  return {source: source.data, baseline: source.baseline, draft: value, revision, schemas};
}
export async function upload(env, body) {
  check(typeof body.content === "string" && body.content.length < 1400000 &&
    ["image/jpeg", "image/png", "image/webp"].includes(body.type), "圖片請使用小於 1 MB 的 JPG、PNG 或 WebP。");
  let bytes;
  try { bytes = from64(body.content); } catch { throw new StudioError("圖片格式無法讀取。"); }
  check(bytes.length > 12 && bytes.length <= 1024 * 1024, "圖片請使用小於 1 MB 的檔案。");
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const png = [137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value);
  const webp = new TextDecoder().decode(bytes.slice(0,4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8,12)) === "WEBP";
  check((body.type === "image/jpeg" && jpeg) || (body.type === "image/png" && png) || (body.type === "image/webp" && webp), "檔案內容與圖片格式不符。");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const name = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("").slice(0,32);
  const path = "assets/img/uploads/" + name + (jpeg ? ".jpg" : png ? ".png" : ".webp");
  const ref = await github(env, "/git/ref/heads/main");
  await ensureBranch(env, MEDIA_BRANCH, ref.object.sha);
  const existing = await github(env, `/contents/${path}?ref=${encodeURIComponent(MEDIA_BRANCH)}`, {optional: true});
  if (!existing) {
    try { await github(env, "/contents/" + path, {method: "PUT", body: {branch: MEDIA_BRANCH, message: "後台上傳圖片", content: body.content}}); }
    catch (error) { if (error.status !== 409) throw error; }
  }
  return {path: "/" + path, preview: "/admin/api/media?path=" + encodeURIComponent("/" + path)};
}
export async function media(env, path) {
  check(typeof path === "string" && /^\/assets\/img\/uploads\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(path), "圖片路徑不正確。");
  const file = await github(env, `/contents/${path.slice(1)}?ref=${encodeURIComponent(MEDIA_BRANCH)}`, {optional: true});
  check(file, "找不到圖片。");
  return new Response(from64(file.content), {headers: {
    "Content-Type": path.endsWith(".jpg") ? "image/jpeg" : path.endsWith(".png") ? "image/png" : "image/webp",
    "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300",
  }});
}
