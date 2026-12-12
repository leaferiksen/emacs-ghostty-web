// emacs-ghostty-web client: upstream ghostty-web terminal, speaking the ghostty-web
// demo server protocol through the same-origin /ws proxy.
//
// Protocol (demo/bin/demo.js): the server spawns a shell the moment a socket
// connects; text frames flow both ways verbatim; the only control message is
// {"type":"resize","cols","rows"}; when the shell exits (or the tab closes)
// the socket closes and the shell dies. Nothing resumable, by design — this
// tab's whole job is to run bin/shell, which drops an Emacs client frame on
// the screen. When the frame closes you get a plain shell in the same tab.
import { FitAddon, Terminal, init } from "/vendor/ghostty-web.js";

// Modus themes' tinted palettes, straight from the palette tables Emacs.app
// ships (etc/themes/modus-themes.el), so the surface matches the frame this
// tab drops into: background/foreground are the default face (bg-main +
// fg-main), cursor/region are the cursor and region faces, and the sixteen
// ANSI slots are the fg-term-* colours the ansi-color faces map to down a
// TTY. DARK is modus-vivendi-tinted, LIGHT is modus-operandi-tinted.
const DARK = {
  background: "#0D0E1C",
  foreground: "#FFFFFF",
  cursor: "#FF66FF",
  cursorAccent: "#0D0E1C",
  selectionBackground: "#555A66",
  selectionForeground: "#FFFFFF",
  black: "#000000",
  red: "#FF5F59",
  green: "#44BC44",
  yellow: "#D0BC00",
  blue: "#2FAFFF",
  magenta: "#FEACD0",
  cyan: "#00D3D0",
  white: "#A6A6A6",
  brightBlack: "#595959",
  brightRed: "#FF6B55",
  brightGreen: "#11C777",
  brightYellow: "#FEC43F",
  brightBlue: "#79A8FF",
  brightMagenta: "#B6A0FF",
  brightCyan: "#6AE4B9",
  brightWhite: "#FFFFFF",
};
const LIGHT = {
  background: "#FBF7F0",
  foreground: "#000000",
  cursor: "#D00000",
  cursorAccent: "#FBF7F0",
  selectionBackground: "#C2BCB5",
  selectionForeground: "#000000",
  black: "#000000",
  red: "#A60000",
  green: "#006300",
  yellow: "#6D5000",
  blue: "#0031A9",
  magenta: "#721045",
  cyan: "#00598B",
  white: "#A6A6A6",
  brightBlack: "#595959",
  brightRed: "#972500",
  brightGreen: "#00603F",
  brightYellow: "#894000",
  brightBlue: "#3546C2",
  brightMagenta: "#531AB6",
  brightCyan: "#005F5F",
  brightWhite: "#FFFFFF",
};

const statusEl = document.getElementById("status");

function setStatus(text) {
  if (text === null) statusEl.hidden = true;
  else {
    statusEl.hidden = false;
    statusEl.textContent = text;
  }
}

// -------------------------------------------------------------------- fonts --
// Safari on this machine cannot resolve the locally installed Maple CN /
// Symbols Nerd families by name (CoreText hands them to Emacs and CLI tools
// happily; the browser never sees them and canvas draws Menlo). So the same
// OFL files are served from /fonts (see server.ts) and registered as web
// fonts, which canvas resolves synchronously — before the terminal is built,
// so every measurement and the first paint already use them.
const FACES = [
  ["Maple Mono CN", "400", "normal", "MapleMono-CN-Regular.ttf"],
  ["Maple Mono CN", "700", "normal", "MapleMono-CN-Bold.ttf"],
  ["Maple Mono CN", "400", "italic", "MapleMono-CN-Italic.ttf"],
  ["Maple Mono CN", "700", "italic", "MapleMono-CN-BoldItalic.ttf"],
  ["Symbols Nerd Font Mono", "400", "normal", "SymbolsNerdFontMono-Regular.ttf"],
  ["Symbols Nerd Font", "400", "normal", "SymbolsNerdFont-Regular.ttf"],
];
await Promise.all(
  FACES.map(async ([family, weight, style, file]) => {
    const face = new FontFace(family, `url(/fonts/${file})`, { weight, style });
    await face.load();
    document.fonts.add(face);
  }),
);

