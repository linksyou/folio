import assert from "node:assert/strict";
import { test } from "node:test";
import { markerCodec, spanCodec, MarkerError } from "../src/host/marker-codec.js";
import { translationInput } from "../src/host/dedicated-model.js";
import { ModelProviders } from "../src/host/providers.js";
import type { Settings } from "../src/host/settings.js";
import { TranslationExchange } from "../src/host/translation-exchange.js";
import { preservesLayout, validLayout } from "../src/shared/protected-text.js";
import { validateBlocks } from "../src/shared/validation.js";
import { dedicatedModel } from "../src/shared/capacity.js";

const settings: Settings = {
  provider: "custom", customModel: "mlx-community/Hy-MT2-1.8B-4bit", chatgptModel: "test",
  revision: "test", apiKey: "", targetLanguage: "zh-CN", customBaseUrl: "http://127.0.0.1:1/v1",
};
const single = { id: "link", text: "Read ⟪FOLIO:7⟫the draft⟪FOLIO:8⟫ today.", layout: "()" };
const nested = "Run ⟪FOLIO:6⟫before ⟪FOLIO:7⟫any⟪FOLIO:8⟫ ⟪FOLIO:9⟫⟪FOLIO:10⟫.";
const layout = "(().)";
const label = "今天请阅读⟪FOLIO:7⟫草稿⟪FOLIO:8⟫。";
const auth = { accessToken: async () => "unused" };
const response = (content: string) => Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });

test("validate nested wrappers, reject missing, empty, reordered and extra spans before commit", () => {
  assert(validLayout(nested, layout));
  for (const shape of ["(.()", "(().", ")().(", "(()a)", "()()", "(()..", ".....", "())(."]) {
    assert.throws(() => validateBlocks([{ id: "x", text: nested, layout: shape }]));
  }
  validateBlocks([single]);
  assert(preservesLayout(single.text, label, single.layout));
  for (const s of ["读草稿⟪FOLIO:7⟫  ⟪FOLIO:8⟫。", "⟪FOLIO:8⟫草稿⟪FOLIO:7⟫", label + "⟪FOLIO:7⟫", "读草稿"]) {
    assert(!preservesLayout(single.text, s, single.layout));
  }
});

test("wire aliases round trip at every split without leaking the alias or reinterpreting citations", () => {
  const codec = markerCodec(nested, "", layout)!;
  assert.equal(codec.encoded, "Run <x1>before <x2>any</x2> [3]</x1>.");
  for (let i = 0; i <= codec.encoded.length; i++) {
    assert(nested.startsWith(codec.decode(codec.encoded.slice(0, i), true)));
  }
  assert.equal(codec.decode(codec.encoded), nested);
  for (const bad of ["<x2>", "[03]", "[30]", "<x1>[3]</x1>", codec.encoded + "⟪FOLIO:6⟫"]) {
    assert.throws(() => codec.decode(bad), MarkerError);
  }
  for (const citation of ["[3]", "<x1>"]) {
    assert(!markerCodec(citation + nested, "", layout));
    assert(!markerCodec(nested, citation, layout));
  }
});

test("only opted-in translation models receive single user inputs and plain non-streaming replies", async () => {
  assert(dedicatedModel(settings));
  assert(!dedicatedModel({ ...settings, provider: "chatgpt" }));
  assert(!dedicatedModel({ ...settings, customModel: "other-Hy-MT2" }));
  const seen: string[] = [];
  const api = new ModelProviders(auth, async (_, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.messages.length, 1);
    assert.equal(body.messages[0].role, "user");
    seen.push(body.messages[0].content);
    return response(seen.length === 1 ? "今天请阅读<x1>草稿</x1>。" : "再见");
  });
  const out = await api.translate({ ...settings, glossary: "draft=草稿\nprivate=私密" },
    [single, { id: "b", text: "Goodbye" }], new AbortController().signal, undefined, undefined,
    "document", {genre: "literature", heading:"An unneeded title", previous: ["Time passed."], polish: true});
  assert.deepEqual(out, [{id: "link", text: label}, {id: "b", text: "再见"}]);
  assert(seen[0].includes("Time passed.") && seen[0].includes("草稿") && seen[0].includes("核对"));
  assert(!seen[0].includes("An unneeded title") && seen[0].includes("不要翻译上文"));
  assert(!seen[0].includes("私密") && !seen[1].includes("草稿"));
  const exchange = new TranslationExchange(settings, [single], undefined, undefined, () => {});
  assert.throws(() => exchange.finish("今天请阅读草稿<x1></x1>。"), MarkerError);
});

