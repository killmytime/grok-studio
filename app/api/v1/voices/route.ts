import { NextResponse } from 'next/server';
import { apiError, rejectWithoutKey } from '@/app/lib/api-key';
import { resolveSpeechBackend } from '@/app/lib/backends';
import { getIntegration } from '@/app/lib/integrations/catalog';
import { listVoices, presetVoices, supportsReference } from '@/app/lib/speech/voices';

export async function GET(req: Request) {
  const rejected = rejectWithoutKey(req);
  if (rejected) return rejected;
  const backend = resolveSpeechBackend();
  if (!backend || !supportsReference(backend)) return NextResponse.json({ voices: [] });
  try {
    const presets = await presetVoices(backend);
    return NextResponse.json({
      voices: [
        ...listVoices().map((v) => ({ id: v.id, name: v.name, description: v.description })),
        ...presets.map((p) => ({ id: p.id, name: p.id, description: p.description })),
      ],
    });
  } catch {
    return apiError(502, `连不上 ${getIntegration(backend.provider).label}，请确认它已启动`);
  }
}
