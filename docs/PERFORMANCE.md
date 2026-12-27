# 可重复的性能基线

性能记录首先回答读者等了多久，再用同一次任务的阶段解释等待发生在哪里。首段、首屏和整页是三个不同结果；请求返回、DOM 写入和浏览器真正绘制也不能混称。本协议不复用历史单次网络数字作为当前版本的速度承诺。

## 视频字幕

先用 `npm run check` 构建。以下命令在临时的 Chromium 中运行。可将 `FOLIO_TEST_DIST` 指向安装包中的 `dist` 目录。临时配置会单独注册本机辅助程序，仅给测试站点授予权限。真实翻译只使用已启动的本机模型。

```bash
FOLIO_PLAYER_ONLY=1 npx --no-install tsx scripts/test-reading.ts

export FOLIO_LOCAL_MODEL_URL=http://127.0.0.1:8080/v1
FOLIO_VIDEO_SWITCH_ONLY=1 FOLIO_VIDEO_SAMPLE=ted FOLIO_VIDEO_OUTPUT=test-results/watch npx --no-install tsx scripts/test-public-video.ts
FOLIO_VIDEO_OUTPUT=test-results/bili npx --no-install tsx scripts/test-public-bili.ts
FOLIO_VIDEO_SAMPLE=cs50 FOLIO_COURSE_DIR=/path/to/course FOLIO_VIDEO_FROM=76 FOLIO_VIDEO_OUTPUT=test-results/course npx --no-install tsx scripts/test-public-video.ts
```

要单独排查关弹窗后的字幕断开，请保留上面的 `FOLIO_LOCAL_MODEL_URL`，运行 `npm run test:caption-idle`。加 `FOLIO_IDLE_NATIVE=1` 可换成本机辅助程序。测试用一个全新的 Chrome 配置和本地网页，不接调试器。页面停在中文字幕 50 秒后改为英文，使用辅助程序时等 110 秒。检查后台确实重新启动、只有一次模型请求、页面显示了中文。这个结果只用于检查空闲恢复。

- 第一项使用模拟翻译服务和本地视频，覆盖文稿后续行、已打开的章节面板、时间链接、滚动、切换视频、全屏和停止。
- 第二项在 YouTube 观看页只开 Folio「字幕」，不代点播放器 CC 或 Folio 的文稿按钮。可切到 `harvard`。第三项是 B 站匿名播放器加自备的三条测试字幕。登录受限时检查提示和零请求，另计手动载入结果。
- 最后一项使用本地的 `lecture0-360p.mp4` 及 `lecture0.srt`。两个文件需要来自同一版课程。YouTube 和本地课程默认都尝试正常速率播放 600 秒，再跳转三次。可用 `FOLIO_VIDEO_SECONDS` 指定短测的播放秒数。
- 查看各自目录中的 `observations.json`。分开记录媒体进度、实际耗时、字幕来源、可见文字、预译和中断。文稿插值不等于官方时间轴，DOM 采样不代表译文正确，短片或本地课程不能代替站内十分钟。

## 0.3 对照命令

先在两个目录使用各自的锁文件安装并构建。对照网页用 `3db4bee`，历史单句用 `f0756c7`。不要用日常浏览器跑这些脚本。模型实测仅接受开发者自己启动的 `127.0.0.1` 兼容服务，使用临时配置，不读取已登记的账号。

```bash
export FOLIO_LOCAL_MODEL_URL=http://127.0.0.1:8080/v1
export FOLIO_LOCAL_MODEL=default_model
export FOLIO_TEST_BASE_DIST=/path/to/folio-0.2.0/dist
export FOLIO_MODEL_CROSSOVER=1 FOLIO_MODEL_ROUNDS=3
FOLIO_ARTICLE_OUTPUT=test-results/part-A npm run benchmark:article
# 在两组之间重新启动同一服务
FOLIO_ARTICLE_OUTPUT=test-results/part-B FOLIO_MODEL_REVERSE=1 npm run benchmark:article
npm run --silent benchmark:summary -- test-results/part-A test-results/part-B

export FOLIO_TEST_BASE_DIST=/path/to/f0756c7/dist FOLIO_MODEL_ROUNDS=5
FOLIO_PAIRS_OUTPUT=test-results/sentences-A npm run benchmark:paired -- --singles
# 保持模型和提示缓存设置不变，重启同一服务再反转发送顺序
FOLIO_MODEL_REVERSE=1 FOLIO_PAIRS_OUTPUT=test-results/sentences-B \
  npm run benchmark:paired -- --singles
npm run --silent benchmark:summary -- --singles test-results/sentences-A test-results/sentences-B
```

