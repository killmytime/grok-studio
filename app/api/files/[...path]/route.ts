import { NextResponse } from 'next/server';
import { createReadStream, statSync } from 'fs';
import { resolve, sep } from 'path';
import { Readable } from 'stream';

const DATA_DIR = resolve(/* turbopackIgnore: true */ process.env.DATA_DIR || './data');

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', wav: 'audio/wav', mp3: 'audio/mpeg',
};

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const relative = (await params).path.join('/');
  const fullPath = resolve(/* turbopackIgnore: true */ DATA_DIR, relative);
  const stat = fullPath.startsWith(DATA_DIR + sep)
    ? statSync(/* turbopackIgnore: true */ fullPath, { throwIfNoEntry: false })
    : undefined;
  if (!stat?.isFile()) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const mime = MIME[(relative.split('.').pop() || 'png').toLowerCase()] || 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': mime.startsWith('audio/') ? 'no-cache' : 'public, max-age=31536000, immutable',
  };
  const body = (start: number, end: number) => (stat.size
    ? Readable.toWeb(createReadStream(/* turbopackIgnore: true */ fullPath, { start, end })) as ReadableStream<Uint8Array>
    : null);

  // Players need ranges to seek in a chapter that is tens of megabytes long.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    return new Response(body(start, end), {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(end - start + 1) },
    });
  }
  return new Response(body(0, stat.size - 1), { headers: { ...headers, 'Content-Length': String(stat.size) } });
}
