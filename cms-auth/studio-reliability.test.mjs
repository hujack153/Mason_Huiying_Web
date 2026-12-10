import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto, randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {writePrivate} from "./repository.js";
import {setup, initialHead} from "./test-fixture.mjs";

const state = async app => (await app.request("/admin/api/state")).json();
async function save(app, current, data) {
  const result = await app.request("/admin/api/save", {data: {
    data, baseline: current.baseline, revision: current.revision,
  }});
  assert.equal(result.status, 200, await result.clone().text());
  return {...current, revision: (await result.json()).revision};
}
async function publish(app, current, data, sections) {
  return app.request("/admin/api/publish", {data: {
    data, baseline: current.baseline, revision: current.revision, sections,
  }});
}

test("publishing homepage changes preserves an unrelated incomplete product draft", async () => {
  const app = setup();
  try {
    await app.login();
    let current = await state(app);
    const data = structuredClone(current.source);
    data.home.zh.h1 = "首頁錯字已修正";
    for (const lang of ["zh", "en"]) data.waterproofing[lang].series.push({
      id: "unfinished", name: lang === "zh" ? "待補英文產品" : "",
      tagline: "", desc: "", use: "", feat: [], spec: [],
    });
    current = await save(app, current, data);
    assert.equal((await app.request("/admin/api/check", {data: {data, sections: ["home"]}})).status, 200);
    assert.equal((await app.request("/admin/api/check", {data: {data, sections: ["waterproofing"]}})).status, 400);
    const result = await publish(app, current, data, ["home"]);
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal(JSON.parse(app.mainFiles()["content/zh/home.json"]).h1, data.home.zh.h1);
    assert(!JSON.parse(app.mainFiles()["content/en/waterproofing.json"]).series.some(item => item.id === "unfinished"));
    const after = await state(app);
    assert.equal(after.draft.data.waterproofing.zh.series.at(-1).id, "unfinished");
    assert.equal(after.draft.data.home.zh.h1, after.source.home.zh.h1);
    assert.equal(after.draft.baseline, after.baseline);
  } finally { app.restore(); }
});

test("finished drafts stay finished after a later main edit", async () => {
  const app = setup();
  try {
    await app.login();
    let current = await state(app);
    const data = structuredClone(current.source);
    data.home.zh.h1 = "已發布標題";
    current = await save(app, current, data);
    assert.equal((await publish(app, current, data, ["home"])).status, 200);
    assert.equal((await state(app)).draft, null);
    app.externalEdit("content/zh/home.json", {h1: "其他管理者後來的版本", lead: data.home.zh.lead});
    const after = await state(app);
    assert.equal(after.source.home.zh.h1, "其他管理者後來的版本");
    assert.equal(after.draft, null, "An already completed draft must not resurface as a stale draft");
  } finally { app.restore(); }
});

test("publication cleanup preserves a draft saved concurrently by another editor", async () => {
  const app = setup();
  try {
    await app.login();
    let current = await state(app);
    const data = structuredClone(current.source);
    data.home.zh.h1 = "本次發布";
    current = await save(app, current, data);
    let concurrentSaved = false;
    app.fixture.onWrite = async ({path, method}) => {
      if (concurrentSaved || path !== "/git/refs/heads/main" || method !== "PATCH") return;
      concurrentSaved = true;
      const concurrent = structuredClone(data);
      concurrent.home.zh.lead = "另一個視窗的新輸入";
      const result = await app.request("/admin/api/save", {data: {
        data: concurrent, baseline: current.baseline, revision: current.revision,
      }});
      assert.equal(result.status, 200, await result.clone().text());
    };
    const published = await publish(app, current, data, ["home"]);
    assert.equal(published.status, 200, await published.clone().text());
    assert(concurrentSaved);
    assert.equal((await state(app)).draft.data.home.zh.lead, "另一個視窗的新輸入");
  } finally { app.restore(); }
});

