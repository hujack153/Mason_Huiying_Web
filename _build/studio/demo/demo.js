// This lesson has no production data adapter, storage, uploads or network requests.
const SAMPLE = {title: "為每一個工程，\n配出對的材料", product: {name: "示範防水底漆", use: "屋頂與牆面打底", hidden: false}};
const SECTION_NAMES = {home: "首頁文字", product: "範例產品"};

export function createPractice() {
  let draft = structuredClone(SAMPLE), published = structuredClone(SAMPLE);
  let step = 0, finished = false, phone = false;
  let completed = [false, false, false], skipped = [false, false, false];
  let productSaved = false, hiddenOnce = false, restored = false;
  let chosen = [], history = [], message = "第一步，試著修改首頁主標。";
  function snapshot() { history.push(structuredClone(draft)); if (history.length > 20) history.shift(); }
  function changes() {
    return [...(draft.title !== published.title ? ["home"] : []),
      ...(JSON.stringify(draft.product) !== JSON.stringify(published.product) ? ["product"] : [])];
  }
  function ready() {
    if (step === 0) return Boolean(draft.title.trim() && draft.title !== SAMPLE.title);
    if (step === 1) return productSaved && hiddenOnce && restored;
    return completed[2];
  }
  function go(next) {
    step = Math.max(0, Math.min(2, next)); finished = false;
    if (step === 2) chosen = changes();
    message = ["修改主標後，範例會自動存成練習草稿。", "改好範例產品後儲存，再試著隱藏與恢復。", "先看手機預覽，再選擇本次模擬發布的內容。"][step];
  }
  return {
    read() { return structuredClone({draft, published, step, finished, phone, completed, skipped, productSaved, hiddenOnce, restored, chosen, changes: changes(), ready: ready(), canUndo: Boolean(history.length), message}); },
    setTitle(value) {
      snapshot(); draft.title = String(value).slice(0, 160); completed[0] = Boolean(draft.title.trim() && draft.title !== SAMPLE.title);
      message = draft.title.trim() ? "練習草稿已儲存，尚未上線。" : "請先填寫首頁主標。";
    },
    setProduct(key, value) {
      if (!["name", "use"].includes(key)) return;
      snapshot(); draft.product[key] = String(value).slice(0, key === "name" ? 120 : 300);
      productSaved = false; completed[1] = false; message = "範例產品有修改，請按「儲存範例產品」。";
    },
    saveProduct() {
      if (!draft.product.name.trim() || !draft.product.use.trim()) { message = "請填寫產品名稱及適用部位。"; return false; }
      if (draft.product.name === SAMPLE.product.name && draft.product.use === SAMPLE.product.use) {
        message = "先改一個產品名稱或適用部位，再練習儲存。"; return false;
      }
      productSaved = true; completed[1] = hiddenOnce && restored;
      message = "範例產品已儲存到練習草稿，尚未上線。"; return true;
    },
    toggleProduct() {
      snapshot(); draft.product.hidden = !draft.product.hidden;
      if (draft.product.hidden) { hiddenOnce = true; restored = false; }
      else if (hiddenOnce) restored = true;
      completed[1] = productSaved && hiddenOnce && restored;
      message = draft.product.hidden ? "範例產品已在練習草稿中隱藏，再按一次可恢復。" : "範例產品已恢復顯示，正式操作還需要發布才生效。";
    },
    undo() {
      if (!history.length) return;
      draft = history.pop(); productSaved = false; completed[0] = Boolean(draft.title.trim() && draft.title !== SAMPLE.title);
      completed[1] = false; message = "已復原上一步練習操作。";
    },
    go,
    next(skip = false) {
      if (!skip && !ready()) { message = "先完成這一步的練習，或選擇略過。"; return false; }
      if (skip && !ready()) skipped[step] = true;
      else completed[step] = true;
      if (step === 2) { finished = true; message = "練習已結束，正式網站沒有任何變更。"; }
      else go(step + 1);
      return true;
    },
    select(section, checked) {
      if (!changes().includes(section)) return;
      chosen = checked ? [...new Set([...chosen, section])] : chosen.filter(item => item !== section);
    },
    viewport(mobile) { phone = Boolean(mobile); },
    publish() {
      if (step !== 2 || !chosen.length || !draft.title.trim() || !draft.product.name.trim() || !draft.product.use.trim()) {
        message = "請先完成範例內容，並選擇至少一個模擬發布分類。"; return false;
      }
      if (chosen.includes("home")) published.title = draft.title;
      if (chosen.includes("product")) published.product = structuredClone(draft.product);
      completed[2] = true; finished = true;
      message = "模擬網站已更新。正式網站沒有任何變更。"; return true;
    },
  };
}

