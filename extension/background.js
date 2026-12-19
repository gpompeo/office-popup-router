// Office Popup Router
// Moves Microsoft Office / SharePoint / OneDrive document tabs out of normal
// browser windows into standalone chromeless popup windows.

const OFFICE_APP_HOSTS = new Set([
  "word.cloud.microsoft",
  "excel.cloud.microsoft",
  "powerpoint.cloud.microsoft",
  "onenote.cloud.microsoft",
  "loop.cloud.microsoft",
  "visio.cloud.microsoft",
  "whiteboard.cloud.microsoft",
]);

// SharePoint is restricted to your own tenant(s): anyone can create a
// *.sharepoint.com tenant, so matching the whole domain would let a third-party
// link pull a tab into a popup window. Tenant names (the "contoso" in
// contoso.sharepoint.com) are NOT in this package: they come from the managed
// policy (3rdparty -> TenantNames, see schema.json) that scripts/build.sh
// generates from a local config file. With no policy, no SharePoint tab is
// popped out.
let TENANTS = [];

function setTenants(names) {
  // Only plain tenant labels: a malformed entry (empty, dotted, wildcard-ish)
  // is ignored so it can never widen the match.
  TENANTS = (Array.isArray(names) ? names : [])
    .map((n) => String(n).toLowerCase())
    .filter((n) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(n));
}

// Resolves once the policy has been read, so a tab event that wakes the
// service worker never races the (async) storage read.
const tenantsReady = chrome.storage.managed
  .get("TenantNames")
  .then((v) => setTenants(v.TenantNames))
  .catch(() => {}); // no policy: keep the empty allowlist

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "managed" && changes.TenantNames) setTenants(changes.TenantNames.newValue);
});

function isTenantSharePointHost(host) {
  return TENANTS.some(
    (name) => host === `${name}.sharepoint.com` || host === `${name}-my.sharepoint.com`
  );
}

const SKIP_HOSTS = [
  "login.microsoftonline.com",
  "login.live.com",
  "account.microsoft.com",
  "account.live.com",
];

// SharePoint/OneDrive sharing & editor paths:
//   /:w:/ Word, /:x:/ Excel, /:p:/ PowerPoint, /:o:/ OneNote,
//   /:v:/ Visio, /:b:/ PDF/file viewer, /:u:/ generic file, /:t:/ text
const SHAREPOINT_DOC_PATH =
  /\/:[wxpovbut]:\/|\/_layouts\/15\/(Doc|WopiFrame|WopiFrame2|viewer)\.aspx/i;

const ONEDRIVE_DOC_PATH =
  /^\/(edit|view)(\.aspx)?(\/|$)|\/:[wxpovbut]:\/|\/_layouts\/15\/(Doc|WopiFrame|WopiFrame2|viewer)\.aspx/i;

const SHORT_DOC_PATH = /^\/[wxpovb]\//i;

const OFFICE_LAUNCH_PATH = /^\/launch\/(word|excel|powerpoint|onenote|visio)(\/|$)/i;

// Tabs we have already popped out (or are currently popping out) so we never
// loop or fight the user if they manually drag a tab back into a browser window.
const handledTabIds = new Set();

function hasQueryParam(params, name) {
  const target = name.toLowerCase();
  for (const key of params.keys()) {
    if (key.toLowerCase() === target) return true;
  }
  return false;
}

function getQueryParam(params, name) {
  const target = name.toLowerCase();
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === target) return value.toLowerCase();
  }
  return null;
}

function isOfficeDocUrl(rawUrl) {
  if (!rawUrl) return false;

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  const params = parsed.searchParams;

  if (SKIP_HOSTS.includes(host) || host.endsWith(".msauth.net") || host.endsWith(".microsoftonline.com")) {
    return false;
  }

  // Dedicated Office web apps
  if (OFFICE_APP_HOSTS.has(host)) {
    return true;
  }

  // Office Online editor frames (Word/Excel/PowerPoint/Visio)
  if (host.endsWith(".officeapps.live.com")) {
    return true;
  }

  // SharePoint / OneDrive for Business document & editor URLs (excludes folder browsing/downloads)
  if (isTenantSharePointHost(host)) {
    if (/\/_layouts\/15\/download\.aspx/i.test(path)) return false;
    return SHAREPOINT_DOC_PATH.test(path) || hasQueryParam(params, "sourcedoc");
  }

  // Personal OneDrive document & editor URLs (excludes folder browsing)
  if (host === "onedrive.live.com") {
    const action = getQueryParam(params, "action");
    return (
      ONEDRIVE_DOC_PATH.test(path) ||
      hasQueryParam(params, "sourcedoc") ||
      getQueryParam(params, "o") === "oneup" ||
      action === "edit" ||
      action === "view"
    );
  }

  // OneDrive short links to Office documents
  if (host === "1drv.ms") {
    return SHORT_DOC_PATH.test(path);
  }

  // office.com app launchers
  if (host === "www.office.com" || host === "office.com") {
    return OFFICE_LAUNCH_PATH.test(path);
  }

  return false;
}

