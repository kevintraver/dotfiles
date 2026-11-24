// node test.mjs: runs the built plugin (dist/index.js) against a stand-in for
// Ardia and prints one line per case. Exits 1 if any case fails. It never
// reaches the real Ardia: the plugin only ever talks through __ardiaBridge,
// and here that is the stand-in below.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const code = readFileSync(new URL("dist/index.js", import.meta.url), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

// start(windows): boots the plugin with those windows open. Returns what the
// tests drive it with.
async function start(windows) {
  let toPlugin;
  let calls = 0;
  const ardia = { windows, activated: [], failActivate: null, answers: new Map(), subscribed: [] };
  const reply = (message) => {
    const { id, method, params } = message;
    let result = { ok: true };
    let error;
    if (method === "hello") result = { app: "Ardia", version: "0.2.48", protocol: 2, plugin: "focus-tab", values: {} };
    if (method === "windows") result = ardia.windows;
    if (method === "subscribe") ardia.subscribed = params.events;
    if (method === "result") ardia.answers.set(params.call, params);
    if (method === "apply") {
      const op = params.ops[0];
      if (op.op !== "tab.activate") error = { code: "refused", message: `unexpected op ${op.op}` };
      else if (ardia.failActivate === "throw") error = { code: "failed", message: "no such tab" };
      else if (ardia.failActivate === "not ok") result = { ok: false };
      else ardia.activated.push(op.tab);
    }
    toPlugin(JSON.stringify(error ? { id, error } : { id, result }));
  };
  const bridge = { send: (line) => queueMicrotask(() => reply(JSON.parse(line))), onLine: (listener) => (toPlugin = listener) };
  vm.runInNewContext(code, { __ardiaBridge: bridge, console, setTimeout, clearTimeout, queueMicrotask });
  await settle();

  // event(...): something happens in Ardia. Its tab list changes first, as in
  // the real thing, then the plugin hears about it.
  ardia.event = async (event, data, time) => {
    const all = ardia.windows.flatMap((w) => w.tabs);
    const old = all.find((t) => t.id === data.tabId);
    const home = ardia.windows.find((w) => w.id === data.windowId);
    if (event === "tab.navigated" && old) old.url = data.url;
    if (event === "tab.opened") home.tabs.push({ id: data.tabId, url: data.url, title: "", profile: "default", active: false, pinned: false, group: null });
    if (event === "tab.closed" || event === "tab.moved") for (const w of ardia.windows) w.tabs = w.tabs.filter((t) => t.id !== data.tabId);
    if (event === "tab.moved") home.tabs.push(old);
    if (event === "window.focused") for (const w of ardia.windows) w.focused = w.id === data.windowId;
    toPlugin(JSON.stringify({ event, time, data }));
    await settle();
  };
  // link(url): Ardia asks about a link. Returns the plugin's answer and the tab it switched to, if any.
  ardia.link = async (url) => {
    const call = `c${++calls}`;
    ardia.activated = [];
    toPlugin(JSON.stringify({ call, kind: "decide", name: "link.opening", data: { url, source: null }, deadline: 250 }));
    await settle();
    const answer = ardia.answers.get(call);
    return { answer: answer?.result ?? answer?.error ?? "no answer", activated: ardia.activated };
  };
  ardia.tool = async (name) => {
    const call = `c${++calls}`;
    toPlugin(JSON.stringify({ call, kind: "tool", tool: name, name, input: null, caller: { kind: "cli" }, deadline: 10000 }));
    await settle();
    return ardia.answers.get(call)?.result;
  };
  return ardia;
}

let failed = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok   " : "FAIL "} ${name}`);
  if (!ok) console.log(`        got:  ${JSON.stringify(got)}\n        want: ${JSON.stringify(want)}`);
}
const DROP = { drop: true };
const OPEN = { open: "tab" };

// The tabs the matching cases run against, in one window. "shown" is the order
// they were last switched to: the test replays it as tab.activated events.
const TABS = [
  { id: "t-home", shown: 100, url: "https://example.com/" },
  { id: "t-docs", shown: 200, url: "https://www.Example.com/Docs/Install/#setup" },
  { id: "t-docsq", shown: 150, url: "https://example.com/Docs?page=2" },
  { id: "t-evil", shown: 900, url: "https://example.com.evil.example/" },
  { id: "t-srch", shown: 120, url: "https://example.com/search?b=2&a=1#top" },
  { id: "t-case", shown: 60, url: "https://example.com/CaseSensitive" },
  { id: "t-q", shown: 300, url: "https://search.example/find?q=red+apple" },
  { id: "t-art", shown: 50, url: "https://news.example/article?id=5&utm_source=x" },
  { id: "t-mail", shown: 400, url: "https://mail.example/box/#inbox/123" },
  { id: "t-spa", shown: 70, url: "https://app.example.org/#/items/9" },
  { id: "t-dup1", shown: 10, url: "https://dup.example/x" },
  { id: "t-dup2", shown: 20, url: "https://dup.example/x/" },
  { id: "t-ga", shown: 90, group: "g-1", url: "https://tasks.example/team/issue/A-1" },
  { id: "t-gb", shown: 500, group: "g-1", url: "https://notes.example/page" },
  { id: "t-gc", shown: 30, group: "g-2", url: "https://design.example/file/1" },
  { id: "t-sort", shown: 15, url: "https://case.example/s?B=1&a=2" },
  { id: "t-blank", shown: 999, url: "" },
];
const tab = (t, active = false) => ({ id: t.id, url: t.url, title: "", profile: "default", active, pinned: false, group: t.group ?? null });
const oneWindow = () => [{ id: "w-1", kind: "normal", focused: true, profile: "default", profileName: "Default", tabs: TABS.map((t) => tab(t)) }];

