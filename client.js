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

// One palette slot is genuinely the renderer's own: Emacs decides every cell
// down the PTY, but the block cursor is no cell — the renderer paints it from
// its theme, and ghostty-web's built-in pair is tuned for a dark surface
// (white block, dark accent), all but invisible over a light frame. So the
// cursor is a third page-owned surface next to the border and the status
// pill, and like them it pairs light/dark in index.html; the colours live
// there and are read from the CSS, which is what already flips with macOS the
// way the frame behind the PTY does. Every other slot stays at the renderer's
// defaults, because nothing picks them.
const schemeDark = window.matchMedia("(prefers-color-scheme: dark)");
const cursorTheme = () => {
  const vars = getComputedStyle(document.documentElement);
  return {
    cursor: vars.getPropertyValue("--cursor").trim(),
    cursorAccent: vars.getPropertyValue("--cursor-accent").trim(),
  };
};

const terminal = new Terminal({
  cursorBlink: true,
  cursorStyle: "block",
  fontSize: 14,
  fontFamily: '"Maple Mono CN", "Symbols Nerd Font Mono", "Symbols Nerd Font", monospace',
  scrollback: 10_000,
  theme: cursorTheme(),
});
const container = document.getElementById("terminal");
const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);
terminal.open(container);

// --------------------------------------------------------------- theme sync --
// Keep the cursor in step with the frame's flip. updateOptions() refuses a
// `theme` change after open() and renderer.setTheme() only swaps the palette
// in place — neither matters for two colours on the cursor alone: the render
// loop dirty-tracks rows but repaints the cursor from the live theme every
// animation frame regardless, and every cell Emacs owns it repaints by
// itself when the frame flips. So swapping the palette is the whole job.
schemeDark.addEventListener("change", () => terminal.renderer?.setTheme(cursorTheme()));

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

// ------------------------------------------------------------ context menu --
// Right-click belongs to Emacs: xterm-mouse-mode reports the button down the
// PTY and context-menu-mode draws the menu in the grid itself — ghostty-web's
// own contextmenu handler never prevents the default, so Safari stacked its
// native menu on top of the one Emacs painted. Nothing on this page needs the
// browser's menu (copy leaves by OSC 52, paste is Cmd-V through the textarea),
// so cancel it document-wide: the border is the page's painting too.
// No stopPropagation — upstream's handler still runs, it just can't win.
document.addEventListener("contextmenu", (event) => event.preventDefault());

// ------------------------------------------------------------ key ownership --
// Who owns a keystroke is not a call ghostty-web makes with its encoder: it
// ends every key it maps with preventDefault, whether or not it had anything
// to send. For a Cmd combo that is wrong twice over: the encoder has no Super
// modifier, so the PTY gets the bare letter the shortcut was spelled with —
// measured against this page, Cmd-Y arrived as "y", Cmd-Shift-T as "t" and
// Cmd-R as "r" — a character Emacs never asked for *and* a Safari shortcut
// nobody told Safari about. In a tab Cmd belongs to the browser and macOS, so
// hand every Cmd combo back untouched. The exceptions are the two combos this
// page does implement: Cmd-V, where the textarea turns Safari's paste into
// PTY input, and Cmd-C, where ghostty-web copies its selection and answers
// false when there is none — that false being exactly what leaves Safari's
// own copy working.
//
// Ctrl-V is the same hole from the other side of the sheet. ghostty-web takes
// it for the paste shortcut other platforms' browsers have and steps aside
// for a paste event a macOS browser never sends, so C-v — quoted-insert, the
// key for typing a literal keystroke — vanished without a trace. Say it here
// instead. Ctrl-Shift-V stays ghostty-web's: on a keyboard whose browser
// really does paste on a Ctrl combo that is still how its user pastes, and a
// macOS browser never pastes on it, so nothing is lost either way.
//
// Option is Meta to a tty — spelled with a leading escape — but macOS hands
// the page the keyboard's composed character (⌥T arrives as "†"), and on
// those ghostty-web's encoder answers nothing at all: the keystroke is still
// prevented, just in silence, so Option keys reached Emacs as *nothing*
// measured against this page — a dead modifier (ghostty-web #109). Answer
// escape+base instead, the base read off the physical key as the terminal
// would have typed it: the composed glyph belongs to the layout, the base to
// the key. Ghostty's macos-option-as-alt makes all of Option Meta and this
// follows it across the keyboard — digits and punctuation too (⌥⇧, composes
// the dead macron "¯" on this keyboard, yet means M-<), since those glyphs
// only ever died prevented here. Letters keep their narrower rule: claimed
// unshifted even when the layout did not compose, so a keyboard whose
// Option sends bare letters gets M- too.
//
// Base characters per physical key, US QWERTY: unshifted then shifted, i.e.
// what the key types with no Option at all — the character Meta prefixes.
const OPTION_BASES = {
  Digit1: "1!",
  Digit2: "2@",
  Digit3: "3#",
  Digit4: "4$",
  Digit5: "5%",
  Digit6: "6^",
  Digit7: "7&",
  Digit8: "8*",
  Digit9: "9(",
  Digit0: "0)",
  Minus: "-_",
  Equal: "=+",
  BracketLeft: "[{",
  BracketRight: "]}",
  Backslash: "\\|",
  Grave: "`~",
  Semicolon: ";:",
  Quote: "'\"",
  Comma: ",<",
  Period: ".>",
  Slash: "/?",
};

// Ownership of a keydown, asked before ghostty-web sees it: null when
// ghostty-web's own handling is the right one, "browser" when the key is
// Safari's and macOS' — ghostty-web must not even see it — or the bytes the
// PTY gets in its place.
function keyOwnership({ code, key, ctrlKey, metaKey, shiftKey, altKey }) {
  if (metaKey) return code === "KeyC" || code === "KeyV" ? null : "browser";
  if (ctrlKey) return code === "KeyV" && !shiftKey ? (altKey ? "\x1b" : "") + "\x16" : null;
  // One character of key means a character was actually produced — "Dead"
  // and "Unidentified" are longer, and their keystrokes belong to whatever
  // keyboard machinery is mid-flight.
  if (altKey && key.length === 1) {
    if (/^Key[A-Z]$/.test(code)) return shiftKey ? null : "\x1b" + code[3].toLowerCase();
    // Digits and punctuation are claimed only once Option has composed a
    // glyph over them — the sure sign the keystroke meant the modifier —
    // and it stays the layout's own business whether it composes at all.
    if (key.charCodeAt(0) > 0x7f && Object.hasOwn(OPTION_BASES, code)) {
      return "\x1b" + OPTION_BASES[code][shiftKey ? 1 : 0];
    }
  }
  return null;
}

// Asking first means capturing on `document`: ghostty-web listens for keydown
// on the container in the bubble phase and the target is the IME textarea
// inside it, so a document-capture listener is the guaranteed first look — and
// stopPropagation is what keeps its handler out of the answer. For "browser"
// the default action must survive: a prevented key is a key Safari stops
// hearing, which is exactly how Cmd-Y disappeared. A byte that is ours gets
// prevented, because it is answered here and no native edit may follow it.
document.addEventListener(
  "keydown",
  (event) => {
    // Mid-composition the keystrokes are the IME's, ours to ignore as
    // ghostty-web ignores them — same guard, same reasons.
    if (event.isComposing || event.keyCode === 229) return;
    const owned = keyOwnership(event);
    if (owned === null) return;
    event.stopPropagation();
    if (owned === "browser") return;
    event.preventDefault();
    terminal.input(owned, true); // true: out through onData, i.e. down the PTY
  },
  true,
);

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
