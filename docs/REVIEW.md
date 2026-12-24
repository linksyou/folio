# 匿名对读

先冻结译文，再评阅。保管好 `key.json`，交给评阅者的文件只有 `review.html`。评阅者和模型只需看本段原文、前文、题材和两份匿名译文。每段独立随机分配左右，测试顺序逐项交替。

## 从测速网页里取译文

这种复核直接用 [测速脚本](PERFORMANCE.md) 保存的文字，结果见[百段长文对读](ARTICLE-QUALITY.md)。每个输入文件与各自的 `article.json` 放在一起。输出必须是新目录。脚本先校验原文摘要、可见文字数量和顺序，再为每段单独抽签，不调用模型。

```bash
npm run review:article -- test-results/part-A/baseline-1.json test-results/part-A/candidate-1.json test-results/article-review
```

同一版本换两个模型时，把这两个模型的独立 `candidate-1.json` 分别作为第一和第二个参数。评分表中的“后者”始终对应第二个输入文件。两次比较若共用一次译文，不能把题数相加。模型换序复评沿用本文的评分方法，仍需另找译者核对。

## 初译与单段精译

这个实验单独进行。两侧都用同一个 0.3 构建和同一份上文，第二种请求带 `polish: true`。同一段原文两边各运行一次，精译流程看不到人工改过的草稿。评阅时保留译法完全相同、响应缺失和两次换位判断冲突的条目。旧版对照另列。

```sh
export FOLIO_LOCAL_MODEL_URL=http://127.0.0.1:8080/v1
export FOLIO_HOLDOUT_FILE=test-results/refine-inputs.json
export FOLIO_PAIRS_OUTPUT=test-results/refine
FOLIO_HOLDOUT_SET=refine npx tsx scripts/holdout.ts
npm run benchmark:paired -- --polish
npx tsx scripts/review/build.ts "$FOLIO_HOLDOUT_FILE" "$FOLIO_PAIRS_OUTPUT/pairs.json" test-results/refine.html
```

汇总里的 `overall` 保留所有成对评分，包括双方交付相同译文的条目。`comparisons.changed` 只看双方都返回且译法变化的段落。`comparisons.identical` 单列完全相同的译文，用来观察评分自身的波动。`comparisons.incomplete` 列出有任一侧未交付的段落。即使两边都没有译文，也归入未交付。各组不互相替代。

## 含公式的文件回放

以本机回环模型为例。用 `npm run check` 构建，指定 `FOLIO_LOCAL_MODEL_URL`（形如 `http://127.0.0.1:8080/v1`）和 `FOLIO_DIRECT_OUTPUT` 输出目录。只用公开试验材料。

- `FOLIO_TEST_EQUATIONS=1 npx tsx scripts/test-loopback.ts` 用四段自拟材料导入、翻译、校对、下载并重开，检查 12 个式子。
- `FOLIO_TEST_EQUATION_FILE=./Lensing.md npx tsx scripts/test-loopback.ts` 需要每段都有独立行内公式的 Markdown。它下载仅译文，重新解析对照，每段按数量和完整的 TeX 字符串比较。缺译时也导出进度并保留失败，不把原文中的公式算成翻译完成。
- 上述脚本在隔离浏览器预授予指定回环地址。普通安装需要本人点选允许。记录里 `ms` 是本次点击翻译到下载就绪或出现错误，包含浏览器和服务等待。布局检查另用 `npm run test:layout`，固定接口返回不用于推断模型质量。

## 生成

在本地启动一个支持 Chat Completions 的模型，用隔离的测试账户目录运行。把 `FOLIO_TEST_BASE_DIST` 指向用旧版锁文件构建的目录。`scripts/holdout.ts` 只在手动运行时下载公开语料，每类取 20 段。网站有可能更新，应归档 `inputs.json` 和摘要。已知测试题只能用作回归。

```bash
npm run check
export FOLIO_LOCAL_MODEL_URL=http://127.0.0.1:8080/v1
export FOLIO_TEST_BASE_DIST=/path/to/old/dist
export FOLIO_PAIRS_OUTPUT=test-results/pairs
export FOLIO_HOLDOUT_FILE=test-results/holdout/inputs.json
FOLIO_HOLDOUT_SET=reserve npx tsx scripts/holdout.ts
npm run benchmark:paired
npm run review:form -- "$FOLIO_HOLDOUT_FILE" "$FOLIO_PAIRS_OUTPUT/pairs.json" test-results/review.html
```

抽样集用 `FOLIO_HOLDOUT_SET` 选取。`first`、`reserve`、`station`、`refine` 和 `finish` 各自固定了取样种子和五篇来源。第三组避免截在人名缩写处，允许含公式的论文段落长至 640 字符，其余材料上限 380。用 `FOLIO_CORPUS_DIR` 指向本地存档可离线重建，文件名是 `technical.html`、`news.html`、`academic.html`、`literature.html`、`dialogue.html`。同一路径重复生成会报错，避免覆盖评过的内容。

`review.html` 可以离线打开。公式和代码块用原始记号显示。点「保存评审」导出记录，之后可以用「继续评审」载入同一轮的文件。不会自动发送或保存在浏览器。源材料链接仅在点击后打开。测试这份文件可用 `npx tsx scripts/review/test.ts test-results/review.html`。

发布数据中的 `inputs.json` 已经固定。复跑现有题目时直接传给 `FOLIO_HOLDOUT_FILE`，无需联网或重新抽取。用原网页快照重建前五组的历史上下文请在 `87c5c32` 上运行。`869c259` 之后保留姓名缩写与闭引号，重新抽取的上文有区别。第五组 100 段的题号、原文、标记、来源和顺序不变，4 个参考段的断句有变化。对读沿用第一次封存的语境。

## 读分

- **信** 看事实、数字、条件、人物关系和遗漏。**达** 看表达是否清楚自然。**雅** 看语气和体裁是否合适。0 分只表示缺译，未评分留空。事实错误、漏译主要意思、否定或主客体译反，勾选严重误译。
- 在给出全部评审意见后再揭晓左右。偏好分别统计胜负、相当、两份都有误。只有已选择偏好的段落才计入汇总。每个维度只算左右都有分数的对，单列有效数量。严重误译是勾选数量，没勾不代表已核实无误。

```bash
npm run review:tally -- "$FOLIO_PAIRS_OUTPUT" /path/to/exported-review.json
```

## 模型复核

另启动一个本机模型，记录版本、量化方式和采样参数，保持题目和评分词不变。每段先后交换左右各评一次。两次评分都有有效结构才汇总。分项与总分均保留平局，记录换序后胜负翻转的段数、两次都标严重和至少一次标严重的题号。翻译和评审模型同源时可能有偏向，模型打分不能替代人工核查。

```bash
export FOLIO_REVIEW_DIR="$FOLIO_PAIRS_OUTPUT"
export FOLIO_REVIEW_URL=http://127.0.0.1:8081/v1
npx tsx scripts/judge-pairs.ts
npx tsx scripts/summarize-reviews.ts "$FOLIO_PAIRS_OUTPUT"
```

配对输出的 `raw.json` 记录首字、完成和缺失，`versions.json` 记录输入和两个辅助程序的摘要，`reviews.jsonl` 保存每次原始评审。`summary.json` 在揭晓后生成，文件里有版本归属。汇总前会核对原始回包与左右分配的对应关系。`integrity` 中 `preserved` 统计出现在完整段落里的原标记数量，`sameOrder` 统计顺序未变的含标记段落数，`missing` 逐条列出缺译。符号齐全和顺序相同是两个检查，仍要结合原句看数学含义。
