/** Breeze drops text on long inputs and stops at about 60 seconds, so nothing longer than this goes out in one request. */
export const MAX_SEGMENT = 160;
export const NARRATOR = '旁白';

export interface Unit {
  text: string;
  /** Spoken line inside quotation marks. */
  quote: boolean;
  para: number;
}

export interface Label {
  who: string;
  tone: string;
  pause: number;
}

export interface Segment extends Label {
  text: string;
  quote: boolean;
}

const END = /[。！？!?…；;]/;
const CLOSER = /[”"」』）)\]】’]/;
const QUOTED = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/g;
const SPEAKABLE = /[\p{L}\p{N}]/u;

/** Removes markdown but keeps line breaks, which the splitter reads as paragraphs. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/[#*_>~]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .trim();
}

function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const dot = text[i] === '.' && (i + 1 === text.length || /\s/.test(text[i + 1]));
    if (!END.test(text[i]) && !dot) continue;
    while (i + 1 < text.length && (END.test(text[i + 1]) || CLOSER.test(text[i + 1]))) i++;
    out.push(text.slice(start, i + 1));
    start = i + 1;
  }
  if (start < text.length) out.push(text.slice(start));
  return out.flatMap(splitLong);
}

function splitLong(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > MAX_SEGMENT) {
    const head = rest.slice(0, MAX_SEGMENT);
    const at = Math.max(...['，', ',', '、', '：', ' '].map((c) => head.lastIndexOf(c)));
    const cut = at > MAX_SEGMENT / 3 ? at + 1 : MAX_SEGMENT;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out;
}

/** Quotation marks also wrap names and terms. A spoken line ends in punctuation, follows a colon or comma, or stands alone. */
function isSpoken(quoted: string, before: string, para: string): boolean {
  const inner = quoted.slice(1, -1).trim();
  return /[。！？!?…，,~～—.]$/.test(inner) || /[：:，,]\s*$/.test(before) || quoted === para;
}

export function splitUnits(text: string): Unit[] {
  const units: Unit[] = [];
  text.split('\n').map((p) => p.trim()).filter(Boolean).forEach((para, index) => {
    const push = (part: string, quote: boolean) => {
      for (const s of splitSentences(part)) {
        const t = s.trim();
        if (SPEAKABLE.test(t)) units.push({ text: t, quote, para: index });
      }
    };
    let from = 0;
    for (const m of para.matchAll(QUOTED)) {
      if (!isSpoken(m[0], para.slice(0, m.index), para)) continue;
      push(para.slice(from, m.index), false);
      push(m[0], true);
      from = m.index + m[0].length;
    }
    push(para.slice(from), false);
  });
  return units;
}

/** Used whenever the director is off, slow, or returns something unusable. */
export function defaultLabels(units: Unit[], speaker: string, narrator = NARRATOR): Label[] {
  return units.map((u, i) => ({
    who: u.quote ? speaker : narrator,
    tone: '',
    pause: units[i + 1] && units[i + 1].para !== u.para ? 0.5 : 0.2,
  }));
}

/** Neighbouring sentences with the same speaker and tone are read in one breath. */
export function mergeUnits(units: Unit[], labels: Label[]): Segment[] {
  const out: Array<Segment & { para: number }> = [];
  units.forEach((u, i) => {
    const label = labels[i];
    const last = out[out.length - 1];
    const limit = last && last.para === u.para ? MAX_SEGMENT : 100;
    if (last && last.quote === u.quote && last.who === label.who && last.tone === label.tone
      && last.text.length + u.text.length + 1 <= limit) {
      last.text += /[A-Za-z0-9.,!?]$/.test(last.text) ? ` ${u.text}` : u.text;
      last.pause = label.pause;
      last.para = u.para;
      return;
    }
    out.push({ ...label, text: u.text, quote: u.quote, para: u.para });
  });
  return out.map(({ para: _para, ...segment }) => segment);
}
