# AGENTS.md

Working notes for whoever — or whatever — edits this repo. Each file carries
its own *why* inline, at the code it justifies; this file is only the
cross-cutting picture: what no single file can say, and the landmines.

## Hard invariants

- **Upstream stays unmodified.** `ghostty-web` (renderer) and
  `@ghostty-web/demo` (PTY server) come from npm untouched, riding the `next`
  dist-tag: CI publishes it from git main, and main is what carries the
  per-run token + origin hardening — the published `latest` (0.4.0) predates
  all of it and binds every interface. The version string embeds the commit
  (`0.4.0-next.25.g835eb27`) and bun.lock pins it, so "rolling" stays
  reproducible. `bun update` moves both together. No vendored copies, no
  fork, no out-of-band clone: everything ours lives in this repo. When
  upstream ships a release with the hardening, repoint the specs at `^0.x`
  and drop `next`.
- **Nothing resumable.** State lives in the Emacs server, not the browser: a
  fresh tab gets a fresh frame on the same daemon. Don't add session ids,
  reconnect state, or scrollback restore.
- **A tab never pops a GUI Emacs** — `emacsclient -t`, never `-c`, and a
  headless `--daemon` cold boot (see the TCC note below).
- **The client's reconnect loop is the boot-time contract:** it retries with
  backoff forever, so pty and app start in any order and restarts are
  invisible to open tabs. Keep it.
- **Keep the repo publishable:** no tokens, no hostnames, no tailnet IPs. The
  token is minted at each pty-server start and only ever crosses loopback
  between two local processes; the plists mention only `/Users/leaf` paths.

## Topology

```
browser tab ── ws ──► bin/app (server.ts, :7778)   static client + /ws proxy
                              │ ws (+token, mirrored Origin)
                              ▼
                        bin/pty (:8081)             upstream demo server (@ghostty-web/demo@next)
                              │ spawns $SHELL per session
                              ▼
                        bin/shell      emacs --daemon if none → emacsclient -t → frame
                              │ frame closed (C-x 0)
                              ▼
                        zsh -il floor
```

- The demo server spawning `$SHELL` per session (set by `bin/pty`) is the
  *only* hook into upstream — this project hangs off it, not off any upstream
  API. `bin/shell` is the "shell" every tab actually runs.
- The `/ws` proxy exists because the demo server mints a random per-run token
  every upgrade must carry, and accepts an upgrade only when the Origin
  header exactly matches its own Host — neither of which a tab served from
  *this* port can legitimately satisfy. `server.ts` fetches the token and
  mirrors the Origin server-side; the browser gets a plain same-origin `/ws`
  and no secrets.
- The proxy pings each client so a killed tab's PTY doesn't leak; the demo
  protocol itself is minimal — text frames verbatim both ways, the only
  control message `{"type":"resize","cols","rows"}`.

## Three-file contracts

Change one end and you've broken all three:

1. `bin/shell` tags the tab's frame (`emacsclient -t -F '((emacs-ghostty-web
   . t))'` — the frame's only clue it renders in a browser tab).
2. `emacs-ghostty-web.el` flips the terminal parameter xterm.el would have
   set had the tab advertised clipboard mode 52, on tagged frames only — so
   GUI frames and other tty clients keep xterm.el's own verdict. Every kill
   then leaves as OSC 52. `xterm--set-selection` is an xterm.el *internal*,
   not API: an upstream rename turns this silently inert.
3. `client.js`'s OSC 52 sink lifts the payload onto the macOS clipboard —
   ghostty-web is not a clipboard provider and parses no OSC beyond a title
   regex, so those sequences would otherwise die in the write.

## Tests know client.js's shape

`test/*.test.ts` run the shipped bytes: they lift marked sections out of
`client.js` at run time and evaluate them against stubs — `const
OPTION_BASES` up to the `OSC 52 sink` banner for key ownership, the sink up
to the `connection` banner for the clipboard. The section banner comments are
load-bearing: renaming or moving one fails the suite. `bun test`, no browser.

## Key ownership (client.js)

