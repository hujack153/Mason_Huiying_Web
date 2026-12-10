import test from "node:test";
import assert from "node:assert/strict";
import {setupUI} from "./studio-ui-fixture.mjs";
import {validate} from "./content-model.js";

const plain = (app, source) => JSON.parse(app.run("JSON.stringify(" + source + ")"));

test("a new article opens the new record and can add its first structured paragraph", async () => {
  const app = await setupUI();
  app.elements.get("content-section").value = "articles";
  app.run("workspace('content')");
  const count = app.run("data.articles.zh.length");
  app.elements.get("add-content").listeners.click();
  assert.equal(app.elements.get("content-entry").value, String(count));
  assert.equal(app.elements.get("content-fields").querySelectorAll('input[type="checkbox"]').length, 1, "Article visibility has one control");
  const add = app.elements.get("content-fields").querySelectorAll("button").find(element => element.textContent.startsWith("新增"));
  assert(add, "The new article must offer the first paragraph");
  add.listeners.click();
  const paragraph = plain(app, "data.articles.zh.at(-1).sections[0]");
  assert.equal(typeof paragraph, "object");
  assert.equal(typeof paragraph.h, "string");
  assert.doesNotThrow(() => validate(plain(app, "data")));
  await app.run("saveDraft()");
  assert.equal(app.current.draft.data.articles.zh.at(-1).sections.length, 1);
});

test("empty FAQ and paired colour lists keep their structured shape when adding the first item", async () => {
  const app = await setupUI();
  app.run("data.epoxy.zh.faq = []; data.stone.zh.swatches = []; data.stone.en.swatches = []");
  const faq = app.run("structuredField(['epoxy', 'zh', 'faq'], data.epoxy.zh.faq, '常見問題')");
  faq.querySelectorAll("button").find(button => button.textContent.startsWith("新增")).listeners.click();
  assert.equal(typeof plain(app, "data.epoxy.zh.faq[0]"), "object");
  const colours = app.run("structuredField(['stone', 'zh', 'swatches'], data.stone.zh.swatches, '色卡')");
  colours.querySelectorAll("button").find(button => button.textContent.startsWith("新增")).listeners.click();
  const zh = plain(app, "data.stone.zh.swatches[0]"), en = plain(app, "data.stone.en.swatches[0]");
  assert.equal(typeof zh, "object");
  assert(zh.code);
  assert.equal(zh.code, en.code);
  assert.doesNotThrow(() => validate(plain(app, "data")));
});

test("cancelling a product after a failed save removes only that unaccepted product edit", async () => {
  const app = await setupUI();
  app.run('data.home.zh.h1 = "要保留的其他草稿"; markChanged()');
  const before = plain(app, "data.waterproofing");
  app.elements.get("add-product").listeners.click();
  app.run('product.translations.zh.name = "失敗後取消的新產品"');
  app.failures.save = {status: 503, message: "儲存服務暫時無法連線"};
  await app.elements.get("product-form").listeners.submit({preventDefault() {}});
  assert.equal(app.elements.get("product-dialog").open, true);
  assert.equal(app.run("data.waterproofing.zh.series.length"), before.zh.series.length + 1);
  app.elements.get("close-product").listeners.click({preventDefault() {}});
  assert.equal(app.elements.get("product-dialog").open, false);
  assert.deepEqual(plain(app, "data.waterproofing"), before);
  assert.equal(app.run("data.home.zh.h1"), "要保留的其他草稿");
  await app.run("saveDraft()");
  assert.equal(app.current.draft.data.waterproofing.zh.series.length, before.zh.series.length);
  assert.equal(app.current.draft.data.home.zh.h1, "要保留的其他草稿");
});

test("the owner can reach inquiry 21 through the visible next-page action", async () => {
  const app = await setupUI();
  app.responses.inquiries = query => {
    const page = Number(query.get("page") || 1);
    return {page, hasMore: page === 1, inquiries: Array.from({length: page === 1 ? 20 : 3}, (_, index) => ({
      company: "測試公司" + ((page - 1) * 20 + index + 1), person: "聯絡人", phone: "0212345678", email: "test@example.test", topic: "防水材料", detail: "測試需求", receipt: "REF-" + page + "-" + index, createdAt: "2026-12-10T00:00:00Z",
    }))};
  };
  await app.run("loadInquiries(1)");
  assert.equal(app.elements.get("inquiries-next").disabled, false);
  assert.equal(app.elements.get("inquiry-pagination").hidden, false);
  app.elements.get("inquiries-next").listeners.click();
  await new Promise(setImmediate);
  assert(app.elements.get("inquiry-list").textContent.includes("測試公司21"));
  assert.equal(app.elements.get("inquiries-next").disabled, true);
  assert.equal(app.elements.get("inquiries-prev").disabled, false);
  assert(app.calls.some(call => call.url.includes("inquiries?page=2")));
});
