/** @vitest-environment node */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'http';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { deflateRawSync } from 'zlib';

const DIR = join(process.cwd(), 'tests', '.tmp-speech');
process.env.DATA_DIR = DIR;
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

const { cleanForSpeech, defaultLabels, MAX_SEGMENT, mergeUnits, splitUnits } = await import('../app/lib/speech/segment');
const { applyDirection } = await import('../app/lib/speech/director');
const { wavHeader } = await import('../app/lib/speech/wav');
const { parseWavHeader } = await import('../app/lib/wav-stream-player');
const { importBook, splitChapters } = await import('../app/lib/books/import');
const store = await import('../app/lib/books/store');
const { kickBookWorker, plausibleLength } = await import('../app/lib/books/worker');
const { addMessage, createConversation, getDb, getMessage, setSetting } = await import('../app/lib/db');
const { createCharacter, setConversationCast } = await import('../app/lib/characters');
const { setBinding, upsertVendor } = await import('../app/lib/vendors');
const voices = await import('../app/lib/speech/voices');
const tts = await import('../app/api/tts/route');
const speech = await import('../app/api/v1/audio/speech/route');
const voiceList = await import('../app/api/v1/voices/route');
const settings = await import('../app/api/settings/route');
const booksRoute = await import('../app/api/books/route');
const { API_KEY_SETTING, apiKeyHint, createApiKey, removeApiKey } = await import('../app/lib/api-key');
const files = await import('../app/api/files/[...path]/route');

const FORMAT = { channels: 1, sampleRate: 24000, bitsPerSample: 16 };
const wav = (seconds: number, open = false) => {
  const pcm = Buffer.alloc(Math.round(seconds * 24000) * 2, 1);
  return Buffer.concat([wavHeader(FORMAT, open ? undefined : pcm.length), pcm]);
};

let server: Server;
let spoken: any[] = [];
let director: (body: any) => { status?: number; content: string };
let speechFails = 0;

const labelAll = (tone: string, who: (text: string) => string) => (body: any) => {
  const lines = [...String(body.messages[1].content).split('正文：\n')[1].matchAll(/^(\d+)\. \[(台词|叙述)\] (.*)$/gm)];
  return { content: JSON.stringify({ lines: lines.map(([, n, kind, text]) => ({ n: Number(n), who: kind === '台词' ? who(text) : '旁白', tone: kind === '台词' ? tone : '', pause: 0.3 })) }) };
};

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url === '/v1/audio/speech') {
      if (speechFails > 0) { speechFails--; return json(500, { detail: 'boom' }); }
      spoken.push(body);
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end(wav(Math.max(3, body.input.length * 0.2), true));
    } else if (req.url === '/v1/chat/completions') {
      const reply = director(body);
      json(reply.status || 200, { choices: [{ message: { content: reply.content } }] });
    } else if (req.url === '/health') json(200, { ready: true, engine: 'pico-breeze-tts-2' });
    else json(200, { voices: [{ id: 'zh_female' }, { id: 'zh_male' }] });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  upsertVendor({ id: 'b', kind: 'breezetts', label: 'Breeze', base_url: url, models: [{ model: 'zh_female', capabilities: ['speech'] }] });
  upsertVendor({ id: 'o', kind: 'ollama', label: '本地', base_url: url, models: [{ model: 'qwen', capabilities: ['chat'] }] });
  setBinding('speech', 'b', 'zh_female');
});
afterAll(() => { server.close(); getDb().close(); rmSync(DIR, { recursive: true, force: true }); });
beforeEach(() => { spoken = []; speechFails = 0; director = () => ({ status: 500, content: '' }); });

const post = (body: unknown) => tts.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));

describe('splitting', () => {
  it('separates spoken lines from narration and keeps quoted terms inline', () => {
    const units = splitUnits('他推开门。“你还知道回来？”她问。这就是所谓“江湖”的规矩。');
    expect(units.map((u) => [u.text, u.quote])).toEqual([
      ['他推开门。', false], ['“你还知道回来？”', true], ['她问。', false], ['这就是所谓“江湖”的规矩。', false],
    ]);
  });

  it('never loses text and never exceeds the limit', () => {
    const text = `${'很长的一句话没有句号，'.repeat(60)}${'无标点'.repeat(120)}。结束了！`;
    const units = splitUnits(text);
    const merged = mergeUnits(units, defaultLabels(units, '甲'));
    expect(merged.map((s) => s.text).join('')).toBe(text);
    expect(Math.max(...merged.map((s) => s.text.length))).toBeLessThanOrEqual(MAX_SEGMENT);
  });

  it('strips markdown but keeps paragraphs', () => {
    expect(cleanForSpeech('# 标题\n**你好**，[链接](http://a)\n```js\nx\n```')).toBe('标题\n你好，链接');
  });
});

