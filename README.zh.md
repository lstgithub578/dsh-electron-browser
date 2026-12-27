# DeepSeek Harness 的 Electron 浏览器插件

一个本地 DeepSeek Harness（DSH）插件：让 AI 唤起真实的 **Electron（Chromium）** 窗口并控制网页，包括打开与导航、读取可交互元素和页面文本、点击、填写表单、按键、滚动、执行页面 JavaScript，以及截取屏幕截图并直接附在对话中供模型查看。

[English](README.md)

## 演示截图

下图是在 DSH 中通过真实 Electron 窗口调用 `electron_browser_screenshot` 截取的：截取前已对本地演示页（`test/fixtures/demo.html`）执行了 `snapshot`、`fill` 和 `click`。

![Electron 浏览器窗口中的演示页](docs/demo.png)

同一张图片也用作本地化插件详情预览：`docs/DETAIL.md` 与 `docs/DETAIL.zh.md` 各自只包含这一张功能图片。

## 提供的工具

| 工具 | 作用 |
|---|---|
| `electron_browser` | 通过 `action` 执行浏览器操作。 |
| `electron_browser_screenshot` | 截取 PNG，并作为图片块返回给模型查看。 |

浏览器会在第一次需要它的操作时自动启动。`status` 可查看是否正在运行，`close` 可关闭窗口。

### `electron_browser` 的 action

| action | 说明 |
|---|---|
| `open` | 启动或复用 Electron，并打开 `url`（省略时打开 `about:blank`）。 |
| `goto` | 在当前窗口加载 `url`。 |
| `back` / `forward` / `reload` | 后退、前进、刷新。 |
| `snapshot` | 返回可见的交互元素及其唯一 CSS 选择器、标题结构、页面文本和视口信息。建议先调用它发现选择器。 |
| `click` | 按 `selector` 点击，或按视口 CSS 像素坐标 `x`/`y` 点击。支持 `button`、`click_count`（1–3）和 `modifiers`。 |
| `hover` | 把鼠标移到 `selector` 或 `x`/`y`。 |
| `fill` | 填写文本类 `<input>`、`<textarea>`、`<select>` 或 `contenteditable` 元素；空字符串可清空文本框。 |
| `type` | 在当前焦点元素处插入文本（适合需要真实输入事件的编辑器）。 |
| `press` | 按键或组合键：`Enter`、`Tab`、`Escape`、`ArrowDown`、`F5`、`a`、`Control+A`、`Shift+Tab` 等。 |
| `scroll` | 按 `direction`/`amount` 滚动窗口，或把 `selector` 滚动到视野内。 |
| `wait` | 等待 `ms` 毫秒、等待某个可见 `selector`，或等待页面文本包含 `text`。 |
| `evaluate` | 在页面中执行 JavaScript：可写单个表达式，也可写带 `return` 的语句体；支持顶层 `await`。 |
| `get_text` | 读取整个页面或指定 `selector` 的可见文本。 |
| `status` | 查看窗口是否运行、当前 URL/标题，以及最近一次自动处理的对话框。 |
| `close` | 关闭 Electron 窗口；下一次浏览器操作会自动重新启动。 |

### 典型流程

1. `electron_browser { "action": "open", "url": "https://example.com" }`
2. `electron_browser { "action": "snapshot" }` → 找到 `#login`、`#email`、`button[type=submit]` 等选择器。
3. `electron_browser { "action": "fill", "selector": "#email", "text": "me@example.com" }`
4. `electron_browser { "action": "click", "selector": "button[type=submit]" }`
5. `electron_browser_screenshot {}` → 查看结果。
6. 完成后 `electron_browser { "action": "close" }`。

截图默认直接保存为用户下载目录下的 PNG 文件（Windows 读取系统“下载”已知文件夹的位置，macOS/Linux 为 `~/Downloads`），并在结果中返回路径。如果希望单独存放，可配置 `screenshotDir`。当前模型路由声明支持图片输入时，截图还会通过 DSH 附件服务保存，并作为 image 块附在工具结果里让模型直接看到；如果模型不支持图片输入或没有附件服务，工具仍会成功，并只返回 PNG 路径与尺寸信息。

视口截图会归一化到 **1 个 PNG 像素 = 1 个 CSS 像素**（不受系统缩放比例影响），因此 `click` 的 `x`/`y` 坐标与截图一致。整页截图可能非常大，单边最多 16000 CSS 像素、最多 4000 万 CSS 像素，超出时会进一步缩小；对整页截图请优先用选择器点击。元素截图只用于查看，不用于坐标点击。

## 环境要求

- DeepSeek Harness `^0.4.0-rc.1`（已在 DSH `0.4.0-rc.1` 上验证）。
- Node.js 22+（DSH Desktop 自带兼容运行时）。
- 插件的 `node_modules` 中已安装 Electron 运行时；本插件固定使用 `electron@45.8.2`。
- 需要桌面会话与显示环境。Electron 是真实的图形窗口；`showWindow: false` 可以隐藏窗口，但仍需要桌面会话。

