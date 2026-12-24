import type { Route } from "playwright";
import { strToU8, zipSync } from "fflate";

export const story = [
  ["A morning on the lake", "湖上的清晨"],
  ["We reached the lake just before sunrise. The only sound was the wash of water against the wooden pier.", "日出前，我们赶到了湖边。四周静悄悄的，只有湖水轻拍着木栈桥。"],
  ["Across the water, the first light caught the edge of the hills and slowly turned the clouds pink.", "湖对岸，晨光掠过山脊，云朵渐渐染上了粉色。"],
  ["For a few minutes nobody spoke. Even the birds seemed to be listening.", "有那么几分钟，谁也没说话。连鸟儿似乎都在侧耳倾听。"],
  ["By the time the sun cleared the ridge, the little ferry was already on its way.", "等太阳升过山脊，小渡船已经出发了。"],
  ["A breeze turned the pages of the book I had left on the bench.", "微风吹过，翻动了我落在长椅上的那本书。"],
];
export const dialogue = [
  ["Look, the sun is coming up.", "看，太阳出来了。"],
  ["Let's stay a little longer.", "再待一会儿吧。"],
  ["Can you hear the birds?", "听见鸟叫了吗？"],
  ["The first ferry leaves at seven.", "头班渡船七点开。"],
  ["We still have time.", "还来得及。"],
  ["What a view!", "真美啊！"],
];
export const dict = Object.fromEntries([...story, ...dialogue, ["A quiet morning", "静谧的清晨"],
  ["⟪FOLIO:0⟫Read the timetable⟪FOLIO:1⟫ before taking the ⟪FOLIO:2⟫.", "请先⟪FOLIO:0⟫查看时刻表⟪FOLIO:1⟫，再调用 ⟪FOLIO:2⟫。"]]);
export const vtt = "WEBVTT\n\nNOTE keep-local\nDo not send this note\n\n" + dialogue.map(([line], i) =>
  `line-${i}\n00:00:${String(i * 3).padStart(2,"0")}.000 --> 00:00:${String(i * 3 + 3).padStart(2,"0")}.000 align:center\n${line}\n`).join("\n");
export const markdown = `---
author: keep-local
---
# A morning on the lake

${story[1][0]}

${story[2][0]}

${story[3][0]}

${story[4][0]}

${story[5][0]}

[Read the timetable](https://example.org/keep-local) before taking the `+"`ferry.keep-local()`"+`.

~~~js
const secret = "keep-local";
~~~
`;
export const docx = zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
  "word/document.xml": strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A quiet </w:t></w:r><w:r><w:t>morning</w:t></w:r></w:p><w:p><w:del><w:r><w:t>keep-local</w:t></w:r></w:del><w:r><w:t>${story[2][0]}</w:t></w:r></w:p></w:body></w:document>`),
});
export const epub = zipSync({
  mimetype: strToU8("application/epub+zip"),
  "META-INF/container.xml": strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="Book/novel.opf"/></rootfiles></container>'),
  "Book/novel.opf": strToU8('<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>'),
  "Book/a.xhtml": strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${story[1][0]}</p></body></html>`),
  "Book/b.xhtml": strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body><script>keep-local</script><img src="https://folio.test/keep-local" /><h1>A quiet morning</h1></body></html>'),
});

export function html(main: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
  <style>
    *{box-sizing:border-box}body{margin:0;color:#222f42;font:18px/1.65 Georgia,serif;background:#fff}
    main{width:min(760px,100% - 48px);margin:48px auto} h1{font-size:32px;line-height:1.35}
    nav,small{font:13px/1.6 system-ui;color:#526175}nav{display:flex;gap:24px;align-items:center;justify-content:space-between;padding:14px 5vw;border-bottom:1px solid #dce1e7}
    p{margin:22px 0}a{color:#2757a3}pre{font:14px/1.6 monospace;background:#f4f6f9;padding:18px}video{display:block;width:100%}
    .html5-video-player,.bpx-player-container{position:relative}.caption-window,.bpx-player-subtitle-wrap{position:absolute;bottom:10%;left:50%;transform:translateX(-50%);background:#111e;color:white;font:20px/1.5 system-ui;padding:0 6px}
    @media(prefers-color-scheme:dark){body{background:#161b23;color:#f2f4f7}nav,small{color:#b8c4d9}pre{background:#252935}}
  </style>
  <nav><b>Field notes</b> <span>Stories &nbsp; / &nbsp; The lake</span></nav><main>${main}</main></html>`;
}
export const article = `<article class="markdown-body"><h1>${story[0][0]}</h1>${story.slice(1,4).map(([t])=>`<p>${t}</p>`).join("")}<pre>const sunrise = "06:14";</pre><p>${story[4][0]}</p></article><aside><input aria-label="Reply"></aside>`;
export const movie = `<h1>${story[0][0]}</h1><div class="html5-video-player"><video playsinline muted preload="auto" src="/lake.webm"></video></div>`;

export function serveClip(route: Route, clip: Buffer) {
  const [from, to] = (route.request().headers().range?.split("=")[1] ?? "0-").split("-");
  const start = Number(from), end = to ? Number(to) : clip.length - 1;
  return route.fulfill({ status: 206, contentType: "video/webm",
    headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${clip.length}` },
    body: clip.subarray(start, end + 1) });
}
