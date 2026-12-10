"use strict";

const byId = id => document.getElementById(id);
const languages = ["zh", "en"];
const labels = {h1: "首頁主標", lead: "首頁引言"};
const productFields = {name: "產品名稱", tagline: "簡短介紹", desc: "產品說明", use: "適用部位"};
const newProduct = id => ({id, name: "", tagline: "", desc: "", use: "", feat: [], spec: []});
const homeFrame = byId("home-preview");
const catalogFrame = byId("catalog-preview");
const productDialog = byId("product-dialog");
const previewRequests = new WeakMap();
let state, data, product;
let dirty = false;
let busy = false;
let savePromise = null;
let saveTimer;
let saveBlocked = false;
let reviewReady = false;
let lastTextEdit = null;
const history = [];
const languageNames = {zh: "中文", en: "英文"};
const online = /^\/admin(?:\/|$)/.test(location.pathname);
const apiRoot = online ? "/admin/api/" : "/api/";
let deploymentTimer;
let deploymentState = "";
let mergeBase;
let mergeSession;
let selectedSections = [];
let currentWorkspace = "page";
let inquiryPage = 1;
let inquiryRequest = 0;
let activePreview;
const workspaces = ["page", "catalog", "company", "media", "content", "inquiries", "history"];
const sectionLabels = {home: "首頁文字", waterproofing: "防水產品", company: "公司與聯絡資訊", media: "網站圖片", stone: "仿石塗料與色卡", epoxy: "環氧地坪", articles: "技術文章", solutions: "施作部位"};
const fieldLabels = {
  name_zh: "公司中文名稱", name_en: "公司英文名稱", tax_id: "統一編號", tel1: "主要電話", tel2: "其他電話",
  fax: "傳真", email: "聯絡信箱", postcode: "郵遞區號", address_zh: "中文地址", address_en: "英文地址",
  ld_street: "搜尋結果的街道地址", ld_district: "行政區", ld_city: "縣市", name: "名稱", title: "頁面標題",
  desc: "內容說明", kw: "搜尋關鍵字", h1: "頁面大標題", lead: "開頭介紹", intro: "導言",
  hero: "主圖", photo: "照片", img: "圖片", alt: "圖片說明", photocap: "照片說明", nav: "選單名稱",
  sections: "內容段落", h: "段落標題", p: "段落文字", list: "條列內容", table: "表格", head: "表格欄位",
  rows: "資料列", cells: "儲存格", link: "段落連結", text: "顯示文字", href: "連結網址",
  products: "塗層產品", swatches: "色卡", code: "色號", qty: "建議用量", pack: "包裝", feat: "產品特點",
  steps: "施工步驟", series: "系統", tag: "簡短介紹", tagline: "簡短介紹", use: "適用部位",
  spec: "規格", k: "規格項目", v: "規格數值", faq: "常見問題", q: "問題", a: "回答",
  series_kick: "系統區塊小標", series_h2: "系統區塊標題", series_p: "系統區塊說明",
  faq_h2: "常見問題標題", cta: "詢價說明", cta_h: "詢價區塊標題", cta_p: "詢價區塊說明",
  cta_b: "詢價按鈕文字", date: "發布日期", draft: "保留為草稿", archived: "從網站隱藏",
  tool: "施工工具", wait: "等待時間", dry: "乾燥時間", material: "材料", coat: "塗佈方式",
};
function editable() { return !!data && !busy; }

function status(message, error = false) {
  byId("status").textContent = message;
  byId("status").classList.toggle("error", error);
}

function controls() {
  const saving = busy || !!savePromise;
  byId("save").disabled = saving || !state || !dirty || saveBlocked || stale();
  byId("save").textContent = savePromise ? "儲存中…" : "立即儲存";
  byId("reset").disabled = saving || !state || (!dirty && !state.draft);
  byId("undo").disabled = saving || !history.length || saveBlocked || stale();
  byId("review").disabled = saving || !state || !data || !changes().length || saveBlocked || stale();
  byId("export").disabled = saving || !state?.draft || dirty || !reviewReady || saveBlocked || stale();
  byId("editing-surface").inert = busy;
  byId("merge-fields").inert = busy;
  byId("reset").disabled = saving || !state || (!dirty && !state.draft);
  byId("resolve").disabled = saving || !state || state.draft?.unreadable;
  if (state && data) {
    const count = changedSections().length;
    byId("draft-status").textContent = dirty ? "有修改尚未儲存 · 尚未上線" : count ? "草稿已儲存 · " + count + " 類修改尚未上線" :
      deploymentState === "pending" ? "發布已送出 · 網站更新中" : deploymentState === "unconfirmed" ? "發布已送出 · 網站更新待確認" :
      deploymentState === "updated" ? "網站已更新 · 沒有未發布修改" : online ? "與線上內容一致" : "與來源內容一致";
  }
}

function stale() {
  return !!state.draft && state.draft.baseline !== state.baseline;
}

function markChanged() {
  reviewReady = false;
  dirty = JSON.stringify(data) !== JSON.stringify(state.draft?.data || state.source);
  status(saveBlocked || stale() ? "修改暫存於畫面中。請先合併版本，完成後才能繼續儲存。" :
    dirty ? "修改中，將自動儲存…" : "所有修改已儲存。", saveBlocked || stale());
  clearTimeout(saveTimer);
  if (dirty && !saveBlocked && !stale()) {
    saveTimer = setTimeout(() => saveDraft().catch(saveError), online ? 1600 : 800);
  }
  controls();
}

function remember() {
  lastTextEdit = null;
  history.push(structuredClone(data));
  if (history.length > 30) history.shift();
}

function saveError(error) {
  if (error.conflict) {
    saveBlocked = true;
    byId("recovery").hidden = false;
  }
  status("草稿尚未儲存。" + error.message, true);
  const panel = byId("save-problem");
  panel.hidden = !error.fieldPath;
  if (error.fieldPath) panel.replaceChildren(error.message, button("前往修改", () => focusPath(error.fieldPath)));
  controls();
}

function saveDraft() {
  clearTimeout(saveTimer);
  if (savePromise) return savePromise;
  if (saveBlocked || stale()) return Promise.reject(new Error("請先處理版本更新提示。"));
  savePromise = (async () => {
    while (dirty) {
      const snapshot = structuredClone(data);
      status("正在儲存草稿…");
      const response = await request("save", {
        data: snapshot, baseline: state.baseline, revision: state.revision,
      });
      const saved = await response.json();
      state.revision = saved.revision;
      byId("save-problem").hidden = true;
      state.draft = {baseline: state.baseline, data: snapshot, baseData: state.draft?.baseData || state.source, saved_at: saved.saved_at};
      mergeBase = structuredClone(snapshot);
      dirty = JSON.stringify(data) !== JSON.stringify(snapshot);
      if (!dirty) status("草稿已自動儲存 · " + new Date(saved.saved_at).toLocaleTimeString("zh-TW", {
        hour: "2-digit", minute: "2-digit",
      }));
    }
  })().finally(() => {
    savePromise = null;
    controls();
  });
  controls();
  return savePromise;
}

