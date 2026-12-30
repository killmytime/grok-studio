export type Capability = 'chat' | 'image.generate' | 'image.edit' | 'speech';

/** `reference`: reads in the voice of a recording sent along. `design`: makes a voice from a description. */
export type SpeechTrait = 'reference' | 'design';

export interface IntegrationField {
  key: string;
  label: string;
  hint?: string;
  kind?: 'url' | 'password' | 'text';
  placeholder?: string;
  /** Hidden until the vendor card's advanced section is opened. */
  advanced?: boolean;
}

export interface IntegrationManifest {
  id: string;
  aliases?: string[];
  label: string;
  shortLabel: string;
  capabilities: Capability[];
  speechTraits?: SpeechTrait[];
  requiresApiKey: boolean;
  defaultModels: Partial<Record<Capability, string>>;
  extraFields?: IntegrationField[];
  /** Models besides the one-per-capability defaults. */
  extraModels?: Array<{ model: string; capabilities: Capability[] }>;
  notes?: string;
}

export interface ActiveSlot {
  integration: string;
  label: string;
  model: string;
  capabilities: Capability[];
}

export interface ActiveBackends {
  chat: ActiveSlot;
  generate: ActiveSlot & { supportsEdit: boolean };
  edit: ActiveSlot & { available: boolean; reason?: string; comfyRedraw?: boolean };
  speech: ActiveSlot & { available: boolean; reason?: string };
}

/** Grok is the baseline. Additional integrations plug in by declaring capabilities. */
export const INTEGRATIONS: IntegrationManifest[] = [
  {
    id: 'grok',
    label: 'Grok',
    shortLabel: 'Grok',
    capabilities: ['chat', 'image.generate', 'image.edit'],
    requiresApiKey: true,
    defaultModels: {
      chat: 'grok-latest',
      'image.generate': 'grok-imagine-image-2.0',
      'image.edit': 'grok-imagine-image-2.0',
    },
    notes: '基本盘：聊天、生图、改图。',
  },
  {
    id: 'ollama',
    label: 'Ollama',
    shortLabel: 'Ollama',
    capabilities: ['chat'],
    requiresApiKey: false,
    defaultModels: { chat: 'llama3.2' },
    extraFields: [
      { key: 'chat_base_url', label: 'Ollama URL', hint: '如 http://127.0.0.1:11434/v1', kind: 'url', placeholder: 'http://127.0.0.1:11434/v1' },
    ],
    notes: '仅聊天。不需要 API Key。',
  },
  {
    id: 'imagen',
    aliases: ['jetson'],
    label: 'Imagen (Z-Image-Turbo)',
    shortLabel: 'Imagen',
    capabilities: ['image.generate'],
    requiresApiKey: false,
    defaultModels: { 'image.generate': 'sd-cpp-local' },
    extraFields: [
      { key: 'jetson_gateway_url', label: 'Imagen URL', hint: 'https://imagen-ai.<微服>.heiyu.space', kind: 'url', placeholder: 'https://imagen-ai.xxx.heiyu.space' },
      { key: 'jetson_api_key', label: 'API Key', hint: '通常不需要', kind: 'password' },
      { key: 'jetson_steps', label: 'Steps (0–9)', hint: '空=后端默认 7，推荐 9', placeholder: '9' },
      { key: 'jetson_seed', label: 'Seed', hint: '空=随机', placeholder: '可选' },
    ],
    notes: '只支持文生图，不能改图。改图仍走 Grok。',
  },
  {
    id: 'comfyui',
    aliases: ['comfy', 'qwen-image', 'anima'],
    label: 'ComfyUI',
    shortLabel: 'ComfyUI',
    capabilities: ['image.generate', 'image.edit'],
    requiresApiKey: false,
    defaultModels: {},
    extraFields: [
      { key: 'seed', label: 'Seed', hint: '空=每次随机。填了就盖过工作流里的种子', placeholder: '可选', advanced: true },
      { key: 'steps', label: 'Steps', hint: '空着就用工作流里的步数', placeholder: '可选', advanced: true },
      { key: 'denoise', label: '重绘', hint: '只作用于没有参考图节点的改图工作流。空着按 0.85', placeholder: '0.85', advanced: true },
      { key: 'cookie', label: 'Cookie', hint: '需要校验时再填，直连留空', kind: 'password', placeholder: 'Name=value', advanced: true },
    ],
    notes: '工作流按名字管理，每套可勾选生图、改图或两者。再到「当前使用」里各引用一套。',
  },
  {
    id: 'qwen3tts',
    aliases: ['tts', 'qwen3-tts'],
    label: 'Qwen3TTS',
    shortLabel: 'TTS',
    capabilities: ['speech'],
    requiresApiKey: false,
    defaultModels: {},
    extraFields: [
      { key: 'language', label: '语言', hint: '如 Chinese；空则服务默认 Auto', placeholder: 'Chinese' },
      { key: 'instruct', label: '语气指令', hint: '覆盖音色默认 instruct', placeholder: '请用温和、清晰的语气朗读。' },
      { key: 'seed', label: 'Seed', hint: '固定可复现；空则随机', placeholder: '可选' },
    ],
    notes: 'OpenAI 兼容 TTS。CustomVoice 有 vivian 等音色；clone 镜像只有 dynamic，必须先上传参考音频生成 pt。',
  },
  {
    id: 'breezetts',
    aliases: ['breeze', 'breeze-tts', 'breeze-tts-2'],
    label: 'Breeze TTS',
    shortLabel: 'Breeze',
    capabilities: ['speech'],
    speechTraits: ['reference', 'design'],
    requiresApiKey: false,
    defaultModels: { speech: 'zh_female' },
    extraFields: [
      { key: 'instruct', label: '语气指令', hint: '自动接在所选音色的描述后面；空则按音色默认语气', placeholder: '温柔平静，像睡前聊天。' },
      { key: 'seed', label: 'Seed', hint: '固定可复现；空则随机', placeholder: '可选' },
    ],
    notes: 'Breeze TTS 2 自带 zh_female、zh_male 等音色，拉取后直接选用，不需要参考音频。',
  },
];

