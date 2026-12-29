'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Play, Square, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import type { PresetVoice, VoiceProfile } from '@/app/lib/speech/voices';
import ApiKeySection from './ApiKeySection';

export interface VoiceState {
  voices: VoiceProfile[];
  presets: PresetVoice[];
  error: string;
  supported: boolean;
  speech: boolean;
  narrator_voice: string;
  director: { enabled: boolean; value: string; current: string; options: Array<{ value: string; label: string }> };
}

export const selectClass = 'h-9 w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 text-sm text-zinc-200';

export function useVoices() {
  const [state, setState] = useState<VoiceState | null>(null);
  const reload = useCallback(async () => {
    const res = await fetch('/api/voices').catch(() => null);
    if (res?.ok) setState(await res.json());
  }, []);
  useEffect(() => { void Promise.resolve().then(reload); }, [reload]);
  return { state, reload };
}

/** One player for the page, so a second preview stops the first. */
export function usePreview() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState('');
  const { toast } = useToast();
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = (url: string) => {
    audio.current?.pause();
    if (playing === url) return setPlaying('');
    const next = new Audio(url);
    audio.current = next;
    setPlaying(url);
    const stop = () => setPlaying((now) => (now === url ? '' : now));
    next.onended = stop;
    next.play().catch((e) => {
      stop();
      if (e?.name !== 'AbortError') toast({ title: '播放失败', description: '朗读服务可能没有启动', variant: 'error' });
    });
  };
  return { playing, toggle };
}

export const previewUrl = (ref: string) => `/api/voices/preview?ref=${encodeURIComponent(ref)}`;

export function PlayButton({ url, preview, label = '试听' }: { url: string; preview: ReturnType<typeof usePreview>; label?: string }) {
  const on = preview.playing === url;
  return (
    <button
      type="button"
      aria-label={on ? '停止' : label}
      title={on ? '停止' : label}
      onClick={() => preview.toggle(url)}
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800"
    >
      {on ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
    </button>
  );
}

export function VoiceSelect({ value, state, onChange, emptyLabel = '默认声音', label }: {
  value: string;
  state: VoiceState | null;
  onChange: (ref: string) => void;
  emptyLabel?: string;
  label: string;
}) {
  const known = !value || state?.voices.some((v) => v.id === value) || state?.presets.some((p) => `preset:${p.id}` === value);
  return (
    <select aria-label={label} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {!known && <option value={value}>{value.replace('preset:', '')}</option>}
      {!!state?.voices.length && (
        <optgroup label="我的声音">
          {state.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </optgroup>
      )}
      {!!state?.presets.length && (
        <optgroup label="自带音色">
          {state.presets.map((p) => <option key={p.id} value={`preset:${p.id}`}>{p.id}{p.description ? ` · ${p.description}` : ''}</option>)}
        </optgroup>
      )}
    </select>
  );
}

/** The service takes PCM WAV. Decoding here lets phones upload m4a or mp3. */
async function toWav(file: File): Promise<{ blob: Blob; seconds: number }> {
  const rate = 24000;
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error('浏览器打不开这个音频，换成 WAV、MP3 或 M4A 再试');
  } finally {
    void ctx.close();
  }
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  tag(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32767, true));
  return { blob: new Blob([view.buffer], { type: 'audio/wav' }), seconds: decoded.duration };
}

const VERSIONS = 3;

