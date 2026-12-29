import { rmSync } from 'fs';
import { join } from 'path';
import { getDb } from '../db';
import { NARRATOR, type Segment } from '../speech/segment';
import type { ImportedBook } from './import';

const DATA_DIR = process.env.DATA_DIR || './data';

export interface Book {
  id: string;
  title: string;
  scan: 'pending' | 'done' | null;
  scan_error: string | null;
  created_at: string;
}

export interface BookRole {
  id: string;
  book_id: string;
  name: string;
  gender: string;
  description: string;
  voice_ref: string;
  tone: string;
}

export interface ChapterRow {
  id: string;
  book_id: string;
  idx: number;
  title: string;
  text: string;
  want: 'direct' | 'render' | null;
  progress: string | null;
  error: string | null;
  audio_path: string | null;
  seconds: number | null;
}

export type ChapterSummary = Omit<ChapterRow, 'text'> & { chars: number; lines: number; ready: number };

export interface BookLine {
  id: string;
  chapter_id: string;
  idx: number;
  text: string;
  quote: number;
  who: string;
  tone: string;
  pause: number;
  rev: number;
  audio_path: string | null;
  seconds: number | null;
  error: string | null;
}

export const bookDir = (bookId: string) => `audiobooks/${bookId}`;
export const bookFile = (rel: string) => join(/* turbopackIgnore: true */ DATA_DIR, rel);

function removeFiles(paths: Array<string | null>) {
  for (const p of paths) if (p) rmSync(/* turbopackIgnore: true */ bookFile(p), { force: true });
}

export function createBook(input: ImportedBook): Book {
  const db = getDb();
  const id = crypto.randomUUID();
  db.transaction(() => {
    db.prepare(`INSERT INTO books (id, title, scan, created_at) VALUES (?, ?, 'pending', ?)`).run(id, input.title, new Date().toISOString());
    const add = db.prepare('INSERT INTO book_chapters (id, book_id, idx, title, text) VALUES (?, ?, ?, ?, ?)');
    input.chapters.forEach((c, i) => add.run(crypto.randomUUID(), id, i, c.title, c.text));
    addRole(id, { name: NARRATOR, description: '叙述部分' });
  })();
  return getBook(id)!;
}

export function listBooks(): Array<Book & { chapters: number; done: number; busy: number }> {
  return getDb().prepare(`
    SELECT b.*, COUNT(c.id) AS chapters, COUNT(c.audio_path) AS done, COUNT(c.want) AS busy
    FROM books b LEFT JOIN book_chapters c ON c.book_id = b.id
    GROUP BY b.id ORDER BY b.created_at DESC
  `).all() as any[];
}

export function getBook(id: string): Book | undefined {
  return getDb().prepare('SELECT * FROM books WHERE id = ?').get(id) as Book | undefined;
}

export function updateBook(id: string, patch: Partial<Pick<Book, 'title' | 'scan' | 'scan_error'>>) {
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  if (keys.length) getDb().prepare(`UPDATE books SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k] ?? null), id);
}

export function deleteBook(id: string): boolean {
  const gone = getDb().prepare('DELETE FROM books WHERE id = ?').run(id).changes > 0;
  if (gone) rmSync(/* turbopackIgnore: true */ bookFile(bookDir(id)), { recursive: true, force: true });
  return gone;
}

export function listRoles(bookId: string): BookRole[] {
  return getDb().prepare('SELECT * FROM book_roles WHERE book_id = ? ORDER BY created_at, rowid').all(bookId) as BookRole[];
}

export function addRole(bookId: string, role: { name: string; gender?: string; description?: string; voice_ref?: string }) {
  getDb().prepare(`
    INSERT INTO book_roles (id, book_id, name, gender, description, voice_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (book_id, name) DO UPDATE SET
      gender = CASE WHEN gender = '' THEN excluded.gender ELSE gender END,
      description = CASE WHEN description = '' THEN excluded.description ELSE description END
  `).run(crypto.randomUUID(), bookId, role.name, role.gender || '', role.description || '', role.voice_ref || '', new Date().toISOString());
}

/** A new voice or manner makes that role's recordings stale. Nothing is generated again until asked. */
export function updateRole(bookId: string, roleId: string, patch: { voice_ref?: string; tone?: string; description?: string }): BookRole | undefined {
  const db = getDb();
  const old = db.prepare('SELECT * FROM book_roles WHERE id = ? AND book_id = ?').get(roleId, bookId) as BookRole | undefined;
  if (!old) return undefined;
  const next = { ...old, ...patch };
  db.prepare('UPDATE book_roles SET voice_ref = ?, tone = ?, description = ? WHERE id = ?').run(next.voice_ref, next.tone, next.description, roleId);
  if (next.voice_ref !== old.voice_ref || next.tone !== old.tone) {
    const lines = db.prepare(`
      SELECT l.id FROM book_lines l JOIN book_chapters c ON c.id = l.chapter_id WHERE c.book_id = ? AND l.who = ?
    `).all(bookId, old.name) as { id: string }[];
    clearLines(lines.map((l) => l.id));
  }
  return next;
}

export function listChapters(bookId: string): ChapterSummary[] {
  return getDb().prepare(`
    SELECT c.id, c.book_id, c.idx, c.title, c.want, c.progress, c.error, c.audio_path, c.seconds, LENGTH(c.text) AS chars,
      (SELECT COUNT(*) FROM book_lines l WHERE l.chapter_id = c.id) AS lines,
      (SELECT COUNT(l.audio_path) FROM book_lines l WHERE l.chapter_id = c.id) AS ready
    FROM book_chapters c WHERE c.book_id = ? ORDER BY c.idx
  `).all(bookId) as ChapterSummary[];
}

export function getChapter(id: string): ChapterRow | undefined {
  return getDb().prepare('SELECT * FROM book_chapters WHERE id = ?').get(id) as ChapterRow | undefined;
}

export function updateChapter(id: string, patch: Partial<Pick<ChapterRow, 'want' | 'progress' | 'error' | 'audio_path' | 'seconds'>>) {
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  getDb().prepare(`UPDATE book_chapters SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k] ?? null), id);
}

