# Electron browser for DeepSeek Harness

A local DeepSeek Harness (DSH) plugin that lets the agent launch a real **Electron (Chromium)** window and control web pages: navigate, inspect visible elements and page text, click, fill forms, press keys, scroll, run page JavaScript, and capture screenshots that are attached to the conversation for the model to see.

[中文说明](README.zh.md)

## Demo

The screenshot below was captured by `electron_browser_screenshot` from a real Electron window driven through DSH, after `snapshot`, `fill`, and `click` calls on the local demo page (`test/fixtures/demo.html`).

![Demo page in the Electron browser window](docs/demo.png)

The same image is the localized plugin detail preview: `docs/DETAIL.md` and `docs/DETAIL.zh.md` each contain this single feature image.

## Tools

| Tool | Purpose |
|---|---|
| `electron_browser` | One action-based browser control tool. |
| `electron_browser_screenshot` | Capture a PNG and return it as an image block for viewing. |

The browser launches automatically on the first action that needs it. Use `status` to check whether it is running and `close` to close it.

### `electron_browser` actions

| Action | What it does |
|---|---|
| `open` | Launch or reuse Electron and load `url` (`about:blank` when omitted). |
| `goto` | Load `url` in the current window. |
| `back` / `forward` / `reload` | Browser history and reload. |
| `snapshot` | Return visible interactive elements with unique CSS selectors, headings, page text, and basic viewport data. Start here to discover selectors. |
| `click` | Click by `selector`, or by viewport CSS-pixel `x`/`y`. Supports `button`, `click_count` (1–3), and `modifiers`. |
| `hover` | Move the pointer to a `selector` or `x`/`y`. |
| `fill` | Set an `<input>` (text-like), `<textarea>`, `<select>`, or `contenteditable` element. Empty text clears a text field. |
| `type` | Insert literal text at the focused element (use after click/fill when a widget needs real typing). |
| `press` | Press a key or combo: `Enter`, `Tab`, `Escape`, `ArrowDown`, `F5`, `a`, `Control+A`, `Shift+Tab`, etc. |
| `scroll` | Scroll the window by `direction`/`amount`, or bring a `selector` into view. |
| `wait` | Wait for `ms`, a visible `selector`, or `text` in the body. |
| `evaluate` | Evaluate JavaScript in the page (one expression, or a statement body with optional `return`/top-level `await`). |
| `get_text` | Read visible text from the whole page or a `selector`. |
| `status` | Report whether the window is running, current URL/title, and the last auto-accepted dialog. |
| `close` | Close the Electron window. The next browser action relaunches it. |

### Typical flow

1. `electron_browser { "action": "open", "url": "https://example.com" }`
2. `electron_browser { "action": "snapshot" }` → find selectors such as `#login`, `#email`, `button[type=submit]`.
3. `electron_browser { "action": "fill", "selector": "#email", "text": "me@example.com" }`
4. `electron_browser { "action": "click", "selector": "button[type=submit]" }`
5. `electron_browser_screenshot {}` → view the result.
6. `electron_browser { "action": "close" }` when done.

Screenshots are saved as PNG files directly in the user's Downloads folder by default (the Windows known-folder location, or `~/Downloads` on macOS/Linux), and their paths are returned. Use the `screenshotDir` config if you prefer a separate folder. When the active model route declares image input, the screenshot is also stored as a DSH attachment and included in the tool result as an image block so the model can see it. If the route does not declare image input, or no attachment service is mounted, the tool still succeeds and returns the PNG path and metadata.

Viewport screenshots are normalized so **one PNG pixel equals one CSS pixel** (independent of the display scale factor), which means the `x`/`y` coordinates used by `click` match the screenshot. Full-page screenshots can be very large; they are capped at 16000 CSS px per side and 40 million CSS pixels and may be scaled further, so prefer selectors for clicking on those pages. Element screenshots are for inspection, not coordinate clicking.

## Requirements

- DeepSeek Harness `^0.4.0-rc.1` (tested with DSH `0.4.0-rc.1`).
- Node.js 22+ (DSH Desktop bundles a compatible runtime).
- The Electron runtime installed in this plugin's `node_modules`. The package pins `electron@45.8.2`.
- A desktop session with a display; Electron is a real GUI window. `showWindow: false` can hide it, but it still needs a desktop session.

Developed and verified on Windows x64 with DSH Desktop. The code uses cross-platform Node/Electron APIs, but macOS and Linux are not tested.

## Install as a local DSH bundle