async function maybePopOutTab(tabId, candidateUrl, windowId) {
  if (tabId == null || handledTabIds.has(tabId)) return;
  await Promise.all([tenantsReady, historyReady]);
  if (!isOfficeDocUrl(candidateUrl)) return;

  // Claim before awaiting so concurrent onCreated/onUpdated events don't race.
  handledTabIds.add(tabId);

  try {
    const win = await chrome.windows.get(windowId, { populate: true });
    // Only move tabs out of normal browser windows; leave tabs already inside
    // Omarchy --app= windows or existing popups alone.
    if (win.type !== "normal") {
      return;
    }

    // Snapshot the origin window before the tab leaves it: Chrome activates
    // an arbitrary neighbour tab afterwards, not the one the user was on.
    const restoreTabId = tabToRestore(windowId, tabId);
    // Only a window that held nothing but the moved tab may be closed afterwards.
    const wasOnlyTab = Array.isArray(win.tabs) && win.tabs.length === 1 && win.tabs[0].id === tabId;

    const popup = await chrome.windows.create({
      tabId,
      type: "popup",
      focused: true,
    });

    await restoreOriginWindow(windowId, win.state, restoreTabId, popup.id, wasOnlyTab);
  } catch {
    // Release claim so a later onUpdated event can retry if the tab was busy
    // or mid-attach.
    handledTabIds.delete(tabId);
  }
}

// Which tab was the user on before the link opened? Tracked per window, kept in
// storage.session because the service worker can be suspended at any time.
const lastActive = new Map(); // windowId -> { current, previous }

const historyReady = chrome.storage.session
  .get("lastActive")
  .then((v) => {
    for (const [id, h] of Object.entries(v.lastActive || {})) {
      if (!lastActive.has(Number(id))) lastActive.set(Number(id), h);
    }
  })
  .catch(() => {});

function noteActivated(windowId, tabId) {
  const h = lastActive.get(windowId);
  if (h && h.current === tabId) return;
  lastActive.set(windowId, { current: tabId, previous: h ? h.current : undefined });
  chrome.storage.session
    .set({ lastActive: Object.fromEntries(lastActive) })
    .catch(() => {});
}

function tabToRestore(windowId, movedTabId) {
  const h = lastActive.get(windowId);
  if (!h) return undefined;
  // A background-opened tab was never active: the current tab is already right.
  return h.current === movedTabId ? h.previous : h.current;
}

// Put the origin window back the way it was. Failures here must never undo the
// pop-out itself, so every step is best-effort.
async function restoreOriginWindow(windowId, savedState, restoreTabId, popupId, wasOnlyTab) {
  try {
    const tabs = await chrome.tabs.query({ windowId });
    if (tabs.length === 0) {
      // Link opened in a fresh window that the move left empty. Close it only
      // if the moved tab was its sole tab, and re-check right before removing
      // so a tab the user opened in the meantime is never lost.
      if (wasOnlyTab && (await chrome.tabs.query({ windowId })).length === 0) {
        await chrome.windows.remove(windowId);
      }
      return;
    }
    if (restoreTabId != null && tabs.some((t) => t.id === restoreTabId && !t.active)) {
      await chrome.tabs.update(restoreTabId, { active: true });
    }
    const now = await chrome.windows.get(windowId);
    if (savedState && now.state !== savedState) {
      await chrome.windows.update(windowId, { state: savedState });
    }
  } catch {
    // Origin window already closed by Chrome (its only tab moved): nothing to restore.
  } finally {
    // Whatever the steps above did to focus, the popup is where the user is working.
    chrome.windows.update(popupId, { focused: true }).catch(() => {});
  }
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => noteActivated(windowId, tabId));

chrome.windows.onRemoved.addListener((windowId) => {
  if (lastActive.delete(windowId)) {
    chrome.storage.session.set({ lastActive: Object.fromEntries(lastActive) }).catch(() => {});
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  const url = tab.pendingUrl || tab.url;
  maybePopOutTab(tab.id, url, tab.windowId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab.pendingUrl || tab.url;
  maybePopOutTab(tabId, url, tab.windowId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  handledTabIds.delete(tabId);
});
