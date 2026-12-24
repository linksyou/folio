import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelProviders } from "../src/host/providers.js";
import type { Settings } from "../src/host/settings.js";

const first = "⟪FOLIO:3⟫", second = "⟪FOLIO:4⟫";
const sample = `With the method of [17], combine ${first} with ${second}.`;
const expected = `按 [17] 的方法将 ${first} 和 ${second} 合并。`;

function setup(replies: string[], remote = false) {
  const calls: string[][] = [];
  const settings: Settings = {
    provider: "custom", customModel: "local", chatgptModel: "", revision: "1", apiKey: "",
    targetLanguage: "zh-CN", customBaseUrl: remote ? "https://example.org/v1" : "http://127.0.0.1:7777/v1",
  };
  const provider = new ModelProviders({accessToken:async () => "unused"}, async (_,init) => {
    const {messages} = JSON.parse(String(init!.body));
    calls.push(messages.map((m:{content:string})=>m.content));
    return Response.json({choices:[{finish_reason:"stop",message:{content:replies[calls.length-1]}}]});
  });
  return {
    calls,
    run(text=sample, layout?:string, academic=true) {
      return provider.translate(settings,[{id:"one",text,layout}],new AbortController().signal,()=>{},undefined,
        "document",{genre:academic?"academic":"article",previous:["The procedure is temporary."]});
    }
  };
}

test("literal paper markers can recover with disjoint variable names on local failure", async () => {
  const ok=setup([expected]);
  assert.equal((await ok.run())[0].text,expected);
  assert.equal(ok.calls.length,1);
  for (const layout of [undefined, "mm"]) {
    const repair=setup(["按[17] 的方法合并。","按 [17] 的方法将 FMLA 和 FMLB 合并。"]);
    assert.equal((await repair.run(sample,layout))[0].text,expected);
    assert.equal(repair.calls.length,2);
    if (!layout) assert.deepEqual(repair.calls[0], ok.calls[0]);
    assert(repair.calls[0][1].includes(first));
    assert(repair.calls[0][1].includes("The procedure is temporary."));
    // Only fixed runs drop the previous sentence. A plain math-only
    // layout can use the reference without being forced into source order.
    assert.equal(repair.calls[1][1].includes("The procedure is temporary."), !!layout);
    assert(repair.calls[1][0].includes("FML"));
    assert(repair.calls[1][1].includes("[17]") && repair.calls[1][1].includes("FMLB"));
  }
});

test("the reference stays available when a paper only has an author and year", async () => {
  const repair = setup(["未能定位出处。", "这一结论仍然成立 FMLA。"]);
  const [item] = await repair.run("The conclusion holds (Curtis et al. 2020).");
  assert.equal(item.text, "这一结论仍然成立 (Curtis et al. 2020)。");
  assert.equal(repair.calls.length, 2);
  assert(repair.calls.every(([, input]) => input.includes("The procedure is temporary.")));
});

test("a fixed run may not switch order, and the new fallback never adds a cloud call", async () => {
  const flipped="按 [17] 的方法将 FMLB 和 FMLA 合并。";
  const fixed=setup(["错误", flipped]);
  await assert.rejects(fixed.run(),{code:"INVALID_RESPONSE"});
  assert.equal(fixed.calls.length,2);
  const math=setup(["错误",flipped]);
  assert.equal((await math.run(sample,"mm"))[0].text,flipped.replace("FMLB",second).replace("FMLA",first));
  const remote=setup(["丢失格式。"],true);
  await assert.rejects(remote.run(),{code:"INVALID_RESPONSE"});
  assert.equal(remote.calls.length,1);
});

test("a variable collision, other prose or an injected placeholder cannot trigger another raw call", async () => {
  for (const [source,academic] of [[sample+" FMLA",true],[sample,false],["Plain paper paragraph.",true]] as const) {
    const check=setup(["意外标记 ⟪FOLIO:8⟫。"]);
    await assert.rejects(check.run(source,undefined,academic),{code:"INVALID_RESPONSE"});
    assert.equal(check.calls.length,1);
  }
});
