import { AppError } from "../shared/errors.js";
import type { TextBlock, Translation } from "../shared/protocol.js";

type State = "start" | "itemOrEnd" | "item" | "key" | "colon" | "value" |
  "objectEnd" | "arrayEnd" | "end";

/** A bounded, incremental parser for {"id":"…"} and legacy arrays.
 * Previews are never completion evidence: callers must validate the final JSON
 * and the provider terminal event separately. No repair, eval, or JSON regexes.
 */
export class TranslationPreviewParser {
  private state: State = "start";
  private readonly expected: Set<string>;
  private readonly seen = new Set<string>();
  private readonly latest = new Map<string, string>();
  private readonly emitted = new Map<string, string>();
  private current?: { id?: string; text?: string };
  private keys = new Set<string>();
  private key = "";
  private stringKind?: "key" | "value";
  private value = "";
  private escaped = false;
  private unicode?: string;
  private characters = 0;
  private openingFence?: string;
  private closingTicks = 0;
  private object = false;
  private row?: "[" | "{";

  constructor(blocks: TextBlock[]) {
    this.expected = new Set(blocks.map((block) => block.id));
  }

  append(chunk: string): Translation[] | undefined {
    this.characters += chunk.length;
    if (this.characters > 1_048_576) this.invalid();
    for (const character of chunk) {
      // A markdown fence may be split at any character across SSE events.
      // Consume only the envelope. Final JSON and terminal checks still apply.
      if (this.openingFence !== undefined && this.openingFence !== "") {
        if (character === "\n") {
          if (!/^```(?:json)?[ \t\r]*$/i.test(this.openingFence)) this.invalid();
          this.openingFence = "";
        } else {
          if (this.openingFence.length >= 64) this.invalid();
          this.openingFence += character;
        }
        continue;
      }
      if (this.state === "end" && this.openingFence === "" && character === "`" && this.closingTicks < 3) {
        this.closingTicks++;
        continue;
      }
      if (this.stringKind) {
        this.stringCharacter(character);
        continue;
      }
      if (/^[\t\r\n ]$/.test(character)) continue;
      switch (this.state) {
        case "start":
          if (character === "`" && this.openingFence === undefined) { this.openingFence = "`"; break; }
          if (character === "{") {
            this.object = true;
            this.state = "key";
            break;
          }
          if (character !== "[") this.invalid();
          this.state = "itemOrEnd";
          break;
        case "itemOrEnd":
          if (character === "]") { this.state = "end"; break; }
          this.beginItem(character);
          break;
        case "item": this.beginItem(character); break;
        case "key":
          if (character !== '"') this.invalid();
          this.beginString("key");
          break;
        case "colon":
          if (character !== ":") this.invalid();
          this.state = "value";
          break;
        case "value":
          if (character !== '"') this.invalid();
          this.beginString("value");
          break;
        case "objectEnd":
          if (this.object) {
            if (!this.current?.id || !this.current.text?.trim()) this.invalid();
            this.latest.set(this.current.id, this.current.text);
            this.current = undefined;
            if (character === ",") this.state = "key";
            else if (character === "}") this.state = "end";
            else this.invalid();
            break;
          }
          if (this.row === "[" && this.key === "id") {
            if (character !== ",") this.invalid();
            this.key = "text";
            this.state = "value";
            break;
          }
          if (this.row === "{" && character === ",") { this.state = "key"; break; }
          if (character !== (this.row === "[" ? "]" : "}") || !this.current?.id || !this.current.text?.trim()) this.invalid();
          this.latest.set(this.current!.id!, this.current!.text!);
          this.current = undefined;
          this.state = "arrayEnd";
          break;
        case "arrayEnd":
          if (character === ",") this.state = "item";
          else if (character === "]") this.state = "end";
          else this.invalid();
          break;
        case "end": this.invalid();
      }
    }
    if (this.current?.id) {
      const text = this.stringKind === "value" && this.key === "text" ? this.value : this.current.text;
      if (text) {
        // A split \uD83D\uDE00 pair must never expose its half-decoded prefix.
        const safe = text.replace(/[\uD800-\uDBFF]$/, "");
        if (safe.trim()) this.latest.set(this.current.id, safe);
      }
    }
    const changes: Translation[] = [];
    for (const [id, text] of this.latest) {
      if (this.emitted.get(id) === text) continue;
      this.emitted.set(id, text);
      changes.push({ id, text });
    }
    this.latest.clear();
    return changes.length ? changes : undefined;
  }

  private beginItem(character: string): void {
    if ((character !== "{" && character !== "[") || (this.row && character !== this.row)
      || this.seen.size >= this.expected.size) this.invalid();
    this.row = character;
    this.current = {};
    this.keys.clear();
    this.key = this.row === "[" ? "id" : "";
    this.state = this.row === "[" ? "value" : "key";
  }

  private beginString(kind: "key" | "value"): void {
    this.stringKind = kind;
    this.value = "";
    this.escaped = false;
    this.unicode = undefined;
  }

  private stringCharacter(character: string): void {
    if (this.unicode !== undefined) {
      if (!/^[\da-f]$/i.test(character)) this.invalid();
      this.unicode += character;
      if (this.unicode.length === 4) {
        this.value += String.fromCharCode(Number.parseInt(this.unicode, 16));
        this.unicode = undefined;
      }
    } else if (this.escaped) {
      this.escaped = false;
      if (character === "u") this.unicode = "";
      else {
        const escapes: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (!Object.hasOwn(escapes, character)) this.invalid();
        this.value += escapes[character];
      }
    } else if (character === "\\") this.escaped = true;
    else if (character === '"') {
      if (this.stringKind === "key") {
        if (this.object) {
          if (!this.expected.has(this.value) || this.seen.has(this.value)) this.invalid();
          this.seen.add(this.value);
          this.current = { id: this.value };
          this.key = "text";
        } else {
          if (!["id", "text"].includes(this.value) || this.keys.has(this.value)) this.invalid();
          this.key = this.value;
          this.keys.add(this.key);
        }
        this.state = "colon";
      } else {
        if (this.key === "id") {
          if (!this.expected.has(this.value) || this.seen.has(this.value)) this.invalid();
          this.seen.add(this.value);
          this.current!.id = this.value;
        } else this.current!.text = this.value;
        this.state = "objectEnd";
      }
      this.stringKind = undefined;
    } else {
      if (character.charCodeAt(0) < 0x20) this.invalid();
      this.value += character;
    }
    const limit = this.stringKind === "key" ? (this.object ? 160 : 4) : this.key === "id" ? 160 : 49_999;
    if (this.value.length > limit) this.invalid();
  }

  private invalid(): never {
    throw new AppError("INVALID_RESPONSE", "模型返回的段落格式或编号无效，请重试这些段落。");
  }
}

/** Merge cumulative text by id; never drop another paragraph's only update. */
export function createProgressCoalescer(
  emit: (translations: Translation[]) => void,
  intervalMs = 40,
): { push(translations: Translation[]): void; flush(): void; close(): void } {
  const latest = new Map<string, string>();
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSentAt = -Infinity;
  let closed = false;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (closed || !dirty.size) return;
    const changes = Array.from(dirty, id => ({ id, text: latest.get(id)! }));
    dirty.clear();
    lastSentAt = performance.now();
    emit(changes);
  };
  return {
    push(translations) {
      if (closed) return;
      let first = false;
      for (const { id, text } of translations) {
        if (latest.get(id) === text) continue;
        first ||= !latest.has(id);
        latest.set(id, text);
        dirty.add(id);
      }
      if (!dirty.size) return;
      const wait = intervalMs - (performance.now() - lastSentAt);
      // A new paragraph's first characters should never wait behind a
      // previous paragraph's final punctuation.
      if (first || wait <= 0) flush();
      else timer ??= setTimeout(flush, wait);
    },
    flush,
    close() {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      latest.clear();
      dirty.clear();
    },
  };
}
