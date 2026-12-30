import { NextResponse } from 'next/server';
import { rejectWhenOff } from '@/app/lib/books/enabled';
import { importBook, importText } from '@/app/lib/books/import';
import { createBook, listBooks, listChapters, queueChapters } from '@/app/lib/books/store';
import { kickBookWorker } from '@/app/lib/books/worker';

export async function GET() {
  const off = rejectWhenOff();
  if (off) return off;
  kickBookWorker();
  return NextResponse.json({ books: listBooks() });
}

/** Multipart uploads a file. JSON takes pasted text, and `render` starts recording right away. */
export async function POST(req: Request) {
  const off = rejectWhenOff();
  if (off) return off;
  try {
    if (req.headers.get('content-type')?.includes('application/json')) {
      const body = await req.json().catch(() => ({}));
      const book = createBook(importText(String(body.text || ''), String(body.title || '')));
      if (body.render) queueChapters(book.id, listChapters(book.id).map((c) => c.id), 'render');
      kickBookWorker();
      return NextResponse.json({ book });
    }
    const file = (await req.formData()).get('file');
    if (!(file instanceof File) || !file.size) return NextResponse.json({ error: '请选择 TXT 或 EPUB 文件' }, { status: 400 });
    const book = createBook(importBook(file.name, Buffer.from(await file.arrayBuffer())));
    kickBookWorker();
    return NextResponse.json({ book });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: e.status || 500 });
  }
}
