// ==UserScript==
// @name         X list jump
// @namespace    kevin.x-shortcuts
// @version      0.21
// @description  Keyboard jumps between X lists (pinned Home tabs and all your other lists)
// @match        https://x.com/*
// @run-at       document-start
// @noframes
// ==/UserScript==

// Keys (ignored while typing):
//   g g         AI's Best              (replaces X's g g = Grok)
//   g h         Following, Recent      (replaces X's g h = Home)
//   g f         Following, Popular     (replaces X's g f = Drafts)
//   g 1 … g 9   your slots (SLOTS below). X's other g + letter shortcuts still work.
//   [ / ]  or  H / L   on an AI list: previous / next AI list (SERIES). Elsewhere: previous / next Home tab.
//   `           back to the list you were on before
//   ; or g i    picker over every list (g i replaces X's Lists page shortcut): type to filter ("ab", "cyber"), Enter to open, Esc to close
//
// The picker learns your lists whenever X loads your Lists page (x.com/<you>/lists),
// and refreshes itself about once a day after that.

const SLOTS: Record<string, string> = {
  // A letter here overrides X's own g + letter.
  g: "AI's Best",
  h: "Following (Recent)",
  f: "Following (Popular)",
  "1": "AI's Best",
  "2": "Cybersecurity",
};
// Lists H / L step through when you're on one of them, in this order.
// Anything matching SERIES joins after the ones named in SERIES_FIRST, in your Lists-page order.
const SERIES_FIRST = ["AI's Best"];
const SERIES = /^AI\b/i;

const PENDING = "xlj-pending";
const LAST = "xlj-last";
const LISTS = "xlj-lists"; // {at, lists: [{id, name}]}
const LISTS_REQ = "xlj-lists-req"; // {url, headers}
const SORT = "xlj-sort"; // the Following sort this script last picked
const TABS = "xlj-tabs"; // Home tab names, cached for the picker on other pages
const CHORD_MS = 1500;
const REFRESH_MS = 12 * 3600e3;

type List = { id: string; name: string };

const norm = (s: string) => s.replace(/[’‘]/g, "'").trim().toLowerCase();
const load = <T,>(k: string, d: T): T => {
  try { return JSON.parse(localStorage.getItem(k) ?? "") ?? d; } catch { return d; }
};
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

// ---------- learn lists from X's own Lists-page request ----------

function parseLists(text: string): List[] {
  const out: List[] = [];
  const seen = new Set<string>();
  const walk = (o: any) => {
    if (!o || typeof o !== "object") return;
    // "Discover new Lists" suggestions come in list-to-follow-module entries; yours are owned-subscribed-list-module.
    if (typeof o.entryId === "string" && o.entryId.startsWith("list-to-follow")) return;
    if (o.id_str && typeof o.name === "string" && ("member_count" in o || "mode" in o) && !seen.has(o.id_str)) {
      seen.add(o.id_str);
      out.push({ id: o.id_str, name: o.name });
    }
    for (const k in o) walk(o[k]);
  };
  try { walk(JSON.parse(text)); } catch {}
  return out;
}

function storeLists(text: string) {
  const lists = parseLists(text);
  if (lists.length) save(LISTS, { at: Date.now(), lists });
}

(() => {
  const X = XMLHttpRequest.prototype;
  const open = X.open, send = X.send, setHeader = X.setRequestHeader;
  X.open = function (this: any, _m: string, url: string | URL) {
    this.__xljUrl = String(url);
    this.__xljHeaders = {};
    return open.apply(this, arguments as any);
  } as any;
  X.setRequestHeader = function (this: any, k: string, v: string) {
    if (this.__xljHeaders) this.__xljHeaders[k] = v;
    return setHeader.call(this, k, v);
  };
  X.send = function (this: any) {
    if (this.__xljUrl?.includes("/ListsManagementPageTimeline")) {
      const req = { url: this.__xljUrl, headers: { ...this.__xljHeaders } };
      this.addEventListener("load", () => {
        if (this.status === 200) { save(LISTS_REQ, req); storeLists(this.responseText); }
      });
    }
    return send.apply(this, arguments as any);
  };
})();

// Replay X's own request (fresh CSRF token) to keep the cache current.
async function refreshLists() {
  const req = load<{ url: string; headers: Record<string, string> } | null>(LISTS_REQ, null);
  if (!req) return;
  const ct0 = document.cookie.match(/(?:^|; )ct0=([^;]+)/)?.[1];
  const headers = { ...req.headers, ...(ct0 ? { "x-csrf-token": ct0 } : {}) };
  try {
    const r = await fetch(req.url, { headers, credentials: "include" });
    if (r.ok) storeLists(await r.text());
  } catch {}
}

