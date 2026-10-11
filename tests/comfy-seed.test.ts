/** @vitest-environment node */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'path';
import { existsSync, mkdirSync, rmSync } from 'fs';
import { vi } from 'vitest';

const TEST_DATA_DIR = join(process.cwd(), 'tests', '.tmp-comfy-seed');

describe('COMFY_BASE_URL seed', () => {
  let settingsApi: any;

  beforeAll(async () => {
    if (existsSync(TEST_DATA_DIR)) rmSync(TEST_DATA_DIR, { recursive: true, force: true });
    mkdirSync(TEST_DATA_DIR, { recursive: true });
    vi.resetModules();
    process.env.DATA_DIR = TEST_DATA_DIR;
    process.env.COMFY_BASE_URL = 'http://comfy.example:8188/';
    process.env.GROK_BASE_URL = 'http://grok.example/v1';
    process.env.GROK_API_KEY = 'sk-test';
    settingsApi = await import('../app/api/settings/route');
  });

  afterAll(() => {
    delete process.env.COMFY_BASE_URL;
    if (existsSync(TEST_DATA_DIR)) {
      try { rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch {}
    }
  });

  it('seeds ComfyUI once with an empty workflow list and leaves bindings alone', async () => {
    const first = await (await settingsApi.GET()).json();
    const comfy = first.vendors.find((v: any) => v.kind === 'comfyui');
    expect(comfy.base_url).toBe('http://comfy.example:8188/');
    expect(comfy.models).toEqual([]);
    expect(comfy.workflows).toEqual([]);
    expect(first.bindings.filter((b: any) => b.vendor_id === 'comfyui')).toEqual([]);
    expect(first.active.generate.integration).not.toBe('comfyui');

    process.env.COMFY_BASE_URL = 'http://10.0.0.8:8188';
    const second = await (await settingsApi.GET()).json();
    const again = second.vendors.find((v: any) => v.kind === 'comfyui');
    expect(again.base_url).toBe('http://comfy.example:8188/');
    expect(again.workflows).toEqual([]);
  });

  it('keeps named workflows and follows a rename in the binding', async () => {
    const vendors = await import('../app/lib/vendors');
    const comfy = vendors.listVendors().find((v) => v.kind === 'comfyui')!;
    const graph = JSON.stringify({ '1': { class_type: 'KSampler', inputs: { seed: 1 } } });
    vendors.upsertVendor({
      id: comfy.id,
      kind: 'comfyui',
      label: comfy.label,
      base_url: comfy.base_url,
      api_key: comfy.api_key,
      extra: comfy.extra,
      models: [],
      workflows: [{ id: 'wf-turbo', name: 'turbo', graph_json: graph, capabilities: ['image.generate', 'image.edit'] }],
    });
    vendors.setBinding('image.generate', comfy.id, 'turbo');
    vendors.setBinding('image.edit', comfy.id, 'turbo');
    vendors.upsertVendor({
      id: comfy.id,
      kind: 'comfyui',
      label: comfy.label,
      base_url: comfy.base_url,
      api_key: comfy.api_key,
      extra: comfy.extra,
      models: [],
      workflows: [{ id: 'wf-turbo', name: 'qwen-2.1-turbo', graph_json: graph, capabilities: ['image.generate'] }],
    });
    const again = await (await settingsApi.GET()).json();
    const row = again.vendors.find((v: any) => v.kind === 'comfyui');
    expect(row.workflows.map((item: any) => item.name)).toEqual(['qwen-2.1-turbo']);
    expect(again.bindings.find((b: any) => b.capability === 'image.generate').model).toBe('qwen-2.1-turbo');
    expect(again.bindings.find((b: any) => b.capability === 'image.edit').model).toBe('qwen-2.1-turbo');
    expect(again.active.edit.comfyRedraw).toBe(false);
  });
});
