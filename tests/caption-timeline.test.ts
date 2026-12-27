import {test} from "node:test";
import assert from "node:assert/strict";
import {JSDOM} from "jsdom";
import {chineseSource, sameTrackLanguage, unavailableCaption} from "../src/extension/page/youtube-language.js";
import {CaptionTimeline, jsonTimeline, localTimeline, phrases, trackLimit} from "../src/extension/page/caption-timeline.js";
import {segments,transcriptTimeline} from "../src/extension/page/transcript.js";
import {watchLink} from "../src/extension/video-resume.js";
import {sameVideoPage,trackAsset} from "../src/extension/page/player-track.js";

test("YouTube · explain empty responses without echoing raw track parameters", () => {
  assert.equal(unavailableCaption(), "还没读到字幕");
  assert.equal(unavailableCaption("en-US"), "未读到英语字幕");
  assert.equal(unavailableCaption("zh-Hans"), "未读到中文字幕");
  assert.equal(unavailableCaption("bad.value"), "未读到所选字幕");
});

test("YouTube · reconcile late and early captions only with their own timed words", () => {
  const cues = [
    {start:0,end:3,text:"The first line."},
    {start:3,end:6,text:"The next line."},
    {start:6,end:8,text:"The first line."},
    {start:10,end:12,text:"Part of the last line."},
  ];
  const track = new CaptionTimeline("youtube",cues);
  assert.equal(track.forPlayer(2.95,"The next line."),cues[1]);
  assert.equal(track.forPlayer(3.65,"The first\nline."),cues[0]);
  assert.equal(track.forPlayer(4.85,"The first line.",cues[0]),cues[0]);
  assert.equal(track.forPlayer(6.1,"The first line.",cues[0]),cues[2]);
  assert.equal(track.forPlayer(8.4,"The first line."),cues[2]);
  assert.equal(track.forPlayer(11,"The first line."),undefined);
  assert.equal(track.forPlayer(11,"Different track"),undefined);
  assert.equal(track.forPlayer(11,"last line."),cues[3]);
  assert.equal(track.forPlayer(12.5),undefined);
  assert.equal(new CaptionTimeline("file",cues).forPlayer(2,"Different track"),cues[0]);
});

test("YouTube · explicit track language covers short names without merging the two Chinese scripts", () => {
  const timed = [{start:0, end:1, text:"Sam"}];
  const track = (lang: string) => new CaptionTimeline("youtube", timed, lang);
  for (const code of ["zh-CN", "zh-Hans", "zh-hans-SG"]) {
    assert(sameTrackLanguage(track(code), "zh-CN"));
    assert(!sameTrackLanguage(track(code), "zh-TW"));
  }
  for (const code of ["zh-TW", "zh-Hant", "zh-Hant-HK"]) {
    assert(sameTrackLanguage(track(code), "zh-TW"));
    assert(!sameTrackLanguage(track(code), "zh-CN"));
  }
  assert(sameTrackLanguage(track("en-US"), "en"));
  assert(!sameTrackLanguage(track("zh"), "zh-CN"));
  assert(!sameTrackLanguage(track("fr"), "en"));
  assert(!sameTrackLanguage(new CaptionTimeline("file", timed, "en"), "en"));
  assert(!sameTrackLanguage(undefined, "zh-CN"));
  const transcript = (text: string) => new CaptionTimeline("transcript", [{start:0,end:2,text}]);
  assert(chineseSource(transcript("聽說，這個問題仍舊沒有得到解決。"),"zh-CN"));
  assert(!chineseSource(transcript("今日は新しい言語について話します。"),"zh-CN"));
  assert(!chineseSource(transcript("42…"),"zh-CN"));
  assert(!chineseSource(transcript("This is an introduction."),"zh-CN"));
  assert(!chineseSource(transcript("这是我们的第一堂课。"),"fr"));
});