describe('direction', () => {
  const units = splitUnits('“走吧。”她说。“去哪？”');
  const fallback = defaultLabels(units, '甲');
  it('falls back for skipped lines and rejects a mostly empty reply', () => {
    const labels = applyDirection(units, { lines: [{ n: 1, who: '乙', tone: '急', pause: 9 }, { n: 2, who: '旁白', tone: 'x', pause: 0 }] }, fallback, (w) => w);
    expect(labels[0]).toEqual({ who: '乙', tone: '急', pause: 1.5 });
    expect(labels[1].tone).toBe('');
    expect(labels[2]).toEqual(fallback[2]);
    expect(() => applyDirection(units, { lines: [] }, fallback, (w) => w)).toThrow();
  });
});

describe('reading a chat reply', () => {
  const setup = () => {
    const voice = voices.createVoice({ name: '将军', source: 'upload', refText: '参考文稿', wav: wav(5) });
    const card = createCharacter({ name: '雷电将军', appearance: '紫发', persona: '威严', voice_ref: voice.id, voice_tone: '从容' });
    const conv = createConversation('t');
    setConversationCast(conv.id, { ids: [card.id], outfit: true });
    return addMessage(conv.id, 'assistant', '她放下茶杯。“你来晚了。”');
  };

  it('uses the card voice for the character and saves one valid WAV', async () => {
    director = labelAll('冷淡', () => '雷电将军');
    const msg = setup();
    const res = await post({ message_id: msg.id });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    expect(spoken.map((s) => [s.input, s.ref_text, s.instructions, s.cfg_scale])).toEqual([
      ['她放下茶杯。', '参考文稿', undefined, undefined],
      ['“你来晚了。”', '参考文稿', '从容。冷淡', 4],
    ]);
    const saved = readFileSync(join(DIR, getMessage(msg.id)!.extra_json!.audio_path));
    expect(saved.readUInt32LE(40)).toBe(saved.length - 44);
    expect(parseWavHeader(saved)?.sampleRate).toBe(24000);

    const old = getMessage(msg.id)!.extra_json!.audio_path;
    await (await post({ message_id: msg.id })).arrayBuffer();
    expect(spoken).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 2));
    await (await post({ message_id: msg.id, force: true })).arrayBuffer();
    expect(spoken).toHaveLength(4);
    expect(existsSync(join(DIR, old))).toBe(false);
  });

  it('still reads when the director fails, and retries one failed segment', async () => {
    speechFails = 1;
    const res = await post({ message_id: setup().id });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    expect(spoken.map((s) => s.instructions)).toEqual([undefined, '从容']);
  });

  it('keeps nothing when the listener stops early', async () => {
    const msg = setup();
    const res = await post({ message_id: msg.id });
    await res.body!.cancel();
    expect(getMessage(msg.id)?.extra_json?.audio_path).toBeUndefined();
  });

  it('reports a dead service as an error, not as silent audio', async () => {
    speechFails = 9;
    expect((await post({ text: '你好。' })).status).toBe(500);
  });
});

