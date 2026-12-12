// emacs-ghostty-web app server: static client + /ws proxy to the upstream PTY server.
//
// Upstream is the unmodified ghostty-web demo server (@ghostty-web/demo@next,
// CI-published from git main, run via bin/pty — never plain `latest`,
// which predates the auth hardening).
// The proxy exists because that server (1) mints a random per-run token at
// /api/token that every WebSocket upgrade must carry, and (2) accepts an
// upgrade only when the Origin header exactly matches its own Host — which a
// browser tab served from *this* port can never satisfy legitimately. So we
// fetch the token and mirror the Origin server-side, and hand the browser a
// plain same-origin /ws. web-terminal and the demo server both stay pristine.
import { join } from "node:path";

const HERE = import.meta.dir;
const PORT = Number(process.env.EGW_PORT ?? 7778);
const HOSTS = (process.env.EGW_BIND ?? "127.0.0.1").split(",").map((s) => s.trim());
const UPSTREAM = process.env.EGW_UPSTREAM ?? "ws://127.0.0.1:8081/ws";
const UPSTREAM_URL = new URL(UPSTREAM);
// Half-open browser connections (killed tabs, wedged sockets) otherwise leak a
// PTY forever, so ping each client and drop it when pongs stop arriving.
const PING_INTERVAL_MS = 10_000;
const PONG_STALE_MS = 30_000;
// The demo server rejects upgrades unless Origin matches its Host exactly (no
// path allowed), so mirror exactly `http://host:port` on the upstream socket.
const UPSTREAM_ORIGIN = `${UPSTREAM_URL.protocol === "wss:" ? "https" : "http"}://${UPSTREAM_URL.host}`;
const TOKEN_URL = `${UPSTREAM_ORIGIN}/api/token`;

const FILES: Record<string, [string, string]> = {
  "/": [join(HERE, "index.html"), "text/html; charset=utf-8"],
  "/client.js": [join(HERE, "client.js"), "text/javascript; charset=utf-8"],
  // The Emacs E as vector art (the official icon from the Emacs repo, via
  // Wikimedia), so retina tabs get a crisp badge; the 16×16 PNG gnu.org
  // serves was mush when Safari upscaled it 2x.
  "/favicon.svg": [join(HERE, "favicon.svg"), "image/svg+xml"],
  // Last-resort wasm candidate (the loader tries inlined data URL, then
  // ./ghostty-vt.wasm — served by /vendor/ — then this absolute path).
  "/ghostty-vt.wasm": [
    join(HERE, "node_modules/ghostty-web/ghostty-vt.wasm"),
    "application/wasm",
  ],
};
// /vendor/<name> serves any file from ghostty-web's dist, which is what the
// upstream demo (vite serving the package directory) does too: the bundle
// dynamically imports siblings by relative URL — both the inlined wasm's
// fallback and vite's hashed browser-external stub (e.g.
// __vite-browser-external-2447137e.js, a node:fs shim nothing in the browser
// ever calls). Whitelisting main.js alone produced hashed-name whack-a-mole.
const VENDOR_DIR = join(HERE, "node_modules/ghostty-web/dist");
const MIME: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
};
// Safari on this machine does not resolve the Maple/Nerd Font families that
// are installed in ~/Library/Fonts by name in the browser (Emacs and CLI
// tools see them fine; canvas silently falls back to Menlo). Serving the
// bytes so client.js registers them as web fonts is the deterministic fix —
// and keeps the repo free of font binaries (both families are OFL anyway).
const FONT_DIR = join(process.env.HOME ?? "", "Library/Fonts");
const FONTS = new Set([
  "MapleMono-CN-Regular.ttf",
  "MapleMono-CN-Bold.ttf",
  "MapleMono-CN-Italic.ttf",
  "MapleMono-CN-BoldItalic.ttf",
  "SymbolsNerdFontMono-Regular.ttf",
  "SymbolsNerdFont-Regular.ttf",
]);

// Close codes a peer may hear: the spec's sendable set minus 1004 ("no
// status received") and the reserved/transient 1005, 1006, 1015, plus the
// private range. Anything else — usually 1005 or 1006 from a dropped
// upstream connection — gets rewritten to 1001 rather than violating 7.1.6.
const SAFE_CLOSE_CODES = new Set([1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014]);
function safeCloseCode(code: number): number {
  if (SAFE_CLOSE_CODES.has(code) || (code >= 3000 && code <= 4999)) return code;
  return 1001;
}

type ProxyData = {
  target: string;
  up: WebSocket | null;
  upOpen: boolean;
  queue: (string | Buffer)[];
  lastPong: number;
  watchdog: ReturnType<typeof setInterval> | undefined;
};

