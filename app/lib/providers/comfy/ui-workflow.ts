import { parseComfyApiGraph, type ComfyGraph, type ComfyNode } from './workflow';

const PRIMITIVE_WIDGETS = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO']);
const SKIP_TYPES = new Set(['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode']);

type WidgetSpec = { widget: boolean; controlAfter: boolean };

type NodeSpec = {
  input?: Record<string, Record<string, unknown>>;
  input_order?: Record<string, string[]>;
};

type CanvasNode = {
  id: number;
  type: string;
  mode?: number;
  widgets_values?: unknown;
  inputs?: Array<{ name?: string; link?: number | null }>;
};

type CanvasLink = [number, number, number, number, number, string];

function widgetSpec(conf: unknown): WidgetSpec {
  if (!Array.isArray(conf) || conf.length === 0) return { widget: false, controlAfter: false };
  const first = conf[0];
  const opts = conf[1];
  const controlAfter = !!(opts && typeof opts === 'object' && (opts as { control_after_generate?: boolean }).control_after_generate);
  if (Array.isArray(first)) return { widget: true, controlAfter };
  if (typeof first === 'string' && PRIMITIVE_WIDGETS.has(first)) return { widget: true, controlAfter };
  return { widget: false, controlAfter: false };
}

function widgetOrder(spec: NodeSpec): Array<{ name: string; controlAfter: boolean }> {
  const order: Array<{ name: string; controlAfter: boolean }> = [];
  const groups = spec.input || {};
  for (const section of ['required', 'optional']) {
    for (const name of spec.input_order?.[section] || []) {
      const meta = widgetSpec(groups[section]?.[name]);
      if (meta.widget) order.push({ name, controlAfter: meta.controlAfter });
    }
  }
  return order;
}

function asCanvas(data: unknown): { nodes: CanvasNode[]; links: CanvasLink[] } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const obj = data as { nodes?: unknown; links?: unknown };
  if (!Array.isArray(obj.nodes)) return null;
  return { nodes: obj.nodes as CanvasNode[], links: Array.isArray(obj.links) ? obj.links as CanvasLink[] : [] };
}

/** Turn a ComfyUI canvas save into the API prompt object. API JSON is returned as-is. */
export function canvasToApiGraph(data: unknown, objectInfo: Record<string, NodeSpec> = {}): ComfyGraph {
  const canvas = asCanvas(data);
  if (!canvas) return parseComfyApiGraph(JSON.stringify(data));

  const nodes = new Map(canvas.nodes.map((node) => [node.id, node]));
  const links = new Map(canvas.links.map((link) => [link[0], link]));

  function resolve(originId: number, originSlot: number, seen: number[] = []): unknown {
    if (seen.includes(originId)) throw new Error('工作流里的连线绕成了环');
    const node = nodes.get(originId);
    if (!node) throw new Error(`连线指向不存在的节点 ${originId}`);
    if (node.type === 'Reroute') {
      const src = (node.inputs || []).find((input) => input.link != null);
      const link = src?.link != null ? links.get(src.link) : undefined;
      if (!link) throw new Error('Reroute 没有输入');
      return resolve(link[1], link[2], [...seen, originId]);
    }
    if (node.type === 'PrimitiveNode') {
      const values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
      return values[0];
    }
    return [String(originId), originSlot];
  }

  const prompt: ComfyGraph = {};
  for (const node of canvas.nodes) {
    if (node.mode === 2 || SKIP_TYPES.has(node.type)) continue;
    const spec = objectInfo[node.type];
    if (!spec) throw new Error(`这台 ComfyUI 没有节点 ${node.type} 的说明，导入不了`);
    const inputs: Record<string, unknown> = {};
    for (const input of node.inputs || []) {
      if (!input.name || input.link == null) continue;
      const link = links.get(input.link);
      if (!link) continue;
      inputs[input.name] = resolve(link[1], link[2]);
    }
    const values = Array.isArray(node.widgets_values) ? [...node.widgets_values] : [];
    let index = 0;
    for (const widget of widgetOrder(spec)) {
      if (widget.name in inputs) continue;
      if (index >= values.length) break;
      inputs[widget.name] = values[index];
      index += 1;
      if (widget.controlAfter) index += 1;
    }
    prompt[String(node.id)] = { class_type: node.type, inputs } as ComfyNode;
  }
  if (Object.keys(prompt).length === 0) throw new Error('这份画布里没有可执行的节点');
  return prompt;
}

export function suggestWorkflowCaps(graph: ComfyGraph): Array<'image.generate' | 'image.edit'> {
  const types = new Set(Object.values(graph).map((node) => node.class_type));
  const caps: Array<'image.generate' | 'image.edit'> = [];
  if (types.has('EmptyLatentImage') || types.has('EmptySD3LatentImage')) caps.push('image.generate');
  if (types.has('LoadImage') || types.has('TextEncodeQwenImage21')) caps.push('image.edit');
  if (caps.length === 0) return ['image.generate', 'image.edit'];
  return caps;
}
