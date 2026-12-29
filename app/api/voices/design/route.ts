import { NextResponse } from 'next/server';
import { resolveSpeechBackend } from '@/app/lib/backends';
import { clearOldDrafts, designVoice } from '@/app/lib/speech/voices';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const description = String(body.description || '').trim().slice(0, 500);
  if (!description) return NextResponse.json({ error: '先描述一下想要的声音' }, { status: 400 });
  try {
    const backend = resolveSpeechBackend();
    if (!backend?.baseUrl) return NextResponse.json({ error: '未配置朗读供应商' }, { status: 400 });
    clearOldDrafts();
    return NextResponse.json({ draft: await designVoice(description, backend) });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: e.status || 500 });
  }
}
