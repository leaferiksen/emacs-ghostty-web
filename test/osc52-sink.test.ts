// OSC 52 sink unit tests. The sink is browser code in client.js, not
// importable here, so instead of keeping a copy that could drift we lift its
// section out at run time and evaluate it against a stubbed navigator.clipboard
// — the tests then cover exactly the shipped bytes, including the base64
// decode. A missing section throws, failing the suite.
//
// Run with: bun test

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

// Fresh sink per case: takeOsc52 carries a pending-tail buffer, and each
// eval of the extracted section starts with an empty one.
function makeSink(writeText: (text: string) => Promise<void> = () => Promise.resolve()) {
  const src = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const start = src.indexOf("const OSC52");
  const end = /\n+\/\/ -+ connection -+/.exec(src)?.index ?? -1;
  if (start === -1 || end === -1 || end < start) throw new Error("OSC 52 section not found in client.js");
  const copied: string[] = [];
  const navigator = {
    clipboard: {
      writeText: (text: string) => {
        copied.push(text);
        return writeText(text);
      },
    },
  };
  const scope = new Function(
    "navigator",
    `${src.slice(start, end)}; return { takeOsc52, copyToClipboard };`,
  )(navigator) as {
    takeOsc52: (data: string) => string;
    copyToClipboard: (base64: string) => void;
  };
  return { ...scope, copied };
}

const BEL = "\x07";
const ST = "\x1b\\";
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

describe("takeOsc52", () => {
  // name -> [input (string, or chunked calls), terminal output, clipboard]
  const cases: Record<string, [string | string[], string, string[]]> = {
    "not an OSC passes through": ["hi\x07no", "hi\x07no", []],
    "OSC 52 is lifted, rest painted": [`A\x1b]52;c;${b64("x")}${BEL}B`, "AB", ["x"]],
    "ST-terminated works too": [`A\x1b]52;c;${b64("y")}${ST}B`, "AB", ["y"]],
    "split mid-base64 reassembles": [
      [`A\x1b]52;c;${b64("ab").slice(0, 4)}`, `${b64("ab").slice(4)}${BEL}B`],
      "AB",
      ["ab"],
    ],
    "split before the OSC start": [["A\x1b]52;c;", `${b64("z")}${BEL}`], "A", ["z"]],
    "split before the BEL": [[`A\x1b]52;c;${b64("z")}`, `${BEL}B`], "AB", ["z"]],
    "read query is stripped, not answered": [`A\x1b]52;c;?${BEL}B`, "AB", []],
    "encoded query likewise": [`A\x1b]52;c;?${b64("")}${BEL}B`, "AB", []],
    "clear is stripped, not copied": [`A\x1b]52;c;${BEL}B`, "AB", []],
    "utf-8 survives the round trip": [`\x1b]52;c;${b64("héllo 世界")}${BEL}`, "", ["héllo 世界"]],
    "several kills in one frame": [
      `\x1b]52;p;${b64("one")}${BEL}mid\x1b]52;c;${b64("two")}${BEL}`,
      "mid",
      ["one", "two"],
    ],
    "other OSCs stay for the emulator": [`A\x1b]0;title${BEL}B`, `A\x1b]0;title${BEL}B`, []],
    "any selection buffer copies": [`\x1b]52;a;${b64("nope")}${BEL}`, "", ["nope"]],
  };
  for (const [name, [input, rest, clip]] of Object.entries(cases)) {
    it(name, () => {
      const sink = makeSink();
      const out = (Array.isArray(input) ? input : [input]).map(sink.takeOsc52).join("");
      expect(out).toBe(rest);
      expect(sink.copied).toEqual(clip);
    });
  }

  it("undecodable payload is dropped, not thrown", () => {
    // "a" is base64-characters but not valid base64: stripped from the
    // stream, decode fails inside copyToClipboard, nothing reaches clipboard.
    const sink = makeSink();
    expect(sink.takeOsc52(`A\x1b]52;c;a${BEL}B`)).toBe("AB");
    expect(sink.copied).toEqual([]);
  });

  it("a rejected clipboard write is swallowed", async () => {
    // Safari refuses without recent user activation; the sink must not turn
    // that rejection into an unhandled promise rejection.
    const sink = makeSink(() => Promise.reject(new DOMException("no activation", "NotAllowedError")));
    expect(sink.takeOsc52(`A\x1b]52;c;${b64("x")}${BEL}B`)).toBe("AB");
    await new Promise((ok) => setTimeout(ok, 0)); // let microtasks settle
    expect(sink.copied).toEqual(["x"]);
  });
});
