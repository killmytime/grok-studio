/** @vitest-environment node */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { vi } from 'vitest';
import { DEFAULT_NEGATIVE, parseComfyApiGraph, prepareEditWorkflow, prepareGenerateWorkflow, resolveDenoise, comfyStrengthHint, type ComfyGraph } from '../app/lib/providers/comfy/workflow';
import { canvasToApiGraph, suggestWorkflowCaps } from '../app/lib/providers/comfy/ui-workflow';

function fixtureGraph(name: string): ComfyGraph {
  return JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/comfy', name), 'utf8'));
}

function namedWorkflow(name: string, graph: ComfyGraph, capabilities: Array<'image.generate' | 'image.edit'>) {
  return { id: name, name, graph_json: JSON.stringify(graph), capabilities };
}

function animaRedraw(): ComfyGraph {
  const graph = fixtureGraph('anima.json');
  graph['80'] = { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } };
  graph['82'] = { class_type: 'VAEEncode', inputs: { pixels: ['80', 0], vae: ['2', 0] } };
  graph['6'].inputs.latent_image = ['82', 0];
  return graph;
}

const TEST_DATA_DIR = join(process.cwd(), 'tests', '.tmp-comfy');
process.env.DATA_DIR = TEST_DATA_DIR;
if (existsSync(TEST_DATA_DIR)) rmSync(TEST_DATA_DIR, { recursive: true, force: true });
mkdirSync(TEST_DATA_DIR, { recursive: true });

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

type Hit = { method: string; url: string; body: any; raw: string; cookie: string };

function startComfy() {
  const hits: Hit[] = [];
  let seq = 0;
  let interrupts = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: any = {};
    const type = String(req.headers['content-type'] || '');
    if (type.includes('application/json') && raw) {
      try { body = JSON.parse(raw); } catch { body = { raw }; }
    }
    const url = req.url || '';
    hits.push({ method: req.method || '', url, body, raw, cookie: String(req.headers.cookie || '') });

    if (req.method === 'GET' && url.startsWith('/system_stats')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ system: { os: 'test' } }));
      return;
    }
    if (req.method === 'GET' && (url.startsWith('/models/diffusion_models') || url.startsWith('/models/unet'))) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(['qwen_image_2.1_int8_convrot.safetensors', 'Anima-2.9B-preview-v1.safetensors']));
      return;
    }
    if (req.method === 'POST' && url.startsWith('/upload/image')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'uploaded.png', subfolder: '', type: 'input' }));
      return;
    }
    if (req.method === 'POST' && url.startsWith('/prompt')) {
      const id = `p${++seq}`;
      const graph = body.prompt || {};
      const latent = Object.values(graph).find((node: any) => node?.class_type === 'EmptySD3LatentImage') as any;
      const count = Math.max(1, Number(latent?.inputs?.batch_size) || 1);
      const images = Array.from({ length: count }, (_, i) => ({
        filename: `ComfyUI_${id}_${i}.png`,
        subfolder: '',
        type: 'output',
      }));
      (server as any).history[id] = {
        outputs: { '9': { images } },
        status: { completed: true, status_str: 'success' },
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: id, number: seq, node_errors: {} }));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/history/')) {
      const id = decodeURIComponent(url.slice('/history/'.length));
      const entry = (server as any).history[id];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(entry ? { [id]: entry } : {}));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/view')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(TINY_PNG);
      return;
    }
    if (req.method === 'POST' && url.startsWith('/queue')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ deleted: body.delete || [] }));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/queue')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ queue_running: [[0, 'running-other']], queue_pending: [] }));
      return;
    }
    if (req.method === 'POST' && url.startsWith('/interrupt')) {
      interrupts += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found', url }));
  });
  (server as any).history = {} as Record<string, any>;
  return new Promise<{ server: Server; url: string; hits: Hit[]; interrupts: () => number }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        hits,
        interrupts: () => interrupts,
      });
    });
  });
}

