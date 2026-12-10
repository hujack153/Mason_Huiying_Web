import schemas from "./content-schema.json" with {type: "json"};
import {check, same, StudioError} from "./repository.js";

export {schemas};
export const LANGS = ["zh", "en"];
export const SECTIONS = ["home", "waterproofing", "company", "media", "stone", "epoxy", "articles", "solutions"];
export const DEFAULT_MEDIA = {home: Object.fromEntries(LANGS.map(lang =>
  [lang, {hero: "/assets/img/photo/hero-2.jpg", alt: ""}]))};
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function sourceFromFiles(files) {
  const data = Object.fromEntries(SECTIONS.map(section => [section, {}]));
  data.media = structuredClone(DEFAULT_MEDIA);
  data.articles = {zh: [], en: []};
  data.solutions = {zh: [], en: []};
  for (const [path, value] of Object.entries(files)) {
    if (path === "content/company.json") data.company = value;
    else if (path === "content/site-media.json") data.media = value;
    else {
      const match = path.match(/^content\/(zh|en)\/(home|waterproofing|stone|epoxy|articles\/[a-z0-9-]+|solutions\/[a-z0-9-]+)\.json$/);
      if (!match) continue;
      const [kind, code] = match[2].split("/");
      if (code) data[kind][match[1]].push({...value, slug: code});
      else data[kind][match[1]] = value;
    }
  }
  for (const kind of ["articles", "solutions"]) {
    for (const lang of LANGS) data[kind][lang].sort((a, b) => a.slug.localeCompare(b.slug));
  }
  return data;
}
export function filesFromSource(data) {
  const files = {};
  for (const section of SECTIONS) {
    if (data[section] === undefined) continue;
    if (section === "company") files["content/company.json"] = data.company;
    else if (section === "media") files["content/site-media.json"] = data.media;
    else {
      for (const lang of LANGS) {
        if (["articles", "solutions"].includes(section)) {
          for (const entry of data[section][lang]) files[`content/${lang}/${section}/${entry.slug}.json`] = entry;
        } else files[`content/${lang}/${section}.json`] = data[section][lang];
      }
    }
  }
  return files;
}
export function contentPath(path) {
  return path === "content/company.json" || path === "content/site-media.json" ||
    /^content\/(zh|en)\/(home|waterproofing|stone|epoxy|articles\/[a-z0-9-]+|solutions\/[a-z0-9-]+)\.json$/.test(path);
}
function validText(value) { return typeof value === "string" && value.length <= 10000 && !value.includes("\0"); }
function safeImage(value) {
  return typeof value === "string" && (/^\/?assets\/img\/[a-zA-Z0-9_./-]+\.(?:png|jpe?g|webp)$/.test(value) && !value.includes(".."));
}
const fieldNames = {
  home: "首頁文字", waterproofing: "防水產品", company: "公司資訊", media: "網站圖片", stone: "仿石塗料", epoxy: "環氧地坪", articles: "技術文章", solutions: "施作部位",
  zh: "中文", en: "英文", products: "塗層產品", steps: "施工步驟", swatches: "色卡", series: "系統", sections: "內容段落",
  name: "名稱", title: "頁面標題", desc: "內容說明", lead: "開頭介紹", kw: "搜尋關鍵字", h1: "頁面大標題", intro: "導言",
  h: "段落標題", p: "段落文字", list: "條列內容", table: "表格", head: "表格欄位", rows: "資料列", cells: "儲存格",
  spec: "規格", k: "規格項目", v: "規格數值", feat: "產品特點", faq: "常見問題", q: "問題", a: "回答", use: "適用部位",
  href: "連結網址", link: "段落連結", text: "顯示文字", hero: "主圖", img: "圖片", photo: "照片", alt: "圖片說明", date: "發布日期",
  tag: "簡短介紹", tagline: "簡短介紹", code: "色號", qty: "建議用量", pack: "包裝", tool: "施工工具", gap: "施工間隔", step: "步驟代號",
  photocap: "照片說明", nav: "選單名稱", slug: "頁面代號", id: "系統代號", draft: "草稿狀態", archived: "顯示設定",
};
function fieldCheck(condition, message, path) {
  if (condition) return;
  const label = path.map(key => typeof key === "number" ? "第 " + (key + 1) + " 項" : fieldNames[key] || "內容").join(" ／ ");
  const error = new StudioError(label ? label + "：" + message : message);
  error.fieldPath = path;
  throw error;
}
function schemaCheck(value, schema, path, complete) {
  const ensure = (condition, message, suffix = []) => fieldCheck(condition, message, [...path, ...suffix]);
  if (value === null) { ensure(schema.nullable || schema.type === "null", "請填寫內容。"); return; }
  ensure(schema.type !== "null", "目前為固定的系統設定。");
  if (schema.type === "object") {
    ensure(value && !Array.isArray(value) && typeof value === "object", "內容格式不正確。");
    ensure(Object.keys(value).every(key => Object.hasOwn(schema.fields, key) || key === "draft"), "包含無法辨識的欄位。");
    for (const key of schema.required) ensure(Object.hasOwn(value, key), "缺少必要欄位。", [key]);
    for (const [key, item] of Object.entries(value)) {
      if (key === "draft") { ensure(typeof item === "boolean", "草稿設定不正確。", [key]); continue; }
      schemaCheck(item, schema.fields[key], [...path, key], complete);
      if (["img", "hero", "photo"].includes(key) && typeof item === "string") {
        ensure(safeImage(item) || slug.test(item) || /^(?:photo|floor|stone|uploads)\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp)$/.test(item), "請使用網站圖片或上傳圖片。", [key]);
      }
      if (key === "href" && item) {
        ensure(!/[\u0000-\u001f\u007f]/.test(item), "網址不可包含隱藏控制字元。", [key]);
        let parsed;
        try { parsed = new URL(item, "https://huiyingmaterials.com/"); } catch { ensure(false, "網址格式不正確。", [key]); }
        ensure(["https:", "http:", "mailto:", "tel:"].includes(parsed.protocol), "請使用網站、Email 或電話連結。", [key]);
      }
    }
    if (complete && Object.hasOwn(value, "name")) ensure(value.name.trim(), "請填寫名稱。", ["name"]);
  } else if (schema.type === "array") {
    ensure(Array.isArray(value) && value.length <= 200, "請使用不超過 200 項的清單。");
    value.forEach((item, index) => schemaCheck(item, schema.item, [...path, index], complete));
  } else if (schema.type === "string") {
    ensure(validText(value), "請輸入不超過 10,000 字的文字，使用 **文字** 可以標示粗體。");
  } else if (schema.type === "number") ensure(Number.isFinite(value), "請輸入有效數字。");
  else if (schema.type === "boolean") ensure(typeof value === "boolean", "設定格式不正確。");
}
export function selectedSections(data, sections) {
  const chosen = sections === undefined ? Object.keys(data) : sections;
  check(Array.isArray(chosen) && chosen.length && chosen.every(section => SECTIONS.includes(section) && Object.hasOwn(data, section)),
    "請選擇要發布的內容。");
  return [...new Set(chosen)];
}
export function validate(data, complete = false, sections) {
  check(data && !Array.isArray(data) && typeof data === "object" &&
    Object.keys(data).every(section => SECTIONS.includes(section)) && data.home && data.waterproofing, "內容格式錯誤。");
  const chosen = new Set(complete ? selectedSections(data, sections) : []);
  for (const kind of ["home", "waterproofing"]) {
    check(data[kind] && Object.keys(data[kind]).sort().join() === "en,zh", "需要中文與英文內容。");
  }
  const ids = {}, visibility = {};
  for (const lang of LANGS) {
    const home = data.home[lang];
    check(home && Object.keys(home).sort().join() === "h1,lead" && Object.values(home).every(validText), "首頁文字格式錯誤或過長。");
    if (chosen.has("home")) check(Object.values(home).every(value => value.trim()), "請填寫首頁標題和引言。");
    const catalog = data.waterproofing[lang];
    check(catalog && Object.keys(catalog).join() === "series" && Array.isArray(catalog.series) && catalog.series.length <= 200, "產品清單格式錯誤。");
    ids[lang] = []; visibility[lang] = [];
    for (const item of catalog.series) {
      check(item && Object.keys(item).every(key => ["id", "name", "tagline", "desc", "use", "feat", "spec", "archived"].includes(key)), "產品欄位格式錯誤。");
      check(typeof item.id === "string" && item.id.length <= 64 && slug.test(item.id), "產品代號格式錯誤。");
      check(item.archived === undefined || typeof item.archived === "boolean", "產品顯示設定格式錯誤。");
      check(["name", "tagline", "desc", "use"].every(key => validText(item[key])), "產品文字格式錯誤。");
      check(Array.isArray(item.feat) && item.feat.length <= 100 && item.feat.every(validText), "產品特點格式錯誤。");
      check(Array.isArray(item.spec) && item.spec.length <= 100 && item.spec.every(row =>
        row && Object.keys(row).sort().join() === "k,v" && validText(row.k) && validText(row.v)), "產品規格格式錯誤。");
      ids[lang].push(item.id); visibility[lang].push(Boolean(item.archived));
      if (chosen.has("waterproofing") && !item.archived) {
        check(["name", "tagline", "desc", "use"].every(key => item[key].trim()), (item.name || "產品") + "的中英文必要內容尚未填齊。");
        check(item.spec.every(row => row.k.trim() && row.v.trim()), "產品規格的項目與數值需要一起填寫。");
      }
    }
    check(new Set(ids[lang]).size === ids[lang].length, "產品代號重複。");
  }
  if (chosen.has("waterproofing")) {
    check(same(ids.zh, ids.en) && same(visibility.zh, visibility.en), "中英文產品與排序、顯示設定需要一致。");
  }
  if (data.company) {
    const keys = ["name_zh", "name_en", "tax_id", "tel1", "tel2", "fax", "email", "postcode", "address_zh", "address_en", "ld_street", "ld_district", "ld_city"];
    check(Object.keys(data.company).length === keys.length && keys.every(key => validText(data.company[key]) &&
      !/[<>"\\%\r\n]/.test(data.company[key])), "公司資訊請填寫一般文字，勿加入程式碼或換行。");
    if (chosen.has("company")) {
      check(["name_zh", "name_en", "tel1", "email", "address_zh", "address_en"].every(key => data.company[key].trim()), "公司名稱、主要電話、信箱及地址尚未填齊。");
      fieldCheck(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.company.email), "請填寫有效的公司信箱。", ["company", "email"]);
    }
  }
  if (data.media) {
    check(data.media.home && Object.keys(data.media).join() === "home" && Object.keys(data.media.home).sort().join() === "en,zh", "首頁圖片格式不正確。");
    for (const lang of LANGS) check(Object.keys(data.media.home[lang]).sort().join() === "alt,hero" &&
      safeImage(data.media.home[lang].hero) && validText(data.media.home[lang].alt), "請選擇有效的首頁圖片並填寫圖片說明。");
  }
  for (const kind of ["stone", "epoxy", "articles", "solutions"]) {
    if (!data[kind]) continue;
    check(Object.keys(data[kind]).sort().join() === "en,zh", "中英文內容格式不正確。");
    for (const lang of LANGS) {
      const entries = ["articles", "solutions"].includes(kind) ? data[kind][lang] : [data[kind][lang]];
      check(Array.isArray(entries) && entries.length <= 200, "內容清單格式不正確。");
      const slugs = new Set();
      for (const entry of entries) {
        schemaCheck(entry, schemas[kind], [kind, lang, ...(["articles", "solutions"].includes(kind) ? [entries.indexOf(entry)] : [])], chosen.has(kind) && !entry.draft);
        if (["articles", "solutions"].includes(kind)) {
          check(slug.test(entry.slug) && !slugs.has(entry.slug), "頁面代號不能重複，請使用英文小寫與數字。");
          slugs.add(entry.slug);
          if (chosen.has(kind) && !entry.draft) {
            for (const key of ["title", "lead"]) fieldCheck((entry[key] || "").trim(), "請填寫必要內容。", [kind, lang, entries.indexOf(entry), key]);
            if (kind === "articles") fieldCheck(/^\d{4}-\d{2}-\d{2}$/.test(entry.date) && Number.isFinite(Date.parse(entry.date)), "請填寫有效的文章日期。", [kind, lang, entries.indexOf(entry), "date"]);
          }
        }
      }
      if (kind === "solutions") {
        const supported = ["roof-waterproofing", "bathroom-waterproofing", "basement-waterproofing", "exterior-wall-coating", "parking-floor"];
        check(entries.every(entry => supported.includes(entry.slug)), "施作部位請使用網站既有的五個頁面。");
        if (chosen.has(kind)) check(entries.length === supported.length, "五個施作部位頁面需要一併保留。");
      }
      if (kind === "epoxy") {
        const series = entries[0].series;
        const codes = series.map(item => item.id);
        check(codes.every(code => typeof code === "string" && slug.test(code)) && new Set(codes).size === codes.length, "環氧系統代號不能重複。");
        if (chosen.has(kind)) check(codes.includes("primer") && codes.includes("body"), "請保留環氧底塗與中塗基礎層。");
      }
      if (kind === "stone") {
        const swatches = entries[0].swatches;
        const codes = swatches.map(item => item.code);
        check(codes.every(code => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/.test(code)) &&
          new Set(codes).size === codes.length, "色卡色號請使用不重複的英文、數字及連字號。");
        check(entries[0].products.length === 5 && entries[0].steps.length === 7,
          "塗層與施工工序對應技術圖，請保留既有五層與七道工序。");
      }
    }
    if (chosen.has(kind) && kind === "epoxy") check(same(data.epoxy.zh.series.map(item => item.id),
      data.epoxy.en.series.map(item => item.id)), "環氧系統的中英文代號與排序需要一致。");
    if (chosen.has(kind) && kind === "stone") check(same(data.stone.zh.swatches.map(item => item.code),
      data.stone.en.swatches.map(item => item.code)), "色卡的中英文色號與排序需要一致。");
  }
}
