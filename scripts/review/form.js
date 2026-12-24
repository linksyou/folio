"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const {hash, documents, pairs} = JSON.parse($("samples").textContent);
  const schema = "folio-review-1";
  const names = {technical:"技术", news:"新闻", academic:"论文", literature:"文学", dialogue:"对话"};
  const choices = new Map([["A","选 A"], ["tie","相当"], ["B","选 B"], ["both","都有误"]]);
  const runs = new Map();
  let current = pairs[0], dirty = false;

  function el(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  const rated = p => Boolean(runs.get(p.id)?.preference);
  const subset = () => pairs.filter(p => (!$("genre").value || p.genre === $("genre").value)
    && (!$("todo").checked || p === current || !rated(p)));
  function progress() {
    const items = subset();
    const at = items.indexOf(current);
    const count = pairs.filter(rated).length;
    $("count").textContent = "已评 " + count + " / " + pairs.length;
    $("progress").value = count;
    $("page").textContent = (at + 1) + " / " + items.length;
    $("prev").disabled = at <= 0;
    $("next").disabled = at + 1 >= items.length;
  }
  function edit() {
    dirty = true;
    $("status").textContent = "";
  }

  function passage(container, value) {
    container.replaceChildren();
    for (const part of (value || "").split(/(⟪FOLIO:\d+⟫)/)) {
      const marker = current.markers?.find(m => m.token === part);
      container.append(marker ? el("code", marker.text) : part);
    }
  }

  function column(side, row) {
    const article = el("article");
    const translated = el("p");
    passage(translated, current[side]);
    const scores = el("div", null, "metrics");
    ["信","达","雅"].forEach((name, index) => {
      const label = el("label", name);
      const select = el("select");
      select.setAttribute("aria-label", side + " " + name);
      select.add(new Option("–", ""));
      for (let i=0; i<=5; i++) select.add(new Option(String(i), String(i)));
      select.value = row[side][index] ?? "";
      select.onchange = () => {
        row[side][index] = select.value === "" ? null : Number(select.value);
        edit();
      };
      label.append(select);
      scores.append(label);
    });
    const serious = el("input");
    serious.type = "checkbox";
    serious.setAttribute("aria-label", side + " 严重误译");
    serious.checked = Boolean(row[side][3]);
    serious.onchange = () => {
      row[side][3] = Number(serious.checked);
      edit();
    };
    const label = el("label");
    label.append(serious, "严重误译");
    article.append(el("h2", side), translated, scores, label);
    return article;
  }

  function render() {
    progress();
    $("note").hidden = !current;
    $("choice").replaceChildren();
    $("pair").replaceChildren();
    $("context").open = false;
    $("context").hidden = true;
    $("source").textContent = "";
    $("previous").textContent = "";
    if (!current) {
      $("title").textContent = "这一组已评完";
      return;
    }
    const {id, genre, source, context} = current;
    const row = runs.get(id) ?? {id,A:[null,null,null,0],B:[null,null,null,0],preference:"",why:""};
    runs.set(id,row);
    $("title").textContent = (names[genre] || genre) + "  /  " + context.heading;
    passage($("source"), source);
    if (context.previous?.length) {
      $("context").hidden = false;
      $("previous").textContent = context.previous.join("\n");
    }
    const cards = {A:column("A",row), B:column("B",row)};
    $("pair").append(cards.A,cards.B);
    const mark = () => {
      for (const el of $("choice").children) el.setAttribute("aria-pressed", String(el.value === row.preference));
      for (const side in cards) cards[side].classList.toggle("chosen", side === row.preference);
      progress();
    };
    for (const [choice,name] of choices) {
      const button = el("button", name);
      button.value = choice;
      button.onclick = () => {
        row.preference = row.preference === choice ? "" : choice;
        edit();
        mark();
      };
      $("choice").append(button);
    }
    mark();
    $("note").value = row.why;
    $("note").oninput = () => {
      row.why = $("note").value;
      edit();
    };
  }
  function step(delta) {
    const items = subset();
    const next = items[items.indexOf(current)+delta];
    if (!next) return;
    current = next;
    render();
    $("title").focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  function reset() {
    current = null;
    current = subset()[0];
    render();
  }
  $("title").tabIndex = -1;
  $("prev").onclick = () => step(-1);
  $("next").onclick = () => step(1);
  $("genre").onchange = $("todo").onchange = reset;
  $("genre").hidden = new Set(pairs.map(p => p.genre)).size === 1;
  $("genre").add(new Option("全部",""));
  for (const doc of documents) {
    $("genre").add(new Option(names[doc.genre] || doc.genre, doc.genre));
    const link = el("a",doc.title);
    link.href = doc.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    $("credits").append(link, " · " + doc.attribution, el("br"));
  }
  window.addEventListener("keydown", e => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.target.matches("textarea,input,select")) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      step(e.key === "ArrowRight" ? 1 : -1);
    }
  });

  $("save").onclick = () => {
    const data = {schema, hash, current:current?.id, rows:[...runs.values()]};
    const link = el("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
    link.download = "Folio-" + hash.slice(0,8) + "-review.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    $("status").textContent = "请确认已下载评审文件";
    dirty = false;
  };
  function valid(s) {
    return Array.isArray(s) && s.length === 4 && [0,1].includes(s[3])
      && s.slice(0,3).every(n => n === null || (Number.isInteger(n) && n >= 0 && n <= 5));
  }
  $("import").onclick = () => $("file").click();
  $("file").onchange = async () => {
    const file = $("file").files[0];
    $("file").value = "";
    if (!file) return;
    try {
      if (file.size > 2000000) throw Error();
      const data = JSON.parse(await file.text());
      if (data.schema !== schema || data.hash !== hash || !Array.isArray(data.rows)) throw Error();
      const rows = new Map();
      for (const {id,A,B,preference,why} of data.rows) {
        if (!pairs.some(p => p.id === id) || rows.has(id) || !valid(A) || !valid(B)
          || !(choices.has(preference) || preference === "") || typeof why !== "string" || why.length > 2000) throw Error();
        rows.set(id,{id,A,B,preference,why});
      }
      if (dirty && !confirm("载入文件将替换未保存的评审。继续吗？")) return;
      runs.clear();
      rows.forEach((row,id) => runs.set(id,row));
      $("genre").value = "";
      $("todo").checked = false;
      current = pairs.find(p => p.id === data.current) ?? pairs.find(p => !rated(p)) ?? pairs[0];
      dirty = false;
      render();
      $("status").textContent = "已载入评审";
    } catch { $("status").textContent = "文件与本次对读不匹配"; }
  };
  window.addEventListener("beforeunload", e => {
    if (dirty) { e.preventDefault(); e.returnValue = true; }
  });
  $("progress").max = pairs.length;
  render();
})();
