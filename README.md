# Folio

网页、文件和视频字幕的双语阅读扩展。可用本机免密模型、OpenAI 兼容 API，或登录 ChatGPT。支持 Chrome 和 Edge。

**[下载 Folio 0.4.6 · 阅读模式切换](https://github.com/linksyou/folio/releases/download/v0.4.6/Folio-0.4.6.zip)**　[版本说明](https://github.com/linksyou/folio/releases/tag/v0.4.6) · [安装与更新](docs/TRY.md) · [隐私与格式](docs/READING.md)

在「设置 → 模型」里，从上往下选服务、模型和翻译语言。改动后点「保存」，需要实际调用模型检查连接时再点「保存并测试」。

双语译文默认用靛色，深色时换成浅靛色。升级会保留你选过的网页字色。

文件默认上下双语阅读。校对时点查找旁的分栏图标，左边看原文，右边改译文。再点一次就回到上下。切换时保留当前段和正在编辑的文字，无需重新翻译。

0.4.6 修复了弹窗和文件阅读器中选中底色偏左的问题。用键盘切换时，焦点框与当前选项对齐。用鼠标点击或轻触时，只显示选中底色。

网页和文件支持[自动补译](docs/FAILURE-RECOVERY.md)。短暂断网后，Folio 会在后台重试，阅读时不再显示失败段数或逐段重试按钮。点停止可以取消等待，已经译好的内容会保留。

在 YouTube 观看页打开[字幕](docs/READING.md#字幕)，关闭弹窗后可以继续看。若 YouTube 自动选了中文，点「选原文」切回视频原声语言。没有可读的字幕轨时，Folio 会尝试读取公开视频文稿。也可以载入自己的 SRT 或 VTT 字幕。

## 安装

下载上方的 `Folio-0.4.6.zip`，完整解压到准备长期保留的目录。在 Chrome 或 Edge 的扩展管理页打开开发者模式，选择「加载已解压的扩展程序」，指向解压后的 `dist/extension`。

已有旧版时，先保存校对稿，再[按原路径升级](docs/TRY.md#升级切回与卸载)。如果使用辅助程序，请一同更新。

在源码目录构建时，使用 Node.js 22.12 及以上版本。构建后按上方方法加载。

```bash
npm ci
npm run check
```

在设置页选择一种连接。

- **本机直连**适合已在这台电脑上运行、无需密钥的 OpenAI 兼容模型。填端口和模型 ID，授权访问 127.0.0.1。
- **辅助程序**支持 ChatGPT 登录和自定义 API。在 macOS 或 Linux 上安装。使用下载包时，在解压目录运行 `node scripts/install-host.mjs --browser chrome`。使用源码时运行下方命令。使用 Edge 时把命令里的 `chrome` 换成 `edge`。

```bash
npm run install:host -- --browser chrome
```

翻译会把选中的文字、命中术语、标题与必要的上下文发给你选定的模型，可能产生费用。私密内容请先确认服务的数据处理方式。详见[数据与权限](docs/READING.md)。

## 阅读

| 想做什么 | 操作 |
|---|---|
| 翻译网页 | 点「翻译此页」。翻译中可停止，完成后点域名可停止续译。 |
| 只看译文 | 在弹窗切换「仅译文」。改样式或字号会沿用已有译文。 |
| 换网页译文字色 | 在「设置 → 阅读 → 译文字色」选色，第一颗是靛色。只换字色会保留字号、行距和标记。 |
| 清除网页译文 | 在「设置 → 网站」按站清除，或清除全部缓存。网站规则可以单独移除。 |
| 常读某网站 | 点弹窗底部的本站规则。开启自动翻译需单独授权。 |
| 查一句话 | 开启「划词」。点「译」翻选中的词。双向箭头可[改选整句](docs/WORD.md)。悬停时按 Alt + T（Mac 为 ⌥ T）。 |
| 翻译文件 | 点「文件」或在阅读器中拖入文件。先预览，再决定是否翻译。 |
| 阅读和校对 | 窗口宽度至少 921 像素时可分栏。点译文旁的笔就地改字，按 ⌘ / Ctrl + Enter 保存。 |
| 统一译名 | 点文件名里的「替换译文」，可先看上下文再改一处或全部。 |
| 看字幕 | 在视频页开启「字幕」。本地视频可搭配字幕文件播放，在画面下方调整字幕样式。 |

PDF、Word、EPUB、TXT、Markdown、SRT、VTT 的保留方式和导出格式见[支持范围](docs/READING.md)。扫描件和没有字幕的音频需要先做 OCR 或语音识别。

## 更新与卸载

源码安装在原分支更新。使用辅助程序时一并执行最后一行。

```bash
git pull --ff-only
npm ci
npm run check
npm run install:host -- --browser chrome
```

然后在扩展管理页点击「重新加载」，刷新已打开的网页和设置页。Edge 用户同样替换浏览器参数。

卸载时先从浏览器移除扩展，再运行 `npm run uninstall:host -- --browser chrome`。卸载辅助程序会保留 `~/.local/share/folio/data/` 中的账号和设置。

从压缩包安装和切回旧版的步骤见[安装说明](docs/TRY.md)。要交给本机助手安装，请先让它阅读 [AGENTS.md](AGENTS.md)。在设置页亲自完成登录和填写密钥。

## 开发

```bash
npm run check
npm test
npm run test:browser
npm run test:reading
npm run test:recovery
npm run test:layout
npm run test:installed
# 可选。指向从 3db4bee 构建的 0.2.0 目录，在临时 Chrome 配置里验证升级和切回。
FOLIO_UPGRADE_BASE=/path/to/folio-0.2.0/dist npm run test:upgrade
# 加 FOLIO_UPGRADE_PREVIOUS=/path/to/folio-0.4.5/dist 可再验证从上一版升级。
npm run test:terms
npm run test:native
npm run test:loopback
npm run package:local
```

扩展默认压缩 JavaScript，保留独立映射文件用于调试。需要直接阅读构建产物时用 `FOLIO_READABLE_BUILD=1 npm run build`。辅助程序始终保留可读代码。

首次可用 `npx playwright install chromium webkit` 准备浏览器。`check` 只做类型检查和构建。浏览器测试需要 Playwright 对应的浏览器，安装验证使用临时配置。实译另需开发者自己启动回环地址上的模型。详见[验证说明](docs/PERFORMANCE.md)。

- `src/extension/page` 负责网页提取、调度、显示、恢复与播放器。
- `src/extension/files` 负责本地解析、对照、校对和导出。
- `src/host` 负责连接、模型调度、凭证和响应校验。
- `src/shared` 保存协议与共同校验规则。

[设计](DESIGN.md)　[速度记录](docs/SPEED.md)　[译文对读](docs/TRANSLATION-QUALITY.md)　[恢复与重试](docs/FAILURE-RECOVERY.md)　[行内公式](docs/INLINE-MATH.md)　[论文与引用](docs/ACADEMIC.md)　[开源参考](docs/REFERENCES.md)　[许可证](LICENSE)
