import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const invoke = (task:string, ...args:string[]) =>
  promisify(execFile)(process.execPath, ["--import","tsx","scripts/review/"+task+".ts",...args]);

test("offline review keeps the key out, binds the export and counts only paired scores",async t=>{
  const dir = await mkdtemp(join(tmpdir(),"folio-ballot-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file = (name:string)=>join(dir,name);
  const source = "</script><script id=untrusted>throw Error()</script>";
  const pairs = JSON.stringify(["one","two","three","four"].map(id=>({
    id, genre:"technical", source, context:{heading:"Sample"}, A:"甲", B:"乙", secret:"exclude-this-field",
  })));
  const hash = createHash("sha256").update(pairs).digest("hex");
  const input = JSON.parse(pairs) as {id:string;genre:string}[];
  const key = input.map(({id},index)=>({id,A:index%2?"candidate":"baseline",B:index%2?"baseline":"candidate"}));
  const manifest = {documents:[{url:"https://example.org",genre:"technical",title:"Sample",attribution:"Fixture"}],
    samples:input.map(({id,genre})=>({id,genre,text:source}))};
  await writeFile(file("pairs.json"),pairs);
  await writeFile(file("key.json"),JSON.stringify(key));
  await writeFile(file("inputs.json"),JSON.stringify(manifest));
  await invoke("build",file("inputs.json"),file("pairs.json"),file("form.html"));
  const html = await readFile(file("form.html"),"utf8");
  assert(!/exclude-this-field|<script id=untrusted>|"baseline"|"candidate"/.test(html));
  const payload = JSON.parse(html.split('type="application/json">')[1].split("</script>")[0]);
  assert.equal(payload.hash,hash);
  assert.equal(payload.pairs[0].source,source);

  const rows = ["A","A","both",""].map((preference,index)=>({
    id:input[index].id,preference,A:[0,5,null,1],B:[3,4,null,0],why:"",
  }));
  const count = async (digest:string) => {
    await writeFile(file("review.json"),JSON.stringify({schema:"folio-review-1",hash:digest,rows}));
    return JSON.parse((await invoke("tally",dir,file("review.json"))).stdout);
  };
  const result = await count(hash);
  assert.equal(result.rated,3);
  assert.equal(result.pending,1);
  assert.deepEqual(result.preference,{baseline:1,candidate:1,both:1,tie:0});
  assert.deepEqual(result.severe,{baseline:2,candidate:1});
  assert.deepEqual(result.mean[0],{axis:"信",n:3,baseline:1,candidate:2});
  assert.deepEqual(result.mean[2],{axis:"雅",n:0,baseline:null,candidate:null});
  await assert.rejects(count("different-ballot"));
});

test("article review pairs the captured text, keeps missing rows and refuses warm or changed inputs", async t => {
  const dir = await mkdtemp(join(tmpdir(), "folio-article-pairs-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = (name: string) => join(dir, name);
  const write = (name: string, value: unknown) => writeFile(file(name), JSON.stringify(value));
  const passages = Array.from({length:100}, (_, i) => "An observation about the file at step " + i);
  const article = createHash("sha256").update(JSON.stringify(passages)).digest("hex");
  const source = "https://www.sqlite.org/atomiccommit.html";
  await write("article.json", { title: "Test", source, passages });
  const row = { article, version:"test", model:"private-model", metrics:{warm:false, completed:100},
    state: { done:passages.map(() => 5) }, texts:passages.map((_,i) => "初译" + i) };
  const next = {...row, metrics:{warm:false, completed:99}, texts:passages.map((_,i) => i ? "改译" + i : "")};
  await write("one", row);
  await write("two", next);
  const run = (out:string) => invoke("article", file("one"), file("two"), file(out));
  await run("sealed");
  const body = await readFile(file("sealed/pairs.json"), "utf8");
  assert(!/private-model|baseline|candidate/.test(body));
  const pairs = JSON.parse(body);
  assert.equal(pairs.length, 100);
  assert.deepEqual([pairs[0].A, pairs[0].B].sort(), ["", "初译0"]);
  assert.deepEqual(new Set([pairs[75].A, pairs[75].B]), new Set(["初译75", "改译75"]));
  await assert.rejects(run("sealed"), /EEXIST/);
  assert.equal(await readFile(file("sealed/pairs.json"), "utf8"), body);
  await write("two", {...row, metrics:{warm:true, completed:100}});
  await assert.rejects(run("warm"), /initial translation/);
  await write("two", {...row, article:"different"});
  await assert.rejects(run("changed"));
});
