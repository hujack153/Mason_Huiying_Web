import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {createHash, randomUUID} from "node:crypto";
import worker from "./worker.js";

export const origin = "https://huiyingmaterials.com";
export const initialHead = "0".repeat(40);
const contentRoot = new URL("../content/", import.meta.url);
const assetRoot = new URL("../dist/", import.meta.url);

async function contentFiles(directory = contentRoot, prefix = "content/") {
  const files = {};
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(files, await contentFiles(new URL(entry.name + "/", directory), path + "/"));
    else if (entry.name.endsWith(".json")) files[path] = await readFile(new URL(entry.name, directory), "utf8");
  }
  return files;
}

export const initialContentFiles = await contentFiles();
const initialFiles = initialContentFiles;
export const legacySource = {home: {}, waterproofing: {}};
for (const kind of Object.keys(legacySource)) {
  for (const lang of ["zh", "en"]) legacySource[kind][lang] = JSON.parse(initialFiles[`content/${lang}/${kind}.json`]);
}
const answer = (value, status = 200) => new Response(JSON.stringify(value), {status});
const blobSha = text => createHash("sha1").update(text).digest("hex");

export function setup() {
  const fixtureId = randomUUID();
  const fixture = {
    head: initialHead,
    refs: new Map([["main", initialHead]]),
    snapshots: new Map([[initialHead, structuredClone(initialFiles)]]),
    trees: new Map([["tree-" + initialHead, structuredClone(initialFiles)]]),
    metadata: new Map([[initialHead, {parent: null, message: "Initial content", date: "2026-12-10T00:00:00Z",
      paths: Object.keys(initialFiles)}]]),
    blobs: new Map(),
    sequence: 0, updates: [], writes: [], race: false, onWrite: null,
  };
  function recordCommit(files, parent, message) {
    const sha = blobSha(fixtureId + "-commit-" + ++fixture.sequence);
    fixture.snapshots.set(sha, structuredClone(files));
    fixture.trees.set("tree-" + sha, structuredClone(files));
    const before = fixture.snapshots.get(parent) || {};
    const paths = [...new Set([...Object.keys(before), ...Object.keys(files)])].filter(path =>
      before[path] === undefined || files[path] === undefined || blobSha(before[path]) !== blobSha(files[path]));
    fixture.metadata.set(sha, {parent, message, date: new Date().toISOString(), paths});
    return sha;
  }
  function resolve(ref) { return fixture.refs.get(ref) || ref; }
  function readFiles(ref) { return fixture.snapshots.get(resolve(ref)); }
  function mainFiles() { return fixture.snapshots.get(fixture.head); }
  function stored(path = ".cms/studio-draft.json", branch = "cms/studio") {
    const raw = readFiles(branch)?.[path];
    return raw ? JSON.parse(raw) : null;
  }
  function externalEdit(path, value) {
    const files = structuredClone(mainFiles());
    files[path] = typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n";
    fixture.head = recordCommit(files, fixture.head, "External editor");
    fixture.refs.set("main", fixture.head);
    return fixture.head;
  }
  function putStored(value, path = ".cms/studio-draft.json", branch = "cms/studio") {
    const parent = fixture.refs.get(branch) || fixture.head;
    const files = structuredClone(readFiles(parent));
    files[path] = JSON.stringify(value);
    fixture.refs.set(branch, recordCommit(files, parent, "Stored test record"));
    return blobSha(files[path]);
  }
  globalThis.caches = {default: {match: async () => null, delete: async () => true, put: async () => {}}};
  const env = {ADMIN_PASSWORD: "test-password", GITHUB_TOKEN: "test-server-token",
    STUDIO_ENCRYPTION_KEY: "test-independent-storage-key-for-regression", ASSETS: {
    async fetch(request) {
      try { return new Response(await readFile(new URL("." + new URL(request.url).pathname, assetRoot))); }
      catch { return new Response("Not found", {status: 404}); }
    },
  }};
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    assert(String(url).startsWith("https://api.github.com/repos/hujack153/Mason_Huiying_Web/"));
    assert.equal(options.headers.Authorization, "Bearer " + env.GITHUB_TOKEN);
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname.replace("/repos/hujack153/Mason_Huiying_Web", ""));
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    if (method !== "GET") {
      fixture.writes.push({path, method, body});
      if (fixture.onWrite) await fixture.onWrite({path, method, body, fixture});
    }
    if (path.startsWith("/git/ref/heads/")) {
      const sha = fixture.refs.get(path.slice("/git/ref/heads/".length));
      return answer(sha ? {object: {sha}} : {}, sha ? 200 : 404);
    }
    if (path === "/git/refs" && method === "POST") {
      const branch = body.ref.replace("refs/heads/", "");
      if (fixture.refs.has(branch)) return answer({}, 422);
      fixture.refs.set(branch, body.sha);
      return answer({object: {sha: body.sha}}, 201);
    }
    if (path.startsWith("/contents/")) {
      const filePath = path.slice("/contents/".length);
      if (method === "GET") {
        const files = readFiles(parsed.searchParams.get("ref") || "main");
        if (!files) return answer({}, 404);
        if (!Object.hasOwn(files, filePath)) {
          const entries = Object.keys(files).filter(file => file.startsWith(filePath.replace(/\/$/, "") + "/"));
          if (!entries.length) return answer({}, 404);
          return answer(entries.map(file => ({type: "file", path: file, name: file.split("/").at(-1), sha: blobSha(files[file])})));
        }
        return answer({sha: blobSha(files[filePath]), content: Buffer.from(files[filePath]).toString("base64"), encoding: "base64"});
      }
      const branch = body.branch || "main";
      const parent = fixture.refs.get(branch);
      if (!parent) return answer({}, 404);
      const files = structuredClone(readFiles(branch));
      const current = Object.hasOwn(files, filePath) ? blobSha(files[filePath]) : null;
      if ((body.sha || null) !== current) return answer({}, 409);
      if (method === "DELETE") delete files[filePath];
      else files[filePath] = filePath.startsWith("assets/") ? Buffer.from(body.content, "base64") :
        Buffer.from(body.content, "base64").toString();
      if (method !== "DELETE") fixture.blobs.set(blobSha(files[filePath]), files[filePath]);
      const sha = recordCommit(files, parent, body.message);
      fixture.refs.set(branch, sha);
      if (branch === "main") fixture.head = sha;
      return answer({content: method === "DELETE" ? null : {sha: blobSha(files[filePath])}, commit: {sha}}, 201);
    }
    if (path.startsWith("/git/trees/") && method === "GET") {
      const reference = path.slice("/git/trees/".length);
      const files = fixture.trees.get(reference) || readFiles(reference);
      if (!files) return answer({}, 404);
      return answer({sha: reference, truncated: false, tree: Object.entries(files).map(([file, content]) => ({
        path: file, type: "blob", mode: "100644", sha: blobSha(content), size: Buffer.byteLength(content),
      }))});
    }
    if (path.startsWith("/git/commits/") && method === "GET") {
      const sha = resolve(path.slice("/git/commits/".length));
      if (!fixture.snapshots.has(sha)) return answer({}, 404);
      const meta = fixture.metadata.get(sha);
      return answer({sha, tree: {sha: "tree-" + sha}, parents: meta.parent ? [{sha: meta.parent}] : [],
        message: meta.message, author: {date: meta.date}});
    }
    if (path === "/commits" && method === "GET") {
      const commits = [];
      let sha = resolve(parsed.searchParams.get("sha") || "main");
      const prefix = parsed.searchParams.get("path");
      while (sha) {
        const meta = fixture.metadata.get(sha);
        if (!meta) break;
        if (!prefix || meta.paths.some(path => path === prefix || path.startsWith(prefix.replace(/\/$/, "") + "/"))) {
          commits.push({sha, commit: {message: meta.message, author: {date: meta.date}, committer: {date: meta.date}}});
        }
        sha = meta.parent;
      }
      const page = Number(parsed.searchParams.get("page") || 1);
      const size = Number(parsed.searchParams.get("per_page") || 20);
      return answer(commits.slice((page - 1) * size, page * size));
    }
    if (path === "/git/blobs" && method === "POST") {
      const raw = body.encoding === "base64" ? Buffer.from(body.content, "base64").toString() : body.content;
      const sha = blobSha(raw);
      fixture.blobs.set(sha, raw);
      return answer({sha}, 201);
    }
    if (path === "/git/trees" && method === "POST") {
      const files = structuredClone(fixture.trees.get(body.base_tree));
      assert(files, "Tree writes must use an existing base tree");
      for (const entry of body.tree) {
        if (entry.sha === null) delete files[entry.path];
        else files[entry.path] = entry.content ?? fixture.blobs.get(entry.sha);
        assert(entry.sha === null || typeof files[entry.path] === "string" || ArrayBuffer.isView(files[entry.path]),
          "Tree entries need known blobs or inline content");
      }
      const sha = "tree-" + ++fixture.sequence;
      fixture.trees.set(sha, files);
      return answer({sha}, 201);
    }
    if (path === "/git/commits" && method === "POST") {
      return answer({sha: recordCommit(fixture.trees.get(body.tree), body.parents[0], body.message)}, 201);
    }
    if (path.startsWith("/git/refs/heads/") && method === "PATCH") {
      const branch = path.slice("/git/refs/heads/".length);
      assert.equal(body.force, false);
      if (fixture.race && branch === "main") externalEdit("content/zh/home.json", legacySource.home.zh);
      if (fixture.metadata.get(body.sha)?.parent !== fixture.refs.get(branch)) return answer({}, 422);
      fixture.refs.set(branch, body.sha);
      if (branch === "main") { fixture.head = body.sha; fixture.updates.push(body.sha); }
      return answer({object: {sha: body.sha}});
    }
    throw new Error("Unexpected GitHub request " + method + " " + path);
  };
  let cookie = "";
  async function request(path, {data, method = data ? "POST" : "GET", csrf = origin, session = true, headers = {}} = {}) {
    if (session && cookie) headers.Cookie = cookie;
    if (data) { headers.Origin = csrf; headers["Content-Type"] = "application/json"; }
    return worker.fetch(new Request(origin + path, {
      method, headers, body: data ? JSON.stringify(data) : undefined,
    }), env);
  }
  async function login() {
    const result = await worker.fetch(new Request(origin + "/admin/login", {
      method: "POST", headers: {Origin: origin, "Content-Type": "application/x-www-form-urlencoded"},
      body: "password=" + encodeURIComponent(env.ADMIN_PASSWORD),
    }), env);
    assert.equal(result.status, 303);
    const header = result.headers.get("Set-Cookie");
    for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) assert(header.includes(flag));
    cookie = header.split(";")[0];
    assert(!(await result.text()).includes(env.GITHUB_TOKEN));
  }
  return {fixture, env, request, login, stored, mainFiles, externalEdit, putStored,
    restore: () => {globalThis.fetch = previousFetch;}};
}