ghostty-web ends every key it maps with `preventDefault` — whether or not it
had anything to send — and its encoder has no Super modifier, so ownership is
asked per keystroke, on document-capture listeners, before the renderer sees
it. The policy, in one breath:

- **Cmd belongs to browser and macOS:** handed back untouched (stopPropagation
  only — a prevented key is a key Safari stops hearing), except the clipboard
  trio: Cmd-V pastes through the textarea, and Cmd-C and Cmd-X *are* Emacs
  commands here — M-w and C-w typed down the PTY, region and clipboard left
  to Emacs and the OSC 52 contract (see “Copy and cut are keystrokes”).
- **Ctrl-V goes to the PTY** as quoted-insert: ghostty-web took it for a paste
  shortcut and steps aside for a paste event no macOS browser ever sends.
  Ctrl-Shift-V stays its paste hatch for keyboards whose browser does paste on
  a Ctrl combo.
- **Option is Meta to a tty**, but macOS hands the page the composed character
  the Option key produces, and the encoder swallows those — a dead modifier.
  So every composed Option keystroke goes down the PTY as ESC plus the
  physical key's *base* character (Ghostty's `macos-option-as-alt` semantics);
  only shifted letters keep their glyph, since Ó beats M-S-F. `code` names US
  positions and this keyboard types Colemak, so the base comes from the OS's
  own answer — what the user typed for that code (`typedBases`), then
  Safari's keyCode (the ASCII of the produced character under non-US layouts;
  US virtual codes for letter positions never reach 65), then the US table.
  Dead accents arrive as keyCode 229 with the composition already started:
  the keydown is claimed and dissolved, but the letter rides the keyup — the
  first event whose keyCode carries it.

Full reasoning lives in the comment block above `keyOwnership` and
`test/key-ownership.test.ts` pins every case.

## Copy and cut are keystrokes (client.js)

Cmd-C and Cmd-X type **M-w** and **C-w** down the PTY — the very commands a
macOS GUI Emacs binds those keys to — and the copy source is the region
Emacs itself owns: made by keyboard, or by a mouse drag reported under
xterm-mouse-mode. Wherever the selection came from, the region lives on
the server, and what a kill leaves goes to the macOS clipboard by the OSC
52 contract (the three-file contract above). Nothing on the page reads
ghostty-web's selection: it knows only mouse drags, and upstream keeps one
only while the app leaves the mouse alone — which is the mouse-silent zsh
floor, never an Emacs frame, and there the release-time auto-copy already
copies it; that is all that surface is for. On the floor these keys are
just bytes too — zsh answers C-w as a shell word kill, and ⌘X means what
the floor says it means; the tab is a terminal, keystroke is keystroke.

## Rendering constraints (client.js, index.html)

- Cell width is the glyph advance rounded to a whole **device** pixel. Rounding
  up to whole CSS pixels instead leaves words trailing their grid position with
  the cursor on the wrong glyph; a fractional advance leaves hairline seams
  under inverted and selection backgrounds on Retina.
- `measureFont` measures the font box, not the ink box of "M" — Maple Mono's
  em box is a third taller than the cap height ghostty-web defaults to.
- No palette is handed to the renderer: Emacs drives every glyph down the PTY,
  and theming colours nobody picks is drift waiting to happen. The sole
  exception is the cursor pair — the block cursor is no cell Emacs can paint —
  and like every other page-painted surface (`--terminal-bg` in the border,
  the status pill) it reads light/dark CSS pairs tinted to the Modus faces, so
  it flips with macOS the way the frame behind the PTY does.
- Fonts are served from `~/Library/Fonts` via `/fonts` because Safari doesn't
  resolve those families by name, and PUA glyphs get a `fillText` family-swap
  hook because canvas font fallback skips PUA by design.
- The page paints a web twin of `(internal-border-width . 20)` — FitAddon
  subtracts the CSS padding, and each side grows to the safe-area inset; the
  bottom edge keeps nothing but the inset, since the echo area is whitespace
  the frame already draws. The browser context menu is cancelled outright:
  right-click reports down the PTY and Emacs paints its own menu in the grid.
