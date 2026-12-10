(function () {
  "use strict";
  var form = document.getElementById("enq");
  if (!form) return;
  var english = form.dataset.lang === "en";
  var words = english ? {
    subject: "Project enquiry", sending: "Sending your enquiry…",
    submit: "Submit enquiry", received: "Your enquiry has been received. Reference ",
    complete: "Our team will contact you during business hours.",
    failed: "Please keep this page open and try again, or use an email option below.",
    timeout: "The connection timed out and receipt is unconfirmed. Retrying unchanged details will not create a duplicate.",
    copied: "Enquiry text copied.", copyFailed: "Copying was unavailable. Please select and copy the text below.",
    labels: ["Company", "Contact", "Telephone", "Email", "Subject", "Location / area / programme"],
  } : {
    subject: "工程詢價單", sending: "正在送出詢價…", submit: "送出詢價",
    received: "已收到您的詢價，受理編號 ", complete: "我們會於洽詢時間聯絡您。",
    failed: "請保留此頁並重試，或使用下方的郵件方式聯絡。",
    timeout: "連線逾時，目前無法確認是否已受理。以相同內容重試，不會重複建立詢價。",
    copied: "詢價內容已複製。", copyFailed: "目前無法自動複製，請選取下方文字後複製。",
    labels: ["公司／單位", "聯絡人", "電話", "電子信箱", "詢問項目", "施作部位／面積／工期"],
  };
  var fields = ["company", "person", "phone", "email", "topic", "detail"];
  var submit = document.getElementById("enqSubmit");
  var message = document.getElementById("enqStatus");
  var requestId = "";
  var signature = "";
  var received = false;
  var sending = false;
  var serviceAvailable = true;
  try {
    var parameters = new URL(location.href).searchParams;
    var category = parameters.get("category");
    var item = (parameters.get("item") || "").slice(0, 200).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (["waterproofing", "stone", "epoxy", "sample", "other"].indexOf(category) >= 0) {
      form.elements.topic.value = category;
    }
    if (item) {
      form.elements.detail.value = (english ? "Material / application: " : "詢問材料／施作部位：") + item + "\n";
    }
    var context = document.getElementById("enqContext");
    if (context && (item || form.elements.topic.value)) {
      context.hidden = false;
      context.textContent = (english ? "Your selection is filled in below. You can change it before sending." : "已帶入您選擇的材料或部位，可在下方修改後送出。") + (item ? " " + item : "");
    }
  } catch (error) {}
  function mailFallback() {
    var options = document.querySelector(".email-options");
    if (options) options.open = true;
  }
  fetch("/api/inquiries").then(function (response) { return response.json(); }).then(function (result) {
    if (result.available !== false) return;
    serviceAvailable = false;
    submit.disabled = true;
    feedback(english ? "Online enquiries are being prepared. Please use an email option below or call us." :
      "站內詢價目前尚未開放，請使用下方的郵件方式或電話與我們聯絡。");
    mailFallback();
  }).catch(function () {});

  function values() {
    var data = {lang: form.dataset.lang, website: form.elements.website.value};
    fields.forEach(function (name) { data[name] = form.elements[name].value.trim(); });
    var topic = form.elements.topic;
    if (topic.value && topic.options) data.topic = topic.options[topic.selectedIndex].textContent.trim();
    return data;
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(bytes, function (byte, index) {
      return ([4, 6, 8, 10].indexOf(index) >= 0 ? "-" : "") + byte.toString(16).padStart(2, "0");
    }).join("");
  }
  function mail() {
    var data = values();
    return {
      subject: "[" + words.subject + "] " + data.topic + " - " + data.company,
      body: fields.map(function (name, index) { return words.labels[index] + ": " + data[name]; }).join("\n"),
    };
  }
  function feedback(text, error) {
    message.textContent = text;
    message.classList.toggle("error", Boolean(error));
  }
  form.addEventListener("input", function () {
    if (!serviceAvailable || sending) return;
    if (JSON.stringify(values()) !== signature) {
      received = false;
      submit.disabled = false;
      message.textContent = "";
    }
  });
  form.addEventListener("change", function () {
    if (!serviceAvailable || sending) return;
    if (JSON.stringify(values()) !== signature) {
      received = false;
      submit.disabled = false;
      message.textContent = "";
    }
  });
  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!form.reportValidity() || submit.disabled || received || sending) return;
    var data = values();
    var current = JSON.stringify(data);
    if (signature !== current) { signature = current; requestId = uuid(); }
    data.requestId = requestId;
    var controls = Array.from(form.querySelectorAll("input, select, textarea"));
    controls.forEach(function (control) { control.disabled = true; });
    submit.disabled = true;
    sending = true;
    var controller = new AbortController();
    var timer;
    var timedOut = false;
    feedback(words.sending);
    try {
      var pending = (async function () {
        var response = await fetch("/api/inquiries", {
          method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data), signal: controller.signal,
        });
        var result;
        try { result = await response.json(); }
        catch { throw new Error(words.failed); }
        if (!response.ok || typeof result.receipt !== "string") throw new Error(result.error || words.failed);
        return result;
      })();
      var timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () {
          timedOut = true;
          reject(new Error(words.timeout));
          controller.abort();
        }, 20000);
      });
      var result = await Promise.race([pending, timeout]);
      received = true;
      feedback(words.received + result.receipt + (english ? ". " : "。") + words.complete);
    } catch (error) {
      var detail = timedOut ? words.timeout + " " : (error.message && error.message !== "Failed to fetch" && error.message !== words.failed ? error.message + " " : "");
      feedback(detail + words.failed, true);
      mailFallback();
    } finally {
      clearTimeout(timer);
      sending = false;
      controls.forEach(function (control) { control.disabled = false; });
      submit.disabled = received || !serviceAvailable;
    }
  });
  document.getElementById("enqGmail").addEventListener("click", function () {
    if (!form.reportValidity()) return;
    var text = mail();
    window.open("https://mail.google.com/mail/?view=cm&fs=1&tf=1&to=" + encodeURIComponent(form.dataset.recipient) +
      "&su=" + encodeURIComponent(text.subject) + "&body=" + encodeURIComponent(text.body), "_blank", "noopener");
  });
  document.getElementById("enqMail").addEventListener("click", function () {
    if (!form.reportValidity()) return;
    var text = mail();
    location.href = "mailto:" + form.dataset.recipient + "?subject=" + encodeURIComponent(text.subject) +
      "&body=" + encodeURIComponent(text.body);
  });
  document.getElementById("enqCopy").addEventListener("click", async function () {
    var packed = mail();
    var text = packed.subject + "\n\n" + packed.body + "\n\n" + form.dataset.recipient;
    var note = document.getElementById("enqCopyStatus");
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        var temporary = document.createElement("textarea");
        temporary.value = text;
        document.body.append(temporary);
        temporary.select();
        var copied = document.execCommand("copy");
        temporary.remove();
        if (!copied) throw new Error("Copy unavailable");
      }
      note.replaceChildren(words.copied);
    } catch {
      var manual = document.createElement("textarea");
      manual.value = text;
      manual.readOnly = true;
      manual.rows = 8;
      manual.setAttribute("aria-label", english ? "Enquiry text to copy" : "待複製的詢價內容");
      note.replaceChildren(words.copyFailed, manual);
      manual.focus();
      manual.select();
    }
  });
})();
