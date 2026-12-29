import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { getSetting, setSetting } from './db';

/** Holds `<sha256>:<last four characters>`. The key itself is shown once and never stored. */
export const API_KEY_SETTING = 'speech_api_key';

const sha256 = (value: string) => createHash('sha256').update(value).digest();

export function apiKeyHint(): string {
  return getSetting(API_KEY_SETTING, '').split(':')[1] || '';
}

export function createApiKey(): string {
  const key = `gs-${randomBytes(24).toString('hex')}`;
  setSetting(API_KEY_SETTING, `${sha256(key).toString('hex')}:${key.slice(-4)}`);
  return key;
}

export function removeApiKey() {
  setSetting(API_KEY_SETTING, '');
}

/** The response to send back when the request may not go on, else null. */
export function rejectWithoutKey(req: Request): NextResponse | null {
  const saved = getSetting(API_KEY_SETTING, '').split(':')[0];
  if (!saved) return apiError(403, '朗读接口没有开启，先在「声音与朗读」里生成密钥');
  const sent = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '')?.[1];
  if (!sent || !timingSafeEqual(sha256(sent), Buffer.from(saved, 'hex'))) return apiError(401, '密钥不对');
  return null;
}

/** The error shape OpenAI clients know how to show. */
export function apiError(status: number, message: string) {
  return NextResponse.json({ error: { message, type: status >= 500 ? 'server_error' : 'invalid_request_error' } }, { status });
}
