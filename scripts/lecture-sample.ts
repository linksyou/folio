import { open, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "playwright";

/** Real, user-provided course media on a synthetic HTML5 origin. Do not
 * bundle the course, record its dialogue or require remote accounts. */
export async function serveLecture(page:Page, dir:string) {
  const file = resolve(dir,"lecture0-360p.mp4");
  const { size } = await stat(file);
  await page.route("https://folio.test/**", async route => {
    const r = route.request();
    if (r.url() === "https://folio.test/lecture") {
      return route.fulfill({contentType:"text/html", body:`<!doctype html><html lang="en"><meta charset="utf-8">
        <title>CS50 · Week 0</title>
        <style>
        body{background:#161a1a;color:white;margin:0;font:18px/1.5 system-ui}
        main{width:min(90%,1040px);margin:6vh auto}
        header{display:flex;justify-content:space-between;margin-bottom:20px}
        video{display:block;background:black;width:100%;aspect-ratio:16/9}small{opacity:.6}
        </style><main><header>CS50 · Scratch <small>Harvard University · 2024</small></header>
        <video muted controls playsinline preload="auto" src="/lecture.mp4"></video></main>`});
    }
    if (r.url() !== "https://folio.test/lecture.mp4") return route.abort();
    const range = /^bytes=(\d+)-(\d*)$/.exec(r.headers().range || "");
    const start = Number(range?.[1] || 0);
    const end = Math.min(start+2_097_151, Number(range?.[2] || size-1), size-1);
    if (start>end) return route.fulfill({status:416});
    const handle = await open(file, "r");
    try {
      const data = Buffer.alloc(end-start+1);
      const {bytesRead} = await handle.read(data,0,data.length,start);
      await route.fulfill({
        status:206, headers:{"accept-ranges":"bytes","content-range":`bytes ${start}-${start+bytesRead-1}/${size}`},
        contentType:"video/mp4",body:data.subarray(0,bytesRead),
      });
    } finally { await handle.close(); }
  });
}
