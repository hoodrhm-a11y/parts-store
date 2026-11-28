import type { Env } from './types';

// Model names are settings so they can be swapped without code changes.
const TEXT_MODEL = (env: Env) => env.AI_TEXT_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const VISION_MODEL = (env: Env) => env.AI_VISION_MODEL || '@cf/meta/llama-3.2-11b-vision-instruct';

export type Diagnosis = {
  summary: string;
  parts: { category: string; why: string; search: string }[];
  safety?: string;
  ask?: string;
};

export type LabelRead = {
  part_type?: string;
  brand?: string;
  part_number?: string;
  specs?: Record<string, string>;
  confidence?: 'high' | 'medium' | 'low';
};

/** Pulls the first JSON object out of a model reply (models sometimes add prose around it). */
export function extractJson<T>(text: string): T | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

const replyText = (r: unknown): string => {
  if (typeof r === 'string') return r;
  const o = r as { response?: unknown };
  if (typeof o?.response === 'string') return o.response;
  if (o?.response && typeof o.response === 'object') return JSON.stringify(o.response);
  return JSON.stringify(r ?? '');
};

export async function diagnose(env: Env, problem: string, model: string, categories: string[]): Promise<Diagnosis | null> {
  if (env.AI_MOCK === 'true') return mockDiagnosis(problem, categories);
  const system = [
    'You are a parts expert for a Canadian HVAC, appliance and auto parts store.',
    'The customer describes a problem. Suggest the 1-4 replacement parts most likely to fix it, most likely first.',
    `Use ONLY these part categories, spelled exactly: ${categories.join('; ')}.`,
    'If none fit, return an empty parts list and ask one short follow-up question in "ask".',
    'For gas appliances or high-voltage work, add a one-sentence safety note in "safety" (turn off power; gas work by a licensed technician).',
    'Reply with JSON only: {"summary": string, "parts": [{"category": string, "why": string (one sentence), "search": string (2-5 words to search the catalog, include HP/uF/voltage if known)}], "safety": string, "ask": string}',
  ].join('\n');
  const user = `Problem: ${problem}\nEquipment model number (may be empty): ${model}`;
  const res = await env.AI.run(TEXT_MODEL(env) as any, {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    max_tokens: 600,
    temperature: 0.2,
  } as any);
  const out = extractJson<Diagnosis>(replyText(res));
  if (!out || !Array.isArray(out.parts)) return null;
  const allowed = new Set(categories.map((c) => c.toLowerCase()));
  out.parts = out.parts
    .filter((p) => p && typeof p.category === 'string' && allowed.has(p.category.toLowerCase()))
    .slice(0, 4)
    .map((p) => ({ category: p.category, why: String(p.why ?? '').slice(0, 240), search: String(p.search ?? p.category).slice(0, 80) }));
  return out;
}

export async function readLabel(env: Env, image: Uint8Array): Promise<LabelRead | null> {
  if (env.AI_MOCK === 'true') return { part_type: 'Run capacitor', brand: 'Titan Pro', part_number: 'TRCFD455', specs: { uF: '45+5', Voltage: '440/370V' }, confidence: 'high' };
  const prompt = [
    'This is a photo of the label or nameplate on an HVAC, appliance or auto part.',
    'Read it and reply with JSON only:',
    '{"part_type": string (e.g. "Run capacitor", "Condenser fan motor", "Contactor", "Water filter"),',
    ' "brand": string, "part_number": string (model/part number exactly as printed),',
    ' "specs": {"HP": "", "Voltage": "", "RPM": "", "uF": "", "Amps": ""} (only values you can read),',
    ' "confidence": "high" | "medium" | "low"}',
    'If you cannot read the label, use confidence "low" and leave fields empty. Never guess numbers.',
  ].join('\n');
  const input = { prompt, image: [...image], max_tokens: 400, temperature: 0 } as any;
  let res: unknown;
  try {
    res = await env.AI.run(VISION_MODEL(env) as any, input);
  } catch (e) {
    // Meta's vision model asks for a one-time licence acceptance on each account.
    if (String(e).toLowerCase().includes('agree')) {
      await env.AI.run(VISION_MODEL(env) as any, { prompt: 'agree' } as any);
      res = await env.AI.run(VISION_MODEL(env) as any, input);
    } else throw e;
  }
  const out = extractJson<LabelRead>(replyText(res));
  if (!out) return null;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(out.specs ?? {})) if (v && String(v).trim()) clean[k] = String(v).trim().slice(0, 40);
  return { ...out, specs: clean };
}

/** Turns what the label reader found into a catalog search. */
export function labelQuery(l: LabelRead): string {
  if (l.part_number && l.part_number.trim().length >= 3) return l.part_number.trim();
  const s = l.specs ?? {};
  return [s.uF ? `${s.uF} capacitor` : '', s.HP ? `${s.HP} hp` : '', l.part_type ?? ''].filter(Boolean).join(' ').trim();
}

// Canned answers for local development without a Cloudflare AI connection.
function mockDiagnosis(problem: string, categories: string[]): Diagnosis {
  const p = problem.toLowerCase();
  const pick = (c: string, why: string, search: string) => (categories.includes(c) ? [{ category: c, why, search }] : []);
  if (p.includes('fan') || p.includes('hum') || p.includes('ac')) {
    return {
      summary: 'An outdoor AC fan that hums but will not spin is most often a failed run capacitor, then the fan motor itself.',
      parts: [
        ...pick('Run capacitor', 'Capacitors fail most often and are cheap to replace first.', '45+5 capacitor'),
        ...pick('Condenser fan motor', 'If a new capacitor does not fix it, the motor bearings or windings have failed.', 'condenser fan motor'),
        ...pick('Contactor', 'Burnt contacts can stop both the fan and compressor.', 'contactor 30a'),
      ],
      safety: 'Turn off power at the disconnect and discharge the capacitor before touching anything.',
    };
  }
  if (p.includes('dryer')) {
    return { summary: 'A dryer that runs but does not heat usually has a failed thermal fuse or heating element.', parts: [...pick('Dryer thermal fuse', 'A blown fuse cuts heat and is the most common fix.', 'dryer thermal fuse'), ...pick('Dryer heating element', 'If the fuse is fine, the element is likely broken.', 'dryer heating element')] };
  }
  return { summary: 'We need a bit more detail.', parts: [], ask: 'What appliance is it, and what exactly happens when you turn it on?' };
}
