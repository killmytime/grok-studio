export const MAX_CAST = 3;

export interface Character {
  id: string;
  name: string;
  appearance: string;
  outfit: string;
  persona: string;
  style: string;
  voice_ref: string;
  voice_tone: string;
  created_at: string;
  updated_at: string;
}

/** Which cards a conversation has switched on. Order is left-to-right in the picture. */
export interface Cast {
  ids: string[];
  outfit: boolean;
}

export const EMPTY_CAST: Cast = { ids: [], outfit: true };

const POSITIONS: Record<number, string[]> = {
  2: ['左边', '右边'],
  3: ['左边', '中间', '右边'],
};

export function parseCast(raw: unknown): Cast {
  let value: any = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return { ...EMPTY_CAST }; }
  }
  const ids: string[] = Array.isArray(value?.ids)
    ? value.ids.filter((x: unknown): x is string => typeof x === 'string' && !!x)
    : [];
  return { ids: [...new Set(ids)].slice(0, MAX_CAST), outfit: value?.outfit !== false };
}

function sentence(text: string): string {
  const t = text.trim();
  return !t || /[。！？.!?]$/.test(t) ? t : `${t}。`;
}

function look(c: Character, outfit: boolean): string {
  const wear = outfit && c.outfit.trim() ? `穿着${sentence(c.outfit)}` : '';
  return `${c.name}，${sentence(c.appearance)}${wear}`;
}

/** Cards first, then what the user typed, then one shared style line. */
export function composeImagePrompt(prompt: string, cast: Character[], outfit = true): string {
  if (!cast.length) return prompt;
  const places = POSITIONS[cast.length];
  const intro = places
    ? `画面里一共有${cast.length}个人。${cast.map((c, i) => `${places[i]}是${look(c, outfit)}`).join('\n')}`
    : `画面里只有一个人：${look(cast[0], outfit)}`;
  const style = cast.map((c) => c.style.trim()).find(Boolean) || '';
  return [intro, sentence(prompt), sentence(style)].filter(Boolean).join('\n');
}

export function composeChatPersona(cast: Character[]): string | null {
  if (!cast.length) return null;
  const cards = cast.map((c) =>
    [`【${c.name}】`, c.appearance.trim() && `外貌：${c.appearance.trim()}`, c.persona.trim() && `性格与说话方式：${c.persona.trim()}`]
      .filter(Boolean)
      .join('\n')
  );
  const rule = cast.length > 1
    ? '你同时扮演下面几个角色。每段开头写明是谁在说话或行动，保持各自的性格，不要替用户说话。'
    : `你扮演${cast[0].name}，始终用这个角色的口吻回应，不要替用户说话。`;
  return `[角色扮演]\n${rule}\n\n${cards.join('\n\n')}`;
}