// ---------- where am I, and what can I jump to ----------

const tabs = (): HTMLElement[] =>
  location.pathname === "/home"
    ? [...document.querySelectorAll<HTMLElement>('[data-testid="ScrollSnap-List"] [role="tab"]')]
    : [];
const tabName = (t: HTMLElement) => t.innerText.trim();
const findTab = (name: string) => tabs().find((t) => norm(tabName(t)) === norm(name));
const cachedLists = () => load<{ lists: List[] }>(LISTS, { lists: [] }).lists;
const findList = (name: string) => cachedLists().find((l) => norm(l.name) === norm(name))
  ?? cachedLists().find((l) => norm(l.name).startsWith(norm(name)));

function currentName(): string | null {
  if (location.pathname === "/home") {
    const t = tabs().find((t) => t.getAttribute("aria-selected") === "true");
    return t ? tabName(t) : null;
  }
  const id = location.pathname.match(/^\/i\/lists\/(\d+)/)?.[1];
  return id ? cachedLists().find((l) => l.id === id)?.name ?? null : null;
}

function rememberCurrent() {
  const c = currentName();
  if (c) sessionStorage.setItem(LAST, c);
}
document.addEventListener("click", (e) => {
  const t = (e.target as HTMLElement)?.closest?.('[role="tab"]') as HTMLElement | null;
  if (t && e.isTrusted && tabs().includes(t) && t.getAttribute("aria-selected") !== "true") rememberCurrent();
}, true);

// ---------- navigation ----------

function spaGo(path: string) {
  // Let X's router handle it without a page reload.
  history.pushState({}, "", path);
  dispatchEvent(new PopStateEvent("popstate", { state: {} }));
}

function toast(msg: string) {
  let el = document.getElementById("xlj-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "xlj-toast";
    Object.assign(el.style, {
      position: "fixed", bottom: "24px", left: "50%", transform: "translateX(-50%)",
      color: "#fff", padding: "8px 14px", borderRadius: "999px",
      zIndex: "99999", pointerEvents: "none", transition: "opacity .2s",
    });
    document.body.appendChild(el);
  }
  el.style.background = load<string>("xlj-accent", "rgb(29,155,240)");
  el.style.font = `600 14px ${xFont()}`;
  el.textContent = msg;
  el.style.opacity = "1";
  clearTimeout((el as any)._t);
  (el as any)._t = setTimeout(() => (el!.style.opacity = "0"), 1200);
}

function goHomeThen(pending: string) {
  sessionStorage.setItem(PENDING, pending);
  const home = document.querySelector<HTMLElement>('a[data-testid="AppTabBar_Home_Link"]');
  home ? home.click() : (location.href = "/home");
}

// Each jump gets a number; an older jump's retries stop as soon as a newer one starts,
// so pressing H/L quickly never leaves two jumps fighting over the tab.
let jumpId = 0;

function selectTab(label: string, arriving = false) {
  const my = ++jumpId;
  const started = Date.now();
  const tick = () => {
    if (my !== jumpId) return;
    const t = findTab(label);
    if (t && t.getAttribute("aria-selected") !== "true") t.click();
    // Only when we just arrived at Home: X restores its last-used tab right after it renders.
    if (arriving && Date.now() - started < 1500) setTimeout(tick, 250);
  };
  tick();
  window.scrollTo({ top: 0 });
}

// Open a list by name: its Home tab if pinned, else its own page.
function open(name: string) {
  const sort = name.match(/^Following \((Recent|Popular)\)$/i)?.[1];
  if (sort) { following(sort); return; }
  const pinned = load<string[]>(TABS, []).some((n) => norm(n) === norm(name)) || !!findTab(name);
  const list = findList(name);
  if (norm(currentName() ?? "") !== norm(name)) rememberCurrent();
  if (pinned) {
    if (!tabs().length) { goHomeThen("tab:" + name); return; }
    selectTab(findTab(name) ? tabName(findTab(name)!) : name);
    toast("→ " + name);
  } else if (list) {
    jumpId++; // cancel any tab retries still running
    spaGo(`/i/lists/${list.id}`);
    toast("→ " + list.name);
  } else {
    toast(`Can't find "${name}". Open your Lists page once so I can learn your lists.`);
  }
}

