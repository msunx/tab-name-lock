(() => {
  if (globalThis.__tabNameLock) {
    globalThis.__tabNameLock.sync();
    return;
  }

  let lockedTitle = null;
  let statusEmoji = "";
  let lastAppliedTitle = null;
  let originalTitle = document.title;
  let requestNumber = 0;
  let enabled = false;
  let observedRoot = null;
  let observedHead = null;

  // Observe only document/root/head structure, not the body of a busy application.
  const documentObserver = new MutationObserver(refreshStructure);
  const rootObserver = new MutationObserver(refreshStructure);
  const headObserver = new MutationObserver(enforce);

  function captureOriginalTitle() {
    // Only our last complete title is synthetic; never strip emoji from a site's own title.
    if (document.title !== lastAppliedTitle) originalTitle = document.title;
  }

  function enforce() {
    if (!enabled) return;
    if (!chrome.runtime?.id) {
      unlock();
      return;
    }
    captureOriginalTitle();
    const base = lockedTitle ?? originalTitle;
    const title = statusEmoji ? `${base}${base ? " " : ""}${statusEmoji}` : base;
    if (document.title !== title) {
      if (!document.head && document.documentElement && document.contentType === "text/html") {
        document.documentElement.prepend(document.createElement("head"));
      }
      document.title = title;
    }
    lastAppliedTitle = title;
  }

  function refreshStructure() {
    if (!enabled) return;
    if (document.documentElement !== observedRoot) {
      rootObserver.disconnect();
      observedRoot = document.documentElement;
      if (observedRoot) rootObserver.observe(observedRoot, { childList: true });
    }
    if (document.head !== observedHead) {
      headObserver.disconnect();
      observedHead = document.head;
      if (observedHead) headObserver.observe(observedHead, { childList: true, subtree: true, characterData: true });
    }
    enforce();
  }

  function release() {
    const wasEnabled = enabled;
    // Capture a site title written immediately before reset.
    if (wasEnabled) captureOriginalTitle();
    enabled = false;
    documentObserver.disconnect();
    rootObserver.disconnect();
    headObserver.disconnect();
    observedRoot = null;
    observedHead = null;
    lastAppliedTitle = null;
    if (wasEnabled) document.title = originalTitle;
  }

  function unlock() {
    release();
    lockedTitle = null;
    statusEmoji = "";
  }

  function update() {
    if (lockedTitle === null && !statusEmoji) {
      release();
      return;
    }
    enabled = true;
    documentObserver.observe(document, { childList: true });
    refreshStructure();
  }

  function apply(record) {
    lockedTitle = record?.title || null;
    update();
  }

  function setMonitorStatus(status) {
    const next = { running: "⏳", complete: "✅", unknown: "❓" }[status] || "";
    if (next === statusEmoji) return;
    statusEmoji = next;
    update();
  }

  async function sync() {
    const request = ++requestNumber;
    try {
      const response = await chrome.runtime.sendMessage({ type: "READ_OWN_NAME" });
      if (request !== requestNumber) return;
      if (response?.ok) apply(response.record);
    } catch {
      // An extension reload invalidates old content scripts; release the old lock.
      if (!chrome.runtime?.id) unlock();
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "SYNC_NAME") return;
    sync().then(() => sendResponse({ ok: true, title: lockedTitle }));
    return true;
  });

  // BFCache restores an existing document rather than running document_start again.
  window.addEventListener("pagehide", () => {
    ++requestNumber;
    unlock();
  });
  window.addEventListener("pageshow", () => sync());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") sync();
  });
  globalThis.__tabNameLock = { sync, setMonitorStatus };
  sync();
})();