- Tap focuses the hidden IME textarea directly; `Terminal.focus()` targets the
  container, whose prevented `beforeinput` drops composed text. The container
  is also `contenteditable` (ghostty-web makes it so), so a dead key composed
  there — focus slipped to it — leaves visible text nodes and a `<BR>`
  ghostty's cleanup (text nodes only) never removes, reserving a line of the
  viewport until reload. ghostty-web's canvas `mousedown` handler and `open()`
  focus the container; the page puts the textarea back on `mousedown` (a
  container listener sees it after the canvas's) and after open, and at every
  composition end sweeps text nodes and `<BR>`s out of the container and
  empties the textarea a cancelled dead key left marked in — WebKit does not
  take it back. The swallow door that eats the accents closes on
  `compositionend` or a non-composition `beforeinput`, never on a timer: a
  marked dead key can commit itself on the next keystroke however long after.

## TCC and the cold boot (bin/shell)

When PATH's `emacs` is Emacs.app's binary, the daemon boots through
LaunchServices (`open -n -g -a … --args --daemon`), never as a bare exec: TCC
checks iCloud Drive / Desktop / Documents access against the process launchd
made *responsible* for the tree — here the PTY server's ungranted node image,
however the daemon re-execs. `open` only changes who signs for it: same
binary, same init.el, same `server` socket (`server-name`'s default, daemon or
not). A non-bundle emacs falls back to plain `--daemon` — everything works,
just without the iCloud grant. The server probe is `emacsclient -q -e t`, the
only redirectable one (plain `-t` needs stdout on a tty and pops a frame per
successful poll). The boot is explicit, not `emacsclient -a ''`, so init noise
never scribbles on the tab's canvas and the wait loop stays bounded. Two tabs
booting at once is fine: the loser finds the socket taken and exits 1, then
finds the winner's server.

## The locale the tab never had (bin/shell)

launchd hands agents no `LANG`/`LC_*`, and it is *`emacsclient`* — not the
daemon — whose keyboard coding follows the environment: in a C locale the
client meta-escapes every non-ASCII byte (ESC + low 7 bits) before the
daemon's UTF-8 decoder ever sees it. A Cmd-V paste of `‘` therefore arrives
as `M-b` (`E2 & 0x7f`), and `xterm--pasted-text`'s insert dies on the
integer event: `char-or-string-p, 134217826` (`0x8000062`). Nothing on the
wire is at fault — ghostty-web, the proxy and the demo server all pass
bytes verbatim — so `bin/shell` defaults `LANG=en_US.UTF-8` only when unset
(a real terminal's own locale stays put). The daemon's environment is
irrelevant to this; the frame's comes from the client's handshake.

## Closing a frame

`C-x 0`, or closing the tab outright (the PTY dying kills the frame
server-side). `C-x #` does *not* close these frames: a fileless client owns no
server buffer, so `server-edit` has nothing to finish. The daemon outlives
every frame; only `kill-emacs` ends it.

## Dev loop

```sh
launchctl bootout "gui/$(id -u)/net.leaferiksen.emacs-ghostty-web.pty"   # and .app — the jobs hold the ports
./bin/pty        # PTY backend, 127.0.0.1:8081
./bin/app        # client + proxy, http://127.0.0.1:7778
bun test
```

| var            | default (app unless noted)         | meaning                                        |
| -------------- | ---------------------------------- | ---------------------------------------------- |
| `EGW_PTY_HOME` | `node_modules/@ghostty-web/demo`   | package containing `bin/demo.js` (pty)         |
| `PORT`/`HOST`  | `8081` / `127.0.0.1`               | demo server listen (pty)                       |
| `EGW_PORT`     | `7778`                             | listen port (app)                              |
| `EGW_BIND`     | `127.0.0.1`                        | comma-separated hostnames (loopback + tailnet IP) |
| `EGW_UPSTREAM` | `ws://127.0.0.1:8081/ws`           | demo server WS URL (app)                       |

When behaviour changes, update the inline *why* and this file in the same
commit — stale rationale is worse than none.
