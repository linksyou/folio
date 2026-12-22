# Folio

在 Chrome / Edge 里读双语网页、翻译本地文件，或跟着视频看字幕。翻译服务可选 ChatGPT 登录或 OpenAI Chat Completions 兼容 API。

先显示正在读的内容。弹窗里可以直接翻译正文、切换双语、打开文件或开启视频字幕。更改显示方式沿用已有译文。

[这版的改动和验证](docs/READING.md) · [速度实测](docs/SPEED.md) · [逐句对读](docs/TRANSLATION-QUALITY.md) · [10 个开源参考项目](docs/REFERENCES.md)

## 安装

需要 **macOS 或 Linux、Chrome 或 Edge、Node.js 22.12 及以上版本**。目前通过开发者模式加载，尚未上架扩展商店。

拿到带有 `dist/extension` 的压缩包后，可以按[试用说明](docs/TRY.md)直接加载。源码目录可用 `npm run package:local` 生成同样的试用包。此版加入术语与字幕支持，升级时请同时更新扩展和本地辅助程序。

```bash
git clone https://github.com/linksyou/folio.git
cd folio
npm ci
npm run check
npm run install:host -- --browser chrome
```

然后在浏览器中完成加载：

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择项目中的 **`dist/extension`** 文件夹，不是项目根目录或 `dist`。如果已从该目录加载 Folio，点击「重新加载」即可。
3. 打开 Folio 设置，确认页面显示「本地程序已连接」。若显示未连接，检查 Host 安装命令是否成功、浏览器参数是否正确，再点击「重新检测」。

Edge 用户将安装命令末尾的 `chrome` 改为 `edge`，并在 `edge://extensions` 中加载。两个浏览器都使用时，改为 `all`。

本地辅助程序由浏览器自动启动，日常使用不用开着终端。请保留项目文件夹和 Node.js，浏览器需要读取扩展目录。

如需代理，本地辅助程序支持 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`（小写优先）。macOS 浏览器启动的辅助程序通常不继承终端环境变量；未设置 HTTP/HTTPS 代理变量时，会读取系统中启用的静态 HTTP/HTTPS 代理及绕过规则。修改代理设置后，请在扩展管理页重新加载 Folio。系统 PAC 自动代理和仅 SOCKS 配置暂不自动读取；可改用静态 HTTP/HTTPS 代理。HTTPS 证书校验始终保留。

也可以把下面这段话交给具备终端和浏览器操作能力的 Agent：

> 请阅读 https://github.com/linksyou/folio 仓库中的 README.md 和 AGENTS.md，检查本机环境，帮我安装 Folio，并完成需要在浏览器中完成的操作。

Agent 应继续完成扩展加载和本地程序连接检查。若工具无法操作扩展管理页或系统文件选择器，应说明限制，并给出需要接手的具体步骤和扩展目录的绝对路径。ChatGPT 登录或 API Key 填写由你在设置页亲自完成；安装与连接检查不代表已经验证实际翻译。

## 使用

1. 打开扩展设置，选择 ChatGPT 并完成登录，或填写自定义 API 地址、模型和 API Key。ChatGPT 的可用性、模型和额度取决于账号与服务；自定义 API 地址应类似 `https://example.com/v1`，无需添加 `/chat/completions`。
2. 打开网页，点击扩展中的「翻译正文」。也可使用网页悬浮图标或快捷键 `Alt+A`；`Alt+R` 恢复原文。
3. 想自动翻译当前网站，可开启「此网站自动翻译」并授权。语言、显示模式、颜色和缓存可在设置中调整。

### 网页

在「更多」里查看本页最近一次翻译的首段和首屏时间，或下载诊断记录。首段可能是标题。GitHub、Hacker News、MDN、Stack Overflow 等网站会优先寻找文章、讨论和标题等区域，网页结构不匹配时会使用通用规则。

翻译时，网页悬浮图标旁会显示段落进度。部分或全部失败时，页面会显示原因和重试入口；关闭面板后仍保留失败标记。重试复用仍有效的成功译文，只请求未完成内容。登录、配置或本地程序连接需要处理时，可直接进入设置，再回到页面继续。弹窗使用相同状态与主操作。

「停止翻译」保留已完成译文，并停止当前页的后续翻译；「恢复原文」清除译文和页面反馈。需要忽略缓存、重新生成全部正文时，在「更多操作」（弹窗中为「更多」）选择「全部重新翻译」。

Folio 遵守网页的 `translate="no"` 和 `.notranslate` 标记；`translate="yes"` 或空属性可重新启用继承了 `translate="no"` 的子区域，`.notranslate` 区域始终跳过。正文中的行内代码、按键、示例代码和 MathML/`role="math"` 公式文字由本地保留，用占位符参与翻译，避免模型改写；原始节点和样式保持在原文中。若模型丢失或重复占位符，该段会标为失败，可重试。单独的网址与邮箱不发送翻译。

Wikipedia 的辅助 MathML 与相邻 MathJax 公式（含懒渲染占位节点）会作为同一个保护片段，使行内公式前后的句子保持完整。译文中的公式沿用纯文本恢复，原文保留数学排版；独立公式仍分隔前后正文。具体支持结构与验证边界见 [行内公式适配](docs/INLINE-MATH.md)。

