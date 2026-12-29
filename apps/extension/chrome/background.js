// Super Mega Pump browser bridge (MV3 service worker).
// Connects to the SMP daemon at ws://127.0.0.1:<port>/browser and executes commands
// sent by chat sessions' `smp-browser` MCP server.

let ws = null;
let lastError = "";
let keepAlive = null;
const attached = new Set(); // tab ids with the debugger attached

// ---------- connection ----------

async function settings() {
  return chrome.storage.local.get({ port: "47831", token: "", enabled: true });
}

async function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const s = await settings();
  if (!s.enabled || !s.token) {
    lastError = s.enabled ? "no token set" : "disabled";
    return;
  }
  let sock;
  try {
    sock = new WebSocket(
      `ws://127.0.0.1:${s.port}/browser?role=extension&token=${encodeURIComponent(s.token)}`,
    );
  } catch (e) {
    lastError = String(e);
    return;
  }
  ws = sock;
  sock.onopen = () => {
    lastError = "";
    sock.send(
      JSON.stringify({
        type: "hello",
        version: chrome.runtime.getManifest().version,
        userAgent: navigator.userAgent,
      }),
    );
    clearInterval(keepAlive);
    // Traffic every <30s keeps the service worker alive.
    keepAlive = setInterval(() => {
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "ping" }));
    }, 20000);
  };
  sock.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (!msg.action) return;
    handle(msg).then(
      (result) => sock.send(JSON.stringify({ id: msg.id, ok: true, result })),
      (err) => sock.send(JSON.stringify({ id: msg.id, ok: false, error: String(err?.message ?? err) })),
    );
  };
  sock.onclose = (ev) => {
    if (ws === sock) ws = null;
    clearInterval(keepAlive);
    lastError = ev.reason || `closed (${ev.code})`;
  };
  sock.onerror = () => {
    lastError = "cannot reach daemon";
  };
}

chrome.alarms.create("smp-reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => void connect());
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => void connect());
chrome.storage.onChanged.addListener(() => {
  try {
    ws?.close();
  } catch {}
  ws = null;
  void connect();
});
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "status") {
    sendResponse({ connected: !!ws && ws.readyState === WebSocket.OPEN, error: lastError });
  } else if (msg?.type === "reconnect") {
    try {
      ws?.close();
    } catch {}
    ws = null;
    void connect().then(() => sendResponse({ ok: true }));
    return true;
  }
});
void connect();

// ---------- helpers ----------

async function resolveTab(tabId) {
  if (typeof tabId === "number") return chrome.tabs.get(tabId);
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active) return active;
  const [any] = await chrome.tabs.query({ active: true });
  if (!any) throw new Error("No active tab.");
  return any;
}

function tabInfo(t) {
  return { id: t.id, windowId: t.windowId, title: t.title, url: t.url, active: t.active };
}

function isRestricted(url) {
  return !url || /^(chrome|chrome-extension|edge|about|devtools|view-source):/.test(url) || /^https:\/\/chromewebstore\.google\.com/.test(url);
}

async function runInPage(tab, func, args = []) {
  if (isRestricted(tab.url)) throw new Error(`Cannot access ${tab.url || "this page"} (browser-protected page).`);
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
  if (res?.result && res.result.__error) throw new Error(res.result.__error);
  return res?.result;
}

async function dbg(tab) {
  if (isRestricted(tab.url)) throw new Error(`Cannot control ${tab.url || "this page"}.`);
  if (!attached.has(tab.id)) {
    await chrome.debugger.attach({ tabId: tab.id }, "1.3");
    attached.add(tab.id);
  }
  return (method, params = {}) => chrome.debugger.sendCommand({ tabId: tab.id }, method, params);
}
chrome.debugger.onDetach.addListener((src) => attached.delete(src.tabId));
chrome.tabs.onRemoved.addListener((id) => attached.delete(id));

function waitForLoad(tabId, timeout = 30000) {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") done();
    };
    const timer = setTimeout(done, timeout);
    chrome.tabs.onUpdated.addListener(listener);
    // It may already be complete (e.g. same-document navigation).
    chrome.tabs.get(tabId).then((t) => t.status === "complete" && setTimeout(() => t.status === "complete" && done(), 500));
  });
}

/** Viewport-centre coordinates of a ref, scrolled into view. */
async function locate(tab, ref) {
  const pt = await runInPage(tab, (r) => {
    const el = window.__smpRefs?.get(r)?.deref();
    if (!el || !el.isConnected) return { __error: `Unknown or stale ref '${r}'. Call browser_read_page again.` };
    el.scrollIntoView({ block: "center", inline: "center" });
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }, [ref]);
  return pt;
}