async function request(action, payload) {
  const response = await fetch(apiRoot + action, payload === undefined ? {} : {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    if (online && response.status === 401) byId("login-reminder").hidden = false;
    let message = online ? "操作未完成，請確認網路連線後再試一次。" : "操作未完成，請確認工作台的啟動視窗仍開著，再試一次。";
    let problem;
    try { problem = await response.json(); message = problem.error || message; } catch {}
    const error = new Error(message);
    error.conflict = response.status === 409;
    error.fieldPath = problem?.fieldPath;
    throw error;
  }
  if (online) byId("login-reminder").hidden = true;
  return response;
}

async function loadPreview(frame, page, lang, entry) {
  const current = Symbol();
  previewRequests.set(frame, current);
  try {
    const response = await request("preview", {data, page, lang, ...(entry ? {entry} : {})});
    const html = await response.text();
    if (previewRequests.get(frame) === current) {
      frame.dataset.language = lang;
      frame.srcdoc = html;
      if (frame === byId("content-preview")) byId("preview-error").hidden = true;
    }
  } catch (error) {
    if (previewRequests.get(frame) === current) {
      status(error.message, true);
      if (frame === byId("content-preview")) {
        const panel = byId("preview-error");
        panel.replaceChildren("無法載入草稿預覽。" + error.message);
        if (error.fieldPath) panel.append(button("前往修改", () => { byId("content-preview-dialog").close(); focusPath(error.fieldPath); }));
        panel.hidden = false;
      }
    }
  }
}

function disableNavigation(frame) {
  for (const link of frame.contentDocument.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href");
    if (!href.startsWith("#")) link.removeAttribute("href");
    else link.addEventListener("click", event => {
      event.preventDefault();
      const target = frame.contentDocument.getElementById(href.slice(1));
      if (target?.tagName === "DETAILS") target.open = true;
      target?.scrollIntoView();
    });
  }
}

function setPreviewText() {
  const lang = byId("page-language").value;
  if (homeFrame.dataset.language !== lang) return;
  const copy = data.home[lang];
  for (const element of homeFrame.contentDocument.querySelectorAll("[data-edit-key]")) {
    const key = element.dataset.editKey;
    const lines = key === "h1" ? copy[key].split(/\r?\n/) : [copy[key]];
    element.replaceChildren();
    lines.forEach((line, index) => {
      if (index) element.append(homeFrame.contentDocument.createElement("br"));
      element.append(line);
    });
    element.classList.toggle("studio-selected", byId("home-field").value === key);
  }
}

function selectField(key, focus = false) {
  lastTextEdit = null;
  byId("home-field").value = key;
  byId("home-label").textContent = labels[key];
  byId("home-text").value = data.home[byId("page-language").value][key];
  byId("home-hint").textContent = key === "h1"
    ? "主標可以換行。修改會即時反映在預覽。"
    : "修改引言時，預覽會即時更新。";
  setPreviewText();
  if (focus) byId("home-text").focus();
}

homeFrame.addEventListener("load", () => {
  if (!data || !homeFrame.contentDocument.querySelector("[data-edit-key]")) return;
  disableNavigation(homeFrame);
  const doc = homeFrame.contentDocument;
  const style = doc.createElement("style");
  style.textContent = `
    [data-edit-key] { cursor: pointer; outline: 2px dashed #f5d181; outline-offset: 4px; min-height: 1em; }
    [data-edit-key]:focus, [data-edit-key].studio-selected { outline-style: solid; }
  `;
  doc.head.append(style);
  for (const element of doc.querySelectorAll("[data-edit-key]")) {
    const key = element.dataset.editKey;
    element.tabIndex = 0;
    element.setAttribute("role", "button");
    element.setAttribute("aria-label", "編輯" + labels[key]);
    element.addEventListener("click", () => selectField(key, true));
    element.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectField(key, true);
      }
    });
  }
  setPreviewText();
});
catalogFrame.addEventListener("load", () => disableNavigation(catalogFrame));

function refreshHome() {
  const lang = byId("page-language").value;
  selectField(byId("home-field").value);
  loadPreview(homeFrame, "home", lang);
}

byId("home-field").addEventListener("change", event => data && selectField(event.target.value));
byId("page-language").addEventListener("change", () => data && refreshHome());
byId("viewport").addEventListener("change", event => homeFrame.classList.toggle("mobile", event.target.value === "mobile"));
byId("home-text").addEventListener("input", event => {
  if (!editable()) return;
  const lang = byId("page-language").value;
  const key = byId("home-field").value;
  const now = Date.now();
  if (!lastTextEdit || lastTextEdit.field !== lang + key || now - lastTextEdit.at > 1200) remember();
  lastTextEdit = {field: lang + key, at: now};
  data.home[lang][key] = event.target.value;
  markChanged();
  setPreviewText();
});
byId("locate-field").addEventListener("click", () => {
  const element = homeFrame.contentDocument.querySelector('[data-edit-key="' + byId("home-field").value + '"]');
  element?.scrollIntoView({block: "center", behavior: "smooth"});
  element?.focus({preventScroll: true});
});

function products(lang) {
  return data.waterproofing[lang].series;
}

function codes() {
  return [...new Set(languages.flatMap(lang => products(lang).map(item => item.id)))];
}

function entry(code, lang) {
  return products(lang).find(item => item.id === code);
}

function button(text, action, {label, disabled = false} = {}) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.disabled = disabled;
  if (label) element.setAttribute("aria-label", label);
  element.addEventListener("click", action);
  return element;
}

function catalogChanged() {
  markChanged();
  renderProducts();
  if (!byId("catalog-preview-panel").hidden) refreshCatalog();
}

function sortProducts(order) {
  const positions = new Map(order.map((code, index) => [code, index]));
  for (const lang of languages) {
    products(lang).sort((a, b) => positions.get(a.id) - positions.get(b.id));
  }
}

function move(code, offset) {
  if (!editable()) return;
  const order = codes();
  const index = order.indexOf(code);
  const next = index + offset;
  remember();
  [order[index], order[next]] = [order[next], order[index]];
  sortProducts(order);
  catalogChanged();
  Array.from(byId("products").querySelectorAll("tr")).find(row => row.dataset.code === code)?.querySelector("button")?.focus();
}

function archiveProduct(code, archived) {
  if (!editable()) return;
  const refs = Object.hasOwn(state.references, code) ? state.references[code] : [];
  if (archived && refs.length && !confirm("有 " + refs.length + " 處內容連到這個系列，隱藏後需要請維護人員調整連結。確定從預覽隱藏？")) {
    return;
  }
  remember();
  for (const lang of languages) {
    const item = entry(code, lang);
    if (!item) continue;
    if (archived) item.archived = true;
    else delete item.archived;
  }
  catalogChanged();
  status(archived ? "已從草稿預覽隱藏，可按「恢復顯示」或「復原上一步」。" : "已恢復草稿中的顯示。");
}

function renderProducts() {
  const body = byId("products");
  const order = codes();
  const search = byId("product-search").value.trim().toLocaleLowerCase();
  const filter = byId("product-filter").value;
  let visible = 0;
  body.replaceChildren();
  order.forEach((code, index) => {
    const translations = languages.map(lang => entry(code, lang));
    const [zh, en] = translations;
    const name = zh?.name || en?.name || code;
    const missing = languages.filter((lang, i) => !translations[i] ||
      !Object.keys(productFields).every(key => translations[i][key]?.trim()));
    const archived = translations.filter(Boolean).every(item => item.archived);
    const mixed = translations.every(Boolean) && Boolean(zh.archived) !== Boolean(en.archived);
    const names = translations.map(item => item?.name || "").join(" ").toLocaleLowerCase();
    if (!names.includes(search) || (filter === "visible" && archived) ||
        (filter === "archived" && !archived) || (filter === "incomplete" && !missing.length)) return;
    visible++;
    const row = body.insertRow();
    row.dataset.code = code;
    const title = row.insertCell();
    title.dataset.label = "產品系列";
    const strong = document.createElement("strong");
    strong.textContent = name;
    const subtitle = document.createElement("div");
    subtitle.className = "muted";
    subtitle.textContent = en?.name || "英文待補";
    title.append(strong, subtitle);
    const completeness = row.insertCell();
    completeness.dataset.label = "內容完整度";
    completeness.textContent = missing.length ? "待補 " + missing.map(lang => languageNames[lang]).join("、") : "中英文已填齊";
    if (missing.length) completeness.append(button("補齊內容", () => editProduct(code, missing[0])));
    const badge = document.createElement("span");
    badge.className = archived ? "pill archived" : "pill";
    badge.textContent = mixed ? "雙語顯示設定不同" : archived ? "預覽中隱藏" : "預覽中顯示";
    const stateCell = row.insertCell();
    stateCell.dataset.label = "草稿狀態";
    stateCell.append(badge);
    const originals = languages.map(lang => state.source.waterproofing[lang].series.find(item => item.id === code));
    const changed = originals.some((item, i) => JSON.stringify(item) !== JSON.stringify(translations[i]));
    const changeLabel = document.createElement("div");
    changeLabel.className = changed ? "change-label" : "muted";
    changeLabel.textContent = originals.every(item => !item) ? "新增草稿 · 尚未上線" : changed ? "草稿已修改 · 尚未上線" : "與線上內容相同";
    stateCell.append(changeLabel);
    const actions = row.insertCell();
    actions.dataset.label = "操作";
    const group = document.createElement("div");
    group.className = "actions";
    group.append(
      button("編輯", () => editProduct(code), {label: "編輯 " + name}),
      button("上移", () => move(code, -1), {label: "上移 " + name, disabled: index === 0}),
      button("下移", () => move(code, 1), {label: "下移 " + name, disabled: index === order.length - 1}),
      button(archived ? "恢復顯示" : "隱藏", () => archiveProduct(code, !archived), {label: (archived ? "恢復顯示 " : "隱藏 ") + name}),
    );
    actions.append(group);
  });
  if (!visible) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 4;
    cell.textContent = order.length ? "找不到符合條件的產品，請調整搜尋或顯示範圍。" : "目前沒有產品系列，按「新增產品系列」開始建立。";
  }
  byId("catalog-count").textContent = "顯示 " + visible + " / " + order.length + " 個系列";
}

function editProduct(code, lang = "zh") {
  if (!editable()) return;
  const archived = languages.some(lang => entry(code, lang)?.archived);
  product = {code, translations: {}, historyBefore: history.slice(), beforeSeries: Object.fromEntries(languages.map(language => [language, structuredClone(products(language))]))};
  for (const lang of languages) {
    const current = entry(code, lang);
    const blank = newProduct(code);
    if (archived) blank.archived = true;
    product.translations[lang] = structuredClone(current || blank);
  }
  product.original = JSON.stringify(product.translations);
  byId("product-heading").textContent = code ? "編輯系列" : "新增系列";
  byId("product-language").value = lang;
  byId("product-error").textContent = "";
  renderProductFields();
  productDialog.showModal();
  byId("product-fields").querySelector("input")?.focus();
}