test("history restore stages a draft without changing the published site", async () => {
  const app = setup();
  try {
    await app.login();
    let current = await state(app);
    const data = structuredClone(current.source);
    data.home.zh.h1 = "新版本";
    current = await save(app, current, data);
    assert.equal((await publish(app, current, data, ["home"])).status, 200);
    const publishedHead = app.fixture.head;
    const history = await (await app.request("/admin/api/history")).json();
    assert(history.versions.some(version => version.sha === initialHead));
    current = await state(app);
    const result = await app.request("/admin/api/restore", {data: {
      commit: initialHead, baseline: current.baseline, revision: current.revision,
    }});
    assert.equal(result.status, 200, await result.clone().text());
    const restored = await result.json();
    assert.equal(restored.draft.data.home.zh.h1, JSON.parse(app.fixture.snapshots.get(initialHead)["content/zh/home.json"]).h1);
    assert.equal(restored.source.home.zh.h1, "新版本");
    assert.equal(app.fixture.head, publishedHead);
  } finally { app.restore(); }
});

test("explicit reconciliation rebases only the user-confirmed content onto the current source", async () => {
  const app = setup();
  try {
    await app.login();
    let current = await state(app);
    const draft = structuredClone(current.source);
    draft.home.zh.h1 = "我的修改";
    current = await save(app, current, draft);
    app.externalEdit("content/en/home.json", {h1: "Other editor", lead: current.source.home.en.lead});
    const latest = await state(app);
    const merged = structuredClone(latest.source);
    merged.home.zh.h1 = draft.home.zh.h1;
    const result = await app.request("/admin/api/reconcile", {data: {
      data: merged, baseline: latest.baseline, revision: latest.revision,
    }});
    assert.equal(result.status, 200, await result.clone().text());
    const after = await state(app);
    assert.equal(after.draft.data.home.zh.h1, "我的修改");
    assert.equal(after.draft.data.home.en.h1, "Other editor");
    assert.equal(after.draft.baseline, after.baseline);
  } finally { app.restore(); }
});

test("stable storage key keeps drafts readable across password and GitHub-token rotation", async () => {
  const app = setup();
  try {
    await app.login();
    const current = await state(app);
    const data = structuredClone(current.source);
    data.home.zh.h1 = "更新憑證後仍保留";
    await save(app, current, data);
    assert.equal(app.stored().version, 2);
    assert(!JSON.stringify(app.stored()).includes(data.home.zh.h1));
    app.env.ADMIN_PASSWORD = "new-login-password";
    app.env.GITHUB_TOKEN = "new-github-token";
    await app.login();
    const after = await state(app);
    assert.equal(after.draft.data.home.zh.h1, data.home.zh.h1);
    assert(!after.draft.unreadable);
  } finally { app.restore(); }
});

test("legacy encrypted drafts can be read and migrated to the independent storage key", async () => {
  const app = setup();
  try {
    await app.login();
    const current = await state(app);
    const data = structuredClone(current.source);
    data.home.zh.h1 = "舊版加密草稿";
    const material = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(
      "huiying-draft-v1:" + app.env.GITHUB_TOKEN + ":" + app.env.ADMIN_PASSWORD));
    const key = await webcrypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt"]);
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const encrypted = await webcrypto.subtle.encrypt({name: "AES-GCM", iv}, key,
      new TextEncoder().encode(JSON.stringify({data, baseline: current.baseline, saved_at: new Date().toISOString()})));
    app.putStored({version: 1, iv: Buffer.from(iv).toString("base64"), encrypted: Buffer.from(encrypted).toString("base64")});
    const legacy = await state(app);
    assert.equal(legacy.draft.data.home.zh.h1, data.home.zh.h1);
    await save(app, legacy, data);
    assert.equal(app.stored().version, 2);
    assert.equal((await state(app)).draft.data.home.zh.h1, data.home.zh.h1);
  } finally { app.restore(); }
});

