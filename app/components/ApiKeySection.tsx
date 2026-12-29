'use client';

import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';

export default function ApiKeySection() {
  const { toast } = useToast();
  const [hint, setHint] = useState<string | null>(null);
  const [key, setKey] = useState('');

  useEffect(() => {
    fetch('/api/api-key').then((r) => r.json()).then((d) => setHint(d.hint || '')).catch(() => {});
  }, []);

  async function change(method: 'POST' | 'DELETE') {
    if (hint && !window.confirm(method === 'POST' ? '换新密钥后，用旧密钥的应用会马上连不上，继续吗？' : '关闭后，其他应用就不能调用了，继续吗？')) return;
    try {
      const res = await fetch('/api/api-key', { method });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
      setKey(data.key || '');
      setHint(data.hint);
    } catch (e) { toast({ title: '没有保存成功', description: (e as Error).message, variant: 'error' }); }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: '已复制' });
    } catch { toast({ title: '浏览器不让复制，请手动选中', variant: 'error' }); }
  }

  if (hint === null) return null;
  const row = (label: string, value: string) => (
    <label className="block text-xs text-zinc-400">
      {label}
      <span className="mt-1 flex gap-2">
        <Input readOnly value={value} className="min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button type="button" size="icon" variant="outline" aria-label={`复制${label}`} onClick={() => void copy(value)}><Copy className="h-4 w-4" /></Button>
      </span>
    </label>
  );
  return (
    <section className="space-y-2 border-t border-zinc-800 pt-3" data-testid="api-key">
      <h3 className="text-sm text-zinc-200">给其他应用用</h3>
      <p className="text-xs text-zinc-500">其他应用发文字过来，拿回分好角色、带语气的 WAV。能填 OpenAI 朗读地址的应用可以直接用。</p>
      {hint && row('地址', `${window.location.origin}/api/v1`)}
      {key && row('密钥', key)}
      {hint && <p className="text-xs text-zinc-500">{key ? '密钥只显示这一次，先复制保存好。' : `密钥已开启，末尾是 ${hint}。忘了就换一个。`}</p>}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => void change('POST')}>{hint ? '换新密钥' : '生成密钥'}</Button>
        {hint && <Button size="sm" variant="ghost" onClick={() => void change('DELETE')}>关闭</Button>}
      </div>
    </section>
  );
}