describe('books', () => {
  it('finds chapters and ignores the contents page', () => {
    const got = splitChapters('书名\n第一章 雨夜\n第二章 归人\n\n第一章 雨夜\n　　下雨了。\n第二章 归人\n他回来了。第三章的事以后再说。');
    expect(got).toEqual([
      { title: '开头', text: '书名' }, { title: '第一章 雨夜', text: '下雨了。' }, { title: '第二章 归人', text: '他回来了。第三章的事以后再说。' },
    ]);
  });

  it('reads GBK text', () => {
    const gbk = Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x0a, 0xc4, 0xe3, 0xba, 0xc3, 0xa1, 0xa3]);
    expect(importBook('测试.txt', gbk)).toEqual({ title: '测试', chapters: [{ title: '第一章', text: '你好。' }] });
  });

  it('reads EPUB in spine order', () => {
    const body = '雨下了整整一夜，街上没有一个人。'.repeat(5);
    const book = importBook('x.epub', zip({
      'META-INF/container.xml': '<rootfile full-path="OPS/a.opf"/>',
      'OPS/a.opf': '<dc:title>雨夜</dc:title><item id="b" href="2.xhtml"/><item href="1%20a.xhtml" id="a"/><itemref idref="a"/><itemref idref="b"/>',
      'OPS/1 a.xhtml': `<head><title>x</title></head><h1>第一章</h1><p>${body}&#x3002;</p>`,
      'OPS/2.xhtml': `<h2>第二章</h2><p>${body}</p>`,
    }));
    expect(book.title).toBe('雨夜');
    expect(book.chapters.map((c) => c.title)).toEqual(['第一章', '第二章']);
    expect(book.chapters[0].text).toBe(`${body}。`);
  });

  const settle = async (done: () => boolean) => {
    kickBookWorker();
    for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(done()).toBe(true);
  };

  it('lists roles, records a chapter, and redoes only what changed', async () => {
    const label = labelAll('低声', (t) => (t.includes('回来') ? '林晚' : '路人'));
    director = (body) => (String(body.messages[0].content).includes('角色表')
      ? { content: JSON.stringify({ roles: [{ name: '林晚', gender: '女', description: '妻子' }] }) } : label(body));
    const book = store.createBook({ title: '雨夜', chapters: [{ title: '第一章', text: '雨停了。\n“你还知道回来？”\n“借过。”' }] });
    await settle(() => store.getBook(book.id)?.scan === 'done');
    expect(store.listRoles(book.id).map((r) => [r.name, r.voice_ref])).toEqual([['旁白', ''], ['林晚', 'preset:shimmer']]);

    const chapter = store.listChapters(book.id)[0];
    store.queueChapters(book.id, [chapter.id], 'render');
    await settle(() => !!store.getChapter(chapter.id)?.audio_path);
    const lines = store.listLines(chapter.id);
    expect(lines.map((l) => [l.who, l.tone])).toEqual([['旁白', ''], ['林晚', '低声'], ['路人', '低声']]);
    expect(store.listRoles(book.id).map((r) => r.name)).toContain('路人');

    const role = store.listRoles(book.id).find((r) => r.name === '林晚')!;
    store.updateRole(book.id, role.id, { voice_ref: 'preset:zh_male' });
    expect(store.getChapter(chapter.id)?.audio_path).toBeNull();
    spoken = [];
    store.queueChapters(book.id, [chapter.id], 'render');
    await settle(() => !!store.getChapter(chapter.id)?.audio_path);
    expect(spoken.filter((s) => s.input !== voices.REFERENCE_TEXT).map((s) => s.input)).toEqual(['“你还知道回来？”']);
    store.deleteBook(book.id);
    expect(existsSync(join(DIR, 'audiobooks', book.id))).toBe(false);
  });

  it('stops mid-chapter when switched off, keeps the queue, and resumes', async () => {
    setSetting('director_enabled', '0');
    const book = store.createBook({ title: '开关', chapters: [{ title: '一', text: Array.from({ length: 12 }, (_, i) => `“第${i}句台词在这里。”\n旁白第${i}句。`).join('\n') }] });
    const chapter = store.listChapters(book.id)[0];
    const recorded = () => store.listLines(chapter.id).filter((l) => l.audio_path).length;
    store.queueChapters(book.id, [chapter.id], 'render');
    await settle(() => recorded() > 0);
    setSetting('audiobook_enabled', '0');
    try {
      expect((await booksRoute.GET()).status).toBe(404);
      await new Promise((r) => setTimeout(r, 300));
      const stopped = recorded();
      expect(stopped).toBeLessThan(store.listLines(chapter.id).length);
      kickBookWorker();
      await new Promise((r) => setTimeout(r, 150));
      expect(recorded()).toBe(stopped);
      expect(store.getChapter(chapter.id)).toMatchObject({ want: 'render', error: null, audio_path: null });
      expect((await post({ text: '聊天朗读照常。' })).status).toBe(200);
    } finally {
      setSetting('audiobook_enabled', '1');
    }
    expect((await booksRoute.GET()).status).toBe(200);
    await settle(() => !!store.getChapter(chapter.id)?.audio_path);
    store.deleteBook(book.id);
    setSetting('director_enabled', '1');
  });

  it('stops with a message when the service is down, then resumes', async () => {
    setSetting('director_enabled', '0');
    const book = store.createBook({ title: '断点', chapters: [{ title: '一', text: '雨停了。' }] });
    await settle(() => store.getBook(book.id)?.scan === 'done');
    const id = store.listChapters(book.id)[0].id;
    speechFails = 99;
    store.queueChapters(book.id, [id], 'render');
    await settle(() => !!store.getChapter(id)?.error);
    expect(store.getChapter(id)?.want).toBeNull();
    speechFails = 0;
    store.queueChapters(book.id, [id], 'render');
    await settle(() => !!store.getChapter(id)?.audio_path);
    setSetting('director_enabled', '1');
  });

  it('spots dropped text by its length', () => {
    expect(plausibleLength('一'.repeat(100), 22)).toBe(true);
    expect(plausibleLength('一'.repeat(100), 5)).toBe(false);
    expect(plausibleLength('嗯。', 0.4)).toBe(true);
  });
});

