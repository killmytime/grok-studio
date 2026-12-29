import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'fs';
import { resolveSpeechBackend, type SpeechBackend } from '../backends';
import { askDirector, directorEnabled, directUnits } from '../speech/director';
import { cleanForSpeech, defaultLabels, mergeUnits, NARRATOR, splitUnits, type Label } from '../speech/segment';
import { synthesizeSegment } from '../speech/synth';
import { supportsReference } from '../speech/voices';
import { pcmSeconds, silence, wavHeader } from '../speech/wav';
import { parseWavHeader, type WavFormat } from '../wav-stream-player';
import {
  addRole, bookDir, bookFile, failLine, getChapter, listBooks, listChapters, listLines, listRoles, nextQueuedChapter,
  replaceLines, saveLineAudio, updateBook, updateChapter, type BookLine, type BookRole, type ChapterRow,
} from './store';

/** Two requests finish in about the time of one on Breeze; a third has to wait. */
const PARALLEL = 2;
const ATTEMPTS = 3;
const UNITS = 24;
const SCAN_CHUNK = 4000;
const SCAN_CHUNKS = 3;

const MALE = ['zh_male', 'echo', 'onyx'];
const FEMALE = ['shimmer', 'nova', 'coral', 'zh_female'];

const state = globalThis as typeof globalThis & { __bookWorker?: { running: boolean } };

/** Queued work lives in the database, so calling this after a restart picks up where it stopped. */
export function kickBookWorker() {
  const worker = (state.__bookWorker ??= { running: false });
  if (worker.running) return;
  worker.running = true;
  void (async () => {
    try {
      while (await step());
    } catch (e) {
      console.error('book worker', e);
    } finally {
      worker.running = false;
    }
  })();
}

async function step(): Promise<boolean> {
  const scanning = listBooks().find((b) => b.scan === 'pending');
  if (scanning) {
    let error: string | null = null;
    try {
      await scanRoles(scanning.id);
    } catch (e) {
      error = `没能自动列出角色：${(e as Error).message}`;
    }
    updateBook(scanning.id, { scan: 'done', scan_error: error });
    return true;
  }
  const chapter = nextQueuedChapter();
  if (!chapter) return false;
  try {
    if (!listLines(chapter.id).length) await directChapter(chapter);
    const now = getChapter(chapter.id);
    if (now?.want === 'render') await renderChapter(chapter);
    else if (now?.want === 'direct') updateChapter(chapter.id, { want: null, progress: null });
  } catch (e) {
    if (getChapter(chapter.id)) updateChapter(chapter.id, { want: null, progress: null, error: (e as Error).message });
  }
  return true;
}

function autoVoice(roles: BookRole[], gender: string): string {
  const pool = gender === '男' ? MALE : gender === '女' ? FEMALE : [];
  if (!pool.length) return '';
  const count = (id: string) => roles.filter((r) => r.voice_ref === `preset:${id}`).length;
  return `preset:${pool.reduce((best, id) => (count(id) < count(best) ? id : best))}`;
}

function rememberRole(bookId: string, name: string, gender = '', description = '') {
  const roles = listRoles(bookId);
  const backend = resolveSpeechBackend();
  const existing = roles.find((r) => r.name === name);
  addRole(bookId, { name, gender, description, voice_ref: existing || !supportsReference(backend) ? '' : autoVoice(roles, gender) });
}

const SCAN_SYSTEM = `你在为有声书列角色表。读小说片段，列出有台词的角色。
- name 用正文里最常用的称呼，同一个人只列一次，把别称写进 description。
- gender 写“男”“女”或“未知”。
- description 用一句话写年龄感、性格和说话方式，不超过 50 个字。
- 不要列旁白，不要列只被提到、没开口的人。`;

const SCAN_SCHEMA = {
  type: 'object',
  properties: {
    roles: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, gender: { type: 'string' }, description: { type: 'string' } },
        required: ['name', 'gender', 'description'],
      },
    },
  },
  required: ['roles'],
};