async function upstreamUrl(clientParams: URLSearchParams): Promise<string> {
  const res = await fetch(TOKEN_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`token request failed: ${res.status}`);
  const body = (await res.json()) as { token?: unknown };
  if (typeof body.token !== "string" || body.token === "") throw new Error("no token in response");
  const params = new URLSearchParams(clientParams);
  params.set("token", body.token);
  return `${UPSTREAM}?${params}`;
}

/**
 * Serves one of the whitelisted files above; every static read of this
 * server funnels through here, and callers only ever pass paths built from
 * exact names, so nothing on disk is reachable without being listed.
 */
async function serveFile(path: string, type: string) {
  const body = Bun.file(path);
  if (!(await body.exists())) return new Response("not found", { status: 404 });
  return new Response(body, {
    headers: {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function serve(host: string, port: number) {
  return Bun.serve<ProxyData | undefined>({
    hostname: host,
    port,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/ws") {
        if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return new Response("expected websocket", { status: 400 });
        }
        let target: string;
        try {
          target = await upstreamUrl(url.searchParams);
        } catch {
          return new Response("pty server unreachable", { status: 502 });
        }
        const ok = srv.upgrade(req, {
          data: { target, up: null, upOpen: false, queue: [], lastPong: Date.now(), watchdog: undefined },
        });
        return ok ? undefined : new Response("upgrade failed", { status: 500 });
      }
      const file = FILES[url.pathname];
      if (file !== undefined) return serveFile(file[0], file[1]);
      if (url.pathname.startsWith("/fonts/")) {
        const name = url.pathname.slice("/fonts/".length);
        // exact-name whitelist, so nothing else in the fonts dir is exposed
        if (!FONTS.has(name)) return new Response("not found", { status: 404 });
        return serveFile(join(FONT_DIR, name), MIME[".ttf"]);
      }
      if (url.pathname.startsWith("/vendor/")) {
        const name = url.pathname.slice("/vendor/".length);
        const mime = MIME[name.slice(name.lastIndexOf("."))];
        // one flat segment, known extension => join() cannot escape VENDOR_DIR
        if (name === "" || name.includes("/") || mime === undefined) {
          return new Response("not found", { status: 404 });
        }
        return serveFile(join(VENDOR_DIR, name), mime);
      }
      return new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        const proxy = ws.data;
        if (proxy === undefined) return;
        proxy.lastPong = Date.now();
        proxy.watchdog = setInterval(() => {
          if (Date.now() - proxy.lastPong > PONG_STALE_MS) {
            try {
              ws.close(1001, "pong timeout");
            } catch {}
            return;
          }
          try {
            ws.ping();
          } catch {}
        }, PING_INTERVAL_MS);
        const up = new WebSocket(proxy.target, { headers: { origin: UPSTREAM_ORIGIN } });
        proxy.up = up;
        up.addEventListener("open", () => {
          proxy.upOpen = true;
          for (const pending of proxy.queue) up.send(pending);
          proxy.queue.length = 0;
        });
        up.addEventListener("message", (ev) => {
          ws.send(ev.data as string | Buffer);
        });
        up.addEventListener("close", (ev) => {
          console.error("emacs-ghostty-web: upstream closed", ev.code);
          try {
            ws.close(safeCloseCode(ev.code || 1001), ev.reason || undefined);
          } catch {}
        });
        up.addEventListener("error", () => {
          if (!proxy.upOpen) {
            try {
              ws.close(1011, "upstream unreachable");
            } catch {}
          }
        });
      },
      message(ws, message) {
        const proxy = ws.data;
        if (proxy === undefined) return;
        if (proxy.upOpen && proxy.up !== null) proxy.up.send(message);
        else proxy.queue.push(message);
      },
      pong(ws) {
        if (ws.data) ws.data.lastPong = Date.now();
      },
      close(ws) {
        const proxy = ws.data;
        if (proxy === undefined) return;
        clearInterval(proxy.watchdog);
        const up = proxy.up;
        if (up === null) return;
        // Closing mid-handshake can't complete the close frame; close once open.
        if (up.readyState === WebSocket.CONNECTING) up.addEventListener("open", () => up.close(), { once: true });
        try {
          up.close();
        } catch {}
      },
    },
  });
}

const servers = HOSTS.map((host) => serve(host, PORT));
console.log(
  `emacs-ghostty-web on ${servers.map((s) => `http://${s.hostname}:${s.port}`).join(", ")} -> ${UPSTREAM}`,
);