function input(value, label, update, multiline = false) {
  const field = document.createElement(multiline ? "textarea" : "input");
  field.value = value;
  field.maxLength = 6000;
  if (multiline) field.rows = 3;
  field.setAttribute("aria-label", label);
  field.addEventListener("input", () => update(field.value));
  return field;
}

function listEditor(title, rows, isSpec) {
  const fieldset = document.createElement("fieldset");
  const legend = document.createElement("legend");
  legend.textContent = title;
  fieldset.append(legend);
  rows.forEach((row, index) => {
    const group = document.createElement("div");
    group.className = "list-row";
    if (isSpec) {
      const name = input(row.k, "規格項目 " + (index + 1), value => { row.k = value; });
      const value = input(row.v, "規格數值 " + (index + 1), value => { row.v = value; });
      name.placeholder = "規格項目，例如：包裝";
      value.placeholder = "規格數值，例如：20 kg／桶";
      group.append(name, value);
    } else {
      group.append(input(row, "特點 " + (index + 1), value => { rows[index] = value; }));
    }
    group.append(button("移除", () => {
      rows.splice(index, 1);
      renderProductFields();
      byId("product-fields").querySelectorAll("fieldset")[isSpec ? 1 : 0].querySelector("button:last-child")?.focus();
    }, {label: "移除" + title + " " + (index + 1)}));
    fieldset.append(group);
  });
  fieldset.append(button("新增" + title, () => {
    rows.push(isSpec ? {k: "", v: ""} : "");
    renderProductFields();
    const inputs = byId("product-fields").querySelectorAll("fieldset")[isSpec ? 1 : 0].querySelectorAll("input");
    inputs[inputs.length - (isSpec ? 2 : 1)].focus();
  }));
  return fieldset;
}

function renderProductFields() {
  const lang = byId("product-language").value;
  const item = product.translations[lang];
  const fields = byId("product-fields");
  fields.replaceChildren();
  for (const [key, label] of Object.entries(productFields)) {
    const wrapper = document.createElement("label");
    wrapper.append(label, input(item[key], label, value => {
      item[key] = value;
      translationProgress();
    }, key === "desc" || key === "use"));
    fields.append(wrapper);
  }
  fields.append(listEditor("特點", item.feat, false), listEditor("規格", item.spec, true));
  translationProgress();
}

function translationProgress() {
  byId("translation-progress").textContent = languages.map(lang => {
    const count = Object.keys(productFields).filter(key => product.translations[lang][key].trim()).length;
    return languageNames[lang] + "必填 " + count + " / 4";
  }).join("　·　");
}

function cancelProduct(event) {
  event?.preventDefault();
  if (byId("product-form").inert) return;
  if (JSON.stringify(product.translations) !== product.original &&
      !confirm("這個產品還有未儲存的修改。確定放棄這些修改並返回？")) return;
  if (product.applied) {
    clearTimeout(saveTimer);
    for (const lang of languages) data.waterproofing[lang].series = structuredClone(product.beforeSeries[lang]);
    history.splice(0, history.length, ...product.historyBefore);
    product.applied = false;
    byId("save-problem").hidden = true;
    markChanged();
    renderProducts();
    if (!byId("catalog-preview-panel").hidden) refreshCatalog();
    status(dirty ? "已取消這次產品修改，其他草稿仍保留。" : "已取消這次產品修改。");
  }
  productDialog.close();
}

byId("product-language").addEventListener("change", renderProductFields);
byId("add-product").addEventListener("click", () => data && editProduct(null));
byId("close-product").addEventListener("click", cancelProduct);
productDialog.addEventListener("cancel", cancelProduct);
byId("product-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!editable()) return;
  if (!languages.some(lang => product.translations[lang].name.trim())) {
    byId("product-error").textContent = "請先填寫中文或英文的產品名稱，再儲存草稿。";
    byId("product-fields").querySelector("input").focus();
    return;
  }
  const code = product.code || "series-" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const order = codes();
  remember();
  if (!product.code) order.push(code);
  for (const lang of languages) {
    const item = product.translations[lang];
    item.id = code;
    const index = products(lang).findIndex(existing => existing.id === code);
    if (index < 0) products(lang).push(structuredClone(item));
    else products(lang)[index] = structuredClone(item);
  }
  product.code = code;
  product.applied = true;
  sortProducts(order);
  catalogChanged();
  byId("product-form").inert = true;
  byId("save-product").textContent = "正在儲存…";
  try {
    await saveDraft();
    productDialog.close();
  } catch (error) {
    saveError(error);
    byId("product-error").textContent = "草稿尚未存好，請保留視窗並重試。" + error.message;
  } finally {
    byId("product-form").inert = false;
    byId("save-product").textContent = "儲存並返回清單";
  }
});
byId("product-search").addEventListener("input", () => data && renderProducts());
byId("product-filter").addEventListener("change", () => data && renderProducts());

function refreshCatalog() {
  loadPreview(catalogFrame, "waterproofing", byId("catalog-language").value);
}

byId("preview-catalog").addEventListener("click", () => {
  if (!data) return;
  byId("catalog-preview-panel").hidden = false;
  refreshCatalog();
  byId("catalog-preview-panel").scrollIntoView({block: "nearest"});
});
byId("catalog-language").addEventListener("change", refreshCatalog);

function openContentPreview(page, lang = "zh", entry) {
  if (!data || busy) return;
  activePreview = {page, lang, entry};
  byId("content-preview-heading").textContent = (page === "about" ? "公司介紹" : page === "home" ? "首頁" : sectionLabels[page] || "網站") + " · " + languageNames[lang] + "草稿預覽";
  byId("preview-error").hidden = true;
  byId("content-preview").srcdoc = "<!doctype html><html lang=zh-Hant><body>正在載入草稿預覽…</body></html>";
  byId("content-preview-dialog").showModal();
  loadPreview(byId("content-preview"), page, lang, entry);
}
byId("preview-company").addEventListener("click", () => openContentPreview("about"));
byId("preview-media").addEventListener("click", () => openContentPreview("home", byId("media-language").value || "zh"));
byId("preview-content").addEventListener("click", () => {
  const page = byId("content-section").value;
  const lang = byId("content-language").value;
  const collection = data?.[page]?.[lang];
  const entry = Array.isArray(collection) ? collection[Number(byId("content-entry").value) || 0]?.slug : undefined;
  if (Array.isArray(collection) && !entry) return;
  openContentPreview(page, lang, entry);
});
byId("refresh-content-preview").addEventListener("click", () => {
  if (activePreview) loadPreview(byId("content-preview"), activePreview.page, activePreview.lang, activePreview.entry);
});
byId("close-content-preview").addEventListener("click", () => byId("content-preview-dialog").close());
byId("content-viewport").addEventListener("change", () => byId("content-preview").classList.toggle("mobile", byId("content-viewport").value === "mobile"));
byId("content-preview").addEventListener("load", () => disableNavigation(byId("content-preview")));

function workspace(page) {
  if (busy) return;
  currentWorkspace = page;
  for (const tab of workspaces) {
    byId(tab + "-tab").setAttribute("aria-pressed", tab === page);
    byId(tab + "-workspace").hidden = tab !== page;
  }
  const contentSection = byId("content-section").value || "stone";
  const productTask = page === "catalog" || (page === "content" && ["stone", "epoxy"].includes(contentSection));
  const websiteTask = page === "page" || page === "media" || (page === "content" && !productTask);
  byId("page-tab").setAttribute("aria-pressed", websiteTask);
  byId("catalog-tab").setAttribute("aria-pressed", productTask);
  byId("website-tools").hidden = !websiteTask;
  byId("product-tools").hidden = !productTask;
  if (websiteTask) byId("website-task").value = page === "page" ? "text" : page === "media" ? "media" : contentSection;
  if (productTask) byId("product-type").value = page === "catalog" ? "waterproofing" : contentSection;
  if (page === "page" && data) refreshHome();
  if (page === "company") renderCompany();
  if (page === "media") renderMedia();
  if (page === "content") refreshContent();
  if (page === "inquiries") loadInquiries();
  if (page === "history") loadHistory();
}
function websiteTask() {
  const task = byId("website-task").value || "text";
  if (task === "text") workspace("page");
  else if (task === "media") workspace("media");
  else { byId("content-section").value = task; workspace("content"); }
}
function productTask() {
  const type = byId("product-type").value || "waterproofing";
  if (type === "waterproofing") workspace("catalog");
  else { byId("content-section").value = type; workspace("content"); }
}
byId("page-tab").addEventListener("click", websiteTask);
byId("catalog-tab").addEventListener("click", productTask);
byId("website-task").addEventListener("change", websiteTask);
byId("product-type").addEventListener("change", productTask);
for (const name of workspaces.slice(2)) byId(name + "-tab").addEventListener("click", () => workspace(name));

