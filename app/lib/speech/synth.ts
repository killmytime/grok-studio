import type { SpeechBackend } from '../backends';
import { openSpeechStream } from '../providers/tts';
import { parseWavHeader, type WavFormat } from '../wav-stream-player';
import { directUnits, type DirectorRole } from './director';
import { cleanForSpeech, defaultLabels, mergeUnits, NARRATOR, splitUnits, type Label, type Segment, type Unit } from './segment';
import { resolveReference } from './voices';
import { silence } from './wav';

export interface VoiceChoice {
  ref: string;
  /** The character's usual manner; the director's note for the line is added to it. */
  tone: string;
}

export type AudioPart = { format: WavFormat; pcm: Buffer };

async function* readPcm(body: ReadableStream<Uint8Array>): AsyncGenerator<AudioPart> {
  const reader = body.getReader();
  let format: WavFormat | null = null;
  let rest: Buffer = Buffer.alloc(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest = Buffer.concat([rest, value]);
      if (!format) {
        format = parseWavHeader(rest);
        if (!format) continue;
        rest = rest.subarray(format.dataOffset);
      }
      const usable = rest.length - (rest.length % format.blockAlign);
      yield { format, pcm: rest.subarray(0, usable) };
      rest = rest.subarray(usable);
    }
    if (!format) throw new Error('TTS 没有返回可用的 WAV');
  } finally {
    reader.cancel().catch(() => {});
  }
}

export async function* synthesizeSegment(segment: Pick<Segment, 'text' | 'tone'>, voice: VoiceChoice, backend: SpeechBackend, opts: {
  seed?: number;
  voiceName?: string;
  language?: string;
  signal?: AbortSignal;
} = {}): AsyncGenerator<AudioPart> {
  const refAudio = await resolveReference(voice.ref, backend);
  const tone = [voice.tone, segment.tone].map((t) => t.trim()).filter(Boolean).join('。');
  const { upstream } = await openSpeechStream({
    text: segment.text, voice: opts.voiceName, language: opts.language, instruct: tone || undefined,
    seed: opts.seed, backend, refAudio: refAudio || undefined, signal: opts.signal,
  });
  yield* readPcm(upstream.body!);
}

export interface SpeakOptions {
  backend: SpeechBackend;
  voiceFor: (who: string) => VoiceChoice;
  /** Leave out to read with default labels. */
  director?: { roles: DirectorRole[]; before?: string; openCast?: boolean };
  speaker?: string;
  voiceName?: string;
  language?: string;
  seed?: number;
  signal?: AbortSignal;
}

/** Small, because nothing is heard until the first batch is labelled. */
const FIRST_BATCH = 4;
const BATCH = 24;

function batches(units: Unit[]): Unit[][] {
  const out: Unit[][] = [];
  for (let i = 0; i < units.length;) {
    const size = out.length ? BATCH : FIRST_BATCH;
    out.push(units.slice(i, i + size));
    i += size;
  }
  return out;
}

/** Labels one batch while the previous one is being read, so only the first batch adds waiting time. */
async function* plan(units: Unit[], opts: SpeakOptions): AsyncGenerator<Segment> {
  const speaker = opts.speaker || NARRATOR;
  // A reply without any quotation marks is the character talking.
  const narrator = units.some((u) => u.quote) ? NARRATOR : speaker;
  const director = opts.director;
  if (!director) {
    yield* mergeUnits(units, defaultLabels(units, speaker, narrator));
    return;
  }
  const groups = batches(units);
  const label = (i: number): Promise<{ labels: Label[] }> | null => {
    if (!groups[i]) return null;
    const run = directUnits(groups[i], {
      roles: director.roles, openCast: director.openCast, fallbackSpeaker: speaker, narrator,
      before: i ? groups[i - 1].slice(-6).map((u) => u.text).join('\n') : director.before,
      timeoutMs: i ? 40_000 : 20_000, signal: opts.signal,
    });
    run.catch(() => {});
    return run;
  };
  let next = label(0);
  for (let i = 0; i < groups.length; i++) {
    const { labels } = (await next)!;
    next = label(i + 1);
    yield* mergeUnits(groups[i], labels);
  }
}

export async function* speak(text: string, opts: SpeakOptions): AsyncGenerator<AudioPart> {
  const units = splitUnits(cleanForSpeech(text));
  if (!units.length) throw Object.assign(new Error('朗读文本为空'), { status: 400 });
  let format: WavFormat | null = null;
  let pause = 0;
  for await (const segment of plan(units, opts)) {
    for (let attempt = 0; ; attempt++) {
      let started = false;
      try {
        for await (const part of synthesizeSegment(segment, opts.voiceFor(segment.who), opts.backend, opts)) {
          if (format && (part.format.sampleRate !== format.sampleRate || part.format.channels !== format.channels)) {
            throw new Error('TTS 前后返回的采样率不一致');
          }
          if (!started && format && pause) yield { format, pcm: silence(format, pause) };
          format = part.format;
          started = true;
          yield part;
        }
        break;
      } catch (e: any) {
        // Replaying a half-heard segment would sound broken, and a bad request stays bad.
        if (started || attempt || opts.signal?.aborted || (e?.status >= 400 && e.status < 500)) throw e;
      }
    }
    pause = segment.pause;
  }
}