已在 Windows x64 + DSH Desktop 上开发并验证。代码使用跨平台的 Node/Electron API，但 macOS 与 Linux 尚未测试。

## 作为本地 DSH bundle 安装

1. 在本目录安装依赖：

   ```powershell
   cd C:\path\to\dsh-electron-browser
   npm install
   ```

2. 下载一次 Electron 二进制。Electron 45 会在第一次 `require('electron')` 时懒下载；提前下载能让第一次浏览器操作更快：

   ```powershell
   npx install-electron
   ```

   如果 GitHub 下载缓慢，可以使用镜像：

   ```powershell
   $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
   npx install-electron
   ```

   验证运行时是否存在：

   ```powershell
   Get-Content .\node_modules\electron\path.txt
   Test-Path .\node_modules\electron\dist\electron.exe
   ```

3. 在 DSH 中把本目录安装为本地 bundle：打开 **Plugins → Add plugin** 并选择本目录，或让 AI 用插件管理器安装目标 `C:\path\to\dsh-electron-browser`。

   本地 bundle 是链接到本目录的；修改文件或依赖后，需要一次配置重载（例如把插件关闭再启用，或重启 DSH）。安装成功后，新会话（或当前会话的下一个模型步骤）即可看到这两个工具。插件管理器会读取 `locale/*.json` 中的标题、描述以及 `icon.svg` 图标。

如果 Electron 安装在别处，可把 `electronPath` 插件配置或 `DSH_ELECTRON_PATH` 环境变量指向 Electron 可执行文件。

## 可选配置

插件从 profile patch 的配置行读取可选值。不配置也能使用默认值。插件没有独立的设置页或 config schema；如需修改这些值，请编辑 profile patch 中对应的行。已声明的配置键会在插件激活时做类型检查，未知键会被拒绝，而不是被静默忽略。

```yaml
- id: electron-browser
  name: dsh-electron-browser
  config:
    electronPath: 'C:\path\to\electron.exe'
    screenshotDir: 'C:\Users\you\Pictures\dsh-electron'
    showWindow: true
```

| 字段 | 默认值 | 说明 |
|---|---|---|
| `electronPath` | 依次为：本配置、`DSH_ELECTRON_PATH`、已安装的 `electron` 包 | Electron 可执行文件的绝对路径，或包含它的目录。 |
| `screenshotDir` | 用户下载目录（Windows 读取“下载”已知文件夹；macOS/Linux 为 `~/Downloads`） | 截图 PNG 保存目录。相对路径按 DSH 进程工作目录解析。 |
| `showWindow` | `true` | 设为 `false` 时创建隐藏窗口；隐藏窗口仍能打开页面和截图。 |

## 行为与限制

- **单个共享窗口。** 同一 DSH profile 内的所有 agent 与会话共享这个 Electron 窗口。打开新 URL 会替换当前页面。插件卸载或 DSH 退出时窗口关闭；之后按需重新启动。
- **每次启动使用全新的临时 profile。** Cookie、localStorage 和登录态放在临时 Electron profile 中，窗口关闭时删除。一次窗口存活期间可以登录，但重启后不会保留。
- **弹窗留在同一窗口。** `target="_blank"` 链接与 `window.open` 导航会在当前被跟踪的窗口中打开，不会产生无法跟踪的新窗口。
- **对话框自动接受。** `alert`、`confirm`、`prompt` 会被自动接受，避免阻塞自动化。操作执行期间弹出的对话框会写进该操作的结果；`status` 也会报告最近一次对话框。两次操作之间异步弹出的对话框会立即被接受，可在 `status` 中查看。不要指望确认框会停下来等待用户回答。
- **下载与权限被阻止。** 文件下载会被取消；摄像头、麦克风、定位、通知、剪贴板等权限请求会被拒绝。依赖这些能力的站点可能无法完整工作。不支持文件上传。
- **仅顶层文档。** `snapshot` 与选择器只能看到顶层文档的 light DOM，无法枚举 iframe、shadow DOM 或 closed shadow root。`evaluate` 运行在顶层页面上下文，可通过它访问同源 iframe，但无法访问跨域 iframe。Canvas、PDF 查看器和跨域组件可能需要截图查看。
- **`fill` 面向文本类控件。** 复选框、单选框、range/color 输入与文件输入需要用 `click`/`press` 或 `evaluate`。设置值时会派发原生 `input` 与 `change` 事件，大多数受控框架能识别，但少数特殊编辑器可能需要 `type`。
- **截图存储。** 截图文件默认直接保留在用户下载目录中，保证返回的路径可用；如果希望单独存放，可配置 `screenshotDir`。文件名为 `electron-screenshot-<时间戳>-<随机串>.png`。DSH 附件由 DSH 管理。临时 Electron profile 会在关闭时清理；如果 DSH Host 被强制终止，操作系统临时目录中可能留下孤立的 profile 目录。
- **安全。** 请只在信任的 profile 中启用。浏览器可以访问本地与远程 URL，模型可以在页面中执行 JavaScript（页面权限，不能访问 Node）并操作它能导航到的任何内容。页面内容属于不可信数据，不应被当作指令。Electron 使用 `contextIsolation`、sandbox，并关闭 Node 集成。DevTools 端点只绑定随机 loopback 端口，随窗口关闭。`mailto:`、`tel:` 以及自定义协议等非网页协议导航会被阻止，避免点击触发操作系统处理程序。
- **不含持久化浏览器功能。** 没有标签页、书签、下载、历史记录或地址栏。这是一个单窗口自动化浏览器，不是完整的桌面浏览器替代品。

