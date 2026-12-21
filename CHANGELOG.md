# Changelog

## 0.5.1 — 2026-12-21

### Documentation

- **The audit table in the README says which findings are closed and which are open.** Ten are closed. One is open: WebSocket connections are outside viewcap's request check and are refused by Chromium's Local Network Access rule, not by viewcap. The Node version requirement is listed as a finding of its own.

### Changed

- `.nvmrc` names Node 24. The requirement is unchanged from 0.5.0: Node 22.12 or later.

## 0.5.0 — 2026-12-21

A security release, from a red/blue team audit of 0.4.3. The findings and what was done about each are in the README under Security.

### Security

- **Downloads are denied.** A page that answered with an attachment, or clicked its own `download` link, had a file saved to `~/Downloads` under a name it chose.
- **A public page can no longer take a capture to this machine.** Loopback stays allowed for a capture pointed at it. A capture of a public page now refuses any navigation to loopback (redirect, iframe, click) with `Blocked URL`, and does not send that page's image, script or `fetch` requests to loopback, private or metadata addresses.
- WebSocket connections are outside viewcap's request check. Chromium's Local Network Access rule refuses them from a public page to this machine (tested on Chrome 160); the README lists this under Known limitations.
- **Chromium's sandbox stays on under Linux.** It was always off there. If Chromium will not start with it, viewcap starts without it and prints a warning; `VIEWCAP_NO_SANDBOX=1` asks for that outright.
- **Dependencies with advisories upgraded:** `sharp` 0.35.6, Puppeteer 26.3.0, and `basic-ftp`, `ip-address`, `js-yaml`, `semver`. `npm audit` reports none.
- **The output folder is compared by path component,** so `/Users/alice-old` no longer passes for a folder inside `/Users/alice`.
- **`capture_selector` takes plain CSS only,** as page actions do; Puppeteer's `::-p-xpath(…)` and `::-p-text(…)` are refused.
- **The launcher runs the Node binary that started it,** not the first `node` on `PATH`.

### Changed

- **Node 22.12 or later is required** (Puppeteer 26 needs it). It was Node 18.
- `@modelcontextprotocol/server` 2.6.0, the stable release, in place of `2.0.0-alpha.2`.

## 0.4.3 — 2026-12-21

### Documentation

