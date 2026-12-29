// background.js — MV3 service worker
// Manages the Offscreen Document and relays messages between it and each tab.

let offscreenCreating = null;

async function setupOffscreen() {
  // Await an in-flight creation first: the context can be listed before its script is ready.
  if (offscreenCreating) return offscreenCreating;
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
  if (contexts.length > 0) return offscreenCreating;
  offscreenCreating ??= chrome.offscreen
    .createDocument({ url: "offscreen.html", reasons: ["BLOBS"], justification: "Whisper voice processing" })
    .finally(() => { offscreenCreating = null; });
  return offscreenCreating;
}

// One port per tab, so replies go back to the tab that asked.
const ports = new Map();

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "voicebox") return;
  const client = crypto.randomUUID();
  ports.set(client, port);

  port.onMessage.addListener(async (msg) => {
    if (msg.type === "PING") return; // keeps the worker alive during long jobs
    try {
      await setupOffscreen();
      await chrome.runtime.sendMessage({ ...msg, target: "offscreen", client });
    } catch (err) {
      ports.get(client)?.postMessage({ id: msg.id, type: "ERROR", payload: { message: err.message } });
    }
  });

  port.onDisconnect.addListener(() => {
    ports.delete(client);
    // Release the model's memory only when no tab is using it.
    if (ports.size === 0) chrome.offscreen.closeDocument().catch(() => {});
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target === "background") ports.get(msg.client)?.postMessage(msg);
  else if (msg.type === "OPEN_SHORTCUTS") chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
});

// ─── Toolbar toggle (shortcut and toolbar icon) ─────────────────────────────

async function toggleInTab(tabId) {
  if (!tabId) return;
  const message = { type: "TOGGLE_VOICEBOX" };
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      console.warn("VoiceBox: cannot run on this page:", err.message);
    }
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-voicebox") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await toggleInTab(tab?.id);
});

chrome.action.onClicked.addListener((tab) => toggleInTab(tab?.id));
