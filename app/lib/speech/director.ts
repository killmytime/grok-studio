import { chatBackendFor, resolveChatBackend, type CapabilityBackend } from '../backends';
import { getSetting } from '../db';
import { canonicalIntegrationId } from '../integrations/catalog';
import { fetchChatCompletions } from '../providers/chat';
import { listVendors } from '../vendors';
import { defaultLabels, NARRATOR, type Label, type Unit } from './segment';

export interface DirectorRole {
  name: string;
  description?: string;
}

export interface DirectorOption {
  value: string;
  label: string;
}

export function directorEnabled(): boolean {
  return getSetting('director_enabled', '1') !== '0';
}

export function directorOptions(): DirectorOption[] {
  return listVendors().flatMap((v) => v.models
    .filter((m) => m.capabilities.includes('chat'))
    .map((m) => ({ value: `${v.id}::${m.model}`, label: `${v.label} · ${m.model}` })));
}

/** The chosen model, else the first local one, else whatever chat uses. */
export function resolveDirectorBackend(): CapabilityBackend {
  const [vendorId, ...rest] = getSetting('director_backend', '').split('::');
  const chosen = vendorId && rest.length ? chatBackendFor(vendorId, rest.join('::')) : null;
  if (chosen) return chosen;
  for (const v of listVendors()) {
    if (canonicalIntegrationId(v.kind) !== 'ollama') continue;
    const model = v.models.find((m) => m.capabilities.includes('chat'));
    const local = model && chatBackendFor(v.id, model.model);
    if (local) return local;
  }
  return resolveChatBackend();
}

const LINES_SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer' }, who: { type: 'string' }, tone: { type: 'string' }, pause: { type: 'number' },
        },
        required: ['n', 'who', 'tone', 'pause'],
      },
    },
  },
  required: ['lines'],
};

/** Asks for JSON and returns it parsed. Throws on timeout, HTTP errors, and unusable output. */
export async function askDirector(opts: {
  system: string;
  user: string;
  schema: object;
  maxTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<any> {
  const backend = resolveDirectorBackend();
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await fetchChatCompletions({
    messages: [{ role: 'system', content: opts.system }, { role: 'user', content: opts.user }],
    temperature: 0.2,
    max_tokens: opts.maxTokens,
    stream: false,
    response_format: { type: 'json_schema', json_schema: { name: 'director', schema: opts.schema } },
    ...(backend.provider === 'ollama' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
  }, backend, { signal });
  if (!res.ok) throw new Error(`导演模型返回 ${res.status}`);
  const data = await res.json();
  const raw = String(data.choices?.[0]?.message?.content || '');
  return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
}

const SYSTEM = `你是配音导演。输入是按句编号的正文，每句标了[台词]或[叙述]。给每一句标出说话人、语气和句后停顿。
规则：
- 每个句号恰好出现一次，不要抄正文。
- 台词按上下文判断是谁说的，优先用给出的角色名，不要用“他”“她”这类代词。
- 叙述的 who 写“${NARRATOR}”，tone 写空字符串。
- tone 写这句话的声音怎么表现，例如“压低声音，强忍怒气，语速慢”，不超过 25 个字。情绪没有变化时沿用上一句的写法。平常说话就写空字符串，不要每句都用力。
- pause 是这句后面的停顿秒数，0 到 1.5，平常 0.2，换场或情绪转折更长。`;

function cleanTone(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/** Maps the reply back by sentence number, so a skipped or invented line never changes the text that is read. */
export function applyDirection(units: Unit[], reply: any, fallback: Label[], accept: (who: string, unit: Unit) => string | null): Label[] {
  const rows = Array.isArray(reply?.lines) ? reply.lines : [];
  const byNumber = new Map<number, any>(rows.map((r: any) => [Number(r?.n), r]));
  const hits = units.filter((_, i) => byNumber.has(i + 1)).length;
  if (hits < units.length / 2) throw new Error('导演模型漏标太多');
  return units.map((unit, i) => {
    const row = byNumber.get(i + 1);
    if (!row) return fallback[i];
    const who = accept(String(row.who ?? '').trim(), unit) || fallback[i].who;
    const pause = Number(row.pause);
    return {
      who,
      tone: who === NARRATOR ? '' : cleanTone(row.tone),
      pause: Number.isFinite(pause) ? Math.min(1.5, Math.max(0, pause)) : fallback[i].pause,
    };
  });
}

export async function directUnits(units: Unit[], opts: {
  roles: DirectorRole[];
  fallbackSpeaker: string;
  /** Books invent speakers as they go; a chat only has its own cast. */
  openCast?: boolean;
  /** Chat replies often leave spoken text unquoted. */
  narrator?: string;
  background?: string;
  before?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<{ labels: Label[]; fallback: boolean }> {
  const fallback = defaultLabels(units, opts.fallbackSpeaker, opts.narrator);
  if (!units.length) return { labels: fallback, fallback: false };
  const roles = opts.roles.map((r) => `- ${r.name}${r.description ? `：${r.description.slice(0, 200)}` : ''}`).join('\n');
  const user = [
    roles && `角色：\n${roles}`,
    opts.background && `背景：\n${opts.background}`,
    opts.before && `前文（只供理解，不用标）：\n${opts.before}`,
    `正文：\n${units.map((u, i) => `${i + 1}. [${u.quote ? '台词' : '叙述'}] ${u.text}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
  const accept = (who: string, unit: Unit): string | null => {
    if (!who) return null;
    if (opts.openCast) {
      if (!unit.quote) return NARRATOR;
      const known = opts.roles.find((r) => r.name === who);
      if (known) return known.name;
      return who === NARRATOR || /^[他她它我你]们?$/.test(who) || who.length > 16 ? null : who;
    }
    if (who === NARRATOR) return unit.quote ? null : NARRATOR;
    return opts.roles.find((r) => r.name === who || r.name.includes(who) || who.includes(r.name))?.name || null;
  };
  try {
    const reply = await askDirector({
      system: SYSTEM, user, schema: LINES_SCHEMA, maxTokens: units.length * 80 + 200,
      timeoutMs: opts.timeoutMs, signal: opts.signal,
    });
    return { labels: applyDirection(units, reply, fallback, accept), fallback: false };
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    console.warn('director fallback:', (e as Error).message);
    return { labels: fallback, fallback: true };
  }
}