async function untilDone(getImage: (id: string) => any, ids: string[]) {
  for (let i = 0; i < 50; i++) {
    const rows = ids.map((id) => getImage(id));
    if (rows.every((row) => row && row.status !== 'pending')) return rows;
    await new Promise((r) => setTimeout(r, 20));
  }
  return ids.map((id) => getImage(id));
}

describe('comfyui qwen image 2.1', () => {
  let db: any;
  let vendors: any;
  let generateImages: (opts: any) => Promise<any>;
  let editImages: (opts: any) => Promise<any>;
  let saveImageFromBase64: (b64: string, conv: string, prompt: string, model: string, aspect: string, resolution: string) => Promise<any>;
  let listRemoteModels: (opts: any) => Promise<any>;
  let comfyHealth: (url: string, key: string) => Promise<any>;
  let cancelQueuedPrompt: (url: string, key: string, id: string) => Promise<void>;
  let catalog: any;
  let server: Awaited<ReturnType<typeof startComfy>>;

  beforeAll(async () => {
    vi.resetModules();
    process.env.DATA_DIR = TEST_DATA_DIR;
    db = await import('../app/lib/db');
    vendors = await import('../app/lib/vendors');
    const gen = await import('../app/lib/providers/image-generate');
    const edit = await import('../app/lib/providers/image-edit');
    const image = await import('../app/lib/image');
    const models = await import('../app/lib/providers/list-models');
    const client = await import('../app/lib/providers/comfy/client');
    catalog = await import('../app/lib/integrations/catalog');
    generateImages = gen.generateImages;
    editImages = edit.editImages;
    saveImageFromBase64 = image.saveImageFromBase64;
    listRemoteModels = models.listRemoteModels;
    comfyHealth = client.comfyHealth;
    cancelQueuedPrompt = client.cancelQueuedPrompt;
    server = await startComfy();
    const vendor = vendors.upsertVendor({
      kind: 'comfyui',
      label: 'Qwen',
      base_url: server.url,
      extra: { seed: '11', steps: '8' },
      models: [],
      workflows: [
        namedWorkflow('qwen', fixtureGraph('qwen-image.json'), ['image.generate']),
        namedWorkflow('qwen-edit', fixtureGraph('qwen-image-edit.json'), ['image.edit']),
      ],
    });
    vendors.setBinding('image.generate', vendor.id, 'qwen');
    vendors.setBinding('image.edit', vendor.id, 'qwen-edit');
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.server.close(() => resolve()));
    if (existsSync(TEST_DATA_DIR)) {
      try { rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  it('rejects the canvas file and accepts an API graph', () => {
    expect(() => parseComfyApiGraph(JSON.stringify({ id: 'x', nodes: [], links: [] }))).toThrow(/画布/);
    expect(() => parseComfyApiGraph('')).toThrow(/空/);
    const graph = parseComfyApiGraph(JSON.stringify(fixtureGraph('qwen-image.json')));
    expect(graph['66'].inputs.unet_name).toBe('qwen_image_2.1_int8_convrot.safetensors');
  });

  it('keeps the pasted generate graph and only fills the positive prompt by default', () => {
    const prepared = prepareGenerateWorkflow({
      graph: fixtureGraph('qwen-image.json'),
      positive: 'a red fox',
      width: 1024,
      height: 576,
      batch: 2,
      seed: 99,
    });
    const positive = prepared.graph['67'];
    const negative = prepared.graph['71'];
    const latent = prepared.graph['68'];
    const sampler = prepared.graph['70'];
    expect(positive.inputs.text).toBe('a red fox');
    expect(negative.inputs.text).toBe(DEFAULT_NEGATIVE);
    expect(prepared.negative).toBe(DEFAULT_NEGATIVE);
    expect(latent.inputs).toMatchObject({ width: 1024, height: 576, batch_size: 2 });
    expect(sampler.inputs.seed).toBe(99);
    expect(sampler.inputs.steps).toBe(20);
    expect(sampler.inputs.cfg).toBe(1);
    expect(prepared.graph['66'].inputs.unet_name).toBe('qwen_image_2.1_int8_convrot.safetensors');
    expect(prepared.graph['69'].inputs).toMatchObject({ shift: 3, sampling: 'flow' });
  });

  it('replaces the negative prompt only when one is given', () => {
    const prepared = prepareGenerateWorkflow({
      graph: fixtureGraph('qwen-image.json'),
      positive: 'a red fox',
      negative: 'blurry hands',
      width: 512,
      height: 512,
      batch: 1,
      steps: 6,
    });
    expect(prepared.graph['67'].inputs.text).toBe('a red fox');
    expect(prepared.graph['71'].inputs.text).toBe('blurry hands');
    expect(prepared.graph['70'].inputs.steps).toBe(6);
  });

  it('reference edit keeps the pasted denoise and feeds the image into Qwen Image 2.1', () => {
    const prepared = prepareEditWorkflow({
      graph: fixtureGraph('qwen-image-edit.json'),
      positive: 'make the coat red',
      imageName: 'uploaded.png',
      resolution: 1024,
      seed: 3,
      denoise: 0.85,
    });
    expect(prepared.graph['80'].inputs.image).toBe('uploaded.png');
    expect(prepared.graph['81'].inputs.prompt).toBe('make the coat red');
    expect(prepared.graph['81'].inputs.negative_prompt).toBe(DEFAULT_NEGATIVE);
    expect(prepared.graph['81'].inputs.resolution).toBe(1024);
    expect(prepared.graph['81'].inputs['images.image_1']).toEqual(['80', 0]);
    expect(prepared.graph['70'].inputs.denoise).toBe(1);
    expect(prepared.graph['70'].inputs.latent_image).toEqual(['81', 2]);
    expect(prepared.graph['70'].inputs.positive).toEqual(['81', 0]);
    expect(prepared.graph['70'].inputs.negative).toEqual(['81', 1]);
    expect(prepared.graph['66'].inputs.unet_name).toBe('qwen_image_2.1_int8_convrot.safetensors');
    expect(prepared.graph['62'].inputs.type).toBe('qwen_image');
    expect(prepared.graph['83'].class_type).toBe('QwenImage21Cache');
    expect(prepared.graph['70'].inputs.model).toEqual(['83', 0]);
    expect(prepared.graph['70'].inputs.sampler_name).toBe('euler');
    expect(prepared.graph['70'].inputs.steps).toBe(25);
    expect(prepared.graph['69']).toBeUndefined();
  });

  it('applies denoise only when the pasted edit graph has no reference encoder', () => {
    const prepared = prepareEditWorkflow({
      graph: animaRedraw(),
      positive: '1girl, red coat',
      imageName: 'uploaded.png',
      denoise: 0.6,
      seed: 4,
    });
    expect(prepared.graph['9'].inputs.unet_name).toBe('Anima-2.9B-preview-v1.safetensors');
    expect(prepared.graph['80'].inputs.image).toBe('uploaded.png');
    expect(prepared.graph['82'].inputs.vae).toEqual(['2', 0]);
    expect(prepared.graph['6'].inputs.latent_image).toEqual(['82', 0]);
    expect(prepared.graph['6'].inputs.denoise).toBe(0.6);
    expect(prepared.graph['6'].inputs.steps).toBe(32);
    expect(() => prepareEditWorkflow({
      graph: fixtureGraph('anima.json'),
      positive: '1girl',
      imageName: 'uploaded.png',
    })).toThrow(/加载图像/);
  });

  it('fills a pasted anima graph without swapping its weights', () => {
    const prepared = prepareGenerateWorkflow({
      graph: fixtureGraph('anima.json'),
      positive: '1girl, silver hair',
      width: 832,
      height: 1216,
      batch: 1,
      seed: 7,
    });
    expect(prepared.graph['1'].inputs).toMatchObject({
      clip_name: 'qwen_3_06b_base.safetensors',
      type: 'stable_diffusion',
    });
    expect(prepared.graph['2'].inputs.vae_name).toBe('qwen_image_vae.safetensors');
    expect(prepared.graph['9'].inputs.unet_name).toBe('Anima-2.9B-preview-v1.safetensors');
    expect(prepared.graph['3'].inputs.text).toBe('1girl, silver hair');
    expect(prepared.graph['5'].inputs).toMatchObject({ width: 832, height: 1216, batch_size: 1 });
    expect(prepared.graph['6'].inputs).toMatchObject({
      seed: 7,
      steps: 32,
      cfg: 4,
      sampler_name: 'euler',
      scheduler: 'sgm_uniform',
    });
    expect(prepared.graph['6'].class_type).toBe('KSampler');
    expect(Object.values(prepared.graph).some((node) => node.class_type === 'TextEncodeQwenImage21')).toBe(false);
  });

  it('maps an empty redraw strength to the recommended default', () => {
    expect(resolveDenoise('')).toBe(0.85);
    expect(resolveDenoise(undefined)).toBe(0.85);
    expect(resolveDenoise(0)).toBe(0);
    expect(resolveDenoise('0.5')).toBe(0.5);
    expect(comfyStrengthHint(0)).toMatch(/几乎不改/);
    expect(comfyStrengthHint(0.85)).toMatch(/换衣服/);
    expect(comfyStrengthHint(1)).toMatch(/换姿态/);
    expect(() => resolveDenoise(1.2)).toThrow(/强度/);
  });

  it('does not bake the production LAN address into the client', () => {
    const src = readFileSync(join(process.cwd(), 'app/lib/providers/comfy/client.ts'), 'utf8');
    const run = readFileSync(join(process.cwd(), 'app/lib/providers/comfy/run.ts'), 'utf8');
    expect(src).not.toContain('192.168.1.29');
    expect(run).not.toContain('192.168.1.29');
    expect(catalog.hasCapability('comfyui', 'image.generate')).toBe(true);
    expect(catalog.hasCapability('comfyui', 'image.edit')).toBe(true);
    expect(catalog.canonicalIntegrationId('comfy')).toBe('comfyui');
  });

  it('submits the tested graph, polls history, and stores the png', async () => {
    const conv = db.createConversation('comfy');
    const result = await generateImages({
      prompt: 'a small fox',
      conversation_id: conv.id,
      aspect_ratio: '16:9',
      resolution: '1k',
      n: 2,
    });
    expect(result.images).toHaveLength(2);
    expect(result.images[0].status).toBe('pending');
    const promptHit = server.hits.find((hit) => hit.url.startsWith('/prompt'));
    expect(promptHit?.body.client_id).toBe('grok-studio');
    expect(promptHit?.body.prompt['67'].inputs.text).toBe('a small fox');
    expect(promptHit?.body.prompt['71'].inputs.text).toBe(DEFAULT_NEGATIVE);
    expect(promptHit?.body.prompt['68'].inputs).toMatchObject({ width: 1024, height: 576, batch_size: 2 });
    expect(promptHit?.body.prompt['70'].inputs.seed).toBe(11);
    expect(server.hits.every((hit) => !String(hit.url).includes('192.168.1.29'))).toBe(true);

    const done = await untilDone(db.getImage, result.images.map((img: any) => img.id));
    expect(done.map((img) => img.status)).toEqual(['completed', 'completed']);
    expect(done[0].file_path).toMatch(/^images\//);
    expect(done[0].negative_prompt).toBe(DEFAULT_NEGATIVE);
    expect(done[0].extra_json.provider).toBe('comfyui');
    expect(done[0].extra_json.seed).toBe(11);
    expect(done[1].n_index).toBe(2);
  });

  it('refuses to generate until a workflow is saved', async () => {
    const comfy = vendors.listVendors().find((v: any) => v.kind === 'comfyui');
    vendors.upsertVendor({
      id: comfy.id,
      kind: 'comfyui',
      label: comfy.label,
      base_url: comfy.base_url,
      api_key: comfy.api_key,
      extra: comfy.extra,
      models: comfy.models.map((m: any) => ({ model: m.model, capabilities: m.capabilities })),
      workflows: [],
    });
    const conv = db.createConversation('empty-workflow');
    await expect(generateImages({
      prompt: 'a small fox',
      conversation_id: conv.id,
    })).rejects.toThrow(/工作流/);
    vendors.upsertVendor({
      id: comfy.id,
      kind: 'comfyui',
      label: comfy.label,
      base_url: comfy.base_url,
      api_key: comfy.api_key,
      extra: comfy.extra,
      models: comfy.models.map((m: any) => ({ model: m.model, capabilities: m.capabilities })),
      workflows: [
        namedWorkflow('qwen', fixtureGraph('qwen-image.json'), ['image.generate']),
        namedWorkflow('qwen-edit', fixtureGraph('qwen-image-edit.json'), ['image.edit']),
      ],
    });
  });

  it('uploads the source image into the pasted edit graph and keeps its denoise', async () => {
    const conv = db.createConversation('comfy-edit');
    const source = await saveImageFromBase64(TINY_PNG.toString('base64'), conv.id, 'orig', 'qwen-image-2.1', '1:1', '1k');
    const result = await editImages({
      prompt: 'make the coat red',
      image_id: source.id,
      conversation_id: conv.id,
      resolution: '1k',
      negative_prompt: 'extra fingers',
    });
    expect(result.images[0].status).toBe('pending');
    expect(result.images[0].kind).toBe('edit');
    const promptHits = server.hits.filter((hit) => hit.url.startsWith('/prompt'));
    const editHit = promptHits[promptHits.length - 1];
    const upload = server.hits.find((hit) => hit.url.startsWith('/upload/image'));
    expect(upload?.raw).toContain('filename=');
    expect(editHit.body.prompt['80'].inputs.image).toBe('uploaded.png');
    expect(editHit.body.prompt['81'].inputs.prompt).toBe('make the coat red');
    expect(editHit.body.prompt['81'].inputs.negative_prompt).toBe('extra fingers');
    expect(editHit.body.prompt['70'].inputs.denoise).toBe(1);
    expect(editHit.body.prompt['82']).toBeUndefined();
    const done = await untilDone(db.getImage, [result.images[0].id]);
    expect(done[0].status).toBe('completed');
    expect(done[0].parent_image_id).toBe(source.id);
  });

  it('probes system_stats and lists unets without calling the LAN host', async () => {
    const health = await comfyHealth(server.url, '');
    expect(health.ok).toBe(true);
    const listed = await listRemoteModels({ kind: 'comfyui', baseUrl: `${server.url}/v1` });
    expect(listed.endpoint).toBe(`${server.url}/models/diffusion_models`);
    expect(listed.models[0].id).toBe('qwen_image_2.1_int8_convrot.safetensors');
    expect(listed.models[1].id).toBe('Anima-2.9B-preview-v1.safetensors');
    const listedHit = server.hits.filter((hit) => hit.url.startsWith('/models/diffusion_models')).at(-1);
    expect(listedHit?.cookie).toBe('');
    await listRemoteModels({ kind: 'comfyui', baseUrl: server.url, cookie: 'session=abc' });
    const withCookie = server.hits.filter((hit) => hit.url.startsWith('/models/diffusion_models')).at(-1);
    expect(withCookie?.cookie).toBe('session=abc');
    expect(listed.models[0].suggested).toEqual(['image.generate', 'image.edit']);
    await cancelQueuedPrompt(server.url, '', 'not-running');
    expect(server.interrupts()).toBe(0);
    const queuePost = server.hits.filter((hit) => hit.method === 'POST' && hit.url.startsWith('/queue'));
    expect(queuePost.some((hit) => hit.body?.delete?.[0] === 'not-running')).toBe(true);
  });

  it('submits whatever generate and edit graphs are stored', async () => {
    const comfy = vendors.listVendors().find((v: any) => v.kind === 'comfyui');
    vendors.upsertVendor({
      id: comfy.id,
      kind: 'comfyui',
      label: comfy.label,
      base_url: comfy.base_url,
      api_key: comfy.api_key,
      extra: comfy.extra,
      models: comfy.models.map((m: any) => ({ model: m.model, capabilities: m.capabilities })),
      workflows: [
        namedWorkflow('anima', fixtureGraph('anima.json'), ['image.generate']),
        namedWorkflow('anima-edit', animaRedraw(), ['image.edit']),
      ],
    });
    vendors.setBinding('image.generate', comfy.id, 'anima');
    vendors.setBinding('image.edit', comfy.id, 'anima-edit');
    const conv = db.createConversation('anima');
    const result = await generateImages({
      prompt: '1girl, silver hair',
      conversation_id: conv.id,
      aspect_ratio: '1:1',
      resolution: '1k',
      n: 1,
    });
    const promptHits = server.hits.filter((hit) => hit.url.startsWith('/prompt'));
    const genHit = promptHits[promptHits.length - 1];
    expect(genHit.body.prompt['1'].inputs.type).toBe('stable_diffusion');
    expect(genHit.body.prompt['9'].inputs.unet_name).toBe('Anima-2.9B-preview-v1.safetensors');
    expect(genHit.body.prompt['6'].inputs.steps).toBe(8);
    expect(genHit.body.prompt['3'].inputs.text).toBe('1girl, silver hair');
    const done = await untilDone(db.getImage, [result.images[0].id]);
    expect(done[0].status).toBe('completed');

    const source = await saveImageFromBase64(TINY_PNG.toString('base64'), conv.id, 'orig', 'anima', '1:1', '1k');
    const edited = await editImages({
      prompt: '1girl, red coat',
      image_id: source.id,
      conversation_id: conv.id,
      denoise: 0.6,
    });
    const editHit = server.hits.filter((hit) => hit.url.startsWith('/prompt')).at(-1)!;
    expect(editHit.body.prompt['82'].class_type).toBe('VAEEncode');
    expect(editHit.body.prompt['6'].inputs.denoise).toBe(0.6);
    expect(editHit.body.prompt['6'].inputs.latent_image).toEqual(['82', 0]);
    expect(editHit.body.prompt['80'].inputs.image).toBe('uploaded.png');
    const editDone = await untilDone(db.getImage, [edited.images[0].id]);
    expect(editDone[0].status).toBe('completed');
  });

  it('lets 当前使用 pick a workflow name even when diffusion filenames are still listed', async () => {
    const bindingsApi = await import('../app/api/bindings/route');
    const comfy = vendors.listVendors().find((v: any) => v.kind === 'comfyui');
    vendors.upsertVendor({
      id: comfy.id,
      kind: 'comfyui',
      label: comfy.label,
      base_url: comfy.base_url,
      api_key: comfy.api_key,
      extra: comfy.extra,
      models: [{ model: 'qwen_image_2.1_turbo_int8_convrot.safetensors', capabilities: ['image.generate', 'image.edit'] }],
      workflows: [
        namedWorkflow('qwen-2.1-turbo', fixtureGraph('qwen-image.json'), ['image.generate', 'image.edit']),
      ],
    });
    const ok = await bindingsApi.POST(new Request('http://localhost/api/bindings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capability: 'image.generate', vendor_id: comfy.id, model: 'qwen-2.1-turbo' }),
    }));
    expect(ok.status).toBe(200);
    const missing = await bindingsApi.POST(new Request('http://localhost/api/bindings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capability: 'image.generate', vendor_id: comfy.id, model: 'not-saved' }),
    }));
    expect(missing.status).toBe(400);
  });

  it('converts a ComfyUI canvas file and skips the seed control widget', () => {
    const graph = canvasToApiGraph({
      nodes: [
        { id: 1, type: 'UNETLoader', widgets_values: ['a.safetensors', 'default'], inputs: [] },
        {
          id: 2,
          type: 'KSampler',
          widgets_values: [7, 'randomize', 8, 1, 'euler', 'simple', 0.85],
          inputs: [
            { name: 'model', link: 1 },
            { name: 'positive', link: 2 },
            { name: 'negative', link: 3 },
            { name: 'latent_image', link: 4 },
          ],
        },
        { id: 3, type: 'Cache', widgets_values: ['auto', 'default'], inputs: [{ name: 'model', link: 5 }] },
        { id: 9, type: 'Note', widgets_values: ['ignore'], inputs: [] },
      ],
      links: [
        [1, 1, 0, 2, 0, 'MODEL'],
        [2, 1, 0, 2, 1, 'CONDITIONING'],
        [3, 1, 0, 2, 2, 'CONDITIONING'],
        [4, 1, 0, 2, 3, 'LATENT'],
        [5, 1, 0, 3, 0, 'MODEL'],
      ],
    }, {
      UNETLoader: {
        input: { required: { unet_name: [['a.safetensors']], weight_dtype: [['default']] } },
        input_order: { required: ['unet_name', 'weight_dtype'] },
      },
      KSampler: {
        input: {
          required: {
            model: ['MODEL'],
            seed: ['INT', { control_after_generate: true }],
            steps: ['INT'],
            cfg: ['FLOAT'],
            sampler_name: [['euler']],
            scheduler: [['simple']],
            positive: ['CONDITIONING'],
            negative: ['CONDITIONING'],
            latent_image: ['LATENT'],
            denoise: ['FLOAT'],
          },
        },
        input_order: { required: ['model', 'seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'positive', 'negative', 'latent_image', 'denoise'] },
      },
      Cache: {
        input: { required: { model: ['MODEL'], device: ['COMBO', {}], dtype: ['COMBO', {}] } },
        input_order: { required: ['model', 'device', 'dtype'] },
      },
    });
    expect(graph['9']).toBeUndefined();
    expect(graph['1'].inputs).toMatchObject({ unet_name: 'a.safetensors', weight_dtype: 'default' });
    expect(graph['2'].inputs.seed).toBe(7);
    expect(graph['2'].inputs.steps).toBe(8);
    expect(graph['2'].inputs.sampler_name).toBe('euler');
    expect(graph['2'].inputs.denoise).toBe(0.85);
    expect(graph['2'].inputs.model).toEqual(['1', 0]);
    expect(graph['3'].inputs).toMatchObject({ device: 'auto', dtype: 'default', model: ['1', 0] });
    expect(suggestWorkflowCaps(graph)).toEqual(['image.generate', 'image.edit']);
  });

  it('imports a canvas workflow saved on ComfyUI', async () => {
    const canvas = {
      nodes: [{ id: 1, type: 'UNETLoader', widgets_values: ['turbo.safetensors', 'default'], inputs: [] }],
      links: [],
    };
    const info = {
      UNETLoader: {
        input: { required: { unet_name: [['turbo.safetensors']], weight_dtype: [['default']] } },
        input_order: { required: ['unet_name', 'weight_dtype'] },
      },
    };
    const remote = createServer((req, res) => {
      const url = req.url || '';
      if (url.startsWith('/api/userdata') && url.includes('dir=workflows')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(['demo.json']));
        return;
      }
      if (url.startsWith('/api/userdata/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(canvas));
        return;
      }
      if (url.startsWith('/object_info/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(info));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
    await new Promise<void>((resolve) => remote.listen(0, '127.0.0.1', () => resolve()));
    const addr = remote.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const route = await import('../app/api/vendors/comfy-workflows/route');
      const comfy = vendors.listVendors().find((v: any) => v.kind === 'comfyui');
      const listed = await route.POST(new Request('http://localhost/api/vendors/comfy-workflows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendor_id: comfy.id, base_url: `http://127.0.0.1:${port}` }),
      }));
      const listBody = await listed.json();
      expect(listed.status).toBe(200);
      expect(listBody.workflows[0]).toMatchObject({ name: 'demo', capabilities: ['image.generate', 'image.edit'] });
      const imported = await route.POST(new Request('http://localhost/api/vendors/comfy-workflows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendor_id: comfy.id, base_url: `http://127.0.0.1:${port}`, names: ['demo'] }),
      }));
      const importedBody = await imported.json();
      expect(imported.status).toBe(200);
      expect(importedBody.imported).toEqual(['demo']);
      const again = vendors.listVendors().find((v: any) => v.id === comfy.id);
      const row = again.workflows.find((item: any) => item.name === 'demo');
      expect(JSON.parse(row.graph_json)['1'].inputs.unet_name).toBe('turbo.safetensors');
    } finally {
      await new Promise<void>((resolve) => remote.close(() => resolve()));
    }
  });
});