async function action(name, done) {
  if (busy) return;
  busy = true;
  clearTimeout(saveTimer);
  controls();
  try {
    const response = await request(name, {data, baseline: state.baseline, revision: state.revision, sections: selectedSections});
    await done(response);
  } catch (error) {
    if (error.conflict) saveError(error);
    else status(error.message, true);
  } finally {
    busy = false;
    controls();
  }
}

byId("save").addEventListener("click", () => saveDraft().catch(saveError));

byId("undo").addEventListener("click", () => {
  if (!editable() || !history.length) return;
  data = history.pop();
  markChanged();
  renderProducts();
  refreshHome();
  renderCurrentWorkspace();
  if (!byId("catalog-preview-panel").hidden) refreshCatalog();
});

byId("reset").addEventListener("click", () => {
  if (!editable() || savePromise) return;
  if (!confirm("確定捨棄所有分類的草稿修改？內容將回到目前線上版本。")) return;
  clearTimeout(saveTimer);
  const previous = structuredClone(data);
  const canUndo = !saveBlocked && !stale();
  action("discard", async response => {
    Object.assign(state, await response.json(), {draft: null});
    data = structuredClone(state.source);
    mergeBase = structuredClone(data);
    history.length = 0;
    if (canUndo) history.push(previous);
    saveBlocked = false;
    byId("recovery").hidden = true;
    dirty = false;
    refreshHome();
    renderProducts();
    renderCurrentWorkspace();
    if (!byId("catalog-preview-panel").hidden) refreshCatalog();
    status("已回到來源版本。");
  });
});

byId("export").addEventListener("click", () => action(online ? "publish" : "export", async response => {
  if (online) {
    const published = await response.json();
    try { localStorage.setItem("huiying-pending-publication", JSON.stringify(published)); } catch {}
    byId("review-dialog").close();
    trackDeployment(published);
    saveBlocked = true;
    try {
      state = await (await request("state")).json();
    } catch {
      byId("recovery").hidden = false;
      throw new Error("發布已提交，請重新載入後台以取得最新內容。");
    }
    data = structuredClone(state.draft?.data || state.source);
    mergeBase = structuredClone(data);
    dirty = false;
    history.length = 0;
    saveBlocked = false;
    reviewReady = false;
    renderProducts();
    renderCurrentWorkspace();
    refreshHome();
    if (!byId("catalog-preview-panel").hidden) refreshCatalog();
    updatePublicationStatus();
    if (stale()) byId("recovery").hidden = false;
    return;
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = "huiying-content.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId("review-dialog").close();
  status("送審檔已下載，請交給網站維護人員確認與發布。");
}));

window.addEventListener("beforeunload", event => {
  if (dirty || (productDialog.open && JSON.stringify(product.translations) !== product.original)) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function changedSections() {
  if (!data || !state) return [];
  return Object.keys(sectionLabels).filter(section => JSON.stringify(data[section]) !== JSON.stringify(state.source[section]));
}

function changes(sections = Object.keys(sectionLabels)) {
  const items = [];
  for (const lang of languages) {
    for (const key of sections.includes("home") ? Object.keys(labels) : []) {
      if (data.home[lang][key] !== state.source.home[lang][key]) {
        items.push(languageNames[lang] + " · 修改" + labels[key]);
      }
    }
  }
  const originalCodes = new Set(languages.flatMap(lang => state.source.waterproofing[lang].series.map(item => item.id)));
  for (const code of sections.includes("waterproofing") ? new Set([...originalCodes, ...codes()]) : []) {
    const current = languages.map(lang => entry(code, lang));
    const original = languages.map(lang => state.source.waterproofing[lang].series.find(item => item.id === code));
    if (JSON.stringify(current) === JSON.stringify(original)) continue;
    const name = current[0]?.name || current[1]?.name || original[0]?.name || "未命名系列";
    const label = original.every(item => !item) ? "新增" : current.every(item => !item) ? "移除" :
      current.every(item => item?.archived) && original.some(item => item && !item.archived) ? "隱藏" :
      original.every(item => item?.archived) && current.some(item => item && !item.archived) ? "恢復顯示" : "修改";
    items.push(label + "產品系列 · " + name);
  }
  if (sections.includes("waterproofing") && languages.some(lang => {
    const oldOrder = state.source.waterproofing[lang].series.map(item => item.id).filter(code => codes().includes(code));
    const newOrder = products(lang).map(item => item.id).filter(code => originalCodes.has(code));
    return JSON.stringify(oldOrder) !== JSON.stringify(newOrder);
  })) items.push("調整產品系列的顯示順序");
  for (const section of changedSections().filter(key => sections.includes(key) && !["home", "waterproofing"].includes(key))) {
    if (section === "company") {
      for (const key of Object.keys(data.company)) {
        if (data.company[key] !== state.source.company?.[key]) items.push("修改公司資訊 · " + fieldTitle(key));
      }
    } else if (section === "media") {
      for (const lang of languages) {
        if (!sameValue(data.media.home[lang], state.source.media?.home?.[lang])) items.push("修改" + languageNames[lang] + "首頁圖片或照片說明");
      }
    } else items.push("修改" + sectionLabels[section]);
  }
  return items;
}

function contentIssues() {
  const issues = [];
  for (const lang of languages) {
    for (const key of selectedSections.includes("home") ? Object.keys(labels) : []) {
      if (!data.home[lang][key].trim()) {
        issues.push({message: languageNames[lang] + labels[key] + "尚未填寫", lang, key});
      }
    }
    for (const code of selectedSections.includes("waterproofing") ? codes() : []) {
      const item = entry(code, lang);
      if (item?.archived) continue;
      const name = entry(code, "zh")?.name || entry(code, "en")?.name || "未命名系列";
      const missing = Object.keys(productFields).filter(key => !item?.[key]?.trim());
      if (missing.length) {
        issues.push({message: name + " · " + languageNames[lang] + "待補" +
          missing.map(key => productFields[key]).join("、"), lang, code});
      } else if (item.spec.some(row => !row.k.trim() || !row.v.trim())) {
        issues.push({message: name + " · " + languageNames[lang] + "的規格項目與數值需要一起填寫", lang, code});
      }
    }
  }
  return issues;
}

function fixIssue(issue) {
  byId("review-dialog").close();
  if (issue.code) {
    workspace("catalog");
    editProduct(issue.code, issue.lang);
  } else {
    workspace("page");
    byId("page-language").value = issue.lang;
    refreshHome();
    selectField(issue.key, true);
  }
}

let reviewRequest = 0;
function updateReviewSummary() {
  const list = byId("change-summary");
  list.replaceChildren();
  for (const message of changes(selectedSections)) {
    const item = document.createElement("li");
    item.textContent = message;
    list.append(item);
  }
  const remaining = changedSections().filter(section => !selectedSections.includes(section));
  byId("review-unselected").textContent = remaining.length ? "本次不發布：" + remaining.map(section => sectionLabels[section]).join("、") + "。這些修改會繼續保留在草稿。" : selectedSections.length ? "以上修改將在本次發布。" : "尚未選擇要發布的修改。";
}
async function updateReviewCheck() {
  const current = ++reviewRequest;
  const issues = contentIssues();
  const panel = byId("review-issues");
  panel.replaceChildren();
  reviewReady = false;
  updateReviewSummary();
  controls();
  for (const issue of issues) {
    const row = document.createElement("div");
    row.className = "issue-row";
    const text = document.createElement("p");
    text.textContent = issue.message;
    row.append(text, button("前往補齊", () => fixIssue(issue)));
    panel.append(row);
  }
  if (!selectedSections.length) panel.textContent = "請至少選擇一個要發布的內容分類。";
  else if (!issues.length) {
    panel.textContent = "正在檢查選取的內容…";
    try {
      await request("check", {data, sections: selectedSections});
      if (current !== reviewRequest) return;
      panel.textContent = online ? "選取的內容已填齊，可以發布。其餘修改會保留在草稿中。" : "選取的內容已填齊，可以下載送審檔。";
      reviewReady = true;
    } catch (error) {
      if (current === reviewRequest) {
        panel.textContent = error.message;
        if (error.fieldPath) panel.append(button("前往修改", () => { byId("review-dialog").close(); focusPath(error.fieldPath); }));
      }
    }
  }
  controls();
}

byId("review").addEventListener("click", async () => {
  if (busy) return;
  try {
    await saveDraft();
    busy = true;
    controls();
    selectedSections = changedSections();
    const sections = byId("publish-sections");
    sections.replaceChildren();
    const legend = document.createElement("legend");
    legend.textContent = "這次要發布哪些內容？未選取的修改會保留為草稿。";
    sections.append(legend);
    for (const section of changedSections()) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = true;
      checkbox.addEventListener("change", () => {
        selectedSections = checkbox.checked ? [...selectedSections, section] : selectedSections.filter(value => value !== section);
        updateReviewCheck();
      });
      label.append(checkbox, sectionLabels[section]);
      sections.append(label);
    }
    await updateReviewCheck();
    byId("review-dialog").showModal();
  } catch (error) {
    saveError(error);
  } finally {
    busy = false;
    controls();
  }
});
byId("close-review").addEventListener("click", () => byId("review-dialog").close());

function downloadBackup() {
  if (!data) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify({
    baseline: state.baseline, baseData: state.draft?.baseData || state.source, data,
  }, null, 2)], {
    type: "application/json",
  }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "huiying-draft-backup.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
byId("backup").addEventListener("click", downloadBackup);
byId("backup-manual").addEventListener("click", downloadBackup);
byId("reload").addEventListener("click", () => location.reload());

function updatePublicationStatus() {
  if (deploymentState === "updated") {
    status("本次發布已上線。" + (changedSections().length ? "其餘修改仍保留為草稿。" : "目前沒有尚未發布的修改。"));
  } else if (deploymentState === "pending") {
    status("發布已送出，正在確認網站更新。");
  } else {
    status("發布已送出，網站更新進度待確認。請按「重新確認」。", true);
  }
}

function trackDeployment(published, attempt = 0) {
  clearTimeout(deploymentTimer);
  deploymentState = "pending";
  if (attempt === 0) updatePublicationStatus();
  controls();
  const panel = byId("deployment-status");
  panel.hidden = false;
  panel.textContent = "發布已提交，網站正在建置更新，請稍候…";
  request("deployment").then(response => response.json()).then(deployed => {
    if (deployed.baseline === published.baseline) {
      deploymentState = "updated";
      updatePublicationStatus();
      controls();
      try { localStorage.removeItem("huiying-pending-publication"); } catch {}
      panel.replaceChildren("網站已更新。");
      const link = document.createElement("a");
      link.href = "/";
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "開啟網站查看";
      panel.append(link);
    } else if (attempt < 59) {
      deploymentTimer = setTimeout(() => trackDeployment(published, attempt + 1), 5000);
    } else {
      deploymentState = "unconfirmed";
      updatePublicationStatus();
      controls();
      panel.replaceChildren("網站尚未完成這次更新，請稍後再確認，或聯絡維護人員檢查建置結果。");
      panel.append(button("重新確認", () => trackDeployment(published)));
    }
  }).catch(() => {
    deploymentState = "unconfirmed";
    updatePublicationStatus();
    controls();
    panel.replaceChildren("暫時無法確認網站更新進度。");
    panel.append(button("重新確認", () => trackDeployment(published)));
  });
}

function valueAt(object, path) {
  return path.reduce((value, key) => typeof key === "object" ?
    value?.find(item => item?.[key.key] === key.value) : value?.[key], object);
}

function setValueAt(object, path, value) {
  const parent = valueAt(object, path.slice(0, -1));
  const last = path.at(-1);
  if (typeof last === "object") {
    const index = parent.findIndex(item => item?.[last.key] === last.value);
    if (value === undefined && index >= 0) parent.splice(index, 1);
    else if (index >= 0) parent[index] = value;
    else if (value !== undefined) parent.push(value);
  } else if (value === undefined) delete parent[last];
  else parent[last] = value;
}

function changeField(path, value) {
  if (!editable()) return;
  remember();
  if (path[0] === "stone" && path[2] === "swatches" && path.at(-1) === "code") {
    const originalCode = valueAt(data, path);
    const other = data.stone?.[path[1] === "zh" ? "en" : "zh"]?.swatches.find(item => item.code === originalCode);
    if (other) other.code = value;
  }
  setValueAt(data, path, value);
  if (currentWorkspace === "content") {
    const section = byId("content-section").value;
    const lang = byId("content-language").value;
    const collection = data[section]?.[lang];
    if (Array.isArray(collection)) Array.from(byId("content-entry").children).forEach((option, index) => {
      const item = collection[index];
      if (item) option.textContent = itemTitle(item, index) + (item.draft ? "（草稿未公開）" : "");
    });
    for (const summary of byId("content-fields").querySelectorAll("summary")) {
      if (!summary.dataset.itemPath) continue;
      const itemPath = JSON.parse(summary.dataset.itemPath);
      summary.textContent = itemTitle(valueAt(data, itemPath), itemPath.at(-1));
    }
  }
  markChanged();
}

function fieldTitle(key) {
  return fieldLabels[key] || ({gap: "施工間隔", step: "步驟名稱"})[key] || "內容";
}

function itemTitle(item, index) {
  if (item && typeof item === "object") return item.name || item.title || item.h1 || item.h || item.q || item.step || "第 " + (index + 1) + " 項";
  return "第 " + (index + 1) + " 項";
}

function blankTemplate(value, key) {
  if (key === "id" || key === "slug") return "item-" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  if (key === "date") return new Date().toLocaleDateString("sv-SE");
  if (["hero", "photo", "img"].includes(key)) return value;
  if (Array.isArray(value)) return [];
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, blankTemplate(item, name)]));
  if (typeof value === "boolean") return false;
  if (typeof value === "number") return value;
  return "";
}

