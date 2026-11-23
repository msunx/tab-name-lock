const SAVED = "saved-tab-config:";
const BINDING = "tab-config-binding:";
const queues = new Map();

export const localStorageReady = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
localStorageReady.catch(() => {});

export const nameKey = tabId => `tab-name:${tabId}`;
export const monitorKey = tabId => `tab-monitor:${tabId}`;
export const pickKey = tabId => `monitor-pick:${tabId}`;
const bindingKey = tabId => `${BINDING}${tabId}`;

export function isSupported(url) {
  try {
    const value = new URL(url);
    return ["http:", "https:"].includes(value.protocol) && value.hostname !== "chromewebstore.google.com"
      && !(value.hostname === "chrome.google.com" && value.pathname.startsWith("/webstore"));
  } catch { return false; }
}

export function serialise(key, operation) {
  const next = (queues.get(key) || Promise.resolve()).catch(() => {}).then(operation);
  queues.set(key, next);
  next.finally(() => { if (queues.get(key) === next) queues.delete(key); }).catch(() => {});
  return next;
}

async function urlHash(url) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

// Called within the tab's queue. Keep observations and notification history in session storage only.
export async function saveTabConfig(tab, changes, url = tab.url) {
  const keys = { name: nameKey(tab.id), monitor: monitorKey(tab.id) };
  const binding = bindingKey(tab.id);
  if (!tab.incognito) {
    await localStorageReady;
    const state = await chrome.storage.session.get([...Object.values(keys), binding]);
    const name = changes.name === undefined ? state[keys.name] : changes.name;
    const monitor = changes.monitor === undefined ? state[keys.monitor] : changes.monitor;
    let savedKey = state[binding];
    if (!name && !monitor) {
      if (savedKey) {
        await chrome.storage.local.remove(savedKey);
        await chrome.storage.session.remove(binding);
      }
    } else {
      const previous = savedKey && (await chrome.storage.local.get(savedKey))[savedKey];
      const hash = isSupported(url) ? await urlHash(url) : previous?.urlHash;
      if (hash) {
        if (!savedKey) {
          savedKey = `${SAVED}${crypto.randomUUID()}`;
          await chrome.storage.session.set({ [binding]: savedKey });
        }
        const rule = monitor && { locator: monitor.locator, stateA: monitor.stateA, stateB: monitor.stateB, paused: monitor.paused };
        await chrome.storage.local.set({ [savedKey]: { urlHash: hash, name: name || null, rule: rule || null, updatedAt: Date.now() } });
      }
    }
  }
  for (const [part, record] of Object.entries(changes)) {
    if (record) await chrome.storage.session.set({ [keys[part]]: record });
    else await chrome.storage.session.remove(keys[part]);
  }
}

export async function updateSavedUrl(tabId, url) {
  if (!isSupported(url)) return;
  const binding = bindingKey(tabId);
  const savedKey = (await chrome.storage.session.get(binding))[binding];
  if (!savedKey) return;
  await localStorageReady;
  const previous = (await chrome.storage.local.get(savedKey))[savedKey];
  if (!previous) return;
  const hash = await urlHash(url);
  if (hash !== previous.urlHash) await chrome.storage.local.set({ [savedKey]: { ...previous, urlHash: hash } });
}

function canRestore(tab, state) {
  return !tab.incognito && !tab.discarded && isSupported(tab.url) && !state[nameKey(tab.id)] && !state[monitorKey(tab.id)] && !state[pickKey(tab.id)];
}

function activeConfigs(state) {
  return new Set(Object.entries(state).filter(([key]) => key.startsWith(BINDING)).map(([, value]) => value));
}

export async function listSavedConfigs(tab) {
  const state = await chrome.storage.session.get(null);
  if (!canRestore(tab, state)) return [];
  await localStorageReady;
  const hash = await urlHash(tab.url);
  const active = activeConfigs(state);
  return Object.entries(await chrome.storage.local.get(null))
    .filter(([key, config]) => key.startsWith(SAVED) && config.urlHash === hash && !active.has(key))
    .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
    .map(([key, { name, rule, updatedAt }]) => ({ key, title: name?.title, stateA: rule?.stateA, stateB: rule?.stateB, paused: rule?.paused, updatedAt }));
}

export async function restoreSavedConfig(tabId, key) {
  if (typeof key !== "string" || !key.startsWith(SAVED)) throw new Error("请选择要恢复的配置。");
  return serialise(key, async () => {
    await localStorageReady;
    const [tab, state, storage] = await Promise.all([chrome.tabs.get(tabId), chrome.storage.session.get(null), chrome.storage.local.get(key)]);
    const saved = storage[key];
    if (!canRestore(tab, state) || !saved || activeConfigs(state).has(key) || saved.urlHash !== await urlHash(tab.url)) {
      throw new Error("此配置已不可用，请重新打开弹窗。");
    }
    const records = { [bindingKey(tabId)]: key };
    if (saved.name) records[nameKey(tabId)] = saved.name;
    if (saved.rule) {
      records[monitorKey(tabId)] = { ...saved.rule, version: crypto.randomUUID(), epoch: crypto.randomUUID(), pageUrl: tab.url, activeUrl: tab.url,
        documentId: null, sequence: 0, status: saved.rule.paused ? "paused" : "waiting", lastText: null, triggerCount: 0, notificationError: "", lastTriggeredAt: null };
    }
    await chrome.storage.session.set(records);
  });
}

export function tabConfigKeys(tabId) {
  return [nameKey(tabId), monitorKey(tabId), bindingKey(tabId)];
}
