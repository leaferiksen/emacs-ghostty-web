# emacs-ghostty-web

A localhost web terminal that opens **straight into Emacs**: every browser tab
becomes a terminal-frame client of the Emacs you already run. One canvas, no
chrome. Built on the unmodified
[ghostty-web](https://www.npmjs.com/package/ghostty-web) renderer and the
unmodified ghostty-web demo PTY server — this repo is just glue.

Why not the web-terminal client it replaces: it overrides ghostty-web's
pixel-snapped cell width with the font's fractional advance, so inverted and
selection backgrounds get hairline seams between cells at most font sizes on
Retina displays. ghostty-web itself snaps cells to whole pixels and renders
solid at any size.

## How it fits together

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

- `bin/pty` — runs the **unmodified** ghostty-web demo PTY server from
  `node_modules/@ghostty-web/demo` (override `EGW_PTY_HOME`). The dependency
  rides the `next` dist-tag: CI publishes it from git main, and main is what
  carries the per-run token + origin hardening — the published `latest`
  (0.4.0) predates all of it and binds every interface. The version string
  embeds the commit (`0.4.0-next.25.g835eb27`) and bun.lock pins it, so
  "rolling" stays reproducible. It spawns `$SHELL` per session, which is the
  hook this project hangs on.
- `bin/app` — Bun server (`server.ts`): static client plus a same-origin
  `/ws` proxy. The proxy exists because the demo server (1) mints a random
  per-run token at `/api/token` that every WebSocket upgrade must carry, and
  (2) accepts an upgrade only when the Origin header exactly matches its own
  Host — which a tab served from *this* port can never satisfy legitimately.
  The proxy fetches the token and mirrors the Origin server-side; the browser
  gets a plain same-origin `/ws` and no secrets. It also pings clients so a
  killed tab doesn't leak its PTY.
- `bin/shell` — the per-tab "shell". Pings the Emacs server with
  `emacsclient -q -e t` (the only redirectable probe: plain `-t` needs stdout
  on a tty and pops a frame per successful poll) and, if nothing answers,
  cold-boots a daemon — headless, so a tab never pops a GUI Emacs — via
  LaunchServices when PATH's emacs is Emacs.app's binary, so the process TCC
  holds responsible is Emacs.app itself (a daemon exec'd under the PTY
  server's node inherits *its* ungranted status and gets EPERM on iCloud
  files). Same binary Emacs.app runs and same init.el, binding the same
  `server` socket a plain `emacsclient` looks for (that's `server-name`'s
  default, daemon or not). Then it runs a bare `emacsclient -t` — the tab
  *is* the terminal frame. The daemon outlives every frame: all tabs and
  windows can die and it keeps listening for the next one; only
  `kill-emacs` ends it. It is booted explicitly rather than via
  `emacsclient -a ''` so the daemon's init noise never scribbles on the
  tab's canvas and the wait loop stays bounded.
- `client.js` + `index.html` — ghostty-web `Terminal` with FitAddon, barely
  themed: no palette is handed to the renderer, since Emacs drives every glyph
  in the grid down the PTY and feeding a theming engine colours nobody picks
  there would just be drift waiting to happen — the sole exception is the
  cursor pair, because the block cursor is no cell Emacs can paint: the
  renderer draws it from its theme, and the built-in default goes invisible
  on a light frame. The page keeps a light/dark pair for everything it paints
  itself, though — `--terminal-bg`, what shows in the padding around the grid,
  the status pill, and that cursor, all read from the CSS — tinted to the
  Modus faces so they stay in step with the frame's own flip with macOS. Also
  a web twin of `internal-border-width` (that padding: FitAddon subtracts it
  so the grid shrinks; each side grows to the safe-area inset where the notch
  or home indicator lives, and the bottom edge keeps nothing but that inset,
  since the echo area is whitespace the frame already draws — so the grid runs
  flush to the window's last pixel), and a reconnect loop (exponential
  backoff, impatient again on tab focus). Nothing is resumable client-side by
  design: state lives in the Emacs server, and a fresh tab gets a fresh frame
  on it. The page also cancels the browser's
  context menu outright: the right-click is reported down the PTY and Emacs
  paints the menu in the grid (context-menu-mode over xterm-mouse-mode), so
  Safari's native menu had no job here but to cover that one.
  Keys get the same triage, because ghostty-web ends every key it maps with
  `preventDefault` — Cmd included — and its encoder has no Super modifier, so a
  Cmd combo both vanished from Safari and arrived in Emacs as the bare letter
  the shortcut was spelled with (Cmd-Y a typed `y`, Cmd-Shift-T a `t`, one
  stolen shortcut apiece). In a tab Cmd belongs to the browser and macOS, so
  every Cmd combo is handed back before the renderer sees it — except Cmd-V and
  Cmd-C, clipboard work this page genuinely does. Ctrl-V is the hole in the
  other direction: ghostty-web takes it for a paste shortcut and steps aside
  for a paste event no macOS browser ever sends, so the client puts C-v
  (quoted-insert) on the PTY itself and leaves Ctrl-Shift-V as the paste hatch
  for keyboards whose browser does paste on a Ctrl combo. Option is Meta to a
  tty, but macOS hands the page the composed character an Option key produces
  (Option-T a `†`) and the encoder swallows those in silence — a dead
  modifier — so every composed Option keystroke now goes down the PTY as ESC
  plus the physical key's base character (Option-Shift-Comma a dead `¯`, but
  M-< all the same), the way Ghostty's macos-option-as-alt means it; even the
  accents Option arms dead (Option-E/N, popup over the cursor and all) answer
  Meta — macOS composing an é nobody asked the terminal for, its pop-up and
  left-over accent dismissed with the keystroke. Only shifted letters keep
  typing their glyph, since Ó beats M-S-F.