function schemaAt(path) {
  let schema = state.schemas?.[path[0]];
  const rest = path.slice(2);
  if (["articles", "solutions"].includes(path[0]) && typeof rest[0] === "number") rest.shift();
  for (const key of rest) schema = typeof key === "number" ? schema?.item : schema?.fields?.[key];
  return schema;
}

function schemaTemplate(schema, sample, key) {
  if (sample !== undefined && sample !== null) return blankTemplate(sample, key);
  if (schema?.type === "object") {
    return Object.fromEntries(Object.entries(schema.fields || {}).filter(([name, field]) =>
      schema.required?.includes(name) || field.type === "array").map(([name, field]) => [name, schemaTemplate(field, undefined, name)]));
  }
  if (schema?.type === "array") return [];
  if (schema?.type === "boolean") return false;
  if (schema?.type === "number") return 0;
  if (["hero", "img", "photo"].includes(key)) return "/assets/img/photo/hero-4.jpg";
  return blankTemplate("", key);
}

function newArrayItem(path, value) {
  const sample = value[0] ?? valueAt(state.source, path)?.[0];
  const schema = schemaAt(path)?.item;
  if (sample !== undefined || schema) return schemaTemplate(schema, sample);
  // Older local workspaces may not yet expose schemas.
  const fallback = {spec: {k: "", v: ""}, faq: {q: "", a: ""}, sections: {h: "", p: []}, rows: {cells: []}, swatches: {code: "", name: "", img: "/assets/img/photo/hero-4.jpg"}};
  return blankTemplate(fallback[path.at(-1)] ?? "");
}

function formPosition(container) {
  const active = document.activeElement;
  return {
    open: Array.from(container.querySelectorAll("details")).filter(item => item.open).map(item => item.dataset.detailPath),
    focus: active?.dataset?.fieldPath || active?.dataset?.focusKey,
    start: active?.selectionStart, end: active?.selectionEnd,
  };
}

function restoreFormPosition(container, saved) {
  for (const item of container.querySelectorAll("details")) if (saved.open.includes(item.dataset.detailPath)) item.open = true;
  if (!saved.focus) return;
  const field = Array.from(container.querySelectorAll("input, textarea, select, button")).find(item =>
    item.dataset.fieldPath === saved.focus || item.dataset.focusKey === saved.focus);
  if (field) {
    field.focus({preventScroll: true});
    if (typeof saved.start === "number" && typeof field.setSelectionRange === "function" && !["number", "date", "email"].includes(field.type)) field.setSelectionRange(saved.start, saved.end);
  }
}

function focusContentPath(path) {
  const container = byId("content-fields");
  const serialized = JSON.stringify(path);
  const prefix = serialized.slice(0, -1);
  for (const item of container.querySelectorAll("details")) {
    const key = item.dataset.detailPath || "";
    if (key === serialized || (key && serialized.startsWith(key.slice(0, -1) + ","))) item.open = true;
  }
  const fields = Array.from(container.querySelectorAll("input, textarea, select, button"));
  const field = fields.find(item => item.dataset.fieldPath === serialized) || fields.find(item => item.dataset.focusKey === serialized) ||
    fields.find(item => item.dataset.fieldPath?.startsWith(prefix + ","));
  revealField(field);
}

function revealField(field) {
  for (let parent = field?.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === "DETAILS") parent.open = true;
  }
  field?.focus({preventScroll: true});
  field?.scrollIntoView({block: "nearest"});
}