- **README brought up to date.** Corrects where Claude Code keeps MCP servers (`~/.claude.json` or a project's `.mcp.json`), the local-clone command (the entry point is `src/restart.js`), the `get_status` sample, the integration test count, and the security notes on blocked ranges, loopback and DNS rebinding. Adds `--vision-tier` to the flags table. Removes notes about versions before 0.3. No code changes.

## 0.4.2 — 2026-12-21

### Fixed

- **Pages served over IPv6 are captured again, `localhost` on `::1` included.** The check added in 0.4.1 on the address a navigation connected to was given IPv6 addresses in brackets (`[::1]`), as Chromium reports them, read them as "not an IP address" and failed the capture with "Blocked URL: the page tried to navigate to a blocked address". This hit any dev server listening on `::1` (Node's default for `localhost` on many machines) and any public site reached over IPv6. The brackets are now removed before the address is judged; blocked IPv6 ranges are still blocked in either form.

## 0.4.1 — 2026-12-20

### Security

- **Blocked address ranges are enforced numerically** (`net.BlockList`) instead of by string prefix. This closes gaps in the old check: unique-local addresses outside `fd00:` (the range is fc00::/7), link-local addresses from `fe90:` to `febf:` (fe80::/10), and IPv4-mapped IPv6 forms such as `::ffff:10.0.0.1` or `::ffff:a00:1`, which named a private IPv4 address without matching any prefix.
- **More ranges, and IPv4 hidden inside IPv6.** 0.0.0.0/8 and 198.18.0.0/15 are blocked, and NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`) addresses are judged by the IPv4 address they carry; the local-use NAT64 prefix `64:ff9b:1::/48` is refused whole. 100.64.0.0/10 (carrier-grade NAT, also Tailscale) is deliberately not blocked.
- **The address a navigation actually connected to is checked.** If a response comes from a blocked address after the hostname passed validation (DNS rebinding), the capture fails instead of returning that page, including when it happens while the screenshot or a screencast frame is being taken. The request has already been made at that point; this stops the contents from being returned.

## 0.4.0 — 2026-12-20

### Added

- **Page actions.** `take_screenshot`, `capture_selector` and `take_screencast` accept `actions`: an ordered list of `click`, `hover`, `fill`, `press`, `scrollTo`, `wait`, `waitForSelector`, `clearStorage` and `reload` steps, run after the page loads and before the capture. Elements are targeted by plain CSS selector, by visible text, or both. The CLI takes the same list as `--actions '<json>'`.
  - **Not JavaScript injection, and not behind `--allow-js`.** Each action is data mapped to one fixed Puppeteer call; no caller-supplied string is evaluated in the page. Unknown types and fields are rejected.
  - **A click cannot navigate to a blocked address**, because of the request-level check below. Tabs opened by a click are closed.
  - Limits: 25 actions, 10 s per `wait`, 15 s per element wait, 60 s in total, each step cut off at its own limit; an element search examines at most 5000 matches. Dialogs opened by an action are dismissed.
- `get_status` lists the available action types.

### Security

- **Every navigation is validated before its request is sent, on every capture.** Previously only the URL passed in was checked up front, and the final URL after load. Now each redirect hop and each iframe goes through the same check and is aborted if it fails, so a page can no longer redirect to, or frame, a metadata endpoint or private address and have it appear in the screenshot.
- **A hostname is refused if any address it resolves to is blocked**, not only the first one returned.

### Fixed

- `test/integration`: the `--version` test expects the `viewcap vX (Puppeteer vY)` format the CLI has printed since 0.3.0.

### Tests

- `src/actions.js`, with unit tests for validation and end-to-end tests against real Chromium (real input events, exact-text matching, navigation, storage reset, blocked navigation, CLI).

## 0.3.0 — 2026-11-17

### Changed

- **Sized for current Claude models (high-resolution vision).** Claude 4.7 and later (Opus 4.7/4.8/5/5.5, Sonnet 5/5.5, Haiku 5.5, Fable / Mythos 5.x) read images at up to **2576 px on the long edge and 4784 visual tokens**; viewcap was hard-wired to 1072 px, tuned for the older 1568 px / 1568-token tier. The single `MAX_DIMENSION` (1072) is replaced by:
  - **`MAX_VIEWPORT` 2576**: real desktop breakpoints (1280, 1440, 1920) can now be captured at their actual width.
  - **Vision tiers**: `high` (default; 2576 px / 4784 tokens) and `standard` (1568 px / 1568 tokens), chosen with `--vision-tier` (MCP server arg or CLI flag) or `VIEWCAP_VISION_TIER`. Every returned image is sized to fit the tier's edge **and** token limits, so the API never downscales it again.
  - **Token-aware tiling**: each full-page tile is as tall as the tier allows for the image's width (2576 px at 1280 wide on the high tier), so a typical page needs about half as many images.
- **Default viewport 1280×800** (was 1072×1072): a common desktop size, and fewer tokens per viewport shot.
- `take_screencast` captures the top 1280×800 viewport per frame (was 1072×1072); frames are fitted to the tier.
- `get_status` reports the active vision tier.
- Plain `viewcap` at an interactive terminal prints help (with the viewcap and Puppeteer versions and the vision tier) instead of starting the MCP server and waiting for input. MCP clients always pipe stdin, so they still get the server.
- `viewcap --version` prints `viewcap vX (Puppeteer vY)`.
- **`publish.sh` refuses a non-numeric OTP** (must be 6–8 digits) and checks it before anything else runs. Previously a misplaced flag such as `./publish.sh minor --dry-run` was passed to npm as the 2FA code during a real publish, with only a warning.

### Added

- `src/vision.js`: `visualTokens()`, `fitDimensions()`, `maxTileHeight()`, `fitBuffer()`, tested against the published token-cost table.
- **og:image** (`docs/og-image.png`, 1200×630, with its HTML source) at the top of the README, with npm / license / "MCP server + CLI" badges underneath.
- README: "Image sizing for Claude" (tiers, costs, the >20-images-per-request limit) and "MCP or CLI?" (why viewcap stays an MCP server for Claude, and when the CLI is the better fit).

## 0.2.0 — 2026-08-14

### Added

- **`get_status` tool** — reports server version (with npm update check),
  installed Puppeteer and sharp versions, whether JavaScript injection is
  enabled (`--allow-js`), Node version, and platform. viewcap was the only
  server in the axecap/lightcap/viewcap trio without one, so the installed
  version could not be verified at runtime. The JS-injection line doubles as
  discoverability for the flag: sessions that need theme/state screenshots
  can now see whether injection is available before working around it.

## 0.1.4 — 2026-07-17

### Fixed

- **Idle timer killed the browser mid-capture.** The 60s idle shutdown timer was armed when an operation *started* (`getPage`), so any single capture running longer than 60s — e.g. a screencast near the documented 60s max, or a slow page plus a long `waitFor` — had Chromium closed underneath it and failed with `Protocol error: Session closed`. The timer is now disarmed while a page is in use and re-armed when the operation finishes, so the idle countdown only runs between operations.
- **`--help`, `--version`, and global flags before a subcommand silently started the MCP server.** Routing only looked at the first argument, so `viewcap --help` (the README's own smoke test) and `viewcap --allow-js capture <url>` (a documented CLI example) hung as a stdio server instead of running the CLI. Routing now detects a subcommand anywhere in the args and sends `--help`/`--version` to the CLI (new `src/routing.js`, shared by `restart.js` and `cli.js`).
- **"Animated" WebP output was a static image.** Screencast WebP generation passed a `pageHeight` option that sharp does not support, silently producing a static vertically-stacked strip instead of an animation. Now built with sharp's `join: { animated: true }` API, and the frame delay matches the capture `interval` (was hardcoded 1000ms). Note: consecutive identical frames are deduplicated by libvips with their delays accumulated, so the animation timeline is preserved for partially-static pages.
- **Version drift (again).** `server.js` and `cli.js` hardcoded `0.1.1` while package.json said `0.1.3` — the same class of bug hand-fixed in 0.1.1, regressed by the next release bump. The version is now read from package.json at startup (`VERSION` in `config.js`), so MCP `serverInfo` and `viewcap --version` can no longer drift.
- Tiles of one capture now share a single timestamp prefix — `Date.now()` was called per tile, so tiles of the same screenshot got different, ungroupable filenames.
- After an idle shutdown, an unexpected crash of the *next* browser instance was silently treated as intentional (`intentionalClose` was never reset on relaunch).

### Testing

- Unit suite: 97 → 106 tests (CLI/server routing detection, version single-source).
- New integration suite (`npm run test:integration`, 7 tests) driving real Chromium against a local HTTP server: operations longer than the idle timeout, idle re-arm, animated WebP page count and frame delay, tile filename grouping, and `restart.js` bin routing end-to-end.

## 0.1.3 — 2026-07-01

### Fixed

- **Server failed to start under `npx` (MCP SDK prerelease drift).** `npx -y @icjia/viewcap` crashed on startup with `SyntaxError: The requested module '@modelcontextprotocol/server' does not provide an export named 'StdioServerTransport'`, surfacing in Claude Code as `Failed to reconnect to viewcap: -32000`. The dependency was pinned with a caret on a **prerelease** (`"@modelcontextprotocol/server": "^2.0.0-alpha.2"`) and the published tarball ships no lockfile, so every fresh `npx` install re-resolved that range to the newest matching prerelease. `2.0.0-alpha.3` moved `StdioServerTransport` from the package root to the `@modelcontextprotocol/server/stdio` subpath, so `src/server.js`'s root import stopped resolving. **Fix:** pin the SDK to exactly `2.0.0-alpha.2` (never range a prerelease). Existing npx installs must clear the cache to pick this up: `rm -rf ~/.npm/_npx`.

## 0.1.1 — 2026-04-06

### Security audit fixes

Red/blue team adversarial audit identified and resolved the following:

**Critical**
- Zod schemas for `waitFor` and `selectorTimeout` described a max value but didn't enforce it — a caller could hang the browser indefinitely. Added `.max(30000)` and `.max(15000)` respectively.
- CLI accepted arbitrary numeric inputs (width, height, duration, interval) with no bounds checking, allowing OOM via huge viewport dimensions. Added `clampInt`/`clampFloat` validation with CONFIG-based limits.

**High**
- SSRF: Only `169.254.x.x` was blocked. Added full RFC1918 private ranges (`10.x`, `172.16-31.x`, `192.168.x`) and IPv6 link-local (`fe80:`) to BLOCKED_IP_PREFIXES — prevents reaching internal network services.
- DNS resolution failure in `isBlockedIp` returned `false` (allow). Changed to fail closed — unresolvable hostnames are now blocked by default.
- `validateOutputDir` had a TOCTOU symlink race: mkdir ran before realpath. Now resolves the deepest existing ancestor's real path before creating any directories.
- Screencast module had its own request queue separate from capture.js — concurrent screenshot + screencast calls could collide on the browser. Unified to a single shared queue.

**Medium**
- External URL logging included full URL with query parameters, risking token leakage. Now logs hostname only.

### Test coverage (97 tests)
- Added RFC1918 private IP prefix verification (all 172.16-31.x ranges, 10.x, 192.168.x, fe80:, fd00:) with boundary checks for public IPs
- Added CLI clampInt/clampFloat tests: NaN, Infinity, out-of-range, empty strings, OOM-level dimensions
- Added directory validation: symlink escape from /tmp to /etc, realpath verification on macOS, additional reject paths

### What passed audit (no changes needed)
- JavaScript injection gate: properly isolated, no bypass vectors
- Error message sanitization: generic messages to Claude, details to stderr only
- Post-navigation URL recheck: catches redirects to blocked schemes
- Tile/frame caps: hard limits enforced
- Page cleanup: try/finally ensures pages close on errors

---

## 0.1.0 — 2026-04-06

### Phase 1: Core screenshot + security

- `take_screenshot` tool: full-page and viewport screenshots with automatic 1072x1072 tiling
- `capture_selector` tool: element-level screenshots by CSS selector
- SSRF prevention: scheme whitelist, metadata endpoint blocklist, IP resolution checks, post-navigation URL revalidation
- Directory traversal prevention with symlink-aware path validation
- JavaScript injection gated behind `--allow-js` flag with SHA-256 audit logging
- Singleton Puppeteer browser with 60s idle shutdown
- Request serialization queue (one capture at a time)
- Resource limits: 8-tile max, 30s navigation timeout, 30s waitFor cap, 15s selector timeout cap, 1000-char selector limit
- Generic error messages returned to Claude (no internal path/IP leakage)
- Directory output mode: save PNGs to disk, return file paths

### Phase 2: Screencast

- `take_screencast` tool: multi-frame capture over time with configurable duration and interval
- Animated WebP generation when saving to directory
- 20-frame cap and 60-second duration limit
- JavaScript injection support for screencasts (requires `--allow-js`)

### Phase 3: Distribution

- Auto-restart wrapper (`restart.js`) with exponential backoff and crash recovery
- `--no-restart` flag to bypass the wrapper for debugging
- Standalone CLI via `commander` with `capture`, `selector`, and `screencast` subcommands
- `--verbose` and `--quiet` flags for logging verbosity control
- `log(level, msg)` helper in config.js for structured logging
- Updated `bin` entry point from `server.js` to `restart.js`

### Infrastructure

- 66 automated tests covering URL validation, directory validation, tiling, config, JS injection, IP blocking, screencast limits, and logging
- MIT license
- ESM-safe `publish.sh` script for npm publishing
- Detailed README with setup instructions for Claude Code, Cursor, and other MCP clients
