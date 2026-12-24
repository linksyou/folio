# 划词的两种读法

在授权页划词，点「译」只翻选中的字。用双向箭头可以选中所在的整句，再点则恢复原选区。查看初译后也能这样切换。改变选区本身不调用模型，仍需按下「译」。只在同一个纯文字段落中识别有句尾的短句，不扩大到输入框、跨链接或跨段的内容。

隔离 Chrome 和本机 Qwen3 4B，英文句子由开发方编写。每句前后都放了不相关的句子，逐个检查实际请求。第一轮分开选词、选句，第二轮看过初译直接扩选后翻译，再缩回原选区。两轮各 24 次请求，都只发所选的词或句。译文逐条一致。下表是第二轮的逐项回传。

| 词 | 原句 | 单查 | 选整句 |
|---|---|---|---|
| bank | At dusk the ferry returned to the bank. | 银行 | 黄昏时，渡船回到了岸边。 |
| bank | Our bank approved the loan on Thursday. | 银行 | 我行于周四批准了该贷款。 |
| seal | They watched a seal dive beneath the ice. | 封印 | 他们看着海豹潜入冰层之下。 |
| seal | Her ring left a seal in the wax. | 封印 | 她的戒指在蜡上留下了一个印记。 |
| pitch | The violinist adjusted the pitch of the last note. | 推销 | 小提琴手调节了最后一个音的音高。 |
| pitch | The investors listened to her pitch for a new company. | 推销 | 投资者听她为一家新公司做推介。 |
| current | The current carried our canoe downstream. | 现在 | 当电流带着我们的独木舟顺流而下。 |
| current | The switch interrupts the current in the circuit. | 现在 | 开关中断了电路中的电流。 |
| organ | The organ filled the chapel with sound. | 器官 | 乐器充满了教堂的声响。 |
| organ | They waited for an organ donor. | 器官 | 他们在等待一个器官捐献者。 |
| match | He struck a match and lit the stove. | 配对 | 他点了一根火柴，点燃了炉子。 |
| match | The match went into extra time. | 配对 | 比赛进入加时。 |

读整句能更好地判断有些词的意思。也有失误，模型把水流译成电流，把管风琴泛化成乐器。“银行”本来就是 bank 的常用义，单词没有语境，不能把单查结果与整句按同一标准计分。这组例子不参与未见样本的评分。可在源码目录用 `FOLIO_LOCAL_MODEL_URL` 指向本机服务，执行 `npm run benchmark:quick -- --words` 复测。