export function queueChapters(bookId: string, chapterIds: string[], want: 'direct' | 'render') {
  const db = getDb();
  const queue = db.prepare('UPDATE book_chapters SET want = ?, queued_at = ?, error = NULL, progress = NULL WHERE id = ? AND book_id = ?');
  const forgive = db.prepare('UPDATE book_lines SET error = NULL WHERE chapter_id = ?');
  const now = new Date().toISOString();
  db.transaction(() => {
    for (const id of chapterIds) {
      if (want === 'direct') dropLines(id);
      queue.run(want, now, id, bookId);
      forgive.run(id);
    }
  })();
}

export function pauseBook(bookId: string) {
  getDb().prepare('UPDATE book_chapters SET want = NULL, progress = NULL WHERE book_id = ?').run(bookId);
}

export function nextQueuedChapter(): ChapterRow | undefined {
  return getDb().prepare('SELECT * FROM book_chapters WHERE want IS NOT NULL ORDER BY queued_at, idx LIMIT 1').get() as ChapterRow | undefined;
}

export function listLines(chapterId: string): BookLine[] {
  return getDb().prepare('SELECT * FROM book_lines WHERE chapter_id = ? ORDER BY idx').all(chapterId) as BookLine[];
}

export function getLine(bookId: string, lineId: string): BookLine | undefined {
  return getDb().prepare(`
    SELECT l.* FROM book_lines l JOIN book_chapters c ON c.id = l.chapter_id WHERE l.id = ? AND c.book_id = ?
  `).get(lineId, bookId) as BookLine | undefined;
}

function dropLines(chapterId: string) {
  const db = getDb();
  removeFiles([...listLines(chapterId).map((l) => l.audio_path), getChapter(chapterId)?.audio_path || null]);
  db.prepare('DELETE FROM book_lines WHERE chapter_id = ?').run(chapterId);
  db.prepare('UPDATE book_chapters SET audio_path = NULL, seconds = NULL WHERE id = ?').run(chapterId);
}

export function replaceLines(chapterId: string, segments: Segment[]) {
  const db = getDb();
  db.transaction(() => {
    dropLines(chapterId);
    const add = db.prepare('INSERT INTO book_lines (id, chapter_id, idx, text, quote, who, tone, pause) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    segments.forEach((s, i) => add.run(crypto.randomUUID(), chapterId, i, s.text, s.quote ? 1 : 0, s.who, s.tone, s.pause));
  })();
}

/** Drops the recording of these lines, and of the chapters that contain them. */
export function clearLines(ids: string[]) {
  const db = getDb();
  db.transaction(() => {
    for (const id of ids) {
      const line = db.prepare('SELECT * FROM book_lines WHERE id = ?').get(id) as BookLine | undefined;
      if (!line) continue;
      removeFiles([line.audio_path]);
      db.prepare('UPDATE book_lines SET audio_path = NULL, seconds = NULL, error = NULL, rev = rev + 1 WHERE id = ?').run(id);
      dropChapterAudio(line.chapter_id);
    }
  })();
}

function dropChapterAudio(chapterId: string) {
  removeFiles([getChapter(chapterId)?.audio_path || null]);
  updateChapter(chapterId, { audio_path: null, seconds: null });
}

export function updateLine(line: BookLine, patch: Partial<Pick<BookLine, 'text' | 'who' | 'tone' | 'pause'>>) {
  const next = { ...line, ...patch };
  getDb().prepare('UPDATE book_lines SET text = ?, who = ?, tone = ?, pause = ? WHERE id = ?').run(next.text, next.who, next.tone, next.pause, line.id);
  if (next.text !== line.text || next.who !== line.who || next.tone !== line.tone) clearLines([line.id]);
  else if (next.pause !== line.pause) dropChapterAudio(line.chapter_id);
}

/** False when the line was edited or removed while its audio was being made. */
export function saveLineAudio(line: BookLine, rel: string, seconds: number): boolean {
  return getDb().prepare('UPDATE book_lines SET audio_path = ?, seconds = ?, error = NULL WHERE id = ? AND rev = ?')
    .run(rel, seconds, line.id, line.rev).changes > 0;
}

export function failLine(line: BookLine, error: string) {
  getDb().prepare('UPDATE book_lines SET error = ? WHERE id = ? AND rev = ?').run(error, line.id, line.rev);
}
