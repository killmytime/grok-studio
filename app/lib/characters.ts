import { getConversation, getDb } from './db';
import { parseCast, type Cast, type Character } from './character-prompt';

export type CharacterInput = Partial<Omit<Character, 'id' | 'created_at' | 'updated_at'>>;

const FIELDS = ['name', 'appearance', 'outfit', 'persona', 'style', 'voice_ref', 'voice_tone'] as const;

export function cleanCharacterInput(body: any): CharacterInput {
  const out: CharacterInput = {};
  for (const f of FIELDS) if (typeof body?.[f] === 'string') out[f] = body[f].trim().slice(0, 4000);
  return out;
}

export function listCharacters(): Character[] {
  return getDb().prepare('SELECT * FROM characters ORDER BY created_at ASC').all() as Character[];
}

export function getCharacter(id: string): Character | undefined {
  return getDb().prepare('SELECT * FROM characters WHERE id = ?').get(id) as Character | undefined;
}

export function createCharacter(input: CharacterInput): Character {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  getDb().prepare(`
    INSERT INTO characters (id, name, appearance, outfit, persona, style, voice_ref, voice_tone, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, input.name || '', input.appearance || '', input.outfit || '', input.persona || '', input.style || '', input.voice_ref || '', input.voice_tone || '', now, now);
  return getCharacter(id)!;
}

export function updateCharacter(id: string, input: CharacterInput): Character | undefined {
  const old = getCharacter(id);
  if (!old) return undefined;
  const next = { ...old, ...input };
  getDb().prepare(`
    UPDATE characters SET name = ?, appearance = ?, outfit = ?, persona = ?, style = ?, voice_ref = ?, voice_tone = ?, updated_at = ? WHERE id = ?
  `).run(next.name, next.appearance, next.outfit, next.persona, next.style, next.voice_ref, next.voice_tone, new Date().toISOString(), id);
  return getCharacter(id);
}

export function deleteCharacter(id: string): boolean {
  return getDb().prepare('DELETE FROM characters WHERE id = ?').run(id).changes > 0;
}

export function setConversationCast(conversationId: string, cast: Cast): void {
  getDb().prepare('UPDATE conversations SET cast_json = ? WHERE id = ?').run(JSON.stringify(cast), conversationId);
}

/** Deleted cards drop out here, so a stale id never reaches a prompt. */
export function conversationCast(conversationId: string): { cast: Character[]; outfit: boolean } {
  const { ids, outfit } = parseCast(getConversation(conversationId)?.cast_json);
  return { cast: ids.map(getCharacter).filter((c): c is Character => !!c), outfit };
}
