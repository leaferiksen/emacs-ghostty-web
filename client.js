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
// Keep the cursor in step with the frame's flip: updateOptions() refuses a
// `theme` change after open(), and renderer.setTheme() only swaps the palette
// in place — fine for two colours on the cursor alone, since the render loop
// dirty-tracks rows but repaints the cursor from the live theme every
// animation frame regardless, and every cell Emacs owns repaints itself when
// the frame flips. Swapping the palette is the whole job.
schemeDark.addEventListener("change", () => terminal.renderer?.setTheme(cursorTheme()));

// --------------------------------------------------------- font workarounds --
// Two gaps between WebKit canvas text and this font stack, both invisible
// from the CSS side:
//
// 1. Canvas ignores the family list for private-use codepoints (automatic
//    font fallback skips PUA by design), so the Nerd Font icons the Emacs
//    frame emits are tofu however the list is ordered. The renderer paints
//    one codepoint per fillText call, which lets us pick the family per
//    string: PUA gets a Symbols face in front — the Mono variant, whose
//    glyphs occupy exactly one cell — everything else keeps the normal stack.
// 2. ghostty-web sizes cells from the INK box of "M" (cap height), while
//    Maple Mono's em box is a third taller — every glyph overflowed its row.
//    Re-measure from the font box (em ascent + descent) instead.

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
  // a few columns down from the cell it belongs to. Nor is the fractional
  // advance itself usable: fractional cell widths put hairline seams between
  // cells under inverted and selection backgrounds at most font sizes on
  // Retina — whole device pixels are what renders solid at any size.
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
// Who owns a keystroke is not a call ghostty-web makes: it ends every key it
// maps with preventDefault, whether or not its encoder had anything to send,
// so ownership is settled before the renderer sees the key. Three rulings,
// each measured against this page:
//
// Cmd belongs to the browser and macOS. The encoder has no Super modifier, so
// a prevented combo was wrong twice over — Cmd-Y arrived at Emacs as "y" and
// never arrived at Safari as a shortcut. Hand every combo back untouched,
// with three clipboard exceptions. Cmd-V, where the textarea turns Safari's
// paste into PTY input. And Cmd-C and Cmd-X, which answer as the keystrokes
// a macOS GUI Emacs binds them to — M-w and C-w, typed straight down the
// PTY. The region is Emacs' own then, made by keyboard or by a mouse drag
// reported to it, and what those kills leave rides out to the clipboard on
// the OSC 52 contract that already carries every kill from a tagged frame.
// ghostty-web's selection plays no part: it knows only mouse drags, and
// upstream keeps one only while the app leaves the mouse alone — never
// inside a tty Emacs frame, which reports the mouse. The region Emacs owns
// is the single copy source, and these keystrokes reach it directly. With
// no region Emacs just says so in the echo area, answered all the same.
//
// Ctrl-V belongs to the PTY: ghostty-web takes it for a paste shortcut and
// steps aside for a paste event no macOS browser sends, so quoted-insert —
// the key for typing a literal keystroke — vanished without a trace. Say it
// here instead. Ctrl-Shift-V stays ghostty-web's for browsers that really do
// paste on a Ctrl combo; a macOS browser never fires it, so nothing is lost.
//
// Option is Meta to a tty — a leading escape — but macOS hands the page the
// keyboard's composed character (⌥T arrives as "†"), and the encoder answers
// those in silence: prevented, nothing sent (ghostty-web #109). Answer ESC +
// the physical key's base, as the terminal would have typed it: the composed
// glyph belongs to the layout, the base to the key. Ghostty's
// macos-option-as-alt makes all of Option Meta and this follows it — digits
// and punctuation included once Option composes a glyph over them (⌥⇧,
// composes this keyboard's dead macron "¯" yet means M-<), since those glyphs
// only ever died prevented here. Letters are claimed unshifted even when the
// layout did not compose, so a keyboard whose Option sends bare letters gets
// M- too. The accents that go dead — ⌥E and ⌥N — macOS never hands over whole
// at all: Safari starts composing before the keystroke's own keydown arrives
// (compositionstart, then keyCode 229, isComposing true, a popup over the
// cursor to prove it), building an é nobody asked the terminal for; a tty
// hears Meta-e, so answer that before the composition claims the keystroke.
//
// Base characters per physical key, US QWERTY: unshifted then shifted — what
// the key types with no Option at all, the character Meta prefixes.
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
function keyOwnership({ code, key, keyCode, isComposing, ctrlKey, metaKey, shiftKey, altKey }) {
  // The dead accent from the block above — already composing when its own
  // keydown arrives, so recognised before anything concedes to the keyboard
  // machinery. That machinery keeps everything else: a bare 229, or
  // composing without Option held, is an input method at work, and
  // ghostty-web is right to let it be.
  const dead = keyCode === 229 && altKey && !ctrlKey && !shiftKey && /^Key[A-Z]$/.test(code);
  if ((isComposing || keyCode === 229) && !dead) return null;
  if (metaKey) {
    if (code === "KeyV") return null; // Safari pastes, the textarea turns it into input
    if (code === "KeyC") return "\x1bw"; // M-w: kill-ring-save, the region as Emacs owns it
    if (code === "KeyX") return "\x17"; // C-w: kill-region, likewise
    return "browser";
  }
  if (ctrlKey) return code === "KeyV" && !shiftKey ? (altKey ? "\x1b" : "") + "\x16" : null;
  // One character of key means a character was actually produced — "Dead"
  // and "Unidentified" are longer, and their keystrokes belong to whatever
  // keyboard machinery is mid-flight; the dead accent above is the one
  // exception, machinery this page means to interrupt.
  if (altKey && (key.length === 1 || dead)) {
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
    // The composing and dead-key guards are part of the answer now: what
    // belongs to the OS's keyboard machinery is settled per keystroke, not
    // by stepping aside before asking any questions.
    const owned = keyOwnership(event);
    if (owned === null) return;
    event.stopPropagation();
    if (owned === "browser") return;
    event.preventDefault();
    terminal.input(owned, true); // true: out through onData, i.e. down the PTY
    // The accent Safari began before the keystroke outlives it; dissolve
    // the input context it was composing in so its leftovers never arrive.
    if (event.keyCode === 229) abandonComposition();
  },
  true,
);

