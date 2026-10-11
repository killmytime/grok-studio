export type ComfyNode = {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string };
};

export type ComfyGraph = Record<string, ComfyNode>;

export const DEFAULT_NEGATIVE = 'low quality, bad anatomy, extra digits, missing digits, extra limbs, missing limbs';

export const COMFY_API_EXPORT_HINT = '在 ComfyUI 打开开发模式（Settings 里的 Dev mode），用 Save (API Format) 导出。画布上普通保存的 JSON 不能用。';

const MAX_GRAPH_CHARS = 512 * 1024;

function isApiNode(value: unknown): value is ComfyNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const node = value as ComfyNode;
  return typeof node.class_type === 'string' && !!node.class_type && !!node.inputs && typeof node.inputs === 'object';
}

/** Blank is not a graph. Slots that allow clearing check for empty text before calling this. */
export function parseComfyApiGraph(raw: string): ComfyGraph {
  const text = raw.trim();
  if (!text) throw new Error('工作流是空的');
  if (text.length > MAX_GRAPH_CHARS) throw new Error('工作流 JSON 太大');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('工作流不是合法 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`工作流要是 API JSON 对象。${COMFY_API_EXPORT_HINT}`);
  }
  const obj = parsed as Record<string, unknown>;
  if (Array.isArray(obj.nodes) || Array.isArray(obj.links)) {
    throw new Error(`这是画布存档。${COMFY_API_EXPORT_HINT}`);
  }
  const entries = Object.entries(obj);
  if (entries.length === 0 || entries.some(([, node]) => !isApiNode(node))) {
    throw new Error(`需要每个节点都有 class_type 和 inputs。${COMFY_API_EXPORT_HINT}`);
  }
  return obj as ComfyGraph;
}

/** Reject canvas files. Blank clears the slot. */
export function assertComfyApiGraph(raw: string): void {
  if (!raw.trim()) return;
  parseComfyApiGraph(raw);
}

/** Redraw graphs take the strength slider. Reference-node graphs keep the denoise written in the JSON. */
export function comfyGraphRedraws(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  try {
    const graph = parseComfyApiGraph(text);
    const nodes = Object.values(graph);
    const reference = nodes.some((node) => node.class_type === 'TextEncodeQwenImage21');
    const sampler = nodes.some((node) => node.class_type === 'KSampler');
    return sampler && !reference;
  } catch {
    return false;
  }
}

export interface PreparedWorkflow {
  graph: ComfyGraph;
  negative: string;
  seed: number;
  steps: number;
  width: number;
  height: number;
}

function cloneGraph(graph: ComfyGraph): ComfyGraph {
  return JSON.parse(JSON.stringify(graph)) as ComfyGraph;
}

function idsByClass(graph: ComfyGraph, classType: string): string[] {
  return Object.entries(graph).filter(([, node]) => node.class_type === classType).map(([id]) => id);
}

function linkId(value: unknown): string | null {
  if (Array.isArray(value) && value.length >= 1 && value[0] != null) return String(value[0]);
  return null;
}

function writePositive(node: ComfyNode, text: string) {
  if (node.class_type === 'TextEncodeQwenImage21') node.inputs.prompt = text;
  else node.inputs.text = text;
}

function writeNegative(node: ComfyNode, text: string) {
  if (node.class_type === 'TextEncodeQwenImage21') node.inputs.negative_prompt = text;
  else node.inputs.text = text;
}

function readNegative(node: ComfyNode | undefined): string {
  if (!node) return '';
  if (node.class_type === 'TextEncodeQwenImage21') return String(node.inputs.negative_prompt || '');
  return String(node.inputs.text || '');
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}

/** Empty means 0.85. The pasted edit graph decides whether this number is applied. */
export function resolveDenoise(value: unknown): number {
  const raw = value == null ? '' : String(value).trim();
  if (raw === '') return 0.85;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error('重绘强度要写在 0 和 1 之间。空着就是 0.85');
  }
  return Math.round(n * 100) / 100;
}

