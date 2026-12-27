import { NextResponse } from 'next/server';
import { getConversation, deleteConversation, updateConversation, updateConversationSummary } from '@/app/lib/db';
import { setConversationCast } from '@/app/lib/characters';
import { parseCast } from '@/app/lib/character-prompt';

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const conv = getConversation(id);
  if (!conv) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json(conv);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json();
  if (body.cast) {
    if (!getConversation(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    setConversationCast(id, parseCast(body.cast));
  } else if (body.summary) {
    updateConversationSummary(id, body.summary);
  } else if (body.title) {
    updateConversation(id, { title: body.title });
  } else {
    return NextResponse.json({ error: 'title, summary or cast required' }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  deleteConversation(id);
  return NextResponse.json({ ok: true });
}
