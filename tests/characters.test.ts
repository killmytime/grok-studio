/** @vitest-environment node */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { join } from 'path';
import { mkdirSync, rmSync } from 'fs';

const DIR = join(process.cwd(), 'tests', '.tmp-characters');
process.env.DATA_DIR = DIR;
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

const sent = vi.hoisted(() => ({ prompts: [] as string[] }));
vi.mock('../app/lib/providers/image-generate', () => ({
  ProviderError: class extends Error {},
  generateImages: async (o: { prompt: string }) => { sent.prompts.push(o.prompt); return { images: [] }; },
}));

const { getDb, createConversation } = await import('../app/lib/db');
const { createCharacter, deleteCharacter, conversationCast } = await import('../app/lib/characters');
const { composeChatPersona, composeImagePrompt, parseCast } = await import('../app/lib/character-prompt');
const { PATCH } = await import('../app/api/conversations/[id]/route');
const { POST } = await import('../app/api/images/generate/route');

const req = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) });
const setCast = (id: string, cast: unknown) => PATCH(req({ cast }), { params: Promise.resolve({ id }) });

afterAll(() => { getDb().close(); rmSync(DIR, { recursive: true, force: true }); });

const a = createCharacter({ name: '甲', appearance: '紫色长辫', outfit: '紫色和服', persona: '威严', style: '厚涂' });
const b = createCharacter({ name: '乙', appearance: '粉色长发', outfit: '白色巫女服', style: '水彩' });

describe('character cards', () => {
  it('leaves the prompt alone when no card is on', () => {
    expect(composeImagePrompt('喝茶', [])).toBe('喝茶');
    expect(composeChatPersona([])).toBeNull();
  });

  it('gives each of several characters a place and uses one style', () => {
    const p = composeImagePrompt('两人一起喝茶', [a, b]);
    expect(p).toContain('一共有2个人');
    expect(p).toContain('左边是甲，紫色长辫。穿着紫色和服。');
    expect(p).toContain('右边是乙，粉色长发。穿着白色巫女服。');
    expect(p).toContain('厚涂');
    expect(p).not.toContain('水彩');
  });

  it('caps, dedupes and survives bad stored casts', () => {
    expect(parseCast('{oops')).toEqual({ ids: [], outfit: true });
    expect(parseCast({ ids: ['1', '1', '2', '3', '4'], outfit: false })).toEqual({ ids: ['1', '2', '3'], outfit: false });
  });

  it('applies per conversation, can be switched off, and is skipped on retry', async () => {
    const one = createConversation('one');
    const two = createConversation('two');
    expect((await setCast(one.id, { ids: [a.id], outfit: false })).status).toBe(200);
    await POST(req({ prompt: '喝茶', conversation_id: one.id }));
    await POST(req({ prompt: '喝茶', conversation_id: two.id }));
    await POST(req({ prompt: '喝茶', conversation_id: one.id, use_characters: false }));
    await setCast(one.id, { ids: [] });
    await POST(req({ prompt: '喝茶', conversation_id: one.id }));
    expect(sent.prompts[0]).toContain('只有一个人：甲');
    expect(sent.prompts[0]).not.toContain('和服');
    expect(sent.prompts.slice(1)).toEqual(['喝茶', '喝茶', '喝茶']);
  });

  it('drops deleted cards', async () => {
    const conv = createConversation('three');
    const c = createCharacter({ name: '丙', appearance: '短发' });
    await setCast(conv.id, { ids: [c.id, a.id] });
    deleteCharacter(c.id);
    expect(conversationCast(conv.id).cast.map((x) => x.name)).toEqual(['甲']);
  });
});
