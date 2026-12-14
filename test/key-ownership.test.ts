// Key ownership unit tests. The answer is eight event fields and a string, so
// instead of keeping a copy that could drift the section is lifted out of
// client.js at run time and evaluated against a stubbed document/terminal —
// which also puts the listener that enforces the answer under test, since
// handing a keystroke to Safari without defaulting it is the whole trick.
//
// Run with: bun test

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

// How a tty spells Meta: a leading escape before the base character.
const meta = (c: string) => "\x1b" + c;
// C-v as the PTY wants it — quoted-insert — and with Meta on, which a tty
// spells with a leading ESC.
const C_V = "\x16";
const META_C_V = meta(C_V);
// Cmd-C and Cmd-X are not the clipboard API on this page: they are the
// keystrokes they mirror on a macOS GUI Emacs, M-w and C-w, typed at Emacs.
const META_W = meta("w");
const C_W = "\x17";
// Option over a key, likewise: escape plus the base character, never the
// macOS-composed character the keyboard produced for it.
const META_F = meta("f");
const META_T = meta("t");

type Key = {
  code?: string;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

type Press = { stopped: number; prevented: number; typed: string[] };

function makeClient() {
  const src = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const start = src.indexOf("const OPTION_BASES");
  const end = /\n+\/\/ -+ OSC 52 sink -+/.exec(src)?.index ?? -1;
  if (start === -1 || end === -1 || end < start) {
    throw new Error("key ownership section not found in client.js");
  }

  const typed: string[] = [];
  const attached: { type: string; capture: boolean; fn: (event: never) => void }[] = [];
  const document = {
    addEventListener: (type: string, fn: (event: never) => void, capture = false) => {
      attached.push({ type, fn, capture });
    },
  };
  const terminal = {
    input: (data: string, echo: boolean) => {
      // echo has to be true: the byte belongs on the PTY, not in the emulator.
      typed.push(echo ? data : `<written:${data}>`);
    },
  };
  new Function("document", "terminal", `${src.slice(start, end)};`)(document, terminal);

  const keydown = attached.find((l) => l.type === "keydown");
  // A fake keydown that counts what the listener does to it, the way
  // defaultPrevented and the propagation path settle it in a real browser.
  const press = (key: Key): Press => {
    const event = {
      stopped: 0,
      prevented: 0,
      stopPropagation() {
        this.stopped++;
      },
      preventDefault() {
        this.prevented++;
      },
      // A real KeyboardEvent always has a key; tests spell the interesting
      // ones, the rest get the nothing-produced placeholder.
      key: "",
      ...key,
    };
    keydown?.fn(event as never);
    return { stopped: event.stopped, prevented: event.prevented, typed: typed.splice(0) };
  };
  return { attached, press };
}

const client = makeClient();
const { press } = client;

// What each answer looks like once the listener has acted on it.
const TO_BROWSER = { stopped: 1, prevented: 0, typed: [] }; // Safari's, default intact
const TO_GHOSTTY = { stopped: 0, prevented: 0, typed: [] }; // untouched, ghostty-web's
const ours = (bytes: string): Press => ({ stopped: 1, prevented: 1, typed: [bytes] });

describe("the keydown listener", () => {
  it("is the first look the page gets at a key", () => {
    // ghostty-web's own listener is a bubble listener on the container, so
    // only a capture listener on an ancestor can outrank it — and the
    // composition trio that follows is equally first in line for its own
    // events, which is how a dead accent's leftovers get met at the door.
    expect(client.attached.map(({ type, capture }) => [type, capture])).toEqual([
      ["keydown", true],
      ["compositionstart", true],
      ["compositionend", true],
      ["beforeinput", true],
      ["input", true],
    ]);
  });

  it("gives Safari its shortcuts back without defaulting them", () => {
    // prevented: 0 is the point — a prevented key is a key Safari never hears,
    // which is how Cmd-Y and Cmd-Shift-T were disappearing — and stopped: 1 is
    // how ghostty-web is kept from preventing it downstream.
    expect(press({ code: "KeyY", metaKey: true })).toEqual(TO_BROWSER);
    expect(press({ code: "KeyT", metaKey: true, shiftKey: true })).toEqual(TO_BROWSER);
  });

  it("answers C-v itself, default included", () => {
    // Answered here, so no native edit may follow it.
    expect(press({ code: "KeyV", ctrlKey: true })).toEqual(ours(C_V));
  });

  it("leaves keys ghostty-web encodes alone", () => {
    for (const key of [
      { code: "KeyA" }, // typed text
      { code: "KeyA", ctrlKey: true }, // C-a
      { code: "KeyV", ctrlKey: true, shiftKey: true }, // the paste hatch
      { code: "KeyV", metaKey: true }, // paste, through the textarea
      { code: "KeyV", ctrlKey: true, metaKey: true }, // Cmd beats Ctrl
      { code: "Enter" },
    ]) {
      expect(press(key)).toEqual(TO_GHOSTTY);
    }
  });
});

describe("who owns which key", () => {
  // Each of these used to reach the PTY as the bare letter the shortcut was
  // spelled with, having been taken from Safari on the way.
  const safaris: Record<string, Key> = {
    "Cmd-Y (history)": { code: "KeyY", metaKey: true },
    "Cmd-Shift-T (a reopened tab)": { code: "KeyT", metaKey: true, shiftKey: true },
    "Cmd-R (reload)": { code: "KeyR", metaKey: true },
    "Cmd-W (a closed tab)": { code: "KeyW", metaKey: true },
    "Cmd-A (select all)": { code: "KeyA", metaKey: true },
    "Cmd-1 (a tab number)": { code: "Digit1", metaKey: true },
    "Cmd-[ (back)": { code: "BracketLeft", metaKey: true },
    "Cmd-Space": { code: "Space", metaKey: true },
    "Cmd itself": { code: "MetaLeft", metaKey: true },
  };
  for (const [name, key] of Object.entries(safaris)) {
    it(`hands ${name} to the browser`, () => expect(press(key)).toEqual(TO_BROWSER));
  }

  const oursKeys: Record<string, [Key, string]> = {
    "C-v is quoted-insert, not a paste": [{ code: "KeyV", ctrlKey: true }, C_V],
    "Alt-Ctrl-V keeps its meta": [{ code: "KeyV", ctrlKey: true, altKey: true }, META_C_V],
    // Cmd-C and Cmd-X answer as the keystrokes they mirror on a macOS GUI
    // Emacs: M-w and C-w at Emacs, whose region the mouse or keyboard made
    // and whose kill then leaves by OSC 52. ghostty-web's renderer never
    // hears them: it has no copy worth making under a mouse-reporting app.
    "Cmd-C is M-w, not a renderer copy": [{ code: "KeyC", metaKey: true }, META_W],
    "Cmd-X is C-w, not a renderer cut": [{ code: "KeyX", metaKey: true }, C_W],
    // The characters macOS composes for Option are exactly the ones the tty
    // must never see: the base character with an escape in front, always.
    // These fixtures are real recorded keystrokes of this keyboard.
    "Alt-F means Meta-F, not 'ƒ'": [{ code: "KeyF", altKey: true, key: "ƒ" }, META_F],
    "Alt-T means Meta-T, not '†'": [{ code: "KeyT", altKey: true, key: "†" }, META_T],
    "Alt-F on a layout that did not compose": [{ code: "KeyF", altKey: true, key: "f" }, META_F],
    "Alt-Shift-Comma means M-<, not dead macron": [
      { code: "Comma", altKey: true, shiftKey: true, key: "¯" },
      meta("<"),
    ],
    "Alt-Shift-Period means M->, not dead breve": [
      { code: "Period", altKey: true, shiftKey: true, key: "˘" },
      meta(">"),
    ],
    "Alt-Equal means M-=, not '≠'": [{ code: "Equal", altKey: true, key: "≠" }, meta("=")],
    "Alt-1 means M-1, not '¡'": [{ code: "Digit1", altKey: true, key: "¡" }, meta("1")],
    "Alt-Minus means M--, not '·'": [{ code: "Minus", altKey: true, key: "·" }, meta("-")],
    "Alt-Quote means M-', not 'Ä'": [{ code: "Quote", altKey: true, key: "Ä" }, meta("'")],
    "Alt-Shift-Quote means M-\", not 'Ä' shifted": [
      { code: "Quote", altKey: true, shiftKey: true, key: "˙" },
      meta('"'),
    ],
    // What Safari hands over when macOS arms an accent dead — recorded from
    // this keyboard's Option-E and Option-N: keyCode 229, "the OS is
    // composing", here merely Meta in an accent's clothing.
    "Alt-E dead accent (´, 229) means M-e": [
      { code: "KeyE", altKey: true, key: "´", keyCode: 229 },
      meta("e"),
    ],
    "Alt-N dead accent (˜, 229) means M-n": [
      { code: "KeyN", altKey: true, key: "˜", keyCode: 229 },
      meta("n"),
    ],
    "Alt-E dead, 'Dead' and 229 together": [
      { code: "KeyE", altKey: true, key: "Dead", keyCode: 229 },
      meta("e"),
    ],
    // And the shape a real press actually has: Safari starts composing
    // before the keydown of the accent itself, recorded from this page
    // (compositionstart first, then keydown 229 with isComposing true).
    "Alt-E dead while Safari composes": [
      { code: "KeyE", altKey: true, key: "´", keyCode: 229, isComposing: true },
      meta("e"),
    ],
    "Alt-N dead while Safari composes": [
      { code: "KeyN", altKey: true, key: "˜", keyCode: 229, isComposing: true },
      meta("n"),
    ],
  };
  for (const [name, [key, bytes]] of Object.entries(oursKeys)) {
    it(name, () => expect(press(key)).toEqual(ours(bytes)));
  }

  // Keys ghostty-web encodes properly — control letters and digits, plain
  // text, shifted special keys — plus the Option keys this page chooses not
  // to claim: a shifted letter is how "Ó" gets typed, a layout that composed
  // nothing for a punctuation key stays that keyboard's own affair, dead and
  // unidentified keys are mid-accent, and a physical key absent from US
  // QWERTY has no base character to offer.
  const ghostys: Record<string, Key> = {
    "C-a": { code: "KeyA", ctrlKey: true },
    "C-SPC": { code: "Space", ctrlKey: true },
    "C-1": { code: "Digit1", ctrlKey: true },
    "typing x": { code: "KeyX" },
    "Alt-Shift-F (Ó is wanted)": { code: "KeyF", altKey: true, shiftKey: true, key: "Ó" },
    "Alt-Comma on a layout that composed nothing": { code: "Comma", altKey: true, key: "," },
    "Alt-IntlBackslash (no US base for it)": { code: "IntlBackslash", altKey: true, key: "§" },
    "Alt-E as a dead key": { code: "KeyE", altKey: true, key: "Dead" },
    "Alt-Shift-E (its dead ˝ stays a glyph)": { code: "KeyE", altKey: true, shiftKey: true, key: "˝", keyCode: 229 },
    "a bare 229 is the OS composing": { code: "KeyE", keyCode: 229 },
    "229 composing, but no Option held, is IME work": { code: "KeyE", keyCode: 229, isComposing: true },
    "Alt-Ctrl-E at 229 likewise": { code: "KeyE", altKey: true, ctrlKey: true, key: "´", keyCode: 229 },
    "Alt-Ctrl-F": { code: "KeyF", altKey: true, ctrlKey: true },
    "Shift-Tab": { code: "Tab", shiftKey: true },
    "a bare key with no modifiers": { code: "Minus" },
  };
  for (const [name, key] of Object.entries(ghostys)) {
    it(`leaves ${name} to ghostty-web`, () => expect(press(key)).toEqual(TO_GHOSTTY));
  }
});

describe("a keystroke in the middle of an IME composition", () => {
  // Composition owns the keys it is busy building, so nothing is claimed —
  // Safari's shortcuts included, which it already had mid-composition because
  // ghostty-web's handler steps aside there first.
  const composing: Record<string, Key> = {
    "C-v": { code: "KeyV", ctrlKey: true, isComposing: true },
    "a dead key (keyCode 229)": { code: "KeyV", ctrlKey: true, keyCode: 229 },
    "Cmd-Y": { code: "KeyY", metaKey: true, isComposing: true },
    "Alt-E mid-composition of é": { code: "KeyE", altKey: true, key: "é", isComposing: true },
    "Alt-Shift-E dead and composing stays a glyph": { code: "KeyE", altKey: true, shiftKey: true, key: "˝", keyCode: 229, isComposing: true },
  };
  for (const [name, key] of Object.entries(composing)) {
    it(`leaves ${name} to the IME`, () => expect(press(key)).toEqual(TO_GHOSTTY));
  }
});
