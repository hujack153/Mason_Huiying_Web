import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import {fingerprint} from "./studio.js";
import {setup, origin, legacySource, initialHead} from "./test-fixture.mjs";

test("online login protects studio, encoded paths and API without exposing credentials", async () => {
  const app = setup();
  try {
    for (const path of ["/admin/", "/%61dmin/index.html", "/admin%2fstudio.js", "//admin/index.html"]) {
      const result = await app.request(path);
      assert.equal(result.status, 303, path);
      assert.equal(result.headers.get("Location"), "/admin/login");
    }
    assert.equal((await app.request("/admin/api/state")).status, 401);
    const login = await app.request("/admin/login");
    assert.equal(login.headers.get("Referrer-Policy"), "same-origin",
      "Login form privacy policy must preserve Origin on same-origin POSTs");
    assert((await login.text()).includes('content="online-v1"'));
    const crossOriginLogin = await worker.fetch(new Request(origin + "/admin/login", {
      method: "POST", headers: {Origin: "https://evil.example", "Content-Type": "application/x-www-form-urlencoded"},
      body: "password=test-password",
    }), app.env);
    assert.equal(crossOriginLogin.status, 403);
    const opaqueOriginLogin = await worker.fetch(new Request(origin + "/admin/login", {
      method: "POST", headers: {Origin: "null", "Content-Type": "application/x-www-form-urlencoded"},
      body: "password=test-password",
    }), app.env);
    assert.equal(opaqueOriginLogin.status, 403);
    await app.login();
    const state = await (await app.request("/admin/api/state")).json();
    assert.equal(state.baseline, await fingerprint(state.source));
    assert(!JSON.stringify(state).includes(app.env.GITHUB_TOKEN));
    assert.equal((await app.request("/admin/api/save", {data: {}, csrf: "https://evil.example"})).status, 403);
    app.env.ADMIN_PASSWORD = "rotated-password";
    assert.equal((await app.request("/admin/api/state")).status, 401);
  } finally { app.restore(); }
});

test("drafts persist separately and publish all changed files atomically to main", async () => {
  const app = setup();
  try {
    await app.login();
    const state = await (await app.request("/admin/api/state")).json();
    const data = structuredClone(state.source);
    data.home.zh.h1 = "測試標題 <script>\n第二行";
    for (const lang of ["zh", "en"]) data.waterproofing[lang].series[0].archived = true;
    let payload = {data, baseline: state.baseline, revision: state.revision};
    const saved = await (await app.request("/admin/api/save", {data: payload})).json();
    assert(saved.saved_at);
    assert.equal(app.fixture.head, initialHead);
    assert.equal((await app.request("/admin/api/save", {data: payload})).status, 409);
    payload.revision = saved.revision;
    const preview = await app.request("/admin/api/preview", {data: {data, page: "home", lang: "zh"}});
    assert.equal(preview.status, 200);
    const home = await preview.text();
    assert(home.includes("測試標題 &lt;script&gt;<br>第二行"));
    assert(home.includes("6 大系列"));
    const product = await (await app.request("/admin/api/preview", {data: {data, page: "waterproofing", lang: "en"}})).text();
    assert(!product.includes('id="primer"'));
    assert(product.includes('id="compound"'));
    assert(!product.includes("__STUDIO_ROWS__"));
    const result = await app.request("/admin/api/publish", {data: payload});
    assert.equal(result.status, 200, await result.clone().text());
    const published = await result.json();
    assert.equal(published.baseline, await fingerprint(data));
    assert.deepEqual(JSON.parse(app.mainFiles()["content/zh/home.json"]), data.home.zh);
    assert.equal(app.fixture.updates.length, 1);
    assert.equal(app.fixture.writes.find(write => write.path === "/git/trees").body.tree.length, 3);
    assert.equal((await app.request("/admin/api/publish", {data: payload})).status, 200, "Publication retry is idempotent");
    assert.equal(app.fixture.updates.length, 1);
    const next = await (await app.request("/admin/api/state")).json();
    assert.equal(next.draft, null);
    assert.equal(next.baseline, published.baseline);
    const manifest = await (await app.request("/admin/api/deployment")).json();
    assert.equal(manifest.baseline, state.baseline, "Deployment status reports the built version, not Git main");
    data.home.zh.lead = "下一次修改";
    assert.equal((await app.request("/admin/api/save", {data: {data, baseline: next.baseline, revision: next.revision}})).status, 200);
  } finally { app.restore(); }
});

test("incomplete drafts are allowed; incomplete publication and concurrent main changes are rejected", async () => {
  const app = setup();
  try {
    await app.login();
    const state = await (await app.request("/admin/api/state")).json();
    const data = structuredClone(state.source);
    data.home.en.h1 = "";
    const payload = {data, baseline: state.baseline, revision: state.revision};
    payload.revision = (await (await app.request("/admin/api/save", {data: payload})).json()).revision;
    assert.equal((await app.request("/admin/api/check", {data: {data}})).status, 400);
    assert.equal((await app.request("/admin/api/publish", {data: payload})).status, 400);
    data.home.en.h1 = "Complete";
    payload.revision = (await (await app.request("/admin/api/save", {data: payload})).json()).revision;
    app.fixture.race = true;
    assert.equal((await app.request("/admin/api/publish", {data: payload})).status, 409);
    assert.notEqual(app.fixture.head, initialHead);
    assert.equal(app.fixture.updates.length, 0);
    assert(!JSON.stringify(app.stored()).includes("Complete"), "Stored drafts are encrypted");
    const stored = await (await app.request("/admin/api/state")).json();
    assert.equal(stored.draft.data.home.en.h1, "Complete");
  } finally { app.restore(); }
});

test("an unavailable storage key leaves the source usable and allows an explicit draft reset", async () => {
  const app = setup();
  try {
    await app.login();
    const state = await (await app.request("/admin/api/state")).json();
    const data = structuredClone(state.source);
    data.home.zh.h1 = "尚未發布的內容";
    const saved = await (await app.request("/admin/api/save", {data: {
      data, baseline: state.baseline, revision: state.revision,
    }})).json();
    assert(!JSON.stringify(app.stored()).includes(data.home.zh.h1));
    app.env.STUDIO_ENCRYPTION_KEY = "different-storage-key-for-regression";
    const unreadable = await (await app.request("/admin/api/state")).json();
    assert.equal(unreadable.draft.unreadable, true);
    assert.deepEqual(unreadable.source.home, legacySource.home);
    const reset = await app.request("/admin/api/discard", {data: {
      data: unreadable.source, baseline: unreadable.baseline, revision: saved.revision,
    }});
    assert.equal(reset.status, 200);
    assert.equal((await (await app.request("/admin/api/state")).json()).draft, null);
    assert.equal((await app.request("/admin/logout", {data: {}})).status, 303);
  } finally { app.restore(); }
});

test("preview rendering follows same-origin static template redirects", async () => {
  const app = setup();
  try {
    await app.login();
    const assets = app.env.ASSETS.fetch;
    app.env.ASSETS.fetch = async request => {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/admin/preview/")) {
        if (url.pathname.endsWith(".json")) return new Response(null, {
          status: 307, headers: {Location: url.pathname.slice(0, -5)},
        });
        url.pathname += ".json";
        return assets(new Request(url));
      }
      return assets(request);
    };
    const preview = await app.request("/admin/api/preview", {data: {data: legacySource, page: "home", lang: "zh"}});
    assert.equal(preview.status, 200);
    assert((await preview.text()).includes(legacySource.home.zh.h1.split("\n")[0]));
  } finally { app.restore(); }
});
