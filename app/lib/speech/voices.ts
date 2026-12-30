import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { bearerHeaders, ttsServiceRoot, type SpeechBackend } from '../backends';
import { getDb } from '../db';
import { getIntegration, hasSpeechTrait } from '../integrations/catalog';
import { openSpeechStream } from '../providers/tts';
import { parseWavHeader } from '../wav-stream-player';
import { pcmSeconds, wavHeader } from './wav';

const DATA_DIR = process.env.DATA_DIR || './data';
const PRESET = 'preset:';

/** Read once per voice; the result is what keeps the voice from drifting between segments. */
export const REFERENCE_TEXT = '今天的天气很好，我们一起去公园里散步吧。晚上回来，再泡一杯热茶，慢慢聊聊最近发生的事情。';

export interface VoiceProfile {
  id: string;
  name: string;
  source: 'design' | 'upload';
  description: string;
  ref_path: string;
  ref_text: string;
  created_at: string;
}

export interface PresetVoice {
  id: string;
  description: string;
}

export interface VoiceReference {
  abs: string;
  text: string;
}

function dataPath(rel: string) {
  return join(/* turbopackIgnore: true */ DATA_DIR, rel);
}

function writeRef(rel: string, wav: Buffer) {
  const abs = dataPath(rel);
  mkdirSync(/* turbopackIgnore: true */ join(abs, '..'), { recursive: true });
  const temp = `${abs}.${crypto.randomUUID()}.tmp`;
  writeFileSync(/* turbopackIgnore: true */ temp, wav);
  renameSync(/* turbopackIgnore: true */ temp, /* turbopackIgnore: true */ abs);
}

/** Streamed WAVs carry placeholder sizes. Rewrites the header and rejects anything that is not PCM16. */
export function normalizeWav(buf: Buffer): { wav: Buffer; seconds: number } {
  const format = parseWavHeader(buf);
  if (!format || format.audioFormat !== 1 || format.bitsPerSample !== 16) throw badRequest('需要 16 位 PCM 的 WAV 音频');
  const usable = Math.floor((buf.length - format.dataOffset) / format.blockAlign) * format.blockAlign;
  const pcm = buf.subarray(format.dataOffset, format.dataOffset + usable);
  return { wav: Buffer.concat([wavHeader(format, pcm.length), pcm]), seconds: pcmSeconds(format, pcm.length) };
}

function badRequest(message: string) {
  return Object.assign(new Error(message), { status: 400 });
}

export function listVoices(): VoiceProfile[] {
  return getDb().prepare('SELECT * FROM voices ORDER BY created_at ASC').all() as VoiceProfile[];
}

export function getVoice(id: string): VoiceProfile | undefined {
  return getDb().prepare('SELECT * FROM voices WHERE id = ?').get(id) as VoiceProfile | undefined;
}

