import { NextResponse } from 'next/server';
import { deleteVoice } from '@/app/lib/speech/voices';

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!deleteVoice((await params).id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
