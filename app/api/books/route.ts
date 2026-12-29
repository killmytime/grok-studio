import { NextResponse } from 'next/server';
import { importBook } from '@/app/lib/books/import';
import { createBook, listBooks } from '@/app/lib/books/store';
import { kickBookWorker } from '@/app/lib/books/worker';

export async function GET() {
  kickBookWorker();
  return NextResponse.json({ books: listBooks() });
}

export async function POST(req: Request) {
  try {
    const file = (await req.formData()).get('file');
    if (!(file instanceof File) || !file.size) return NextResponse.json({ error: '请选择 TXT 或 EPUB 文件' }, { status: 400 });
    const book = createBook(importBook(file.name, Buffer.from(await file.arrayBuffer())));
    kickBookWorker();
    return NextResponse.json({ book });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: e.status || 500 });
  }
}
