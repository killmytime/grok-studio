import { NextResponse } from 'next/server';
import { rejectWhenOff } from '@/app/lib/books/enabled';
import { getChapter, listLines } from '@/app/lib/books/store';

export async function GET(_: Request, { params }: { params: Promise<{ id: string; chapterId: string }> }) {
  const off = rejectWhenOff();
  if (off) return off;
  const { id, chapterId } = await params;
  const chapter = getChapter(chapterId);
  if (!chapter || chapter.book_id !== id) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ chapter, lines: listLines(chapterId) });
}