export function getIntegration(id: string | undefined | null): IntegrationManifest {
  const key = (id || 'grok').toLowerCase().trim();
  return INTEGRATIONS.find((i) => i.id === key || i.aliases?.includes(key)) || INTEGRATIONS[0];
}

export function canonicalIntegrationId(id: string | undefined | null): string {
  return getIntegration(id).id;
}

export function hasCapability(id: string | undefined | null, cap: Capability): boolean {
  return getIntegration(id).capabilities.includes(cap);
}

export function hasSpeechTrait(id: string | undefined | null, trait: SpeechTrait): boolean {
  return !!getIntegration(id).speechTraits?.includes(trait);
}

export function integrationsFor(cap: Capability): IntegrationManifest[] {
  return INTEGRATIONS.filter((i) => i.capabilities.includes(cap));
}

export type SettingsLike = {
  chat_provider?: string;
  chat_model?: string;
  image_generate_provider?: string;
  image_generate_model?: string;
  image_model?: string;
  image_edit_provider?: string;
  image_edit_model?: string;
  speech_provider?: string;
  speech_model?: string;
  active?: ActiveBackends;
};

export function describeFromSettings(s: SettingsLike): ActiveBackends {
  const chatI = getIntegration(s.chat_provider || 'grok');
  const genI = getIntegration(s.image_generate_provider || 'grok');
  const editI = getIntegration(s.image_edit_provider || 'grok');
  const chatModel = s.chat_model || chatI.defaultModels.chat || '';
  const genModel = s.image_generate_model || genI.defaultModels['image.generate'] || s.image_model || '';
  const editModel = s.image_edit_model || editI.defaultModels['image.edit'] || s.image_model || '';
  const editOk = hasCapability(editI.id, 'image.edit');
  const speechI = getIntegration(s.speech_provider || '');
  const speechModel = s.speech_model || speechI.defaultModels.speech || '';
  const speechOk = hasCapability(speechI.id, 'speech');
  return {
    chat: { integration: chatI.id, label: chatI.label, model: chatModel, capabilities: [...chatI.capabilities] },
    generate: {
      integration: genI.id,
      label: genI.label,
      model: genModel,
      capabilities: [...genI.capabilities],
      supportsEdit: hasCapability(genI.id, 'image.edit'),
    },
    edit: {
      integration: editI.id,
      label: editI.label,
      model: editModel,
      capabilities: [...editI.capabilities],
      available: editOk,
      reason: editOk ? undefined : `${editI.label} 不支持改图`,
      comfyRedraw: false,
    },
    speech: {
      integration: speechOk ? speechI.id : '',
      label: speechOk ? speechI.label : '未配置',
      model: speechOk ? speechModel : '',
      capabilities: speechOk ? [...speechI.capabilities] : [],
      available: speechOk,
      reason: speechOk ? undefined : '未绑定朗读供应商',
    },
  };
}