test("video identity · allow time links, stop on another video, episode, origin or unknown page", () => {
  const yt = new URL("https://www.youtube.com/watch?v=abc");
  assert(sameVideoPage(yt, yt.href + "&t=38&list=xyz"));
  for (const href of ["?v=xyz", "?list=abc", "/shorts/abc", "https://example.org/watch?v=abc"])
    assert(!sameVideoPage(yt, new URL(href,yt).href));
  const bv = new URL("https://www.bilibili.com/video/BV100/");
  assert(sameVideoPage(bv,bv.href+"?p=1&t=58"));
  assert(!sameVideoPage(bv,bv.href+"?p=2"));
  assert(!sameVideoPage(bv,bv.href+"?cid=7"));
  assert(!sameVideoPage(new URL("https://example.org/watch?v=abc"),"https://example.org/watch?v=abc&t=2"));
});

test("player asset · exact site, path, selected video and scheme, no credentials", () => {
  const page = new URL("https://www.youtube.com/watch?v=right");
  const yt = "https://www.youtube.com/api/timedtext?v=right&fmt=json3&lang=en&kind=asr";
  assert.deepEqual(trackAsset(new URL(yt),page),{site:"youtube",automatic:true,language:"en"});
  for (const invalid of [yt.replace("right","other"),yt.replace(".com",".com.example"),yt.replace("https:","http:"),
    yt.replace("//","//user:pwd@"),yt.replace("/api","/proxy/api"),yt.replace("fmt=json3","fmt=vtt")]) {
    assert.equal(trackAsset(new URL(invalid),page),undefined);
  }
  const bv = new URL("https://www.bilibili.com/video/BV100");
  const sub = new URL("https://aisubtitle.hdslb.com/bfs/ai_subtitle/clip.json");
  assert.equal(trackAsset(sub,bv)?.site,"bilibili");
  assert(!trackAsset(sub,page));
  assert(!trackAsset(new URL("https://i0.hdslb.com/archive.json"),bv));
  assert(!trackAsset(new URL("https://subtitle.bilibili.com.example/bfs/subtitle/file.json"),bv));
});

test("JSON3 · overlapping rolling captions, newline events, pauses and speaker turns", () => {
  const lines = [
    [500,2000,"We will"],[1200,2100," meet again."],[1810,10,"\n"],
    [3000,1500,"Where"],[3800,1600,"do we go?"],[5010,2000,"— The pier."],
  ].map(([tStartMs,dDurationMs,utf8])=>({tStartMs,dDurationMs,segs:[{utf8}]}));
  const t = jsonTimeline(JSON.stringify({events:lines}),"youtube",true,"en")!;
  assert.equal(t.at(.2),undefined);
  assert.equal(t.at(.5)?.text,"We will meet again.");
  assert.equal(t.at(3.5)?.text,"Where do we go?");
  assert.equal(t.at(5.01)?.text,"— The pier.");
  assert.equal(t.at(7.01),undefined);
  assert.equal(phrases([{text:"Hi",start:1,end:2},{text:"Hi",start:1.2,end:3}])[0].end,3);
});

test("Bilibili JSON · ignore metadata, keep fractional seconds and disjoint gaps", () => {
  const t=jsonTimeline(JSON.stringify({ author:"private",body:[
    {from:0,to:1.5,content:"<i>Wait.</i>"},{from:3.75,to:6,content:"What next?"},
    {from:9,to:6,content:"Malformed"},
  ]}),"bilibili",false)!;
  assert.equal(t.cues.length,2);
  assert.equal(t.at(0)?.text,"Wait.");
  assert.equal(t.at(1.5),undefined);
  assert.equal(t.at(3.75)?.text,"What next?");
  assert.equal(t.next(3.75),2);
  for(const text of ["", "broken", "{}", "x".repeat(trackLimit+1)]) assert(!jsonTimeline(text,"bilibili",false));
});