test("public inquiry submissions are persisted once and protected from anonymous reads", async () => {
  const app = setup();
  try {
    const inquiry = {
      requestId: "f144a44b-53d1-4f5d-a7b9-21ab7fe1b31a",
      company: "測試營造", person: "測試聯絡人", phone: "02-1234-5678",
      email: "visitor@example.test", topic: "防水材料", detail: "屋頂約一百平方公尺，請提供材料建議。",
      website: "", lang: "zh",
    };
    const result = await app.request("/api/inquiries", {data: inquiry, session: false});
    assert.equal(result.status, 201, await result.clone().text());
    const first = await result.json();
    assert(first.receipt);
    assert.equal(app.fixture.head, initialHead, "Inquiries must not publish or trigger content changes");
    const writes = app.fixture.writes.length;
    const retry = await app.request("/api/inquiries", {data: inquiry, session: false});
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).receipt, first.receipt);
    assert.equal(app.fixture.writes.length, writes, "A retry must not store a duplicate inquiry");
    assert.equal((await app.request("/api/inquiries", {data: {...inquiry, detail: "Different content"}, session: false})).status, 409);
    assert.equal((await app.request("/admin/api/inquiries", {session: false})).status, 401);
    await app.login();
    const list = await (await app.request("/admin/api/inquiries")).json();
    assert.equal(list.inquiries.length, 1);
    assert.equal(list.inquiries[0].email, inquiry.email);
    const persisted = app.fixture.writes.filter(write => write.path.startsWith("/contents/")).map(write =>
      Buffer.from(write.body.content || "", "base64").toString()).join("\n");
    assert(!persisted.includes(inquiry.email), "Stored visitor data must be encrypted");
    const invalid = await app.request("/api/inquiries", {data: {...inquiry, requestId: "another", email: "invalid"}, session: false});
    assert(invalid.status >= 400);
  } finally { app.restore(); }
});

test("uploads reject paths and non-image content before making repository changes", async () => {
  const app = setup();
  try {
    await app.login();
    for (const data of [
      {name: "../worker.js", type: "image/png", content: Buffer.from("not image").toString("base64")},
      {name: "picture.svg", type: "image/svg+xml", content: Buffer.from("<svg onload='alert(1)'></svg>").toString("base64")},
      {name: "picture.png", type: "image/png", content: Buffer.from("<script>alert(1)</script>").toString("base64")},
    ]) {
      const result = await app.request("/admin/api/upload", {data});
      assert(result.status >= 400, "Invalid image upload should be rejected");
    }
    assert.equal(app.fixture.writes.length, 0);
  } finally { app.restore(); }
});

test("a real image upload is staged, privately previewed and copied by a media publication", async () => {
  const app = setup();
  try {
    await app.login();
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJXcAAAAASUVORK5CYII=", "base64");
    const uploaded = await app.request("/admin/api/upload", {data: {
      name: "新首頁照片.png", type: "image/png", content: bytes.toString("base64"),
    }});
    assert.equal(uploaded.status, 200, await uploaded.clone().text());
    const image = await uploaded.json();
    assert.match(image.path, /^\/assets\/img\/uploads\/[a-f0-9]{32}\.png$/);
    assert.equal(app.fixture.head, initialHead);
    assert(!Object.hasOwn(app.mainFiles(), image.path.slice(1)));
    const preview = await app.request(image.preview);
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("Content-Type"), "image/png");
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes);
    let current = await state(app);
    const data = structuredClone(current.source);
    for (const lang of ["zh", "en"]) data.media.home[lang] = {hero: image.path, alt: "更新後的首頁照片"};
    current = await save(app, current, data);
    const result = await publish(app, current, data, ["media"]);
    assert.equal(result.status, 200, await result.clone().text());
    assert.deepEqual(Buffer.from(app.mainFiles()[image.path.slice(1)]), bytes);
    assert.equal(JSON.parse(app.mainFiles()["content/site-media.json"]).home.en.hero, image.path);
  } finally { app.restore(); }
});