export function bindPractice(doc) {
  let practice = createPractice();
  const el = id => doc.getElementById(id);
  const ids = ["home", "product", "publish"];
  function list(id, messages) {
    el(id).replaceChildren(...messages.map(text => { const li = doc.createElement("li"); li.textContent = text; return li; }));
  }
  function render(focus = false) {
    const state = practice.read();
    el("practice-status").textContent = state.message;
    for (const [index, id] of ids.entries()) {
      el(id + "-lesson").hidden = state.finished || index !== state.step;
      el("lesson-" + id).setAttribute("aria-current", !state.finished && index === state.step ? "step" : "false");
      el("lesson-" + id + "-state").textContent = state.completed[index] ? "已完成" : state.skipped[index] ? "已略過" : index === state.step && !state.finished ? "練習中" : "尚未練習";
    }
    el("practice-title").value = state.draft.title;
    el("home-preview-title").textContent = state.draft.title || "在左側輸入首頁主標";
    el("home-save-state").textContent = state.completed[0] ? "練習草稿已儲存，尚未上線" : "改一句文字，就會自動儲存練習草稿";
    el("practice-undo").disabled = !state.canUndo;
    el("practice-product-name").value = state.draft.product.name;
    el("practice-product-use").value = state.draft.product.use;
    el("product-preview-name").textContent = state.draft.product.name || "請填寫產品名稱";
    el("product-preview-use").textContent = state.draft.product.use;
    el("product-visibility").textContent = state.draft.product.hidden ? "練習草稿中隱藏" : "練習草稿中顯示";
    el("practice-product-toggle").textContent = state.draft.product.hidden ? "恢復範例產品顯示" : "隱藏範例產品";
    el("product-save-state").textContent = state.productSaved ? "範例產品已儲存，尚未上線" : "修改後請儲存範例產品";
    for (const [id, done] of [["edit", state.productSaved], ["hide", state.hiddenOnce], ["restore", state.restored]]) el("product-" + id + "-check").classList.toggle("done", done);
    el("publish-preview-wrap").classList.toggle("phone", state.phone);
    el("practice-desktop").setAttribute("aria-pressed", String(!state.phone));
    el("practice-mobile").setAttribute("aria-pressed", String(state.phone));
    el("publish-preview-title").textContent = state.draft.title;
    el("publish-preview-product").textContent = state.draft.product.hidden ? "範例產品目前隱藏" : state.draft.product.name;
    for (const id of ["home", "product"]) {
      el("publish-" + id + "-row").hidden = !state.changes.includes(id);
      el("practice-publish-" + id).checked = state.chosen.includes(id);
    }
    el("publish-empty").hidden = Boolean(state.changes.length);
    list("practice-publish-summary", state.chosen.length ? state.chosen.map(id => SECTION_NAMES[id]) : ["尚未選取內容"]);
    const retained = state.changes.filter(id => !state.chosen.includes(id));
    list("practice-retained-summary", retained.length ? retained.map(id => SECTION_NAMES[id]) : ["沒有其他待發布修改"]);
    el("practice-publish").disabled = !state.chosen.length;
    el("practice-back").disabled = state.step === 0;
    el("practice-next").disabled = !state.ready;
    el("practice-next").hidden = state.step === 2;
    el("practice-skip").textContent = state.step === 2 ? "結束練習，不模擬發布" : "略過這一步";
    el("lesson-navigation").hidden = state.finished;
    el("practice-complete").hidden = !state.finished;
    el("complete-message").textContent = state.completed[2] ? "模擬發布完成。這次練習只更新範例，正式網站與正式草稿都沒有變更。" : "你已離開練習步驟。可以隨時再回來練習，正式網站與正式草稿都沒有變更。";
    list("practice-completed-tasks", ids.map((id, index) => ["修改首頁文字", "管理範例產品", "預覽與模擬發布"][index] + (state.completed[index] ? "：已練習" : "：尚未完成")));
    if (focus) el(state.finished ? "complete-heading" : ids[state.step] + "-heading").focus();
  }
  function on(id, event, action) { el(id).addEventListener(event, target => { action(target); render(event === "click" && ["practice-back", "practice-next", "practice-skip", "practice-restart", "practice-again", "practice-publish", ...ids.map(id => "lesson-" + id)].includes(id)); }); }
  on("practice-title", "input", event => practice.setTitle(event.target.value));
  on("practice-product-name", "input", event => practice.setProduct("name", event.target.value));
  on("practice-product-use", "input", event => practice.setProduct("use", event.target.value));
  on("practice-undo", "click", () => practice.undo());
  on("practice-product-save", "click", () => practice.saveProduct());
  on("practice-product-toggle", "click", () => practice.toggleProduct());
  on("practice-back", "click", () => practice.go(practice.read().step - 1));
  on("practice-next", "click", () => practice.next());
  on("practice-skip", "click", () => practice.next(true));
  on("practice-publish", "click", () => practice.publish());
  on("practice-desktop", "click", () => practice.viewport(false));
  on("practice-mobile", "click", () => practice.viewport(true));
  for (const id of ["home", "product"]) on("practice-publish-" + id, "change", event => practice.select(id, event.target.checked));
  for (const [index, id] of ids.entries()) on("lesson-" + id, "click", () => practice.go(index));
  for (const id of ["practice-restart", "practice-again"]) on(id, "click", () => { practice = createPractice(); });
  render();
  return {read: () => practice.read()};
}

if (typeof document !== "undefined") bindPractice(document);