function focusPath(rawPath) {
  const path = Array.isArray(rawPath) ? rawPath : String(rawPath).split(/[./／]/).filter(Boolean).map(part => /^\d+$/.test(part) ? Number(part) : part);
  const [section, lang] = path;
  if (section === "home") {
    workspace("page");
    byId("page-language").value = languages.includes(lang) ? lang : "zh";
    refreshHome();
    selectField(path.at(-1) === "lead" ? "lead" : "h1", true);
  } else if (section === "waterproofing") {
    workspace("catalog");
    const index = path.indexOf("series");
    const item = data.waterproofing?.[lang]?.series?.[path[index + 1]];
    if (item) editProduct(item.id, lang);
  } else if (section === "company" || section === "media") {
    if (section === "media" && languages.includes(path[2])) byId("media-language").value = path[2];
    workspace(section);
    const container = byId(section + "-fields");
    const field = Array.from(container.querySelectorAll("input, textarea, select")).find(item => item.dataset.fieldPath === JSON.stringify(path));
    revealField(field);
  } else if (Object.hasOwn(sectionLabels, section)) {
    byId("content-section").value = section;
    byId("content-language").value = languages.includes(lang) ? lang : "zh";
    workspace("content");
    if (Array.isArray(data[section]?.[lang]) && typeof path[2] === "number") refreshContent(false, path[2]);
    focusContentPath(path);
  }
}

function imageEditor(path, value, label) {
  const container = document.createElement("div");
  container.className = "image-editor";
  const image = document.createElement("img");
  image.alt = label + "預覽";
  image.src = online && value.startsWith("/assets/img/uploads/") ?
    apiRoot + "media?path=" + encodeURIComponent(value) : value;
  const title = document.createElement("strong");
  title.textContent = label;
  const fileLabel = document.createElement("label");
  fileLabel.className = "file-button";
  fileLabel.append("選擇新圖片");
  const file = document.createElement("input");
  file.type = "file";
  file.dataset.fieldPath = JSON.stringify(path);
  file.accept = "image/jpeg,image/png,image/webp";
  file.addEventListener("change", async () => {
    const selected = file.files[0];
    if (!selected || !editable()) return;
    if (selected.size > 1024 * 1024) {
      status("圖片請使用 1 MB 以內的 JPG、PNG 或 WebP。", true);
      return;
    }
    busy = true;
    controls();
    status("正在上傳圖片…");
    try {
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = () => reject(new Error("無法讀取圖片，請重新選擇。"));
        reader.readAsDataURL(selected);
      });
      const uploaded = await (await request("upload", {name: selected.name, type: selected.type, content})).json();
      remember();
      const storedPath = path[0] === "solutions" && path.at(-1) === "photo" ?
        uploaded.path.replace(/^\/assets\/img\//, "") : uploaded.path;
      setValueAt(data, path, storedPath);
      image.src = uploaded.preview || uploaded.path;
      markChanged();
      status("新圖片已加入草稿，確認後可發布。");
    } catch (error) { status(error.message, true); }
    finally { busy = false; controls(); }
  });
  fileLabel.append(file);
  container.append(title, image, fileLabel);
  if (!online) {
    fileLabel.hidden = true;
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = "圖片上傳可在線上後台使用。";
    container.append(note);
  }
  return container;
}

function structuredField(path, value, label, depth = 0) {
  const key = path.at(-1);
  if (typeof value === "string") {
    if (["hero", "photo", "img"].includes(key) && /^(\/|assets\/|photo\/)/.test(value)) {
      const src = value.startsWith("/") ? value : "/" + (value.startsWith("assets/") ? value : "assets/img/" + value);
      return imageEditor(path, src, label);
    }
    const wrapper = document.createElement("label");
    wrapper.className = "field";
    wrapper.append(label);
    const field = input(value, label, text => changeField(path, text), value.length > 90 || ["desc", "lead", "intro", "p", "use", "a", "cta", "cta_p"].includes(key));
    field.dataset.fieldPath = JSON.stringify(path);
    if (key === "date") field.type = "date";
    if (key === "email") field.type = "email";
    if (["tel1", "tel2", "fax"].includes(key)) field.type = "tel";
    wrapper.append(field);
    return wrapper;
  }
  if (typeof value === "boolean") {
    const wrapper = document.createElement("label");
    wrapper.className = "checkbox-label";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = value;
    checkbox.dataset.fieldPath = JSON.stringify(path);
    checkbox.addEventListener("change", () => changeField(path, checkbox.checked));
    wrapper.append(checkbox, label);
    return wrapper;
  }
  if (typeof value === "number") {
    const wrapper = document.createElement("label");
    wrapper.className = "field";
    const field = input(String(value), label, text => {
      const number = Number(text);
      if (Number.isFinite(number)) changeField(path, number);
    });
    field.type = "number";
    field.dataset.fieldPath = JSON.stringify(path);
    wrapper.append(label, field);
    return wrapper;
  }
  const group = document.createElement("fieldset");
  const legend = document.createElement("legend");
  legend.textContent = label;
  group.append(legend);
  if (Array.isArray(value)) {
    const fixedStructure = path[0] === "stone" && ["products", "steps"].includes(key);
    const paired = (path[0] === "epoxy" && key === "series") || (path[0] === "stone" && key === "swatches");
    value.forEach((item, index) => {
      const row = document.createElement("details");
      row.className = "content-item";
      row.dataset.detailPath = JSON.stringify([...path, index]);
      row.open = typeof item !== "object";
      const summary = document.createElement("summary");
      summary.dataset.itemPath = JSON.stringify([...path, index]);
      summary.textContent = itemTitle(item, index);
      row.append(summary, structuredField([...path, index], item, "內容", depth + 1));
      const fixedItem = fixedStructure || (path[0] === "epoxy" && ["primer", "body"].includes(item?.id));
      if (!fixedItem) row.append(button("移除這一項", () => {
        if (!editable() || !confirm("確定從草稿移除「" + itemTitle(item, index) + "」？可用復原上一步恢復。")) return;
        remember();
        if (paired) {
          const other = valueAt(data, [path[0], path[1] === "zh" ? "en" : "zh", key]);
          const identity = item.id ? "id" : "code";
          const pairedIndex = other?.findIndex(record => record[identity] === item[identity]);
          if (pairedIndex >= 0) other.splice(pairedIndex, 1);
        }
        value.splice(index, 1);
        markChanged();
        refreshContent();
        focusContentPath(path);
      }));
      group.append(row);
    });
    if (!fixedStructure) {
      const add = button("新增" + fieldTitle(key), () => {
      if (!editable()) return;
      remember();
      const added = newArrayItem(path, value);
      if (paired && key === "swatches") added.code = "COLOR-" + crypto.randomUUID().slice(0, 6).toUpperCase();
      value.push(added);
      if (paired) {
        const other = valueAt(data, [path[0], path[1] === "zh" ? "en" : "zh", key]);
        if (other) {
          const translated = newArrayItem([path[0], path[1] === "zh" ? "en" : "zh", ...path.slice(2)], other);
          if (added.id) translated.id = added.id;
          if (added.code) translated.code = added.code;
          other.push(translated);
        }
      }
      markChanged();
      refreshContent();
      focusContentPath([...path, value.length - 1]);
    });
      add.dataset.focusKey = JSON.stringify(path);
      group.append(add);
    }
    else {
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = "可修改說明。塗層與工序的增減需要一併調整技術圖，請由維護人員協助。";
      group.append(note);
    }
  } else if (value && typeof value === "object") {
    const advanced = document.createElement("details");
    advanced.className = "advanced-fields";
    advanced.dataset.detailPath = JSON.stringify([...path, "$advanced"]);
    const summary = document.createElement("summary");
    summary.textContent = "進階設定：搜尋摘要與頁面細節";
    advanced.append(summary);
    for (const [name, item] of Object.entries(value)) {
      if (["id", "slug", "order", "photono"].includes(name) || item === null || (name === "hero" && path[0] === "epoxy") || (name === "draft" && path[0] === "articles")) continue;
      const field = structuredField([...path, name], item, fieldTitle(name), depth + 1);
      if (["kw", "nav", "cta", "cta_h", "cta_p", "cta_b", "series_kick", "series_h2", "series_p", "faq_h2"].includes(name) || (name === "desc" && ["articles", "solutions"].includes(path[0]) && path.length === 3)) advanced.append(field);
      else group.append(field);
    }
    if (advanced.children.length > 1) group.append(advanced);
  }
  return group;
}

function renderCompany() {
  const fields = byId("company-fields");
  fields.replaceChildren();
  if (!data.company) { fields.textContent = "目前模式尚未提供公司資訊，請使用線上後台。"; return; }
  const advanced = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "搜尋引擎使用的地址資訊";
  advanced.append(summary);
  for (const [key, value] of Object.entries(data.company)) {
    const field = structuredField(["company", key], value, fieldTitle(key));
    if (key.startsWith("ld_")) advanced.append(field);
    else fields.append(field);
  }
  fields.append(advanced);
}

