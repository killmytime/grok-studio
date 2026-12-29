'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Download, Loader2, Mic, Pause, RotateCw, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import type { Book, BookLine, BookRole, ChapterRow, ChapterSummary, listBooks } from '@/app/lib/books/store';
import { NARRATOR } from '@/app/lib/speech/segment';
import VoiceManager, { PlayButton, previewUrl, selectClass, usePreview, useVoices, VoiceSelect } from './VoiceManager';

type BookItem = ReturnType<typeof listBooks>[number];
interface Detail { book: Book; roles: BookRole[]; chapters: ChapterSummary[] }

async function api<T = any>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  const res = await fetch(url, {
    method,
    headers: body && !form ? { 'Content-Type': 'application/json' } : undefined,
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

function clock(seconds: number) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function chapterState(c: ChapterSummary): string {
  if (c.want) return c.progress || '排队中';
  if (c.audio_path) return `已完成 ${clock(c.seconds || 0)}`;
  if (c.lines) return c.ready ? `已合成 ${c.ready}/${c.lines}` : '已标注';
  return `${c.chars} 字`;
}

export default function AudiobookView() {
  const { toast } = useToast();
  const voices = useVoices();
  const preview = usePreview();
  const [books, setBooks] = useState<BookItem[] | null>(null);
  const [bookId, setBookId] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [chapterId, setChapterId] = useState('');
  const [chapter, setChapter] = useState<{ chapter: ChapterRow; lines: BookLine[] } | null>(null);
  const [managing, setManaging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [title, setTitle] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const shown = useRef({ bookId: '', chapterId: '' });
  useEffect(() => { shown.current = { bookId, chapterId }; }, [bookId, chapterId]);

  const fail = useCallback((title: string, e: unknown) => {
    toast({ title, description: (e as Error).message, variant: 'error' });
  }, [toast]);

  const loadBooks = useCallback(async () => {
    try { setBooks((await api<{ books: BookItem[] }>('/api/books')).books); } catch (e) { fail('书架没有加载出来', e); }
  }, [fail]);

  const refresh = useCallback(async () => {
    if (!bookId) return;
    const [d, c] = await Promise.all([
      api<Detail>(`/api/books/${bookId}`),
      chapterId ? api(`/api/books/${bookId}/chapters/${chapterId}`) : null,
    ]);
    if (shown.current.bookId === bookId) setDetail(d);
    if (shown.current.chapterId === chapterId) setChapter(c);
  }, [bookId, chapterId]);

  useEffect(() => { void Promise.resolve().then(loadBooks); }, [loadBooks]);
  useEffect(() => { void Promise.resolve().then(refresh).catch((e) => fail('没有加载出来', e)); }, [refresh, fail]);

  const busy = !!detail && (detail.book.scan === 'pending' || detail.chapters.some((c) => c.want));
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => { void refresh().catch(() => {}); }, 2500);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  async function act(title: string, run: () => Promise<unknown>) {
    try {
      await run();
      await refresh();
    } catch (e) { fail(title, e); }
  }

  function openBook(id: string) {
    setBookId(id);
    setDetail(null);
    setChapterId('');
    setChapter(null);
    if (!id) void loadBooks();
  }

  async function importFile(file: File) {
    setImporting(true);
    try {
      const form = new FormData();
      form.set('file', file);
      const { book } = await api<{ book: Book }>('/api/books', 'POST', form);
      openBook(book.id);
    } catch (e) { fail('导入失败', e); } finally {
      setImporting(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function paste(render: boolean) {
    setImporting(true);
    try {
      const { book } = await api<{ book: Book }>('/api/books', 'POST', { text: pasted, title, render });
      setPasted('');
      setTitle('');
      openBook(book.id);
    } catch (e) { fail('没有保存成功', e); } finally { setImporting(false); }
  }

  async function removeBook(book: BookItem) {
    if (!window.confirm(`删除《${book.title}》和它的所有录音？`)) return;
    try {
      await api(`/api/books/${book.id}`, 'DELETE');
      await loadBooks();
    } catch (e) { fail('删除失败', e); }
  }

  const queue = (action: 'direct' | 'render', chapters: string[]) =>
    act('没有开始', () => api(`/api/books/${bookId}`, 'POST', { action, chapters }));

  function relabel(c: ChapterSummary) {
    if (c.lines && !window.confirm('重新标注会丢掉这一章手动改过的内容和已有录音，继续吗？')) return;
    void queue('direct', [c.id]);
  }

  const header = (
    <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-3 py-2">
      {bookId ? (
        <button type="button" onClick={() => (chapterId ? setChapterId('') : openBook(''))} className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-sm text-zinc-300 hover:bg-zinc-800">
          <ArrowLeft className="h-4 w-4" /> {chapterId ? '目录' : '书架'}
        </button>
      ) : (
        <Link href="/" className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-sm text-zinc-300 hover:bg-zinc-800"><ArrowLeft className="h-4 w-4" /> 聊天</Link>
      )}
      <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-100">{detail && bookId ? detail.book.title : '有声书'}</h1>
      <Button size="sm" variant="outline" onClick={() => setManaging(true)}><Mic className="h-4 w-4" /> 声音</Button>
    </header>
  );

  const current = detail?.chapters.find((c) => c.id === chapterId);
  const left = detail?.chapters.filter((c) => !c.audio_path && !c.want) || [];

  return (
    <div className="h-dvh overflow-auto bg-zinc-950 text-zinc-200">
      {header}
      <main className="mx-auto max-w-3xl space-y-6 p-3 md:p-6">
        {voices.state && !voices.state.speech && (
          <p className="rounded-md border border-amber-800 bg-amber-950/40 p-3 text-sm text-amber-200">还没有绑定朗读服务。先到聊天页的设置里添加 Breeze TTS 或 Qwen3TTS。</p>
        )}
        {voices.state?.speech && !voices.state.supported && (
          <p className="rounded-md border border-amber-800 bg-amber-950/40 p-3 text-sm text-amber-200">当前朗读服务只有一个声音。想让每个角色声音不同，把「朗读」绑到 Breeze TTS。</p>
        )}

        {!bookId && (
          <>
            <section className="space-y-2" data-testid="paste">
              <Textarea aria-label="粘贴文字" className="max-h-[45vh] min-h-32 text-sm leading-7" value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="把要读的文字贴在这里。人物说的话加上引号，会用各自的声音读。" />
              {!!pasted.trim() && (
                <div className="flex flex-wrap items-center gap-2">
                  <Input aria-label="标题" className="min-w-40 flex-1" value={title} maxLength={100} placeholder="标题，可不填" onChange={(e) => setTitle(e.target.value)} />
                  <Button variant="outline" disabled={importing} onClick={() => void paste(false)}>先选声音</Button>
                  <Button disabled={importing} onClick={() => void paste(true)}>直接生成</Button>
                </div>
              )}
            </section>
            <input ref={fileInput} type="file" accept=".txt,.epub,text/plain,application/epub+zip" className="hidden" data-testid="book-file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); }} />
            <Button variant="outline" disabled={importing} onClick={() => fileInput.current?.click()}>
              {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} 导入 TXT 或 EPUB
            </Button>
            {books?.length === 0 && <p className="text-sm text-zinc-500">还没有内容。贴一段文字或导入一本书，会自动分章、找出角色并配好声音。</p>}
            <ul className="divide-y divide-zinc-800">
              {books?.map((b) => (
                <li key={b.id} className="flex items-center gap-2 py-2">
                  <button type="button" onClick={() => openBook(b.id)} className="min-w-0 flex-1 py-1 text-left hover:text-white">
                    <div className="truncate">{b.title}</div>
                    <div className="text-xs text-zinc-500">{b.chapters} 章，已完成 {b.done} 章{b.busy ? `，还有 ${b.busy} 章在处理` : ''}</div>
                  </button>
                  <button type="button" aria-label={`删除${b.title}`} onClick={() => void removeBook(b)} className="p-2 text-zinc-500 hover:text-red-400"><Trash2 className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          </>
        )}

        {bookId && !detail && <Loader2 className="h-5 w-5 animate-spin text-zinc-500" />}

        {detail && !chapterId && (
          <>
            <section className="space-y-3" data-testid="roles">
              <div className="flex items-center gap-2">
                <h2 className="flex-1 text-sm font-medium">角色和声音</h2>
                <Button size="sm" variant="outline" disabled={detail.book.scan === 'pending'} onClick={() => void act('没有开始', () => api(`/api/books/${bookId}`, 'POST', { action: 'scan' }))}>
                  {detail.book.scan === 'pending' ? <><Loader2 className="h-4 w-4 animate-spin" /> 正在找角色</> : '重新找角色'}
                </Button>
              </div>
              {detail.book.scan_error && <p className="text-xs text-amber-300">{detail.book.scan_error}</p>}
              <p className="text-xs text-zinc-500">角色从开头几章里找出，后面新出场的会在标注时补上。换声音后，这个角色的录音要重新生成。</p>
              {detail.roles.map((r) => (
                <div key={r.id} className="grid gap-2 border-t border-zinc-800 pt-3 sm:grid-cols-[1fr_1.2fr]">
                  <div className="min-w-0">
                    <div className="text-sm">{r.name}{r.gender && r.gender !== '未知' ? <span className="ml-1 text-xs text-zinc-500">{r.gender}</span> : null}</div>
                    <div className="text-xs text-zinc-500">{r.description}</div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <VoiceSelect
                        label={`${r.name}的声音`}
                        value={r.voice_ref}
                        state={voices.state}
                        onChange={(voice_ref) => void act('没有保存成功', () => api(`/api/books/${bookId}/roles/${r.id}`, 'PATCH', { voice_ref }))}
                      />
                      {voices.state?.supported && <PlayButton url={previewUrl(r.voice_ref)} preview={preview} label={`试听${r.name}`} />}
                    </div>
                    <Input
                      key={r.tone}
                      aria-label={`${r.name}的平常语气`}
                      defaultValue={r.tone}
                      placeholder={r.name === NARRATOR ? '平常语气，可不填' : '平常语气，例如：沉稳寡言，语速偏慢'}
                      onBlur={(e) => { const tone = e.target.value.trim(); if (tone !== r.tone) void act('没有保存成功', () => api(`/api/books/${bookId}/roles/${r.id}`, 'PATCH', { tone })); }}
                    />
                  </div>
                </div>
              ))}
            </section>

            <section className="space-y-2" data-testid="chapters">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="flex-1 text-sm font-medium">章节</h2>
                {detail.chapters.some((c) => c.want) && (
                  <Button size="sm" variant="outline" onClick={() => void act('没有停下来', () => api(`/api/books/${bookId}`, 'POST', { action: 'pause' }))}><Pause className="h-4 w-4" /> 暂停</Button>
                )}
                {!!left.length && detail.book.scan !== 'pending' && (
                  <Button size="sm" onClick={() => void queue('render', left.map((c) => c.id))}>生成剩余 {left.length} 章</Button>
                )}
              </div>
              <ul className="divide-y divide-zinc-800">
                {detail.chapters.map((c) => (
                  <li key={c.id} className="flex items-center gap-2 py-2">
                    <button type="button" onClick={() => { setChapter(null); setChapterId(c.id); }} className="min-w-0 flex-1 py-1 text-left hover:text-white">
                      <div className="truncate text-sm">{c.title}</div>
                      <div className={`text-xs ${c.error ? 'text-amber-300' : 'text-zinc-500'}`}>{chapterState(c)}{c.error ? `，${c.error}` : ''}</div>
                    </button>
                    {c.audio_path ? (
                      <>
                        <PlayButton url={`/api/files/${c.audio_path}`} preview={preview} label={`播放${c.title}`} />
                        <a href={`/api/files/${c.audio_path}`} download={`${detail.book.title} ${c.title}.wav`} aria-label={`下载${c.title}`} className="p-2 text-zinc-400 hover:text-white"><Download className="h-4 w-4" /></a>
                      </>
                    ) : c.want ? <Loader2 className="h-4 w-4 animate-spin text-zinc-500" /> : (
                      <Button size="sm" variant="outline" disabled={detail.book.scan === 'pending'} onClick={() => void queue('render', [c.id])}>生成</Button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}

        {detail && current && (
          <section className="space-y-3" data-testid="lines">
            <h2 className="text-base font-medium">{current.title}</h2>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-500">{chapterState(current)}</span>
              <Button size="sm" variant="outline" disabled={!!current.want} onClick={() => relabel(current)}>{current.lines ? '重新标注' : '只标注，先不生成'}</Button>
              {!current.audio_path && <Button size="sm" disabled={!!current.want} onClick={() => void queue('render', [current.id])}>生成这一章</Button>}
              {current.audio_path && <a href={`/api/files/${current.audio_path}`} download={`${detail.book.title} ${current.title}.wav`} className="inline-flex items-center gap-1 text-sm text-blue-400"><Download className="h-4 w-4" /> 下载</a>}
            </div>
            {current.error && <p className="text-xs text-amber-300">{current.error}</p>}
            {current.audio_path && <audio key={current.audio_path} controls preload="metadata" className="w-full" src={`/api/files/${current.audio_path}`} />}
            {!chapter && <Loader2 className="h-5 w-5 animate-spin text-zinc-500" />}
            {chapter && !chapter.lines.length && <p className="whitespace-pre-wrap text-sm leading-7 text-zinc-400">{chapter.chapter.text}</p>}
            {chapter?.lines.map((l) => (
              <Line
                key={`${l.id}-${l.rev}`}
                line={l}
                roles={detail.roles}
                preview={preview}
                onSave={(patch) => act('没有保存成功', () => api(`/api/books/${bookId}/lines/${l.id}`, 'PATCH', patch))}
                onRedo={() => act('没有开始', () => api(`/api/books/${bookId}/lines/${l.id}`, 'POST'))}
              />
            ))}
          </section>
        )}
      </main>
      <VoiceManager open={managing} onOpenChange={setManaging} state={voices.state} reload={voices.reload} />
    </div>
  );
}

function Line({ line, roles, preview, onSave, onRedo }: {
  line: BookLine;
  roles: BookRole[];
  preview: ReturnType<typeof usePreview>;
  onSave: (patch: Partial<Pick<BookLine, 'text' | 'who' | 'tone' | 'pause'>>) => Promise<void>;
  onRedo: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(line.text);
  const spoken = line.who !== NARRATOR;
  return (
    <div className={`space-y-2 border-l-2 pl-3 ${spoken ? 'border-blue-700' : 'border-zinc-800'}`}>
      {editing ? (
        <div className="space-y-2">
          <Textarea aria-label="正文" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => { setEditing(false); if (text.trim() !== line.text) void onSave({ text }); }}>保存</Button>
            <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setText(line.text); }}>取消</Button>
          </div>
        </div>
      ) : (
        <button type="button" title="点一下修改正文" onClick={() => setEditing(true)} className="block w-full text-left text-sm leading-7 text-zinc-200">{line.text}</button>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="说话人" className={`${selectClass} !w-28`} value={line.who} onChange={(e) => void onSave({ who: e.target.value })}>
          {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
        </select>
        <Input
          key={line.tone}
          aria-label="语气"
          className="min-w-32 flex-1"
          defaultValue={line.tone}
          placeholder="平常语气"
          onBlur={(e) => { const tone = e.target.value.trim(); if (tone !== line.tone) void onSave({ tone }); }}
        />
        <label className="flex items-center gap-1 text-xs text-zinc-500">
          停顿
          <input
            key={line.pause}
            type="number"
            min={0}
            max={5}
            step={0.1}
            defaultValue={line.pause}
            className={`${selectClass} !w-16`}
            onBlur={(e) => { const pause = Number(e.target.value); if (Number.isFinite(pause) && pause !== line.pause) void onSave({ pause }); }}
          />
          秒
        </label>
        {line.audio_path && <PlayButton url={`/api/files/${line.audio_path}`} preview={preview} label="听这一句" />}
        <button type="button" title={line.audio_path ? '重做这一句' : '生成'} aria-label={line.audio_path ? '重做这一句' : '生成'} onClick={() => void onRedo()} className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800"><RotateCw className="h-3.5 w-3.5" /></button>
      </div>
      {line.error && <p className="text-xs text-amber-300">{line.error}</p>}
    </div>
  );
}
