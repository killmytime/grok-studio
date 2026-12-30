import { NextResponse } from 'next/server';
import { rejectWhenOff } from '@/app/lib/books/enabled';
import { updateRole } from '@/app/lib/books/store';
import { isVoiceRef } from '@/app/lib/speech/voices';

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; roleId: string }> }) {
  const off = rejectWhenOff();
  if (off) return off;
  const { id, roleId } = await params;
  const body = await req.json().catch(() => ({}));
  const patch: Parameters<typeof updateRole>[2] = {};
  if (typeof body.voice_ref === 'string') {
    if (!isVoiceRef(body.voice_ref)) return NextResponse.json({ error: '没有这个声音' }, { status: 400 });
    patch.voice_ref = body.voice_ref;
  }
  if (typeof body.tone === 'string') patch.tone = body.tone.trim().slice(0, 200);
  const role = updateRole(id, roleId, patch);
  if (!role) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ role });
}
