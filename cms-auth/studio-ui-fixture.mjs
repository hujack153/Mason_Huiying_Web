import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import {webcrypto} from "node:crypto";
import {fingerprint} from "./repository.js";
import {sourceFromFiles} from "./content-model.js";
import {initialContentFiles} from "./test-fixture.mjs";

class Element {
  constructor(tag = "div") {
    this.tag = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.attributes = {};
    this.value = ""; this.hidden = false; this.checked = false;
    this.classList = {toggle() {}, add() {}, remove() {}};
    this.contentDocument = {querySelectorAll: () => [], querySelector: () => null};
  }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  insertRow() { const row = new Element("tr"); this.append(row); return row; }
  insertCell() { const cell = new Element("td"); this.append(cell); return cell; }
  matches(selector) {
    const tag = selector.match(/^[a-z]+/)?.[0];
    if (tag && tag !== this.tag) return false;
    if (selector.includes(":checked") && !this.checked) return false;
    const attribute = selector.match(/\[([a-z-]+)=["']?([^"'\]]+)["']?\]/);
    if (attribute && this[attribute[1]] !== attribute[2] && this.attributes[attribute[1]] !== attribute[2]) return false;
    return true;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => child instanceof Element ?
      [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)] : []);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() {}
  scrollIntoView() {}
}

export function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

export async function setupUI() {
  const html = await readFile(new URL("../_build/studio/index.html", import.meta.url), "utf8");
  const elements = new Map();
  for (const match of html.matchAll(/<([a-z-]+)\b([^>]*?)\bid="([^"]+)"([^>]*)>/g)) {
    const element = new Element(match[1]);
    element.hidden = /\bhidden\b/.test(match[2] + match[4]);
    elements.set(match[3], element);
  }
  for (const id of ["page-language", "product-language", "catalog-language", "content-language"]) {
    if (elements.has(id)) elements.get(id).value = "zh";
  }
  elements.get("home-field").value = "h1";
  elements.get("product-filter").value = "all";
  if (elements.has("content-kind")) elements.get("content-kind").value = "stone";
  const original = sourceFromFiles(Object.fromEntries(Object.entries(initialContentFiles).map(([path, text]) => [path, JSON.parse(text)])));
  const current = {source: original, baseline: await fingerprint(original), revision: null, draft: null, references: {}};
  const stored = new Map();
  const calls = [];
  const gates = {discard: null, state: null};
  const document = {
    getElementById(id) {
      if (elements.has(id)) return elements.get(id);
      const dynamic = [...elements.values()].flatMap(element => element.querySelectorAll("*")).find(element => element.id === id);
      assert(dynamic, "Missing element " + id);
      return dynamic;
    },
    createElement: tag => new Element(tag),
    querySelectorAll: selector => [...elements.values()].filter(element => element.matches(selector)),
  };
  const context = vm.createContext({
    document, window: {addEventListener() {}}, console, structuredClone, crypto: webcrypto,
    location: {pathname: "/admin/"},
    localStorage: {
      setItem: (key, value) => stored.set(key, value), getItem: key => stored.get(key),
      removeItem: key => stored.delete(key),
    },
    setTimeout: () => 1, clearTimeout() {}, confirm: () => true, Date,
    fetch: async (url, options) => {
      calls.push({url, body: options?.body ? JSON.parse(options.body) : null});
      assert(url.startsWith("/admin/api/"));
      const action = url.split("/").at(-1);
      const body = calls.at(-1).body;
      if (gates[action]) {
        const gate = gates[action];
        gates[action] = null;
        await gate.promise;
      }
      let value = {};
      if (action === "state") value = structuredClone(current);
      else if (action === "save" || action === "reconcile") {
        assert.equal(body.revision, current.revision);
        current.revision = "revision-" + calls.length;
        current.draft = {data: body.data, baseline: body.baseline, baseData: structuredClone(current.source)};
        value = action === "reconcile" ? structuredClone(current) :
          {revision: current.revision, saved_at: new Date().toISOString()};
      } else if (action === "discard") {
        current.draft = null;
        current.revision = "revision-" + calls.length;
        value = {source: structuredClone(current.source), baseline: current.baseline, revision: current.revision};
      } else if (action === "publish") {
        assert.deepEqual(body.data, current.draft.data);
        const next = structuredClone(current.source);
        for (const section of body.sections || Object.keys(body.data)) next[section] = body.data[section];
        current.source = next;
        current.baseline = await fingerprint(next);
        current.draft = null;
        value = {baseline: current.baseline, commit: "published"};
      } else if (action === "deployment") value = {baseline: current.baseline};
      else if (action === "history") value = {versions: []};
      else if (action === "inquiries") value = {inquiries: []};
      return {ok: true, json: async () => value, text: async () => "<html></html>"};
    },
  });
  const script = (await readFile(new URL("../_build/studio/studio.js", import.meta.url), "utf8")).replace(/start\(\);\s*$/, "");
  vm.runInContext(script, context);
  const run = source => vm.runInContext(source, context);
  await run("start()");
  return {elements, original, current, stored, calls, gates, run};
}
