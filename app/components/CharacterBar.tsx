'use client';

import { useEffect, useState } from 'react';
import { Mic, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import VoiceManager, { PlayButton, previewUrl, usePreview, useVoices, VoiceSelect } from './VoiceManager';
import { MAX_CAST, type Cast, type Character } from '../lib/character-prompt';

interface Props {
  conversationId: string;
  cast: Cast;
  onCastChange: (cast: Cast) => void;
}

type Draft = Pick<Character, 'name' | 'appearance' | 'outfit' | 'persona' | 'style' | 'voice_ref' | 'voice_tone'> & { id?: string };

const BLANK: Draft = { name: '', appearance: '', outfit: '', persona: '', style: '', voice_ref: '', voice_tone: '' };

const FIELDS: Array<{ key: 'appearance' | 'outfit' | 'persona' | 'style'; label: string; hint: string }> = [
  { key: 'appearance', label: '外貌（必填）', hint: '一位成年女性，深紫色长辫垂到腰下，紫色眼睛，右眼下一颗泪痣' },
  { key: 'outfit', label: '默认服装', hint: '紫色和服，宽袖，红色腰绳，黑色过膝袜' },
  { key: 'persona', label: '性格与说话方式（聊天用）', hint: '威严从容，话不多，提到甜点会露出破绽' },
  { key: 'style', label: '固定画风', hint: '现代手游宣传图风格的二次元插画，线条纤细干净，柔和厚涂' },
];

const chip = (on: boolean) =>
  `px-2.5 py-0.5 text-xs rounded-full border shrink-0 transition ${
    on ? 'bg-blue-600 border-blue-600 text-white' : 'border-zinc-700 hover:bg-zinc-800 text-zinc-400'
  }`;

export default function CharacterBar({ conversationId, cast, onCastChange }: Props) {
  const { toast } = useToast();
  const [characters, setCharacters] = useState<Character[]>([]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [saving, setSaving] = useState(false);
  const [managing, setManaging] = useState(false);
  const voices = useVoices();
  const preview = usePreview();

  useEffect(() => {
    let live = true;
    fetch('/api/characters')
      .then((r) => r.json())
      .then((d) => { if (live) setCharacters(d.characters || []); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const active = cast.ids.filter((id) => characters.some((c) => c.id === id));

  async function saveCast(next: Cast) {
    onCastChange(next);
    const res = await fetch(`/api/conversations/${conversationId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cast: next }),
    }).catch(() => null);
    if (!res?.ok) {
      onCastChange(cast);
      toast({ title: '角色没有切换成功', variant: 'error' });
    }
  }

  function toggle(id: string) {
    if (active.includes(id)) return void saveCast({ ...cast, ids: active.filter((x) => x !== id) });
    if (active.length >= MAX_CAST) {
      toast({ title: `最多同时启用 ${MAX_CAST} 个角色`, description: '人再多就容易串脸', variant: 'error' });
      return;
    }
    void saveCast({ ...cast, ids: [...active, id] });
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(draft.id ? `/api/characters/${draft.id}` : '/api/characters', {
        method: draft.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      const saved: Character = data.character;
      setCharacters((prev) => (draft.id ? prev.map((c) => (c.id === saved.id ? saved : c)) : [...prev, saved]));
      setDraft(saved);
      toast({ title: `已保存「${saved.name}」` });
    } catch (e: any) {
      toast({ title: '保存失败', description: e.message, variant: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!draft.id || !window.confirm(`删除角色卡「${draft.name}」？已经画好的图不受影响。`)) return;
    const res = await fetch(`/api/characters/${draft.id}`, { method: 'DELETE' });
    if (!res.ok) return void toast({ title: '删除失败', variant: 'error' });
    setCharacters((prev) => prev.filter((c) => c.id !== draft.id));
    if (active.includes(draft.id)) void saveCast({ ...cast, ids: active.filter((x) => x !== draft.id) });
    setDraft(BLANK);
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 mb-2" data-testid="character-bar">
      <div className="text-xs text-zinc-500 shrink-0">角色</div>
      {characters.map((c) => {
        const at = active.indexOf(c.id);
        return (
          <button key={c.id} type="button" aria-pressed={at >= 0} onClick={() => toggle(c.id)} className={chip(at >= 0)}>
            {active.length > 1 && at >= 0 ? `${at + 1} ` : ''}{c.name}
          </button>
        );
      })}
      {active.length > 0 && (
        <button
          type="button"
          aria-pressed={cast.outfit}
          onClick={() => void saveCast({ ids: active, outfit: !cast.outfit })}
          className={chip(cast.outfit)}
          title="关掉后，衣服由你在提示词里写"
        >
          默认服装
        </button>
      )}
      <button type="button" onClick={() => setOpen(true)} className={`${chip(false)} inline-flex items-center gap-1`}>
        <Users className="w-3 h-3" /> 管理
      </button>
      <button type="button" onClick={() => setManaging(true)} className={`${chip(false)} inline-flex items-center gap-1`}>
        <Mic className="w-3 h-3" /> 声音
      </button>
      <VoiceManager open={managing} onOpenChange={setManaging} state={voices.state} reload={voices.reload} />
      {active.length > 1 && <span className="text-[10px] text-zinc-500">编号是从左到右的站位</span>}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-auto chat-container bg-zinc-950 border-zinc-800">
          <DialogHeader><DialogTitle>角色卡</DialogTitle></DialogHeader>
          <div className="flex flex-wrap gap-1.5">
            {characters.map((c) => (
              <button key={c.id} type="button" onClick={() => setDraft(c)} className={chip(draft.id === c.id)}>{c.name}</button>
            ))}
            <button type="button" onClick={() => setDraft(BLANK)} className={chip(!draft.id)}>新建</button>
          </div>
          <label className="block text-xs text-zinc-400">
            角色名（必填）
            <Input className="mt-1" value={draft.name} placeholder="原神中的雷电将军" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          {FIELDS.map((f) => (
            <label key={f.key} className="block text-xs text-zinc-400">
              {f.label}
              <Textarea className="mt-1 min-h-[60px] text-sm" value={draft[f.key]} placeholder={f.hint} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
            </label>
          ))}
          {voices.state?.supported && (
            <div className="text-xs text-zinc-400">
              朗读声音
              <div className="mt-1 flex gap-2">
                <VoiceSelect label="朗读声音" value={draft.voice_ref} state={voices.state} onChange={(voice_ref) => setDraft({ ...draft, voice_ref })} />
                <PlayButton url={previewUrl(draft.voice_ref)} preview={preview} />
              </div>
              <button type="button" className="mt-1 text-blue-400 hover:underline" onClick={() => { setOpen(false); setManaging(true); }}>新建声音</button>
            </div>
          )}
          <label className="block text-xs text-zinc-400">
            平常的朗读语气
            <Input className="mt-1" value={draft.voice_tone} placeholder="从容，语速偏慢，带一点威严" onChange={(e) => setDraft({ ...draft, voice_tone: e.target.value })} />
          </label>
          <div className="flex justify-end gap-2">
            {draft.id && <Button variant="destructive" size="sm" onClick={() => void remove()}>删除</Button>}
            <Button size="sm" disabled={saving || !draft.name.trim() || !draft.appearance.trim()} onClick={() => void save()}>保存</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