export function createVoice(input: { name: string; source: VoiceProfile['source']; description?: string; refText: string; wav: Buffer }): VoiceProfile {
  const { wav, seconds } = normalizeWav(input.wav);
  if (seconds < 2 || seconds > 30) throw badRequest(`参考音频要在 2 到 30 秒之间，这段是 ${seconds.toFixed(1)} 秒`);
  const id = crypto.randomUUID();
  const rel = `voices/profiles/${id}.wav`;
  writeRef(rel, wav);
  getDb().prepare(`
    INSERT INTO voices (id, name, source, description, ref_path, ref_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, input.name, input.source, input.description || '', rel, input.refText, new Date().toISOString());
  return getVoice(id)!;
}

/** Cards and book roles that used the voice go back to the default. */
export function deleteVoice(id: string): boolean {
  const voice = getVoice(id);
  if (!voice) return false;
  const db = getDb();
  db.transaction(() => {
    db.prepare(`UPDATE characters SET voice_ref = '' WHERE voice_ref = ?`).run(id);
    db.prepare(`UPDATE book_roles SET voice_ref = '' WHERE voice_ref = ?`).run(id);
    db.prepare(`DELETE FROM settings WHERE key = 'narrator_voice' AND value = ?`).run(id);
    db.prepare('DELETE FROM voices WHERE id = ?').run(id);
  })();
  try { unlinkSync(/* turbopackIgnore: true */ dataPath(voice.ref_path)); } catch {}
  return true;
}

export function supportsReference(backend: SpeechBackend | null): boolean {
  return !!backend && hasSpeechTrait(backend.provider, 'reference');
}

/** Breeze describes most of its own voices in English. */
const PRESET_NAMES: Record<string, string> = {
  echo: '清亮自信的青年男声', onyx: '低沉威严的男声', nova: '温暖明亮的青年女声', shimmer: '轻柔细腻的女声',
  coral: '活泼亲切的女声', sage: '冷静克制的声音', fable: '讲故事的声音', alloy: '平和中性的声音',
};

export async function presetVoices(backend: SpeechBackend): Promise<PresetVoice[]> {
  const res = await fetch(`${ttsServiceRoot(backend.baseUrl)}/v1/audio/voices`, {
    headers: bearerHeaders(backend.apiKey), signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`音色列表返回 ${res.status}`);
  const data = await res.json();
  return (Array.isArray(data.voices) ? data.voices : [])
    .map((v: any) => (typeof v === 'string' ? { id: v, description: '' } : { id: String(v?.id || ''), description: String(v?.description || '') }))
    .filter((v: PresetVoice) => v.id)
    .map((v: PresetVoice) => ({ ...v, description: PRESET_NAMES[v.id] || v.description }));
}

async function readAll(opts: Parameters<typeof openSpeechStream>[0]): Promise<Buffer> {
  const { upstream } = await openSpeechStream(opts);
  return Buffer.from(await upstream.arrayBuffer());
}

const pendingPresets = new Map<string, Promise<void>>();

async function presetReference(id: string, backend: SpeechBackend): Promise<VoiceReference> {
  const rel = `voices/presets/${id.replace(/[^\w-]/g, '_')}.wav`;
  const abs = dataPath(rel);
  if (!existsSync(/* turbopackIgnore: true */ abs)) {
    const running = pendingPresets.get(abs) || readAll({ text: REFERENCE_TEXT, voice: id, seed: 7, backend: { ...backend, instruct: '' } })
      .then((buf) => writeRef(rel, normalizeWav(buf).wav))
      .finally(() => pendingPresets.delete(abs));
    pendingPresets.set(abs, running);
    await running;
  }
  return { abs, text: REFERENCE_TEXT };
}

/** `ref` is a saved voice id, `preset:<name>`, or empty for the bound default. Null means the service cannot hold a reference. */
export async function resolveReference(ref: string, backend: SpeechBackend): Promise<VoiceReference | null> {
  if (!supportsReference(backend)) return null;
  const voice = ref && !ref.startsWith(PRESET) ? getVoice(ref) : undefined;
  if (voice && existsSync(/* turbopackIgnore: true */ dataPath(voice.ref_path))) {
    return { abs: dataPath(voice.ref_path), text: voice.ref_text };
  }
  return presetReference(ref.startsWith(PRESET) ? ref.slice(PRESET.length) : backend.voice || getIntegration(backend.provider).defaultModels.speech || '', backend);
}

export function isVoiceRef(ref: string): boolean {
  return ref === '' || /^preset:[\w-]{1,40}$/.test(ref) || !!getVoice(ref);
}

const draftRel = (id: string) => `voices/drafts/${id}.wav`;

export async function designVoice(description: string, backend: SpeechBackend): Promise<{ id: string; path: string }> {
  if (!hasSpeechTrait(backend.provider, 'design')) throw badRequest('当前朗读服务不能用文字设计音色，请把「朗读」绑到 Breeze TTS');
  const buf = await readAll({
    text: REFERENCE_TEXT, rawInstruct: description, seed: Math.floor(Math.random() * 1e9), backend: { ...backend, instruct: '' },
  });
  const id = crypto.randomUUID();
  writeRef(draftRel(id), normalizeWav(buf).wav);
  return { id, path: draftRel(id) };
}

export function draftPath(id: string): string | null {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const abs = dataPath(draftRel(id));
  return existsSync(/* turbopackIgnore: true */ abs) ? abs : null;
}

export function clearOldDrafts() {
  const dir = dataPath('voices/drafts');
  if (!existsSync(/* turbopackIgnore: true */ dir)) return;
  for (const name of readdirSync(/* turbopackIgnore: true */ dir)) {
    const abs = join(/* turbopackIgnore: true */ dir, name);
    if (Date.now() - statSync(/* turbopackIgnore: true */ abs).mtimeMs > 86_400_000) unlinkSync(/* turbopackIgnore: true */ abs);
  }
}
