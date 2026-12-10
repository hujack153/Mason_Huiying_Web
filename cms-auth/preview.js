import {StudioError, check} from "./repository.js";

const escape = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[char]);
const rich = value => escape(value).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
const at = (value, path) => path.reduce((parent, key) => parent?.[key], value);
const pad = value => String(value).padStart(2, "0");
const englishNumbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

function image(value, fieldPath, privateMedia) {
  let path = String(value || "");
  if (/^(?:photo|floor|stone|uploads)\//.test(path)) path = "/assets/img/" + path;
  else if (path.startsWith("assets/")) path = "/" + path;
  if (!/^\/assets\/img\/[a-zA-Z0-9_./-]+\.(?:png|jpe?g|webp)$/.test(path) || path.includes("..")) {
    const error = new StudioError("請選擇網站圖片或重新上傳圖片。");
    error.fieldPath = fieldPath;
    throw error;
  }
  return privateMedia && path.startsWith("/assets/img/uploads/") ? "/admin/api/media?path=" + encodeURIComponent(path) : path;
}

function countValues(data, defaults) {
  const values = {};
  for (const [key, count] of [["WP", data.waterproofing.zh.series.filter(item => !item.archived).length],
    ["SW", data.stone?.zh.swatches.length ?? defaults?.swatches ?? 0],
    ["EPX", data.epoxy?.zh.series.filter(item => !["primer", "body"].includes(item.id)).length ?? defaults?.systems ?? 0]]) {
    const zh = count <= 10 ? "零一二三四五六七八九十"[count] : count < 20 ? "十" + "零一二三四五六七八九十"[count - 10] : String(count);
    const en = englishNumbers[count] || String(count);
    values[`__STUDIO_N_${key}__`] = String(count);
    values[`__STUDIO_N_${key}_ZH__`] = zh;
    values[`__STUDIO_N_${key}_EN__`] = en[0].toUpperCase() + en.slice(1);
    values[`__STUDIO_n_${key}_en__`] = en;
  }
  return values;
}

function brief(value, lang) {
  const separator = lang === "zh" ? "。" : ". ";
  const index = value.indexOf(separator);
  return rich(index < 0 ? value : value.slice(0, index + separator.length));
}

export function renderPreview(bundle, body, {privateMedia = true} = {}) {
  const {lang, page} = body;
  check(bundle?.version === 2 && bundle.lang === lang, "預覽版本尚未準備完成，請重新整理後再試。");
  const data = structuredClone(body.data);
  data.company ||= bundle.defaults.company;
  data.media ||= bundle.defaults.media;
  if (data.epoxy?.[lang]) {
    const systems = data.epoxy[lang].series.filter(item => !["primer", "body"].includes(item.id)).length;
    const zh = systems <= 10 ? "零一二三四五六七八九十"[systems] : String(systems);
    const en = englishNumbers[systems] || String(systems);
    const words = new RegExp("\\b(?:" + englishNumbers.join("|") + "|\\d+)(?=(?: epoxy flooring)? systems\\b)", "gi");
    for (const key of ["title", "desc", "lead", "series_h2", "series_p"]) {
      data.epoxy[lang][key] = lang === "zh" ? data.epoxy[lang][key].replace(/(?:[零一二三四五六七八九十百]+|\d+)(?=套)/g, zh) :
        data.epoxy[lang][key].replace(words, match => match[0] === match[0].toUpperCase() ? en[0].toUpperCase() + en.slice(1) : en);
    }
  }
  const entry = ["articles", "solutions"].includes(page) ? data[page]?.[lang]?.find(item => item.slug === body.entry) : undefined;
  if (["articles", "solutions"].includes(page)) check(entry, "請選擇要預覽的頁面。");
  const key = page === "solutions" ? "solutions/" + entry.slug : page;
  check(Object.hasOwn(bundle.pages, key), "這個分類目前沒有可預覽的頁面。");
  const context = {...data, entry};
  const counts = countValues(data, bundle.defaultCounts);
  function render(template, extra = {}, htmlValues = {}) {
    const scope = {...context, ...extra};
    return template.replace(/__STUDIO_[A-Za-z0-9_]+__/g, (token, offset) => {
      if (Object.hasOwn(htmlValues, token)) return htmlValues[token];
      if (Object.hasOwn(counts, token)) return counts[token];
      const field = bundle.fields[token];
      check(field, "預覽範本需要更新，請聯絡維護人員。");
      let value = at(scope, field.path);
      if (field.mode === "image") return escape(image(value, field.path, privateMedia));
      if (field.mode === "international") value = String(value || "").replace(/^0/, "+886-");
      // Tokens occurring in metadata/attributes must never receive markup.
      const inTag = template.lastIndexOf("<", offset) > template.lastIndexOf(">", offset);
      if (inTag || ["plain", "international"].includes(field.mode)) return escape(value);
      if (field.mode === "heading") return escape(value).replace(/\r?\n/g, "<br>");
      return rich(value);
    });
  }
  const fragments = bundle.fragments;
  function rows(kind) {
    let number = 0;
    const items = data[kind]?.[lang]?.series || [];
    return items.filter(item => !item.archived).map(item => {
      const base = kind === "epoxy" && ["primer", "body"].includes(item.id);
      return render(fragments[kind + "Row"], {item: {...item, tagline: item.tagline ?? item.tag ?? ""}}, {
        __STUDIO_NUMBER__: base ? (lang === "zh" ? "基礎" : "Base") : pad(++number),
        __STUDIO_BRIEF__: brief(item.desc, lang),
        __STUDIO_FEATURES_HTML__: item.feat.map(value => "<li>" + rich(value) + "</li>").join(""),
        __STUDIO_SPEC_HTML__: (item.spec || []).map(row => "<div><span>" + rich(row.k) + "</span><b>" + rich(row.v) + "</b></div>").join(""),
      });
    }).join("");
  }
  function table(kind, value, number) {
    const rows = (value?.rows || []).map(row => row.cells || []).filter(cells => cells.some(cell => cell.trim()));
    if (!rows.length) return "";
    return render(fragments[kind + "Table"], {}, {
      __STUDIO_TABLE_HEAD_HTML__: (value.head || []).map(value => "<th>" + rich(value) + "</th>").join(""),
      __STUDIO_TABLE_ROWS_HTML__: rows.map(cells => "<tr>" + cells.map(value => "<td>" + rich(value) + "</td>").join("") + "</tr>").join(""),
    }).replaceAll("§ 1.", "§ " + number + ".");
  }
  function sections(kind, entries) {
    return entries.map((section, index) => {
      const number = index + 1;
      const paragraphs = (section.p || []).filter(value => value.trim()).map(value => "<p>" + rich(value) + "</p>").join("");
      const listed = (section.list || []).filter(value => value.trim());
      const list = listed.length ? render(fragments[kind + "List"], {}, {
        __STUDIO_LIST_HTML__: listed.map(value => "<li>" + rich(value) + "</li>").join(""),
      }).replaceAll("§ 1.", "§ " + number + ".") : "";
      const tabular = table(kind, section.table, number);
      const link = section.link?.text && section.link?.href ? '<p style="margin-top:16px"><a class="btn line" aria-disabled="true">' + rich(section.link.text) + "</a></p>" : "";
      const main = render(fragments[kind + "Section"], {}, {
        __STUDIO_SECTION_HEADING__: rich(section.h), __STUDIO_PARAGRAPHS__: paragraphs,
        __STUDIO_SECTION_BODY__: paragraphs + list + tabular + link,
      }).replaceAll("§ 1.", "§ " + number + ".");
      return kind === "article" ? main + list + tabular : main;
    }).join("");
  }
  const html = {};
  if (["waterproofing", "epoxy"].includes(page)) {
    const items = data[page][lang].series.filter(item => !item.archived);
    html.__STUDIO_JUMP__ = items.map(item => '<a href="#' + escape(item.id) + '">' + rich(item.name) + "</a>").join("");
    html.__STUDIO_ROWS__ = rows(page);
    if (page === "epoxy") html.__STUDIO_QA__ = data.epoxy[lang].faq.map(item => "<details><summary>" + rich(item.q) + '</summary><div class="a">' + rich(item.a) + "</div></details>").join("");
  }
  if (page === "stone") {
    html.__STUDIO_SWATCHES__ = data.stone[lang].swatches.map(item => render(fragments.swatch, {item})).join("");
    data.stone[lang].products.forEach((item, index) => {
      html[`__STUDIO_STONE_FEATURES_${index}__`] = item.feat.map(value => "<li>" + rich(value) + "</li>").join("");
      html[`__STUDIO_STONE_BRIEF_${index}__`] = brief(item.desc, lang);
    });
  }
  if (["articles", "solutions"].includes(page)) {
    const kind = page === "articles" ? "article" : "solution";
    const all = data[page][lang].filter(item => !item.draft || item.slug === entry.slug);
    html.__STUDIO_BODY__ = sections(kind, entry.sections);
    html.__STUDIO_RELATED__ = all.map((item, index) => item.slug === entry.slug ? "" : render(fragments[kind + "Related"], {
      item: {...item, desc: item.desc.slice(0, kind === "article" ? 58 : 56)},
    }, {__STUDIO_ITEM_NUMBER__: pad(index + 1)})).join("");
    const index = all.findIndex(item => item.slug === entry.slug);
    html.__STUDIO_ARTICLE_NUMBER__ = pad(index + 1);
    html.__STUDIO_PHOTO_NUMBER__ = String(index + 31);
  }
  if (page === "insights") html.__STUDIO_POSTS__ = data.articles[lang].filter(item => !item.draft).map((item, index) => render(fragments.articleCard, {item}, {__STUDIO_ITEM_NUMBER__: pad(index + 1)})).join("");
  return render(bundle.pages[key], {}, html);
}