- `emacs-ghostty-web.el` — the Emacs half, loaded from init.el. `bin/shell`
  tags the tab's frame (`-F`); this sets on tagged frames the terminal
  parameter xterm.el would have set had the tab's emulator advertised
  clipboard mode 52 — every kill then leaves as OSC 52 for the client's
  sink to lift onto the macOS clipboard. Tagged frames only: GUI frames and
  other tty clients keep xterm.el's own verdict. Without it, copy silently
  stays in the kill ring (paste never needed any of this).

Closing a frame: **`C-x 0`** (or closing the tab outright — the PTY dying
kills the frame server-side), which drops the tab to a plain `zsh -il`.
`C-x #` does *not* close these frames: a fileless client owns no server
buffer, so `server-edit` has nothing to finish. Emacs itself never dies with
its frames: the daemon keeps listening after the last one goes away.

## Run

### From a fresh clone

Prerequisites: macOS, `bun` + `node` (both via Homebrew — the launchd jobs
put `/opt/homebrew/bin` on PATH for exactly this), and an `emacs` on that
PATH whose init runs `server-start` and loads `emacs-ghostty-web.el`
(copy-out to the clipboard; skip it and kills silently stay in the kill
ring); the emacs-plus install qualifies, and its CLI binary doubles as the
daemon binary the first tab boots.

```sh
git clone <this repo> && cd emacs-ghostty-web
bun install
ln -s "$PWD"/launchd/net.leaferiksen.emacs-ghostty-web.{pty,app}.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/net.leaferiksen.emacs-ghostty-web.{pty,app}.plist
open http://127.0.0.1:7778
```

That is the whole setup: launchd starts both servers now and at every login,
and the first tab boots the Emacs daemon headlessly — no GUI window ever
appears — landing straight in its frame; every later tab attaches to that
same daemon instantly. If the clone does not live at `~/Git/emacs-ghostty-web`, edit the
absolute paths in the two plists first — launchd has no variable expansion.
If a job misbehaves, its log is `~/Library/Logs/emacs-ghostty-web-{pty,app}.log`;
`launchctl print "gui/$(id -u)/net.leaferiksen.emacs-ghostty-web.pty"` shows state.

Stopping a job (browser tabs ride it out and reconnect on their own):

```sh
launchctl bootout "gui/$(id -u)/net.leaferiksen.emacs-ghostty-web.pty"   # and .app
```

For development, bootout first (the jobs hold ports 8081/7778), then run
the two processes by hand — order doesn't matter, the client retries:

```sh
./bin/pty     # PTY backend, 127.0.0.1:8081
./bin/app     # client + proxy, http://127.0.0.1:7778
```

| var           | default (app unless noted)   | meaning                                   |
| ------------- | ---------------------------- | ----------------------------------------- |
| `EGW_PTY_HOME` | `node_modules/@ghostty-web/demo` | package containing `bin/demo.js` (pty) |
| `PORT`/`HOST` | `8081` / `127.0.0.1`         | demo server listen (pty)                  |
| `EGW_PORT`    | `7778`                       | listen port (app)                         |
| `EGW_BIND`    | `127.0.0.1`                  | comma-separated hostnames (loopback + tailnet IP) |
| `EGW_UPSTREAM`| `ws://127.0.0.1:8081/ws`     | demo server WS URL (app)                  |

Keep it localhost: the demo server has one shared token per run and no
per-user auth. For remote use, keep the tailnet and put real auth in front.

Everything is localhost by default and nothing secret is stored: the token is
minted at each pty-server start and only ever crosses loopback between two
local processes. That also makes this repo safe to publish — no tokens, no
hostnames, no tailnet IPs; the plists mention only `/Users/leaf` paths.

## Updating

```sh
bun update    # both deps move together: same commit, same version string
```

That's the whole upgrade story. Both dependencies track the same `next`
build, so renderer and PTY server move in lockstep and bun.lock records
exactly which upstream commit they came from. When upstream ships a release
that includes the hardening, repoint the specs at `^0.x` and drop `next`.
No vendored copies, no fork, no out-of-band clone: everything ours lives in
this repo.

## License

Everything except `favicon.svg` is MIT (see `LICENSE`).

`favicon.svg` is the official GNU Emacs icon — © 2008–2017 the Free Software
Foundation, author Nicolas Petton — and is GPL-3.0-or-later, the same license
as Emacs itself. The file keeps its original notice plus a dated note of what
was stripped to make a favicon; the license text ships in
`licenses/GPL-3.0.txt`.

"Emacs" and the Emacs logo are trademarks of the FSF; emacs-ghostty-web is a personal
project with no FSF affiliation or endorsement.
