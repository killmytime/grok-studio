import { NextResponse } from 'next/server';
import { getSetting } from '../db';

/** On unless switched off in settings. Books and recordings stay on disk either way. */
export function audiobookEnabled(): boolean {
  return getSetting('audiobook_enabled', '1') !== '0';
}

export function rejectWhenOff(): NextResponse | null {
  return audiobookEnabled() ? null : NextResponse.json({ error: '有声书已在设置里关闭' }, { status: 404 });
}