test("concurrent inquiry submissions preserve both independent records", async () => {
  const app = setup();
  try {
    const makeInquiry = (requestId, person) => ({
      requestId, company: "測試營造", person, phone: "02-1234-5678", email: "",
      topic: "防水材料", detail: "請提供材料建議", website: "", lang: "zh",
    });
    const first = makeInquiry("020ec268-01c6-4610-b4e1-6202858d8203", "第一位客戶");
    const second = makeInquiry("ab52d2dc-a3ea-429b-889d-07d2b8a5af4a", "第二位客戶");
    let injected = false;
    app.fixture.onWrite = async ({path, method}) => {
      if (injected || path !== "/contents/.cms/inquiries/" + first.requestId + ".json" || method !== "PUT") return;
      injected = true;
      const result = await app.request("/api/inquiries", {data: second, session: false});
      assert.equal(result.status, 201, await result.clone().text());
    };
    const result = await app.request("/api/inquiries", {data: first, session: false});
    assert.equal(result.status, 201, await result.clone().text());
    assert(injected);
    await app.login();
    const list = await (await app.request("/admin/api/inquiries")).json();
    assert.deepEqual(new Set(list.inquiries.map(item => item.person)), new Set(["第一位客戶", "第二位客戶"]));
  } finally { app.restore(); }
});

test("a simultaneous retry of the same inquiry stores one record and returns one receipt", async () => {
  const app = setup();
  try {
    const inquiry = {
      requestId: randomUUID(), company: "測試營造", person: "同一位客戶", phone: "02-1234-5678",
      email: "", topic: "防水材料", detail: "", website: "", lang: "zh",
    };
    let innerReceipt;
    let injected = false;
    app.fixture.onWrite = async ({path, method}) => {
      if (injected || path !== "/contents/.cms/inquiries/" + inquiry.requestId + ".json" || method !== "PUT") return;
      injected = true;
      const inner = await app.request("/api/inquiries", {data: inquiry, session: false});
      assert.equal(inner.status, 201);
      innerReceipt = (await inner.json()).receipt;
    };
    const result = await app.request("/api/inquiries", {data: inquiry, session: false});
    assert.equal(result.status, 200);
    assert.equal((await result.json()).receipt, innerReceipt);
    await app.login();
    assert.equal((await (await app.request("/admin/api/inquiries")).json()).inquiries.length, 1);
  } finally { app.restore(); }
});

test("the inquiry inbox paginates older records without a fixed acceptance ceiling", async () => {
  const app = setup();
  try {
    const ids = [];
    for (let index = 0; index < 23; index++) {
      const requestId = randomUUID();
      ids.push(requestId);
      const result = await app.request("/api/inquiries", {session: false, data: {
        requestId, company: "測試營造", person: "客戶 " + index, phone: "02-1234-5678",
        email: "", topic: "防水材料", detail: "", website: "", lang: "zh",
      }});
      assert.equal(result.status, 201, await result.clone().text());
    }
    await app.login();
    const first = await (await app.request("/admin/api/inquiries?page=1")).json();
    assert.equal(first.page, 1);
    assert.equal(first.inquiries.length, 20);
    assert.equal(first.hasMore, true);
    const second = await (await app.request("/admin/api/inquiries?page=2")).json();
    assert.equal(second.page, 2);
    assert.equal(second.inquiries.length, 3);
    assert.equal(second.hasMore, false);
    assert.deepEqual(new Set([...first.inquiries, ...second.inquiries].map(item => item.requestId)), new Set(ids));
  } finally { app.restore(); }
});

test("unsafe link schemes and unsupported product/page identities cannot enter saved drafts", async () => {
  const app = setup();
  try {
    await app.login();
    const current = await state(app);
    const variants = [
      data => { data.solutions.zh[0].sections[0].link = {text: "連結", href: "java\tscript:alert(1)"}; },
      data => { data.solutions.zh[0].slug = "unsupported-page"; },
      data => { data.epoxy.zh.series[1].id = data.epoxy.zh.series[0].id; },
    ];
    for (const alter of variants) {
      const data = structuredClone(current.source);
      alter(data);
      const result = await app.request("/admin/api/save", {data: {
        data, baseline: current.baseline, revision: current.revision,
      }});
      assert.equal(result.status, 400, await result.clone().text());
    }
    assert.equal(app.fixture.writes.length, 0);
  } finally { app.restore(); }
});

