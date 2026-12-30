import { NextResponse } from 'next/server';
import { rejectWhenOff } from '@/app/lib/books/enabled';
import { clearLines, getLine, listRoles, queueChapters, updateLine } from '@/app/lib/books/store';
import { kickBookWorker } from '@/app/lib/books/worker';
import { MAX_SEGMENT } from '@/app/lib/speech/segment';

type Ctx = { params: Promise<{ id: string; lineId: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  const off = rejectWhenOff();
  if (off) return off;
  const { id, lineId } = await params;
  const line = getLine(id, lineId);
  if (!line) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const patch: Parameters<typeof updateLine>[1] = {};
  if (typeof body.text === 'string') {
    patch.text = body.text.replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(patch.text!)) return NextResponse.json({ error: '正文不能为空' }, { status: 400 });
    if (patch.text!.length > MAX_SEGMENT * 1.5) return NextResponse.json({ error: `一句最多 ${MAX_SEGMENT * 1.5} 个字，太长会漏读` }, { status: 400 });
  }
  if (typeof body.who === 'string') {
    if (!listRoles(id).some((r) => r.name === body.who)) return NextResponse.json({ error: '没有这个角色' }, { status: 400 });
    patch.who = body.who;
  }
  if (typeof body.tone === 'string') patch.tone = body.tone.trim().slice(0, 200);
  if (Number.isFinite(body.pause)) patch.pause = Math.min(5, Math.max(0, body.pause));
  updateLine(line, patch);
  return NextResponse.json({ line: getLine(id, lineId) });
}

/** Records this line again, then rebuilds the chapter once every line is ready. */
export async function POST(_: Request, { params }: Ctx) {
  const off = rejectWhenOff();
  if (off) return off;
  const { id, lineId } = await params;
  const line = getLine(id, lineId);
  if (!line) return NextResponse.json({ error: 'not found' }, { status: 404 });
  clearLines([lineId]);
  queueChapters(id, [line.chapter_id], 'render');
  kickBookWorker();
  return NextResponse.json({ ok: true });
}
