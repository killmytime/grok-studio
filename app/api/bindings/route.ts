import { NextResponse } from 'next/server';
import { canonicalIntegrationId, hasCapability, type Capability } from '@/app/lib/integrations/catalog';
import { getVendor, listBindings, setBinding } from '@/app/lib/vendors';

const CAPS: Capability[] = ['chat', 'image.generate', 'image.edit', 'speech'];

export async function GET() {
  return NextResponse.json({ bindings: listBindings() });
}

export async function POST(req: Request) {
  const body = await req.json();
  const capability = body.capability as Capability;
  if (!CAPS.includes(capability)) {
    return NextResponse.json({ error: 'unknown capability' }, { status: 400 });
  }
  const vendor = getVendor(body.vendor_id);
  if (!vendor) return NextResponse.json({ error: 'vendor not found' }, { status: 404 });
  if (!hasCapability(vendor.kind, capability)) {
    return NextResponse.json({ error: `${vendor.label} 不支持 ${capability}` }, { status: 400 });
  }
  const model = String(body.model || '');
  if (canonicalIntegrationId(vendor.kind) === 'comfyui') {
    const workflow = vendor.workflows.find((row) => row.name === model || row.id === model);
    if (!workflow) {
      return NextResponse.json({ error: '还没有这套工作流。先保存供应商，再选择' }, { status: 400 });
    }
    if (!workflow.capabilities.includes(capability as 'image.generate' | 'image.edit')) {
      const which = capability === 'image.edit' ? '改图' : '生图';
      return NextResponse.json({ error: `「${workflow.name}」没有勾选${which}` }, { status: 400 });
    }
  } else {
    const allowed = vendor.models.some((m) => m.model === model && m.capabilities.includes(capability));
    if (model && vendor.models.length && !allowed) {
      return NextResponse.json({ error: '该模型未声明此能力' }, { status: 400 });
    }
  }
  const binding = setBinding(capability, vendor.id, model);
  return NextResponse.json({ binding });
}