1. Install JavaScript dependencies in this directory:

   ```powershell
   cd C:\path\to\dsh-electron-browser
   npm install
   ```

2. Download the Electron binary once (Electron 45 downloads lazily the first time `require('electron')` runs; pre-downloading keeps the first browser action fast):

   ```powershell
   npx install-electron
   ```

   If GitHub downloads are slow, use a mirror:

   ```powershell
   $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
   npx install-electron
   ```

   Verify the runtime exists:

   ```powershell
   Get-Content .\node_modules\electron\path.txt
   Test-Path .\node_modules\electron\dist\electron.exe
   ```

3. Install this directory as a local bundle in DSH: open **Plugins → Add plugin**, choose this directory, or ask the agent to install it with the plugin manager target `C:\path\to\dsh-electron-browser`.

   The bundle is linked to this directory. After changing files or dependencies, trigger a profile recomposition (toggle the plugin off and on, or restart DSH). A new session (or the next model step after a successful install) sees the two new tools. Plugin Manager displays the title and description from `locale/*.json` and the icon from `icon.svg`.

If Electron is installed somewhere else, set the `electronPath` plugin config or the `DSH_ELECTRON_PATH` environment variable to an Electron executable.

## Optional configuration

The plugin reads optional values from its profile patch row. Defaults work without any configuration. There is no custom Settings page or config schema; edit the row in the profile patch to change these values. Known keys are type-checked when the plugin activates, and unknown keys are refused rather than silently ignored.

```yaml
- id: electron-browser
  name: dsh-electron-browser
  config:
    electronPath: 'C:\path\to\electron.exe'
    screenshotDir: 'C:\Users\you\Pictures\dsh-electron'
    showWindow: true
```

| Field | Default | Meaning |
|---|---|---|
| `electronPath` | This config, then `DSH_ELECTRON_PATH`, then the installed `electron` package | Absolute path to an Electron executable, or a directory containing it. |
| `screenshotDir` | User's Downloads folder (Windows known-folder location; `~/Downloads` on macOS/Linux) | Directory for saved PNG screenshots. Relative paths resolve against the DSH process working directory. |
| `showWindow` | `true` | Set `false` to create a hidden window. Hidden windows still run pages and can be screenshotted. |

## Behavior and limitations

- **One shared window.** All agents and sessions in this DSH profile share the single Electron window. Opening a URL replaces the current page. The window is closed when the plugin unloads or DSH exits; it is relaunched on demand.
- **Fresh disposable profile per launch.** Cookies, localStorage, and logins live in a temporary Electron profile that is removed when the window closes. A login works for the lifetime of one window, not across restarts.
- **Popups stay in the window.** `target="_blank"` links and `window.open` navigations load in the same tracked window instead of creating untracked windows.
- **Dialogs are auto-accepted.** `alert`, `confirm`, and `prompt` dialogs are accepted automatically so they do not block automation. A dialog raised while an action runs is reported in that action's result; `status` also reports the latest dialog. Dialogs raised asynchronously between actions are accepted immediately and are visible through `status`. Do not rely on a confirmation staying open for the user to answer.
- **Downloads and permissions are blocked.** File downloads are cancelled. Camera, microphone, geolocation, notifications, clipboard, and other permission requests are denied. Sites that depend on them may not work fully. File uploads are not supported.
- **Top document only.** `snapshot` and selectors see the top document's light DOM. They do not enumerate iframe content, shadow DOM, or closed shadow roots. `evaluate` runs in the top-level page context; same-origin iframes can be reached through it, cross-origin frames cannot. Canvas, PDF viewers, and cross-origin widgets may need a screenshot instead.
- **`fill` is for text-like controls.** Checkboxes, radios, range/color inputs, and file inputs need `click`/`press` or `evaluate`. Setting a value dispatches native `input` and `change` events; most controlled frameworks pick it up, but exotic editors may need `type`.
- **Screenshot storage.** Screenshot files are left directly in the user's Downloads folder by default, so reported paths stay usable; set `screenshotDir` if you prefer a dedicated folder. Each file is named `electron-screenshot-<timestamp>-<random>.png`. DSH attachments are managed by DSH. The temporary Electron profile is cleaned up on close. A forcefully killed Host can leave an orphan profile directory under the OS temp directory.
- **Security.** Only use this in a profile you trust. The browser can reach local and remote URLs; the model can run JavaScript in pages (with the page's privileges, not Node's) and interact with anything it can navigate to. Page content is untrusted and must not be treated as instructions. Electron runs with `contextIsolation`, sandbox, and no Node integration. The DevTools endpoint is bound to an ephemeral loopback port and is closed with the window. Navigations to non-web protocols such as `mailto:`, `tel:`, and custom app schemes are blocked so clicks cannot invoke OS handlers.
- **No persistence API.** Tabs, bookmarks, downloads, history, and a visible address bar are not implemented. This is a single automation window, not a replacement desktop browser.