test("a dedicated Chinese passage keeps one delimited cue, literal target and applicable terms", () => {
  const context = { genre: "news" as const, heading: "News", previous: ["Older sentence.", "Near 【the port】."] };
  const target = "Read 【this】 paragraph.";
  const input = translationInput(settings, target, target, [["port","端口"]], context);
  assert(input.startsWith("【Near 〔the port〕.】\n"));
  assert(input.endsWith("\n\n" + target));
  assert(!input.includes("News") && !input.includes("Older"));
  assert(input.includes("端口"));
  const alone = translationInput(settings,target,target,[],{genre:"article"});
  assert.equal(alone, translationInput(settings,target,target,[]));
  assert.equal(translationInput({...settings,targetLanguage:"en"},target,target,[],context).split("\n")[0],
    context.previous.join(" "));
});

test("a sequential subtitle batch advances the previous lines without leaking future cues", async () => {
  const seen: string[] = [];
  const api = new ModelProviders(auth, async (_,init) => {
    const body = JSON.parse(String(init?.body));
    seen.push(body.messages[0].content);
    return response(["向北走", "过桥", "然后向左转"][seen.length-1]);
  });
  const cues = ["Walk north", "across the bridge", "and turn left."];
  await api.translate(settings,cues.map((text,i)=>({text,id:String(i)})),new AbortController().signal,
    undefined,undefined,"subtitle",{genre:"dialogue",previous:["Begin here."]});
  assert.equal(seen.length,3);
  assert(seen[0].includes("Begin here.") && !seen[0].includes(cues[1]));
  assert(seen[1].includes(cues[0]) && !seen[1].includes(cues[2]));
  assert(seen[2].includes(cues[1]) && !seen[2].includes("Begin here."));
});

test("only explicit loopback may retry a corrupt short encoding and cancellation wins", async () => {
  for (const mode of ["local", "remote", "cancel"]) {
    const controller = new AbortController();
    let calls = 0;
    const api = new ModelProviders(auth, async (_, init) => {
      const input = JSON.parse(String(init?.body)).messages[0].content;
      if (mode === "cancel") controller.abort();
      if (++calls === 1) {
        assert(input.includes("<x1>"));
        return response("草稿<x1></x1>");
      }
      assert(input.includes('<span id="1">the draft</span>') && input.includes("HTML"));
      return response('今天请阅读<span id="1">草稿</span>。');
    });
    const pending = api.translate(mode === "remote" ? {...settings, customBaseUrl:"https://127.0.0.1.invalid/v1"} : settings,
      [single], controller.signal);
    if (mode === "local") assert.equal((await pending)[0].text, label);
    else await assert.rejects(pending, {code: mode === "cancel" ? "CANCELLED" : "INVALID_RESPONSE"});
    assert.equal(calls, mode === "local" ? 2 : 1);
  }
});

test("web labels can trade places but links, nesting and formula identity stay intact", () => {
  const item = {
    id: "links", layout: "()(())..",
    text: "Find ⟪FOLIO:0⟫the history⟪FOLIO:1⟫ of ⟪FOLIO:2⟫⟪FOLIO:3⟫algebra⟪FOLIO:4⟫⟪FOLIO:5⟫ ⟪FOLIO:6⟫ and ⟪FOLIO:7⟫.",
  };
  const web = new TranslationExchange(settings,[item],undefined,undefined,()=>{});
  const text = "查看<x2><x3>代数</x3></x2>的<x1>历史</x1> [6] 和 [7]。";
  assert.equal(web.finish(text)[0].text,
    "查看⟪FOLIO:2⟫⟪FOLIO:3⟫代数⟪FOLIO:4⟫⟪FOLIO:5⟫的⟪FOLIO:0⟫历史⟪FOLIO:1⟫ ⟪FOLIO:6⟫ 和 ⟪FOLIO:7⟫。");
  for (const tampered of [
    "<x2><x3>代数</x3></x1>的<x1>历史</x2> [6] 和 [7]",
    "<x2>代数</x2>的<x1><x3>历史</x3></x1> [6] 和 [7]",
    "<x2><x3>代数</x3></x2>的<x1>历史 [6]</x1> 和 [7]",
    "<x2><x3>代数</x3></x2>的<x1> </x1> [6] 和 [7]",
    text.replace("[6] 和 [7]", "[7] 和 [6]"),
    text.replace("<x3>", "<x1>"),
  ]) assert.throws(()=>web.finish(tampered), MarkerError);
  const doc = new TranslationExchange(settings,[item],"document",undefined,()=>{});
  assert.throws(()=>doc.finish(text), MarkerError);
});

