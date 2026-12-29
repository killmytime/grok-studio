/** @vitest-environment node */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server } from 'http';
import type { SpeechBackend } from '../app/lib/backends';
import { openSpeechStream } from '../app/lib/providers/tts';
import { listRemoteModels } from '../app/lib/providers/list-models';
import { describeFromSettings, getIntegration } from '../app/lib/integrations/catalog';

const VOICES = [
  { id: 'zh_male', instruction: '沉稳男声。' },
  { id: 'zh_female', instruction: '温柔女声。' },
];

describe('Breeze TTS integration', () => {
  let server: Server;
  let url = '';
  let speech: any[] = [];

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      if (req.url === '/v1/audio/speech') {
        speech.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.end('RIFF');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(req.url === '/health' ? { ready: true, engine: 'pico-breeze-tts-2' } : { voices: VOICES }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => { server.close(); });
  beforeEach(() => { speech = []; });

  const backend = (over: Partial<SpeechBackend> = {}): SpeechBackend => ({
    provider: 'breezetts', baseUrl: url, apiKey: '', model: 'zh_female', voice: 'zh_female',
    language: '', instruct: '', seed: '', ...over,
  });

  it('is a separate speech vendor and lists voices by id', async () => {
    expect(getIntegration('breeze').id).toBe('breezetts');
    expect(getIntegration('qwen3-tts').id).toBe('qwen3tts');
    expect(describeFromSettings({ speech_provider: 'breezetts' }).speech.available).toBe(true);
    expect(describeFromSettings({}).speech.available).toBe(false);
    const listed = await listRemoteModels({ kind: 'breezetts', baseUrl: `${url}/v1` });
    expect(listed.models).toEqual([
      { id: 'zh_male', suggested: ['speech'] },
      { id: 'zh_female', suggested: ['speech'] },
    ]);
  });

  it('joins the voice description and tone into instructions', async () => {
    await openSpeechStream({ text: '你好', backend: backend({ voice: 'zh_male', instruct: '开心地说。', seed: '7' }) });
    expect(speech[0]).toEqual({
      model: 'breeze-tts-2', input: '你好', voice: 'zh_male', response_format: 'wav',
      instructions: '沉稳男声。开心地说。', seed: 7,
    });
  });

  it('keeps the preset voice when no tone is set', async () => {
    await openSpeechStream({ text: '你好', backend: backend({ voice: '' }) });
    expect(speech[0]).toEqual({ model: 'breeze-tts-2', input: '你好', voice: 'zh_female', response_format: 'wav' });
  });
});
