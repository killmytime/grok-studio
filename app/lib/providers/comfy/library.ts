import { listWorkflowFilenames, readNodeInfo, readUserdataFile } from './client';
import { canvasToApiGraph, suggestWorkflowCaps } from './ui-workflow';
import type { ComfyWorkflowRecord } from '../../vendors';

export interface RemoteComfyWorkflow {
  filename: string;
  name: string;
  capabilities: Array<'image.generate' | 'image.edit'>;
  graph_json: string;
  error?: string;
}

function workflowName(filename: string): string {
  return filename.replace(/\.json$/i, '').trim();
}

function classTypes(data: unknown): string[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const nodes = (data as { nodes?: Array<{ type?: string; mode?: number }> }).nodes;
  if (!Array.isArray(nodes)) return [];
  return [...new Set(nodes.filter((node) => node.mode !== 2 && node.type).map((node) => String(node.type)))];
}

async function objectInfoFor(baseUrl: string, apiKey: string, cookie: string, types: string[]): Promise<Record<string, any>> {
  const info: Record<string, any> = {};
  await Promise.all(types.filter((type) => !['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode'].includes(type)).map(async (type) => {
    info[type] = await readNodeInfo(baseUrl, apiKey, cookie, type);
  }));
  return info;
}

/** Read the workflows saved inside ComfyUI and turn each canvas file into an API graph. */
export async function readComfyLibrary(baseUrl: string, apiKey: string, cookie = ''): Promise<RemoteComfyWorkflow[]> {
  const filenames = await listWorkflowFilenames(baseUrl, apiKey, cookie);
  const rows: RemoteComfyWorkflow[] = [];
  for (const filename of filenames) {
    const name = workflowName(filename);
    try {
      const raw = await readUserdataFile(baseUrl, apiKey, cookie, `workflows/${filename}`);
      const info = await objectInfoFor(baseUrl, apiKey, cookie, classTypes(raw));
      const graph = canvasToApiGraph(raw, info);
      const capabilities = suggestWorkflowCaps(graph);
      rows.push({ filename, name, capabilities, graph_json: JSON.stringify(graph, null, 2) });
    } catch (e: any) {
      rows.push({
        filename,
        name,
        capabilities: [],
        graph_json: '',
        error: e?.message || '导入失败',
      });
    }
  }
  return rows;
}

export function mergeImportedWorkflows(
  current: ComfyWorkflowRecord[],
  remote: RemoteComfyWorkflow[],
  names: string[],
): { workflows: ComfyWorkflowRecord[]; imported: string[]; skipped: string[]; failed: Array<{ name: string; error: string }> } {
  const wanted = new Set(names);
  const workflows = current.map((row) => ({ ...row, capabilities: [...row.capabilities] }));
  const imported: string[] = [];
  const skipped: string[] = [];
  const failed: Array<{ name: string; error: string }> = [];
  for (const row of remote) {
    if (!wanted.has(row.name) && !wanted.has(row.filename)) continue;
    if (row.error || !row.graph_json) {
      failed.push({ name: row.name, error: row.error || '没有可用的 JSON' });
      continue;
    }
    if (workflows.some((item) => item.name === row.name)) {
      skipped.push(row.name);
      continue;
    }
    workflows.push({
      id: crypto.randomUUID(),
      name: row.name,
      graph_json: row.graph_json,
      capabilities: row.capabilities,
    });
    imported.push(row.name);
  }
  return { workflows, imported, skipped, failed };
}
