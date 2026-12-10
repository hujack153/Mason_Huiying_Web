import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createPractice, bindPractice} from "../_build/studio/demo/demo.js";
import {setup} from "./test-fixture.mjs";

test("practice editing and selective publication stay inside independent memory snapshots", () => {
  const first = createPractice(), second = createPractice();
  const original = second.read();
  first.setTitle("這是教學中的修改");
  assert.equal(first.read().draft.title, "這是教學中的修改");
  assert.equal(first.read().published.title, original.published.title, "Draft edits must not act like publication");
  assert.equal(first.next(), true);
  first.setProduct("name", "教學產品，已修改");
  assert.equal(first.saveProduct(), true);
  first.toggleProduct();
  assert.equal(first.next(), false, "Product practice asks the user to restore visibility");
  first.toggleProduct();
  assert.equal(first.next(), true);
  first.select("product", false);
  first.viewport(true);
  assert.equal(first.read().phone, true);
  assert.equal(first.publish(), true);
  const result = first.read();
  assert.equal(result.finished, true);
  assert.equal(result.published.title, result.draft.title);
  assert.equal(result.published.product.name, original.published.product.name);
  assert.deepEqual(result.changes, ["product"], "Unselected content remains a practice draft");
  assert.deepEqual(second.read(), original, "A separate lesson must never inherit another practice draft");
  result.draft.title = "Mutating a returned snapshot";
  assert.notEqual(first.read().draft.title, result.draft.title);
});

test("the lesson can be undone, skipped and restarted without publishing", () => {
  const app = createPractice(), initial = app.read();
  assert.equal(app.next(), false);
  app.setTitle("範例標題");
  app.undo();
  assert.equal(app.read().draft.title, initial.draft.title);
  app.next(true); app.next(true); app.next(true);
  assert.equal(app.read().finished, true);
  assert.deepEqual(app.read().published, initial.published);
  assert.deepEqual(app.read().skipped, [true, true, true]);
  assert.deepEqual(createPractice().read().draft, initial.draft);
});

class LessonElement {
  constructor() { this.children = []; this.listeners = {}; this.attributes = {}; this.disabled = false; this.hidden = false; this.value = ""; this.checked = false; this.textContent = ""; this.classes = new Set(); this.classList = {toggle: (key, on) => on ? this.classes.add(key) : this.classes.delete(key)}; }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute(key, value) { this.attributes[key] = value; }
  replaceChildren(...children) { this.children = children; }
  focus() { this.focused = true; }
}

test("every interactive tutorial step runs with network and browser storage unavailable", async () => {
  const html = await readFile(new URL("../_build/studio/demo/index.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../_build/studio/demo/demo.js", import.meta.url), "utf8");
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new LessonElement()]));
  const doc = {getElementById: id => { assert(elements.has(id), id); return elements.get(id); }, createElement: () => new LessonElement()};
  const previous = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => { requests++; throw new Error("The tutorial may not use the network"); };
  try {
    const app = bindPractice(doc);
    const input = (id, value) => { const element = elements.get(id); element.value = value; element.listeners.input({target: element}); };
    const click = id => { const element = elements.get(id); assert(!element.disabled, id); element.listeners.click({target: element}); };
    input("practice-title", "我學會修改首頁了");
    assert.equal(elements.get("home-preview-title").textContent, "我學會修改首頁了");
    assert(elements.get("home-save-state").textContent.includes("尚未上線"));
    click("practice-next");
    input("practice-product-name", "教學用產品名稱");
    click("practice-product-save"); click("practice-product-toggle"); click("practice-product-toggle");
    click("practice-next"); click("practice-mobile");
    const product = elements.get("practice-publish-product"); product.checked = false;
    product.listeners.change({target: product});
    assert.equal(elements.get("practice-retained-summary").children[0].textContent, "範例產品");
    click("practice-publish");
    assert.equal(app.read().finished, true);
    assert.equal(elements.get("practice-complete").hidden, false);
    click("practice-again");
    assert.equal(app.read().finished, false);
    assert.deepEqual(app.read().changes, []);
    assert.equal(requests, 0);
    assert(html.includes("connect-src 'none'"));
    assert(html.includes("form-action 'none'"));
    assert(!/<form\b/i.test(html));
    assert(!/studio\.js|\/admin\/api\/|localStorage|sessionStorage/.test(source));
  } finally { globalThis.fetch = previous; }
});

test("demo HTML and scripts require the same authentication as the production workbench", async () => {
  const app = setup();
  try {
    for (const path of ["/admin/demo/", "/admin/demo/index.html", "/admin/demo/demo.js", "/admin/demo/demo.css"]) {
      const result = await app.request(path);
      assert.equal(result.status, 303, path);
      assert.equal(result.headers.get("Location"), "/admin/login");
    }
    await app.login();
    const before = app.fixture.writes.length;
    const page = await app.request("/admin/demo/index.html");
    assert.equal(page.status, 200);
    assert((await page.text()).includes("練習模式"));
    assert(page.headers.get("Content-Security-Policy")?.includes("connect-src 'none'"));
    const script = await app.request("/admin/demo/demo.js");
    assert.equal(script.status, 200);
    assert.equal(app.fixture.writes.length, before, "Opening the tutorial must never write a draft or repository record");
  } finally { app.restore(); }
});
