/** @vitest-environment node */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const KEYS = ['api_key', 'chat_api_key', 'image_generate_api_key', 'image_edit_api_key', 'jetson_api_key', 'tts_api_key'];
const dir = mkdtempSync(join(tmpdir(), 'gs-secrets-'));
const post = (body: unknown) => new Request('http://x/api/settings', { method: 'POST', body: JSON.stringify(body) });

beforeAll(() => { process.env.DATA_DIR = dir; });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('never returns stored keys, and keeps them when the mask is sent back', async () => {
  const db = await import('@/app/lib/db');
  const { GET, POST } = await import('@/app/api/settings/route');
  for (const key of KEYS) db.setSetting(key, `sk-secret-${key}`);

  const text = await (await GET()).text();
  expect(text).not.toContain('sk-secret');
  const settings = JSON.parse(text);

  await POST(post(settings));
  for (const key of KEYS) {
    expect(settings[key]).toBe('********');
    expect(db.getSetting(key, '')).toBe(`sk-secret-${key}`);
  }

  await POST(post({ chat_api_key: 'sk-new', image_edit_api_key: '' }));
  expect(db.getSetting('chat_api_key', '')).toBe('sk-new');
  expect(db.getSetting('image_edit_api_key', '')).toBe('');
});
