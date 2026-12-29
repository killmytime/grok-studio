import { NextResponse } from 'next/server';
import { readFileSync } from 'fs';
import { resolveSpeechBackend } from '@/app/lib/backends';
import { isVoiceRef, resolveReference } from '@/app/lib/speech/voices';

export async function GET(req: Request) {
  const ref = new URL(req.url).searchParams.get('ref') || '';
  if (!isVoiceRef(ref)) return NextResponse.json({ error: '没有这个声音' }, { status: 404 });
  try {
    const backend = resolveSpeechBackend();
    const found = backend && await resolveReference(ref, backend);
    if (!found) return NextResponse.json({ error: '当前朗读服务不支持固定音色' }, { status: 400 });
    return new Response(new Uint8Array(readFileSync(/* turbopackIgnore: true */ found.abs)), {
      headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-cache' },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: e.status || 500 });
  }
}