test("oversized encrypted records are rejected before branch creation or file writes", async () => {
  const app = setup();
  try {
    await assert.rejects(
      writePrivate(app.env, "cms/studio", ".cms/studio-draft.json", {text: "x".repeat(720000)},
        null, initialHead, "Oversized test record"),
      error => error.status === 400 && error.message.includes("太大"),
    );
    assert.equal(app.fixture.writes.length, 0);
  } finally { app.restore(); }
});

test("inquiry origin, honeypot and field validation reject invalid requests without persisting them", async () => {
  const app = setup();
  try {
    const inquiry = {
      requestId: "020ec268-01c6-4610-b4e1-6202858d8203", company: "測試營造", person: "測試客戶",
      phone: "02-1234-5678", email: "", topic: "防水材料", detail: "", website: "", lang: "zh",
    };
    assert.equal((await app.request("/api/inquiries", {data: inquiry, session: false, csrf: "https://other.example"})).status, 403);
    for (const invalid of [{...inquiry, website: "spam"}, {...inquiry, phone: "12"}, {...inquiry, person: ""}]) {
      assert.equal((await app.request("/api/inquiries", {data: invalid, session: false})).status, 400);
    }
    assert.equal(app.fixture.writes.length, 0);
  } finally { app.restore(); }
});

test("public inquiry availability reports only readiness without exposing configuration or contacting GitHub", async () => {
  const app = setup();
  try {
    const token = app.env.GITHUB_TOKEN;
    const storageKey = app.env.STUDIO_ENCRYPTION_KEY;
    let githubCalls = 0;
    globalThis.fetch = async () => {
      githubCalls++;
      throw new Error("Availability checks must not contact GitHub");
    };
    for (const configuration of [
      {token, storageKey, available: true},
      {token: undefined, storageKey, available: false},
      {token, storageKey: undefined, available: false},
      {token, storageKey: "too-short", available: false},
    ]) {
      app.env.GITHUB_TOKEN = configuration.token;
      app.env.STUDIO_ENCRYPTION_KEY = configuration.storageKey;
      const result = await app.request("/api/inquiries", {session: false});
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("Cache-Control"), "no-store");
      const body = await result.text();
      assert.deepEqual(JSON.parse(body), {available: configuration.available});
      for (const secret of [token, storageKey, app.env.ADMIN_PASSWORD]) assert(!body.includes(secret));
    }
    assert.equal(githubCalls, 0);
    assert.equal(app.fixture.writes.length, 0);
  } finally { app.restore(); }
});

test("the contact form offers email fallback and keeps submit disabled when online enquiries are unavailable", async () => {
  const elements = new Map();
  for (const id of ["enq", "enqSubmit", "enqStatus", "enqGmail", "enqMail", "enqCopy", "enqCopyStatus"]) {
    elements.set(id, {disabled: false, textContent: "", listeners: {}, classList: {toggle() {}},
      addEventListener(type, listener) { this.listeners[type] = listener; }});
  }
  const form = elements.get("enq");
  form.dataset = {lang: "zh", recipient: "company@example.test"};
  form.reportValidity = () => true;
  const fallback = {open: false};
  const calls = [];
  const source = await readFile(new URL("../assets/js/contact.js", import.meta.url), "utf8");
  vm.runInNewContext(source, {
    document: {getElementById: id => elements.get(id), querySelector: selector => {
      assert.equal(selector, ".email-options");
      return fallback;
    }},
    fetch: async (url, options) => {
      calls.push({url, options});
      return {json: async () => ({available: false})};
    },
  });
  await new Promise(setImmediate);
  assert.equal(elements.get("enqSubmit").disabled, true);
  assert.equal(fallback.open, true);
  assert(elements.get("enqStatus").textContent.includes("尚未開放"));
  assert(elements.get("enqStatus").textContent.includes("郵件"));
  form.listeners.input();
  form.listeners.change();
  await form.listeners.submit({preventDefault() {}});
  assert.equal(elements.get("enqSubmit").disabled, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/inquiries");
  assert.equal(calls[0].options, undefined, "Unavailable forms must not attempt a POST");
});
