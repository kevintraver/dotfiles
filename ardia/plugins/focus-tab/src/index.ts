// Ardia plugin: when a link arrives from another app, switch to a tab that
// already shows it instead of opening a new one. If that tab is in a group,
// switch to the tab in the group you were on last.
//
// The plugin starts with Ardia and stays running. It keeps the open tabs in
// memory from Ardia's tab events, so when Ardia asks about a link the answer
// and the switch need nothing but one message back.
import { ardia, definePlugin } from "@ardia/plugin-sdk";

type Tab = { id: string; windowId: string; group: string | null; page: string; query: string; fragment: string; shown: number };
type TabEvent = { tabId: string; windowId: string; url?: string };

// Query parameters that say where a link came from, not what it shows. They are
// ignored, so a link carrying them still matches the tab on the clean URL.
const TRACKING = /^(utm_[^=]*|fbclid|gclid|msclkid|mc_cid|mc_eid|igshid|si)(=.*)?$/;

const tabs = new Map<string, Tab>();
// The window a link would land in. Unknown until Ardia says.
let frontWindow: string | null = null;

// The strings a tab and a link are compared by.
//   page:     host and path. Scheme, "www." and trailing slashes dropped, host
//             lowercased (paths are case-sensitive):
//             https://www.Example.com/Docs/ -> example.com/Docs
//   query:    without tracking parameters, sorted, "+" as "%20":
//             b=2&utm_source=x&a=1 -> a=1&b=2
//   fragment: what follows the "#", as written
function key(url: string) {
  let rest = url.replace(/^[a-zA-Z]+:\/\//, "");
  let fragment = "";
  let query = "";
  let at = rest.indexOf("#");
  if (at >= 0) [rest, fragment] = [rest.slice(0, at), rest.slice(at + 1)];
  at = rest.indexOf("?");
  if (at >= 0) [rest, query] = [rest.slice(0, at), rest.slice(at + 1)];
  at = rest.indexOf("/");
  const host = at >= 0 ? rest.slice(0, at) : rest;
  const path = at >= 0 ? rest.slice(at).replace(/\/+$/, "") : "";
  const params = query.replace(/\+/g, "%20").split("&").filter((param) => param && !TRACKING.test(param));
  return { page: host.toLowerCase().replace(/^www\./, "") + path, query: params.sort().join("&"), fragment };
}

// The tab to switch to for a link, or null. A tab matches:
//   a plain link when it shows that page or one below it, whatever its query
//     and fragment (a link to example.com matches every tab on that site;
//     example.com/docs only that page and below);
//   a link with a query or a fragment when it shows exactly that page with the
//     same query (search?q=a is not ?q=b) and the same fragment (#drafts is not
//     #sent). What the link leaves out, the tab may have.
// Of the matches, the one shown last; if it is in a group, the tab of that
// group shown last. Only tabs in the front window count: a plugin can switch a
// tab but can't bring another window forward, so a match there would change a
// tab nobody can see.
function pick(url: string): Tab | null {
  const link = key(url);
  if (!link.page) return null;
  const plain = !link.query && !link.fragment;
  const here = [...tabs.values()].filter((tab) => frontWindow === null || tab.windowId === frontWindow);
  let best: Tab | null = null;
  for (const tab of here) {
    const matches = plain
      ? tab.page === link.page || tab.page.startsWith(link.page + "/")
      : tab.page === link.page && (!link.query || tab.query === link.query) && (!link.fragment || tab.fragment === link.fragment);
    if (matches && (!best || tab.shown > best.shown)) best = tab;
  }
  if (best?.group) for (const tab of here) if (tab.group === best.group && tab.shown > best.shown) best = tab;
  return best;
}

// Records what a tab shows. A tab keeps the latest time it was shown, and its
// group when the caller doesn't know it (tab events don't say).
function put(id: string, windowId: string, url: string, group: string | null | undefined, shown: number) {
  const old = tabs.get(id);
  tabs.set(id, { id, windowId, group: group === undefined ? (old?.group ?? null) : group, ...key(url), shown: Math.max(shown, old?.shown ?? 0) });
}

// Asks Ardia for every tab: the starting list, and each tab's group. Requests
// that arrive while one is running are folded into one more run.
let refreshing = false;
let again = false;
async function refresh() {
  if (refreshing) return void (again = true);
  refreshing = true;
  try {
    do {
      again = false;
      const windows = (await ardia.tabs.windows()).filter((w) => w.kind === "normal");
      const open = new Set<string>();
      frontWindow = windows.find((w) => w.focused)?.id ?? frontWindow;
      for (const w of windows) {
        for (const tab of w.tabs) {
          open.add(tab.id);
          // Ardia doesn't say when a tab was last shown, so until tabs are
          // switched to, the ones showing now count as shown last.
          put(tab.id, w.id, tab.url, tab.group, tab.active ? (w.focused ? 2 : 1) : 0);
        }
      }
      for (const id of [...tabs.keys()]) if (!open.has(id)) tabs.delete(id);
    } while (again);
  } finally {
    refreshing = false;
  }
}
const refreshSoon = () => void refresh().catch(() => {});

const changed = (data: TabEvent) => {
  if (data.url !== undefined) put(data.tabId, data.windowId, data.url, undefined, 0);
  refreshSoon();
};

void definePlugin({
  activate: refresh,
  events: {
    "tab.opened": changed,
    "tab.navigated": changed,
    "tab.moved": changed,
    "tab.closed": (data: TabEvent) => void tabs.delete(data.tabId),
    "tab.activated": (data: TabEvent, event) => {
      if (data.url !== undefined) put(data.tabId, data.windowId, data.url, undefined, event.time ?? Date.now());
      refreshSoon();
    },
    "window.focused": (data: { windowId: string; kind?: string }) => {
      if (data.kind === undefined || data.kind === "normal") frontWindow = data.windowId;
    },
  },
  decide: {
    // Switch first and say "drop" only once that worked. If it didn't, Ardia
    // opens the link itself, so a link is never lost. Opening as a tab keeps
    // links out of Little Ardia, as the hook this replaces did.
    "link.opening": async (data: { url?: string }) => {
      const tab = pick(data.url ?? "");
      if (tab) {
        try {
          const done = await ardia.tabs.activate(tab.id);
          if (done?.ok !== false) return { drop: true };
        } catch {}
        tabs.delete(tab.id);
        refreshSoon();
      }
      return { open: "tab" };
    },
  },
  tools: {
    tabs: () => ({ frontWindow, tabs: [...tabs.values()] }),
  },
});