## Architecture

```
index.js                    DSH plugin entry + tool definitions (no DSH runtime imports besides ctx)
lib/browser-session.js      Electron process lifecycle, CDP actions, screenshots
lib/cdp-client.js           Minimal Chrome DevTools Protocol WebSocket client
lib/page-scripts.js         Self-contained functions evaluated inside the page
lib/keys.js                 Keyboard combo parsing for CDP
lib/url.js                  URL normalization and allowed schemes
lib/downloads-dir.js        Cross-platform default Downloads folder resolution
lib/format.js               Text formatting for tool results
electron-app/main.cjs       Minimal Electron shell: one BrowserWindow, loopback CDP, permissions/download policy
test/                       Unit tests and optional Electron end-to-end test
```

The Host spawns Electron with an ephemeral loopback DevTools port, reads the endpoint from Electron's stderr, connects to the single page target over WebSocket, and drives it with CDP (`Page`, `Runtime`, `Input`). Screenshots use `Page.captureScreenshot`; image return uses DSH's attachment service (`ctx.attachments.saveImage`) through an image block. No Playwright/Puppeteer dependency is needed.

## Development

```powershell
npm test          # unit tests (Electron end-to-end test is skipped)
npm run test:e2e  # launches a hidden Electron window and exercises the real browser
```

`npm test` runs 23 unit tests and reports the end-to-end test as skipped. Unit tests include default Downloads-folder resolution for Windows/macOS/Linux inputs. `npm run test:e2e` launches a hidden Electron window against a local HTTP fixture and covers launch, navigation, snapshots, form filling, click/press/type, keyboard shortcuts, hover, checkboxes, alert handling, structural selectors, off-screen scrolling, expression/statement/await evaluation, viewport/full-page/element screenshots, history controls, `target=_blank`, lazy relaunch, and navigation errors. It takes roughly 1–2 minutes.

## Verification status

- **Verified in DSH Desktop `0.4.0-rc.1` on Windows x64:** local bundle installation applied without restart; `electron_browser` and `electron_browser_screenshot` appeared in the live tool list; installing and launching Electron from the DSH Host succeeded; a local demo page and `https://example.com` loaded; snapshot/fill/select/click/double-click/evaluate returned expected results; viewport and full-page screenshots returned as viewable image blocks in the chat; closing the window and checking `status` worked. With the default configuration, a screenshot was saved directly in the user's Downloads folder (for example `C:\Users\<you>\Downloads\electron-screenshot-<timestamp>-<random>.png`), and the returned path was verified on disk.
- **Not visually verified:** the **Plugins** page row/card and detail page for this bundle (icon, localized title/description, and localized detail image). The local DSH Web GUI requires a connection token, so this was not opened. The installed metadata files, icon, and localized detail documents (`docs/DETAIL.md`, `docs/DETAIL.zh.md`, `docs/demo.png`) were inspected directly, and the bundle appears enabled in the live plugin inventory.

If you want a quick self-check after install, open this plugin's local `test/fixtures/demo.html` with `electron_browser {"action":"open","url":"file:///C:/path/to/dsh-electron-browser/test/fixtures/demo.html"}` (adjust the path), then run `electron_browser_screenshot {}`.

## Troubleshooting

- **"Electron runtime is not available"** — run `npm install` in this directory and then `npx install-electron` (or set `electronPath` / `DSH_ELECTRON_PATH`).
- **Electron download is slow or fails** — set `ELECTRON_MIRROR` as shown above and run `npx install-electron` again.
- **"Electron exited before its browser was ready"** — run Electron manually to see its stderr:
  `.\node_modules\electron\dist\electron.exe .\electron-app\main.cjs` (clear `ELECTRON_RUN_AS_NODE` first if it is set in your shell).
- **The first browser action is slow** — that is the Electron launch (and possibly the first-time binary download if you skipped `npx install-electron`). Later actions reuse the running window.
- **The window was closed by the user** — the next browser action automatically launches a new window with a fresh profile.

## License

MIT
