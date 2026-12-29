import { posix } from 'path';
import { inflateRawSync } from 'zlib';

export interface ImportedChapter {
  title: string;
  text: string;
}

export interface ImportedBook {
  title: string;
  chapters: ImportedChapter[];
}

const HEADING = /^(?:正文\s*)?(?:第\s*[〇零一二两三四五六七八九十百千万\d]+\s*[章节回卷集部话幕](?:\s*[：:、.\s].{0,40}|[^，。！？,!?]{0,24})?|(?:序章|序言|序幕|楔子|引子|前言|尾声|后记|终章|番外)[^，。！？,!?]{0,24}|(?:chapter|prologue|epilogue)\b.{0,60})$/i;
const PLAIN_CHAPTER = 4000;
const MAX_ENTRY = 50_000_000;

function badRequest(message: string) {
  return Object.assign(new Error(message), { status: 400 });
}

export function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('gb18030').decode(buf);
  }
}

export function splitChapters(raw: string): ImportedChapter[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/^[\s\u3000]+|\s+$/g, ''));
  const chapters: Array<{ title: string; lines: string[] }> = [{ title: '开头', lines: [] }];
  for (const line of lines) {
    if (line.length <= 60 && HEADING.test(line)) chapters.push({ title: line, lines: [] });
    else if (line) chapters[chapters.length - 1].lines.push(line);
  }
  // A contents page is a run of headings with nothing under them.
  const found = chapters.filter((c) => c.lines.length).map((c) => ({ title: c.title, text: c.lines.join('\n') }));
  if (found.length > 1 || (found.length === 1 && found[0].title !== '开头')) return found;

  const out: ImportedChapter[] = [];
  let part: string[] = [];
  let size = 0;
  const flush = () => {
    if (part.length) out.push({ title: `第 ${out.length + 1} 部分`, text: part.join('\n') });
    part = [];
    size = 0;
  };
  for (const line of lines.filter(Boolean)) {
    if (size && size + line.length > PLAIN_CHAPTER) flush();
    part.push(line);
    size += line.length;
  }
  flush();
  return out;
}

function unzip(buf: Buffer): Map<string, () => Buffer> {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw badRequest('这不是有效的 EPUB 文件');
  const files = new Map<string, () => Buffer>();
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw badRequest('EPUB 文件已损坏');
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    files.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      return method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_ENTRY });
    });
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return files;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–',
};

function plain(html: string): string {
  return html
    .replace(/<(head|script|style|rt|rp)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|blockquote|tr|section)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, n) => {
      const code = parseInt(n, hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&(\w+);/g, (all, name) => ENTITIES[name] ?? all)
    .split('\n').map((l) => l.replace(/^[\s\u3000]+|\s+$/g, '')).filter(Boolean).join('\n');
}

const attr = (tag: string, name: string) => plain(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1] || '');

function readEpub(buf: Buffer): ImportedBook {
  const files = unzip(buf);
  const read = (name: string) => files.get(name)?.().toString('utf8') || '';
  const opfPath = attr(/<rootfile\b[^>]*>/i.exec(read('META-INF/container.xml'))?.[0] || '', 'full-path');
  const opf = read(opfPath);
  if (!opf) throw badRequest('EPUB 里找不到目录信息');
  const items = new Map<string, string>();
  for (const [tag] of opf.matchAll(/<(?:\w+:)?item\b[^>]*>/gi)) items.set(attr(tag, 'id'), attr(tag, 'href'));
  const chapters: ImportedChapter[] = [];
  for (const [tag] of opf.matchAll(/<(?:\w+:)?itemref\b[^>]*>/gi)) {
    const href = items.get(attr(tag, 'idref'));
    if (!href) continue;
    let path = href.split('#')[0];
    try { path = decodeURIComponent(path); } catch {}
    const html = read(posix.join(posix.dirname(opfPath), path));
    const heading = plain(/<h[1-3]\b[^>]*>[\s\S]*?<\/h[1-3]>/i.exec(html)?.[0] || '').replace(/\n/g, ' ');
    let text = plain(html);
    const flat = text.split('\n');
    if (heading && flat[0] === heading) text = flat.slice(1).join('\n');
    // Covers, copyright pages and the like.
    if (text.length < 50) continue;
    const inner = heading ? [] : splitChapters(text);
    if (inner.length > 1 && inner.some((c) => HEADING.test(c.title))) chapters.push(...inner);
    else chapters.push({ title: heading.slice(0, 60) || (HEADING.test(flat[0]) ? flat[0] : `第 ${chapters.length + 1} 部分`), text });
  }
  return { title: plain(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opf)?.[1] || ''), chapters };
}

export function importBook(filename: string, buf: Buffer): ImportedBook {
  const fallback = filename.replace(/\.[^.]+$/, '').trim() || '未命名';
  const book = /\.epub$/i.test(filename) || buf.toString('latin1', 0, 4) === 'PK\x03\x04'
    ? readEpub(buf)
    : { title: fallback, chapters: splitChapters(decodeText(buf)) };
  if (!book.chapters.length) throw badRequest('文件里没有可以朗读的正文');
  return { title: (book.title || fallback).slice(0, 100), chapters: book.chapters };
}

/** Pasted text. Without a title, the first line names it. */
export function importText(text: string, title = ''): ImportedBook {
  const chapters = splitChapters(text);
  if (!chapters.length) throw badRequest('先贴上要读的文字');
  const first = text.trim().split('\n')[0].trim();
  return { title: title.trim().slice(0, 100) || (first.length > 20 ? `${first.slice(0, 20)}…` : first), chapters };
}