const KEYS = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Tab: { key: "Tab", code: "Tab", vk: 9 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  Delete: { key: "Delete", code: "Delete", vk: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  Home: { key: "Home", code: "Home", vk: 36 },
  End: { key: "End", code: "End", vk: 35 },
  PageUp: { key: "PageUp", code: "PageUp", vk: 33 },
  PageDown: { key: "PageDown", code: "PageDown", vk: 34 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
};

async function pressKey(send, chord) {
  const parts = chord.split("+");
  const main = parts.pop();
  const mods = parts.map((m) => m.toLowerCase());
  const modifiers =
    (mods.includes("alt") ? 1 : 0) |
    (mods.includes("control") || mods.includes("ctrl") ? 2 : 0) |
    (mods.includes("meta") || mods.includes("cmd") ? 4 : 0) |
    (mods.includes("shift") ? 8 : 0);
  const def =
    KEYS[main] ??
    (main.length === 1
      ? {
          key: main,
          code: /[a-z]/i.test(main) ? `Key${main.toUpperCase()}` : /\d/.test(main) ? `Digit${main}` : "",
          vk: main.toUpperCase().charCodeAt(0),
          text: modifiers & 6 ? undefined : main,
        }
      : { key: main, code: main, vk: 0 });
  const base = { modifiers, key: def.key, code: def.code, windowsVirtualKeyCode: def.vk, nativeVirtualKeyCode: def.vk };
  await send("Input.dispatchKeyEvent", { ...base, type: def.text ? "keyDown" : "rawKeyDown", ...(def.text ? { text: def.text } : {}) });
  await send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
}

// ---------- page-side scripts (self-contained; serialised into the tab) ----------

function pageRead(filter, maxChars) {
  if (!window.__smpRefs) window.__smpRefs = new Map();
  window.__smpRefs.clear();
  let n = 0;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none";
  };
  const sel =
    'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=menuitem],[role=tab],[role=switch],[role=option],[contenteditable=""],[contenteditable=true],[onclick]';
  const lines = [];
  const seen = new Set();
  const walk = (root) => {
    for (const el of root.querySelectorAll(sel)) {
      if (seen.has(el) || !visible(el)) continue;
      seen.add(el);
      const ref = "e" + ++n;
      window.__smpRefs.set(ref, new WeakRef(el));
      const tag = el.tagName.toLowerCase();
      const label =
        el.getAttribute("aria-label") ||
        el.innerText?.trim().replace(/\s+/g, " ").slice(0, 80) ||
        el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        el.getAttribute("alt") ||
        el.value ||
        "";
      const bits = [`[${ref}] ${tag}`];
      if (el.type && tag === "input") bits.push(`type=${el.type}`);
      if (el.getAttribute("role")) bits.push(`role=${el.getAttribute("role")}`);
      if (label) bits.push(`"${String(label).slice(0, 80)}"`);
      if (tag === "a" && el.href) bits.push(`-> ${el.href.slice(0, 120)}`);
      if ((tag === "input" || tag === "textarea") && el.type !== "password" && el.value) bits.push(`value="${el.value.slice(0, 60)}"`);
      if (el.checked) bits.push("checked");
      if (el.disabled) bits.push("disabled");
      lines.push(bits.join(" "));
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const text = (document.body?.innerText ?? "").trim();
  const out = {
    url: location.href,
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight, scrollY: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight },
    elements: lines.slice(0, 400),
    elementsTruncated: lines.length > 400,
  };
  if (filter === "all" || filter === "interactive") out.text = text.slice(0, maxChars);
  out.textTruncated = text.length > maxChars;
  return out;
}

function pageFocusAndClear(ref, clear) {
  const el = window.__smpRefs?.get(ref)?.deref();
  if (!el || !el.isConnected) return { __error: `Unknown or stale ref '${ref}'. Call browser_read_page again.` };
  el.scrollIntoView({ block: "center" });
  el.focus();
  if (clear) {
    if ("select" in el && typeof el.select === "function") el.select();
    else {
      const r = document.createRange();
      r.selectNodeContents(el);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
    }
  }
  return { ok: true };
}

function pageSelect(ref, value) {
  const el = window.__smpRefs?.get(ref)?.deref();
  if (!el || !el.isConnected) return { __error: `Unknown or stale ref '${ref}'.` };
  if (el.tagName !== "SELECT") return { __error: "Element is not a <select>." };
  const opt = [...el.options].find((o) => o.value === value || o.label === value || o.text.trim() === value);
  if (!opt) return { __error: `No option '${value}'. Options: ${[...el.options].map((o) => o.text.trim()).join(", ")}` };
  el.value = opt.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { selected: opt.text.trim() };
}

function pageScroll(ref, direction, amount) {
  if (ref) {
    const el = window.__smpRefs?.get(ref)?.deref();
    if (!el || !el.isConnected) return { __error: `Unknown or stale ref '${ref}'.` };
    el.scrollIntoView({ block: "center", inline: "center" });
  } else {
    const dx = direction === "left" ? -amount : direction === "right" ? amount : 0;
    const dy = direction === "up" ? -amount : direction === "down" ? amount : 0;
    window.scrollBy({ left: dx, top: dy, behavior: "instant" });
  }
  return { scrollY: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight };
}

function pageHasText(text) {
  return (document.body?.innerText ?? "").includes(text);
}

// ---------- command handlers ----------

async function handle({ action, params = {} }) {
  switch (action) {
    case "tabs.list": {
      const tabs = await chrome.tabs.query({});
      return tabs.map(tabInfo);
    }
    case "tabs.create": {
      const t = await chrome.tabs.create({ url: params.url, active: params.activate === true });
      await waitForLoad(t.id);
      return tabInfo(await chrome.tabs.get(t.id));
    }
    case "tabs.close": {
      await chrome.tabs.remove(params.tabId);
      return { closed: params.tabId };
    }
    case "navigate": {
      const tab = await resolveTab(params.tabId);
      if (params.url === "back") await chrome.tabs.goBack(tab.id);
      else if (params.url === "forward") await chrome.tabs.goForward(tab.id);
      else if (params.url === "reload") await chrome.tabs.reload(tab.id);
      else await chrome.tabs.update(tab.id, { url: params.url });
      await new Promise((r) => setTimeout(r, 150));
      await waitForLoad(tab.id);
      return tabInfo(await chrome.tabs.get(tab.id));
    }
    case "read": {
      const tab = await resolveTab(params.tabId);
      return runInPage(tab, pageRead, [params.filter ?? "interactive", params.maxChars ?? 20000]);
    }
    case "screenshot": {
      const tab = await resolveTab(params.tabId);
      const send = await dbg(tab);
      const r = await send("Page.captureScreenshot", { format: "png" });
      return { imageBase64: r.data, tabId: tab.id, url: tab.url };
    }
    case "click": {
      const tab = await resolveTab(params.tabId);
      let { x, y } = params;
      if (params.ref) ({ x, y } = await locate(tab, params.ref));
      if (typeof x !== "number" || typeof y !== "number") throw new Error("Provide ref, or both x and y.");
      const send = await dbg(tab);
      const button = params.button ?? "left";
      const count = params.doubleClick ? 2 : 1;
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      for (let i = 1; i <= count; i++) {
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: i });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: i });
      }
      return { clicked: { x: Math.round(x), y: Math.round(y) } };
    }
    case "type": {
      const tab = await resolveTab(params.tabId);
      const send = await dbg(tab);
      if (params.ref) {
        const pt = await locate(tab, params.ref);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await runInPage(tab, pageFocusAndClear, [params.ref, params.clear !== false]);
        if (params.clear !== false) await pressKey(send, "Delete");
      }
      await send("Input.insertText", { text: params.text });
      if (params.submit) await pressKey(send, "Enter");
      return { typed: params.text.length };
    }
    case "key": {
      const tab = await resolveTab(params.tabId);
      await pressKey(await dbg(tab), params.key);
      return { pressed: params.key };
    }
    case "scroll": {
      const tab = await resolveTab(params.tabId);
      return runInPage(tab, pageScroll, [params.ref ?? null, params.direction ?? "down", params.amount ?? 600]);
    }
    case "select": {
      const tab = await resolveTab(params.tabId);
      return runInPage(tab, pageSelect, [params.ref, params.value]);
    }
    case "evaluate": {
      const tab = await resolveTab(params.tabId);
      const send = await dbg(tab);
      const r = await send("Runtime.evaluate", {
        expression: params.expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return { value: r.result.value ?? null };
    }
    case "wait": {
      const tab = await resolveTab(params.tabId);
      const max = params.ms ?? 10000;
      if (!params.text) {
        await new Promise((r) => setTimeout(r, Math.min(max, 60000)));
        return { waited: max };
      }
      const start = Date.now();
      while (Date.now() - start < max) {
        if (await runInPage(tab, pageHasText, [params.text])) return { found: true, ms: Date.now() - start };
        await new Promise((r) => setTimeout(r, 400));
      }
      return { found: false, ms: max };
    }
    default:
      throw new Error(`Unknown browser action '${action}'.`);
  }
}