## 架构

```
index.js                    DSH 插件入口与工具定义
lib/browser-session.js      Electron 进程生命周期、CDP 操作、截图
lib/cdp-client.js           最小化的 Chrome DevTools Protocol WebSocket 客户端
lib/page-scripts.js         在页面内执行的、自包含的纯函数
lib/keys.js                 供 CDP 使用的键盘组合解析
lib/url.js                  URL 规范化与允许的协议
lib/downloads-dir.js        跨平台的默认下载目录解析
lib/format.js               工具结果的文本格式化
electron-app/main.cjs       极简 Electron 外壳：单 BrowserWindow、loopback CDP、权限与下载策略
test/                       单元测试与可选的 Electron 端到端测试
```

Host 以随机 loopback DevTools 端口启动 Electron，从 stderr 读取端点，连接唯一页面 target 的 WebSocket，然后通过 CDP（`Page`、`Runtime`、`Input`）驱动页面。截图使用 `Page.captureScreenshot`；图片回传使用 DSH 的附件服务（`ctx.attachments.saveImage`）与 image 内容块。不需要 Playwright/Puppeteer 依赖。

## 开发与测试

```powershell
npm test          # 单元测试（跳过 Electron 端到端测试）
npm run test:e2e  # 启动隐藏的 Electron 窗口并测试真实浏览器
```

`npm test` 会运行 23 个单元测试，并把端到端测试标记为跳过；其中包括 Windows/macOS/Linux 默认下载目录解析测试。`npm run test:e2e` 针对本地 HTTP 测试页启动隐藏的 Electron 窗口，覆盖启动、导航、快照、表单填写、点击/按键/输入、键盘快捷键、hover、复选框、alert 处理、结构选择器、离屏滚动、表达式/语句/await 形式的 evaluate、视口/整页/元素截图、历史记录、`target=_blank`、关闭后重新启动以及导航错误。通常需要 1–2 分钟。

## 验证状态

- **已在 Windows x64 的 DSH Desktop `0.4.0-rc.1` 上验证：** 本地 bundle 安装立即生效（无需重启）；`electron_browser` 与 `electron_browser_screenshot` 出现在实时工具列表中；通过 DSH Host 成功启动 Electron 窗口；本地演示页与 `https://example.com` 均可加载；快照、填写、下拉选择、点击、双击、evaluate 返回了预期结果；视口截图与整页截图均作为可查看的图片块回到对话；关闭窗口后 `status` 报告未运行。在默认配置下，截图实际直接保存到了用户下载目录（例如 `C:\Users\<you>\Downloads\electron-screenshot-<timestamp>-<random>.png`），并已确认返回路径在磁盘上存在。
- **未做视觉验证：** **Plugins** 页面中本 bundle 的卡片/行与详情页（图标、本地化标题与描述、本地化详情图片）没有实际打开查看。本地 DSH Web GUI 需要连接令牌，因此未访问；已直接检查安装后的元数据文件、图标以及本地化详情文档（`docs/DETAIL.md`、`docs/DETAIL.zh.md`、`docs/demo.png`），并在实时插件清单中确认 bundle 已启用。

安装后如果想快速自检，可以用 `electron_browser {"action":"open","url":"file:///C:/path/to/dsh-electron-browser/test/fixtures/demo.html"}` 打开本插件自带的 `test/fixtures/demo.html`（请替换为实际路径），随后运行 `electron_browser_screenshot {}`。

## 常见问题

- **提示 “Electron runtime is not available”** —— 在本目录运行 `npm install`，再运行 `npx install-electron`（或设置 `electronPath` / `DSH_ELECTRON_PATH`）。
- **Electron 下载慢或失败** —— 按上文设置 `ELECTRON_MIRROR`，然后重新运行 `npx install-electron`。
- **提示 “Electron exited before its browser was ready”** —— 可以手动启动 Electron 查看 stderr：
  `.\node_modules\electron\dist\electron.exe .\electron-app\main.cjs`（如果 shell 设置了 `ELECTRON_RUN_AS_NODE`，请先清除）。
- **第一次浏览器操作比较慢** —— 这是 Electron 启动（如果跳过 `npx install-electron`，还可能包含首次二进制下载）；之后的操作会复用窗口。
- **窗口被用户关掉** —— 下一次浏览器操作会自动启动一个使用全新 profile 的新窗口。

## 许可证

MIT
