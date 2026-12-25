/* Fynex - shared helpers (formatting, storage, API, demo data, UI pieces, charts). */
"use strict";

const FA = (() => {
  const REDUCED = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)").matches : false;   // no animation when set
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // Light theme ("calm fintech"). Every chart uses the same meaning for the same colour:
  //   blue = your past spending, mint = the forecast and its likely range (and income / savings), amber = warnings,
  //   slate = actual values / previous month, coral = risk / over budget.
  const PALETTE = ["#3461E6", "#14A07D", "#E39A1C", "#E0594A", "#6E5AE0", "#0E95B3", "#A06A35", "#64748B", "#C2408D"];
  const BLUE = "#3461E6", AMBER = "#E39A1C", AMBER_TEXT = "#8F5800", GREEN = "#14A07D", GREY = "#64748B", VIOLET = "#6E5AE0";
  const MINT = "#14A07D", MINT_TEXT = "#0B7A5F";
  const GRID = "#E9EDF4", RED = "#E0594A", SURFACE = "#FFFFFF", TEXT = "#0E1B33", MUTED = "#556074";

  // ------------------------------------------------------------ theme (light / dark)
  // Charts are written with the light colours above. In dark mode each light colour is swapped for a
  // lighter partner that reads on the dark cards (same meaning, same order). The theme choice is the
  // only thing kept in localStorage ("fa.theme" = "light" | "dark"); no user data goes there.
  const DARK_PAIRS = [
    ["#3461E6", "#7EA3FF"], ["#14A07D", "#3DD9B0"], ["#E39A1C", "#F5B544"], ["#E0594A", "#FF7A6B"], ["#6E5AE0", "#B3A6FF"],
    ["#0E95B3", "#4FD1EA"], ["#A06A35", "#D9A36E"], ["#64748B", "#A3B1C6"], ["#C2408D", "#F07BC0"], ["#8F5800", "#F5B544"],
    ["#0B7A5F", "#3DD9B0"],                                                     // mint text (forecast labels)
    ["#475569", "#C5D0DE"], ["#5B4BB7", "#B3A6FF"], ["#94A3B8", "#7F8EA8"],    // model performance page (slate, violet, grey)
    ["#E9EDF4", "#22314F"], ["#EEF2F8", "#1C2D50"],                             // grid lines, gauge track
    ["#FFFFFF", "#121F38"], ["#0E1B33", "#F3F6FC"], ["#556074", "#9AA8C2"],     // card, text, muted text
  ];
  const rgbKey = (hex) => { const n = parseInt(hex.slice(1), 16); return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`; };
  const TO_DARK = new Map(DARK_PAIRS.map(([l, d]) => [rgbKey(l), d]));
  const TO_LIGHT = new Map(DARK_PAIRS.map(([l, d]) => [rgbKey(d), l]));
  const isDark = () => document.documentElement.getAttribute("data-theme") === "dark";

  /** The colour to use in the given theme (default: the current one); unknown colours are left alone. */
  function themed(color, dark = isDark()) {
    if (typeof color !== "string") return color;
    const map = dark ? TO_DARK : TO_LIGHT;
    let m = color.match(/^#([0-9a-f]{6})$/i);
    if (m) return map.get(rgbKey(color)) || color;
    m = color.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
    if (m) {
      const to = map.get(`${m[1]},${m[2]},${m[3]}`);
      if (!to) return color;
      const n = parseInt(to.slice(1), 16);
      return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${m[4] ?? 1})`;
    }
    return color;
  }
  /** Swap every colour string inside a chart config (datasets + options) to the given theme. */
  function themeConfig(obj, dark, seen = new WeakSet()) {
    if (!obj || typeof obj !== "object" || seen.has(obj)) return;
    seen.add(obj);
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (k === "labels" || (k === "data" && Array.isArray(v))) continue;   // axis labels and data values, never colours
      if (typeof v === "string") obj[k] = themed(v, dark);
      else if (Array.isArray(v)) v.forEach((x, i) => { if (typeof x === "string") v[i] = themed(x, dark); else themeConfig(x, dark, seen); });
      else if (v && typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v))) themeConfig(v, dark, seen);  // Chart.js builds some option objects with a null prototype
    }
  }

  // ------------------------------------------------------------ formatting
  const fmt0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const money = (v, cur = "RM") => (v < 0 ? "-" : "") + cur + " " + fmt0.format(Math.abs(v));
  const signed = (v, cur = "RM") => (v >= 0 ? "+" : "-") + cur + " " + fmt0.format(Math.abs(v));
  const pct = (v) => Math.round(v * 100) + "%";
  const num = (v) => fmt0.format(v);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  /** Last `n` complete months as labels like "May 2026", oldest first. */
  function lastMonths(n = 6) {
    const now = new Date();
    const out = [];
    for (let k = n; k >= 1; k--) {
      const d = new Date(now.getFullYear(), now.getMonth() - k, 1);
      out.push(`${MONTHS[d.getMonth()]} ${d.getFullYear()}`);
    }
    return out;
  }

  // ------------------------------------------------------------ storage (this tab only)
  const store = {
    get(key, fallback = null) {
      try { const v = sessionStorage.getItem("fa." + key); return v === null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) { try { sessionStorage.setItem("fa." + key, JSON.stringify(value)); } catch (e) { /* ignore */ } },
    remove(key) { try { sessionStorage.removeItem("fa." + key); } catch (e) { /* ignore */ } },
  };

  // ------------------------------------------------------------ API
  /** What needs the server, for the message shown when it cannot be reached. */
  function needsServer(path) {
    if (path.startsWith("/api/categories")) return "Insights needs a connection to the Fynex server.";
    if (path.startsWith("/api/accounts")) return "Sample accounts need a connection to the Fynex server.";
    return "Forecast needs a connection to the Fynex server.";          // /api/forecast, /api/health, /api/whatif, /api/budget
  }
  /** The server could not be reached (offline, or the server is not running). The errors array is marked
   *  offline = true, so errorList shows a calm "needs a connection" box instead of "Please fix the following". */
  function offlineResult(path) {
    const errors = [needsServer(path)];
    errors.offline = true;
    return { ok: false, offline: true, errors };
  }

  async function api(path, body) {
    let res, data;
    try {
      res = await fetch(path, body === undefined ? {} : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
    } catch (e) {
      return offlineResult(path);                    // no network, or nothing listening at the server address
    }
    try { data = await res.json(); } catch (e) { data = null; }
    if (res.status === 503 && data && data.offline) return offlineResult(path);   // the service worker's offline answer
    if (!data) return { ok: false, errors: [`The server answered with an error (${res.status}). Please try again.`] };
    return res.ok ? { ok: true, data } : { ok: false, errors: data.errors || ["Something went wrong."] };
  }

  // ------------------------------------------------------------ demo data
  const example = {
    forecastRows() {
      const spend = [2100, 1850, 2400, 2250, 1980, 2600], income = [2400, 2400, 2400, 2500, 2500, 2500];
      return lastMonths(6).map((m, i) => ({ month: m, spending: spend[i], income: income[i], transactions: null, balance: null }));
    },
  };

  async function loadDemo() {
    const rows = example.forecastRows();
    const f = await api("/api/forecast", { rows });
    if (!f.ok) return f;
    store.set("forecastRows", rows);
    store.set("forecastInput", rows);
    store.set("forecast", f.data);
    store.set("demo", true);           // the pages show "this is an example" until the user enters their own numbers
    return { ok: true };
  }

  /** Banner shown while the saved results are the made-up example (FA.loadDemo), so nobody mistakes them for their own. */
  function demoBanner() {
    if (!store.get("demo")) return "";
    return `<div class="alert info demo-banner">${icon("visibility")}<div>You're looking at an
      <strong>example with made-up numbers</strong>. Enter your own months to see your real forecast.</div>
      <a class="btn" href="/forecast?mine=1#input">${icon("edit_note")}Use my own numbers</a></div>`;
  }

  /** Remove the example (demo) data, so the forms start empty. ("categories", "catRows", "catIncome", "catMonths" were the
   *  removed manual category form's keys: still cleared, so nothing is left behind in a tab from before.) */
  function clearDemo() {
    if (!store.get("demo")) return false;
    ["demo", "forecast", "forecastInput", "forecastRows", "budget", "categories", "catRows", "catIncome", "catMonths"].forEach((k) => store.remove(k));
    return true;
  }

  // ------------------------------------------------------------ Financial Health Score (forecast page + dashboard)
  // The band is always written out; the colour only repeats it.
  const HEALTH_TONE = { "Healthy": "good", "Fair": "fair", "Needs attention": "warn", "At risk": "bad" };
  const HEALTH_ICON = { "Healthy": "verified", "Fair": "thumb_up", "Needs attention": "warning", "At risk": "error" };
  function healthRing(h, small = false) {
    return `<div class="health-ring ${small ? "sm" : ""}" data-tone="${HEALTH_TONE[h.band]}" style="--p:${h.score}" role="img"
      aria-label="Financial Health Score ${h.score} out of 100: ${esc(h.band)}"><div aria-hidden="true"><b>${h.score}</b><span>out of 100</span></div></div>`;
  }
  function healthBand(h) {
    return `<span class="health-band" data-tone="${HEALTH_TONE[h.band]}">${icon(HEALTH_ICON[h.band], "fill")}${esc(h.band)}</span>`;
  }

  // ------------------------------------------------------------ UI bits
  const icon = (name, cls = "") => `<span class="ms ${cls}" aria-hidden="true">${name}</span>`;

  function toast(message, ic = "check_circle") {
    const el = document.getElementById("toast");
    el.innerHTML = `${icon(ic, "fill")}${esc(message)}`;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), 3200);
  }

  function alertBox(tone, html, ic) {
    const icons = { info: "info", success: "check_circle", warning: "warning", error: "error" };
    return `<div class="alert ${tone}" ${tone === "error" ? 'role="alert"' : ""}>${icon(ic || icons[tone])}<div>${html}</div></div>`;
  }

  /** "Forecast needs a connection to the Fynex server." with what still works. data-offline lets pwa.js redo the
   *  page's work when the connection comes back. */
  function offlineBox(title) {
    const why = navigator.onLine === false
      ? "This device is offline. Your transactions, budgets, starting history and savings goal still work and are saved on this device."
      : "The server could not be reached. Check that Fynex is running on the computer (<code>python app.py</code>) and that this device is on the same network.";
    return `<div class="alert warning offline-box" data-offline role="status">${icon("cloud_off")}<div><strong>${esc(title)}</strong>
      <p style="margin:4px 0 8px">${why} Tap Try again when the connection is back.</p>
      <button class="btn sm" type="button" data-retry>${icon("refresh")}Try again</button></div></div>`;
  }

  function errorList(errors) {
    if (errors && errors.offline) return offlineBox(errors[0]);
    return alertBox("error", "<strong>Please fix the following:</strong><ul>" + errors.map((e) => `<li>${esc(e)}</li>`).join("") + "</ul>");
  }

  /** delta badge: tone "good" | "bad" | "flat" */
  function delta(text, tone, ic) {
    return `<span class="delta ${tone}">${ic ? icon(ic) : ""}${esc(text)}</span>`;
  }

  /** Delta for a change where up is bad (spending) or good (income/savings). Returns HTML. */
  function changeBadge(value, cur = "RM", upIsGood = false) {
    if (Math.round(value) === 0) return delta("no change", "flat");
    const up = value > 0;
    const tone = up === upIsGood ? "good" : "bad";
    return delta(signed(value, cur), tone, up ? "arrow_upward" : "arrow_downward");
  }

  function helpIcon(text) {
    return `<span class="ms sm help" tabindex="0" role="img" title="${esc(text)}" aria-label="${esc(text)}">help</span>`;
  }

  function kpi({ icon: ic, color = "", label, value, deltaHtml = "", note = "", spark = "", small = false, help = "" }) {
    return `<div class="card">
      <div class="kpi-label"><span class="kpi-icon ${color}">${icon(ic)}</span>${esc(label)}${help ? helpIcon(help) : ""}</div>
      <div class="kpi-value ${small ? "sm" : ""}">${esc(value)}</div>
      <div>${deltaHtml}${note ? `<span class="delta-note">${esc(note)}</span>` : ""}</div>
      ${spark ? `<div class="spark" aria-hidden="true"><canvas id="${spark}"></canvas></div>` : ""}
    </div>`;
  }

  /** Step indicator. `links` (optional) gives a URL per step: a completed step with a link becomes clickable. */
  function steps(labels, current, links) {
    return labels.map((l, i) => {
      const state = i < current ? "done" : i === current ? "active" : "";
      const sr = i < current ? " (done)" : i === current ? " (current step)" : "";
      const inner = `<span aria-hidden="true">${i < current ? "&#10003;" : i + 1}</span>${esc(l)}<span class="sr-only">${sr}</span>`;
      const href = i < current && links && links[i];
      return href
        ? `<a class="step-item ${state}" href="${href}" title="Go back to: ${esc(l)}">${inner}</a>`
        : `<div class="step-item ${state}" ${i === current ? 'aria-current="step"' : ""}>${inner}</div>`;
    }).join('<i aria-hidden="true"></i>');
  }

  /** Two views on one page (input form / results), switched with the URL hash (#input, #results) so the
   *  browser Back button moves between them without reloading. Nothing is stored here: the page decides,
   *  via hasResult(), whether a saved result (sessionStorage) exists. */
  function twoViews({ input, results, hasResult, onChange }) {
    let current = null;
    function show(view, { focus = true } = {}) {
      if (view === "results" && !hasResult()) {           // nothing to show yet: stay on the form
        view = "input";
        history.replaceState(null, "", "#input");
      }
      const changed = view !== current;
      current = view;
      const on = view === "results" ? results : input, off = view === "results" ? input : results;
      off.classList.add("hidden");
      on.classList.remove("hidden");
      if (changed) { on.classList.remove("view-in"); void on.offsetWidth; on.classList.add("view-in"); }   // short fade
      window.scrollTo(0, 0);
      window.dispatchEvent(new Event("resize"));           // let charts in the newly shown view size themselves
      if (focus) on.focus({ preventScroll: true });
      onChange?.(view);
    }
    window.addEventListener("hashchange", () => show(location.hash === "#results" ? "results" : "input"));
    return {
      current: () => current,
      /** Open a view; adds a browser history entry (so Back returns to the other view). */
      go(view) {
        if (location.hash === "#" + view) show(view); else location.hash = view;
      },
      /** First view when the page opens: results if a saved result exists (unless the URL says #input). */
      start() {
        if ("scrollRestoration" in history) history.scrollRestoration = "manual";   // always open a view at the top
        const view = location.hash === "#input" ? "input" : hasResult() ? "results" : "input";
        history.replaceState(null, "", "#" + view);
        show(view, { focus: false });
      },
    };
  }

  /** Accessible tabs: role=tablist, arrow keys / Home / End move between tabs. */
  function bindTabs(root) {
    const list = root.querySelector(".tabs");
    if (!list) return;
    const buttons = [...list.querySelectorAll("button")];
    const uid = root.id || "tabs" + Math.random().toString(36).slice(2, 7);
    list.setAttribute("role", "tablist");
    buttons.forEach((b) => {
      const panel = root.querySelector(`.tab-panel[data-tab="${b.dataset.tab}"]`);
      b.type = "button";
      b.id = `${uid}-tab-${b.dataset.tab}`;
      b.setAttribute("role", "tab");
      b.querySelectorAll(".ms").forEach((m) => m.setAttribute("aria-hidden", "true"));
      if (panel) {
        panel.id = `${uid}-panel-${b.dataset.tab}`;
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", b.id);
        panel.tabIndex = 0;
        b.setAttribute("aria-controls", panel.id);
      }
    });
    const select = (b, focus) => {
      buttons.forEach((x) => {
        const on = x === b;
        x.classList.toggle("on", on);
        x.setAttribute("aria-selected", on ? "true" : "false");
        x.tabIndex = on ? 0 : -1;
      });
      root.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("on", p.dataset.tab === b.dataset.tab));
      if (focus) b.focus();
      if (list.scrollWidth > list.clientWidth) {     // phones: the pill row scrolls sideways; bring the chosen pill into view
        const left = b.offsetLeft - (list.clientWidth - b.offsetWidth) / 2;
        list.scrollTo({ left, behavior: REDUCED ? "auto" : "smooth" });
      }
      window.dispatchEvent(new Event("resize"));  // let charts in the newly shown tab size themselves
    };
    buttons.forEach((b, i) => {
      b.addEventListener("click", () => select(b));
      b.addEventListener("keydown", (e) => {
        const k = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: buttons.length - 1 }[e.key];
        if (k === undefined) return;
        e.preventDefault();
        select(buttons[(k + buttons.length) % buttons.length], true);
      });
    });
    select(buttons.find((b) => b.classList.contains("on")) || buttons[0]);
  }

  /** Accessible segmented control (radio group). */
  function bindSeg(seg, onChange) {
    const buttons = [...seg.querySelectorAll("button")];
    seg.setAttribute("role", "radiogroup");
    const select = (b, focus) => {
      buttons.forEach((x) => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-checked", on); x.tabIndex = on ? 0 : -1; });
      if (focus) b.focus();
    };
    buttons.forEach((b, i) => {
      b.type = "button"; b.setAttribute("role", "radio");
      b.addEventListener("click", () => { select(b); onChange(); });
      b.addEventListener("keydown", (e) => {
        const k = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key];
        if (k === undefined) return;
        e.preventDefault(); select(buttons[(k + buttons.length) % buttons.length], true); onChange();
      });
    });
    select(buttons.find((b) => b.classList.contains("on")) || buttons[0]);
  }

  /** Money input with an RM badge and +/- step buttons. */
  function moneyInput({ id, label, value = "", placeholder = "", step = 100, cur = "RM", hint = "" }) {
    return `<div class="field">${label ? `<label for="${id}">${esc(label)}</label>` : ""}
      <div class="money"><span class="cur" aria-hidden="true">${cur}</span>
        <input id="${id}" type="number" inputmode="decimal" min="0" step="${step}" value="${value ?? ""}" placeholder="${esc(placeholder)}"
          ${hint ? `aria-describedby="${id}-hint"` : ""}>
        <button class="step" type="button" data-for="${id}" data-dir="-1" aria-label="Decrease by ${cur} ${step}">${icon("remove")}</button>
        <button class="step" type="button" data-for="${id}" data-dir="1" aria-label="Increase by ${cur} ${step}">${icon("add")}</button>
      </div>${hint ? `<div class="note" id="${id}-hint">${hint}</div>` : ""}</div>`;
  }

  function bindSteppers(root = document) {
    root.querySelectorAll(".money .step").forEach((b) => {
      if (b.dataset.bound) return;
      b.dataset.bound = "1";
      b.addEventListener("click", () => {
        const input = document.getElementById(b.dataset.for);
        const step = parseFloat(input.step) || 1;
        const v = Math.max(0, (parseFloat(input.value) || 0) + step * parseInt(b.dataset.dir, 10));
        input.value = v;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    });
  }

  /** Enter in an entry table moves to the same column on the next row (like a spreadsheet). */
  function enterMovesDown(table, onLastRow) {
    table.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !e.target.matches("input[data-key]")) return;
      e.preventDefault();
      const key = e.target.dataset.key, row = +e.target.dataset.row;
      const next = table.querySelector(`input[data-key="${key}"][data-row="${row + (e.shiftKey ? -1 : 1)}"]`);
      if (next) { next.focus(); next.select(); } else if (!e.shiftKey && onLastRow) onLastRow(key);
    });
  }

  // ------------------------------------------------------------ charts
  if (window.Chart) {
    Chart.defaults.font.family = "Inter, 'Segoe UI', system-ui, sans-serif";
    Chart.defaults.font.size = 13;
    Chart.defaults.scale.ticks.autoSkipPadding = 16;   // keeps 13px axis labels apart on narrow screens
    Chart.defaults.plugins.legend.labels.usePointStyle = true;    // legend shows each series' marker shape, not only its colour
    Chart.defaults.plugins.legend.labels.boxWidth = 10;
    Chart.defaults.plugins.legend.labels.boxHeight = 10;
    Chart.defaults.plugins.legend.labels.padding = 16;
    Chart.defaults.plugins.legend.labels.font = { size: 13, weight: 500 };  // readable on a projector
    Chart.defaults.plugins.legend.labels.sort = (a, b) => a.datasetIndex - b.datasetIndex;
    Chart.defaults.plugins.tooltip.titleColor = "#FFFFFF";
    Chart.defaults.plugins.tooltip.bodyColor = "#E2E7EE";
    chartDefaults();
    Chart.defaults.plugins.tooltip.titleFont = { size: 13, weight: 700 };   // chart text is never below 12px
    Chart.defaults.plugins.tooltip.bodyFont = { size: 13 };
    Chart.defaults.plugins.tooltip.footerFont = { size: 13 };
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.cornerRadius = 8;
    Chart.defaults.plugins.tooltip.usePointStyle = true;
    Chart.defaults.maintainAspectRatio = false;
    Chart.defaults.animation.duration = 600;
    Chart.defaults.animation.easing = "easeOutCubic";
    if (REDUCED) Chart.defaults.animation = false;
  }
  /** Theme-dependent Chart.js defaults: text, grid lines, legends and tooltips. */
  function chartDefaults() {
    if (!window.Chart) return;
    const dark = isDark();
    Chart.defaults.color = themed(MUTED, dark);                       // tick labels, axis titles
    Chart.defaults.borderColor = themed(GRID, dark);                  // grid lines and axis lines
    Chart.defaults.plugins.legend.labels.color = themed(TEXT, dark);
    Chart.defaults.plugins.tooltip.backgroundColor = dark ? "#22314F" : TEXT;
    Chart.defaults.plugins.tooltip.borderColor = dark ? "#33456B" : "rgba(0, 0, 0, 0)";
    Chart.defaults.plugins.tooltip.borderWidth = dark ? 1 : 0;
  }
  const charts = {};

  /** Draw a chart. `label` is read out by screen readers (charts are drawn on a canvas). */
  function draw(id, config, label) {
    const canvas = document.getElementById(id);
    if (!canvas || !window.Chart) return null;
    if (charts[id]) charts[id].destroy();
    const sets = (config.data.datasets || []).map((d) => d.label).filter(Boolean);
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", label || (sets.length ? `Chart showing ${sets.join(", ")}` : "Chart"));
    if (isDark()) themeConfig(config, true);
    charts[id] = new Chart(canvas, config);
    return charts[id];
  }

  /** Re-colour every chart on the page for the current theme, without redrawing it from scratch. */
  function rethemeCharts() {
    chartDefaults();
    const dark = isDark();
    Object.values(charts).forEach((c) => {
      if (!c || !c.canvas) return;
      themeConfig(c.config.data, dark);
      themeConfig(c.config.options, dark);
      c.config.clearCache();              // Chart.js caches resolved options (incl. defaults); drop them so new colours apply
      c.update("none");
    });
  }

  /** Switch theme now (no reload); `save` stores the choice ("light"/"dark") in localStorage. */
  function setTheme(t, save) {
    document.documentElement.setAttribute("data-theme", t);
    if (save) { try { localStorage.setItem("fa.theme", t); } catch (e) { /* private mode: still switches for this page */ } }
    const b = document.getElementById("themeToggle");
    if (b) {
      const label = t === "dark" ? "Switch to light mode" : "Switch to dark mode";
      b.setAttribute("aria-label", label); b.setAttribute("title", label);
      b.querySelector(".ms").textContent = t === "dark" ? "light_mode" : "dark_mode";
    }
    rethemeCharts();
    document.dispatchEvent(new CustomEvent("fa:themechange", { detail: { theme: t } }));
  }

  function fillGradient(color, alphaTop = 0.16) {
    return (ctx) => {
      const { chart } = ctx;
      const area = chart.chartArea;
      if (!area) return color;
      const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
      const c = themed(color);                               // follows the theme each time it is drawn
      g.addColorStop(0, hexA(c, alphaTop));
      g.addColorStop(1, hexA(c, 0));
      return g;
    };
  }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  const moneyTick = (cur) => (v) => (Math.abs(v) >= 1000 ? (v / 1000).toLocaleString("en-US") + "k" : v);
  const valueAxisTitle = (cur) => ({ display: true, text: `Amount (${cur})`, color: MUTED, font: { size: 13, weight: 600 } });

  function sparkline(id, values, color = BLUE, type = "line") {
    return draw(id, {
      type, data: { labels: values.map((_, i) => i), datasets: [{
        data: values, borderColor: color, backgroundColor: type === "bar" ? values.map((v) => (v >= 0 ? hexA(GREEN, .85) : hexA(RED, .85))) : fillGradient(color, .16),
        fill: true, tension: .35, pointRadius: 0, borderWidth: type === "bar" ? 0 : 2, borderRadius: 3 }] },
      options: { plugins: { legend: { display: false }, tooltip: { enabled: false } }, events: [],
        scales: { x: { display: false }, y: { display: false } }, animation: { duration: 500 } },
    }, "Small trend line");
  }

  /** Writes the predicted value and "likely range" next to the forecast bar.
   *  Wide charts: both labels sit in the empty space to the right of the bar (extra right padding),
   *  so they never cross the spending line. Narrow (phone) charts: value only, left of the bar. */
  const forecastLabels = (n, r, cur, roomy) => ({
    id: "forecastLabels",
    afterDatasetsDraw(chart) {
      const pt = chart.getDatasetMeta(1).data[n], bar = chart.getDatasetMeta(2).data[n];
      if (!pt || !bar) return;
      const { ctx } = chart;
      ctx.save();
      ctx.lineWidth = 4; ctx.strokeStyle = themed(SURFACE); ctx.lineJoin = "round";   // card-coloured halo keeps labels readable
      const halo = (t, x, y) => { ctx.strokeText(t, x, y); ctx.fillText(t, x, y); };
      ctx.font = "700 13px Inter, 'Segoe UI', sans-serif";
      ctx.fillStyle = themed(MINT_TEXT);
      if (roomy) {
        const x = bar.x + bar.width / 2 + 10;
        ctx.textAlign = "left";
        halo(money(r.prediction, cur), x, pt.y - 4);
        ctx.font = "600 13px Inter, 'Segoe UI', sans-serif";
        ctx.fillStyle = themed(MUTED);
        halo("likely range", x, pt.y + 14);
      } else {
        ctx.textAlign = "right";
        halo(money(r.prediction, cur), bar.x - bar.width / 2 - 8, pt.y + 4);
      }
      ctx.restore();
    },
  });

  /** Past spending (solid line) + dashed link to the forecast + likely range bar with caps. */
  function historyChart(id, months, spend, r, cur = "RM", { legend = true } = {}) {
    const labels = [...months, r.month_short];
    const n = months.length;
    const past = [...spend, null];
    const link = labels.map((_, i) => (i === n - 1 ? spend[n - 1] : i === n ? r.prediction : null));
    const range = labels.map((_, i) => (i === n ? [r.low, r.high] : null));
    const box = document.getElementById(id)?.parentElement?.clientWidth || window.innerWidth;
    const roomy = box > 560;                                       // room for labels right of the forecast bar
    return draw(id, {
      type: "line",
      data: { labels, datasets: [
        { label: "Your spending", data: past, borderColor: BLUE, backgroundColor: fillGradient(BLUE, .12), fill: true, tension: .3,
          borderWidth: 2.5, pointRadius: 4, pointStyle: "circle", pointBackgroundColor: SURFACE, pointBorderColor: BLUE, pointBorderWidth: 2, order: 2 },
        { label: "Predicted", data: link, borderColor: MINT, borderDash: [7, 5], borderWidth: 2.5, pointStyle: "rectRot",
          pointRadius: (c) => (c.dataIndex === n ? 8 : 0), pointBackgroundColor: MINT, pointBorderColor: TEXT, pointBorderWidth: 1.5,
          backgroundColor: MINT, fill: false, order: 1 },
        { label: "Likely range", type: "bar", data: range, backgroundColor: hexA(MINT, .22), borderColor: MINT, borderWidth: 2,
          borderSkipped: false, borderRadius: 3, barPercentage: .3, pointStyle: "rect", order: 3 },
      ] },
      options: {
        interaction: { mode: "index", intersect: false },
        layout: { padding: { top: 16, right: roomy ? 104 : 8 } },
        plugins: { legend: { display: legend, position: "top", align: "start" },
          tooltip: { callbacks: { label: (c) => {
            if (c.raw === null) return null;
            if (Array.isArray(c.raw)) return ` Likely range: ${money(c.raw[0], cur)} – ${money(c.raw[1], cur)}`;
            return ` ${c.dataset.label}: ${money(c.raw, cur)}`;
          } }, filter: (i) => i.raw !== null && !(i.datasetIndex === 1 && i.dataIndex === n - 1) } },
        scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0, autoSkip: true, color: MUTED } },
          y: { beginAtZero: true, grid: { color: GRID }, border: { display: false }, title: valueAxisTitle(cur), ticks: { callback: moneyTick(cur) } } },
      },
      plugins: [forecastLabels(n, r, cur, roomy)],
    }, `Line chart of your spending for ${months[0]} to ${months[n - 1]}, then the predicted ${money(r.prediction, cur)} for ${r.month_short} `
       + `with a likely range of ${money(r.low, cur)} to ${money(r.high, cur)}.`);
  }

  /** Savings goal: amount saved at the start of each month for the three cases, the likely band shaded between the
   *  pessimistic and optimistic lines, and the target as a horizontal line. Line styles differ, not only colours. */
  function goalChart(id, labels, path, target, cur = "RM") {
    const last = labels.length - 1;
    return draw(id, {
      type: "line",
      data: { labels, datasets: [
        { label: "Optimistic (spending at the low end of the range)", data: path.optimistic, borderColor: AMBER_TEXT, borderWidth: 2,
          borderDash: [6, 4], pointRadius: 0, fill: false, order: 3 },
        { label: "Pessimistic (spending at the high end)", data: path.pessimistic, borderColor: AMBER_TEXT, borderWidth: 2,
          borderDash: [2, 3], pointRadius: 0, backgroundColor: hexA(AMBER, .2), fill: "-1", order: 3 },
        { label: "Expected (predicted spending)", data: path.expected, borderColor: GREEN, borderWidth: 3, pointRadius: 3.5,
          pointBackgroundColor: GREEN, pointBorderColor: SURFACE, fill: false, order: 1 },
        { label: `Target ${money(target, cur)}`, data: labels.map(() => target), borderColor: TEXT, borderWidth: 2, borderDash: [10, 6],
          pointRadius: 0, fill: false, order: 2 },
      ] },
      options: {
        interaction: { mode: "index", intersect: false },
        plugins: { legend: { position: "top", align: "start" },
          tooltip: { callbacks: { label: (c) => ` ${c.dataset.label.replace(/ \(.*\)$/, "")}: ${money(c.raw, cur)}` } } },
        scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 13, color: MUTED } },
          y: { beginAtZero: true, grid: { color: GRID }, border: { display: false }, title: valueAxisTitle(cur), ticks: { callback: moneyTick(cur) } } },
      },
    }, `Line chart of your projected savings from ${labels[0]} to ${labels[last]}: expected ${money(path.expected[last], cur)}, `
       + `pessimistic ${money(path.pessimistic[last], cur)}, optimistic ${money(path.optimistic[last], cur)}, against a target of ${money(target, cur)}.`);
  }

  function gaugeStatus(rate) {
    const r = rate ?? 0;
    // `color` is for the chart; `css` is for text, so it follows the theme when it is toggled
    if (r < 0) return { color: RED, css: "var(--red)", label: "Overspending" };
    if (r < 0.10) return { color: AMBER_TEXT, css: "var(--amber)", label: "Tight" };
    if (r < 0.20) return { color: BLUE, css: "var(--primary)", label: "On track" };
    return { color: GREEN, css: "var(--green)", label: "Great saver" };
  }
  /** Half-circle savings gauge; a 40% savings rate fills it. Returns the status. */
  function gauge(id, rate) {
    const s = gaugeStatus(rate);
    const filled = Math.max(Math.min(rate ?? 0, 0.4), 0) / 0.4;
    draw(id, {
      type: "doughnut",
      data: { datasets: [{ data: [Math.max(filled, 0.012), 1 - Math.max(filled, 0.012)], backgroundColor: [s.color === AMBER_TEXT ? AMBER : s.color, "#EEF2F8"],
        borderWidth: 0, borderRadius: 4 }] },
      options: { rotation: -90, circumference: 180, cutout: "74%", events: [], plugins: { legend: { display: false }, tooltip: { enabled: false } } },
    }, `Savings rate gauge: ${rate === null || rate === undefined ? "no rate" : pct(rate)}, ${s.label}`);
    return s;
  }

  function donut(id, labels, values, cur = "RM") {
    const total = values.reduce((a, b) => a + b, 0);
    return draw(id, {
      type: "doughnut",
      data: { labels, datasets: [{ data: values, backgroundColor: labels.map((_, i) => PALETTE[i % PALETTE.length]),
        borderColor: SURFACE, borderWidth: 3, hoverOffset: 6 }] },
      options: { cutout: "60%", plugins: {
        legend: { position: "bottom", labels: { pointStyle: "rectRounded",
          generateLabels: (chart) => Chart.overrides.doughnut.plugins.legend.labels.generateLabels(chart)
            .map((l, i) => ({ ...l, text: `${l.text} · ${pct(values[i] / total)}` })) } },   // shares written out, not only shown by colour
        tooltip: { callbacks: { label: (c) => ` ${c.label}: ${money(c.raw, cur)} (${pct(c.raw / total)})` } },
      } },
    }, `Doughnut chart of spending by category: ${labels.map((l, i) => `${l} ${pct(values[i] / total)}`).join(", ")}.`);
  }

  function bars(id, labels, datasets, { horizontal = false, cur = "RM", stacked = false, legend = true } = {}) {
    const valueAxis = { beginAtZero: true, grid: { color: GRID }, border: { display: false }, ticks: { callback: moneyTick(cur) }, title: valueAxisTitle(cur) };
    const catAxis = { grid: { display: false }, ticks: { color: TEXT } };
    return draw(id, {
      type: "bar",
      data: { labels, datasets: datasets.map((d) => ({ borderRadius: 4, maxBarThickness: 26, pointStyle: "rect", ...d })) },
      options: { indexAxis: horizontal ? "y" : "x",
        plugins: { legend: { display: legend, position: "top", align: "start" },
          tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${money(c.raw, cur)}` } } },
        scales: horizontal ? { x: { ...valueAxis, stacked }, y: { ...catAxis, stacked } } : { x: { ...catAxis, stacked }, y: { ...valueAxis, stacked } } },
    });
  }

  const SHAPES = ["circle", "triangle", "rect", "rectRot"];
  function lines(id, labels, datasets, cur = "RM") {
    return draw(id, {
      type: "line",
      data: { labels, datasets: datasets.map((d, i) => ({ tension: .3, borderWidth: 2.5, pointRadius: 2, fill: false, pointStyle: SHAPES[i % SHAPES.length],
        backgroundColor: d.borderColor, pointBackgroundColor: d.borderColor, ...d })) },
      options: { interaction: { mode: "index", intersect: false },
        plugins: { legend: { position: "top", align: "start" },
          tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${money(c.raw, cur)}` } } },
        scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0, autoSkip: true } },
          y: { beginAtZero: true, grid: { color: GRID }, border: { display: false }, title: valueAxisTitle(cur), ticks: { callback: moneyTick(cur) } } } },
    });
  }

  /** Small SVG sparkline string (used in the welcome illustration). */
  function svgSpark(values, forecast) {
    const vals = [...values, forecast];
    const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
    const pts = vals.map((v, i) => [i * 300 / (vals.length - 1), 52 - (v - lo) / span * 44]);
    const line = pts.slice(0, -1).map((p) => p.join(",")).join(" ");
    const [x1, y1] = pts[pts.length - 2], [x2, y2] = pts[pts.length - 1];
    return `<svg viewBox="0 0 300 56" preserveAspectRatio="none" aria-hidden="true">
      <polygon points="0,56 ${line} ${x1},56" style="fill:var(--chart-blue-fill)"/>
      <polyline points="${line}" fill="none" style="stroke:var(--chart-blue)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
      <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" style="stroke:var(--mint-chart)" stroke-width="2.5" stroke-dasharray="6 5" vector-effect="non-scaling-stroke"/></svg>`;
  }

  // ------------------------------------------------------------ forecast band (the signature chart)
  /** Past months as a line that ends in a dashed forecast line and a soft mint wedge for the likely range.
   *  `r` = { prediction, low, high, month_short }. `mini`: no axes or tooltips (hero and sparkline use). */
  function bandChart(id, months, spend, r, { mini = false, cur = "RM" } = {}) {
    const n = months.length;
    const labels = [...months, r.month_short];
    const at = (i, v) => labels.map((_, k) => (k === i ? v : null));
    const join = (v) => labels.map((_, k) => (k === n - 1 ? spend[n - 1] : k === n ? v : null));
    const drawIn = REDUCED ? false : {
      x: { type: "number", easing: "linear", duration: 60, from: NaN, delay: (c) => (c.type === "data" ? c.index * 45 : 0) },
      y: { type: "number", easing: "easeOutCubic", duration: 300, delay: (c) => (c.type === "data" ? c.index * 45 : 0) } };
    return draw(id, {
      type: "line",
      data: { labels, datasets: [
        { label: "Your spending", data: [...spend, null], borderColor: BLUE, backgroundColor: fillGradient(BLUE, .14), fill: "start",
          tension: .35, borderWidth: mini ? 2.5 : 3, pointRadius: mini ? 0 : 3, pointBackgroundColor: SURFACE, pointBorderColor: BLUE, pointBorderWidth: 2, order: 3 },
        { label: "Likely high", data: join(r.high), borderColor: "rgba(0, 0, 0, 0)", pointRadius: 0, fill: false, tension: 0, order: 2 },
        { label: "Likely range", data: join(r.low), borderColor: "rgba(0, 0, 0, 0)", backgroundColor: hexA(MINT, .22), pointRadius: 0, fill: "-1",
          tension: 0, order: 2 },
        { label: "Predicted", data: join(r.prediction), borderColor: MINT, borderDash: [6, 5], borderWidth: mini ? 2.5 : 3, tension: 0, fill: false,
          pointRadius: (c) => (c.dataIndex === n ? (mini ? 5 : 7) : 0), pointBackgroundColor: MINT, pointBorderColor: SURFACE, pointBorderWidth: 2, order: 1 },
      ] },
      options: {
        animations: drawIn, layout: { padding: mini ? { top: 8, right: 10, bottom: 2, left: 2 } : { top: 12, right: 12 } },
        interaction: { mode: "index", intersect: false }, events: mini ? [] : undefined,
        plugins: { legend: { display: false }, tooltip: mini ? { enabled: false } : { filter: (i) => i.raw !== null && i.datasetIndex !== 1
          && !(i.dataIndex === n - 1 && i.datasetIndex > 0), callbacks: { label: (c) => (c.datasetIndex === 2
            ? ` Likely range: ${money(r.low, cur)} – ${money(r.high, cur)}` : ` ${c.dataset.label}: ${money(c.raw, cur)}`) } } },
        scales: mini ? { x: { display: false }, y: { display: false, beginAtZero: false } }
          : { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, color: MUTED } },
              y: { beginAtZero: false, grid: { color: GRID }, border: { display: false }, ticks: { callback: moneyTick(cur) } } },
      },
    }, `Forecast band: your spending for ${months[0]} to ${months[n - 1]}, then the predicted ${money(r.prediction, cur)} for `
       + `${r.month_short}, likely between ${money(r.low, cur)} and ${money(r.high, cur)}.`);
  }
  /** The same motif as a tiny inline SVG (no canvas): past line, dashed forecast, mint wedge. */
  function bandSpark(values, r) {
    const all = [...values, r.low, r.high, r.prediction];
    const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1, w = 300, h = 64, n = values.length;
    const X = (i) => (i * w) / n, Y = (v) => h - 4 - ((v - lo) / span) * (h - 8);
    const line = values.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
    const [lx, ly] = [X(n - 1), Y(values[n - 1])];
    return `<svg class="band-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <polygon points="${lx},${ly} ${w},${Y(r.high)} ${w},${Y(r.low)}" style="fill:var(--mint-wash)"/>
      <polyline points="${line}" fill="none" style="stroke:var(--chart-blue)" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
      <line x1="${lx}" y1="${ly}" x2="${w}" y2="${Y(r.prediction)}" style="stroke:var(--mint-chart)" stroke-width="2.5" stroke-dasharray="6 5" vector-effect="non-scaling-stroke"/></svg>`;
  }

  // ------------------------------------------------------------ motion (count-up numbers, filling bars)
  // Short and optional: off with prefers-reduced-motion, and stops once the user starts typing, so numbers and bars
  // that are re-drawn while typing (budgets, live previews) do not replay.
  if (!REDUCED) document.documentElement.classList.add("motion");
  document.addEventListener("input", () => document.documentElement.classList.remove("motion"), { capture: true, once: true });
  const motionOn = () => document.documentElement.classList.contains("motion");
  const COUNT_SEL = ".hero-value, .big-number, .kpi-value, .health-ring b, .example-value, .stat-value";
  const NUM_RE = /^(-?)((?:RM|CZK) )?([\d,]+(?:\.\d+)?)(%?)$/;
  /** Count the number in `el` up from 0 (about 0.5 s). Its final text is set at once for screen readers (aria-label). */
  function countUp(el) {
    if (el.dataset.counted || el.closest("[aria-live]")) return;
    el.dataset.counted = "1";
    const text = el.textContent.trim(), m = NUM_RE.exec(text);
    if (!m) return;
    const target = parseFloat(m[3].replace(/,/g, "")), dec = (m[3].split(".")[1] || "").length;
    if (!isFinite(target) || target === 0) return;
    const f = new Intl.NumberFormat("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const t0 = performance.now(), dur = 520;
    el.classList.add("counting");
    const step = (t) => {
      const k = Math.min((t - t0) / dur, 1), e = 1 - Math.pow(1 - k, 3);
      el.textContent = `${m[1]}${m[2] || ""}${f.format(target * e)}${m[4]}`;
      if (k < 1) requestAnimationFrame(step); else { el.textContent = text; el.classList.remove("counting"); }
    };
    requestAnimationFrame(step);
  }
  /** Phones: tables become one card per row; each cell gets its column name (data-label) from the header. */
  function labelTable(t) {
    if (t.dataset.cards || t.classList.contains("src-table")) return;
    const heads = [...t.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    if (!heads.length) return;
    t.dataset.cards = "1"; t.classList.add("cards");
    t.querySelectorAll("tbody tr").forEach((tr) => [...tr.children].forEach((c, i) => {
      if (!c.hasAttribute("data-label") && heads[i]) c.setAttribute("data-label", heads[i]);
    }));
  }
  function enhance(root) {
    if (!(root instanceof Element)) return;
    root.querySelectorAll("table.data").forEach(labelTable);
    if (root.matches?.("table.data")) labelTable(root);
    if (!motionOn()) return;
    if (root.matches?.(COUNT_SEL)) countUp(root);
    root.querySelectorAll(COUNT_SEL).forEach(countUp);
  }
  document.addEventListener("DOMContentLoaded", () => {
    const content = document.getElementById("content");
    if (!content) return;
    enhance(content);
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(enhance))).observe(content, { childList: true, subtree: true });
  });
  /** Skeleton loader: grey blocks in the shape of the cards that are coming, with the message for screen readers. */
  const skeleton = (message, blocks = ["hero", "row", "row"]) => `<div class="skeleton-wrap" role="status"><span class="sr-only">${esc(message)}</span>
    ${blocks.map((b) => `<div class="skeleton ${b}" aria-hidden="true"></div>`).join("")}</div>`;

  /** Category results (Insights): KPIs (total vs the month before, largest expense, share of
   *  income spent), donut, insights, bars and a details table. `c` is the /api/categories answer plus latest / previous. */
  function categoryResults(el, c, { banner = "", extra = "", heading = true } = {}) {
    const top = c.rows[0];
    const income = c.income;
    el.innerHTML = `
      ${heading ? `<h2 class="section-title" id="resultsTitle"><span class="ms" aria-hidden="true">insights</span>Where your money went in ${esc(c.latest)}</h2>` : ""}
      ${banner}
      <div class="grid g-3">
        ${kpi({ icon: "payments", label: `Total spending in ${c.latest}`, value: money(c.total),
          deltaHtml: c.has_previous ? changeBadge(c.total - c.previous_total) : "", note: c.has_previous ? `vs ${c.previous}` : "" })}
        ${kpi({ icon: "star", color: "amber", label: "Largest expense", value: top.category, note: `${pct(top.latest / c.total)} of spending` })}
        ${kpi({ icon: "account_balance_wallet", color: "green", label: "Share of income spent",
          value: income ? pct(c.total / income) : "—",
          deltaHtml: income ? delta(`${signed(income - c.total)} left`, income >= c.total ? "good" : "bad") : "",
          note: income ? "" : "add your income to see this" })}
      </div>
      <div class="grid g-23">
        <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">donut_large</span>Share of your spending</div>
          <div class="chart-box md"><canvas id="resDonut"></canvas></div></div>
        <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">lightbulb</span>Insights</div>
          <ul class="insights">${c.insights.map((l) => `<li>${l}</li>`).join("")}</ul></div>
      </div>
      <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">bar_chart</span>By category${c.has_previous ? `: ${esc(c.latest)} vs ${esc(c.previous)}` : ""}</div>
        <div class="chart-box" style="height:${Math.max(240, c.rows.length * (c.has_previous ? 52 : 36))}px"><canvas id="catBars"></canvas></div></div>
      <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">table_chart</span>Details</div>
        <div class="table-wrap"><table class="data"><thead><tr><th>Category</th><th class="num">${esc(c.latest)}</th><th>Share of spending</th>
          ${income ? `<th class="num">Share of income</th>` : ""}${c.has_previous ? `<th class="num">${esc(c.previous)}</th><th class="num">Change</th>` : ""}</tr></thead>
          <tbody>${c.rows.map((r) => `<tr><td>${esc(r.category)}</td><td class="num">${money(r.latest)}</td>
            <td><div class="bar-cell"><i style="width:${Math.round(r.latest / c.total * 120)}px"></i>${pct(r.latest / c.total)}</div></td>
            ${income ? `<td class="num">${pct(r.latest / income)}</td>` : ""}
            ${c.has_previous ? `<td class="num">${money(r.previous)}</td><td class="num"><span class="${r.latest - r.previous > 0 ? "neg" : "pos"}" style="padding:2px 8px;border-radius:99px;font-weight:650">${signed(r.latest - r.previous)}</span></td>` : ""}</tr>`).join("")}</tbody></table></div></div>
      ${extra}`;
    donut("resDonut", c.rows.map((r) => r.category), c.rows.map((r) => r.latest));
    const ds = [{ label: c.latest, data: c.rows.map((r) => r.latest), backgroundColor: BLUE }];
    if (c.has_previous) ds.push({ label: c.previous, data: c.rows.map((r) => r.previous), backgroundColor: hexA(GREY, .35),
      borderColor: GREY, borderWidth: 1.5 });   // previous month: light outlined bars, so the two months differ by more than colour
    bars("catBars", c.rows.map((r) => r.category), ds, { horizontal: true });
  }

  // ------------------------------------------------------------ mobile menu
  document.addEventListener("DOMContentLoaded", () => {
    const sb = document.getElementById("sidebar"), scrim = document.getElementById("scrim"), btn = document.getElementById("menuBtn");
    // ("More" in the phone bottom bar opens its own sheet: see quickadd.js.)
    const toggle = (open) => {
      sb.classList.toggle("open", open); scrim.classList.toggle("show", open);
      btn?.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) sb.querySelector(".nav-link.active, .nav-link")?.focus(); else if (document.activeElement && sb.contains(document.activeElement)) btn?.focus();
    };
    btn?.addEventListener("click", () => toggle(true));

    // Show / hide the sidebar on larger screens (a UI preference, kept for this browser tab only).
    // On phones the sidebar is a drawer and this same button closes it.
    const side = document.getElementById("sideToggle"), root = document.documentElement;
    const mq = window.matchMedia("(max-width: 960px)");
    const setSide = () => {
      const hidden = root.classList.contains("sb-collapsed") && !mq.matches;
      const label = mq.matches ? "Close menu" : hidden ? "Show menu" : "Hide menu";
      if (!side) return;
      side.setAttribute("aria-label", label); side.setAttribute("title", label);
      side.setAttribute("aria-expanded", hidden ? "false" : "true");
      side.querySelector(".ms").textContent = mq.matches ? "close" : hidden ? "left_panel_open" : "left_panel_close";
    };
    side?.addEventListener("click", () => {
      if (mq.matches) { toggle(false); return; }
      const hide = !root.classList.contains("sb-collapsed");
      root.classList.toggle("sb-collapsed", hide);
      store.set("ui.sidebar", hide ? "collapsed" : "open");
      setSide();
    });
    mq.addEventListener("change", setSide);
    setSide();
    scrim?.addEventListener("click", () => toggle(false));

    // Theme toggle. Until the user picks one, the page follows the device setting (also when it changes).
    setTheme(isDark() ? "dark" : "light", false);
    document.getElementById("themeToggle")?.addEventListener("click", () => setTheme(isDark() ? "light" : "dark", true));
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener?.("change", (e) => {
      let saved = null; try { saved = localStorage.getItem("fa.theme"); } catch (err) { /* ignore */ }
      if (saved !== "light" && saved !== "dark") setTheme(e.matches ? "dark" : "light", false);
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sb.classList.contains("open")) toggle(false); });
  });

  return { MONTHS, PALETTE, BLUE, AMBER, AMBER_TEXT, GREEN, GREY, VIOLET, RED, money, signed, pct, num, esc, lastMonths, store,
    api, example, loadDemo, demoBanner, clearDemo, healthRing, healthBand, icon, toast, alertBox, errorList, offlineBox, delta, changeBadge, helpIcon, kpi, steps, twoViews, bindTabs, bindSeg, moneyInput, bindSteppers,
    enterMovesDown, draw, hexA, fillGradient, themed, isDark, setTheme, sparkline, historyChart, goalChart, gauge, gaugeStatus, donut, bars, lines, svgSpark,
    MINT, bandChart, bandSpark, countUp, skeleton, REDUCED, categoryResults };
})();
