const MODULE_ID = "live-transcript";
const SOCKET_NAME = `module.${MODULE_ID}`;
const RAW_JOURNAL_NAME = "Live Transcript Raw";

const IDLE_TIMEOUT_MS = 10 * 60 * 1000;

const STREAM_SAMPLE_RATE = 24000;
const STREAM_FRAME_SAMPLES = 2400; // 100 ms

const state = {
  idleTimer: null,
  eventSource: null,
  stream: null,
  recorder: null,
  recognition: null,
  streamSocket: null,
  audioContext: null,
  workletNode: null,
  streamRestartTimer: null,
  streamSessionId: "",
  streamReconnects: 0,
  segmentTimer: null,
  speechRestartTimer: null,
  sendQueue: [],
  running: false,
  sending: false,
  seq: 0,
  mimeType: "",
  browserSessionId: "",
  lines: [],
  raw: {
    sessionId: "",
    startedAt: null,
    engine: "",
    language: "",
    journalEntry: null,
    journalPage: null,
    text: "",
    lineCount: 0,
    saving: false,
    pending: false,
    failed: false
  },
  root: null
};

Hooks.once("init", () => {
  registerSettings();
});

Hooks.once("ready", () => {
  buildOverlay();
  game.socket.on(SOCKET_NAME, onSocketEvent);
  globalThis.LiveTranscript = {
    start,
    stop,
    toggle,
    connect: connectEvents,
    recentText: recentTranscriptText,
    contextText: recentTranscriptText,
    lines: () => state.lines.slice(),
    sendToAssistant: sendLineToAssistant,
    rawText: () => state.raw.text,
    flushRawTranscript: flushRawTranscriptSave,
    resetPosition: resetOverlayPosition,
    state
  };
  window.addEventListener("resize", keepOverlayInViewport);

});

