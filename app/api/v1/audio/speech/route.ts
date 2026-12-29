import { apiError, rejectWithoutKey } from '@/app/lib/api-key';
import { resolveSpeechBackend, type SpeechBackend } from '@/app/lib/backends';
import { autoVoice, findRoles } from '@/app/lib/speech/cast';
import { directorEnabled } from '@/app/lib/speech/director';
import { cleanForSpeech, splitUnits } from '@/app/lib/speech/segment';
import { speak, type AudioPart, type VoiceChoice } from '@/app/lib/speech/synth';
import { listVoices, presetVoices, supportsReference } from '@/app/lib/speech/voices';
import { wavHeader } from '@/app/lib/speech/wav';

const MAX_CHARS = 5000;

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Accepts a voice's name or id. */
async function voiceFinder(backend: SpeechBackend, wanted: string[]): Promise<(voice: string) => string> {
  if (!supportsReference(backend) || !wanted.some(Boolean)) return () => '';
  const own = listVoices();
  const find = (voice: string) => own.find((v) => v.id === voice || v.name === voice)?.id;
  const presets = wanted.some((v) => v && !find(v)) ? await presetVoices(backend) : [];
  return (voice) => {
    if (!voice) return '';
    const ref = find(voice) || (presets.some((p) => p.id === voice) ? `preset:${voice}` : '');
    if (!ref) throw fail(400, `没有「${voice}」这个声音`);
    return ref;
  };
}

/**
 * Same request as OpenAI's speech endpoint, always answered in WAV. Extra fields: `roles` fixes who sounds like what,
 * `director: false` reads in one voice, `stream: true` sends audio while the rest is still being made.
 */
export async function POST(req: Request) {
  const rejected = rejectWithoutKey(req);
  if (rejected) return rejected;
  const abort = new AbortController();
  req.signal?.addEventListener('abort', () => abort.abort());
  try {
    const body = await req.json().catch(() => null);
    const text = String(body?.input || body?.text || '');
    if (!text.trim()) throw fail(400, 'input 里要有文字');
    if (text.length > MAX_CHARS) throw fail(413, `一次最多 ${MAX_CHARS} 个字，请分段发送`);
    const backend = resolveSpeechBackend();
    if (!backend?.baseUrl) throw fail(503, '未配置朗读供应商');

    const given: Array<{ name: string; voice: string; tone: string; description: string }> = (Array.isArray(body.roles) ? body.roles : [])
      .map((r: any) => ({
        name: String(r?.name || '').trim().slice(0, 20), voice: String(r?.voice || ''),
        tone: String(r?.tone || '').slice(0, 200), description: String(r?.description || '').slice(0, 200),
      }))
      .filter((r: { name: string }) => r.name);
    const voice = String(body.voice || '');
    const refFor = await voiceFinder(backend, [voice, ...given.map((r) => r.voice)]);
    const narrator: VoiceChoice = { ref: refFor(voice), tone: String(body.instructions || '').slice(0, 200) };
    const voices = new Map<string, VoiceChoice>(given.map((r) => [r.name, { ref: refFor(r.voice), tone: r.tone }]));

    // Narration on its own has nothing to direct, so it starts at once.
    const directed = body.director !== false && directorEnabled() && splitUnits(cleanForSpeech(text)).some((u) => u.quote);
    const roles: Array<{ name: string; description: string }> = [...given];
    if (directed && !given.length) {
      const found = await findRoles(text, { timeoutMs: 30_000, signal: abort.signal }).catch((e) => {
        if (abort.signal.aborted) throw e;
        return [];
      });
      for (const r of found) {
        if (voices.has(r.name)) continue;
        voices.set(r.name, { ref: supportsReference(backend) ? autoVoice([narrator.ref, ...[...voices.values()].map((v) => v.ref)], r.gender) : '', tone: '' });
        roles.push(r);
      }
    }

    const parts = speak(text, {
      backend,
      voiceFor: (who) => voices.get(who) || narrator,
      director: directed ? { roles, openCast: true } : undefined,
      voiceName: supportsReference(backend) ? undefined : voice || undefined,
      signal: abort.signal,
    });
    const first = (await parts.next()).value as AudioPart;
    return body.stream === true ? streamed(first, parts, abort) : await whole(first, parts);
  } catch (e: any) {
    return apiError(e.status || 502, e.message);
  }
}

async function whole(first: AudioPart, parts: AsyncGenerator<AudioPart>) {
  const chunks = [first.pcm];
  for await (const part of parts) chunks.push(part.pcm);
  const pcm = Buffer.concat(chunks);
  return new Response(new Uint8Array(Buffer.concat([wavHeader(first.format, pcm.length), pcm])), { headers: { 'Content-Type': 'audio/wav' } });
}

function streamed(first: AudioPart, parts: AsyncGenerator<AudioPart>, abort: AbortController) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(Buffer.concat([wavHeader(first.format), first.pcm])));
    },
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await parts.next();
          if (done) return controller.close();
          if (!value.pcm.length) continue;
          return controller.enqueue(new Uint8Array(value.pcm));
        }
      } catch (e) {
        controller.error(e);
      }
    },
    cancel() {
      abort.abort();
      parts.return(undefined).catch(() => {});
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}