// preventDefault cannot unstart a composition that started before the
// keystroke it belongs to: blur-focus aside, whatever the accent goes on to
// commit travels two roads into the PTY — ghostty-web forwards a finished
// composition's data, and its beforeinput handler forwards inserted text —
// and the wire was measured carrying our ESC-e followed by a stray "´" into
// Emacs. So while the doomed composition lives, both roads close: the end
// event reaches ghostty-web with its data read away to nothing (its state
// stays truthful, only the payload goes), and inserts are met captured,
// prevented and stopped. The door stands only while that composition is the
// live one — typing during it belongs to the dead accent anyway, and the OS
// routes it into the composition rather than to the terminal — and closes
// when the composition ends, with a timer behind it for one that ends
// without saying so, so no later input method loses a keystroke to it.
let swallowing = false;
let composing = false;
function abandonComposition() {
  swallowing = true;
  const el = document.activeElement;
  if (el && el !== document.body) {
    el.blur();
    el.focus();
  }
  setTimeout(() => (swallowing = false), 250);
}
document.addEventListener("compositionstart", () => (composing = true), true);
document.addEventListener("compositionend", (event) => {
  const doomed = swallowing;
  composing = false;
  swallowing = false;
  if (doomed) {
    try {
      Object.defineProperty(event, "data", { value: "" }); // ghostty-web sends its data; today it has none
    } catch {}
  }
}, true);
document.addEventListener(
  "beforeinput",
  (event) => {
    if (!swallowing) return;
    if (!composing) {
      swallowing = false; // this insert is not the accent's: it waits for no door
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  },
  true,
);
document.addEventListener(
  "input",
  (event) => {
    if (!swallowing || !composing) return;
    if (event.target.tagName === "TEXTAREA") event.target.value = ""; // marked-text debris, for tidiness
  },
  true,
);

// ------------------------------------------------------------- OSC 52 sink --
// Copy from Emacs to the macOS clipboard: my/finish-egw-frame in
// emacs-ghostty-web.el makes tagged frames emit each kill down the PTY as
// OSC 52 (xterm.el does the cutting), and this is the clipboard provider
// ghostty-web is not — it parses no OSC beyond a title regex, so these
// sequences would die in the write. Strip them from the stream and hand the
// payload to the browser clipboard; every app sees it, like paste in the
// other direction already works. Safari gates clipboard writes on recent
// user activation — a kill is a keystroke and the round trip is loopback,
// so the window is still open.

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
// Reconnecting forever, with backoff reset on focus/online, is the boot-time
// contract: pty and app start in any order and restarts stay invisible to an
// open tab. Nothing resumable here — state lives in the Emacs server, so the
// fresh socket simply gets a fresh frame (see header).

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