// Following, sorted: select the tab, click it again to open X's "Sort by" menu, pick the option.
function following(mode: string) {
  if (!tabs().length) { goHomeThen("sort:" + mode); return; }
  if (norm(currentName() ?? "") !== "following") rememberCurrent();
  const my = ++jumpId;
  const started = Date.now();
  let opened = 0;
  const tick = () => {
    if (my !== jumpId) return;
    const t = findTab("Following");
    if (!t) { toast("No Following tab on Home"); return; }
    const item = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')]
      .find((e) => norm(e.innerText) === norm(mode));
    if (item) { item.click(); save(SORT, mode); window.scrollTo({ top: 0 }); toast(`→ Following · ${mode}`); return; }
    if (t.getAttribute("aria-selected") !== "true") t.click();
    else if (!document.querySelector('[role="menu"]') && Date.now() - opened > 600) { t.click(); opened = Date.now(); }
    if (Date.now() - started < 3000) setTimeout(tick, 200);
  };
  tick();
}

function finishPending() {
  if (location.pathname === "/home" && tabs().length) save(TABS, tabs().map(tabName));
  const p = sessionStorage.getItem(PENDING);
  if (p === null || !tabs().length) return;
  sessionStorage.removeItem(PENDING);
  if (p.startsWith("tab:")) { selectTab(p.slice(4), true); toast("→ " + p.slice(4)); }
  else if (p.startsWith("sort:")) setTimeout(() => following(p.slice(5)), 400); // let X restore its tab first
}

// The AI series, in order.
function series(): string[] {
  const names = [...load<string[]>(TABS, []), ...cachedLists().map((l) => l.name)];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of [...SERIES_FIRST, ...names]) {
    const k = norm(n);
    if (!seen.has(k) && (SERIES_FIRST.some((f) => norm(f) === k) || SERIES.test(n))) { seen.add(k); out.push(n); }
  }
  return out;
}

function step(dir: 1 | -1) {
  const cur = currentName();
  const s = series();
  const i = cur ? s.findIndex((n) => norm(n) === norm(cur)) : -1;
  if (i >= 0) { open(s[(i + dir + s.length) % s.length]); return; }
  const list = tabs();
  if (!list.length) { toast("Not on a list"); return; }
  const j = list.findIndex((t) => t.getAttribute("aria-selected") === "true");
  open(tabName(list[(j + dir + list.length) % list.length]));
}

// ---------- picker ----------

function score(name: string, q: string) {
  const n = norm(name).replace(/[^a-z0-9 ]/g, "");
  q = norm(q).replace(/[^a-z0-9]/g, "");
  if (!q) return 0;
  if (n.replace(/ /g, "").includes(q)) return 3;
  const initials = n.split(" ").map((w) => w[0] ?? "").join("");
  if (initials.includes(q)) return 2;
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length ? 1 : -1;
}

// X sets its font (Chirp) on inner elements, not on <body>.
function xFont() {
  const el = document.querySelector('[data-testid="primaryColumn"] [dir], nav [dir], #react-root [dir]');
  return (el && getComputedStyle(el).fontFamily) || "-apple-system, system-ui, sans-serif";
}

// X's current look, read from the live page so the picker matches Light, Lights out
// and whichever accent color is chosen in Display settings.
const ACCENT = "xlj-accent";
function xTheme() {
  const body = getComputedStyle(document.body);
  const rgb = (c: string) => (c.match(/\d+(\.\d+)?/g) ?? ["0", "0", "0"]).slice(0, 3).map(Number);
  const alpha = (c: string, a: number) => `rgba(${rgb(c).join(",")},${a})`;
  const bg = body.backgroundColor || "rgb(255,255,255)";
  const fg = body.color || "rgb(15,20,25)";
  const [r, g, b] = rgb(bg);
  const dark = 0.299 * r + 0.587 * g + 0.114 * b < 128;
  const saturated = (c: string) => { const v = rgb(c); return !/,\s*0\)$/.test(c) && Math.max(...v) - Math.min(...v) > 60; };

  // Accent: the underline under a selected tab (Home, Notifications, Profile…), remembered for pages without tabs.
  let accent = load<string>(ACCENT, "rgb(29,155,240)");
  const selTab = document.querySelector('[role="tab"][aria-selected="true"]');
  const bar = selTab && [...selTab.querySelectorAll("div")].map((d) => getComputedStyle(d).backgroundColor).find(saturated);
  if (bar) { accent = bar; save(ACCENT, bar); }

  const col = document.querySelector('[data-testid="primaryColumn"]');
  const colBorder = col ? getComputedStyle(col).borderRightColor : "";
  const border = colBorder && !/,\s*0\)$/.test(colBorder) && colBorder !== "rgba(0, 0, 0, 0)"
    ? colBorder : dark ? "rgb(47,51,54)" : "rgb(239,243,244)";

  return {
    bg, fg, accent, border,
    font: xFont(),
    // X's own grey is tuned for a pure-black page; on the lighter panel it falls under 4.5:1.
    muted: dark ? "rgb(139,144,149)" : "rgb(83,100,113)",
    hover: alpha(fg, dark ? 0.16 : 0.10),
    // Same values as X's own Keyboard shortcuts panel (press ?).
    panel: dark ? "rgb(20,20,20)" : "rgb(255,255,255)",
    backdrop: dark ? "rgba(0,0,0,.7)" : "rgba(120,120,122,.6)",
    kbdBg: dark ? "rgb(22,24,28)" : "rgb(247,249,249)",
    kbdBorder: dark ? "rgb(32,35,39)" : "rgb(239,243,244)",
    kbdInset: dark ? "rgb(51,54,57)" : "rgb(207,217,222)",
  };
}