/** Reads the opening of the book. Characters who show up later are added when their chapter is labelled. */
async function scanRoles(bookId: string) {
  let sample = '';
  for (const c of listChapters(bookId)) {
    sample += `${getChapter(c.id)!.text}\n`;
    if (sample.length >= SCAN_CHUNK * SCAN_CHUNKS) break;
  }
  for (let i = 0; i < SCAN_CHUNKS && i * SCAN_CHUNK < sample.length; i++) {
    const known = listRoles(bookId).filter((r) => r.name !== NARRATOR).map((r) => `${r.name}（${r.description}）`).join('、');
    const reply = await askDirector({
      system: SCAN_SYSTEM,
      user: `${known ? `已经列过：${known}\n只补充新角色。\n\n` : ''}${sample.slice(i * SCAN_CHUNK, (i + 1) * SCAN_CHUNK)}`,
      schema: SCAN_SCHEMA, maxTokens: 1500, timeoutMs: 120_000,
    });
    for (const role of Array.isArray(reply?.roles) ? reply.roles : []) {
      const name = String(role?.name || '').trim().slice(0, 20);
      if (name && name !== NARRATOR) rememberRole(bookId, name, String(role.gender || ''), String(role.description || '').slice(0, 200));
    }
  }
}

async function directChapter(chapter: ChapterRow) {
  const units = splitUnits(cleanForSpeech(chapter.text));
  if (!units.length) throw new Error('这一章没有可以朗读的正文');
  const labels: Label[] = [];
  let missed = 0;
  const total = Math.ceil(units.length / UNITS);
  for (let i = 0; i < total; i++) {
    if (!getChapter(chapter.id)?.want) return;
    updateChapter(chapter.id, { progress: `标注 ${i + 1}/${total}` });
    const group = units.slice(i * UNITS, (i + 1) * UNITS);
    if (!directorEnabled()) {
      labels.push(...defaultLabels(group, NARRATOR));
      continue;
    }
    const roles = listRoles(chapter.book_id).filter((r) => r.name !== NARRATOR);
    const start = i * UNITS;
    const result = await directUnits(group, {
      roles, openCast: true, fallbackSpeaker: NARRATOR, timeoutMs: 120_000,
      before: units.slice(Math.max(0, start - 8), start).map((u, k) => {
        const who = labels[Math.max(0, start - 8) + k].who;
        return `${who}：${u.text}`;
      }).join('\n'),
    });
    if (result.fallback) missed++;
    for (const who of new Set(result.labels.map((l) => l.who))) {
      if (who !== NARRATOR && !roles.some((r) => r.name === who)) rememberRole(chapter.book_id, who);
    }
    labels.push(...result.labels);
  }
  if (!getChapter(chapter.id)?.want) return;
  replaceLines(chapter.id, mergeUnits(units, labels));
  updateChapter(chapter.id, { error: missed ? `导演模型有 ${missed}/${total} 批没标成，这些先按旁白平读，可以重新标注` : null });
}

/** A dropped sentence comes out far too short; a runaway one far too long. */
export function plausibleLength(text: string, seconds: number): boolean {
  const chars = (text.match(/[\p{L}\p{N}]/gu) || []).length;
  const han = (text.match(/\p{Script=Han}/gu) || []).length;
  const syllables = han + (chars - han) / 4;
  return seconds >= syllables * 0.1 && seconds <= syllables * 0.6 + 4;
}

