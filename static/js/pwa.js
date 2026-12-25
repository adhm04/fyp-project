/* Fynex - installable app (PWA), on every page:
     - registers the service worker /sw.js, which keeps the app's pages, styles and scripts for offline use
       (it needs HTTPS or localhost; on a plain http:// address the app still works, just not offline);
     - shows "Install Fynex" when the browser offers to install it, and a short hint on iPhone, where
       installing is done from the Share menu;
     - shows "Offline" in the top bar when the device has no connection, and redoes the forecast from the
       transactions when the connection comes back;
     - fills the "Use Fynex as an app" card on the Settings page.
   Nothing here touches the user's data. localStorage "fa.installHint" = "hidden" only remembers that the iPhone
   hint was closed. */
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const { icon, esc } = FA;
  const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const swOK = "serviceWorker" in navigator && window.isSecureContext;
  let deferred = null;                       // the browser's install prompt, kept until the user taps Install

  // ------------------------------------------------------------ service worker (offline copy of the app)
  if (swOK) {
    const hadController = !!navigator.serviceWorker.controller;
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((e) => console.warn("Fynex: offline copy not set up:", e.message));
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      FA.toast(hadController ? "Fynex was updated. Pages you open now use the new version."
        : "Fynex is saved on this device: the pages now open without a connection.", "offline_pin");
      renderAppCard();
    });
  }

  // ------------------------------------------------------------ install button and iPhone hint
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();                      // show our own button instead of the browser's mini bar
    deferred = e;
    renderInstall();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    renderInstall();
    FA.toast("Fynex was installed. Open it from your home screen or app list.", "install_mobile");
  });

  async function install() {
    if (!deferred) return;
    const prompt = deferred;
    deferred = null;
    prompt.prompt();
    await prompt.userChoice;                 // "accepted" -> appinstalled follows; "dismissed" -> the button comes back later
    renderInstall();
  }

  function renderInstall() {
    for (const b of document.querySelectorAll("[data-install]")) b.classList.toggle("hidden", !deferred || standalone());
    renderHint();
    renderAppCard();
  }

  function hintHidden() { try { return localStorage.getItem("fa.installHint") === "hidden"; } catch (e) { return false; } }
  function renderHint() {
    const box = $("installHint");
    if (!box) return;
    const show = isIOS && !standalone() && !hintHidden() && location.pathname === "/";
    box.classList.toggle("hidden", !show);
    if (!show) { box.innerHTML = ""; return; }
    box.innerHTML = `${icon("install_mobile")}<p><strong>Install Fynex on your iPhone:</strong> tap <strong>Share</strong>
      ${icon("ios_share")}, then <strong>Add to Home Screen</strong>.</p>
      <button class="icon-btn" type="button" id="hintClose" aria-label="Close the install hint" title="Close">${icon("close")}</button>`;
    $("hintClose").addEventListener("click", () => {
      try { localStorage.setItem("fa.installHint", "hidden"); } catch (e) { /* ignore */ }
      renderHint();
    });
  }

  // ------------------------------------------------------------ online / offline
  function renderOnline() {
    const offline = navigator.onLine === false;
    $("offlinePill")?.classList.toggle("hidden", !offline);
    renderAppCard();
  }
  window.addEventListener("offline", renderOnline);
  window.addEventListener("online", () => {
    renderOnline();
    // pages built from the transactions redo their forecast by themselves (the form pages keep their Try again button)
    const box = document.querySelector("[data-offline]");
    if (box && !box.closest("#formErrors") && typeof TR !== "undefined") document.dispatchEvent(new Event("tr:change"));
  });

  // "Try again" in the "needs a connection" box: run the form again, or reload (the data is on the device, nothing is lost)
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-retry]");
    if (!btn) return;
    const form = btn.closest("#formErrors") && ($("generateBtn") || $("analyseBtn"));
    if (form) form.click(); else location.reload();
  });

  // ------------------------------------------------------------ Settings: "Use Fynex as an app"
  async function renderAppCard() {
    const box = $("appStatus");
    if (!box) return;
    const rows = [];
    const row = (tone, ic, html) => rows.push(`<li class="app-row" data-tone="${tone}">${icon(ic, "fill")}<span>${html}</span></li>`);

    if (standalone()) row("good", "check_circle", "<strong>Installed.</strong> You are using Fynex as an app.");
    else if (deferred) row("info", "install_mobile", "<strong>Ready to install.</strong> This browser can install Fynex as an app.");
    else if (isIOS) row("info", "ios_share", "<strong>Install from the Share menu</strong>: Share, then Add to Home Screen.");
    else row("info", "info", "This browser has not offered to install Fynex here (it may be installed already, or not support it). See the steps below.");

    if (!window.isSecureContext) {
      row("warn", "warning", `<strong>No offline copy on this address.</strong> Offline use and installing need HTTPS or localhost, and this page is
        <code>${esc(location.origin)}</code>. The app works normally while connected. See the README, "Use it on your phone".`);
    } else if (!("serviceWorker" in navigator)) {
      row("warn", "warning", "<strong>No offline copy:</strong> this browser does not support service workers.");
    } else if (navigator.serviceWorker.controller) {
      let name = "";
      try { name = (await caches.keys()).find((k) => k.startsWith("fynex-")) || ""; } catch (e) { /* ignore */ }
      row("good", "offline_pin", `<strong>Works offline.</strong> The pages open without a connection${name ? ` (saved copy <code>${esc(name)}</code>)` : ""}.
        Transactions, budgets, starting history and the savings goal work offline; the forecast needs the server.`);
    } else {
      row("info", "downloading", "<strong>Saving the offline copy...</strong> It is ready after this page has loaded once.");
    }
    if (navigator.onLine === false) row("warn", "cloud_off", "<strong>Offline now.</strong> The forecast comes back when the connection is back.");

    box.innerHTML = `<ul class="app-status">${rows.join("")}</ul>
      <div class="btn-row" style="margin-top:12px"><button class="btn btn-primary ${deferred && !standalone() ? "" : "hidden"}" type="button" data-install>
        ${icon("install_mobile")}Install Fynex</button></div>`;
  }

  // ------------------------------------------------------------ start
  document.addEventListener("click", (e) => { if (e.target.closest("[data-install]")) install(); });
  const start = () => { $("installBtn")?.setAttribute("data-install", ""); renderInstall(); renderOnline(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  navigator.serviceWorker?.ready.then(renderAppCard);
})();
