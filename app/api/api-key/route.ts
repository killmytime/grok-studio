import { NextResponse } from 'next/server';
import { apiKeyHint, createApiKey, removeApiKey } from '@/app/lib/api-key';

export async function GET() {
  return NextResponse.json({ hint: apiKeyHint() });
}

/** Replaces the previous key, which stops working at once. */
export async function POST() {
  return NextResponse.json({ key: createApiKey(), hint: apiKeyHint() });
}

export async function DELETE() {
  removeApiKey();
  return NextResponse.json({ hint: '' });
}