function registerSettings() {
  game.settings.register(MODULE_ID, "serviceUrl", {
    name: "Service URL",
    hint: "Advanced. Used only when Engine is Local Service. Usually http://127.0.0.1:8798.",
    scope: "client",
    config: true,
    type: String,
    default: "http://127.0.0.1:8798"
  });

  game.settings.register(MODULE_ID, "engine", {
    name: "Engine",
    hint: "Browser recognition needs no server. Local Service sends short audio segments to a bridge; Local Service (streaming) streams the microphone to the bridge over WebSocket and shows words as you speak.",
    scope: "client",
    config: true,
    type: String,
    choices: {
      "browser-webspeech": "Browser Web Speech",
      service: "Local Service",
      "service-stream": "Local Service (streaming)"
    },
    default: "browser-webspeech"
  });

  game.settings.register(MODULE_ID, "serviceEngine", {
    name: "Service engine",
    hint: "Advanced. Engine name sent to the service when Engine is Local Service.",
    scope: "client",
    config: true,
    type: String,
    default: "default"
  });

  game.settings.register(MODULE_ID, "language", {
    name: "Language",
    hint: "Speech recognition language.",
    scope: "client",
    config: true,
    type: String,
    choices: {
      "browser-default": "Browser Default",
      "en-US": "English (US)",
      "en-GB": "English (UK)",
      "ru-RU": "Russian",
      "de-DE": "German",
      "fr-FR": "French",
      "es-ES": "Spanish",
      "it-IT": "Italian",
      "pt-BR": "Portuguese (Brazil)",
      "pl-PL": "Polish",
      "uk-UA": "Ukrainian",
      "ja-JP": "Japanese",
      "ko-KR": "Korean",
      "zh-CN": "Chinese (Simplified)",
      "custom": "Custom"
    },
    default: "browser-default"
  });

  game.settings.register(MODULE_ID, "customLanguage", {
    name: "Custom language",
    hint: "BCP 47 language tag used when Language is Custom, for example nl-NL or pt-PT.",
    scope: "client",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "prompt", {
    name: "Phrase hints",
    hint: "Campaign terms passed to engines that support contextual hints.",
    scope: "client",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "segmentMs", {
    name: "Segment length",
    hint: "Local Service only. Audio segment length in milliseconds. Shorter is faster, longer is usually more accurate.",
    scope: "client",
    config: true,
    type: Number,
    range: { min: 2000, max: 15000, step: 1000 },
    default: 3000
  });

  game.settings.register(MODULE_ID, "assistantCommand", {
    name: "Assistant command",
    hint: "Chat command put in front of a transcript line when it is sent to the chat input with the arrow button, for example /ai for GM Assistant. Leave empty for plain text.",
    scope: "client",
    config: true,
    type: String,
    default: "/ai"
  });

  game.settings.register(MODULE_ID, "overlayCustomPosition", {
    name: "Overlay custom position",
    scope: "client",
    config: false,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "overlayPosition", {
    name: "Overlay position",
    hint: "Screen position for the live transcript overlay.",
    scope: "client",
    config: true,
    type: String,
    choices: {
      "left-center": "Left center",
      "top-center": "Top center",
      "top-right": "Top right",
      "bottom-center": "Bottom center"
    },
    default: "left-center",
    onChange: () => {
      void game.settings.set(MODULE_ID, "overlayCustomPosition", "").then(applyOverlayPosition);
    }
  });

  game.settings.register(MODULE_ID, "broadcastToPlayers", {
    name: "Broadcast to players",
    hint: "Show final GM transcript lines to connected players through Foundry sockets.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    restricted: true
  });

  game.settings.register(MODULE_ID, "postToChat", {
    name: "Post to GM chat",
    hint: "Also copy final transcript lines to the chat log as GM-only whispers.",
    scope: "client",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, "saveRawTranscript", {
    name: "Save raw transcript",
    hint: "Persist final GM transcript lines to a GM-only Journal for post-session summaries.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    restricted: true
  });
}

function buildOverlay() {
  if (state.root) return;
  const root = document.createElement("div");
  root.id = "live-transcript";
  root.innerHTML = `
    <div class="lt-panel">
      <div class="lt-head" data-lt-drag title="Drag to move">
        <span class="lt-dot" data-lt-dot></span>
        <span class="lt-status" data-lt-status>transcript idle</span>
        ${game.user.isGM ? `
          <div class="lt-controls">
            <button type="button" data-lt-start>Start</button>
            <button type="button" data-lt-stop disabled>Stop</button>
          </div>
        ` : ""}
      </div>
      <div class="lt-text" data-lt-text></div>
      ${game.user.isGM ? `<ol class="lt-lines" data-lt-lines aria-label="Live transcript lines"></ol>` : ""}
    </div>
  `;
  document.body.appendChild(root);
  state.root = root;
  applyOverlayPosition();

  root.querySelector("[data-lt-start]")?.addEventListener("click", start);
  root.querySelector("[data-lt-stop]")?.addEventListener("click", stop);
  root.querySelector("[data-lt-lines]")?.addEventListener("click", onLineClick);
  root.querySelector("[data-lt-drag]")?.addEventListener("pointerdown", beginOverlayDrag);
}

function applyOverlayPosition() {
  if (!state.root) return;
  const custom = overlayCustomPosition();
  if (custom) {
    state.root.dataset.position = "custom";
    setOverlayPixels(custom.left, custom.top);
    return;
  }

  state.root.style.left = "";
  state.root.style.top = "";
  state.root.style.right = "";
  state.root.style.bottom = "";
  state.root.style.transform = "";
  state.root.dataset.position = game.settings.get(MODULE_ID, "overlayPosition") || "left-center";
}

function overlayCustomPosition() {
  const raw = String(game.settings.get(MODULE_ID, "overlayCustomPosition") || "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Number.isFinite(parsed.left) || !Number.isFinite(parsed.top)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clampOverlayPosition(left, top) {
  const rect = state.root?.getBoundingClientRect();
  const width = rect?.width || 320;
  const height = rect?.height || 120;
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const maxTop = Math.max(margin, window.innerHeight - height - margin);
  return {
    left: Math.min(Math.max(margin, left), maxLeft),
    top: Math.min(Math.max(margin, top), maxTop)
  };
}

function setOverlayPixels(left, top) {
  const pos = clampOverlayPosition(left, top);
  state.root.style.left = `${Math.round(pos.left)}px`;
  state.root.style.top = `${Math.round(pos.top)}px`;
  state.root.style.right = "auto";
  state.root.style.bottom = "auto";
  state.root.style.transform = "none";
}

async function saveOverlayPosition(left, top) {
  const pos = clampOverlayPosition(left, top);
  await game.settings.set(MODULE_ID, "overlayCustomPosition", JSON.stringify({
    left: Math.round(pos.left),
    top: Math.round(pos.top)
  }));
}

async function resetOverlayPosition() {
  await game.settings.set(MODULE_ID, "overlayCustomPosition", "");
  applyOverlayPosition();
}

function keepOverlayInViewport() {
  if (!state.root || state.root.dataset.position !== "custom") return;
  const rect = state.root.getBoundingClientRect();
  const pos = clampOverlayPosition(rect.left, rect.top);
  setOverlayPixels(pos.left, pos.top);
  void saveOverlayPosition(pos.left, pos.top);
}

function beginOverlayDrag(event) {
  if (event.button !== 0) return;
  if (event.target.closest("button, input, textarea, select, a")) return;

  const rect = state.root.getBoundingClientRect();
  const offsetX = event.clientX - rect.left;
  const offsetY = event.clientY - rect.top;
  state.root.dataset.position = "custom";
  state.root.dataset.dragging = "true";
  setOverlayPixels(rect.left, rect.top);
  event.preventDefault();

  const onMove = moveEvent => {
    setOverlayPixels(moveEvent.clientX - offsetX, moveEvent.clientY - offsetY);
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    delete state.root.dataset.dragging;
    const next = state.root.getBoundingClientRect();
    void saveOverlayPosition(next.left, next.top);
  };

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp, { once: true });
}

function serviceUrl() {
  return String(game.settings.get(MODULE_ID, "serviceUrl") || "").replace(/\/+$/, "");
}

function engineName() {
  return String(game.settings.get(MODULE_ID, "engine") || "").trim().toLowerCase();
}

function isBrowserSpeechEngine(engine = engineName()) {
  return engine === "browser-webspeech" || engine === "webspeech" || engine === "browser";
}

function isStreamingEngine(engine = engineName()) {
  return engine === "service-stream" || engine === "stream" || engine === "streaming";
}

function serviceEngineName(engine = engineName()) {
  if (engine && !["browser-webspeech", "webspeech", "browser", "service", "local-service", "service-stream", "stream", "streaming"].includes(engine)) {
    return engine;
  }
  return String(game.settings.get(MODULE_ID, "serviceEngine") || "default").trim() || "default";
}

function browserLanguage() {
  return String(globalThis.navigator?.language || "").trim() || "en-US";
}

function languageHint() {
  const language = String(game.settings.get(MODULE_ID, "language") || "browser-default").trim();
  if (!language || language === "browser-default") return browserLanguage();
  if (language === "custom") {
    return String(game.settings.get(MODULE_ID, "customLanguage") || "").trim() || browserLanguage();
  }
  return language;
}

function setStatus(text, level = "idle") {
  const status = state.root?.querySelector("[data-lt-status]");
  const dot = state.root?.querySelector("[data-lt-dot]");
  if (status) status.textContent = text;
  if (dot) dot.dataset.level = level;
}

function setControls() {
  const startButton = state.root?.querySelector("[data-lt-start]");
  const stopButton = state.root?.querySelector("[data-lt-stop]");
  if (startButton) startButton.disabled = state.running;
  if (stopButton) stopButton.disabled = !state.running;
}

function setTranscript(text, quiet = false, partial = false) {
  const el = state.root?.querySelector("[data-lt-text]");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("lt-partial", Boolean(partial && text));
  state.root.classList.toggle("lt-has-text", Boolean(text));
  if (!quiet && text) window.setTimeout(() => {
    if (!state.running) state.root?.classList.remove("lt-has-text");
  }, 12000);
}

function appendTranscriptLine(event) {
  const text = String(event.text || "").trim();
  if (!text) return;
  const ts = new Date(event.ts || Date.now());
  const stamp = Number.isNaN(ts.getTime())
    ? ""
    : ts.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  state.lines.push({
    seq: event.seq,
    text,
    stamp,
    engine: event.engine || ""
  });
  if (state.lines.length > 250) state.lines.splice(0, state.lines.length - 250);
  void appendRawTranscriptLine(event, text, stamp);
  renderTranscriptLog();
}

// A refined version of an already shown line (streaming engines re-transcribe each
// phrase with a more accurate model after the pause). Replaces the line in place.
function updateTranscriptLine(event) {
  const text = String(event.text || "").trim();
  const seq = Number(event.seq);
  if (!text || !Number.isFinite(seq)) return;
  const line = state.lines.find(l => Number(l.seq) === seq);
  if (!line || line.text === text) return;
  const previous = line.text;
  line.text = text;
  line.refined = true;
  if (game.user.isGM) {
    const row = state.root?.querySelector(`[data-lt-lines] [data-seq="${seq}"] .lt-line-text`);
    if (row) row.textContent = text;
    replaceRawTranscriptLine(previous, text);
  }
  const current = state.root?.querySelector("[data-lt-text]");
  if (current && current.textContent === previous) setTranscript(text);
}

function beginRawTranscriptSession({ sessionId = "", engine = "", language = "" } = {}) {
  if (!game.user.isGM) return;
  state.raw.sessionId = sessionId || new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  state.raw.startedAt = new Date();
  state.raw.engine = engine || "";
  state.raw.language = language || "";
  state.raw.journalEntry = null;
  state.raw.journalPage = null;
  state.raw.text = "";
  state.raw.lineCount = 0;
  state.raw.saving = false;
  state.raw.pending = false;
  state.raw.failed = false;
}

function ensureRawTranscriptSession(event = {}) {
  if (state.raw.startedAt) return;
  beginRawTranscriptSession({
    sessionId: event.session_id || state.browserSessionId,
    engine: event.engine || engineName(),
    language: event.meta?.language || languageHint()
  });
}

async function appendRawTranscriptLine(event, text, stamp) {
  if (!game.user.isGM || !game.settings.get(MODULE_ID, "saveRawTranscript")) return;
  ensureRawTranscriptSession(event);
  const scene = canvas?.scene?.name || "";
  const parts = [stamp || rawClock(event.ts)];
  if (scene) parts.push(scene);
  if (event.engine) parts.push(event.engine);
  state.raw.text += `[${parts.join(" | ")}] ${text}\n`;
  state.raw.lineCount += 1;
  queueRawTranscriptSave();
}

function replaceRawTranscriptLine(previous, text) {
  if (!game.user.isGM || !state.raw.text) return;
  const marker = `] ${previous}\n`;
  const at = state.raw.text.lastIndexOf(marker);
  if (at < 0) return;
  state.raw.text = `${state.raw.text.slice(0, at)}] ${text}\n${state.raw.text.slice(at + marker.length)}`;
  queueRawTranscriptSave();
}

function queueRawTranscriptSave() {
  state.raw.pending = true;
  if (!state.raw.saving) void drainRawTranscriptSave();
}

async function drainRawTranscriptSave() {
  state.raw.saving = true;
  try {
    while (state.raw.pending) {
      state.raw.pending = false;
      await saveRawTranscriptNow();
    }
  } catch (error) {
    console.error(`${MODULE_ID} raw transcript save failed`, error);
    if (!state.raw.failed) {
      state.raw.failed = true;
      ui.notifications.error(`Raw transcript save failed: ${error.message || error}`);
    }
  } finally {
    state.raw.saving = false;
    if (state.raw.pending) void drainRawTranscriptSave();
  }
}

async function flushRawTranscriptSave() {
  while (state.raw.saving) await wait(25);
  if (state.raw.pending) await drainRawTranscriptSave();
}

async function saveRawTranscriptNow() {
  if (!state.raw.text.trim()) return;
  const page = await ensureRawTranscriptPage();
  await page.update({ "text.content": rawTranscriptHTML() });
}

async function ensureRawTranscriptPage() {
  if (state.raw.journalPage) return state.raw.journalPage;

  let entry = state.raw.journalEntry || game.journal.getName(RAW_JOURNAL_NAME);
  if (!entry) {
    entry = await JournalEntry.create({
      name: RAW_JOURNAL_NAME,
      ownership: { default: 0, [game.user.id]: 3 }
    });
  }
  state.raw.journalEntry = entry;

  const [page] = await entry.createEmbeddedDocuments("JournalEntryPage", [{
    name: rawTranscriptPageName(),
    type: "text",
    text: {
      content: rawTranscriptHTML(),
      format: globalThis.CONST?.JOURNAL_ENTRY_PAGE_FORMATS?.HTML ?? 1
    }
  }]);
  state.raw.journalPage = page;
  return page;
}

function rawTranscriptPageName() {
  const started = state.raw.startedAt || new Date();
  const date = rawDateTime(started).replace(":", ".");
  const scene = canvas?.scene?.name ? ` - ${canvas.scene.name}` : "";
  return `${date}${scene}`.slice(0, 90);
}

function rawTranscriptHTML() {
  const started = state.raw.startedAt || new Date();
  const scene = canvas?.scene?.name || "";
  const meta = [
    ["Started", rawDateTime(started)],
    ["World", game.world?.title || game.world?.id || ""],
    ["Scene", scene],
    ["GM", game.user?.name || ""],
    ["Engine", state.raw.engine],
    ["Language", state.raw.language],
    ["Session", state.raw.sessionId],
    ["Lines", String(state.raw.lineCount)]
  ].filter(([, value]) => value);
  const list = meta.map(([label, value]) => `<li><strong>${escapeHTML(label)}:</strong> ${escapeHTML(value)}</li>`).join("");
  return [
    `<h1>Live Transcript ${escapeHTML(rawDateTime(started))}</h1>`,
    `<ul>${list}</ul>`,
    "<h2>Raw Transcript</h2>",
    `<pre>${escapeHTML(state.raw.text.trimEnd())}</pre>`
  ].join("");
}

function rawClock(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function rawDateTime(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function wait(ms) {
  return new Promise(resolve => window.setTimeout(resolve, ms));
}

const VISIBLE_LINES = 40;

function renderTranscriptLog() {
  const list = state.root?.querySelector("[data-lt-lines]");
  if (!list) return;
  const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 8;
  const rows = state.lines.slice(-VISIBLE_LINES).map(line => `
    <li class="lt-line${line.sent ? " lt-line-sent" : ""}" data-seq="${escapeHTML(String(line.seq))}">
      <span class="lt-line-text">${escapeHTML(line.text)}</span>
      <button type="button" class="lt-line-copy" data-lt-copy title="Copy this line" aria-label="Copy this line"><i class="fas fa-copy" aria-hidden="true"></i></button>
      <button type="button" class="lt-line-send" data-lt-send title="Put this line into the chat input (${escapeHTML(assistantCommand() || "plain text")})">&rarr;</button>
    </li>`);
  list.innerHTML = rows.join("");
  if (atBottom || !state.lines.length) list.scrollTop = list.scrollHeight;
}

async function onLineClick(event) {
  const button = event.target.closest("[data-lt-send], [data-lt-copy]");
  if (!button) return;
  const row = button.closest("[data-seq]");
  const line = state.lines.find(l => String(l.seq) === row?.dataset.seq);
  if (!line) return;
  event.preventDefault();
  if (button.hasAttribute("data-lt-copy")) {
    try {
      await game.clipboard.copyPlainText(line.text);
      ui.notifications.info("Transcript line copied.");
    } catch (error) {
      ui.notifications.error("Could not copy the transcript line.");
    }
    return;
  }
  sendLineToAssistant(line.text);
  line.sent = true;
  row.classList.add("lt-line-sent");
}

function assistantCommand() {
  return String(game.settings.get(MODULE_ID, "assistantCommand") || "").trim();
}

function chatInputElement() {
  return document.querySelector("#chat-message")
    || document.querySelector("textarea[name='message']")
    || null;
}

// Put a transcript line into the chat input without sending it, so several lines
// can be collected and edited before the assistant command goes out.
function sendLineToAssistant(text) {
  const clean = String(text || "").trim();
  if (!clean) return false;
  const input = chatInputElement();
  if (!input) {
    ui.notifications.warn("Chat input not found.");
    return false;
  }
  const command = assistantCommand();
  const current = chatInputText(input);
  const addition = current ? ` ${clean}` : (command ? `${command} ${clean}` : clean);

  if (input instanceof HTMLTextAreaElement) {
    input.value = `${input.value}${addition}`;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    return true;
  }

  // Foundry 13+: <prose-mirror> editor. Type into its contenteditable so ProseMirror
  // records the change; setting .value does nothing while the editor is active.
  const editable = input.querySelector(".editor-content[contenteditable], [contenteditable='true']") || input;
  editable.focus();
  const selection = window.getSelection();
  if (selection && editable.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(editable);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const inserted = document.execCommand("insertText", false, addition);
  if (!inserted) {
    try {
      input.value = `${current}${addition}`;
    } catch (error) {
      console.warn(`${MODULE_ID} chat input insert failed`, error);
      return false;
    }
  }
  return true;
}

function chatInputText(input) {
  if (input instanceof HTMLTextAreaElement) return String(input.value || "");
  const editable = input.querySelector(".editor-content[contenteditable], [contenteditable='true']");
  if (editable) return String(editable.textContent || "").trim();
  return String(input.value || "").replace(/<[^>]+>/g, " ").trim();
}

function recentTranscriptText() {
  return state.lines.slice(-8).map(line => line.text.trim()).filter(Boolean).join("\n").trim();
}

async function toggle() {
  return state.running ? stop() : start();
}

function clearIdleTimer() {
  if (state.idleTimer !== null) window.clearTimeout(state.idleTimer);
  state.idleTimer = null;
}

// Only local ASR speech counts: transport traffic, reconnects, remote captions,
// and corrections to old lines must not keep the microphone open.
function noteSpeechActivity(text) {
  if (!state.running || !String(text || "").trim()) return;
  armIdleTimer();
}

function armIdleTimer() {
  clearIdleTimer();
  if (!state.running) return;
  state.idleTimer = window.setTimeout(async () => {
    state.idleTimer = null;
    if (!state.running) return;
    await stop();
    setStatus("stopped after 10 minutes without speech", "idle");
  }, IDLE_TIMEOUT_MS);
}

async function start() {
  if (!game.user.isGM) return ui.notifications.warn("Only the GM can start transcription.");
  if (state.running) return;

  try {
    if (isBrowserSpeechEngine()) {
      startBrowserSpeech();
      return;
    }
    if (isStreamingEngine()) {
      await startStreaming();
      return;
    }

    setStatus("connecting service", "pending");
    setControls();
    connectEvents();

    const engine = engineName();
    const body = {
      engine: serviceEngineName(engine),
      language: languageHint(),
      prompt: game.settings.get(MODULE_ID, "prompt")
    };
    const response = await fetch(`${serviceUrl()}/session/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(await response.text());

    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    state.running = true;
    state.seq = 0;
    state.lines = [];
    beginRawTranscriptSession({
      engine: body.engine,
      language: body.language
    });
    renderTranscriptLog();
    state.mimeType = chooseMimeType();
    setStatus("listening", "active");
    setControls();
    recordNextSegment();
  } catch (error) {
    console.error(`${MODULE_ID} start failed`, error);
    state.running = false;
    await cleanupCapture();
    setStatus("start failed", "error");
    ui.notifications.error(`Transcription failed to start: ${error.message || error}`);
    setControls();
  } finally {
    if (state.running) armIdleTimer();
  }
}

async function stop() {
  if (!game.user.isGM) return;
  clearIdleTimer();
  if (state.recognition || isBrowserSpeechEngine()) {
    stopBrowserSpeech();
    return;
  }
  if (state.streamSocket || state.audioContext || isStreamingEngine()) {
    await stopStreaming();
    return;
  }

  state.running = false;
  setStatus("stopping", "pending");
  setControls();

  if (state.segmentTimer) {
    window.clearTimeout(state.segmentTimer);
    state.segmentTimer = null;
  }
  if (state.recorder && state.recorder.state !== "inactive") {
    state.recorder.stop();
  }
  await cleanupCapture();

  try {
    await fetch(`${serviceUrl()}/session/stop`, { method: "POST" });
  } catch (error) {
    console.warn(`${MODULE_ID} stop request failed`, error);
  }
  await flushRawTranscriptSave();
  setStatus("stopped", "idle");
  setControls();
}

function speechRecognitionClass() {
  return globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
}

function speechLanguage() {
  const language = languageHint();
  const normalized = language.toLowerCase();
  if (normalized === "ru") return "ru-RU";
  if (normalized === "en") return "en-US";
  return language || browserLanguage();
}

function startBrowserSpeech() {
  const Recognition = speechRecognitionClass();
  if (!Recognition) {
    throw new Error("Browser SpeechRecognition is not available. Use Chrome or Edge.");
  }

  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (state.speechRestartTimer) {
    window.clearTimeout(state.speechRestartTimer);
    state.speechRestartTimer = null;
  }

  const recognition = new Recognition();
  const sessionId = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  recognition.lang = speechLanguage();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  recognition.addEventListener("start", () => {
    setStatus(`browser speech ${recognition.lang}`, "active");
  });

  recognition.addEventListener("result", event => {
    const interim = [];
    const finals = [];
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const text = String(result[0]?.transcript || "").trim();
      if (!text) continue;
      noteSpeechActivity(text);
      if (result.isFinal) finals.push(text);
      else interim.push(text);
    }

    if (interim.length) {
      setTranscript(interim.join(" "), true);
      setStatus("browser speech live", "active");
    }
    if (finals.length) emitBrowserTranscript(finals.join(" "), recognition.lang);
  });

  recognition.addEventListener("error", event => {
    const error = event.error || "unknown";
    console.error(`${MODULE_ID} browser speech error`, event);
    setStatus(`speech ${error}`, "error");
    if (["not-allowed", "service-not-allowed", "language-not-supported"].includes(error)) {
      clearIdleTimer();
      state.running = false;
      state.recognition = null;
      setControls();
    }
  });

  recognition.addEventListener("end", () => {
    if (!state.running || state.recognition !== recognition) return;
    setStatus("browser speech reconnecting", "pending");
    state.speechRestartTimer = window.setTimeout(() => {
      if (!state.running || state.recognition !== recognition) return;
      try {
        recognition.start();
      } catch (error) {
        console.warn(`${MODULE_ID} browser speech restart failed`, error);
      }
    }, 250);
  });

  state.recognition = recognition;
  state.browserSessionId = sessionId;
  state.running = true;
  state.seq = 0;
  state.sendQueue = [];
  state.lines = [];
  beginRawTranscriptSession({
    sessionId,
    engine: "browser-webspeech",
    language: recognition.lang
  });
  renderTranscriptLog();
  setTranscript("", true);
  setStatus("starting browser speech", "pending");
  setControls();
  try {
    recognition.start();
  } catch (error) {
    state.running = false;
    state.recognition = null;
    setControls();
    throw error;
  }
}

function stopBrowserSpeech() {
  state.running = false;
  setStatus("stopping", "pending");
  setControls();

  if (state.speechRestartTimer) {
    window.clearTimeout(state.speechRestartTimer);
    state.speechRestartTimer = null;
  }

  const recognition = state.recognition;
  state.recognition = null;
  if (recognition) {
    try {
      recognition.stop();
    } catch (error) {
      console.warn(`${MODULE_ID} browser speech stop failed`, error);
    }
  }
  cleanupCapture();

  broadcast({
    type: "session.stopped",
    session: {
      id: state.browserSessionId,
      engine: "browser-webspeech",
      active: false
    }
  });
  void flushRawTranscriptSave();
  setStatus("stopped", "idle");
  setControls();
}

function emitBrowserTranscript(text, language) {
  const clean = String(text || "").trim();
  if (!clean) return;
  const event = {
    type: "transcript.final",
    session_id: state.browserSessionId,
    seq: ++state.seq,
    engine: "browser-webspeech",
    text: clean,
    meta: {
      source: "browser-speech-recognition",
      language
    },
    ts: new Date().toISOString()
  };
  handleTranscript(event);
  broadcast(event);
}

// --- streaming engine: microphone -> PCM16 over WebSocket -> bridge -----------------

function streamUrl() {
  const base = serviceUrl().replace(/^http/i, "ws");
  return `${base}/stream`;
}

function workletUrl() {
  const path = `modules/${MODULE_ID}/scripts/pcm-worklet.js`;
  const route = globalThis.foundry?.utils?.getRoute;
  return typeof route === "function" ? route(path) : `/${path}`;
}

async function startStreaming() {
  if (!globalThis.WebSocket || !globalThis.AudioWorkletNode) {
    throw new Error("This browser does not support WebSocket audio streaming.");
  }
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }

  setStatus("connecting service", "pending");
  setControls();

  const sessionId = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  state.streamSessionId = sessionId;
  state.streamReconnects = 0;
  state.running = true;
  state.seq = 0;
  state.lines = [];
  beginRawTranscriptSession({
    sessionId,
    engine: serviceEngineName() === "default" ? "service-stream" : serviceEngineName(),
    language: languageHint()
  });
  renderTranscriptLog();
  setTranscript("", true);

  try {
    // capture first: the real AudioContext rate is reported in session.start
    await openStreamCapture();
    await openStreamSocket();
    setStatus("listening (streaming)", "active");
  } catch (error) {
    state.running = false;
    await cleanupCapture();
    closeStreamSocket();
    throw error;
  }
  setControls();
}

function openStreamSocket() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = new WebSocket(streamUrl());
    socket.binaryType = "arraybuffer";
    state.streamSocket = socket;

    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({
        type: "session.start",
        engine: serviceEngineName(),
        language: languageHint(),
        prompt: game.settings.get(MODULE_ID, "prompt"),
        sampleRate: state.audioContext?.sampleRate || STREAM_SAMPLE_RATE,
        format: "pcm16",
        client: streamClientInfo()
      }));
    });
    socket.addEventListener("message", event => {
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!settled && payload.type === "session.started") {
        settled = true;
        resolve();
      }
      if (!settled && payload.type === "error") {
        settled = true;
        reject(new Error(payload.error || "service error"));
        return;
      }
      onStreamEvent(payload);
    });
    socket.addEventListener("error", () => {
      if (!settled) {
        settled = true;
        reject(new Error(`Cannot reach the streaming service at ${streamUrl()}`));
      }
    });
    socket.addEventListener("close", event => {
      if (state.streamSocket === socket) state.streamSocket = null;
      if (!settled) {
        settled = true;
        reject(new Error(event.reason || "service closed the connection"));
        return;
      }
      if (state.running) scheduleStreamReconnect();
    });
  });
}

function scheduleStreamReconnect() {
  if (!state.running || state.streamRestartTimer) return;
  if (state.streamReconnects >= 10) {
    setStatus("service lost", "error");
    void stopStreaming();
    return;
  }
  state.streamReconnects += 1;
  setStatus("service reconnecting", "pending");
  state.streamRestartTimer = window.setTimeout(async () => {
    state.streamRestartTimer = null;
    if (!state.running) return;
    try {
      await openStreamSocket();
      setStatus("listening (streaming)", "active");
    } catch (error) {
      console.warn(`${MODULE_ID} stream reconnect failed`, error);
      scheduleStreamReconnect();
    }
  }, Math.min(1000 * state.streamReconnects, 5000));
}

function streamClientInfo() {
  const track = state.stream?.getAudioTracks?.()[0];
  const settings = track?.getSettings?.() || {};
  return {
    device: track?.label || "",
    trackSampleRate: settings.sampleRate || null,
    contextSampleRate: state.audioContext?.sampleRate || null,
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGainControl,
    userAgent: navigator.userAgent
  };
}

async function openStreamCapture() {
  state.stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });
  const context = new AudioContext({ sampleRate: STREAM_SAMPLE_RATE });
  state.audioContext = context;
  if (context.sampleRate !== STREAM_SAMPLE_RATE) {
    throw new Error(`Audio context runs at ${context.sampleRate} Hz, streaming needs ${STREAM_SAMPLE_RATE} Hz.`);
  }
  console.info(`${MODULE_ID} streaming capture`, streamClientInfo());
  await context.audioWorklet.addModule(workletUrl());
  const source = context.createMediaStreamSource(state.stream);
  const node = new AudioWorkletNode(context, "live-transcript-pcm", {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 1,
    processorOptions: { frameSamples: STREAM_FRAME_SAMPLES }
  });
  node.port.onmessage = event => {
    const socket = state.streamSocket;
    if (state.running && socket?.readyState === WebSocket.OPEN) socket.send(event.data);
  };
  source.connect(node);
  state.workletNode = node;
  if (context.state === "suspended") {
    await context.resume().catch(() => {});
  }
  if (context.state !== "running") {
    // autoplay policy: the browser still requires a user gesture. Resume on the first click or key.
    setStatus("click anywhere to enable the microphone", "pending");
    const resume = () => {
      context.resume().then(() => {
        if (state.running && state.audioContext === context) setStatus("listening (streaming)", "active");
      }).catch(() => {});
    };
    window.addEventListener("pointerdown", resume, { once: true, capture: true });
    window.addEventListener("keydown", resume, { once: true, capture: true });
  }
}

function closeStreamSocket() {
  if (state.streamRestartTimer) {
    window.clearTimeout(state.streamRestartTimer);
    state.streamRestartTimer = null;
  }
  const socket = state.streamSocket;
  state.streamSocket = null;
  if (socket && socket.readyState <= WebSocket.OPEN) {
    try {
      socket.close(1000, "stopped");
    } catch (error) {
      console.warn(`${MODULE_ID} stream close failed`, error);
    }
  }
}

async function stopStreaming() {
  state.running = false;
  setStatus("stopping", "pending");
  setControls();
  if (state.streamRestartTimer) {
    window.clearTimeout(state.streamRestartTimer);
    state.streamRestartTimer = null;
  }

  const socket = state.streamSocket;
  await cleanupCapture();
  if (socket && socket.readyState === WebSocket.OPEN) {
    // ask the bridge to flush the last phrase; it answers with session.stopped and closes
    try {
      socket.send(JSON.stringify({ type: "session.stop" }));
    } catch (error) {
      console.warn(`${MODULE_ID} stream stop failed`, error);
    }
    await new Promise(resolve => {
      const timer = window.setTimeout(resolve, 3000);
      socket.addEventListener("close", () => {
        window.clearTimeout(timer);
        resolve();
      }, { once: true });
    });
  }
  closeStreamSocket();

  broadcast({
    type: "session.stopped",
    session: { id: state.streamSessionId, engine: state.raw.engine || "service-stream", active: false }
  });
  await flushRawTranscriptSave();
  setTranscript("", true);
  setStatus("stopped", "idle");
  setControls();
}

function onStreamEvent(event) {
  if (["transcript.partial", "transcript.final"].includes(event.type)) noteSpeechActivity(event.text);
  if (event.type === "session.started") {
    setStatus("listening (streaming)", "active");
    broadcast(event);
    return;
  }
  if (event.type === "transcript.partial") {
    if (event.text) {
      setTranscript(event.text, true, true);
      setStatus("live", "active");
    }
    return;
  }
  if (event.type === "transcript.final") {
    // number lines locally: the bridge restarts its counter when the socket reconnects
    const final = {
      ...event,
      seq: ++state.seq,
      engine: event.engine || state.raw.engine || "service-stream",
      ts: event.ts || new Date().toISOString()
    };
    handleTranscript(final);
    broadcast(final);
    return;
  }
  if (event.type === "transcript.update") {
    handleTranscript(event);
    broadcast(event);
    return;
  }
  if (event.type === "status") {
    if (event.status === "reconnecting") setStatus("service reconnecting", "pending");
    return;
  }
  if (event.type === "error") {
    console.error(`${MODULE_ID} stream service error`, event);
    setStatus("service error", "error");
    if (event.error) setTranscript(event.error);
    broadcast(event);
    return;
  }
  if (event.type === "session.stopped") {
    if (state.running) setStatus("session stopped", "idle");
  }
}

function chooseMimeType() {
  if (!globalThis.MediaRecorder) return "";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4"
  ];
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || "";
}

function recordNextSegment() {
  if (!state.running || !state.stream) return;
  const chunks = [];
  const options = state.mimeType ? { mimeType: state.mimeType } : undefined;
  const recorder = new MediaRecorder(state.stream, options);
  state.recorder = recorder;

  recorder.addEventListener("dataavailable", event => {
    if (event.data?.size) chunks.push(event.data);
  });
  recorder.addEventListener("error", event => {
    console.error(`${MODULE_ID} recorder error`, event);
    setStatus("recorder error", "error");
  });
  recorder.addEventListener("stop", async () => {
    if (!state.running) return;
    const type = state.mimeType || chunks[0]?.type || "application/octet-stream";
    const blob = new Blob(chunks, { type });
    if (state.running) window.setTimeout(recordNextSegment, 25);
    if (blob.size) enqueueSegment(blob, ++state.seq);
  });

  recorder.start();
  state.segmentTimer = window.setTimeout(() => {
    if (recorder.state !== "inactive") recorder.stop();
  }, Number(game.settings.get(MODULE_ID, "segmentMs")) || 3000);
}

function enqueueSegment(blob, seq) {
  state.sendQueue.push({ blob, seq, queuedAt: Date.now() });
  void drainSendQueue();
}

async function drainSendQueue() {
  if (state.sending) return;
  state.sending = true;
  try {
    while (state.sendQueue.length) {
      const item = state.sendQueue.shift();
      await sendSegment(item.blob, item.seq, item.queuedAt);
    }
  } catch (error) {
    console.error(`${MODULE_ID} segment queue failed`, error);
  } finally {
    state.sending = false;
    if (state.sendQueue.length) void drainSendQueue();
  }
}

async function sendSegment(blob, seq, queuedAt) {
  try {
    const url = `${serviceUrl()}/segment?seq=${seq}&mime=${encodeURIComponent(blob.type || "")}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": blob.type || "application/octet-stream" },
      body: blob
    });
    if (!response.ok) throw new Error(await response.text());
    const elapsed = ((Date.now() - queuedAt) / 1000).toFixed(1);
    setStatus(`listening, ${state.sendQueue.length} queued, last ${elapsed}s`, "active");
  } catch (error) {
    console.error(`${MODULE_ID} segment send failed`, error);
    setStatus("segment failed", "error");
  }
}

async function cleanupCapture() {
  clearIdleTimer();
  if (state.stream) {
    for (const track of state.stream.getTracks()) track.stop();
  }
  if (state.workletNode) {
    try {
      state.workletNode.port.onmessage = null;
      state.workletNode.disconnect();
    } catch (error) {
      console.warn(`${MODULE_ID} worklet cleanup failed`, error);
    }
  }
  if (state.audioContext) {
    try {
      await state.audioContext.close();
    } catch (error) {
      console.warn(`${MODULE_ID} audio context close failed`, error);
    }
  }
  state.workletNode = null;
  state.audioContext = null;
  state.stream = null;
  state.recorder = null;
  state.sendQueue = [];
}

function connectEvents() {
  if (!game.user.isGM) return;
  if (state.eventSource) state.eventSource.close();
  const events = new EventSource(`${serviceUrl()}/events`);
  state.eventSource = events;

  for (const name of ["hello", "session.started", "session.stopped", "transcript.final", "error"]) {
    events.addEventListener(name, event => {
      const payload = JSON.parse(event.data);
      onServiceEvent(payload);
    });
  }
  events.onerror = () => {
    if (state.running) setStatus("service disconnected", "error");
  };
}

function onServiceEvent(event) {
  if (event.type === "transcript.final") noteSpeechActivity(event.text);
  if (event.type === "hello") {
    setStatus(state.running ? "listening" : "service ready", state.running ? "active" : "idle");
    return;
  }
  if (event.type === "session.started") {
    setStatus("session started", "active");
    broadcast(event);
    return;
  }
  if (event.type === "session.stopped") {
    setStatus("session stopped", "idle");
    broadcast(event);
    return;
  }
  if (event.type === "error") {
    setStatus("service error", "error");
    if (event.error) setTranscript(event.error);
    broadcast(event);
    return;
  }
  if (event.type === "transcript.final") {
    handleTranscript(event);
    broadcast(event);
  }
}

function broadcast(event) {
  if (!game.user.isGM || !game.settings.get(MODULE_ID, "broadcastToPlayers")) return;
  game.socket.emit(SOCKET_NAME, {
    ...event,
    origin: game.user.id
  });
}

function onSocketEvent(event) {
  if (!event || event.origin === game.user.id) return;
  if (event.type === "transcript.final" || event.type === "transcript.update") handleTranscript(event);
  if (event.type === "session.stopped") setStatus("session stopped", "idle");
  if (event.type === "error" && event.error) {
    setStatus("service error", "error");
    setTranscript(event.error);
  }
}

function handleTranscript(event) {
  if (event.type === "transcript.update") return updateTranscriptLine(event);
  const text = String(event.text || "").trim();
  if (!text) return;
  if (game.user.isGM) appendTranscriptLine(event);
  setTranscript(text);
  setStatus(`caption #${event.seq ?? "?"}`, "active");
  if (game.user.isGM && game.settings.get(MODULE_ID, "postToChat")) {
    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ alias: "GM transcript" }),
      content: `<p class="lt-chat">${escapeHTML(text)}</p>`,
      whisper: [game.user.id]
    });
  }
}

function escapeHTML(text) {
  const node = document.createElement("div");
  node.textContent = text;
  return node.innerHTML;
}