describe('speech for other apps', () => {
  const ask = (body: unknown, key?: string) => speech.POST(new Request('http://x', {
    method: 'POST', body: JSON.stringify(body), headers: key ? { Authorization: `Bearer ${key}` } : {},
  }));
  const text = '雨停了。\n“你还知道回来？”她问。';

  it('stays shut without a key, and an old key dies when replaced', async () => {
    removeApiKey();
    expect((await ask({ input: text }, 'x')).status).toBe(403);
    const old = createApiKey();
    expect((await ask({ input: '雨停了。' })).status).toBe(401);
    expect((await ask({ input: '雨停了。' }, old)).status).toBe(200);
    const next = createApiKey();
    expect((await ask({ input: '雨停了。' }, old)).status).toBe(401);
    expect((await voiceList.GET(new Request('http://x', { headers: { Authorization: `Bearer ${next}` } }))).status).toBe(200);
    expect((await voiceList.GET(new Request('http://x'))).status).toBe(401);
  });

  it('never hands the key out through settings, nor lets settings change it', async () => {
    createApiKey();
    const hint = apiKeyHint();
    expect(await (await settings.GET()).json()).not.toHaveProperty(API_KEY_SETTING);
    await settings.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ [API_KEY_SETTING]: '' }) }));
    expect(apiKeyHint()).toBe(hint);
  });

  it('finds the cast by itself and returns one valid WAV', async () => {
    const key = createApiKey();
    const label = labelAll('低声', () => '林晚');
    director = (body) => (String(body.messages[0].content).includes('角色表')
      ? { content: JSON.stringify({ roles: [{ name: '林晚', gender: '女', description: '妻子' }] }) } : label(body));
    for (const stream of [false, true]) {
      spoken = [];
      const res = await ask({ input: text, stream }, key);
      const buf = Buffer.from(await res.arrayBuffer());
      expect(parseWavHeader(buf)?.sampleRate).toBe(24000);
      if (!stream) expect(buf.readUInt32LE(40)).toBe(buf.length - 44);
      const lines = spoken.filter((s) => s.input !== voices.REFERENCE_TEXT);
      expect(lines.map((s) => s.input)).toEqual(['雨停了。', '“你还知道回来？”', '她问。']);
      expect(lines[1].instructions).toContain('低声');
      expect(existsSync(join(DIR, 'voices', 'presets', 'shimmer.wav'))).toBe(true);
    }
  });

  it('uses the given cast, reads on when the director is down, and names an unknown voice', async () => {
    const key = createApiKey();
    expect((await ask({ input: text, roles: [{ name: '林晚', voice: 'zh_male' }] }, key)).status).toBe(200);
    const bad = await ask({ input: text, voice: '没有的' }, key);
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toContain('没有的');
    expect((await ask({ input: '长'.repeat(5001) }, key)).status).toBe(413);
  });
});

describe('pasted text', () => {
  it('becomes a book and starts recording at once', async () => {
    const send = (body: unknown) => booksRoute.POST(new Request('http://x', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    expect((await send({ text: ' ' })).status).toBe(400);
    const { book } = await (await send({ text: '雨停了。\n他走了。', render: true })).json();
    expect(book.title).toBe('雨停了。');
    for (let i = 0; i < 300 && !store.listChapters(book.id)[0].audio_path; i++) await new Promise((r) => setTimeout(r, 20));
    expect(store.listChapters(book.id)[0].audio_path).toBeTruthy();
    store.deleteBook(book.id);
  });
});

describe('files', () => {
  const get = (path: string, range?: string) => files.GET(
    new Request('http://x', { headers: range ? { range } : {} }), { params: Promise.resolve({ path: path.split('/') }) });
  it('serves ranges and stays inside the data folder', async () => {
    const voice = voices.createVoice({ name: 'r', source: 'upload', refText: 'x', wav: wav(3) });
    const part = await get(voice.ref_path, 'bytes=0-3');
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('RIFF');
    expect((await get('../../package.json')).status).toBe(404);
  });
});

function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const n = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(8, 10); head.writeUInt32LE(data.length, 20); head.writeUInt16LE(n.length, 28); head.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(head, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
