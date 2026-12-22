# Folio 的 10 个开源参考项目

2026-12-22 读取了下列项目的公开源码。链接固定到实际查看的提交。选择标准是有可检查的真实产品实现，且正好覆盖网页、文档、字幕或语言质量中的一项。表中最后一栏是 Folio 的设计取舍。没有运行竞品计时，也没有复制它们的实现。

| 项目及源码 | 观察到的做法 | Folio 的选择 |
| --- | --- | --- |
| [Read Frog](https://github.com/mengxi-ream/read-frog/blob/ae609f052c3535e0d1156b808094494c9e4f32be/src/utils/request/batch-queue.ts#L244-L280) | 根据批次上限和下游空位决定何时发请求。 | 优先发视口内的内容，屏外段落再合批。视频正在播的对白单独先发。 |
| [Translate Web Pages](https://github.com/FilipePS/Traduzir-paginas-web/blob/50a92116542ab93524594cc210f4bf4e5d86a925/src/contentScript/pageTranslator.js#L404-L519) | 监听新增节点，依据页面可见性管理后续工作。 | 保留已有的局部重扫，隔离播放器变化，避免每次字幕刷新都扫描文章。 |
| [简约翻译](https://github.com/fishjar/kiss-translator/blob/1740ad037f43fac834f2b241f9ac59ed23562e49/src/config/rules.js#L195-L233) | 单独配置阅读范围、保留元素、忽略元素，区分讨论区和信息流。 | 用域名加结构判断处理短帖、链接标题、技术文档，未匹配时继续用通用规则。 |
| [PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate/blob/4ce372aa9012111495810c0e1cbb7056b03e5570/pdf2zh/converter.py#L121-L221) | 区分文字、公式和段落，再决定布局与译文处理。 | 文件阅读器先提取文本层，保留页码；不承诺复刻复杂排版。网页继续保护 MathML。 |
| [双语书制作工具](https://github.com/yihong0618/bilingual_book_maker/blob/b9340ebcad5ddc3073015ee2bab437cd0729fa56/book_maker/translation_checks.py#L229-L251) | 对照字符体系和足够长的原文，识别原样返回，排除专有名词等情况。 | 只拦截把明显的异文长句原样返回等可核实错误，不按字符重合度评判文采。 |
| [Subtitle Edit](https://github.com/SubtitleEdit/subtitleedit/blob/56b8061da9d70dffee7c90ce5b70278de30ed1b4/src/libse/SubtitleFormats/WebVTT.cs#L105-L159) | 把字幕头、位置和时间信息当成独立结构。 | 本地保留时间轴、序号、样式与备注；模型只接收对白。 |
| [VideoLingo](https://github.com/Huanshere/VideoLingo/blob/7c658ff8ba17542325b0d63bfb99e1e24dc9f798/core/translate_lines.py#L24-L79) | 按上下文翻译，校验行数，允许再做一轮表达润色。 | 在同一请求中提示口语语气，按编号验收。实时字幕默认只请求一遍，避免额外等待和用量。 |
| [Pot](https://github.com/pot-app/pot-desktop/blob/594d32ede96acd106b0256deaa8bb440ffcdff40/src/services/translate/openai/index.jsx#L23-L98) | 根据服务设置构造提示，接收流式增量。 | 继续逐步显示文字，在本地程序中选择提示，凭证和接口配置不经过网页。 |
| [NextAI Translator](https://github.com/nextai-translator/nextai-translator/blob/35f03867b09613ba343313124878f9ec564cdf63/src/common/translate.ts#L379-L454) | 不同任务使用不同指令，向下传递取消信号。 | 区分网页、文档和字幕的表达方式。停止、换文件和离开页面时废弃旧任务。 |
| [Translate Toolkit](https://github.com/translate/translate/blob/53fb704af90fb9f13f6127c9fef850bd830ba1c7/translate/storage/markdown.py#L430-L537) | 将译文与原文位置关联，文档保留独立的语法结构。 | Markdown 先分离可译文本和代码、网址等内容，导出以原文位置为准。 |

## 如何判断是否有帮助

- 比较相同页面、浏览器和输入，保留同样的成功范围，检查滚动、取消、恢复和缓存命中。缩短首段等待时也记录请求数、整页耗时和失败。
- 结构检查回答时间轴、编号、代码和关键数值是否保留。语义、通顺程度和语体要阅读原文和译文才能评价。
- 文件解析和字幕获取在浏览器本地完成，用户主动开始时才向所选模型发送文字。没有字幕的音视频需要另一条语音识别流程。