async function withTabs() {
  const ardia = await start(oneWindow());
  for (const t of [...TABS].sort((a, b) => a.shown - b.shown)) await ardia.event("tab.activated", { tabId: t.id, windowId: "w-1", url: t.url }, t.shown);
  return ardia;
}

// [name, link, tab it should switch to (none: opens a new tab)]
const MATCHING = [
  ["www, host case and scheme ignored", "http://WWW.EXAMPLE.COM/Docs/Install", "t-docs"],
  ["site link: tab shown last on it, not .evil.example or blank", "https://example.com", "t-docs"],
  ["example.co is not example.com", "https://example.co"],
  ["path is case-sensitive", "https://example.com/docs/install"],
  ["trailing slashes ignored", "https://example.com/Docs/Install///", "t-docs"],
  ["tab on a page below the link matches", "https://example.com/Docs", "t-docs"],
  ["below means after a /: /Doc is not /Docs", "https://example.com/Doc"],
  ["link without query: tab's query doesn't matter", "https://example.com/search", "t-srch"],
  ["same query in another order, tab's anchor ignored", "https://example.com/search?a=1&b=2", "t-srch"],
  ["different query value", "https://example.com/search?a=1&b=3"],
  ["extra query parameter", "https://example.com/search?a=1&b=2&c=3"],
  ["same query on the parent page", "https://example.com/?a=1&b=2"],
  ["tracking parameters ignored on both sides", "https://news.example/article?utm_medium=email&id=5&fbclid=a&gclid=b&msclkid=c&mc_cid=d&mc_eid=e&igshid=f&si", "t-art"],
  ["sid is not the tracking parameter si", "https://news.example/article?id=5&sid=1"],
  ["tracking-only query counts as no query", "https://example.com/search?utm_source=news&gclid=1", "t-srch"],
  ["+ and %20 are the same", "https://search.example/find?q=red%20apple", "t-q"],
  ["different search", "https://search.example/find?q=red"],
  ["plain link matches a tab on a fragment of that page", "https://mail.example/box/", "t-mail"],
  ["same fragment", "https://mail.example/box/#inbox/123", "t-mail"],
  ["another fragment below it", "https://mail.example/box/#inbox/456"],
  ["shorter fragment", "https://mail.example/box/#inbox"],
  ["another fragment without a /", "https://mail.example/box/#drafts"],
  ["same anchor", "https://example.com/Docs/Install#setup", "t-docs"],
  ["another anchor", "https://example.com/Docs/Install#other"],
  ["link with an anchor, page above the tab's", "https://example.com/Docs#setup"],
  ["#/ route: same route", "https://app.example.org/#/items/9", "t-spa"],
  ["#/ route: parent route", "https://app.example.org/#/items/"],
  ["#/ route: root route is not a plain link", "https://app.example.org/#/"],
  ["#/ route: sibling route", "https://app.example.org/#/items/8"],
  ["query and fragment both the same", "https://example.com/search?a=1&b=2#top", "t-srch"],
  ["same query, another fragment", "https://example.com/search?a=1&b=2#bottom"],
  ["same fragment, link has no query: tab's query ignored", "https://example.com/search#top", "t-srch"],
  ["two tabs show it: the one shown last", "https://dup.example/x", "t-dup2"],
  ["in a group: that group's tab shown last", "https://tasks.example/team/issue/A-1", "t-gb"],
  ["in a group where it was shown last: itself", "https://design.example/file/1", "t-gc"],
  ["query sorted the same way on both sides", "https://case.example/s?a=2&B=1", "t-sort"],
  ["no tab shows it", "https://nomatch.example/"],
  ["empty link", ""],
];

console.log("--- matching");
{
  const ardia = await withTabs();
  check("asks Ardia for the events it needs", [...ardia.subscribed].sort(), ["tab.activated", "tab.closed", "tab.moved", "tab.navigated", "tab.opened", "window.focused"]);
  for (const [name, url, want] of MATCHING) {
    const got = await ardia.link(url);
    check(name, got, want ? { answer: DROP, activated: [want] } : { answer: OPEN, activated: [] });
  }
}

