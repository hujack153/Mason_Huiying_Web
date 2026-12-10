"use strict";
const password = document.getElementById("admin-password");
const toggle = document.getElementById("show-password");
if (password && toggle) toggle.addEventListener("click", () => {
  const visible = password.type === "password";
  password.type = visible ? "text" : "password";
  toggle.textContent = visible ? "隱藏密碼" : "顯示密碼";
  toggle.setAttribute("aria-pressed", String(visible));
});