多个标签页的请求排队时，当前可见正文优先于预读和后台段落，后台请求也会定期得到执行机会。较长的已有段落只修改文字时会局部更新；页面结构、可见性或正文区域变化时仍重新检查全文。编辑未启用翻译服务的配置不会中断当前翻译或使已有缓存失效。

### 文件

点击「翻译文件」并选择或拖入一份文件。在本机预览后再开始翻译。支持停止、继续、补译未完成段落、修改译文和下载。移到译文旁，点铅笔图标可以修改或还原初译。修改只在当前页面生效，关闭前请下载。

| 选中的文件 | 下载内容 |
| --- | --- |
| TXT、Markdown | 双语或仅译文。Markdown 保留原始链接、代码和受保护的公式。 |
| Word 文档（.docx）、EPUB、带文字层的 PDF | 按阅读顺序提取文字，导出 TXT。复杂分栏、脚注、图表与版面可能丢失。 |
| SRT、WebVTT（.vtt） | 原格式字幕。保留原始时间行、序号和样式。可以配本地视频，点时间跳转，修改后同步到播放器。 |

文件上限 32 MB，最多 200 万个 UTF-16 代码单元、12,000 个段落或字幕条目，PDF 最多 500 页。文本文件支持 UTF-8 及带 BOM 的 UTF-16，下载为 UTF-8。扫描件需要自行识别文字，加密文件须先解锁。解析细节见[支持范围](docs/READING.md)。

### 视频

打开视频所在的网页，开启「翻译视频字幕」。若提示等待字幕，请先在播放器里打开字幕。支持顶层页面可读的 HTML5 字幕轨，也能读取部分播放器已经显示的字幕。原生轨道会预译未来 12 秒内最多 4 条。跳转后只显示当前位置的译文。关闭开关或离开页面会停止翻译。

没有字幕时可以在「翻译文件」里打开 SRT 或 VTT，选择「配视频」。目前没有语音识别、画面文字识别、跨域 iframe 或封闭 Shadow DOM 读取能力。

### 术语和隐私

在「设置 → 语言与术语」里每行填写一对词，例如 `pull request = 拉取请求`。区分大小写，最多 100 组。只有匹配的条目随可译文字发给服务，模型仍可能没有按术语翻译。修改术语后开始新翻译，即可使用新的配置。

翻译会使用你选择的模型服务，可能产生用量。凭证保存在本机，项目不提供中转服务器。完整网页译文可以缓存在浏览器中，可在设置中关闭或清除。文件与字幕不写入网页翻译缓存。预览文件与修改译文不调用模型。本地文件包、音视频和字幕时间轴留在浏览器，翻译时发出的是可译文字。第三方服务的数据保留方式由该服务决定。

## 更新与卸载

更新时在项目目录运行：

```bash
git pull --ff-only
npm ci
npm run check
npm run install:host -- --browser chrome
```

然后在扩展管理页点击「重新加载」，刷新已打开的网页和设置页。Edge 用户同样替换浏览器参数。

卸载时先从浏览器移除扩展，再运行 `npm run uninstall:host -- --browser chrome`。卸载辅助程序会保留 `~/.local/share/folio/data/` 中的账号和设置。

## 源码

`src/extension/` 是浏览器扩展，`src/host/` 是本地辅助程序，`src/shared/` 是共享协议，`scripts/` 包含构建和安装脚本。依赖由 `package.json` 和 `package-lock.json` 管理，通过 `npm ci` 安装。

Agent 安装与维护说明见 [AGENTS.md](AGENTS.md)。代码采用 [MIT License](LICENSE)。

`npm run check` 进行类型检查和构建。`npm test` 跑自动化回归。`npm run test:browser` 在隔离浏览器中检查正文、流式显示、取消和缓存。首次运行浏览器测试可先执行 `npx playwright install chromium webkit`。

`npm run test:reading` 验证扩展弹窗、设置、文件导入导出、编辑、视频播放与跳转。`npm run test:layout` 在 WebKit 中用本地替身检查排版，不涉及 Safari 扩展安装。两者都不需要账号。`npm run test:sites` 会访问选定的公开网页，仅检查正文提取。

`npm run test:installed` 在临时浏览器目录注册独立的本地程序，检查真实工具栏弹窗尺寸、模型设置和翻译回填，默认使用本机模拟服务。`npm run test:local-model` 和 `npm run benchmark:quality` 需要自行指定本机回环地址，使用自写样例和临时配置。复测步骤见[速度实测](docs/SPEED.md)和[逐句对读](docs/TRANSLATION-QUALITY.md)。

`npm run test:native` 验证构建后的 Host、Native Messaging 编解码与本机模拟 HTTP/SSE 服务，不修改日常浏览器配置。阅读质量、调度与缓存改动的验证记录见 [阅读质量迭代](docs/READING-QUALITY.md)。

`npm run test:recovery` 在隔离 Chromium 中加载扩展，验证失败反馈、重试、停止与恢复。使用模拟 Native 端口和专用测试站点授权，不读取真实账号。交互与验证边界见 [失败反馈与恢复](docs/FAILURE-RECOVERY.md)。

速度基线与诊断汇总见 [性能验证说明](docs/PERFORMANCE.md)：`npm run benchmark:status` 测隔离状态查询，`npm run benchmark:browser` 测固定页面的首段、首屏、滚动和整页耗时。P0 的修改与本机验证结果见 [P0 验证记录](docs/P0-VALIDATION.md)。