console.log("--- keeping up with tab events");
{
  const ardia = await withTabs();
  const search = "https://search.example/find?q=red+apple";
  await ardia.event("tab.navigated", { tabId: "t-q", windowId: "w-1", url: "https://search.example/elsewhere" }, 1000);
  check("tab moved on to another page: no match", await ardia.link(search), { answer: OPEN, activated: [] });
  await ardia.event("tab.opened", { tabId: "t-new", windowId: "w-1", url: search }, 1001);
  check("a new tab shows it: that tab", await ardia.link(search), { answer: DROP, activated: ["t-new"] });
  await ardia.event("tab.closed", { tabId: "t-new", windowId: "w-1", url: search }, 1002);
  check("that tab closed: no match", await ardia.link(search), { answer: OPEN, activated: [] });
  await ardia.event("tab.activated", { tabId: "t-dup1", windowId: "w-1", url: "https://dup.example/x" }, 1003);
  check("the other duplicate was shown since: that one", await ardia.link("https://dup.example/x"), { answer: DROP, activated: ["t-dup1"] });
  // A tab joins a group without any tab event; the next full listing picks it up.
  ardia.windows[0].tabs.find((t) => t.id === "t-q").group = "g-2";
  await ardia.event("tab.navigated", { tabId: "t-q", windowId: "w-1", url: search }, 1004);
  check("tab put in a group since: the group's tab shown last", await ardia.link("https://design.example/file/1"), { answer: DROP, activated: ["t-q"] });
  ardia.windows[0].tabs = ardia.windows[0].tabs.filter((t) => t.id !== "t-home");
  await ardia.event("tab.activated", { tabId: "t-docs", windowId: "w-1", url: TABS[1].url }, 1005);
  const known = await ardia.tool("tabs");
  check("a tab gone from Ardia's list is forgotten", known.tabs.some((t) => t.id === "t-home"), false);
  check("the tool reports the front window", known.frontWindow, "w-1");
}

console.log("--- at startup, before any tab has been switched to");
{
  const windows = oneWindow();
  windows[0].tabs = [tab({ id: "t-a", url: "https://dup.example/x" }), tab({ id: "t-b", url: "https://dup.example/x" }, true), tab({ id: "t-c", url: "https://dup.example/x" })];
  const ardia = await start(windows);
  check("of several matches, the tab showing now", await ardia.link("https://dup.example/x"), { answer: DROP, activated: ["t-b"] });
}

console.log("--- windows");
{
  const two = () => [
    { id: "w-1", kind: "normal", focused: true, profile: "default", profileName: "Default", tabs: [tab({ id: "t-front", url: "https://front.example/" }, true)] },
    { id: "w-2", kind: "normal", focused: false, profile: "default", profileName: "Default", tabs: [tab({ id: "t-back", url: "https://back.example/" }, true)] },
    { id: "w-3", kind: "little", focused: false, profile: "default", profileName: "Default", tabs: [tab({ id: "t-little", url: "https://little.example/" }, true)] },
  ];
  const ardia = await start(two());
  check("tab in the front window", await ardia.link("https://front.example/"), { answer: DROP, activated: ["t-front"] });
  check("tab only in a window behind: opens a new tab", await ardia.link("https://back.example/"), { answer: OPEN, activated: [] });
  check("tab in a Little Ardia window: opens a new tab", await ardia.link("https://little.example/"), { answer: OPEN, activated: [] });
  await ardia.event("window.focused", { windowId: "w-2", kind: "normal", profile: "default" }, 10);
  check("that window came to the front: its tab", await ardia.link("https://back.example/"), { answer: DROP, activated: ["t-back"] });
  await ardia.event("window.focused", { windowId: "w-3", kind: "little", profile: "default" }, 11);
  check("a Little Ardia window in front doesn't count as the front window", await ardia.link("https://back.example/"), { answer: DROP, activated: ["t-back"] });
  await ardia.event("tab.moved", { tabId: "t-front", windowId: "w-2", fromWindowId: "w-1", url: "https://front.example/" }, 12);
  check("tab moved into the front window", await ardia.link("https://front.example/"), { answer: DROP, activated: ["t-front"] });
}

console.log("--- the switch fails: Ardia opens the link instead");
{
  const ardia = await withTabs();
  ardia.failActivate = "throw";
  check("Ardia refuses the switch", await ardia.link("https://dup.example/x"), { answer: OPEN, activated: [] });
  ardia.failActivate = "not ok";
  check("Ardia says the switch didn't happen", await ardia.link("https://design.example/file/1"), { answer: OPEN, activated: [] });
  ardia.failActivate = null;
  check("works again afterwards", await ardia.link("https://design.example/file/1"), { answer: DROP, activated: ["t-gc"] });
}

console.log(failed ? `---\n${failed} failed` : "---\nall passed");
process.exit(failed ? 1 : 0);
