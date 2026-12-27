import { NextResponse } from 'next/server';
import { cleanCharacterInput, createCharacter, listCharacters } from '@/app/lib/characters';

export async function GET() {
  return NextResponse.json({ characters: listCharacters() });
}

export async function POST(req: Request) {
  const input = cleanCharacterInput(await req.json().catch(() => ({})));
  if (!input.name || !input.appearance) {
    return NextResponse.json({ error: '角色名和外貌必填' }, { status: 400 });
  }
  return NextResponse.json({ character: createCharacter(input) });
}
