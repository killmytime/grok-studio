import { getDb, getSetting } from './db';
import { getIntegration, type Capability } from './integrations/catalog';
import { assertComfyApiGraph } from './providers/comfy/workflow';

export interface VendorModel {
  id: string;
  vendor_id: string;
  model: string;
  capabilities: Capability[];
  extra?: Record<string, unknown> | null;
}

export interface ComfyWorkflowRecord {
  id: string;
  name: string;
  graph_json: string;
  capabilities: Array<'image.generate' | 'image.edit'>;
}

export interface Vendor {
  id: string;
  kind: string;
  label: string;
  base_url: string;
  api_key: string;
  extra: Record<string, unknown>;
  models: VendorModel[];
  workflows: ComfyWorkflowRecord[];
  created_at: string;
  updated_at: string;
}

export interface CapabilityBinding {
  capability: Capability;
  vendor_id: string;
  model: string;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function nowIso() {
  return new Date().toISOString();
}

const COMFY_CAPS = ['image.generate', 'image.edit'] as const;

export function listComfyWorkflows(vendorId: string): ComfyWorkflowRecord[] {
  const rows = getDb().prepare(
    `SELECT id, name, graph_json, capabilities FROM comfy_workflows WHERE vendor_id = ? ORDER BY name`
  ).all(vendorId) as Array<{ id: string; name: string; graph_json: string; capabilities: string }>;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    graph_json: row.graph_json || '',
    capabilities: parseJson<ComfyWorkflowRecord['capabilities']>(row.capabilities, []),
  }));
}

export function findComfyWorkflow(vendorId: string, idOrName: string): ComfyWorkflowRecord | undefined {
  const all = listComfyWorkflows(vendorId);
  return all.find((row) => row.id === idOrName) || all.find((row) => row.name === idOrName);
}

function normalizeComfyWorkflows(rows: ComfyWorkflowRecord[]): ComfyWorkflowRecord[] {
  const names = new Set<string>();
  const ids = new Set<string>();
  const out: ComfyWorkflowRecord[] = [];
  for (const row of rows || []) {
    const name = String(row?.name || '').trim();
    if (!name) throw new Error('工作流要有名字');
    if (name.includes('::')) throw new Error(`「${name}」的名字里不能有 ::`);
    if (names.has(name)) throw new Error(`工作流名字重复：${name}`);
    names.add(name);
    const id = String(row?.id || '').trim() || crypto.randomUUID();
    if (ids.has(id)) throw new Error(`工作流编号重复：${name}`);
    ids.add(id);
    const rawCaps = Array.isArray(row?.capabilities) ? row.capabilities : [];
    const capabilities = COMFY_CAPS.filter((cap) => rawCaps.includes(cap));
    if (capabilities.length === 0) throw new Error(`「${name}」至少勾选生图或改图`);
    const graph = String(row?.graph_json || '');
    if (!graph.trim()) throw new Error(`「${name}」还没有 JSON`);
    assertComfyApiGraph(graph);
    out.push({ id, name, graph_json: graph, capabilities: [...capabilities] });
  }
  return out;
}