export default function VoiceManager({ open, onOpenChange, state, reload }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: VoiceState | null;
  reload: () => Promise<void>;
}) {
  const { toast } = useToast();
  const preview = usePreview();
  const [mode, setMode] = useState<'design' | 'upload'>('design');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [transcript, setTranscript] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [drafts, setDrafts] = useState<Array<{ id: string; path: string }>>([]);
  const [busy, setBusy] = useState('');

  const fail = (title: string, e: unknown) => toast({ title, description: (e as Error).message, variant: 'error' });

  async function send(url: string, init: RequestInit) {
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
    return data;
  }
  const json = (body: unknown): RequestInit => ({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  async function saveSetting(patch: Record<string, string>) {
    try {
      await send('/api/settings', json(patch));
      await reload();
    } catch (e) { fail('没有保存成功', e); }
  }

  async function design() {
    setBusy('design');
    setDrafts([]);
    try {
      for (let i = 0; i < VERSIONS; i++) {
        const { draft } = await send('/api/voices/design', json({ description }));
        setDrafts((prev) => [...prev, draft]);
      }
    } catch (e) { fail('没有生成出来', e); } finally { setBusy(''); }
  }

  async function keep(draftId: string) {
    setBusy(draftId);
    try {
      await send('/api/voices', json({ name, description, draft_id: draftId }));
      toast({ title: `已保存「${name.trim()}」` });
      setDrafts([]); setName(''); setDescription('');
      await reload();
    } catch (e) { fail('保存失败', e); } finally { setBusy(''); }
  }

  async function upload() {
    if (!file) return;
    setBusy('upload');
    try {
      const { blob, seconds } = await toWav(file);
      if (seconds < 2 || seconds > 30) throw new Error(`录音要在 2 到 30 秒之间，这段是 ${seconds.toFixed(1)} 秒`);
      const form = new FormData();
      form.set('name', name);
      form.set('ref_text', transcript);
      form.set('ref_audio', blob, 'voice.wav');
      await send('/api/voices', { method: 'POST', body: form });
      toast({ title: `已保存「${name.trim()}」` });
      setName(''); setTranscript(''); setFile(null);
      await reload();
    } catch (e) { fail('保存失败', e); } finally { setBusy(''); }
  }

  async function remove(voice: VoiceProfile) {
    if (!window.confirm(`删除声音「${voice.name}」？用到它的角色会改回默认声音。`)) return;
    try {
      await send(`/api/voices/${voice.id}`, { method: 'DELETE' });
      await reload();
    } catch (e) { fail('删除失败', e); }
  }

  const tab = (on: boolean) => `rounded-full border px-3 py-1 text-xs ${on ? 'border-blue-600 bg-blue-600 text-white' : 'border-zinc-700 text-zinc-400 hover:bg-zinc-800'}`;
  const notice = !state ? '' : !state.speech ? '还没有绑定朗读服务。先到设置里添加 Breeze TTS 或 Qwen3TTS。'
    : !state.supported ? '当前朗读服务是 Qwen3TTS，它按自己绑定的音色读。固定角色声音需要把「朗读」绑到 Breeze TTS。' : state.error;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-lg max-h-[85vh] overflow-auto chat-container bg-zinc-950 border-zinc-800">
        <DialogHeader><DialogTitle>声音与朗读</DialogTitle></DialogHeader>
        {!state && <Loader2 className="h-4 w-4 animate-spin text-zinc-500" />}
        {notice && <p className="rounded-md border border-amber-800 bg-amber-950/40 p-2 text-xs text-amber-200">{notice}</p>}
        {state && (
          <section className="space-y-2">
            <label className="flex items-start gap-2 text-sm text-zinc-200">
              <input
                type="checkbox"
                className="mt-1"
                checked={state.director.enabled}
                onChange={(e) => void saveSetting({ director_enabled: e.target.checked ? '1' : '0' })}
              />
              <span>
                AI 导演
                <span className="block text-xs text-zinc-500">先判断每句谁在说、用什么语气，再合成。聊天里启用角色时生效，有声书一直可用。超时或出错就按标点平读。</span>
              </span>
            </label>
            {state.director.enabled && (
              <label className="block text-xs text-zinc-400">
                导演模型
                <select className={`${selectClass} mt-1`} value={state.director.value} onChange={(e) => void saveSetting({ director_backend: e.target.value })}>
                  <option value="">自动，优先本地模型（现在用 {state.director.current}）</option>
                  {state.director.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
            )}
            {state.supported && (
              <div className="text-xs text-zinc-400">
                聊天旁白的声音
                <div className="mt-1 flex gap-2">
                  <VoiceSelect label="聊天旁白的声音" value={state.narrator_voice} state={state} emptyLabel="和角色用同一个声音" onChange={(v) => void saveSetting({ narrator_voice: v })} />
                  {state.narrator_voice && <PlayButton url={previewUrl(state.narrator_voice)} preview={preview} />}
                </div>
              </div>
            )}
          </section>
        )}
        {state?.supported && (
          <>
            <section className="space-y-2 border-t border-zinc-800 pt-3">
              <h3 className="text-sm text-zinc-200">我的声音</h3>
              {!state.voices.length && <p className="text-xs text-zinc-500">还没有。在下面新建一个，再到角色卡或有声书里选用。</p>}
              {state.voices.map((v) => (
                <div key={v.id} className="flex items-center gap-2">
                  <PlayButton url={previewUrl(v.id)} preview={preview} label={`试听${v.name}`} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-zinc-200">{v.name}</div>
                    <div className="truncate text-xs text-zinc-500">{v.source === 'upload' ? '来自录音' : v.description}</div>
                  </div>
                  <button type="button" aria-label={`删除${v.name}`} onClick={() => void remove(v)} className="p-2 text-zinc-500 hover:text-red-400"><Trash2 className="h-4 w-4" /></button>
                </div>
              ))}
            </section>
            <section className="space-y-2 border-t border-zinc-800 pt-3">
              <div className="flex gap-1.5">
                <button type="button" className={tab(mode === 'design')} onClick={() => setMode('design')}>用文字描述</button>
                <button type="button" className={tab(mode === 'upload')} onClick={() => setMode('upload')}>用录音</button>
              </div>
              <label className="block text-xs text-zinc-400">
                声音的名字
                <Input className="mt-1" value={name} maxLength={40} placeholder="将军" onChange={(e) => setName(e.target.value)} />
              </label>
              {mode === 'design' ? (
                <>
                  <label className="block text-xs text-zinc-400">
                    想要什么样的声音
                    <Textarea className="mt-1 min-h-[60px] text-sm" value={description} maxLength={500} placeholder="三十岁左右的女性，声音偏低，清冷威严，语速从容" onChange={(e) => setDescription(e.target.value)} />
                  </label>
                  <Button size="sm" disabled={!!busy || !description.trim()} onClick={() => void design()}>
                    {busy === 'design' ? `正在生成 ${Math.min(drafts.length + 1, VERSIONS)}/${VERSIONS}` : `生成 ${VERSIONS} 版试听`}
                  </Button>
                  {drafts.map((d, i) => (
                    <div key={d.id} className="flex items-center gap-2">
                      <PlayButton url={`/api/files/${d.path}`} preview={preview} label={`试听第 ${i + 1} 版`} />
                      <span className="flex-1 text-sm text-zinc-300">第 {i + 1} 版</span>
                      <Button size="sm" variant="outline" disabled={!!busy || !name.trim()} onClick={() => void keep(d.id)}>用这一版</Button>
                    </div>
                  ))}
                  {!!drafts.length && !name.trim() && <p className="text-xs text-zinc-500">填上名字就可以保存。</p>}
                </>
              ) : (
                <>
                  <label className="block text-xs text-zinc-400">
                    录音，5 到 15 秒最合适，只有一个人说话、没有背景音乐
                    <input type="file" accept="audio/*" className="mt-1 block w-full text-sm text-zinc-300" onChange={(e) => setFile(e.target.files?.[0] || null)} />
                  </label>
                  <label className="block text-xs text-zinc-400">
                    录音里说的话，要一字不差
                    <Textarea className="mt-1 min-h-[60px] text-sm" value={transcript} onChange={(e) => setTranscript(e.target.value)} />
                  </label>
                  <p className="text-xs text-zinc-500">用真人的声音，要先得到本人同意。</p>
                  <Button size="sm" disabled={!!busy || !file || !name.trim() || !transcript.trim()} onClick={() => void upload()}>{busy === 'upload' ? '正在保存' : '保存声音'}</Button>
                </>
              )}
            </section>
            <p className="border-t border-zinc-800 pt-3 text-xs text-zinc-500">Breeze TTS 2 的许可只允许个人和研究用途，生成的音频不能商用。</p>
          </>
        )}
        {open && state?.speech && <ApiKeySection />}
      </DialogContent>
    </Dialog>
  );
}
