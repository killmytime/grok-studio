import { askDirector } from './director';
import { NARRATOR } from './segment';

const MALE = ['zh_male', 'echo', 'onyx'];
const FEMALE = ['shimmer', 'nova', 'coral', 'zh_female'];

/** The least used built-in voice for this gender, or the default when the gender is unknown. */
export function autoVoice(used: string[], gender: string): string {
  const pool = gender === '男' ? MALE : gender === '女' ? FEMALE : [];
  if (!pool.length) return '';
  const count = (id: string) => used.filter((ref) => ref === `preset:${id}`).length;
  return `preset:${pool.reduce((best, id) => (count(id) < count(best) ? id : best))}`;
}

const SYSTEM = `你在为有声书列角色表。读小说片段，列出有台词的角色。
- name 用正文里最常用的称呼，同一个人只列一次，把别称写进 description。
- gender 写“男”“女”或“未知”。
- description 用一句话写年龄感、性格和说话方式，不超过 50 个字。
- 不要列旁白，不要列只被提到、没开口的人。`;

const SCHEMA = {
  type: 'object',
  properties: {
    roles: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, gender: { type: 'string' }, description: { type: 'string' } },
        required: ['name', 'gender', 'description'],
      },
    },
  },
  required: ['roles'],
};

export async function findRoles(text: string, opts: {
  known?: Array<{ name: string; description: string }>;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<Array<{ name: string; gender: string; description: string }>> {
  const known = (opts.known || []).map((r) => `${r.name}（${r.description}）`).join('、');
  const reply = await askDirector({
    system: SYSTEM,
    user: `${known ? `已经列过：${known}\n只补充新角色。\n\n` : ''}${text}`,
    schema: SCHEMA, maxTokens: 1500, timeoutMs: opts.timeoutMs, signal: opts.signal,
  });
  return (Array.isArray(reply?.roles) ? reply.roles : [])
    .map((r: any) => ({
      name: String(r?.name || '').trim().slice(0, 20),
      gender: String(r?.gender || ''),
      description: String(r?.description || '').slice(0, 200),
    }))
    .filter((r: { name: string }) => r.name && r.name !== NARRATOR);
}
