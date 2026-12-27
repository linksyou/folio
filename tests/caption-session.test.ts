import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { CaptionSession } from "../src/extension/caption-session.js";
import { VIDEO_RESUME, type ReadingReply, type ReadingRequest } from "../src/extension/reading-channel.js";

class Port {
  constructor(readonly name: string) {}
  sent: ReadingRequest[] = [];
  drop!: () => void;
  emit!: (reply: ReadingReply) => void;
  onDisconnect = { addListener:(fn:typeof this.drop) => { this.drop = fn; } };
  onMessage = { addListener:(fn:typeof this.emit) => { this.emit = fn; } };
  ready(revision = "original") {
    this.emit({type:"ready",preferences:{target:"zh-CN",revision}});
  }
  disconnect() {}
  postMessage(message: ReadingRequest) {
    this.sent.push(message);
    if (message.type === "translate") this.emit({type:"result",id:message.id,
      translations:[{id:"1",text:"译文"}]});
  }
}

function setup(t: TestContext) {
  const url = new URL("https://www.youtube.com/watch?v=original");
  const ports: Port[] = [];
  const runtime = { connect({name}:{name:string}) {
    const port = new Port(name);
    ports.push(port);
    return port;
  }};
  const page = {hidden:false};
  for (const [key,value] of Object.entries({chrome:{runtime},document:page,location:url})) {
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => Reflect.deleteProperty(globalThis,key));
  }
  const session = new CaptionSession("ticket", new URL(url));
  ports[0].ready();
  ports[0].drop();
  t.after(() => session.close());
  return { session, ports, page, url };
}

const line = [{id:"1",text:"Please turn to your left."}];

test("Captions · silent during idle, simultaneous lookahead and visible line share a single verified port", async t => {
  const { session, ports } = setup(t);
  assert.equal(ports.length,1);
  assert(session.permits("ticket"));
  assert(!session.permits("wrong"));
  const a = session.translate(line,"visible");
  const b = session.translate([{id:"1",text:"Now turn right."}],"prefetch");
  assert.deepEqual(ports.map(p => p.name),["ticket",VIDEO_RESUME+"ticket"]);
  assert.equal(ports[1].sent.length,0);
  ports[1].ready();
  await Promise.all([a,b]);
  assert.equal(ports[1].sent.length,2);
  assert.equal(ports[0].sent.length,0);
});

test("Captions · no new model receives a prior video's text after settings change", async t => {
  const {session,ports} = setup(t);
  const request = session.translate(line,"visible");
  ports[1].ready("new provider");
  await assert.rejects(request,{code:"CONFIG_REQUIRED"});
  assert.equal(ports[1].sent.length,0);
  assert(!session.permits("ticket"));
});

test("Captions · background, other videos and stopped sessions cannot resume", async t => {
  const {session,ports,page,url} = setup(t);
  page.hidden = true;
  await assert.rejects(session.translate(line,"visible"),{code:"CANCELLED"});
  page.hidden = false;
  url.searchParams.set("v","different");
  await assert.rejects(session.retryVideo(11),{code:"CANCELLED"});
  url.search = "?v=original&t=12s";
  assert(session.permits("ticket"));
  session.close();
  await assert.rejects(session.translate(line,"visible"),{code:"CANCELLED"});
  assert.equal(ports.length,1);
});

test("Captions · no pending text is sent if the viewer seeks or stops during reconnection", async t => {
  const {session,ports} = setup(t);
  const cancel = new AbortController();
  const pending = session.translate(line,"visible",undefined,cancel.signal);
  cancel.abort();
  ports[1].ready();
  await assert.rejects(pending,{code:"CANCELLED"});
  assert.equal(ports[1].sent.length,0);
  ports[1].drop();
  const retry = session.retryVideo(8);
  session.close();
  await assert.rejects(retry,{code:"CANCELLED"});
  assert.equal(ports[2].sent.length,0);
});
