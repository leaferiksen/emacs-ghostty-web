# emacs-ghostty-web

A localhost web terminal that opens **straight into Emacs**: every browser tab
becomes a terminal-frame client of the Emacs you already run. One canvas, no
chrome, built on the unmodified
[ghostty-web](https://www.npmjs.com/package/ghostty-web) renderer and its
equally unmodified demo PTY server — this repo is just glue.

## Install

Prerequisites: macOS, `bun` and `node` on PATH (the launchd jobs below put
`/opt/homebrew/bin` there, so Homebrew installs qualify), and an `emacs` on
that PATH whose init runs `server-start` — the emacs-plus install qualifies,
and its CLI binary doubles as the daemon the first tab boots. Load the Emacs
half from init.el so kills reach the macOS clipboard:

```elisp
(load "~/Git/emacs-ghostty-web/emacs-ghostty-web.el" t)
```

Skip it and copy silently stays in the kill ring (paste never needed any of
this).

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
same daemon instantly. If the clone does not live at `~/Git/emacs-ghostty-web`,
edit the absolute paths in the two plists first — launchd has no variable
expansion.

## Using it

- A tab *is* Emacs. Close the frame with **`C-x 0`** (or close the tab) and
  the tab drops to a plain `zsh -il`. The daemon outlives every frame: all
  tabs can die and it keeps listening for the next one.
- **`Cmd-C` copies, `Cmd-X` cuts, `Cmd-V` pastes.** The first two are the
  Emacs commands they mirror — `M-w` and `C-w` — so a region selected by
  keyboard or mouse copies the same, straight to the macOS clipboard.
  Everything `Cmd` belongs to the browser and macOS otherwise stays theirs;
  Option means Meta; right-click opens the Emacs menu.

## Stop, develop, update

```sh
launchctl bootout "gui/$(id -u)/net.leaferiksen.emacs-ghostty-web.pty"   # and .app
```

Browser tabs ride a restart out and reconnect on their own. For development,
bootout first (the jobs hold ports 8081/7778), then run the two processes by
hand — order doesn't matter, the client retries:

```sh
./bin/pty     # PTY backend, 127.0.0.1:8081
./bin/app     # client + proxy, http://127.0.0.1:7778
bun test      # unit tests, no browser needed
```

If a job misbehaves, its log is `~/Library/Logs/emacs-ghostty-web-{pty,app}.log`;
`launchctl print "gui/$(id -u)/net.leaferiksen.emacs-ghostty-web.pty"` shows state.
To update, `bun update`: both dependencies ride the same `next` build and move
together.

Keep it localhost: the demo server has one shared token per run and no
per-user auth. For remote use, keep the tailnet and put real auth in front.

## How it works

`AGENTS.md` has the architecture — topology, the constraints that make each
piece shaped the way it is, and the three-file contracts to keep in sync when
editing. Each file also carries its own *why* inline, where it matters.

## License

Everything except `favicon.svg` is MIT (see `LICENSE`). `favicon.svg` is the
official GNU Emacs icon — © 2008–2017 the Free Software Foundation, author
Nicolas Petton — GPL-3.0-or-later like Emacs itself; the file keeps its
original notice plus a dated note of what was stripped to make a favicon, and
the license text ships in `licenses/GPL-3.0.txt`.

"Emacs" and the Emacs logo are trademarks of the FSF; emacs-ghostty-web is a
personal project with no FSF affiliation or endorsement.
