import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownFile } from "../src/extension/files/markdown.js";
import { simpleMarkdown } from "../src/extension/files/simple-markdown.js";
import { exportFile, readingSource } from "../src/extension/files/document.js";
import { markdown } from "./fixtures/reading.js";

test("fast Markdown matches full offsets, masks, previews and exports in several scripts", () => {
  const phrases = ["A long morning", "朝の読書", "La mañana", "Deux rives", "短い文", "Ein Boot", "هل وصلت", "석양"];
  const pieces = phrases.flatMap((phrase, i) => [phrase, "*"+phrase+"*", "**"+phrase+"**", "["+phrase+"](private/notes-"+i+".html)"]);
  const samples = pieces.flatMap((a, i) => pieces.map((b, j) =>
    (i % 3 === 0 ? "#".repeat(j % 6 + 1) + " " : "") + a + " · " + b + "。"));
  const raw = "\n" + samples.join("\n\n") + "\n";
  const fast = simpleMarkdown(raw)!;
  const full = markdownFile(raw);
  assert(fast);
  assert.deepEqual(fast, full);
  assert.equal(fast.passages.length, 1024);
  assert(fast.passages.every(p => !p.input.includes("private/") && !readingSource(p).includes("private/")));
  const translated = new Map(full.passages.map((p, i) => [i, p.input + "译文"]));
  for (const bilingual of [true, false]) {
    assert.equal(exportFile(fast, translated, bilingual), exportFile(full, translated, bilingual));
  }
});

test("unsupported Markdown anywhere falls back as a whole, including local-only content", () => {
  for (const special of [markdown, "~~~js\nprivate\n~~~  ", "# A ##", "##", "Front\n===", "image ![private](photo.png)",
    "p\n\n  a", "- a", " - b", "   > c", "[ref]: private", "*unclosed", "drop **space **",
    "a *b **nested***", "a \\\\*b*", "a &amp; b", "a <br>", "x\ny", "| City |", "_____", "---", "***", "1. b",
    "2) item", "+ x", "~~~", "    password", "$x+y$", "x @ y", "mail a@example.org", "new https://example.org",
    "Read [a](file with spaces)", "see [a][b]", "bad" + "\x60" + "code", "a \tb", "a **small**word", "a **half*"]) {
    assert.equal(simpleMarkdown("Intro text.\n\n" + special + "\n\nLast page."), undefined, special);
  }
});

test("only standalone fences with an exact closing line take the fast path", () => {
  for (const fence of ["~~~", "\x60\x60\x60"]) {
    for (const body of ["", " const name = 10;", "\nconsole.log(x);\n\n", "# title\n\t<private>\n\n密钥", "foo~bar"]) {
      const raw = ["Intro", "", fence + "ts", body, fence, "", "End"].join("\n");
      const fast = simpleMarkdown(raw)!;
      assert.deepEqual(fast, markdownFile(raw));
      assert.equal(fast.passages[1].input, "");
      assert.equal(fast.passages[1].code, true);
    }
    const privateNote = ["Intro", "", fence + "js", "private", fence, "", "End"].join("\n");
    const doc = simpleMarkdown(privateNote)!;
    assert.deepEqual(doc, markdownFile(privateNote));
    assert(!doc.passages.some(p => p.input.includes("private")));
    const empty = [fence, fence].join("\n");
    assert.deepEqual(simpleMarkdown(empty), markdownFile(empty));
    for (const close of ["", "  " + fence, fence + "more", fence + " ", "private " + fence, fence + fence]) {
      assert.equal(simpleMarkdown([fence + "js", "local", close, "", "more"].join("\n")), undefined);
    }
  }
});

test("standalone pipe tables preserve every cell boundary, link and bilingual separator", () => {
  for (const end of ["", "\n", "\n\nNext paragraph."]) {
    for (const cells of [
      ["City", "温度", "Notes"],
      ["**A**", "*朝*", "[Walk](local/page)"],
      ["One", "", "三"],
      ["", "", "other"],
    ]) {
      const head = "| " + cells.join(" | ") + " |";
      const data = [
        "Before.", "", head, "| :------ | :---: | ---: |",
        "| [City](notes/private) | 12.4 C | One, two |",
        "| **Plain** | | New York |", "||七|[Photo](photo.jpg)|", head,
      ].join("\n") + end;
      const full = markdownFile(data);
      const simple = simpleMarkdown(data)!;
      assert.deepEqual(simple, full);
      assert(simple.passages.every(row => !row.input.includes("notes/private")));
      const translated = new Map(full.passages.map((p, i) => [i, p.input + "译文|说明"]));
      for (const bilingual of [true, false]) {
        assert.equal(exportFile(simple, translated, bilingual), exportFile(full, translated, bilingual));
      }
    }
    const minimal = "First.\n\n| Heading |\n| --- |" + end;
    assert.deepEqual(simpleMarkdown(minimal), markdownFile(minimal));
  }
});

test("ambiguous tables, private code, escaped pipes and extensions use the full parser", () => {
  for (const row of ["| a | b |", "| a \\| b |", "| `private` |", "| a &amp; b |", "plain line", "  | a |",
    "| ![image](name) |", "| <b>bold</b> |", "| see [file](a|b) |", "| https://host/file |", "| @user |", "| one | "]) {
    assert.equal(simpleMarkdown("| Heading |\n| --- |\n" + row + "\n\nBody."), undefined, row);
  }
  for (const head of ["| A | B |", "| incomplete", "| \tCell |", "| A | |"]) {
    assert.equal(simpleMarkdown(head + "\n| --- |\n| OK |"), undefined);
  }
  assert.equal(simpleMarkdown("| A |\n| -- |\n| OK |"), undefined);
});

test("link destinations stay in local reading tokens and follow the correct label", () => {
  const line = "Use [east](https://maps.test/a) or [west](https://maps.test/b).";
  const fast = simpleMarkdown(line);
  assert.deepEqual(fast, markdownFile(line));
  const item = fast!.passages[0];
  assert.equal(readingSource(item), "Use east or west.");
  assert(!item.input.includes("maps.test"));
  assert.deepEqual(item.readingTokens?.map(t => t.href), ["https://maps.test/a", undefined, "https://maps.test/b", undefined]);
  const title = markdownFile('An [island](https://maps.test/a_(b) "The shore") awaits.').passages[0];
  assert.equal(title.readingTokens?.[0].href, "https://maps.test/a_(b)");
  assert.equal(readingSource(title), "An island awaits.");
  assert(!title.input.includes("maps.test") && !title.input.includes("shore"));
});