function saveComfyWorkflows(vendorId: string, workflows: ComfyWorkflowRecord[]) {
  const normalized = normalizeComfyWorkflows(workflows);
  const db = getDb();
  const previous = listComfyWorkflows(vendorId);
  const replace = db.transaction(() => {
    db.prepare(`DELETE FROM comfy_workflows WHERE vendor_id = ?`).run(vendorId);
    const insert = db.prepare(`
      INSERT INTO comfy_workflows (id, vendor_id, name, graph_json, capabilities)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const row of normalized) {
      insert.run(row.id, vendorId, row.name, row.graph_json, JSON.stringify(row.capabilities));
    }
    const rename = db.prepare(`UPDATE capability_bindings SET model = ? WHERE vendor_id = ? AND model = ?`);
    for (const row of normalized) {
      const prev = previous.find((item) => item.id === row.id);
      if (prev && prev.name !== row.name) rename.run(row.name, vendorId, prev.name);
    }
  });
  replace();
}

function mapVendor(row: any, models: VendorModel[]): Vendor {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    base_url: row.base_url || '',
    api_key: row.api_key || '',
    extra: parseJson(row.extra_json, {}),
    models,
    workflows: listComfyWorkflows(row.id),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listVendorModels(vendorId: string): VendorModel[] {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM vendor_models WHERE vendor_id = ? ORDER BY model`).all(vendorId) as any[];
  return rows.map((r) => ({
    id: r.id,
    vendor_id: r.vendor_id,
    model: r.model,
    capabilities: parseJson<Capability[]>(r.capabilities, []),
    extra: parseJson(r.extra_json, null),
  }));
}

export function listVendors(): Vendor[] {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM vendors ORDER BY created_at ASC`).all() as any[];
  return rows.map((r) => mapVendor(r, listVendorModels(r.id)));
}

export function getVendor(id: string): Vendor | undefined {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(id) as any;
  if (!row) return undefined;
  return mapVendor(row, listVendorModels(id));
}

export function upsertVendor(input: {
  id?: string;
  kind: string;
  label: string;
  base_url?: string;
  api_key?: string;
  extra?: Record<string, unknown>;
  models?: Array<{ model: string; capabilities: Capability[]; extra?: Record<string, unknown> }>;
  workflows?: ComfyWorkflowRecord[];
}): Vendor {
  const db = getDb();
  const kind = getIntegration(input.kind).id;
  const id = input.id || (kind === 'grok' ? 'grok' : crypto.randomUUID());
  const workflows = input.workflows ? normalizeComfyWorkflows(input.workflows) : undefined;
  const ts = nowIso();
  const existing = db.prepare(`SELECT id FROM vendors WHERE id = ?`).get(id) as any;
  if (existing) {
    db.prepare(`
      UPDATE vendors SET kind = ?, label = ?, base_url = ?, api_key = ?, extra_json = ?, updated_at = ?
      WHERE id = ?
    `).run(kind, input.label, input.base_url || '', input.api_key || '', JSON.stringify(input.extra || {}), ts, id);
  } else {
    db.prepare(`
      INSERT INTO vendors (id, kind, label, base_url, api_key, extra_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, kind, input.label, input.base_url || '', input.api_key || '', JSON.stringify(input.extra || {}), ts, ts);
  }

  if (input.models) {
    db.prepare(`DELETE FROM vendor_models WHERE vendor_id = ?`).run(id);
    const ins = db.prepare(`
      INSERT INTO vendor_models (id, vendor_id, model, capabilities, extra_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const m of input.models) {
      ins.run(crypto.randomUUID(), id, m.model, JSON.stringify(m.capabilities), m.extra ? JSON.stringify(m.extra) : null);
    }
  }

  if (workflows) saveComfyWorkflows(id, workflows);

  return getVendor(id)!;
}

export function deleteVendor(id: string): boolean {
  const db = getDb();
  db.prepare(`DELETE FROM capability_bindings WHERE vendor_id = ?`).run(id);
  db.prepare(`DELETE FROM comfy_workflows WHERE vendor_id = ?`).run(id);
  db.prepare(`DELETE FROM vendor_models WHERE vendor_id = ?`).run(id);
  const result = db.prepare(`DELETE FROM vendors WHERE id = ?`).run(id);
  return result.changes > 0;
}

export function listBindings(): CapabilityBinding[] {
  const db = getDb();
  return db.prepare(`SELECT * FROM capability_bindings`).all() as CapabilityBinding[];
}

export function getBinding(capability: Capability): CapabilityBinding | undefined {
  const db = getDb();
  return db.prepare(`SELECT * FROM capability_bindings WHERE capability = ?`).get(capability) as CapabilityBinding | undefined;
}

export function addOrReplaceVendorModel(
  vendorId: string,
  model: { model: string; capabilities: Capability[]; extra?: Record<string, unknown> }
): Vendor {
  const vendor = getVendor(vendorId);
  if (!vendor) throw new Error('vendor not found');
  const models: Array<{ model: string; capabilities: Capability[]; extra?: Record<string, unknown> }> = vendor.models
    .filter((m) => m.model !== model.model)
    .map((m) => ({ model: m.model, capabilities: m.capabilities, extra: m.extra || undefined }));
  models.push(model);
  return upsertVendor({
    id: vendor.id,
    kind: vendor.kind,
    label: vendor.label,
    base_url: vendor.base_url,
    api_key: vendor.api_key,
    extra: vendor.extra,
    models,
  });
}

export function setBinding(capability: Capability, vendor_id: string, model: string): CapabilityBinding {
  const db = getDb();
  db.prepare(`
    INSERT INTO capability_bindings (capability, vendor_id, model) VALUES (?, ?, ?)
    ON CONFLICT(capability) DO UPDATE SET vendor_id = excluded.vendor_id, model = excluded.model
  `).run(capability, vendor_id, model);
  return { capability, vendor_id, model };
}

export function defaultModelsForKind(kind: string): Array<{ model: string; capabilities: Capability[] }> {
  const integration = getIntegration(kind);
  const byModel = new Map<string, Capability[]>();
  for (const [cap, model] of Object.entries(integration.defaultModels)) {
    if (!model) continue;
    const list = byModel.get(model) || [];
    list.push(cap as Capability);
    byModel.set(model, list);
  }
  const models = [...byModel.entries()].map(([model, capabilities]) => ({ model, capabilities }));
  for (const extra of integration.extraModels || []) {
    if (!extra.model || models.some((row) => row.model === extra.model)) continue;
    models.push({ model: extra.model, capabilities: [...extra.capabilities] });
  }
  return models;
}

/**
 * First boot with COMFY_BASE_URL creates the ComfyUI vendor.
 * Workflows stay empty until the user adds named JSON and references one under 当前使用.
 * Later restarts leave the URL, bindings, and workflow list alone.
 */
export function ensureComfyVendor(): Vendor | undefined {
  const base = (process.env.COMFY_BASE_URL || '').trim();
  const existing = listVendors().find((v) => getIntegration(v.kind).id === 'comfyui');
  if (existing || !base) return existing;
  return upsertVendor({
    id: 'comfyui',
    kind: 'comfyui',
    label: 'ComfyUI',
    base_url: base,
    api_key: '',
    models: [],
    workflows: [],
  });
}

/** Ensure a Grok vendor row exists so the UI has the baseline. Does not create bindings (legacy settings stay in charge until the UI assigns). */
export function ensureDefaultVendor(): Vendor {
  const existing = getVendor('grok');
  const base = getSetting('base_url', process.env.GROK_BASE_URL || '');
  const key = getSetting('api_key', process.env.GROK_API_KEY || '');
  if (existing) {
    if (!existing.base_url && base) {
      return upsertVendor({
        id: 'grok',
        kind: 'grok',
        label: existing.label || 'Grok',
        base_url: base,
        api_key: existing.api_key || key,
        extra: existing.extra,
        models: existing.models.map((m) => ({ model: m.model, capabilities: m.capabilities, extra: m.extra || undefined })),
      });
    }
    return existing;
  }
  return upsertVendor({
    id: 'grok',
    kind: 'grok',
    label: 'Grok',
    base_url: base,
    api_key: key,
    models: defaultModelsForKind('grok'),
  });
}

export function publicVendor(v: Vendor): Omit<Vendor, 'api_key'> & { api_key: string } {
  return { ...v, api_key: v.api_key ? '********' : '' };
}
