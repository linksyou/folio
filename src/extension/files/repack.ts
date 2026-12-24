import { strToU8, zipSync } from "fflate";
import { FileError } from "./document.js";

const unsupported = () => new FileError("暂不支持此压缩包结构，可下载纯文本。");
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

interface Entry {
  name: string;
  offset: number;
  header: Uint8Array;
}

/** Locate a classic, single-volume ZIP by its end record. No entry is
 * extracted to disk. Reject ambiguous names, encryption, ZIP64 and signatures. */
function directory(bytes: Uint8Array) {
  const data = view(bytes);
  const u16 = (i: number) => data.getUint16(i, true);
  const u32 = (i: number) => data.getUint32(i, true);
  let end = bytes.length - 22;
  while (end >= 0 && end >= bytes.length - 65_557) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
    end--;
  }
  if (end < 0 || end < bytes.length - 65_557 || u32(end + 4) !== 0) throw unsupported();
  const count = u16(end + 10);
  const start = u32(end + 16);
  if (start + u32(end + 12) !== end || !count || count > 8_000 || count !== u16(end + 8)) throw unsupported();
  const entries: Entry[] = [];
  const names = new Set<string>();
  const decode = new TextDecoder("utf-8", {fatal: true});
  let i = start;
  while (entries.length < count) {
    if (i + 46 > end || u32(i) !== 0x02014b50 || u16(i + 34) || u16(i + 8) & 0x41) throw unsupported();
    const offset = u32(i + 42);
    const size = u16(i + 28);
    const next = i + 46 + size + u16(i + 30) + u16(i + 32);
    if (next > end || offset + 30 > start || u32(offset) !== 0x04034b50 ||
      u16(offset + 6) !== u16(i + 8) || u16(offset + 8) !== u16(i + 10) || u16(offset + 26) !== size ||
      offset + 30 + size + u16(offset + 28) + u32(i + 20) > start) throw unsupported();
    const raw = bytes.subarray(i + 46, i + 46 + size);
    const name = decode.decode(raw);
    if (raw.some((byte, n) => byte !== bytes[offset + 30 + n]) || names.has(name) || !name ||
        name.startsWith("/") || /(?:^|\/)\.\.(?:\/|$)|[\\\0]/u.test(name)) throw unsupported();
    if (/^(?:_xmlsignatures\/|META-INF\/signatures\.xml$)|vbaProject\.bin$/iu.test(name)) {
      throw new FileError("签名或宏文档仅支持导出纯文本。");
    }
    names.add(name);
    entries.push({ name, offset, header: bytes.subarray(i, next) });
    i = next;
  }
  if (i !== end) throw unsupported();
  entries.sort((a,b) => a.offset - b.offset);
  if (entries[0].offset || entries.some((e, j) => j && e.offset <= entries[j-1].offset)) throw unsupported();
  return { entries, start, end };
}

/** Keep compressed assets, styles, relationships and metadata byte-for-byte.
 * Let fflate compute the checksums, sizes and headers for replacement XML. */
export function repack(bytes: Uint8Array, changes: Map<string, string>, epub: boolean) {
  const {entries, start, end} = directory(bytes);
  const files: Uint8Array[] = [];
  const headers: Uint8Array[] = [];
  let offset = 0;
  const replace = new Map(changes);
  if (epub) replace.set("mimetype", "application/epub+zip");
  const add = (body: Uint8Array, original: Uint8Array) => {
    const header = original.slice();
    view(header).setUint32(42, offset, true);
    headers.push(header);
    files.push(body);
    offset += body.length;
  };
  const replacement = (name: string, content: string) => {
    const data = zipSync({[name]: strToU8(content)}, {level: name === "mimetype" ? 0 : 5, mtime: new Date(2000,0,1)});
    const central = view(data).getUint32(data.length - 6, true);
    add(data.subarray(0, central), data.subarray(central, data.length - 22));
    replace.delete(name);
  };
  if (epub) replacement("mimetype", "application/epub+zip");
  for (const [i, item] of entries.entries()) {
    if (epub && item.name === "mimetype") continue;
    const value = replace.get(item.name);
    if (value !== undefined) replacement(item.name, value);
    else add(bytes.subarray(item.offset, entries[i+1]?.offset ?? start), item.header);
  }
  if (replace.size || headers.length !== entries.length) throw unsupported();
  const footer = bytes.slice(end);
  const size = headers.reduce((sum, h) => sum + h.length, 0);
  view(footer).setUint32(12, size, true);
  view(footer).setUint32(16, offset, true);
  const result = new Uint8Array(offset + size + footer.length);
  let at = 0;
  for (const item of [...files, ...headers, footer]) {
    result.set(item, at);
    at += item.length;
  }
  return result;
}