// ---------------------------------------------------------------- terminal --

await init();

const schemeDark = window.matchMedia("(prefers-color-scheme: dark)");
const terminal = new Terminal({
  cursorBlink: true,
  cursorStyle: "block",
  fontSize: 14,
  fontFamily: '"Maple Mono CN", "Symbols Nerd Font Mono", "Symbols Nerd Font", monospace',
  scrollback: 10_000,
  theme: schemeDark.matches ? DARK : LIGHT,
});
const container = document.getElementById("terminal");
const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);
terminal.open(container);

// --------------------------------------------------------- font workarounds --
// Two gaps between WebKit canvas text and this font stack, both invisible
// from the CSS side:
//
// 1. Canvas ignores the family list for private-use codepoints (automatic
//    font fallback skips PUA by design), so the Nerd Font icons the Emacs
//    frame emits are tofu however the list is ordered. The renderer paints
//    one codepoint per fillText call, which lets us pick the family per
//    string: PUA gets the Symbols faces in front — the Mono variant, whose
//    glyphs occupy exactly one cell — while everything else keeps the
//    normal stack.
// 2. ghostty-web sizes cells from the INK box of "M" (cap height), but
//    Maple Mono's em box is a third taller, so every glyph overflowed its
//    row. Re-measure from the font box (em ascent + descent) instead.

const PRIVATE_USE = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
const upstreamFillText = CanvasRenderingContext2D.prototype.fillText;
CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
  if (!PRIVATE_USE.test(text)) return upstreamFillText.call(this, text, ...rest);
  const font = this.font;
  this.font = font.replace(/^(.*?\d+(?:\.\d+)?px )(.*)$/, '$1"Symbols Nerd Font Mono", $2');
  try {
    return upstreamFillText.call(this, text, ...rest);
  } finally {
    this.font = font;
  }
};

const metricsCtx = document.createElement("canvas").getContext("2d");
terminal.renderer.measureFont = () => {
  const { fontSize, fontFamily } = terminal.options;
  metricsCtx.font = `${fontSize}px ${fontFamily}`;
  const m = metricsCtx.measureText("M"); // font box, not the ink box
  const ascent = m.fontBoundingBoxAscent ?? fontSize * 0.8;
  const descent = m.fontBoundingBoxDescent ?? fontSize * 0.2;
  // Cell width is the glyph advance rounded to a whole device pixel (as in
  // upstream), NOT rounded up to a whole CSS pixel: Maple Mono's advance is
  // 8.4 px at 14 px, and a 9 px cell left every word trailing its grid
  // position by 0.6 px per cell, so the cursor landed on top of the glyph
  // a few columns down from the cell it belongs to.
  const dpr = window.devicePixelRatio || 1;
  return {
    width: Math.round(m.width * dpr) / dpr,
    height: Math.ceil(ascent + descent) + 2,
    baseline: Math.ceil(ascent) + 1,
  };
};
terminal.renderer.remeasureFont();

fitAddon.fit();
fitAddon.observeResize();
// The first fit can land before layout stabilizes; refit once past the first
// frame and again when fonts are final (ghostty-web locks fit for 50ms).
requestAnimationFrame(() => fitAddon.fit());
document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 120))).then(() => fitAddon.fit());

// Tap focuses the hidden input textarea directly; Terminal.focus() targets the
// container whose beforeinput is prevented, which drops IME composed text.
container.addEventListener("pointerdown", () => terminal.textarea?.focus());

// --------------------------------------------------------------- theme sync --
// renderer.setTheme only swaps the palette in place; it schedules no paint and
// updateOptions() refuses theme changes after open(). So apply the palette and
// force the same full repaint the terminal itself does on resize.
function applyScheme(dark) {
  const { renderer, wasmTerm } = terminal;
  if (!renderer || !wasmTerm) return;
  renderer.setTheme(dark ? DARK : LIGHT);
  renderer.render(wasmTerm, true, terminal.viewportY, terminal, terminal.scrollbarOpacity);
}
schemeDark.addEventListener("change", (event) => applyScheme(event.matches));

