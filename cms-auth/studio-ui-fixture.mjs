import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import {webcrypto} from "node:crypto";
import {fingerprint} from "./repository.js";
import {sourceFromFiles} from "./content-model.js";
import {initialContentFiles} from "./test-fixture.mjs";
import schemas from "./content-schema.json" with {type: "json"};

class Element {
  constructor(tag = "div") {
    this.tag = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.attributes = {};
    this._value = ""; this.hidden = false; this.checked = false; this._className = "";
    this.classList = {toggle: (name, on) => { const list = new Set(this._className.split(/\s+/).filter(Boolean)); if (on ?? !list.has(name)) list.add(name); else list.delete(name); this._className = [...list].join(" "); }, add: name => { this.classList.toggle(name, true); }, remove: name => { this.classList.toggle(name, false); }, contains: name => this._className.split(/\s+/).includes(name)};
    this.contentDocument = {querySelectorAll: () => [], querySelector: () => null};
  }
  get value() { return this._value; }
  set value(value) { this._value = String(value); if (this.tag === "select" && !this.children.some(option => option.value === this._value)) this._value = ""; }
  get className() { return this._className; }
  set className(value) { this._className = String(value); }
  get textContent() { return this.children.map(child => child instanceof Element ? child.textContent : String(child)).join(""); }
  set textContent(value) { this.children = value === "" ? [] : [String(value)]; }
  get options() { return this.children.filter(child => child instanceof Element && child.tag === "option"); }
  get tagName() { return this.tag.toUpperCase(); }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  append(...children) { for (const child of children) { if (child instanceof Element) { child.parentElement = this; child.ownerDocument = this.ownerDocument; } this.children.push(child); } if (this.tag === "select" && !this.options.some(option => option.value === this._value)) this._value = this.options[0]?.value || ""; }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { this.children = []; if (this.tag === "select") this._value = ""; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  closest(selector) { for (let element = this; element; element = element.parentElement) if (element.matches(selector)) return element; return null; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  insertRow() { const row = new Element("tr"); this.append(row); return row; }
  insertCell() { const cell = new Element("td"); this.append(cell); return cell; }
  matches(selector) {
    if (selector.includes(",")) return selector.split(",").some(part => this.matches(part.trim()));
    const tag = selector.match(/^[a-z]+/)?.[0];
    if (tag && tag !== this.tag) return false;
    const className = selector.match(/\.([a-z-]+)/)?.[1];
    if (className && !this.classList.contains(className)) return false;
    if (selector.startsWith("#") && this.id !== selector.slice(1)) return false;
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
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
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
  for (const match of html.matchAll(/<([a-z0-9-]+)\b([^>]*?)\bid="([^"]+)"([^>]*)>/g)) {
    const element = new Element(match[1]);
    element.id = match[3];
    element.hidden = /\bhidden\b/.test(match[2] + match[4]);
    elements.set(match[3], element);
  }
  for (const match of html.matchAll(/<select\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    for (const option of match[2].matchAll(/<option\b[^>]*\bvalue="([^"]*)"[^>]*>([\s\S]*?)<\/option>/g)) {
      const item = new Element("option"); item.value = option[1]; item.textContent = option[2]; elements.get(match[1]).append(item);
    }
  }
  for (const id of ["page-language", "product-language", "catalog-language", "content-language"]) {
    if (elements.has(id)) elements.get(id).value = "zh";
  }
  elements.get("home-field").value = "h1";
  elements.get("product-filter").value = "all";
  if (elements.has("content-section")) elements.get("content-section").value = "stone";
  const original = sourceFromFiles(Object.fromEntries(Object.entries(initialContentFiles).map(([path, text]) => [path, JSON.parse(text)])));
  const current = {source: original, baseline: await fingerprint(original), revision: null, draft: null, references: {}, schemas};
  const stored = new Map();
  const calls = [];
  const gates = {discard: null, state: null};
  const failures = {}, responses = {};
  const document = {
    getElementById(id) {
      if (elements.has(id)) return elements.get(id);
      const dynamic = [...elements.values()].flatMap(element => element.querySelectorAll("*")).find(element => element.id === id);
      assert(dynamic, "Missing element " + id);
      return dynamic;
    },
    createElement: tag => new Element(tag),
    querySelectorAll: selector => [...new Set([...elements.values(), ...[...elements.values()].flatMap(element => element.querySelectorAll("*"))])].filter(element => element.matches(selector)),
  };
  for (const element of elements.values()) element.ownerDocument = document;
  document.createElement = tag => { const element = new Element(tag); element.ownerDocument = document; return element; };
  const context = vm.createContext({
    document, window: {addEventListener() {}}, console, structuredClone, crypto: webcrypto,
    location: {pathname: "/admin/", href: "https://huiyingmaterials.com/admin/", origin: "https://huiyingmaterials.com"},
    localStorage: {
      setItem: (key, value) => stored.set(key, value), getItem: key => stored.get(key),
      removeItem: key => stored.delete(key),
    },
    setTimeout: () => 1, clearTimeout() {}, confirm: () => true, Date,
    fetch: async (url, options) => {
      calls.push({url, body: options?.body ? JSON.parse(options.body) : null});
      assert(url.startsWith("/admin/api/"));
      const parsed = new URL(url, "https://huiyingmaterials.com");
      const action = parsed.pathname.split("/").at(-1);
      const body = calls.at(-1).body;
      if (failures[action]) { const failure = failures[action]; delete failures[action]; return {ok: false, status: failure.status || 503, json: async () => ({error: failure.message || "連線中斷"})}; }
      if (gates[action]) {
        const gate = gates[action];
        gates[action] = null;
        await gate.promise;
      }
      let value = {};
      if (responses[action]) value = typeof responses[action] === "function" ? responses[action](parsed.searchParams, body) : structuredClone(responses[action]);
      else if (action === "state") value = structuredClone(current);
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
  return {elements, original, current, stored, calls, gates, failures, responses, run};
}
