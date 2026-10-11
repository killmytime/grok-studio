import { NextResponse } from 'next/server';
import { canonicalIntegrationId } from '@/app/lib/integrations/catalog';
import { getVendor, upsertVendor } from '@/app/lib/vendors';
import { mergeImportedWorkflows, readComfyLibrary } from '@/app/lib/providers/comfy/library';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const vendor = body.vendor_id ? getVendor(String(body.vendor_id)) : undefined;
  if (!vendor) return NextResponse.json({ error: 'vendor not found' }, { status: 404 });
  if (canonicalIntegrationId(vendor.kind) !== 'comfyui') {
    return NextResponse.json({ error: '不是 ComfyUI 供应商' }, { status: 400 });
  }
  const baseUrl = String(body.base_url || vendor.base_url || '');
  let apiKey = String(body.api_key || '');
  if (!apiKey || apiKey === '********') apiKey = vendor.api_key;
  const cookie = String(body.cookie || vendor.extra?.cookie || '');
  try {
    const remote = await readComfyLibrary(baseUrl, apiKey, cookie);
    const names = Array.isArray(body.names) ? body.names.map((name: unknown) => String(name)) : [];
    if (!names.length) {
      const have = new Set(vendor.workflows.map((row) => row.name));
      return NextResponse.json({
        workflows: remote.map((row) => ({
          filename: row.filename,
          name: row.name,
          capabilities: row.capabilities,
          imported: have.has(row.name),
          error: row.error || '',
        })),
      });
    }
    const merged = mergeImportedWorkflows(vendor.workflows, remote, names);
    if (merged.imported.length) {
      upsertVendor({
        id: vendor.id,
        kind: vendor.kind,
        label: vendor.label,
        base_url: vendor.base_url,
        api_key: vendor.api_key,
        extra: vendor.extra,
        models: vendor.models.map((row) => ({
          model: row.model,
          capabilities: row.capabilities,
          extra: row.extra || undefined,
        })),
        workflows: merged.workflows,
      });
    }
    return NextResponse.json(merged);
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || '读取 ComfyUI 工作流失败' }, { status: e?.status || 502 });
  }
}
