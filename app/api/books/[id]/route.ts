import { NextResponse } from 'next/server';
import { rejectWhenOff } from '@/app/lib/books/enabled';
import { deleteBook, getBook, listChapters, listRoles, pauseBook, queueChapters, updateBook } from '@/app/lib/books/store';
import { kickBookWorker } from '@/app/lib/books/worker';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Ctx) {
  const off = rejectWhenOff();
  if (off) return off;
  const { id } = await params;
  const book = getBook(id);
  if (!book) return NextResponse.json({ error: 'not found' }, { status: 404 });
  kickBookWorker();
  return NextResponse.json({ book, roles: listRoles(id), chapters: listChapters(id) });
}

/** `scan` lists characters again; `direct` and `render` queue chapters; `pause` empties the queue. */
export async function POST(req: Request, { params }: Ctx) {
  const off = rejectWhenOff();
  if (off) return off;
  const { id } = await params;
  if (!getBook(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const ids: string[] = Array.isArray(body.chapters) ? body.chapters.map(String) : [];
  if (body.action === 'scan') updateBook(id, { scan: 'pending', scan_error: null });
  else if (body.action === 'pause') pauseBook(id);
  else if ((body.action === 'direct' || body.action === 'render') && ids.length) queueChapters(id, ids, body.action);
  else return NextResponse.json({ error: '不支持的操作' }, { status: 400 });
  kickBookWorker();
  return NextResponse.json({ ok: true });
}

export async function DELETE(_: Request, { params }: Ctx) {
  const off = rejectWhenOff();
  if (off) return off;
  if (!deleteBook((await params).id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
