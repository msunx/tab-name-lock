import { createNameRecord, nameParts } from "./naming.js";
import { handleMonitorMessage, replaceTabState, syncMonitor } from "./monitor-background.js";
import { handleBarkMessage } from "./bark-background.js";
import { isSupported, listSavedConfigs, nameKey, restoreSavedConfig, saveTabConfig, serialise, updateSavedUrl } from "./tab-config.js";

const syncing = new Map();

async function readName(tabId) {
  const key = nameKey(tabId);
  return (await chrome.storage.session.get(key))[key] || null;
}

async function badge(tabId, named) {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: named ? "定" : "" }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#7053A4" })
  ]).catch(() => {});
}

// The content script asks for the latest state itself. Never push a possibly stale title.
async function contact(tabId, allowInjection = true) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "SYNC_NAME" }, { frameId: 0 });
  } catch {
    if (!allowInjection) return null;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.discarded || !isSupported(tab.url)) return null;
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content.js", "selection-link.js"], injectImmediately: true });
      return await chrome.tabs.sendMessage(tabId, { type: "SYNC_NAME" }, { frameId: 0 });
    } catch {
      // Navigation, browser-protected pages and a just-closed tab are expected here.
      return null;
    }
  }
}

async function reconcile(tabId) {
  if (syncing.has(tabId)) return syncing.get(tabId);
  const operation = (async () => {
    const record = await readName(tabId);
    if (!record) return;
    await contact(tabId);
    await badge(tabId, true);
  })();
  syncing.set(tabId, operation);
  try {
    await operation;
  } finally {
    if (syncing.get(tabId) === operation) syncing.delete(tabId);
  }
}

async function inspectTab(tabId) {
  const [tab, record] = await Promise.all([chrome.tabs.get(tabId), readName(tabId)]);
  let supported = isSupported(tab.url);
  if (supported && !tab.discarded) supported = Boolean((await contact(tabId))?.ok);
  const savedConfigs = supported && !record ? await listSavedConfigs(tab) : [];
  return { tabId, title: record?.title || "", ...nameParts(record), pageTitle: tab.title || "", url: tab.url || "", supported, discarded: Boolean(tab.discarded), savedConfigs };
}

function fromPopup(sender) {
  return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL("popup.html");
}

async function openSelectedLink(message, sender) {
  if (sender.id !== chrome.runtime.id || !sender.tab?.active || sender.frameId !== 0 || !isSupported(sender.url)) throw new Error("无法识别当前网页。");
  // Only accept the canonical HTTP(S) address sent by the content script.
  const url = new URL(message.url);
  if (url.href !== message.url || !["http:", "https:"].includes(url.protocol)) throw new Error("网址无效。");
  await chrome.tabs.create({ url: url.href, windowId: sender.tab.windowId, active: true });
}

async function handleMessage(message, sender) {
  if (message?.type === "OPEN_SELECTED_LINK") return openSelectedLink(message, sender);
  if (message?.type?.startsWith("BARK_")) return handleBarkMessage(message, sender);
  if (message?.type?.startsWith("MONITOR_")) return handleMonitorMessage(message, sender);
  if (message?.type === "READ_OWN_NAME") {
    if (!sender.tab || sender.frameId !== 0) throw new Error("无法识别当前标签页。");
    return { record: await readName(sender.tab.id) };
  }
  if (!fromPopup(sender)) throw new Error("请从扩展弹窗操作。");
  const tabId = message.tabId;
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error("标签页已失效，请重新打开弹窗。");
  if (message.type === "INSPECT_TAB") return inspectTab(tabId);
  if (message.type === "RESTORE_TAB_CONFIG") {
    await serialise(tabId, () => restoreSavedConfig(tabId, message.key));
    await Promise.all([reconcile(tabId), syncMonitor(tabId, true)]);
    return inspectTab(tabId);
  }
  if (!["SAVE_NAME", "CLEAR_NAME"].includes(message.type)) throw new Error("无法识别此操作。");

  const nextRecord = message.type === "SAVE_NAME" ? createNameRecord(message) : null;
  await serialise(tabId, async () => saveTabConfig(await chrome.tabs.get(tabId), { name: nextRecord }));
  const applied = await contact(tabId);
  const record = await readName(tabId);
  await badge(tabId, Boolean(record));
  const savedConfigs = record ? [] : await listSavedConfigs(await chrome.tabs.get(tabId));
  return { title: record?.title || "", ...nameParts(record), applied: Boolean(applied?.ok), savedConfigs };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then((value) => sendResponse({ ok: true, ...value }), (error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) serialise(tabId, () => updateSavedUrl(tabId, changeInfo.url)).catch(() => {});
  if (changeInfo.status || changeInfo.url || changeInfo.title !== undefined || changeInfo.discarded === false) reconcile(tabId).catch(() => {});
});

chrome.tabs.onActivated.addListener(({ tabId }) => reconcile(tabId).catch(() => {}));
chrome.tabs.onAttached.addListener((tabId) => reconcile(tabId).catch(() => {}));

// Chrome can replace a tab internally (for example, prerender activation).
// This is different from duplication or closing/reopening: it is the same visible tab.
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  replaceTabState(addedTabId, removedTabId)
    .then(() => Promise.all([reconcile(addedTabId), syncMonitor(addedTabId),
      serialise(addedTabId, async () => updateSavedUrl(addedTabId, (await chrome.tabs.get(addedTabId)).url))]))
    .catch(() => {});
});
