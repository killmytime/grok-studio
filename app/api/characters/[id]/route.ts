import { NextResponse } from 'next/server';
import { cleanCharacterInput, deleteCharacter, updateCharacter } from '@/app/lib/characters';

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const input = cleanCharacterInput(await req.json().catch(() => ({})));
  if (input.name === '' || input.appearance === '') {
    return NextResponse.json({ error: '角色名和外貌必填' }, { status: 400 });
  }
  const character = updateCharacter(id, input);
  if (!character) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ character });
}

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!deleteCharacter(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
