import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {webcrypto} from "node:crypto";
import vm from "node:vm";

const contactScript = await readFile(new URL("../assets/js/contact.js", import.meta.url), "utf8");
const navScript = await readFile(new URL("../assets/js/nav.js", import.meta.url), "utf8");

function element(value = "") {
  const classes = new Set();
  return {
    value, disabled: false, hidden: false, textContent: "", events: {}, children: [],
    classList: {
      contains: name => classes.has(name),
      toggle(name, enabled) {
        const next = enabled === undefined ? !classes.has(name) : enabled;
        if (next) classes.add(name); else classes.delete(name);
        return next;
      },
      remove: name => classes.delete(name),
    },
    addEventListener(type, callback) { this.events[type] = callback; },
    setAttribute(name, value) { this[name] = value; },
    replaceChildren(...children) { this.children = children; },
    focus() { this.focused = true; },
    select() { this.selected = true; },
    remove() {},
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

function contactFixture(query = "") {
  const inputs = {
    company: element("Example owner"), person: element("Alice"), phone: element("0912345678"),
    email: element("alice@example.test"), topic: element(), detail: element("Roof, 80 m2"), website: element(),
  };
  inputs.topic.options = [
    {value: "", textContent: "Choose a subject"},
    {value: "waterproofing", textContent: "Waterproofing materials"},
    {value: "stone", textContent: "Stone-effect wall coating"},
    {value: "epoxy", textContent: "Epoxy flooring"},
    {value: "sample", textContent: "Sample panel"},
    {value: "other", textContent: "Other"},
  ];
  Object.defineProperty(inputs.topic, "selectedIndex", {
    get() { return this.options.findIndex(option => option.value === this.value); },
  });
  const form = Object.assign(element(), {
    elements: inputs, dataset: {lang: "en", recipient: "sales@example.test"},
    reportValidity: () => true,
    querySelectorAll: () => Object.values(inputs),
  });
  const nodes = {enq: form};
  for (const id of ["enqSubmit", "enqStatus", "enqContext", "enqGmail", "enqMail", "enqCopy", "enqCopyStatus"]) nodes[id] = element();
  nodes.enqContext.hidden = true;
  const options = {open: false}, posts = [], timers = [], opened = [];
  const context = vm.createContext({
    URL, Uint8Array, Array, crypto: webcrypto, AbortController,
    location: {href: "https://example.test/en/contact.html" + query},
    window: {open: (...args) => opened.push(args)},
    navigator: {clipboard: {writeText: async () => { throw new Error("Clipboard blocked"); }}},
    document: {
      getElementById: id => nodes[id], querySelector: () => options,
      createElement: () => element(), body: {append() {}}, execCommand: () => false,
    },
    setTimeout(callback, delay) { const timer = {callback, delay, cleared: false}; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    fetch(path, options) {
      if (!options) return Promise.resolve({json: async () => ({available: true})});
      return new Promise((resolve, reject) => posts.push({path, options, data: JSON.parse(options.body), resolve, reject}));
    },
  });
  vm.runInContext(contactScript, context);
  return {
    inputs, form, nodes, options, posts, timers, opened,
    submit: () => form.events.submit({preventDefault() {}}),
    resolve(index, result, ok = true) { posts[index].resolve({ok, json: async () => result}); },
  };
}

test("public enquiry keeps the chosen category and editable material name, with readable submitted labels", async () => {
  const app = contactFixture("?category=epoxy&item=Factory%20floor%20%3C10%25");
  assert.equal(app.inputs.topic.value, "epoxy");
  assert.equal(app.inputs.detail.value, "Material / application: Factory floor <10%\n");
  assert.equal(app.nodes.enqContext.hidden, false);
  assert(app.nodes.enqContext.textContent.includes("Factory floor <10%"));
  app.inputs.detail.value += "Area: 80 m2";
  const pending = app.submit();
  assert.equal(app.posts[0].data.topic, "Epoxy flooring");
  assert(app.posts[0].data.detail.includes("Area: 80 m2"));
  app.resolve(0, {receipt: "TEST-RECEIPT"});
  await pending;
  assert(app.nodes.enqStatus.textContent.includes("TEST-RECEIPT"));
  assert.equal(contactFixture("?category=unrecognised").inputs.topic.value, "");
  assert.equal(contactFixture().inputs.topic.value, "");
});

test("a hanging enquiry times out, leaves email fallback usable and retries the same request without duplicates", async () => {
  const app = contactFixture("?category=stone&item=Exterior");
  await flush();
  const original = app.inputs.detail.value;
  const pending = app.submit();
  assert.equal(app.nodes.enqSubmit.disabled, true);
  assert.equal(app.nodes.enqGmail.disabled, false);
  assert.equal(app.nodes.enqMail.disabled, false);
  assert.equal(app.nodes.enqCopy.disabled, false);
  app.nodes.enqGmail.events.click();
  assert.equal(app.opened.length, 1);
  assert(decodeURIComponent(app.opened[0][0]).includes("Stone-effect wall coating"));
  const timer = app.timers.find(timer => timer.delay === 20000);
  assert(timer);
  timer.callback();
  await pending;
  assert.equal(app.posts[0].options.signal.aborted, true);
  assert.equal(app.inputs.detail.value, original);
  assert.equal(app.nodes.enqSubmit.disabled, false);
  assert.equal(app.inputs.company.disabled, false);
  assert.equal(app.options.open, true);
  assert(app.nodes.enqStatus.textContent.includes("timed out"));
  assert(app.nodes.enqStatus.textContent.includes("unconfirmed"));
  const retry = app.submit();
  assert.equal(app.posts[0].data.requestId, app.posts[1].data.requestId);
  app.resolve(1, {receipt: "TEST-RETRY"});
  await retry;
  assert.equal(app.nodes.enqSubmit.disabled, true);
  await app.submit();
  assert.equal(app.posts.length, 2);
  assert(app.timers.every(timer => timer.cleared));
});

test("failed enquiries preserve content, edits create a new request and clipboard failure offers manual copying", async () => {
  const app = contactFixture("?category=waterproofing");
  const pending = app.submit();
  app.resolve(0, {error: "Temporary error"}, false);
  await pending;
  const firstId = app.posts[0].data.requestId;
  assert.equal(app.inputs.detail.value, "Roof, 80 m2");
  assert.equal(app.options.open, true);
  app.inputs.detail.value = "Roof, 90 m2";
  app.form.events.input();
  const edited = app.submit();
  assert.notEqual(app.posts[1].data.requestId, firstId);
  app.resolve(1, {receipt: "TEST-EDITED"});
  await edited;
  await app.nodes.enqCopy.events.click();
  assert.equal(app.nodes.enqCopyStatus.children.length, 2);
  assert(app.nodes.enqCopyStatus.children[0].includes("unavailable"));
  assert(app.nodes.enqCopyStatus.children[1].value.includes("Roof, 90 m2"));
  assert.equal(app.nodes.enqCopyStatus.children[1].selected, true);
});

test("Escape closes an open navigation menu from both the toggle button and a menu link", () => {
  const button = Object.assign(element(), {textContent: "Menu"});
  const nav = element(), events = {};
  const context = vm.createContext({
    document: {
      documentElement: {lang: "en"},
      getElementById: id => ({navBtn: button, nav})[id],
      addEventListener(type, callback) { (events[type] ||= []).push(callback); },
      querySelectorAll: () => [], querySelector: () => null, createElement: () => ({}),
    },
    location: {protocol: "https:", hash: ""},
    window: {matchMedia: true, addEventListener() {}},
    matchMedia: () => ({matches: false, addEventListener() {}}),
    localStorage: {getItem: () => "en"}, sessionStorage: {getItem: () => null},
  });
  vm.runInContext(navScript, context);
  for (const target of [button, nav]) {
    button.events.click();
    assert.equal(button["aria-expanded"], "true");
    let prevented = false;
    events.keydown.forEach(callback => callback({key: "Escape", target, preventDefault() { prevented = true; }}));
    assert.equal(nav.classList.contains("open"), false);
    assert.equal(button["aria-expanded"], "false");
    assert.equal(button.textContent, "Menu");
    assert.equal(button.focused, true);
    assert.equal(prevented, true);
  }
});