function openPicker() {
  const existing = document.getElementById("xlj-picker");
  if (existing) { existing.querySelector("input")?.focus(); return; }
  const cache = load<{ at: number }>(LISTS, { at: 0 });
  if (Date.now() - cache.at > REFRESH_MS) refreshLists();

  const pinned = location.pathname === "/home" && tabs().length ? tabs().map(tabName) : load<string[]>(TABS, []);
  const names: string[] = [];
  const seen = new Set<string>();
  // Following's two sorts are two destinations, so they get a row each.
  const expand = (n: string) => norm(n) === "following" ? ["Following (Recent)", "Following (Popular)"] : [n];
  for (const n of [...pinned, ...cachedLists().map((l) => l.name)].flatMap(expand)) {
    if (!seen.has(norm(n))) { seen.add(norm(n)); names.push(n); }
  }
  const here0 = norm(currentName() ?? "");
  const cur = here0 === "following" ? norm(`Following (${load<string>(SORT, "Recent")})`) : here0;
  // One shortcut per destination (a letter beats a digit), labelled when a list has
  // several that do different things: Following → g h Recent, g f Popular.
  const slotsOf = (n: string): { key: string; label: string }[] => {
    const best = new Map<string, string>();
    for (const [k, v] of Object.entries(SLOTS)) {
      if (norm(v) !== norm(n) && !norm(v).startsWith(norm(n) + " (")) continue;
      const had = best.get(norm(v));
      if (!had || (/\d/.test(had) && !/\d/.test(k))) best.set(norm(v), k);
    }
    return [...best.entries()].map(([v, key]) => ({ key, label: norm(v) === norm(n) ? "" : v.match(/\(([^)]+)\)$/)?.[1] ?? "" }));
  };

  const th = xTheme();
  const returnFocus = document.activeElement as HTMLElement | null;
  const wrap = document.createElement("div");
  wrap.id = "xlj-picker";
  Object.assign(wrap.style, {
    position: "fixed", inset: "0", background: th.backdrop, zIndex: "99999",
    display: "flex", justifyContent: "center", alignItems: "flex-start", paddingTop: "12vh",
  });
  const box = document.createElement("div");
  Object.assign(box.style, {
    width: "min(540px, 92vw)", background: th.panel, color: th.fg, borderRadius: "16px",
    font: `15px ${th.font}`, overflow: "hidden",
  });
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Jump to list");
  const input = document.createElement("input");
  input.placeholder = "Jump to list…";
  input.setAttribute("aria-label", "Jump to list");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "xlj-options");
  input.autocomplete = "off";
  input.spellcheck = false;
  Object.assign(input.style, {
    width: "100%", boxSizing: "border-box", padding: "18px 24px", border: "0", outline: "0",
    background: "transparent", color: "inherit", font: "inherit", borderBottom: `1px solid ${th.border}`,
    caretColor: th.accent,
  });
  // Placeholder color can only be set through a stylesheet.
  const css = document.createElement("style");
  css.textContent = `#xlj-picker input::placeholder{color:${th.muted};opacity:1}
#xlj-picker ::selection{background:${th.accent};color:#fff}
#xlj-picker ::-webkit-scrollbar{width:8px}#xlj-picker ::-webkit-scrollbar-thumb{background:${th.border};border-radius:4px}`;
  wrap.append(css);
  const ul = document.createElement("div");
  ul.id = "xlj-options";
  ul.setAttribute("role", "listbox");
  ul.setAttribute("aria-label", "Lists");
  Object.assign(ul.style, { maxHeight: "60vh", overflowY: "auto", overscrollBehavior: "contain", padding: "8px 0" });
  const foot = document.createElement("div");
  Object.assign(foot.style, { padding: "10px 24px", fontSize: "13px", color: th.muted, borderTop: `1px solid ${th.border}` });
  // Footer only when it says something useful: the lists haven't been learned yet.
  foot.textContent = "Only pinned tabs so far: open your Lists page once and every list shows up here.";
  box.append(input, ul, ...(cachedLists().length ? [] : [foot]));
  wrap.append(box);
  document.body.append(wrap);

  let matches: string[] = [];
  let sel = 0;
  // Jumping moves focus on its own; only a plain close hands it back.
  const close = (restore = false) => {
    wrap.remove();
    if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  };
  (wrap as any).__xljClose = close;
  const render = (keepSel = false) => {
    matches = names
      .map((n, i) => ({ n, i, s: score(n, input.value) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((x) => x.n);
    if (!keepSel) sel = 0;
    sel = Math.min(sel, Math.max(0, matches.length - 1));
    ul.innerHTML = "";
    // The list you're on gets an accent bar on the left; the keyboard/mouse highlight is a soft tint.
    const paint = () => {
      [...ul.querySelectorAll<HTMLElement>('[role="option"]')].forEach((r, k) => {
        const on = k === sel;
        r.style.background = on ? th.hover : "transparent";
        r.style.boxShadow = norm(matches[k]) === cur ? `inset 3px 0 0 ${th.accent}` : "none";
        r.setAttribute("aria-selected", String(on));
        // Grey hint labels drop under 4.5:1 on the tinted row; use full text color there.
        r.querySelectorAll<HTMLElement>("[data-hint]").forEach((h) => (h.style.color = on ? th.fg : th.muted));
      });
      if (matches.length) input.setAttribute("aria-activedescendant", `xlj-opt-${sel}`);
      else input.removeAttribute("aria-activedescendant");
    };
    matches.forEach((name, k) => {
      const row = document.createElement("div");
      row.id = `xlj-opt-${k}`;
      row.setAttribute("role", "option");
      if (norm(name) === cur) row.setAttribute("aria-current", "true");
      Object.assign(row.style, {
        display: "flex", justifyContent: "space-between", alignItems: "center", gap: "16px",
        minHeight: "44px", boxSizing: "border-box", padding: "10px 24px", cursor: "pointer", color: th.fg,
      });
      // Highlight follows the mouse. mousemove, not mouseenter, so rows scrolling
      // under a still cursor during arrow-key moves don't steal the highlight.
      row.onmousemove = () => { if (sel !== k) { sel = k; paint(); } };
      const label = document.createElement("span");
      // "Following (Recent)" reads as "Following · Recent", the sort in grey.
      const sortOf = name.match(/^(Following) \((Recent|Popular)\)$/);
      if (sortOf) {
        const sub = document.createElement("span");
        sub.textContent = ` · ${sortOf[2]}`;
        sub.dataset.hint = "";
        sub.style.color = th.muted;
        label.append(sortOf[1], sub);
      } else label.textContent = name;
      label.title = name;
      Object.assign(label.style, { flex: "1", minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });
      // Shortcut hints drawn as key caps, like X's shortcuts panel: [g] + [h]
      const key = document.createElement("span");
      Object.assign(key.style, { display: "flex", gap: "18px", alignItems: "center", flexShrink: "0", color: th.fg });
      key.setAttribute("aria-hidden", "true");
      const cap = (t: string) => {
        const k = document.createElement("kbd");
        k.textContent = t;
        Object.assign(k.style, {
          font: "15px monospace", color: th.fg, background: th.kbdBg, border: `1px solid ${th.kbdBorder}`,
          boxShadow: `${th.kbdInset} 0 -1px 0 0 inset`, borderRadius: "4px", padding: "0 6px", lineHeight: "20px",
        });
        return k;
      };
      const spoken: string[] = [];
      for (const { key: k, label } of slotsOf(name)) {
        const combo = document.createElement("span");
        Object.assign(combo.style, { display: "flex", gap: "6px", alignItems: "center", fontSize: "14px" });
        combo.append(cap("g"), cap(k)); // a sequence, not keys held together
        const word = label ? label[0].toUpperCase() + label.slice(1) : "";
        if (word) {
          const l = document.createElement("span");
          l.textContent = word;
          l.dataset.hint = "";
          Object.assign(l.style, { color: th.muted, fontSize: "13px", marginLeft: "2px" });
          combo.append(l);
        }
        spoken.push(`g then ${k}${word ? ` for ${word}` : ""}`);
        key.append(combo);
      }
      const said = name.replace(/ \((Recent|Popular)\)$/, ", $1");
      row.setAttribute("aria-label", spoken.length ? `${said}, ${spoken.join(", ")}` : said);
      row.append(label, key);
      row.onmousedown = (ev) => { ev.preventDefault(); close(); open(name); };
      ul.append(row);
      if (k === sel) row.scrollIntoView({ block: "nearest" });
    });
    if (!matches.length) {
      const none = document.createElement("div");
      none.setAttribute("role", "status");
      Object.assign(none.style, { padding: "12px 24px", color: th.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });
      none.textContent = cachedLists().length
        ? `No list matches “${input.value.trim()}”`
        : `No pinned tab matches “${input.value.trim()}”. Open your Lists page once to search every list.`;
      ul.append(none);
    }
    paint();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    // Esc clears a typed filter first; a second Esc closes.
    if (e.key === "Escape") { if (input.value) { input.value = ""; render(); } else close(true); e.preventDefault(); }
    else if (e.key === "Tab") e.preventDefault(); // keep focus inside the picker
    else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) { sel = Math.min(sel + 1, matches.length - 1); render(true); e.preventDefault(); }
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) { sel = Math.max(sel - 1, 0); render(true); e.preventDefault(); }
    else if (e.key === "Enter" && matches.length) { close(); open(matches[sel]); }
  });
  input.addEventListener("input", () => render());
  wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) close(true); });
  // While the picker is open, scrolling anywhere moves only the list, never the page behind it.
  // (overscroll-behavior alone isn't enough: a short, unscrollable list still passes the wheel through.)
  wrap.addEventListener("wheel", (e) => {
    e.preventDefault();
    ul.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * ul.clientHeight : e.deltaY;
  }, { passive: false });
  wrap.addEventListener("touchmove", (e) => { if (!ul.contains(e.target as Node)) e.preventDefault(); }, { passive: false });
  render();
  // Start on the list you're on.
  const here = matches.findIndex((n) => norm(n) === cur);
  if (here >= 0) { sel = here; render(true); }
  input.focus();
}