test("a local tagged retry recovers nested labels without accepting invented tags or real source spans", () => {
  const codec = spanCodec(nested, "", layout)!;
  assert.equal(codec.encoded, 'Run <span id="1">before <span id="2">any</span> <code>VAR3</code></span>.');
  assert.equal(codec.decode(codec.encoded), nested);
  for (let i=0; i<=codec.encoded.length; i++) {
    const preview = codec.decode(codec.encoded.slice(0,i), true);
    assert(nested.startsWith(preview));
    assert.doesNotMatch(preview, /<|>|\[/u);
  }
  for (const bad of [
    codec.encoded + "</span>", codec.encoded.replace('id="2"', 'id="4"'),
    codec.encoded.replace('id="2"', 'id="1"'), codec.encoded.replace('id="1"', 'id="1" onclick="x"'),
    codec.encoded.replace("</span>", ""), codec.encoded.replace("VAR3", "VAR2"), codec.encoded + "<x1>",
    codec.encoded.replace("<code>VAR3</code>", "[3]"), codec.encoded.replace("VAR3","VAR03"),
  ]) assert.throws(() => codec.decode(bad), MarkerError);
  assert(!spanCodec("<span>" + nested, "", layout));
  assert(!spanCodec(nested, "an actual </span> tag", layout));
  assert(!spanCodec(nested, "VAR2 already exists", layout));
  const simple = spanCodec("Read ⟪FOLIO:1⟫ later.", "")!;
  assert.equal(simple.decode("稍后阅读<code>VAR0</code>。"), "稍后阅读⟪FOLIO:1⟫。");
  const bracket = markerCodec("["+single.text+"]", "", single.layout)!;
  assert.equal(bracket.decode(bracket.encoded), "["+single.text+"]");
  assert(!markerCodec("[123]"+single.text, "", single.layout));
  const retry = new TranslationExchange(settings,[single],undefined,undefined,()=>{}, { genre: "article", previous: ["Earlier text"] }, new MarkerError());
  assert(!retry.input.includes("Earlier text"));
  assert.throws(() => retry.finish('<span id="1"> </span>不完整'),MarkerError);
  assert.equal(retry.finish('今天请阅读<span id="1">草稿</span>。')[0].text,label);
});

test("only web identifier groups accept complete permutations, files and untyped text stay ordered", () => {
  const block = { id:"api", text:"Send ⟪FOLIO:2⟫ to ⟪FOLIO:8⟫.", layout:"cc" };
  validateBlocks([block]);
  const web = new TranslationExchange(settings,[block],undefined,undefined,()=>{});
  assert.equal(web.finish("用 [1] 接收 [0]。")[0].text,"用 ⟪FOLIO:8⟫ 接收 ⟪FOLIO:2⟫。");
  for (const bad of ["[1]","[1][1]","[1][0][2]"]) assert.throws(()=>web.finish(bad), MarkerError);
  for (const invalid of ["c","c.","ccc",".c","()cc"]) assert.throws(()=>validateBlocks([{...block,layout:invalid}]));
  const doc = new TranslationExchange(settings,[block],"document",undefined,()=>{});
  assert.throws(()=>doc.finish("[1][0]"),MarkerError);
  const plain = new TranslationExchange(settings,[{...block,layout:undefined}],undefined,undefined,()=>{});
  assert.throws(()=>plain.finish("[1][0]"),MarkerError);
});

test("only a missing formula asks the local repair to retain an explicit subject", async () => {
  const block = {id:"1", text:"Compare ⟪FOLIO:0⟫ and ⟪FOLIO:1⟫.",layout:"mm"};
  for (const mode of ["missing","doubled","fails","remote"]) {
    const controller = new AbortController();
    const requests: string[][] = [];
    const api = new ModelProviders(auth, async (_,init) => {
      const messages = JSON.parse(String(init?.body)).messages;
      requests.push(messages.map((m:{content:string})=>m.content));
      if (requests.length===1) return response(mode==="doubled"?"[0] 和 [0] 同 [1]":"[1]。");
      return response(mode==="fails"?"少了一个。":"用FMLB比较FMLA。");
    });
    const pending = api.translate({...settings,customModel:"local",
      customBaseUrl:mode==="remote"?"https://example.org/v1":"http://127.0.0.1:1234/v1"},
      [block],controller.signal,()=>{},undefined,"document",{genre:"academic",previous:["A different scale."]});
    if (mode==="remote" || mode==="fails") await assert.rejects(pending,{code:"INVALID_RESPONSE"});
    else assert.equal((await pending)[0].text,"用⟪FOLIO:1⟫比较⟪FOLIO:0⟫。");
    assert.equal(requests.length,mode==="remote"?1:2);
    assert(requests[0][1].includes("[0]"));
    if (mode==="remote") continue;
    assert(requests[1][1].includes("FMLA") && requests[1][1].includes("FMLB"));
    assert.equal(requests[1][0].includes("省略主语"),mode!=="doubled");
  }
});

test("paper references share opaque slots with equations without entering the reply as raw markup", () => {
  const text = "See (Mills and Li, 2019) for ⟪FOLIO:3⟫ and (Yuan et al., 2019; Chen, 2022).";
  const setup = (retry?: MarkerError) => new TranslationExchange(
    { ...settings, customModel: "general" }, [{id:"1", text, layout:"m"}], "document", () => {}, () => {}, {genre:"academic"}, retry);
  const exchange = setup();
  assert.equal(exchange.input, "See [0] for [1] and [2].");
  assert.deepEqual(exchange.finish("见[0]中的[1]和[2]。"), [{ id:"1",
    text:"见(Mills and Li, 2019)中的⟪FOLIO:3⟫和(Yuan et al., 2019; Chen, 2022)。" }]);
  for (const bad of ["漏[1][2]","调换[2][1][0]","重复[0][0][1][2]","未知[0][1][2][3]"]) {
    assert.throws(() => exchange.finish(bad), MarkerError);
  }
  const retry = setup(new MarkerError(true));
  assert.equal(retry.input,"See FMLA for FMLB and FMLC.");
  assert.throws(() => retry.finish("仅有FMLB。"), MarkerError);
  assert.deepEqual(retry.finish("见FMLA中的FMLB和FMLC。"), exchange.finish("见[0]中的[1]和[2]。"));
});

test("only plain paper text gains references, without echoing unfinished aliases during streaming", () => {
  const text = "Results (Wu et al. 2007) show a reduction.";
  const collected: string[] = [];
  const create = (genre: "academic"|"news", target = text) => new TranslationExchange(
    { ...settings, customModel: "general" }, [{id:"1",text:target}], "document", items=>collected.push(items[0].text), () => {}, {genre});
  assert.equal(create("news").input,text);
  assert.equal(create("academic",text+" [0]").input,text+" [0]");
  const exchange = create("academic");
  assert.equal(exchange.input, "Results (REF1) show a reduction.");
  for (const c of "结果（REF1）显示有下降。") exchange.append(c);
  for (const value of collected) assert.doesNotMatch(value, /[（R]/u);
  assert.equal(exchange.finish()[0].text, "结果(Wu et al. 2007)显示有下降。");
});

test("citation repair never silently downgrades to unvalidated prose on a variable collision", () => {
  const block = { id:"1", text:"The FML example (Tang et al. 2023) has 4 steps." };
  const failure = new MarkerError(true);
  assert.throws(() => new TranslationExchange({ ...settings, customModel:"general" }, [block],
    "document", () => {}, () => {}, {genre:"academic"}, failure), e=>e === failure);
  const dedicated = new TranslationExchange(settings, [block], "document", () => {}, () => {}, {genre:"academic"});
  assert.match(dedicated.input, /请原样保留标记。/);
  assert.doesNotMatch(dedicated.input, /2023/);
  assert.throws(() => dedicated.finish("示例共 4 步。"), MarkerError);
});

test("references are checked by identity in both widths, with collisions kept literal", () => {
  const first = "(Klein, 2017)", second = "(López et al., 2006)";
  const pair = "See " + first + " and " + second + ".";
  const create = (text:string, heading="") => new TranslationExchange(
    {...settings,customModel:"general"}, [{id:"s",text}], "document", () => {}, () => {}, {genre:"academic",heading});
  const ex = create(pair);
  assert.match(ex.input, /See \(REF1\) and \(REF2\)\./);
  for (const result of ["见(REF1)和（REF2）。", "见（REF1)和(REF2）。"]) {
    assert.equal(ex.finish(result)[0].text, "见" + first + "和" + second + "。");
  }
  for (const bad of ["(REF2)(REF1)", "(REF1)（REF1）(REF2)", "(REF3)(REF2)", "(REF1)REF2", "(REF1)(REF2)REF3"]) {
    assert.throws(()=>ex.finish(bad), MarkerError);
  }
  assert.match(create("REF1: " + pair).input, /REF1: See \[0\] and \[1\]/);
  assert.match(create(pair,"See （REF2）").input, /See \[0\] and \[1\]/);
});

test("only a failed local reference can retry its numbers, once and with all checks active", async () => {
  const block = { id:"s",text:"Loss declined by 15% (Luo et al. 2014)." };
  for (const mode of ["ok", "error", "remote", "unmarked", "lan"]) {
    const inputs:string[] = [];
    const api = new ModelProviders(auth,async (_,init)=>{
      const {messages} = JSON.parse(String(init?.body));
      inputs.push(messages[1].content);
      assert.equal(messages[0].content.includes("数值和百分号"), inputs.length === 2);
      if (inputs.length === 1) return response("损耗减少了5%" + (mode==="unmarked" ? "" : "（REF1）") + "。");
      return response(mode==="error" ? "损耗减少了5%FMLA。" : "损耗减少了15%FMLA。");
    });
    const customBaseUrl = mode==="remote" ? "https://example.org/v1" : mode==="lan" ? "http://192.168.1.2" : settings.customBaseUrl;
    const pending = api.translate({...settings,customModel:"general",customBaseUrl},
      [block], new AbortController().signal, () => {}, undefined, "document", {genre:mode==="unmarked"?"article":"academic"});
    if (mode==="ok") assert.equal((await pending)[0].text,"损耗减少了15%(Luo et al. 2014)。");
    else await assert.rejects(pending,{code:"VALUE_CHANGED"});
    assert.equal(inputs.length, mode==="ok" || mode==="error" ? 2 : 1);
    if (inputs[1]) assert.match(inputs[1], /FMLA/);
  }
});

test("retrying a paper with mixed symbols keeps the register and glossary without the neighbouring equations", () => {
  const local = {...settings,customModel:"local",glossary:"time=时长"};
  const sample = {id:"1",text:"The time ⟪FOLIO:1⟫ was confirmed (Reed et al., 2001).",layout:"m"};
  const context = {genre:"academic" as const,previous:["Preceding evidence in 2018."],polish:true};
  const exchange = (retry?:MarkerError) => new TranslationExchange(local,[sample],"document",()=>{},()=>{},context,retry);
  assert.match(exchange().input,/Preceding/);
  const retry = exchange(new MarkerError());
  assert.doesNotMatch(retry.input,/Preceding/);
  assert.match(retry.prompt,/时长/);
  assert.match(retry.prompt,/verify|译审/);
  assert.equal(retry.finish("据FMLB确认时长为FMLA。")[0].text,"据(Reed et al., 2001)确认时长为⟪FOLIO:1⟫。");
});
