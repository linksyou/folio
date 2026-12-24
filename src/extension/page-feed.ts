import type { PageState } from "../shared/protocol.js";

const channel = "folio.popup.progress";

/** A read-only port from the actual popup to the top frame. No text or credentials. */
export function pageFeed(current: () => PageState) {
  const ports = new Set<chrome.runtime.Port>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const post = (port: chrome.runtime.Port, state: PageState) => {
    try { port.postMessage(state); } catch { ports.delete(port); }
  };
  const connect = (port: chrome.runtime.Port) => {
    if (port.name !== channel) return;
    const sender = port.sender;
    if (sender?.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")
      || (sender.frameId !== undefined && sender.frameId !== 0)) {
      port.disconnect();
      return;
    }
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    post(port, current());
  };
  const broadcast = (state: PageState) => {
    clearTimeout(timer);
    timer = undefined;
    for (const port of ports) post(port, state);
  };
  return {
    listen() { chrome.runtime.onConnect.addListener(connect); },
    update(state: PageState) {
      if (!ports.size) return;
      if (state.status !== "running") broadcast(state);
      else timer ??= setTimeout(() => broadcast(current()), 48);
    },
    close() {
      clearTimeout(timer);
      for (const port of ports) {
        try { port.disconnect(); } catch { /* extension reloaded */ }
      }
      ports.clear();
      try { chrome.runtime.onConnect.removeListener(connect); } catch { /* already detached */ }
    },
  };
}

/** Connect after injection. A sleeping/replaced document falls back to a status request. */
export function popupFeed(update: (state: PageState) => void) {
  let port: chrome.runtime.Port | undefined;
  let connecting = false;
  let closed = false;
  return {
    get connected() { return !!port; },
    async follow() {
      if (port || connecting || closed || !chrome.tabs?.connect) return;
      connecting = true;
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (closed || tab?.id === undefined) return;
        const next = chrome.tabs.connect(tab.id, { name: channel, frameId: 0 });
        port = next;
        next.onMessage.addListener((state: PageState) => {
          if (next === port && !closed) update(state);
        });
        next.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          if (next === port) port = undefined;
        });
      } catch { /* the tab may be closing */ }
      finally { connecting = false; }
    },
    close() {
      closed = true;
      port?.disconnect();
      port = undefined;
    },
  };
}