// ---------- keys ----------

function typing(e: KeyboardEvent) {
  const el = e.target as HTMLElement;
  return el?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? "");
}

let gAt = 0;
addEventListener("keydown", (e) => {
  // Esc closes the picker even if its box lost focus. (With focus in its input, the input handles Esc.)
  const picker = document.getElementById("xlj-picker");
  if (e.key === "Escape" && picker && !picker.contains(e.target as Node)) {
    const close = (picker as any).__xljClose; close ? close(true) : picker.remove();
    e.stopImmediatePropagation(); return;
  }
  if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  const now = Date.now();

  // g i: the picker (replaces X's g i = Lists page).
  if (now - gAt < CHORD_MS && e.key === "i") { gAt = 0; stop(); openPicker(); return; }
  // Check the chord before treating g as a new chord start, so g g works.
  if (now - gAt < CHORD_MS && (/^[1-9]$/.test(e.key) || SLOTS[e.key])) {
    // Digits are always ours; a letter is ours only if SLOTS claims it (overriding X's g + letter).
    gAt = 0; stop();
    SLOTS[e.key] ? open(SLOTS[e.key]) : toast(`g ${e.key} isn't set`);
    return;
  }
  if (e.key === "g") { gAt = now; return; } // X still sees g for its own chords
  if (e.key === "H" || e.key === "[") { stop(); step(-1); return; }
  if (e.key === "L" || e.key === "]") { stop(); step(1); return; }
  if (e.key === "`") {
    stop();
    const last = sessionStorage.getItem(LAST);
    last ? open(last) : toast("No previous list yet");
    return;
  }
  if (e.key === ";") { stop(); openPicker(); }
}, true);

const start = () => new MutationObserver(finishPending).observe(document.body, { childList: true, subtree: true });
document.body ? start() : addEventListener("DOMContentLoaded", start);

console.log("[x-list-jump] ready");