test("Transcript · excludes clocks, labels and chapter copy, divides only a long estimate", () => {
  const page=new JSDOM(`<div><h2>Skip this title</h2><transcript-segment-view-model>
    <div class="ytwTranscriptSegmentViewModelTimestamp">0:27</div><div>27 seconds</div>
    <span role="text">This is part one of the trip. We walk a little farther. This is the second part of the trip across the bridge.</span>
    </transcript-segment-view-model><ytd-transcript-segment-renderer><div class="segment-timestamp">0:38</div>
    <span class="segment-text">Good night.</span></ytd-transcript-segment-renderer></div>`);
  const items=segments(page.window.document.body);
  assert.equal(items.length,2);
  const t=transcriptTimeline(items,90)!;
  assert.equal(t.cues.length,3);
  assert.equal(t.at(20),undefined);
  assert(t.at(27)?.text.startsWith("This is"));
  assert(!t.at(27)?.text.includes("seconds"));
  assert.equal(t.at(38)?.text,"Good night.");
  assert.equal(t.at(54),undefined);
  page.window.close();
});

test("Transcript · long text stays balanced with no sub-second orphan", () => {
  const lines = [
    { start:1, text:"We are going to walk back to the old lighthouse now, while we still have some daylight on our side." },
    { start:9, text:"向着山的方向走上一段距离，穿过路旁的树林之后，再过一座桥就能看到远处灯塔的影子了。" },
    { start:16, text:"This is the last sentence." },
  ];
  const track = transcriptTimeline(lines,20)!;
  for (const [i,line] of lines.entries()) {
    const group = track.cues.filter(c => c.start >= line.start && c.start < (lines[i+1]?.start ?? 20));
    assert.equal(group[0].start,line.start);
    assert.equal(group.map(c=>c.text).join("").replaceAll(" ",""),line.text.replaceAll(" ",""));
    assert(group.every(c => c.end - c.start >= 1.799));
    if (i < 2) assert.equal(group.length,2);
  }
});

test("Transcript · malformed public time labels and duplicate rows cannot break the player", () => {
  const dom = new JSDOM(["380:00:00", "8:72","0:02","0:02","0:02"].map((label,i) =>
    '<ytd-transcript-segment-renderer><b class="segment-timestamp">'+label+'</b><span class="segment-text">'+String(i).repeat(1800)+'</span></ytd-transcript-segment-renderer>').join(""));
  const result = segments(dom.window.document.body);
  assert.equal(result.length,1);
  assert.equal(result[0].start,2);
  assert(result[0].text.length<=4000);
  assert(transcriptTimeline(result,5));
  dom.window.close();
});

test("Retry · public time link stays on the current YouTube video", () => {
  const url = "https://www.youtube.com/watch?v=abc-123&list=foo";
  assert.equal(watchLink(url+"&t=22&start=2#comments",76)?.href,url+"&t=76s");
  for (const t of [-1,NaN,1.25,Infinity,604801]) assert(!watchLink(url,t));
  for (const link of [url+"&v=other","https://example.org/watch?v=abc", "http://www.youtube.com/watch?v=abc",
    "https://www.youtube.com:8300/watch?v=abc", "https://www.youtube.com/watch?v=", "https://www.youtube.com/",
    "https://user@youtube.com/watch?v=abc", "https://www.youtube.com.example.com/watch?v=abc"])
    assert(!watchLink(link,12));
});

test("local sidecar · only timed text, no name or cue settings", () => {
  const track=localTimeline("\uFEFFWEBVTT\r\n\r\nNOTE never forward\r\n\r\n1\r\n00:00.100 --> 00:03.000 align:start\r\n<i>Hello!</i>\r\n","vtt");
  assert.deepEqual(track.cues,[{text:"Hello!",start:.1,end:3}]);
  assert.throws(()=>localTimeline("No time","srt"));
  assert.throws(()=>localTimeline("x".repeat(2_000_001),"vtt"));
});
