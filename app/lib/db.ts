import Database from 'better-sqlite3';
import { join } from 'path';
import { mkdirSync, existsSync, unlinkSync } from 'fs';
import type { Message, ImageAsset, GalleryImage } from './types';

const DATA_DIR = process.env.DATA_DIR || './data';
const DB_PATH = join(DATA_DIR, 'grok-studio.db');

let db: Database.Database | null = null;

function ensureDataDir() {
  if (!existsSync(/* turbopackIgnore: true */ DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }
  const imagesDir = join(DATA_DIR, 'images');
  const thumbsDir = join(DATA_DIR, 'thumbs');
  const uploadsDir = join(DATA_DIR, 'uploads');
  [imagesDir, thumbsDir, uploadsDir].forEach(dir => {
    if (!existsSync(/* turbopackIgnore: true */ dir)) mkdirSync(dir, { recursive: true });
  });
}

export function getDb() {
  if (!db) {
    ensureDataDir();
    db = new Database(/* turbopackIgnore: true */ DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema(db);
  }
  return db;
}

function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_message_at TEXT NOT NULL,
      summary TEXT,
      summary_updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','assistant','system')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      extra_json TEXT,
      status TEXT DEFAULT 'completed',
      error_message TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      message_id TEXT,
      kind TEXT NOT NULL CHECK(kind IN ('generate','edit','upload')),
      prompt TEXT NOT NULL,
      negative_prompt TEXT,
      model TEXT NOT NULL,
      aspect_ratio TEXT NOT NULL,
      resolution TEXT NOT NULL,
      quality TEXT,
      n_index INTEGER NOT NULL DEFAULT 1,
      parent_image_id TEXT,
      file_path TEXT NOT NULL,
      thumb_path TEXT NOT NULL,
      mime TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      status TEXT DEFAULT 'completed',
      error_message TEXT,
      job_id TEXT,
      extra_json TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL,
      FOREIGN KEY (parent_image_id) REFERENCES images(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS characters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      appearance TEXT NOT NULL,
      outfit TEXT NOT NULL DEFAULT '',
      persona TEXT NOT NULL DEFAULT '',
      style TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vendors (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      extra_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vendor_models (
      id TEXT PRIMARY KEY,
      vendor_id TEXT NOT NULL,
      model TEXT NOT NULL,
      capabilities TEXT NOT NULL,
      extra_json TEXT,
      FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS capability_bindings (
      capability TEXT PRIMARY KEY,
      vendor_id TEXT NOT NULL,
      model TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS voices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      ref_path TEXT NOT NULL,
      ref_text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      scan TEXT,
      scan_error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS book_roles (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      name TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      voice_ref TEXT NOT NULL DEFAULT '',
      tone TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (book_id, name),
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS book_chapters (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      want TEXT,
      queued_at TEXT,
      progress TEXT,
      error TEXT,
      audio_path TEXT,
      seconds REAL,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS book_lines (
      id TEXT PRIMARY KEY,
      chapter_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      text TEXT NOT NULL,
      quote INTEGER NOT NULL DEFAULT 0,
      who TEXT NOT NULL,
      tone TEXT NOT NULL DEFAULT '',
      pause REAL NOT NULL DEFAULT 0.2,
      rev INTEGER NOT NULL DEFAULT 0,
      audio_path TEXT,
      seconds REAL,
      error TEXT,
      FOREIGN KEY (chapter_id) REFERENCES book_chapters(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_book_chapters ON book_chapters(book_id, idx);
    CREATE INDEX IF NOT EXISTS idx_book_lines ON book_lines(chapter_id, idx);
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_images_conv ON images(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_vendor_models ON vendor_models(vendor_id);
  `);

  // Migration: add status columns if not exist (for existing DBs)
  try {
    const msgCols = db.prepare("PRAGMA table_info(messages)").all() as any[];
    if (!msgCols.some(c => c.name === 'status')) {
      db.exec("ALTER TABLE messages ADD COLUMN status TEXT DEFAULT 'completed'");
    }
    if (!msgCols.some(c => c.name === 'error_message')) {
      db.exec("ALTER TABLE messages ADD COLUMN error_message TEXT");
    }
    const imgCols = db.prepare("PRAGMA table_info(images)").all() as any[];
    if (!imgCols.some(c => c.name === 'status')) {
      db.exec("ALTER TABLE images ADD COLUMN status TEXT DEFAULT 'completed'");
    }
    if (!imgCols.some(c => c.name === 'error_message')) {
      db.exec("ALTER TABLE images ADD COLUMN error_message TEXT");
    }
    if (!imgCols.some(c => c.name === 'job_id')) {
      db.exec('ALTER TABLE images ADD COLUMN job_id TEXT');
    }
    if (!imgCols.some(c => c.name === 'extra_json')) {
      db.exec('ALTER TABLE images ADD COLUMN extra_json TEXT');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_images_job ON images(job_id)');
    const convCols = db.prepare("PRAGMA table_info(conversations)").all() as any[];
    if (!convCols.some(c => c.name === 'summary')) {
      db.exec("ALTER TABLE conversations ADD COLUMN summary TEXT");
    }
    if (!convCols.some(c => c.name === 'summary_updated_at')) {
      db.exec("ALTER TABLE conversations ADD COLUMN summary_updated_at TEXT");
    }
    if (!convCols.some(c => c.name === 'cast_json')) {
      db.exec('ALTER TABLE conversations ADD COLUMN cast_json TEXT');
    }
    const cardCols = db.prepare('PRAGMA table_info(characters)').all() as any[];
    for (const col of ['voice_ref', 'voice_tone']) {
      if (!cardCols.some((c) => c.name === col)) db.exec(`ALTER TABLE characters ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
    }
    migrateImagesKeepAfterConversationDelete(db);
    migrateComfyWorkflows(db);
  } catch (e) {
    console.error('schema migration', e);
  }
}

const COMFY_WORKFLOW_TABLE = `
  CREATE TABLE comfy_workflows (
    id TEXT PRIMARY KEY,
    vendor_id TEXT NOT NULL,
    name TEXT NOT NULL,
    graph_json TEXT NOT NULL,
    capabilities TEXT NOT NULL,
    UNIQUE (vendor_id, name),
    FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE
  );
`;

/** The first version stored one generate JSON and one edit JSON. Named rows are what the settings list references. */
function migrateComfyWorkflows(db: Database.Database) {
  const exists = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'comfy_workflows'`).get();
  if (!exists) {
    db.exec(COMFY_WORKFLOW_TABLE);
    return;
  }
  const cols = db.prepare(`PRAGMA table_info(comfy_workflows)`).all() as { name: string }[];
  if (cols.some((col) => col.name === 'name')) return;
  const oldRows = db.prepare(`SELECT vendor_id, slot, graph_json FROM comfy_workflows`).all() as Array<{
    vendor_id: string;
    slot: string;
    graph_json: string;
  }>;
  db.exec(`ALTER TABLE comfy_workflows RENAME TO comfy_workflows_v1`);
  db.exec(COMFY_WORKFLOW_TABLE);
  const insert = db.prepare(`
    INSERT INTO comfy_workflows (id, vendor_id, name, graph_json, capabilities)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const row of oldRows) {
    const graph = String(row.graph_json || '');
    if (!graph.trim()) continue;
    const edit = row.slot === 'edit';
    insert.run(
      crypto.randomUUID(),
      row.vendor_id,
      edit ? '改图' : '生图',
      graph,
      JSON.stringify([edit ? 'image.edit' : 'image.generate']),
    );
  }
  db.exec(`DROP TABLE comfy_workflows_v1`);
}

const IMAGE_COLUMNS = [
  'id', 'conversation_id', 'message_id', 'kind', 'prompt', 'negative_prompt',
  'model', 'aspect_ratio', 'resolution', 'quality', 'n_index', 'parent_image_id',
  'file_path', 'thumb_path', 'mime', 'width', 'height', 'sha256', 'created_at',
  'status', 'error_message', 'job_id', 'extra_json',
] as const;

/** Old databases cascade-deleted image rows with the conversation. Keep the row and clear the link. */
export function migrateImagesKeepAfterConversationDelete(db: Database.Database) {
  const cols = db.prepare('PRAGMA table_info(images)').all() as { name: string; notnull: number }[];
  if (!cols.some((c) => c.name === 'id')) return;
  const conv = cols.find((c) => c.name === 'conversation_id');
  const fks = db.prepare('PRAGMA foreign_key_list(images)').all() as { from: string; on_delete: string }[];
  const fk = fks.find((f) => f.from === 'conversation_id');
  const nullable = !!conv && conv.notnull === 0;
  const setNull = !!fk && String(fk.on_delete).toUpperCase() === 'SET NULL';
  if (nullable && setNull) return;

  const fkOn = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  const colList = IMAGE_COLUMNS.join(', ');
  try {
    db.exec('DROP TABLE IF EXISTS images__keep');
    db.exec(`
      CREATE TABLE images__keep (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        message_id TEXT,
        kind TEXT NOT NULL CHECK(kind IN ('generate','edit','upload')),
        prompt TEXT NOT NULL,
        negative_prompt TEXT,
        model TEXT NOT NULL,
        aspect_ratio TEXT NOT NULL,
        resolution TEXT NOT NULL,
        quality TEXT,
        n_index INTEGER NOT NULL DEFAULT 1,
        parent_image_id TEXT,
        file_path TEXT NOT NULL,
        thumb_path TEXT NOT NULL,
        mime TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status TEXT DEFAULT 'completed',
        error_message TEXT,
        job_id TEXT,
        extra_json TEXT,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL,
        FOREIGN KEY (parent_image_id) REFERENCES images__keep(id) ON DELETE SET NULL
      );
    `);
    db.exec(`INSERT INTO images__keep (${colList}) SELECT ${colList} FROM images`);
    db.exec('DROP TABLE images');
    db.exec('ALTER TABLE images__keep RENAME TO images');
    db.exec('CREATE INDEX IF NOT EXISTS idx_images_conv ON images(conversation_id, created_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_images_job ON images(job_id)');
  } finally {
    db.pragma(fkOn ? 'foreign_keys = ON' : 'foreign_keys = OFF');
  }
}

// Conversations
export function createConversation(title: string) {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO conversations (id, title, created_at, updated_at, last_message_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  stmt.run(id, title, now, now, now);
  return { id, title, created_at: now, updated_at: now, last_message_at: now };
}

export function listConversations() {
  const db = getDb();
  return db.prepare(`
    SELECT * FROM conversations ORDER BY last_message_at DESC
  `).all() as any[];
}

export function getConversation(id: string) {
  const db = getDb();
  return db.prepare(`SELECT * FROM conversations WHERE id = ?`).get(id) as any;
}

export function updateConversation(id: string, updates: Partial<{ title: string; last_message_at: string }>) {
  const db = getDb();
  const now = new Date().toISOString();
  const fields = Object.keys(updates);
  if (fields.length === 0) return;
  const setClause = fields.map(f => `${f} = ?`).join(', ');
  const values = [...Object.values(updates), now, id];
  db.prepare(`UPDATE conversations SET ${setClause}, updated_at = ? WHERE id = ?`).run(...values);
}

export function deleteConversation(id: string) {
  const db = getDb();
  db.prepare(`DELETE FROM conversations WHERE id = ?`).run(id);
}

// Messages
export function addMessage(convId: string, role: Message['role'], content: string, extra?: any, status: Message['status'] = 'completed', errorMessage?: string | null) {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const extraJson = extra ? JSON.stringify(extra) : null;
  db.prepare(`
    INSERT INTO messages (id, conversation_id, role, content, created_at, extra_json, status, error_message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, convId, role, content, now, extraJson, status || 'completed', errorMessage || null);
  // update last_message_at
  db.prepare(`UPDATE conversations SET last_message_at = ?, updated_at = ? WHERE id = ?`)
    .run(now, now, convId);
  return { id, conversation_id: convId, role, content, created_at: now, extra_json: extra, status: status || 'completed', error_message: errorMessage || null };
}

export function listMessages(convId: string) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC
  `).all(convId) as any[];
  return rows.map(r => ({
    ...r,
    extra_json: r.extra_json ? JSON.parse(r.extra_json) : null
  }));
}

export function getMessage(id: string) {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as any;
  if (!row) return undefined;
  return {
    ...row,
    extra_json: row.extra_json ? JSON.parse(row.extra_json) : null,
  } as Message;
}

export function mergeMessageExtra(id: string, extra: Record<string, any>) {
  const msg = getMessage(id);
  if (!msg) return undefined;
  const next = { ...(msg.extra_json || {}), ...extra };
  getDb().prepare(`UPDATE messages SET extra_json = ? WHERE id = ?`).run(JSON.stringify(next), id);
  return getMessage(id);
}

// Images
function stringifyExtra(extra: ImageAsset['extra_json'] | string | null | undefined): string | null {
  if (extra == null || extra === '') return null;
  return typeof extra === 'string' ? extra : JSON.stringify(extra);
}

function parseImageRow(row: any): ImageAsset | undefined {
  if (!row) return undefined;
  return {
    ...row,
    extra_json: row.extra_json
      ? (typeof row.extra_json === 'string' ? JSON.parse(row.extra_json) : row.extra_json)
      : null,
  };
}

export function addImage(asset: Omit<ImageAsset, 'id' | 'created_at'> & { status?: 'pending' | 'completed' | 'error'; error_message?: string | null }) {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO images (
      id, conversation_id, message_id, kind, prompt, negative_prompt,
      model, aspect_ratio, resolution, quality, n_index, parent_image_id,
      file_path, thumb_path, mime, width, height, sha256, created_at, status, error_message,
      job_id, extra_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    id, asset.conversation_id, asset.message_id, asset.kind, asset.prompt, asset.negative_prompt,
    asset.model, asset.aspect_ratio, asset.resolution, asset.quality, asset.n_index, asset.parent_image_id,
    asset.file_path, asset.thumb_path, asset.mime, asset.width, asset.height, asset.sha256, now,
    asset.status || 'completed', asset.error_message || null,
    asset.job_id || null, stringifyExtra(asset.extra_json)
  );
  return { ...asset, id, created_at: now, extra_json: asset.extra_json || null } as ImageAsset;
}

export function listImages(convId: string) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM images WHERE conversation_id = ? ORDER BY created_at DESC
  `).all(convId) as any[];
  return rows.map(r => parseImageRow(r)!) as ImageAsset[];
}

export function listAllImages(opts?: {
  kind?: string;
  conversation_id?: string;
  q?: string;
  status?: string;
  limit?: number;
  offset?: number;
}): { images: GalleryImage[]; total: number; error_count: number } {
  const db = getDb();
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts?.kind) {
    where.push('i.kind = ?');
    params.push(opts.kind);
  }
  if (opts?.conversation_id === '__none__') {
    where.push('(i.conversation_id IS NULL OR c.id IS NULL)');
  } else if (opts?.conversation_id) {
    where.push('i.conversation_id = ?');
    params.push(opts.conversation_id);
  }
  if (opts?.status === 'shown') {
    where.push("(i.status IS NULL OR i.status = 'completed' OR i.status = 'pending')");
  } else if (opts?.status && opts.status !== 'all') {
    where.push('i.status = ?');
    params.push(opts.status);
  } else if (!opts?.status) {
    where.push("(i.status IS NULL OR i.status = 'completed')");
  }
  if (opts?.q) {
    where.push('(i.prompt LIKE ? OR IFNULL(c.title, \'\') LIKE ?)');
    const like = `%${opts.q}%`;
    params.push(like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (db.prepare(`
    SELECT COUNT(*) as c
    FROM images i
    LEFT JOIN conversations c ON c.id = i.conversation_id
    ${whereSql}
  `).get(...params) as { c: number }).c;
  const limit = Math.min(Math.max(opts?.limit ?? 240, 1), 500);
  const offset = Math.max(opts?.offset ?? 0, 0);
  const rows = db.prepare(`
    SELECT i.*, c.title as conversation_title
    FROM images i
    LEFT JOIN conversations c ON c.id = i.conversation_id
    ${whereSql}
    ORDER BY i.created_at DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset) as any[];
  const errorCount = (db.prepare(`SELECT COUNT(*) as c FROM images WHERE status = 'error'`).get() as { c: number }).c;
  return {
    total,
    error_count: errorCount,
    images: rows.map((r) => ({
      ...parseImageRow(r)!,
      conversation_title: r.conversation_title ?? null,
    })),
  };
}

export function getImage(id: string) {
  const db = getDb();
  return parseImageRow(db.prepare(`SELECT * FROM images WHERE id = ?`).get(id));
}

export function listImagesByJob(jobId: string): ImageAsset[] {
  if (!jobId) return [];
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM images WHERE job_id = ? ORDER BY n_index ASC`).all(jobId) as any[];
  return rows.map((row) => parseImageRow(row)!);
}

const IMAGE_UPDATE_FIELDS = new Set([
  'status', 'error_message', 'file_path', 'thumb_path', 'mime', 'width', 'height',
  'sha256', 'job_id', 'extra_json', 'model', 'prompt', 'negative_prompt',
  'aspect_ratio', 'resolution', 'quality', 'n_index',
]);

export function updateImage(id: string, updates: Partial<ImageAsset> & { extra_json?: Record<string, any> | string | null }) {
  const db = getDb();
  const fields: string[] = [];
  const values: any[] = [];
  for (const [key, value] of Object.entries(updates)) {
    if (!IMAGE_UPDATE_FIELDS.has(key)) continue;
    fields.push(`${key} = ?`);
    if (key === 'extra_json') values.push(stringifyExtra(value as any));
    else values.push(value ?? null);
  }
  if (fields.length === 0) return getImage(id);
  values.push(id);
  db.prepare(`UPDATE images SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  return getImage(id);
}

function unlinkStoredFile(rel: string | null | undefined) {
  if (!rel || rel === '.' || rel.endsWith('/')) return;
  const full = join(/* turbopackIgnore: true */ DATA_DIR, rel);
  if (!existsSync(/* turbopackIgnore: true */ full)) return;
  unlinkSync(/* turbopackIgnore: true */ full);
}

export function deleteImage(id: string): boolean {
  const db = getDb();
  const img = db.prepare(`SELECT file_path, thumb_path FROM images WHERE id = ?`).get(id) as { file_path: string; thumb_path: string } | undefined;
  if (!img) return false;

  try {
    unlinkStoredFile(img.file_path);
    unlinkStoredFile(img.thumb_path);
  } catch (e) {
    console.error('Failed to delete image files:', e);
  }

  // Delete DB record
  const result = db.prepare(`DELETE FROM images WHERE id = ?`).run(id);
  return result.changes > 0;
}

export function deleteImagesByStatus(status: 'error'): number {
  const db = getDb();
  const rows = db.prepare(`SELECT id FROM images WHERE status = ?`).all(status) as { id: string }[];
  let deleted = 0;
  for (const row of rows) {
    if (deleteImage(row.id)) deleted += 1;
  }
  return deleted;
}

// Settings
export function getSetting(key: string, defaultValue: string = ''): string {
  const db = getDb();
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as any;
  return row ? row.value : defaultValue;
}

export function setSetting(key: string, value: string) {
  const db = getDb();
  db.prepare(`
    INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)
  `).run(key, value);
}

export function getAllSettings(): Record<string, string> {
  const db = getDb();
  const rows = db.prepare(`SELECT key, value FROM settings`).all() as { key: string; value: string }[];
  const settings: Record<string, string> = {};
  rows.forEach(r => settings[r.key] = r.value);
  return settings;
}

export function updateMessageContent(id: string, content: string) {
  getDb().prepare(`UPDATE messages SET content = ? WHERE id = ?`).run(content, id);
  return getMessage(id);
}

export function deleteMessagesAfter(convId: string, messageId: string, inclusive = false) {
  const msgs = listMessages(convId);
  const idx = msgs.findIndex((m) => m.id === messageId);
  if (idx < 0) return 0;
  const start = inclusive ? idx : idx + 1;
  const ids = msgs.slice(start).map((m) => m.id);
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => '?').join(',');
  const result = getDb()
    .prepare(`DELETE FROM messages WHERE conversation_id = ? AND id IN (${placeholders})`)
    .run(convId, ...ids);
  return result.changes;
}

export function updateMessageStatus(
  messageId: string,
  status: 'pending' | 'completed' | 'error',
  content?: string,
  errorMessage?: string
) {
  const db = getDb();
  const fields: string[] = ['status = ?'];
  const values: any[] = [status];

  if (content !== undefined) {
    fields.push('content = ?');
    values.push(content);
  }
  if (errorMessage !== undefined) {
    fields.push('error_message = ?');
    values.push(errorMessage);
  }

  values.push(messageId);

  db.prepare(`
    UPDATE messages SET ${fields.join(', ')} WHERE id = ?
  `).run(...values);
}

export function updateConversationSummary(convId: string, summary: string) {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE conversations 
    SET summary = ?, summary_updated_at = ?, updated_at = ?
    WHERE id = ?
  `).run(summary, now, now, convId);
}

export function getConversationSummary(convId: string): string | null {
  const db = getDb();
  const row = db.prepare(`SELECT summary FROM conversations WHERE id = ?`).get(convId) as any;
  return row?.summary || null;
}
