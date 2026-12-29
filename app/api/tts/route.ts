import { NextResponse } from 'next/server';
import { createReadStream, renameSync } from 'fs';
import { open } from 'fs/promises';
import { Readable } from 'stream';
import { join } from 'path';
import { resolveSpeechBackend } from '@/app/lib/backends';
import { ttsHealth } from '@/app/lib/providers/tts';
import { conversationCast } from '@/app/lib/characters';
import { usableTurns } from '@/app/lib/chat-context';
import { getMessage, getSetting, listMessages, mergeMessageExtra } from '@/app/lib/db';
import { audioFileExists, ensureAudioDir, removeAudioFile } from '@/app/lib/audio';
import { directorEnabled } from '@/app/lib/speech/director';
import { NARRATOR } from '@/app/lib/speech/segment';
import { speak, type AudioPart, type SpeakOptions, type VoiceChoice } from '@/app/lib/speech/synth';
import { wavHeader } from '@/app/lib/speech/wav';
import type { Message } from '@/app/lib/types';

const DATA_DIR = process.env.DATA_DIR || './data';

function fileResponse(rel: string) {
  const nodeStream = createReadStream(/* turbopackIgnore: true */ join(DATA_DIR, rel));
  return new Response(Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, {
    headers: {
      'Content-Type': 'audio/wav',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Audio-Path': rel,
      'X-Audio-Cached': '1',
    },
  });
}

export async function GET() {
  const backend = resolveSpeechBackend();
  if (!backend?.baseUrl) {
    return NextResponse.json({ ok: false, error: '未配置朗读供应商' }, { status: 400 });
  }
  const result = await ttsHealth(backend);
  return NextResponse.json({
    ok: result.ok,
    status: result.status,
    body: result.body,
    backend: result.backend,
    voice: backend.voice,
  });
}

/** Voices and director input for a chat message, from the characters switched on in its conversation. */
function castOptions(msg: Message | undefined): Pick<SpeakOptions, 'voiceFor' | 'director' | 'speaker'> {
  const cast = msg?.role === 'assistant' ? conversationCast(msg.conversation_id).cast : [];
  const voices = new Map<string, VoiceChoice>(cast.map((c) => [c.name, { ref: c.voice_ref, tone: c.voice_tone }]));
  const narrator: VoiceChoice = { ref: getSetting('narrator_voice', '') || cast[0]?.voice_ref || '', tone: '' };
  const voiceFor = (who: string) => voices.get(who) || narrator;
  if (!msg || !cast.length) return { voiceFor, speaker: NARRATOR };
  if (!directorEnabled()) return { voiceFor, speaker: cast[0].name };
  const all = listMessages(msg.conversation_id);
  const before = usableTurns(all.slice(0, all.findIndex((m) => m.id === msg.id))).slice(-4)
    .map((m) => `${m.role === 'user' ? '用户' : '回复'}：${m.content.slice(-300)}`).join('\n');
  return {
    voiceFor,
    speaker: cast[0].name,
    director: { roles: cast.map((c) => ({ name: c.name, description: c.persona })), before },
  };
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const messageId = typeof body.message_id === 'string' ? body.message_id : '';
  const msg = messageId ? getMessage(messageId) : undefined;
  const old = msg?.extra_json?.audio_path as string | undefined;
  if (old && !body.force && audioFileExists(old)) return fileResponse(old);

  const abort = new AbortController();
  let parts: AsyncGenerator<AudioPart>;
  let first: AudioPart;
  try {
    const backend = resolveSpeechBackend();
    if (!backend?.baseUrl) throw Object.assign(new Error('未配置朗读供应商'), { status: 400 });
    const cast = castOptions(msg);
    const instruct = String(body.instruct || '');
    const preset = typeof body.voice === 'string' && body.voice ? body.voice : '';
    parts = speak(String(body.text || body.input || msg?.content || ''), {
      ...cast,
      voiceFor: preset || instruct ? (who) => {
        const voice = cast.voiceFor(who);
        return { ref: preset ? `preset:${preset}` : voice.ref, tone: instruct || voice.tone };
      } : cast.voiceFor,
      backend,
      voiceName: preset || undefined,
      language: body.language,
      seed: body.seed === '' || body.seed == null || Number.isNaN(Number(body.seed)) ? undefined : Number(body.seed),
      signal: abort.signal,
    });
    first = (await parts.next()).value as AudioPart;
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: e.status || 500 });
  }

  // A new name per recording, so a re-read never plays the browser's copy of the old one.
  const rel = msg ? `audio/${msg.id}-${Date.now().toString(36)}.wav` : '';
  const abs = rel && join(/* turbopackIgnore: true */ DATA_DIR, rel);
  const temp = abs && `${abs}.part`;
  if (abs) ensureAudioDir();
  const file = temp ? await open(/* turbopackIgnore: true */ temp, 'w') : null;
  let bytes = 0;
  let pending: AudioPart | null = first;
  let closed = false;

  const discard = async () => {
    if (closed) return;
    closed = true;
    abort.abort();
    parts.return(undefined).catch(() => {});
    await file?.close().catch(() => {});
    if (temp) removeAudioFile(temp);
  };

  await file?.write(wavHeader(first.format, 0));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(wavHeader(first.format)));
    },
    async pull(controller) {
      try {
        for (;;) {
          const part: AudioPart | null = pending || (await parts.next()).value || null;
          pending = null;
          if (closed) return;
          if (!part) break;
          if (!part.pcm.length) continue;
          await file?.write(part.pcm);
          bytes += part.pcm.length;
          controller.enqueue(new Uint8Array(part.pcm));
          return;
        }
        if (file && temp && abs) {
          await file.write(wavHeader(first.format, bytes), 0, 44, 0);
          await file.close();
          renameSync(/* turbopackIgnore: true */ temp, /* turbopackIgnore: true */ abs);
          mergeMessageExtra(messageId, { audio_path: rel });
          if (old && old !== rel) removeAudioFile(join(/* turbopackIgnore: true */ DATA_DIR, old));
        }
        closed = true;
        controller.close();
      } catch (e: any) {
        if (closed) return;
        await discard();
        controller.error(e);
      }
    },
    cancel: discard,
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'audio/wav',
      'Cache-Control': 'no-store',
      ...(rel ? { 'X-Audio-Path': rel, 'X-Audio-Cached': '0' } : {}),
    },
  });
}
