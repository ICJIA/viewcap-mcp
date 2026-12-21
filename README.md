![viewcap: screenshots and screencasts of web pages, sized for how Claude actually sees images](https://raw.githubusercontent.com/ICJIA/viewcap-mcp/main/docs/og-image.png)

# @icjia/viewcap

[![npm](https://img.shields.io/npm/v/@icjia/viewcap?color=111&label=npm)](https://www.npmjs.com/package/@icjia/viewcap)
[![license: MIT](https://img.shields.io/badge/license-MIT-111)](LICENSE)
![MCP server + CLI](https://img.shields.io/badge/runs%20as-MCP%20server%20%2B%20CLI-111)

A lightweight local MCP server that does one thing well: takes screenshots of web pages optimized for Claude Vision.

**Sized for current Claude models.** Claude 4.7 and later (Opus 4.7 through 5.5, Sonnet 5 and 5.5, Haiku 5.5, Fable 5.x) read images at up to 2576 px and 4784 visual tokens. viewcap captures real desktop widths (default 1280×800, up to 2576) and sizes every image to what the model reads at full resolution. See [Image sizing for Claude](#image-sizing-for-claude).

## Why?

Chrome MCP's built-in screenshot functionality is unreliable — it frequently times out, returns blank images, or fails silently during capture. If you've tried asking Claude Code to "take a screenshot of localhost:3000" through Chrome MCP, you know the frustration.

ViewCap replaces Chrome MCP's screenshot capability with a purpose-built, reliable alternative. Chrome MCP continues to handle all other browser automation (DOM manipulation, navigation, clicking, etc.). ViewCap handles screenshots only.

## What it does

- Captures full-page screenshots, tiled so each image fits what Claude reads at full resolution (up to 2576 px / 4784 visual tokens on Claude 4.7+)
- Captures specific DOM elements by CSS selector
- Captures multi-frame screencasts with animated WebP export
- Clicks, types and presses keys before a capture, to get a page into the state you want to see ([Page actions](#page-actions))
- Works on `localhost` dev servers (IPv4 and IPv6) and public sites; refuses private-network and cloud-metadata addresses
- Returns base64 PNG images directly into your Claude conversation
- Optionally saves screenshots to disk as PNG files
- Standalone CLI for use outside of MCP clients
- Auto-restart with exponential backoff for crash resilience
- Runs as a local MCP server over stdio (no HTTP, no ports, no remote attack surface)

## Installation

### Prerequisites

- **Node.js >= 22.12** (check with `node --version`). The repository's `.nvmrc` names Node 24, the current long-term-support line: `nvm use` picks it up
- **Claude Code**, **Cursor**, or any MCP-compatible client

### Option 1: npx (recommended, no install needed)

npx downloads and runs the package automatically. Nothing to install globally.

```bash
# Test that it works
npx -y @icjia/viewcap --help
```

### Option 2: Global install

```bash
npm install -g @icjia/viewcap
```

### Option 3: Clone for development

```bash
git clone https://github.com/ICJIA/viewcap-mcp.git
cd viewcap-mcp
npm install
```

## Setup with Claude Code

Claude Code manages MCP server lifecycle automatically — you register the server once, and Claude Code starts/stops it with each session.

### Using npx (recommended)

```bash
# Register for all projects (user-level)
claude mcp add viewcap -s user -- npx -y @icjia/viewcap

# Or register for current project only
claude mcp add viewcap -s project -- npx -y @icjia/viewcap
```

### Using a local clone

```bash
# Point directly at the source (for development)
claude mcp add viewcap -s user -- node /absolute/path/to/viewcap-mcp/src/restart.js
```

### With JavaScript injection enabled

```bash
claude mcp add viewcap -s user -- npx -y @icjia/viewcap --allow-js
```

### Manual config

`claude mcp add` writes this for you. To write it by hand, put it in `~/.claude.json` (all projects) or in a `.mcp.json` file at the root of a project (that project only):

```json
{
  "mcpServers": {
    "viewcap": {
      "command": "npx",
      "args": ["-y", "@icjia/viewcap"]
    }
  }
}
```

### Verify it's registered

Restart Claude Code after registering. You should see viewcap listed when you run `/mcp` in Claude Code. Then test:

> "Use viewcap to take a screenshot of http://localhost:3000"

### Tool routing with Chrome MCP

If you have both Chrome MCP and viewcap registered, add this to your project's `CLAUDE.md` to ensure Claude uses the right tool:

```markdown
# Tool preferences
- For all screenshots, use the `viewcap` MCP server (take_screenshot, capture_selector, take_screencast, get_status).
- Use Chrome MCP for browser automation, DOM interaction, and navigation only.
```

## Setup with Cursor

Cursor supports MCP servers through its settings. Add viewcap to your Cursor MCP configuration:

### Global configuration

Edit `~/.cursor/mcp.json` (create it if it doesn't exist):

```json
{
  "mcpServers": {
    "viewcap": {
      "command": "npx",
      "args": ["-y", "@icjia/viewcap"]
    }
  }
}
```

### Project-level configuration

Create `.cursor/mcp.json` in your project root:

```json
{
  "mcpServers": {
    "viewcap": {
      "command": "npx",
      "args": ["-y", "@icjia/viewcap"]
    }
  }
}
```

After adding the configuration, restart Cursor. ViewCap's tools will be available to the AI assistant.

## Setup with other MCP clients

ViewCap works with any MCP client that supports stdio transport. The server communicates over stdin/stdout using JSON-RPC (the MCP protocol). Configure your client to spawn:

```bash
npx -y @icjia/viewcap
```

No HTTP ports, no environment variables, no API keys required.

## MCP Tools

### `take_screenshot`

Captures a full-page or viewport screenshot with automatic tiling.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `url` | string | *(required)* | HTTP or HTTPS URL to screenshot |
| `width` | number | 1280 | Viewport width in pixels (max 2576) |
| `height` | number | 800 | Viewport height in pixels (max 2576) |
| `fullPage` | boolean | true | Capture full scrollable page with automatic tiling |
| `waitUntil` | string | `domcontentloaded` | Page load event: `load`, `domcontentloaded`, `networkidle0`, `networkidle2` |
| `waitFor` | number | 0 | Additional delay in ms after page load (max 30000) |
| `actions` | array | — | Clicks, typing and key presses to perform before the capture; see [Page actions](#page-actions). No `--allow-js` needed |
| `javascript` | string | — | JS to evaluate before capture (requires `--allow-js` flag) |
| `directory` | string | — | Save PNGs to this directory; returns file paths instead of base64 |

**Returns:** Array of base64 PNG image content blocks (one per tile), or file paths if `directory` is set.

**Tiling:** Full-page screenshots too tall for one image are split into tiles with 50px overlap for context continuity. Each tile is as tall as the vision tier allows for the page's width (2576 px at 1280 wide on the high tier). Maximum 8 tiles per screenshot; a page taller than that is cut off after the eighth. See [Image sizing for Claude](#image-sizing-for-claude).

### `capture_selector`

Captures a screenshot of a specific DOM element by CSS selector.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `url` | string | *(required)* | HTTP or HTTPS URL to load |
| `selector` | string | *(required)* | CSS selector for the target element |
| `width` | number | 1280 | Viewport width in pixels (max 2576) |
| `height` | number | 800 | Viewport height in pixels (max 2576) |
| `waitUntil` | string | `domcontentloaded` | Page load event |
| `waitFor` | number | 0 | Additional delay in ms after page load (max 30000) |
| `selectorTimeout` | number | 5000 | Max ms to wait for selector to appear (max 15000) |
| `actions` | array | — | Clicks, typing and key presses to perform before the capture; see [Page actions](#page-actions). No `--allow-js` needed |
| `directory` | string | — | Save PNG to this directory; returns file path instead of base64 |

**Returns:** Single base64 PNG image content block (resized, if needed, to fit the vision tier), or file path if `directory` is set.

### `take_screencast`

Captures multiple frames of a web page over time. Captures the top 1280x800 viewport per frame.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `url` | string | *(required)* | HTTP or HTTPS URL to capture |
| `duration` | number | 10 | Total capture time in seconds (max 60) |
| `interval` | number | 2 | Seconds between frames (min 0.5, max 30) |
| `waitUntil` | string | `domcontentloaded` | Page load event |
| `waitFor` | number | 0 | Pre-capture delay in ms (max 30000) |
| `actions` | array | — | Clicks, typing and key presses to perform before the capture; see [Page actions](#page-actions). No `--allow-js` needed |
| `javascript` | string | — | JS to execute before first frame (requires `--allow-js` flag) |
| `directory` | string | — | Save frames + animated WebP to this directory |

**Returns:** Array of base64 PNG image content blocks (one per frame), or file paths if `directory` is set. When saving to directory, also generates an animated WebP.

**Limits:** Maximum 20 frames per screencast, maximum 60 seconds duration.

### Page actions

`take_screenshot`, `capture_selector` and `take_screencast` all accept `actions`: an ordered list of interactions to perform after the page loads and before the capture. Use it to get a page into the state you want to see: start a game, open a menu, submit a form, dismiss a banner.

```json
[
  { "type": "click", "text": "Start Game" },
  { "type": "fill", "selector": "input[name=q]", "value": "viewcap" },
  { "type": "press", "key": "Enter" },
  { "type": "waitForSelector", "selector": ".results" }
]
```

| Type | Fields | What it does |
|------|--------|--------------|
| `click` | `selector` and/or `text`, `timeout` | Clicks the first visible match with a real mouse click |
| `hover` | `selector` and/or `text`, `timeout` | Moves the mouse over it |
| `fill` | `selector`, `value`, `timeout` | Replaces the contents of an input or textarea by typing; picks the option with that value in a `<select>` |
| `press` | `key` | Presses one key: a single printable character, or `Enter`, `Space`, `Tab`, `Escape`, `Backspace`, `Delete`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `PageUp`, `PageDown` |
| `scrollTo` | `selector` and/or `text`, `timeout` | Scrolls the element into view |
| `wait` | `ms` | Pauses (max 10000 ms) |
| `waitForSelector` | `selector` and/or `text`, `timeout`, `hidden` | Waits for a visible match, or with `hidden: true` for it to disappear |
| `clearStorage` | — | Clears the page's localStorage and sessionStorage |
| `reload` | — | Reloads the page |

- **`selector`** is plain CSS. **`text`** matches an element's visible text, value or `aria-label`; an exact match wins over a partial one, so `"5×"` does not click `"0.5×"`. With `text` alone, `click` and `hover` search buttons, links and similar controls.
- **`timeout`** is how long to wait for the target to appear: default 5000 ms, max 15000.
- **Order:** page load → actions → `waitFor` delay → capture. On a single-page app, start with a `waitForSelector` (or a short `wait`) so the page is interactive before the first click.
- A failing step stops the capture and says which one: `Action 2 (click): no visible element matched within 5000ms`.
- A click may navigate; the new page is captured. Captures share one browser profile, so `clearStorage` followed by `reload` gives a page with saved state a clean start.

**This is not JavaScript injection.** Each action is data, mapped to one fixed browser command; nothing you pass is evaluated as code in the page. It is always available and does not need `--allow-js`. See [Page actions (security)](#page-actions-security).

### `get_status`

Returns viewcap server version (with an npm update check), installed Puppeteer and sharp versions, whether JavaScript injection is enabled, the available page actions, the active vision tier, Node version, and platform. Takes no parameters.

```
viewcap status
  Server:       @icjia/viewcap v0.4.2 (latest)
  Puppeteer:    v24.40.0
  sharp:        v0.34.5
  JS injection: disabled (launch with --allow-js to enable)
  Actions:      click, hover, fill, press, scrollTo, wait, waitForSelector, clearStorage, reload (always available; not JavaScript)
  Vision tier:  high (images up to 2576 px / 4784 visual tokens; set with --vision-tier or VIEWCAP_VISION_TIER)
  Node:         v24.4.0
  Platform:     darwin arm64
```

## Image sizing for Claude

Claude reads images in 28×28-pixel patches, called visual tokens: an image costs `⌈width/28⌉ × ⌈height/28⌉` tokens. Each model generation has a maximum long edge and a maximum token count. Anything larger is scaled down by the API before the model sees it, which blurs small text and wastes the pixels you sent.

| Vision tier | Models | Max long edge | Max visual tokens |
|---|---|---|---|
| `high` (default) | Claude 4.7 and later: Opus 4.7, 4.8, 5, 5.5 · Sonnet 5, 5.5 · Haiku 5.5 · Fable / Mythos 5.x | 2576 px | 4784 |
| `standard` | Older models: Opus 4.6, Sonnet 4.6, Haiku 4.5 and earlier | 1568 px | 1568 |

viewcap sizes every image it returns to fit the active tier exactly, so nothing gets scaled again on the way in:

- **Viewport screenshots** pass through at full size when they fit. A 1920×1080 capture is 2,691 tokens on the high tier, unchanged.
- **Full pages** are tiled, and each tile is as tall as the tier allows for that width. At 1280 px wide on the high tier, that's a 2576 px tile (4,232 tokens).
- **Elements and screencast frames** are scaled down only if they exceed the tier.

Pick the tier for the model you use:

```bash
claude mcp add viewcap -s user -- npx -y @icjia/viewcap --vision-tier=standard   # MCP server arg
VIEWCAP_VISION_TIER=standard viewcap capture https://example.com                # env var (MCP or CLI)
viewcap --vision-tier standard capture https://example.com                      # CLI flag
```

`get_status` (and `viewcap --help`) shows the active tier.

**Token cost** scales with pixel area, not content. Higher-resolution images cost more per image, but a tier-sized tile covers more of the page, so a full page costs about the same in total while text stays sharp. If you need to save tokens, capture a smaller viewport (`width`/`height`) or a single element (`capture_selector`).

**Many images in one conversation:** when a single API request contains more than 20 images, the API applies a stricter per-image size limit to all of them, and screenshots from earlier turns count. viewcap keeps tile counts low (at most 8 per capture), but in a long session with many full-page captures, prefer viewport or element shots.

## MCP or CLI?

The other ICJIA tools (axecap, lightcap and contrastcap) now work well as plain CLIs, because their output is text. viewcap is different: its output is **images**, and only an MCP tool can hand an image straight to the model. A shell command can only return text, so Claude would have to save a PNG and then open it, two steps instead of one, for the same image tokens. **For Claude, keep viewcap as an MCP server.**

The `viewcap` CLI is still useful wherever images go to files instead of to a model: saving screenshots for a report or a pull request, CI visual checks, or scripts. See [CLI (standalone usage)](#cli-standalone-usage).

## Usage examples

From Claude Code or Cursor, just ask naturally:

```
"Take a screenshot of localhost:3000"
"Screenshot https://example.com with networkidle0"
"Capture the #header element on localhost:3000"
"Take a screenshot of localhost:3000 and save it to ./screenshots"
"Screenshot localhost:3000 with fullPage set to false"
"Record 5 frames of localhost:3000 every 2 seconds"
"Take a screencast of localhost:3000 for 10 seconds and save to ./recordings"
```

## CLI (standalone usage)

ViewCap includes a standalone CLI for use outside of MCP clients:

```bash
# Install globally (or use npx)
npm install -g @icjia/viewcap

# Full-page screenshot
viewcap capture https://example.com -o screenshot.png

# Viewport only (no full-page scroll)
viewcap capture https://example.com --no-full-page -o shot.png

# Real desktop breakpoints (default 1280x800, max 2576)
viewcap capture http://localhost:3000 -w 1920 -h 1080 --no-full-page -o desktop-1920.png

# Size images for an older (standard-tier) model
viewcap --vision-tier standard capture https://example.com -o shot.png

# Capture a specific element
viewcap selector https://example.com "#main-content" -o element.png

# Wait for SPA to render
viewcap capture http://localhost:3000 --wait-until networkidle0 --wait-for 2000 -o app.png

# Save tiles to a directory
viewcap capture https://example.com -d ./screenshots

# Screencast: capture frames over time
viewcap screencast http://localhost:3000 --duration 10 --interval 2 -d ./recordings

# Click and type before capturing (no --allow-js needed)
viewcap capture http://localhost:3000 --no-full-page -o playing.png \
  --actions '[{"type":"click","text":"Start Game"},{"type":"waitForSelector","selector":"canvas"}]'

# With JS injection
viewcap --allow-js capture http://localhost:3000 --js "document.querySelector('.modal').remove()" -o clean.png

# Verbose logging
viewcap --verbose capture http://localhost:3000 -o debug.png

# Versions and help (plain `viewcap` at a terminal shows help too)
viewcap --version     # viewcap v0.4.2 (Puppeteer v24.x)
viewcap --help        # also shows the active vision tier
```

## Auto-restart

When running as an MCP server (the default mode), ViewCap includes an auto-restart wrapper that recovers from crashes:

- Exponential backoff: 1s, 2s, 4s, 8s... up to 30s
- Maximum 10 restart attempts within a 1-minute window
- Graceful shutdown on SIGINT/SIGTERM
- All restarts logged to stderr

To bypass the restart wrapper (useful for debugging):

```bash
node src/restart.js --no-restart
```

## Testing

```bash
# Run all tests
npm test

# Run a specific test file
node --test test/url-validation.test.js

# Run the integration suite (launches real Chromium against a local HTTP server)
npm run test:integration
```

The unit suite covers:
- **URL validation** — scheme whitelist, hostname blocklist, metadata endpoint blocking
- **Directory validation** — path traversal prevention, symlink escape detection
- **Tiling logic** — tile positions, overlap, max-tile cap, edge cases
- **Config constants** — sanity checks on all configuration values
- **JS injection gate** — disabled by default, enabled with `--allow-js`
- **Page actions** — every action type's fields and bounds, unknown types and fields rejected, plain-CSS-only selectors, key whitelist
- **IP blocking** — localhost allowed, external hostname resolution, every blocked range classified numerically (RFC1918, link-local, unique-local fc00::/7, IPv4 carried inside IPv6, bracketed IPv6 as Chromium reports it), public IP boundary checks
- **CLI input validation** — clampInt/clampFloat with NaN, Infinity, out-of-range, OOM-level dimensions, boundary cases
- **Symlink escape** — /tmp→/etc symlink attack, realpath verification on macOS
- **Screencast limits** — frame count, duration caps
- **Logging** — verbosity levels
- **CLI/server routing** — subcommand detection with leading global flags, `--help`/`--version` handling
- **Version** — single source of truth in package.json

The integration suite (21 tests) drives real Chromium against a local HTTP server: operations longer than the idle timeout, idle re-arm after operations, animated WebP page count and frame delay, tile filename grouping, page actions end to end (real input, navigation by click, a redirect, click or iframe to a blocked address stopped before the request is sent, tabs opened by a click closed), and `restart.js` bin routing (`--help`, `--version`, global flags before a subcommand).

## Local development

There is no build step. ViewCap is plain JavaScript with ES modules. The source files are what ships to npm.

```
Edit source files
      |
      v
Restart Claude Code (re-spawns the server from source)
      |
      v
Test by talking to Claude Code ("screenshot localhost:3000")
      |
      v
See a bug? Edit the file, restart Claude Code, repeat.
```

### Quick development setup

```bash
# 1. Clone and install
git clone https://github.com/ICJIA/viewcap-mcp.git
cd viewcap-mcp
npm install

# 2. Register your local copy with Claude Code
claude mcp add viewcap -s user -- node $(pwd)/src/restart.js

# 3. Restart Claude Code

# 4. Spin up a test target in another terminal
npx serve -l 3000 .

# 5. Test from Claude Code:
#    "Use viewcap to screenshot http://localhost:3000"
```

After editing source files, restart Claude Code to pick up changes (the server is re-spawned fresh each startup).

## Architecture

```
src/
├── server.js ........... MCP server init + tool handlers
├── browser.js .......... Singleton Puppeteer lifecycle + idle cleanup
├── capture.js .......... Screenshot, resize, tile, selector capture
├── screencast.js ....... Multi-frame capture + animated WebP
├── actions.js .......... Page actions: validation, runner, and the navigation guard
├── vision.js ........... Visual-token maths: fit an image or a tile to the vision tier
├── restart.js .......... Entry point (`viewcap`): CLI or auto-restarting server
├── cli.js .............. Commander-based standalone CLI
├── routing.js .......... CLI vs MCP-server invocation detection
├── version.js .......... Installed dependency versions + npm update check
└── config.js ........... Constants, vision tiers, blocked ranges, version, logging
```

Six dependencies: `@modelcontextprotocol/server`, `zod`, `puppeteer`, `sharp`, `commander`, `@cfworker/json-schema`.

## Security

ViewCap runs locally over stdio — no network listener, no ports, no remote attack surface. Security mitigations focus on preventing misuse through prompt injection.

An adversarial red/blue team audit was conducted after the initial release (fixed in v0.1.1), and a second one on 21 December 2026 against v0.4.3 (fixed in v0.5.0). See [CHANGELOG.md](CHANGELOG.md) for the full list.

### Security audit, December 2026

The red team read all of the source and attacked the tool as three people would: someone who gets a prompt into the assistant that calls viewcap, the owner of a web page viewcap is asked to capture, and another program on the same machine. Each finding below was reproduced against the real tool before it was fixed, and checked again afterwards, unless it says otherwise. **Closed** means fixed and re-tested; **Open** means not fixed in viewcap.

| # | Severity | Status | What the red team found | What the blue team did |
|---|----------|--------|-------------------------|------------------------|
| 1 | High | **Closed** (fixed in 0.5.0) | **Dependencies with published advisories.** `npm audit` reported seven: `sharp` 0.34 (flaws in the image libraries it bundles: libvips, libheif, librsvg), `extract-zip` through Puppeteer 24 (an archive could write files outside its folder), and `basic-ftp`, `ip-address`, `js-yaml` and `semver` further down. viewcap hands sharp only PNGs that its own Chromium produced, which limits the image-library flaws, but nothing should ship with a known advisory. | `sharp` 0.35.6, Puppeteer 26.3.0, the rest brought up by `npm audit fix`. `npm audit` now reports none. Puppeteer 26 needs **Node 22.12 or later**, so viewcap does too. |
| 2 | High | **Closed** (fixed in 0.5.0) | **A page could write files to your disk.** A page that answered with an attachment, or clicked its own `download` link, had the file saved to `~/Downloads` under a name the page chose. Reproduced: one capture, one file written. | Downloads are denied in every browser viewcap starts. The same pages now write nothing. |
| 3 | Medium | **Closed** (fixed in 0.5.0) | **A public page could take the capture to this machine.** Loopback is allowed so that a local dev server can be captured, but it was allowed for every capture. A public page that redirected to `http://127.0.0.1:…` (or loaded it in an iframe, or reached it by a click) was followed there, so a service on your machine could end up in a screenshot you asked for of something else. Reproduced with a public redirect: v0.4.3 connected to `127.0.0.1`. | What a capture may reach is now decided by the URL it was asked for. A capture pointed at this machine works as before. A capture pointed at a public page refuses any navigation to loopback, at every hop, and fails with `Blocked URL`. |
| 4 | Medium | **Closed** (fixed in 0.5.0) | **A public page could make the browser send requests to your network.** Only navigations were checked, so images, scripts and `fetch` calls aimed at this machine, a private address or a metadata endpoint were sent. This was listed under Known limitations. | For a capture of a public page those requests are no longer sent; the capture carries on without them. WebSocket connections are the exception: viewcap cannot see them and relies on Chromium to refuse them (see Known limitations). A local page calling services on its own network is the ordinary case in development and is left alone. |
| 5 | Medium | **Closed** (fixed in 0.5.0) | **On Linux, Chromium ran with its sandbox off**, always. The sandbox is what keeps a page that exploits the browser away from the rest of the machine. | The sandbox stays on. If Chromium will not start with it (some containers and CI runners), viewcap starts without it and prints a warning; `VIEWCAP_NO_SANDBOX=1` asks for that outright. macOS and Windows always had the sandbox on. Checked by unit test and on macOS only: no Linux machine was used in this audit. |
| 6 | Low | **Closed** (fixed in 0.5.0) | **The output folder was compared by text.** A folder was accepted if its path began with your home folder's, so `/Users/alice-old/…` passed for `/Users/alice`, and `/tmpfoo` for `/tmp`. | Compared by path component. |
| 7 | Low | **Closed** (fixed in 0.5.0) | **`capture_selector` accepted Puppeteer's own selector syntax** (`::-p-xpath(…)`, `::-p-text(…)`), which page actions already refused. Reproduced: both captured an element. Not a way to run code, but more than the tool says it offers. | Plain CSS only, as for page actions. |
| 8 | Low | **Closed** (fixed in 0.5.0) | **The launcher started whatever `node` came first on `PATH`.** | It starts the same Node binary that is running it. |
| 9 | Note | **Closed** (fixed in 0.5.0) | The MCP SDK was a pre-release (`2.0.0-alpha.2`). | Now the stable 2.6.0. |
| 10 | Medium | **Open** (mitigated by Chromium, not by viewcap) | **WebSocket connections are outside viewcap's request check.** Found by a review of the fix for finding 4: Chromium does not pass a page's WebSocket connections through request interception, so viewcap cannot refuse one from a public page to this machine or your network. | Tested on the bundled Chrome 160: the browser's own Local Network Access rule refused a WebSocket from a public page (`http` and `https`) to `127.0.0.1`, and nothing reached the local server. A private-network target was not tested. `ws:` and `wss:` are judged like `http:` in viewcap's rule, which takes effect only if Chromium ever delivers them. Closing it in viewcap needs a filtering proxy; listed under Known limitations. |
| 11 | Note | **Closed** (0.5.0, `.nvmrc` in 0.5.1) | **The Node version.** viewcap accepted Node 18, which Puppeteer 26 (needed for finding 1) does not run on, and which no longer receives security fixes. | `engines` requires Node 22.12 or later, and the repository's `.nvmrc` names Node 24, the current long-term-support line. |

Looked at and found sound: the address checks (decimal, hex and octal forms, IPv4 carried inside IPv6, bracketed IPv6), the fail-closed DNS check, the action vocabulary (no caller string reaches the page as code), error text (no paths or stack traces), and a very tall page (400,000 px: Chromium refuses it and viewcap returns an error at about 230 MB of memory, with nothing written).

**Ten of the eleven are closed. One is open:** finding 10, which Chromium mitigates and viewcap does not. The accepted trade-offs that are not findings of this audit are under [Known limitations](#known-limitations).

### SSRF prevention

- **Scheme whitelist:** Only `http:` and `https:` URLs are allowed. `file://`, `data:`, `javascript:`, and all other schemes are blocked.
- **Metadata endpoint blocklist:** AWS (`169.254.169.254`), GCP (`metadata.google.internal`), and Azure (`metadata.azure.com`) metadata endpoints are blocked.
- **Private ranges are blocked; this machine is not, when you point at it.** Private-network, link-local and unique-local addresses are refused (the ranges are listed below). Loopback is allowed on purpose, since capturing a local dev server is what viewcap is for: `localhost`, `127.0.0.1` and `::1` all work, whichever of them your dev server listens on.
- **A public page cannot reach this machine.** When the URL you asked for is not on this machine, the capture refuses every navigation to loopback (a redirect, an iframe, a click), and does not send the page's image, script or `fetch` requests to loopback, private or metadata addresses.
- **IP resolution:** Hostnames are resolved to IP addresses and checked against blocked ranges, catching hex IPs, octal IPs, IPv6-mapped addresses, and DNS wildcard services.
- **Fail-closed DNS:** If hostname resolution fails, the request is blocked (not allowed). This prevents DNS poisoning or resolution failures from bypassing IP checks.
- **Every navigation is checked before it is sent:** Requests are intercepted, and every navigation the page makes (the first one, each redirect hop, every iframe) goes through the same URL validation and is aborted before the request leaves if it fails. The capture then fails with `Blocked URL`.
- **All DNS answers are checked, numerically:** A hostname is refused if any address it resolves to is in a blocked range (0.0.0.0/8, 10.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 198.18.0.0/15, fc00::/7, fe80::/10, 64:ff9b:1::/48). Addresses are classified as numbers, not by string prefix, and an IPv6 address that carries an IPv4 address (IPv4-mapped `::ffff:10.0.0.1`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`) is judged as that IPv4 address. Carrier-grade NAT space (100.64.0.0/10, which Tailscale also uses) is not blocked.
- **The connected address is checked too:** If a navigation response turns out to have come from a blocked address (a name that changed its answer after the check), the capture fails instead of returning that page. This is checked again after the screenshot is taken, and after every screencast frame, before anything is returned.
- **Post-navigation recheck:** After page load, the final URL is re-validated as well.

### JavaScript injection

- **Disabled by default.** The `javascript` parameter is rejected unless the server is launched with `--allow-js`.
- When enabled, every script execution is logged to stderr with a SHA-256 hash for audit traceability.

### Page actions (security)

`actions` lets a caller click, type and press keys without the `--allow-js` flag, so it is deliberately narrow:

- **Data, not code.** An action is a type from a fixed list plus a selector, a piece of text, a key name or a number. Each maps to one fixed Puppeteer call. No caller-supplied string is evaluated in the page, and there is no action that takes a script, a URL or an expression.
- **Strict validation before any page opens.** Unknown types and unknown fields are rejected, not ignored. Selectors must be plain CSS: they are passed to `document.querySelectorAll`, never to Puppeteer's selector engine, and its extensions (`::-p-xpath`, `::-p-text`, `xpath/` or `xpath=`, `pierce`, `text`, `aria`, `>>>`) are refused. `press` takes a single printable character or a key from a short whitelist; no modifier chords.
- **A click cannot navigate somewhere a URL could not.** Navigations caused by an action go through the same request-level check as every other navigation (see SSRF prevention): a click cannot be used to bring a metadata endpoint or a private address into the screenshot.
- **New tabs are closed.** A tab opened by a click (`target="_blank"`, `window.open`) is closed as soon as it appears and is never captured. Its first request may already have been sent; like any image or script a page loads, it is not validated (see Known limitations).
- **Bounded.** At most 25 actions, 10 s per `wait`, 15 s per element wait, 60 s for all actions together. Each step is cut off at its own limit whatever it is doing, and an element search examines at most 5000 matches in a single pass.
- **Dialogs are dismissed.** An `alert`/`confirm` opened by a click is dismissed, never answered, so it cannot hang the capture.

What it can do is what a visitor with a mouse and keyboard can do on that page, including submitting a form the page offers. Point it only at pages where that is acceptable.

### Directory traversal prevention

- Output paths are validated against the user's home directory and `/tmp` only, compared by path component (a folder that merely starts with the same letters is not inside).
- The deepest existing ancestor directory is resolved via `realpathSync` **before** any new directories are created, preventing TOCTOU symlink swap attacks.
- After creation, the final path is re-verified against allowed roots (belt and suspenders).

### Error message safety

- Error messages returned to the AI are generic (e.g., "Blocked URL scheme") and never include internal paths, IPs, or stack traces.
- External URL logging writes hostname only (not full URL) to stderr, preventing token leakage from query parameters.

### Input validation

- **MCP path:** All parameters validated by Zod schemas with enforced min/max bounds. `waitFor` capped at 30s, `selectorTimeout` at 15s, viewport dimensions at 2576px.
- **CLI path:** All numeric inputs validated with bounds checking (`clampInt`/`clampFloat`), preventing OOM from oversized dimensions or indefinite hangs from uncapped timeouts.
- **Request serialization:** A single shared async queue serializes all capture operations (screenshots, selectors, and screencasts) to prevent concurrent Puppeteer page collisions.

### Resource limits

| Resource | Limit | Enforced By |
|----------|-------|-------------|
| Screenshot tiles | 8 max | capture.js |
| Screencast frames | 20 max | screencast.js |
| Screencast duration | 60s max | Zod schema + screencast.js |
| Page navigation timeout | 30s | browser.js |
| `waitFor` delay | 30s max | Zod schema + capture.js |
| Selector wait timeout | 15s max | Zod schema + capture.js |
| Selector string length | 1000 chars max | capture.js |
| Page actions per capture | 25 max | Zod schema + actions.js |
| Page actions total time | 60s max | actions.js |
| `wait` action | 10s max | Zod schema + actions.js |
| Viewport dimensions | 2576px max | Zod schema + CLI clamp |
| Browser idle shutdown | 60s | browser.js |

### Known limitations

These were identified in the security audit and are accepted trade-offs:

- **DNS rebinding (the page is not returned, but the request is made):** The URL is validated before each navigation request and again after load, and every address a name resolves to is checked, but Chromium does its own resolution afterwards. A name that changes its answer between the check and the connection is caught by the check on the connected address, so its contents are not returned; the request itself has already gone out by then. Stopping the request too would need DNS pinning or a filtering proxy.
- **A local page's own requests, and new tabs, are not validated:** When the capture is of a page on this machine, its images, scripts and `fetch` calls go wherever the page sends them, because pages in development legitimately call services on a private network. For any capture, the first request of a tab opened by a click can go out before the tab is closed.
- **Captures share one browser profile while the browser is running:** cookies and storage set by one page are still there for the next capture, until the browser closes after 60 seconds idle. The `clearStorage` action clears a page's storage.
- **Without a sandbox, a browser exploit reaches your account:** if viewcap had to start Chromium without its sandbox (it prints a warning), capture only pages you trust.
- **WebSockets are not seen by viewcap's checks:** Chromium does not pass a page's WebSocket connections through request interception, so the rule for a public page's requests does not reach them. Chromium's own Local Network Access rule does: tested on the bundled Chrome 160, a WebSocket from a public page (`http` and `https`) to `127.0.0.1` was refused by the browser and never reached the local server. A WebSocket from a public page to a private-network address was not tested. Closing this in viewcap itself would need a filtering proxy.
- **`--allow-js` exfiltration:** When JS injection is enabled, injected scripts can make arbitrary network requests from the page context. Chromium does not enforce CORS in `page.evaluate()`. This is an accepted trade-off of the `--allow-js` flag.

## Configuration flags

| Flag | Description |
|------|-------------|
| `--allow-js` | Enable JavaScript injection via the `javascript` parameter |
| `--verbose` | Log navigation events, tile counts, timing, browser lifecycle |
| `--quiet` | Log errors only |
| `--vision-tier <tier>` | Size images for `high` (Claude 4.7 and later, the default) or `standard` (older models). Also `VIEWCAP_VISION_TIER` |
| `--no-restart` | Bypass auto-restart wrapper (run server directly) |
| `VIEWCAP_NO_SANDBOX=1` (environment) | Start Chromium without its sandbox, for containers and CI runners that cannot provide one. Prints a warning. Capture only pages you trust |

## Browser lifecycle

ViewCap manages a singleton Puppeteer/Chromium instance:

1. **First screenshot request** launches Chromium (headless)
2. **Each request** opens a new page, navigates, captures, closes the page
3. **60 seconds of inactivity** automatically shuts down Chromium
4. **Next request** relaunches Chromium transparently
5. **On Claude Code exit** the server and Chromium are killed automatically

Installing viewcap also installs Puppeteer, which downloads its own copy of Chrome once and caches it for later runs.

## Clean-room notice

This project's design is informed by the feature set and API patterns of [`@just-every/mcp-screenshot-website-fast`](https://www.npmjs.com/package/@just-every/mcp-screenshot-website-fast). **This is a clean-room implementation. No code from the reference package is used. All implementation is original.**

## License

MIT. See [LICENSE](LICENSE).