function renderMedia() {
  const fields = byId("media-fields");
  fields.replaceChildren();
  const lang = byId("media-language").value;
  const media = data.media?.home?.[lang];
  if (!media) { fields.textContent = "目前模式尚未提供圖片管理，請使用線上後台。"; return; }
  fields.append(imageEditor(["media", "home", lang, "hero"], media.hero, "首頁主圖"));
  fields.append(structuredField(["media", "home", lang, "alt"], media.alt || "", "照片說明"));
}

function refreshContent(resetSelection = false, requestedIndex) {
  const section = byId("content-section").value || "stone";
  const lang = byId("content-language").value;
  const collection = data?.[section]?.[lang];
  const fields = byId("content-fields");
  const position = formPosition(fields);
  fields.replaceChildren();
  const select = byId("content-entry");
  const previous = requestedIndex === undefined ? resetSelection ? "0" : select.value || "0" : String(requestedIndex);
  select.replaceChildren();
  byId("content-entry-label").hidden = !Array.isArray(collection);
  byId("add-content").hidden = section !== "articles" || !Array.isArray(collection);
  byId("content-heading").textContent = sectionLabels[section] || "內容管理";
  byId("preview-content").disabled = Array.isArray(collection) && !collection.length;
  if (!collection) { fields.textContent = "這個分類目前沒有可編輯內容。"; return; }
  let path = [section, lang], value = collection;
  if (Array.isArray(collection)) {
    collection.forEach((item, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = itemTitle(item, index) + (item.draft ? "（草稿未公開）" : "");
      select.append(option);
    });
    const index = Math.max(0, Math.min(Number(previous) || 0, collection.length - 1));
    select.value = String(Math.max(0, index));
    if (!collection.length) { fields.textContent = "目前沒有文章，可按「新增文章」建立。"; return; }
    path.push(index);
    value = collection[index];
    if (section === "articles") {
      fields.append(structuredField([...path, "draft"], Boolean(value.draft), "暫不公開這篇文章"));
      const hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "勾選時文章不會出現在網站。完成內容後取消勾選，再發布文章分類。";
      fields.append(hint);
    }
  }
  fields.append(structuredField(path, value, sectionLabels[section]));
  if (!resetSelection && requestedIndex === undefined) restoreFormPosition(fields, position);
}

function renderCurrentWorkspace() {
  if (currentWorkspace === "company") renderCompany();
  if (currentWorkspace === "media") renderMedia();
  if (currentWorkspace === "content") refreshContent();
}

byId("media-language").addEventListener("change", () => data && renderMedia());
byId("content-section").addEventListener("change", () => data && refreshContent(true));
byId("content-language").addEventListener("change", () => data && refreshContent());
byId("content-entry").addEventListener("change", () => data && refreshContent());
byId("add-content").addEventListener("click", () => {
  if (!editable()) return;
  const lang = byId("content-language").value;
  const articles = data.articles?.[lang];
  if (!articles) return;
  remember();
  const slug = "article-" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  for (const language of languages) {
    const collection = data.articles[language];
    if (!collection) continue;
    const template = collection[0] || {slug: "", title: "", date: "", desc: "", kw: "", hero: "/assets/img/photo/hero-4.jpg", lead: "", sections: []};
    collection.push({...blankTemplate(template), slug, draft: true});
  }
  markChanged();
  refreshContent(false, articles.length - 1);
  focusContentPath(["articles", lang, articles.length - 1, "title"]);
  status("已建立新文章草稿，請先填寫標題，再新增內容段落。");
});

async function loadHistory() {
  const panel = byId("history-list");
  if (!online) { panel.textContent = "發布紀錄與版本還原可在線上後台使用。"; return; }
  panel.textContent = "正在載入發布紀錄…";
  try {
    const result = await (await request("history")).json();
    panel.replaceChildren();
    for (const version of result.versions || []) {
      const row = document.createElement("article");
      row.className = "record-card";
      const title = document.createElement("strong");
      title.textContent = version.message;
      const date = document.createElement("p");
      date.textContent = new Date(version.date).toLocaleString("zh-TW");
      row.append(title, date, button("載入這個版本", () => restoreVersion(version)));
      panel.append(row);
    }
    if (!panel.children.length) panel.textContent = "目前還沒有發布紀錄。";
  } catch (error) { panel.textContent = error.message; }
}

async function restoreVersion(version) {
  if (busy || ((dirty || state.draft) && !confirm("將「" + version.message + "」載入成草稿，取代目前草稿？確認內容並發布後，網站才會更新。"))) return;
  try {
    await saveDraft();
    busy = true;
    controls();
    const restored = await (await request("restore", {commit: version.sha, baseline: state.baseline, revision: state.revision})).json();
    applyState(restored);
    status("舊版本已載入草稿。請先預覽，再選擇要發布的內容。");
  } catch (error) { saveError(error); }
  finally { busy = false; controls(); }
}

let inquiryHasMore = false;
async function loadInquiries(page = inquiryPage) {
  const panel = byId("inquiry-list");
  if (!online) { panel.textContent = "請在線上後台查看客戶詢價。"; return; }
  const target = Number.isInteger(page) && page > 0 ? page : inquiryPage;
  const current = ++inquiryRequest;
  byId("inquiries-prev").disabled = true;
  byId("inquiries-next").disabled = true;
  panel.textContent = "正在載入詢價…";
  try {
    const result = await (await request("inquiries?page=" + target)).json();
    if (current !== inquiryRequest) return;
    inquiryPage = Number(result.page) || target;
    inquiryHasMore = Boolean(result.hasMore);
    panel.replaceChildren();
    for (const inquiry of result.inquiries || []) {
      const card = document.createElement("article");
      card.className = "record-card";
      const title = document.createElement("h3");
      title.textContent = (inquiry.company || "客戶詢價") + " · " + (inquiry.person || "");
      const date = document.createElement("p");
      date.className = "muted";
      date.textContent = new Date(inquiry.createdAt).toLocaleString("zh-TW") + " · " + (inquiry.id || inquiry.receipt || "");
      const topic = document.createElement("strong");
      topic.textContent = inquiry.topic;
      const detail = document.createElement("p");
      detail.className = "preserve-lines";
      detail.textContent = inquiry.detail;
      const contact = document.createElement("div");
      contact.className = "actions";
      for (const [value, href] of [[inquiry.phone, "tel:" + (inquiry.phone || "").replace(/[^+0-9]/g, "")], [inquiry.email, "mailto:" + inquiry.email]]) {
        if (!value) continue;
        const link = document.createElement("a");
        link.textContent = value;
        link.href = href;
        contact.append(link);
      }
      card.append(title, date, topic, detail, contact);
      panel.append(card);
    }
    if (!panel.children.length) panel.textContent = "目前沒有客戶詢價。";
    byId("inquiry-pagination").hidden = inquiryPage === 1 && !inquiryHasMore;
    byId("inquiries-page").textContent = "第 " + inquiryPage + " 頁 · 本頁 " + (result.inquiries?.length || 0) + " 筆";
  } catch (error) {
    if (current !== inquiryRequest) return;
    panel.replaceChildren(error.message, button("重新載入詢價", () => loadInquiries(target)));
  } finally {
    if (current === inquiryRequest) {
      byId("inquiries-prev").disabled = inquiryPage <= 1;
      byId("inquiries-next").disabled = !inquiryHasMore;
    }
  }
}
byId("refresh-history").addEventListener("click", loadHistory);
byId("refresh-inquiries").addEventListener("click", () => loadInquiries(1));
byId("inquiries-prev").addEventListener("click", () => { if (inquiryPage > 1) loadInquiries(inquiryPage - 1); });
byId("inquiries-next").addEventListener("click", () => { if (inquiryHasMore) loadInquiries(inquiryPage + 1); });

function applyState(next) {
  state = next;
  data = structuredClone(state.draft?.data || state.source);
  mergeBase = structuredClone(data);
  history.length = 0;
  dirty = false;
  saveBlocked = false;
  reviewReady = false;
  byId("recovery").hidden = !stale();
  refreshHome();
  renderProducts();
  renderCurrentWorkspace();
}