export function comfyStrengthHint(value: number): string {
  if (value <= 0) return '几乎不改';
  if (value < 0.55) return '小改 · 人尽量不动';
  if (value < 0.75) return '局部 · 领口、光线';
  if (value < 0.92) return '换衣服、换场景';
  return '换姿态、换人';
}

function applyCommon(graph: ComfyGraph, opts: {
  positive: string;
  negative?: string | null;
  seed?: number;
  steps?: number;
}): { seed: number; steps: number; negative: string } {
  const positive = opts.positive.trim();
  if (!positive) throw new Error('正向提示词必填');

  const samplers = idsByClass(graph, 'KSampler');
  if (samplers.length === 0) throw new Error('工作流里没有 KSampler');

  let seed = opts.seed ?? randomSeed();
  let steps = 20;
  let negative = '';
  for (const id of samplers) {
    const node = graph[id];
    node.inputs.seed = seed;
    seed = Number(node.inputs.seed) || 0;
    if (opts.steps != null && opts.steps > 0) node.inputs.steps = opts.steps;
    steps = Number(node.inputs.steps) || steps;

    const pos = linkId(node.inputs.positive);
    const neg = linkId(node.inputs.negative);
    if (!pos || !graph[pos]) throw new Error('工作流的正向条件没有接到采样器');
    writePositive(graph[pos], positive);
    if (neg && graph[neg] && opts.negative && opts.negative.trim()) {
      writeNegative(graph[neg], opts.negative.trim());
    }
    if (neg && graph[neg]) negative = readNegative(graph[neg]);
  }
  return { seed, steps, negative: negative || DEFAULT_NEGATIVE };
}

function applyLatentSize(graph: ComfyGraph, width: number, height: number, batch: number) {
  const latents = [
    ...idsByClass(graph, 'EmptySD3LatentImage'),
    ...idsByClass(graph, 'EmptyLatentImage'),
  ];
  if (latents.length === 0) throw new Error('生图工作流里没有空 Latent');
  for (const id of latents) {
    graph[id].inputs.width = width;
    graph[id].inputs.height = height;
    graph[id].inputs.batch_size = batch;
  }
}

export function prepareGenerateWorkflow(opts: {
  graph: ComfyGraph;
  positive: string;
  negative?: string | null;
  width: number;
  height: number;
  batch: number;
  seed?: number;
  steps?: number;
}): PreparedWorkflow {
  const graph = cloneGraph(opts.graph);
  const common = applyCommon(graph, opts);
  applyLatentSize(graph, opts.width, opts.height, opts.batch);
  return { graph, ...common, width: opts.width, height: opts.height };
}

export function prepareEditWorkflow(opts: {
  graph: ComfyGraph;
  positive: string;
  negative?: string | null;
  imageName: string;
  resolution?: number;
  seed?: number;
  steps?: number;
  denoise?: number;
}): PreparedWorkflow {
  const graph = cloneGraph(opts.graph);
  const common = applyCommon(graph, opts);
  const loaders = idsByClass(graph, 'LoadImage');
  if (loaders.length === 0) throw new Error('改图工作流里没有加载图像');
  for (const id of loaders) graph[id].inputs.image = opts.imageName;

  const encoders = idsByClass(graph, 'TextEncodeQwenImage21');
  if (encoders.length > 0) {
    for (const id of encoders) {
      graph[id].inputs.prompt = opts.positive.trim();
      if (opts.resolution) graph[id].inputs.resolution = opts.resolution;
      if (opts.negative && opts.negative.trim()) graph[id].inputs.negative_prompt = opts.negative.trim();
    }
    const side = opts.resolution || 0;
    return { graph, ...common, width: side, height: side };
  }

  if (opts.denoise != null) {
    for (const id of idsByClass(graph, 'KSampler')) graph[id].inputs.denoise = opts.denoise;
  }
  return { graph, ...common, width: 0, height: 0 };
}
