(() => {
  if (globalThis.__tabSelectionLink) return;
  globalThis.__tabSelectionLink = true;

  let active = null;
  let press = null;

  function selectedText() {
    if (document.activeElement?.matches('input[type="password"]')) return "";
    return document.getSelection()?.toString().trim() || "";
  }

  function parseLink(text) {
    // URL alone repairs missing slashes and can silently discard embedded whitespace.
    if (!/^https?:\/\/[^/]/i.test(text) || /[\s\\<>"\x00-\x1f\x7f]/u.test(text)) return null;
    try {
      const url = new URL(text);
      if (!url.hostname.startsWith("[") && !/^[\w-]+(?:\.[\w-]+)*\.?$/.test(url.hostname)) return null;
      return url;
    } catch { return null; }
  }

  function position(pointer, size, limit) {
    const max = limit - size - 4;
    const preferred = pointer + 12 <= max ? pointer + 12 : pointer - size - 12;
    return Math.max(4, Math.min(preferred, max));
  }

  function show(text, url, x, y) {
    const host = document.createElement("div");
    host.setAttribute("data-tab-link-ui", "");
    host.popover = "manual";
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:max-content!important;direction:ltr!important";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      button { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 1px solid #ffffff30; border-radius: 7px; cursor: pointer;
        color: #fff; background: #7053A4; box-shadow: 0 2px 5px #201B291F, 0 5px 16px #201B2926; user-select: none; }
      svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
      button:hover { filter: brightness(.94); }
      button:focus-visible { outline: 2px solid #7053A4; outline-offset: 2px; }
      @media (prefers-color-scheme: dark) { button { background: #C5A5F0; color: #2E1747; } }
    `;
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", "在新标签页打开");
    button.title = "在新标签页打开 " + url.host;
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(icon.namespaceURI, "path");
    path.setAttribute("d", "M9.5 2H14v4.5M14 2 6.5 9.5M6 3H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2V10");
    icon.append(path);
    button.append(icon);
    shadow.append(style, button);
    document.documentElement.append(host);
    host.showPopover();
    const { width, height } = host.getBoundingClientRect();
    host.style.setProperty("left", position(x, width, visualViewport.width) + "px", "important");
    host.style.setProperty("top", position(y, height, visualViewport.height) + "px", "important");

    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    function close() {
      controller.abort();
      host.remove();
      if (active?.host === host) active = null;
    }
    active = { host, close };
    window.addEventListener("keydown", event => { if (event.key === "Escape") close(); }, options);
    for (const name of ["scroll", "resize", "blur", "pagehide"]) window.addEventListener(name, close, options);
    document.addEventListener("selectionchange", () => { if (selectedText() !== text) close(); }, options);

    // Preserve the page selection until the user clicks, including in editable text.
    button.addEventListener("pointerdown", event => { event.preventDefault(); event.stopPropagation(); });
    button.addEventListener("click", async event => {
      event.stopPropagation();
      if (!event.isTrusted || event.button !== 0 || button.disabled) return;
      if (selectedText() !== text || !chrome.runtime?.id) return close();
      button.disabled = true;
      try {
        const response = await chrome.runtime.sendMessage({ type: "OPEN_SELECTED_LINK", url: url.href });
        if (response?.ok) return close();
      } catch { /* The extension may have been reloaded. */ }
      button.disabled = false;
      path.setAttribute("d", "M14 2v5H9M14 7a6 6 0 1 0-1.5 5");
      button.title = "打开失败，点击重试";
      button.setAttribute("aria-label", button.title);
    });
  }

  // A page control can preserve the old selection. Require a new selection or a drag
  // (text fields and shadow roots don't propagate selectstart to the document).
  window.addEventListener("mousedown", event => {
    if (!event.isTrusted || event.target === active?.host || !chrome.runtime?.id) return;
    active?.close();
    press = event.button === 0 ? { x: event.clientX, y: event.clientY, selecting: event.detail > 1 || event.shiftKey } : null;
  }, true);
  document.addEventListener("selectstart", event => { if (press && event.isTrusted) press.selecting = true; }, true);
  window.addEventListener("mouseup", event => {
    if (!press || !event.isTrusted || event.button !== 0 || event.target === active?.host || !chrome.runtime?.id) return;
    const { x, y, selecting } = press;
    press = null;
    if (!selecting && x === event.clientX && y === event.clientY) return;
    const text = selectedText();
    const url = parseLink(text);
    if (url && !document.querySelector("[data-tab-status-ui]")) show(text, url, event.clientX, event.clientY);
  }, true);
})();