- 百段原文取自 [SQLite 的原子提交说明](https://www.sqlite.org/atomiccommit.html)。按完整句子分段，取前 100 个符合长度条件的段落。保存输入和 SHA-256。若网页变化，可用 `FOLIO_ARTICLE_HTML` 指向之前保存的 HTML。两组原文、模型或浏览器版本不一致时不要合并统计。
- `scripts/benchmark-article.ts` 运行扩展、临时辅助程序和模型。点击发生在扩展弹窗页面，记录回环代理转发 HTTP、首段可见文字写入、首屏各段完成及下一次动画帧。首屏完成或 15 秒后跳到第 76 段，取先到者。跳读只计该段，不以旁边先返回的译文代替。缓存轮重新打开同一地址，不再跳读。只在排查布局时开启 `FOLIO_ARTICLE_GEOMETRY=1`。
- 单句从辅助程序收到任务的客户端发出命令开始，首字取首次有效进度回调，结束取完整响应或明确失败。不含弹窗、浏览器绘制。固定的 18 句依据原始记录预先选定。另两句保留在全部 20 句里。失败原因仍在 `raw.json`。中位数取排序后中间的值，偶数样本取中间两项的平均。P95 取向上取整的次序统计量，缺失值单列。
- 单句每组内按句子和轮次交替发起。两组互换先后，使每句在每一版都先发 5 次，后发 5 次。更改模型服务的提示缓存容量时用新的输出目录，分别统计。提示缓存保留了之前算过的前缀，和 Folio 对整段译文的复用分开看。
- 速度之外还要核对结构和语义。[译文对读](TRANSLATION-QUALITY.md)含匿名对读步骤。一次成功响应或完整占位符不能说明译义正确。

### 改一个术语会重译几段

把 `FOLIO_ARTICLE_GLOSSARY` 设为一条命中部分段落的词条，例如 `sector size=扇区大小`，并设 `FOLIO_ARTICLE_STILL=1`。沿用上面的百段回环实验，两个版本都需要支持术语。每轮依次清缓存初译、重开、加词、重开、移除、重开。`repeat` 为 0–5，`change` 只有加词或移除时存在。加词时检查实际模型目标段号与术语匹配的集合一致。移除时应取到同轮初译的版本。其余三次重开均须 0 次请求。测试的是单段请求、无手改、缓存未被清理或淘汰的网页正文。

### 选区和撤销

复用上面的浏览器和本机模型环境。`FOLIO_LOCAL_MODEL_URL` 只接受本机 HTTP 回环，使用临时扩展和辅助程序注册。脚本内自带一封虚构的短信。可选的 `FOLIO_QUICK_DRAFT` 是测试者提供的改稿，不计入翻译质量。

```sh
FOLIO_QUICK_DRAFT='在这里输入测试稿' node_modules/.bin/tsx scripts/test-local-quick.ts
```

在 `test-results/local-quick` 查看初译、精译、原框值、一次撤销和请求记录。记录中的数字 0 表示选区文本，1 和 2 分别对应称呼与署名。脚本检查两次请求的翻译目标都只匹配 0。选区有几何信息时，检查卡片顶端距文字下沿约 8 CSS 像素。该例只验证操作，不作速度或质量对比。

可设置 `FOLIO_QUICK_TERM='原词=译法'`，选取短信里实际出现的一个词。脚本会再译这个词，带到术语表中，先核对尚未保存，然后点保存、重译整段，单列有没有采纳术语。`npm run test:terms` 另用两个隔离的设置页检查并发保存，不使用模型。

### 单独量浏览器开销

```bash
FOLIO_BENCHMARK_BASE=3db4bee FOLIO_BENCHMARK_SCROLL=1 npm run benchmark:reading
FOLIO_BASE_READER_DIST=/path/to/folio-0.2.0/dist/extension FOLIO_BENCHMARK_SCROLL=1 npm run benchmark:files
FOLIO_BENCHMARK_SCROLL=1 FOLIO_SHELF_ONLY=1 npm run test:reading
```

前两项输出 `test-results/reading-timing.json`、`test-results/files.json`，第三项输出 `test-results/restore.json`。千段网页使用即时返回的固定译文，先滚原文，再滚双语页面。文件预览不发起翻译。续读用预置回复写入本机后再打开。保留每帧的时间间隔、滚动位置和浏览器报告的长任务。动画帧按浏览器实际节奏回调，不能拿 DOM 更新频率代替。

### 连续阅读

默认从 SQLite 技术文章中取 100 个按完整句子重分的短段。加 `FOLIO_ARTICLE_PARAGRAPHS=1` 则取同一篇文章开头满足条件的 100 个自然段，不在段内拆句。两种方式都先折叠空白，只保留至少 32 字符且以英文句末标点结束的段落。每次记录 `article.json` 中的分段方式、原文和内容摘要。长段会改变首屏可见的段数、译文长度和整篇用时，应另建输出目录，单独汇总。

百段基准默认在首屏译完后跳到第 76 段，最迟在 15 秒时跳转。加 `FOLIO_ARTICLE_STILL=1` 可以固定在原处读完整篇。加 `FOLIO_ARTICLE_JUMP_AFTER_MS=700` 可以在首屏尚未译完时跳走，`jumpedAt` 记录相对点击的真实时刻。该组的首屏全部完成时间包含离开后等待回填的时间。三种读法分别运行和汇总。脚本记录两份扩展的核心脚本和辅助程序组合摘要。摘要、文章、浏览器或读法不一致时不能合并统计。段落缺失、跳转丢失、缓存未命中或超时时，脚本会保存已有实测并返回非零状态。不同模型进程如果都叫 `default_model`，还需在外部记录权重摘要。

### 注入耗时

```bash
FOLIO_READABLE_BUILD=1 npm run build
mkdir -p test-results/readable/extension
cp dist/extension/content.js test-results/readable/extension/
npm run build
FOLIO_TEST_BASE_DIST=test-results/readable FOLIO_TEST_DIST=dist FOLIO_BENCHMARK_ROUNDS=60 npm run benchmark:injection
```

在同一个隔离浏览器加载两份只保留正文脚本的最小扩展，逐轮对调顺序。`test-results/injection.json` 分别记录新页面和同页第二次执行脚本的耗时。这一步没有连接辅助程序或模型，只衡量内容脚本的注入成本。

## 运行与产物

```bash
npm run test:browser
npm run benchmark:browser
npm run benchmark:status
npm run benchmark:dynamic
npm run performance:report -- /path/to/trace.json --output /path/to/report.json
```

`benchmark:browser` 默认 5 轮，使用隔离浏览器与固定合成页面，运行真实 PageTranslator、TranslationReuse 和 IndexedDB，provider 用固定延迟的本地模拟实现。它验证正文调度、显示与缓存路径，不读取本机模型账号，也不能代表真实网络、TLS 或模型生成速度。`benchmark:status` 默认 10 轮，对隔离数据目录中的认证/Host 状态读取计时，不调用模型。具体样本和输出位置以命令输出为准。

`benchmark:dynamic` 默认 30 轮，测 1000 个已是目标语言的长段落中修改一个 Text 节点后的发现与协调耗时，无模型调用；不包含防抖、即时失效校验和绘制。`FOLIO_BENCHMARK_SOURCE` 可指向导出旧版 `src/` 的目录，以相同 fixture 对比。当前对照与适用边界见 [阅读质量迭代](READING-QUALITY.md)。

默认浏览器为 Playwright Chromium；首次需 `npx playwright install chromium`。也可用 `FOLIO_BROWSER_CHANNEL=chrome npm run benchmark:browser` 调用本机 Chrome，测试创建隔离临时 profile，不连接日常浏览器配置。固定浏览器版本和视口再比较；不同浏览器或机器的数据保留为不同实验。

汇总脚本也可直接运行：

```bash
npx tsx scripts/analyze-performance.ts trace.json --output report.json \
  --job PAGE_JOB_ID --scenario article-v1 --source mock --connection unknown --cache miss
```

输入可为一个诊断对象、对象数组，或浏览器基准输出的含 `traces` 数组的完整文件，每个对象表示一轮独立样本。多个 job 存于同一对象时必须指定 `--job`；不要合并不同导出的事件数组。CLI 标签覆盖文件中的 `conditions`，其余未指定标签为 `unknown`。JSON 输出保留逐样本结果与按条件分组的 p50/p95；缺失值为 `null`，不会消失或变成 0。

## 测量定义

| 指标 | 起点与终点 | 成功边界 |
|---|---|---|
| `firstVisible` | PageTranslator `session.start` → 当前视口首次出现非空译文；使用 `dom.firstVisible.sinceSessionMs` | DOM 可见、非空；不是 paint 时间。全是目标语言或全部已有结果时可能没有新译文，保留 unknown。 |
| `clickToFirstVisible` | 用户点击的本机墙钟 → 新译文可见 | 仅接受有效非负墙钟差。时钟倒拨为 unknown；向前调时无法完全由此检测。 |
| `firstScreen` | 首个 `reading.started` 固定的原文范围 → 这些范围全部完成/跳过 | 每个范围成功或明确无需翻译，无失败、待处理、失效；不随译文撑高重选集合。 |
| `reading[].firstVisible/completion` | 本次 scroll 开始 → 新译文可见/固定集合完成 | 保留 `epoch`、已有完成数和 capture delay；滚动合并窗口内已出现的结果使用记录中的原始 duration。下一次滚动中断的样本为 censored。 |
| `wholePage` | `session.start` → 首个 `session.end` | 只指初次静止完成；固定静态 fixture 可解释为整页。动态页面之后新增正文不重写它。空页等待不是 0 ms 成功。 |

统一结果是 `{status: "ok"|"unknown"|"censored", ms: number|null, reason?}`。明确取消、失败、失效属于 censored，可能另带 `observedMs` 表示观察到中断前多久；它不是成功耗时。缺起点、缺终态、空集合、计数不完整属于 unknown。若某项包含失败样本，报告成功样本分位数时必须同时保留 unknown/censored 数。

采用 nearest-rank 分位数，列出 `n`（成功样本数）和 `total`。5 轮的 p95 实际接近最大样本，适合回归提示，不能给稳定尾延迟承诺。首轮保留，不因“看起来慢”剔除；场景扰动只按预先规则标无效，并保留原因。

## 条件必须明确记录

```json
{
  "conditions": {
    "scenarioId": "static-12-paragraphs",
    "source": "mock",
    "connection": "unknown",
    "cache": "miss"
  },
  "page": [],
  "background": [],
  "host": []
}
```

- `source`: `mock`、`live`、`unknown`。模拟数据与实际模型请求绝不合组。
- `connection`: `cold`、`warm`、`unknown`。是否预热、Host 是否重启、连接是否存在需实验控制/显式观测。仅第二轮或请求快不能证明 warm。
- `cache`: `miss`、`hit`、`partial`、`disabled`、`unknown`。指定缓存存储与清空方法；HTTP 连接热不等于译文缓存命中。预热时间应单独记录，不隐藏进“点击后变快”。
- `scenarioId`: 同页内容版本、视口、操作序列和缓存策略保持一致。网页/模型/配置变化时使用新场景，记录代码 commit、浏览器版本、机器和模型设置。诊断文件不写 URL、正文或凭据。

基准的 cold/miss、warm/miss、warm/hit 分开采样；需要模型调用的 live 实验应另行明确授权与固定公开输入。现有自动基线只覆盖 mock，不替代真实模型延迟验收。

## 时钟、关联与完整性

每个 `TimingEvent` 保留 `layer/stage/atMs/jobId/batchId`。`clockId` 标识 JS realm/Host 进程，两个 page TimingLog 共享它；`logId` 区分日志实例，`sequence` 单调递增。每个日志最多 500 条，保留记录最小 sequence 大于 1 时明确标记截断。Host 退出和页面刷新会清空相应内存记录，因此应及时导出；导出当前活动标签页时还需确认 job 匹配。

`atMs` 只在同一 `clockId` 的层内相减。汇总优先使用源端已计算的 duration；Host 阶段若没有 clockId、起终事件不唯一或跨进程重启则为 unknown。不能用 page 的 100 ms 减 Host 的 90000 ms 解释 IPC，也不能从客户端 dispatch→headers 时间推断纯模型计算时间。

页面批次通过后台 `reuse.link` 的 `providerJobId/providerBatchId` 关联实际 provider 组。多个页面批次共享一组只计一次。`reuse.end.success=true` 且 `providerGroups=0` 才证明该页面批次纯缓存完成；Host 日志缺失并不证明零请求。汇总保留 `observedRequests`，只有页面发送、关联和 Host 起终覆盖完整才给 `totalRequests`。模拟浏览器 harness 的 `providerCalls` 单列为 `harnessProviderCalls`，不能当网络请求数。

当前 JSON 汇总不估算 token、费用或请求共享后的用量分摊。生产记录中的返回 token 也不能按每页重复求和。部分可用的首屏计时不因 Host 日志缺失自动作废，但不能同时声称全程网络请求完整。

## 回归判定

先要求固定页面范围完整、无重复译文、停止后无迟到回填、缓存命中时模拟 provider 调用为 0，再比较同条件的首段/首屏/滚动/整页。速度不能靠漏译、跳过失败或少翻段落改善。新增调度策略至少保留相同可译范围与最终文本结果，并检查失败/取消比例没有增加。

### 用同一次测速里的译文校读

在运行前定好对照轮次。下面取第一轮的原始记录，保留每一段最终出现的文字，包括缺失。先用同一输入和初译构建生成匿名对照，再做离线评阅。复测另存到新目录，已有的分配表不能被覆盖。

```bash
npm run review:article -- test-results/A/baseline-1.json test-results/A/candidate-1.json test-results/paired
npm run review:form -- test-results/paired/inputs.json test-results/paired/pairs.json test-results/paired.html
```

只把 HTML 给评阅者。对照表和原始时间在本机目录里。这里的文章已经用于开发，能说明这篇长文和这两份输出，不能替代新题材的独立盲评。两个模型或两台机器的速度应另列。