function sameValue(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function plainObject(value) { return value && !Array.isArray(value) && typeof value === "object"; }

function mergeValues(base, mine, latest, path, conflicts, forceChoice = false) {
  if (sameValue(mine, latest)) return structuredClone(mine);
  if (!forceChoice && sameValue(mine, base)) return structuredClone(latest);
  if (!forceChoice && sameValue(latest, base)) return structuredClone(mine);
  if (Array.isArray(mine) && Array.isArray(latest) && Array.isArray(base)) {
    const key = ["id", "slug", "code"].find(name =>
      [base, mine, latest].every(list => list.every(item => typeof item?.[name] === "string" && item[name]) &&
        new Set(list.map(item => item[name])).size === list.length));
    if (key) {
      const oldMap = new Map(base.map(item => [item[key], item]));
      const mineMap = new Map(mine.map(item => [item[key], item]));
      const latestMap = new Map(latest.map(item => [item[key], item]));
      const latestOrder = latest.map(item => item[key]);
      const mineOrder = mine.map(item => item[key]);
      const oldCommon = base.map(item => item[key]).filter(id => mineMap.has(id) && latestMap.has(id));
      const mineCommon = mineOrder.filter(id => oldCommon.includes(id));
      const latestCommon = latestOrder.filter(id => oldCommon.includes(id));
      const mineMoved = !sameValue(mineCommon, oldCommon);
      const latestMoved = !sameValue(latestCommon, oldCommon);
      const order = mineMoved && !latestMoved ? mineOrder : latestOrder;
      const allIds = [...new Set([...order, ...latestOrder, ...mineOrder])];
      const result = [];
      for (const id of allIds) {
        const selector = {key, value: id, label: itemTitle(mineMap.get(id) || latestMap.get(id) || oldMap.get(id), result.length)};
        const merged = mergeValues(oldMap.get(id), mineMap.get(id), latestMap.get(id), [...path, selector], conflicts, forceChoice);
        if (merged !== undefined) result.push(merged);
      }
      if (mineMoved && latestMoved && !sameValue(mineCommon, latestCommon)) {
        conflicts.push({path, mine: mineOrder, latest: latestOrder, orderBy: key,
          mineNames: mine.map(itemTitle).join("、"), latestNames: latest.map(itemTitle).join("、")});
      }
      return result;
    }
  }
  if (plainObject(mine) && plainObject(latest)) {
    const result = {};
    for (const key of new Set([...Object.keys(mine), ...Object.keys(latest)])) {
      const value = mergeValues(base?.[key], mine[key], latest[key], [...path, key], conflicts, forceChoice);
      if (value !== undefined) result[key] = value;
    }
    return result;
  }
  conflicts.push({path, mine, latest});
  return structuredClone(latest);
}

function mergeLabel(path) {
  return path.map((key, index) => (typeof key === "object" ? key.label : null) || sectionLabels[key] || languageNames[key] || fieldLabels[key] ||
    (typeof key === "number" ? "第 " + (key + 1) + " 項" : index ? "內容" : key)).join(" · ");
}

function shortValue(value) {
  if (value === undefined) return "已移除";
  if (typeof value === "string") return value || "空白";
  if (Array.isArray(value)) return value.map((item, index) => typeof item === "string" ? item : itemTitle(item, index)).join("、").slice(0, 300) || "空清單";
  return JSON.stringify(value).slice(0, 300);
}

async function beginMerge(imported) {
  if (busy) return;
  clearTimeout(saveTimer);
  busy = true;
  controls();
  try {
    const mine = structuredClone(imported?.data || data);
    const latest = await (await request("state")).json();
    const sourceChanged = latest.baseline !== state.baseline || stale();
    const base = imported?.baseData || (sourceChanged ? state.draft?.baseData || state.source : mergeBase) || state.source;
    const force = (imported && !imported.baseData) || (stale() && !state.draft?.baseData);
    const conflicts = [];
    if (latest.draft && latest.draft.baseline !== latest.baseline && latest.revision !== state.revision && !imported) {
      throw new Error("另一份草稿也需要合併。請先下載目前草稿備份，再重新載入處理最新草稿；完成後可匯入這份備份。");
    }
    const latestData = latest.draft?.baseline === latest.baseline ? latest.draft.data : latest.source;
    const merged = mergeValues(base, mine, latestData, [], conflicts, force);
    mergeSession = {latest, merged, conflicts};
    const fields = byId("merge-fields");
    fields.replaceChildren();
    byId("merge-error").textContent = "";
    if (!conflicts.length) fields.textContent = "修改可以自動合併。按下方按鈕儲存，即可繼續編輯。";
    conflicts.forEach((conflict, index) => {
      const row = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = mergeLabel(conflict.path);
      row.append(legend);
      for (const [name, value] of [["我的修改", conflict.mine], ["最新版本", conflict.latest]]) {
        const text = document.createElement("p");
        const names = name === "我的修改" ? conflict.mineNames : conflict.latestNames;
        text.textContent = name + "　" + (conflict.orderBy ? names : shortValue(value));
        row.append(text);
      }
      const label = document.createElement("label");
      label.textContent = "這裡要保留哪一份？";
      const select = document.createElement("select");
      select.id = "merge-choice-" + index;
      for (const [value, text] of [["", "請選擇"], ["mine", "保留我的修改"], ["latest", "採用最新版本"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        select.append(option);
      }
      label.append(select);
      row.append(label);
      fields.append(row);
    });
    byId("merge-dialog").showModal();
  } catch (error) { saveError(error); }
  finally { busy = false; controls(); }
}

async function saveMerge() {
  if (busy || !mergeSession) return;
  const {latest, conflicts} = mergeSession;
  const merged = structuredClone(mergeSession.merged);
  for (let index = 0; index < conflicts.length; index++) {
    const select = byId("merge-choice-" + index);
    if (!select.value) {
      byId("merge-error").textContent = "請先選擇每一處衝突要保留的內容。";
      select.focus();
      return;
    }
    const conflict = conflicts[index];
    if (conflict.orderBy) {
      const ranks = new Map(conflict[select.value].map((id, index) => [id, index]));
      const list = valueAt(merged, conflict.path);
      list.sort((a, b) => (ranks.get(a[conflict.orderBy]) ?? ranks.size) - (ranks.get(b[conflict.orderBy]) ?? ranks.size));
    } else setValueAt(merged, conflict.path, structuredClone(conflict[select.value]));
  }
  busy = true;
  controls();
  try {
    const saved = await (await request("reconcile", {data: merged, baseline: latest.baseline, revision: latest.revision})).json();
    applyState(saved.source ? saved : {...latest, revision: saved.revision, draft: {
      data: merged, baseline: latest.baseline, baseData: latest.source, saved_at: saved.saved_at,
    }});
    byId("merge-dialog").close();
    status("合併結果已儲存，可以繼續編輯。");
  } catch (error) { byId("merge-error").textContent = error.message; saveError(error); }
  finally { busy = false; controls(); }
}

byId("resolve").addEventListener("click", () => beginMerge());
byId("close-merge").addEventListener("click", () => { if (!busy) byId("merge-dialog").close(); });
byId("merge-dialog").addEventListener("cancel", event => { if (busy) event.preventDefault(); });
byId("save-merge").addEventListener("click", saveMerge);
async function importBackup(event) {
  const file = event.target.files[0];
  if (!file || busy) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error("備份檔太大，請確認選擇正確檔案。");
    const backup = JSON.parse(await file.text());
    if (!backup.data?.home || !backup.data?.waterproofing) throw new Error("這個檔案不是工作台的草稿備份。");
    await beginMerge(backup);
  } catch (error) { status(error.message || "無法讀取備份，請重新選擇。", true); }
  finally { event.target.value = ""; }
}
byId("import-backup").addEventListener("change", importBackup);
byId("import-manual").addEventListener("change", importBackup);
byId("dismiss-welcome").addEventListener("click", () => {
  byId("welcome").hidden = true;
  try { localStorage.setItem("huiying-welcome-dismissed", "1"); } catch {}
});

async function start() {
  try {
    try { byId("welcome").hidden = localStorage.getItem("huiying-welcome-dismissed") === "1"; } catch {}
    if (online) {
      byId("storage-description").textContent = "修改文字或管理產品，草稿會自動儲存。確認預覽後即可發布。";
      byId("publish-step").textContent = "發布到網站";
      byId("review").textContent = "檢查修改並發布";
      byId("review-description").textContent = "請確認這次的修改與預覽，按下發布後，網站會開始更新。";
      byId("export").textContent = "確認發布到網站";
      byId("footer-description").textContent = "草稿自動儲存於後台。按下發布後，網站更新進度會顯示在上方。";
      byId("advanced-link").hidden = false;
      byId("logout").hidden = false;
    }
    state = await (await request("state")).json();
    data = structuredClone(state.draft?.data || state.source);
    mergeBase = structuredClone(data);
    controls();
    refreshHome();
    renderProducts();
    if (stale()) {
      byId("recovery").hidden = false;
      status(state.draft?.unreadable ? "後台連線金鑰已更換或草稿無法讀取，請捨棄舊草稿後重新編輯。" :
        "內容已有新版本，請先備份目前草稿。", true);
    } else status(state.draft ? "已載入上次儲存的草稿，繼續編輯即可。" : "已載入來源內容。修改後會自動儲存草稿。");
    if (online) {
      try {
        const pending = JSON.parse(localStorage.getItem("huiying-pending-publication"));
        if (pending?.baseline) trackDeployment(pending);
      } catch {}
    }
  } catch (error) {
    status(error.message, true);
  }
}

start();
