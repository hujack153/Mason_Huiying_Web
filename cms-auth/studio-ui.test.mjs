import test from "node:test";
import assert from "node:assert/strict";
import {setupUI, deferred} from "./studio-ui-fixture.mjs";
import {fingerprint} from "./repository.js";

test("online workbench saves, reviews, publishes and verifies the deployed version", async () => {
  const app = await setupUI();
  const {elements, run} = app;
  assert.equal(elements.get("export").textContent, "確認發布到網站");
  run('remember(); data.home.zh.h1 = "新的首頁標題"; markChanged();');
  await run("saveDraft()");
  assert.equal(run("dirty"), false);
  await elements.get("review").listeners.click();
  assert.equal(elements.get("review-dialog").open, true);
  assert.equal(elements.get("export").disabled, false);
  await elements.get("export").listeners.click();
  await new Promise(setImmediate);
  assert.equal(app.current.source.home.zh.h1, "新的首頁標題");
  assert.equal(run("saveBlocked"), false);
  assert.equal(elements.get("review-dialog").open, false);
  assert(elements.get("deployment-status").children.includes("網站已更新。"));
  assert(elements.get("status").textContent.includes("已上線"), "The main status must agree with the completed deployment");
  assert.equal(app.stored.size, 0);
  assert(!app.calls.some(call => call.url.endsWith("/export")));
});

test("reset protects the editing surface and ignores input until its response arrives", async () => {
  const app = await setupUI();
  const {elements, run} = app;
  run('data.home.zh.h1 = "待捨棄草稿"; markChanged();');
  await run("saveDraft()");
  const pending = deferred();
  app.gates.discard = pending;
  elements.get("reset").listeners.click();
  assert.equal(elements.get("editing-surface").inert, true);
  const input = elements.get("home-text");
  input.value = "等待期間的新文字";
  input.listeners.input({target: input});
  assert.equal(run("data.home.zh.h1"), "待捨棄草稿", "Busy inputs must not create hidden unsaved edits");
  pending.resolve();
  await new Promise(setImmediate);
  assert.equal(elements.get("editing-surface").inert, false);
  assert.equal(run("data.home.zh.h1"), app.original.home.zh.h1);
  assert.equal(run("dirty"), false);
});

test("publication refresh protects inputs after the confirmation dialog has closed", async () => {
  const app = await setupUI();
  const {elements, run} = app;
  run('data.home.zh.h1 = "這次要發布"; markChanged();');
  await run("saveDraft()");
  await elements.get("review").listeners.click();
  const pending = deferred();
  app.gates.state = pending;
  const publication = elements.get("export").listeners.click();
  for (let attempt = 0; app.gates.state && attempt < 100; attempt++) await new Promise(setImmediate);
  assert.equal(app.gates.state, null, "Publication should have reached its state refresh");
  assert.equal(elements.get("review-dialog").open, false);
  assert.equal(elements.get("editing-surface").inert, true);
  const input = elements.get("home-text");
  input.value = "發布後載入期間的新文字";
  input.listeners.input({target: input});
  assert.equal(run("data.home.zh.h1"), "這次要發布");
  pending.resolve();
  await publication;
  assert.equal(elements.get("editing-surface").inert, false);
  assert.equal(run("data.home.zh.h1"), "這次要發布");
});

test("blocked drafts never promise autosaving and offer a conflict resolution path", async () => {
  const {elements, run} = await setupUI();
  run('saveBlocked = true; data.home.zh.h1 = "暫存修改"; markChanged();');
  assert.equal(elements.get("save").disabled, true);
  assert(!elements.get("status").textContent.includes("將自動儲存"));
  assert(elements.get("status").textContent.includes("合併"));
  assert.equal(Boolean(elements.get("resolve").disabled), false);
});

test("stale-draft reconciliation preserves a newer main edit in another field", async () => {
  const app = await setupUI();
  app.run('data.home.zh.h1 = "我的草稿修改"; markChanged();');
  await app.run("saveDraft()");
  app.current.source.home.en.h1 = "A newer main edit";
  app.current.baseline = await fingerprint(app.current.source);
  await app.run("beginMerge()");
  assert.equal(app.run("mergeSession.conflicts.length"), 0);
  assert.equal(app.run("mergeSession.merged.home.zh.h1"), "我的草稿修改");
  assert.equal(app.run("mergeSession.merged.home.en.h1"), "A newer main edit");
  await app.run("saveMerge()");
  assert.equal(app.current.draft.data.home.en.h1, "A newer main edit");
  assert.equal(app.current.draft.data.home.zh.h1, "我的草稿修改");
  assert.equal(app.run("saveBlocked"), false);
});

test("same-field conflicts require an explicit choice before a merged draft is saved", async () => {
  const app = await setupUI();
  app.run('data.home.zh.h1 = "我的未儲存修改"; markChanged();');
  app.current.draft = {data: structuredClone(app.current.source), baseline: app.current.baseline};
  app.current.draft.data.home.zh.h1 = "另一位編輯者的修改";
  app.current.revision = "another-window";
  await app.run("beginMerge()");
  assert.equal(app.run("mergeSession.conflicts.length"), 1);
  const before = app.calls.filter(call => call.url.endsWith("/reconcile")).length;
  await app.run("saveMerge()");
  assert.equal(app.calls.filter(call => call.url.endsWith("/reconcile")).length, before);
  assert(app.elements.get("merge-error").textContent.includes("請先選擇"));
  app.run('byId("merge-choice-0").value = "mine"');
  await app.run("saveMerge()");
  assert.equal(app.current.draft.data.home.zh.h1, "我的未儲存修改");
  assert.equal(app.elements.get("merge-dialog").open, false);
});

test("different fields of the same product merge without discarding either editor's work", async () => {
  const app = await setupUI();
  app.run('data.waterproofing.zh.series[0].name = "我修改的產品名稱"; markChanged();');
  app.current.draft = {data: structuredClone(app.current.source), baseline: app.current.baseline};
  app.current.draft.data.waterproofing.zh.series[0].desc = "另一個視窗補上的產品說明";
  app.current.revision = "another-product-editor";
  await app.run("beginMerge()");
  assert.equal(app.run("mergeSession.conflicts.length"), 0);
  await app.run("saveMerge()");
  const product = app.current.draft.data.waterproofing.zh.series[0];
  assert.equal(product.name, "我修改的產品名稱");
  assert.equal(product.desc, "另一個視窗補上的產品說明");
});

test("importing a backup merges its edits onto the latest source and can be saved", async () => {
  const app = await setupUI();
  const backup = {data: structuredClone(app.original), baseData: structuredClone(app.original)};
  backup.data.home.zh.h1 = "從備份取回的文字";
  app.current.source.home.en.h1 = "Newer live text";
  app.current.baseline = await fingerprint(app.current.source);
  const file = {size: 20000, text: async () => JSON.stringify(backup)};
  await app.run("importBackup").call(null, {target: {files: [file], value: "chosen"}});
  assert.equal(app.elements.get("merge-dialog").open, true);
  assert.equal(app.run("mergeSession.conflicts.length"), 0);
  await app.run("saveMerge()");
  assert.equal(app.current.draft.data.home.zh.h1, "從備份取回的文字");
  assert.equal(app.current.draft.data.home.en.h1, "Newer live text");
});