async function renderLine(line: BookLine, role: BookRole | undefined, backend: SpeechBackend, dir: string): Promise<void> {
  let problem = '';
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try {
      const chunks: Buffer[] = [];
      let format: WavFormat | null = null;
      const parts = synthesizeSegment(line, { ref: role?.voice_ref || '', tone: role?.tone || '' }, backend, {
        seed: Math.floor(Math.random() * 1e9), signal: AbortSignal.timeout(180_000),
      });
      for await (const part of parts) {
        format = part.format;
        chunks.push(Buffer.from(part.pcm));
      }
      const pcm = Buffer.concat(chunks);
      const seconds = format ? pcmSeconds(format, pcm.length) : 0;
      if (!format || !plausibleLength(line.text, seconds)) {
        problem = `合成时长不对（${seconds.toFixed(1)} 秒），可能漏读`;
        continue;
      }
      const rel = `${dir}/${line.id}-${Date.now().toString(36)}.wav`;
      writeFileSync(/* turbopackIgnore: true */ bookFile(rel), Buffer.concat([wavHeader(format, pcm.length), pcm]));
      if (!saveLineAudio(line, rel, seconds)) rmSync(/* turbopackIgnore: true */ bookFile(rel), { force: true });
      return;
    } catch (e) {
      problem = (e as Error).message;
    }
  }
  failLine(line, problem);
}

async function renderChapter(chapter: ChapterRow) {
  const backend = resolveSpeechBackend();
  if (!backend?.baseUrl) throw new Error('未配置朗读供应商');
  const dir = bookDir(chapter.book_id);
  mkdirSync(/* turbopackIgnore: true */ bookFile(dir), { recursive: true });
  const active = new Set<string>();
  let failures = 0;

  const run = async () => {
    // The list is read again every time, so edits made meanwhile are picked up.
    while (getChapter(chapter.id)?.want === 'render' && failures < ATTEMPTS) {
      const lines = listLines(chapter.id);
      const line = lines.find((l) => !l.audio_path && !l.error && !active.has(l.id));
      if (!line) return;
      updateChapter(chapter.id, { progress: `合成 ${lines.filter((l) => l.audio_path).length}/${lines.length}` });
      active.add(line.id);
      await renderLine(line, listRoles(chapter.book_id).find((r) => r.name === line.who), backend, dir);
      active.delete(line.id);
      failures = listLines(chapter.id).find((l) => l.id === line.id)?.error ? failures + 1 : 0;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, run));

  const now = getChapter(chapter.id);
  if (now?.want !== 'render') return;
  // Any edit drops the chapter recording, so one that is still here is current.
  if (now.audio_path) {
    updateChapter(chapter.id, { want: null, progress: null });
    return;
  }
  const lines = listLines(chapter.id);
  const bad = lines.filter((l) => l.error);
  if (bad.length) {
    updateChapter(chapter.id, { want: null, progress: null, error: `有 ${bad.length} 句没合成成功：${bad[0].error}` });
    return;
  }
  if (lines.some((l) => !l.audio_path)) return;
  assemble(chapter, lines);
}

function assemble(chapter: ChapterRow, lines: BookLine[]) {
  const rel = `${bookDir(chapter.book_id)}/chapter-${chapter.idx + 1}-${Date.now().toString(36)}.wav`;
  const temp = `${bookFile(rel)}.part`;
  const fd = openSync(/* turbopackIgnore: true */ temp, 'w');
  let format: WavFormat | null = null;
  let bytes = 0;
  try {
    writeSync(fd, Buffer.alloc(44));
    for (const line of lines) {
      const wav = readFileSync(/* turbopackIgnore: true */ bookFile(line.audio_path!));
      const own = parseWavHeader(wav);
      if (!own) throw new Error('有一句的录音文件损坏，请重做那一句');
      if (format && own.sampleRate !== format.sampleRate) throw new Error('各句采样率不一致，请把这一章重新生成');
      format = own;
      bytes += writeSync(fd, wav.subarray(own.dataOffset));
      bytes += writeSync(fd, silence(own, line.pause));
    }
    writeSync(fd, wavHeader(format!, bytes), 0, 44, 0);
  } finally {
    closeSync(fd);
  }
  renameSync(/* turbopackIgnore: true */ temp, /* turbopackIgnore: true */ bookFile(rel));
  updateChapter(chapter.id, { want: null, progress: null, error: null, audio_path: rel, seconds: pcmSeconds(format!, bytes) });
}
