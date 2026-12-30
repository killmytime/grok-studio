import { NextResponse } from 'next/server';
import { readFileSync } from 'fs';
import { resolveSpeechBackend } from '@/app/lib/backends';
import { getIntegration } from '@/app/lib/integrations/catalog';
import { getSetting } from '@/app/lib/db';
import { directorEnabled, directorOptions, resolveDirectorBackend } from '@/app/lib/speech/director';
import { createVoice, draftPath, listVoices, presetVoices, REFERENCE_TEXT, supportsReference } from '@/app/lib/speech/voices';

export async function GET() {
  const backend = resolveSpeechBackend();
  const director = resolveDirectorBackend();
  let presets: Awaited<ReturnType<typeof presetVoices>> = [];
  let error = '';
  if (backend && supportsReference(backend)) {
    try {
      presets = await presetVoices(backend);
    } catch {
      error = `连不上 ${getIntegration(backend.provider).label}，请确认它已启动`;
    }
  }
  return NextResponse.json({
    voices: listVoices(),
    presets,
    error,
    supported: supportsReference(backend),
    speech: !!backend?.baseUrl,
    narrator_voice: getSetting('narrator_voice', ''),
    director: {
      enabled: directorEnabled(),
      value: getSetting('director_backend', ''),
      current: director.model,
      options: directorOptions(),
    },
  });
}

/** JSON saves a designed draft. Multipart saves an uploaded recording with its transcript. */
export async function POST(req: Request) {
  try {
    if (req.headers.get('content-type')?.includes('application/json')) {
      const body = await req.json().catch(() => ({}));
      const name = String(body.name || '').trim().slice(0, 40);
      const draft = draftPath(String(body.draft_id || ''));
      if (!name) return NextResponse.json({ error: '给声音起个名字' }, { status: 400 });
      if (!draft) return NextResponse.json({ error: '这一版试听已经过期，请重新生成' }, { status: 404 });
      return NextResponse.json({
        voice: createVoice({
          name, source: 'design', description: String(body.description || '').slice(0, 500),
          refText: REFERENCE_TEXT, wav: readFileSync(/* turbopackIgnore: true */ draft),
        }),
      });
    }
    const form = await req.formData();
    const name = String(form.get('name') || '').trim().slice(0, 40);
    const refText = String(form.get('ref_text') || '').replace(/\s+/g, ' ').trim();
    const file = form.get('ref_audio');
    if (!name || !refText || !(file instanceof File)) {
      return NextResponse.json({ error: '名字、录音和逐字文稿都要有' }, { status: 400 });
    }
    return NextResponse.json({
      voice: createVoice({ name, source: 'upload', refText, wav: Buffer.from(await file.arrayBuffer()) }),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: e.status || 500 });
  }
}