// ------------------------------------------------------------- OSC 52 sink --
// Copy from Emacs to the macOS clipboard: the kill ring's newest item is
// emitted down the PTY as OSC 52 (emacs-ghostty-web.el's
// my/finish-egw-frame flips that on for tagged frames, leaving xterm.el to
// do the cutting) and we act as the clipboard provider, because ghostty-web
// is not one — it parses no OSC beyond a title regex, so these sequences
// would otherwise die in the write.
// Strip them from the stream and hand the payload to the browser clipboard;
// every app sees it, exactly like paste in the other direction already works.
// Safari gates clipboard writes on recent user activation, but a kill is a
// keystroke and the round trip is loopback, so the window is still open.

const OSC52 = /\x1b\]52;[A-Za-z0-9;]*;(\??[A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/g;
// OSC 52 can straddle websocket frames; OSC paints nothing, so holding back
// an unterminated tail costs nothing and reassembles it on the next frame.
let osc52Pending = "";

function takeOsc52(data) {
  if (osc52Pending !== "") data = osc52Pending + data;
  osc52Pending = "";
  let out = "";
  let last = 0;
  OSC52.lastIndex = 0;
  for (let m = OSC52.exec(data); m !== null; m = OSC52.exec(data)) {
    out += data.slice(last, m.index);
    last = OSC52.lastIndex;
    // "" clears the clipboard (nothing to copy), "?"/"?b64" queries stay
    // stripped but unanswered — no XTGETTCAP-style answer channel exists here.
    if (m[1] !== "" && !m[1].startsWith("?")) copyToClipboard(m[1]);
  }
  // last occurrence of a sequence start at or after LAST (lastIndexOf would
  // search backwards from there, not forwards from there)
  let tail = -1;
  for (let i = data.indexOf("\x1b]52;", last); i !== -1; i = data.indexOf("\x1b]52;", i + 1)) tail = i;
  if (tail !== -1) {
    out += data.slice(last, tail);
    osc52Pending = data.slice(tail);
  } else {
    out += data.slice(last);
  }
  return out;
}

function copyToClipboard(base64) {
  let text;
  try {
    text = new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  } catch {
    return; // not valid base64 — drop it, the stream was already stripped
  }
  // If activation had lapsed there is no way around it: execCommand "copy"
  // obeys the same gate (it answers false). Such a write is one nobody
  // typed for, so drop it.
  navigator.clipboard.writeText(text).catch(() => {});
}

// ------------------------------------------------------------ connection ----

let ws = null;
let sent = { cols: -1, rows: -1 };
let retryMs = 800;
let reconnectTimer = 0;

function sendControl(message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

terminal.onData((data) => {
  if (ws?.readyState === WebSocket.OPEN) ws.send(data);
});
terminal.onResize(({ cols, rows }) => {
  if (cols === sent.cols && rows === sent.rows) return;
  sent = { cols, rows };
  sendControl({ type: "resize", cols, rows });
});

function scheduleReconnect() {
  window.clearTimeout(reconnectTimer);
  if (ws !== null && ws.readyState <= WebSocket.OPEN) return; // already open/connecting
  reconnectTimer = window.setTimeout(connect, retryMs);
}

function connect() {
  if (ws !== null && ws.readyState <= WebSocket.OPEN) return;
  window.clearTimeout(reconnectTimer);
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const params = new URLSearchParams({ cols: String(terminal.cols), rows: String(terminal.rows) });
  const sock = new WebSocket(`${scheme}://${location.host}/ws?${params}`);
  ws = sock;
  sock.onopen = () => {
    sent = { cols: terminal.cols, rows: terminal.rows };
    retryMs = 800;
    setStatus(null);
  };
  sock.onmessage = (ev) => {
    // Server-to-client frames are raw PTY output only; no control channel.
    // OSC 52 is lifted out of the stream on the way to the emulator.
    if (typeof ev.data === "string") terminal.write(takeOsc52(ev.data));
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    retryMs = Math.min(Math.round(retryMs * 1.7), 10_000);
    setStatus("offline — retrying");
    scheduleReconnect();
  };
  sock.onerror = () => {}; // close event follows
}

// Coming back to a backgrounded tab: don't wait out the backoff.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && (ws === null || ws.readyState > WebSocket.OPEN)) {
    retryMs = 800;
    connect();
  }
});
window.addEventListener("online", () => {
  retryMs = 800;
  if (ws === null) connect();
});

connect();
