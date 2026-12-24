import { PageTranslator } from "../../src/extension/page/PageTranslator.js";
function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }

export async function rootsRegression() {
  document.body.innerHTML = `<main><p>The primary document has one paragraph of its own.</p></main>
    <section id="open"></section><section id="closed"></section><section id="hidden" hidden></section>
    <form><section id="editor"></section></form>`;
  function component(id: string, text: string) {
    const root = document.getElementById(id)!.attachShadow({ mode: id === "closed" ? "closed" : "open" });
    root.innerHTML = "<article><p>" + text + "</p></article>";
    return root;
  }
  const shadow = component("open", "Open web component with a second independent paragraph.");
  for (const id of ["closed","hidden","editor"]) component(id, "PRIVATE text in a hidden or inaccessible component.");
  const nested = shadow.appendChild(document.createElement("div")).attachShadow({mode:"open"});
  nested.innerHTML = "<p>This is an article within another web component.</p>";
  async function frame(sandbox = false) {
    const iframe = document.createElement("iframe");
    if (sandbox) iframe.setAttribute("sandbox","allow-same-origin");
    iframe.srcdoc = `<main><p>${sandbox ? "PRIVATE isolated frame." : "Embedded article available from the same site."}</p></main>`;
    await new Promise<void>(resolve => { iframe.onload = () => resolve(); document.body.append(iframe); });
    return iframe;
  }
  const child = await frame();
  await frame(true);
  const cross = document.createElement("iframe");
  cross.src = "https://elsewhere.test/other";
  await new Promise<void>(resolve => { cross.onload = () => resolve(); document.body.append(cross); });
  check(cross.contentDocument === null, "cross-origin isolation not exercised");
  const calls: string[] = [];
  const engine = new PageTranslator(document, {
    async translate(_job, _revision, blocks, opts) {
      check(blocks.length === 1, "mixed roots in a provider batch");
      check(!opts?.contexts?.[0].previous, "shared context across roots");
      calls.push(...blocks.map(b=>b.text));
      return {ok:true, result:blocks.map(b=>({id:b.id,text:"已译 " + b.text}))};
    },
    async cancel() {},
  });
  try {
    engine.setSchedule({workers:2, useContext:true});
    engine.setDisplayMode("translation-only");
    engine.handle("start","roots","s");
    await engine.whenIdle();
    const translated = (root: ParentNode) => root.querySelector<HTMLSpanElement>(".folio-translation");
    const surfaces = [document,shadow,nested,child.contentDocument!];
    check(calls.length === 4 && !calls.join("").includes("PRIVATE"), "unexpected nested sources: " + JSON.stringify(calls));
    for (const root of surfaces) check(translated(root)?.isConnected, "missing rendering surface");
    shadow.querySelector("p")!.firstChild!.textContent = "The source was edited in the open component.";
    await engine.whenIdle();
    check(translated(shadow)?.textContent?.includes("edited"), "shadow edit missed");
    await new Promise<void>(resolve => {
      child.onload = () => resolve();
      child.srcdoc = "<main><p>New text after an embedded navigation.</p></main>";
    });
    await engine.whenIdle();
    check(translated(child.contentDocument!)?.textContent?.includes("navigation"), "frame navigation missed");
    engine.handle("restore");
    await engine.whenIdle();
    check(!translated(shadow) && !translated(nested) && !translated(child.contentDocument!), "restore missed child trees");
    check(shadow.querySelector("p")?.textContent?.includes("edited"), "stale source after restore");
    return { name: "roots", calls: calls.length };
  } finally { engine.dispose(); }
}
