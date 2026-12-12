// Reading StreamElements widgets out of what someone drops in: a zip (zips
// inside zips too) or the loose files. A widget has up to five parts, the
// boxes StreamElements' own editor has: HTML, CSS, JS, Fields and Data.
import { type Code, MAX_CODE_BYTES, readFields } from './model';

export type Part = 'html' | 'css' | 'js' | 'fields' | 'data';
export type Parts = Record<Part, string>;
export interface Found { name: string; parts: Parts }

const READABLE = /\.(txt|html?|css|js|json)$/i;
const BIGGEST_FILE = 2_000_000;
const ZIP_END = 0x06054b50;
const ZIP_ENTRY = 0x02014b50;

async function deflated(bytes: Uint8Array) {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** The readable files inside a zip, with their paths. */
async function zipFiles(buffer: ArrayBuffer, under: string, depth: number): Promise<{ path: string; bytes: Uint8Array }[]> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  // The directory at the end says where each file is.
  let tail = -1;
  for (let i = bytes.length - 22, stop = Math.max(0, bytes.length - 65_557); i >= stop; i--) {
    if (view.getUint32(i, true) === ZIP_END) { tail = i; break; }
  }
  if (tail < 0) throw new Error('That file isn’t a zip.');
  const entries = view.getUint16(tail + 10, true);
  let at = view.getUint32(tail + 16, true);
  const text = new TextDecoder();
  const files: { path: string; bytes: Uint8Array }[] = [];

  for (let n = 0; n < entries && at + 46 <= bytes.length && view.getUint32(at, true) === ZIP_ENTRY; n++) {
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const header = view.getUint32(at + 42, true);
    const path = text.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);

    const isZip = /\.zip$/i.test(path);
    const hidden = /(^|\/)(__MACOSX|\.)/.test(path);
    if (path.endsWith('/') || hidden || !(READABLE.test(path) || isZip) || header + 30 > bytes.length) continue;
    const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
    const raw = bytes.subarray(start, start + packed);
    let plain: Uint8Array | null = null;
    try {
      plain = method === 0 ? raw : method === 8 ? await deflated(raw) : null;
    } catch {
      plain = null;
    }
    if (!plain || plain.length > BIGGEST_FILE * (isZip ? 4 : 1)) continue;
    if (isZip && depth < 2) {
      const inner = await zipFiles(plain.slice().buffer as ArrayBuffer, `${under}${path.replace(/\.zip$/i, '')}/`, depth + 1).catch(() => []);
      files.push(...inner);
    } else if (!isZip) {
      files.push({ path: under + path, bytes: plain });
    }
  }
  return files;
}

/** Every readable file in what was dropped or picked, zips opened. */
export async function readDrop(list: File[]) {
  const text = new TextDecoder();
  const out: { path: string; text: string }[] = [];
  for (const file of list) {
    if (/\.zip$/i.test(file.name)) {
      const inside = await zipFiles(await file.arrayBuffer(), file.name.replace(/\.zip$/i, '') + '/', 0);
      for (const f of inside) out.push({ path: f.path, text: text.decode(f.bytes) });
    } else if (READABLE.test(file.name) && file.size <= BIGGEST_FILE) {
      out.push({ path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, text: await file.text() });
    }
  }
  return out;
}

/** Which part a file is, by its name first (fields.json, 2-CSS.txt), then by what's in it. */
function partFor(path: string, text: string): Part | null {
  const file = path.split('/').pop()!.toLowerCase();
  if (/readme|licen[cs]e|changelog|preview|demo/.test(file)) return null;
  const ext = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1) : '';
  const words = new Set(file.replace(/\.[^.]+$/, '').split(/[^a-z0-9]+/).filter(Boolean));
  if ([...words].some((w) => w.startsWith('field'))) return 'fields';
  if (words.has('data')) return 'data';
  if (words.has('html') || ext === 'html' || ext === 'htm') return 'html';
  if (words.has('css') || ext === 'css') return 'css';
  if (words.has('js') || words.has('javascript') || words.has('script') || ext === 'js') return 'js';
  if (ext !== 'json') return null;
  try {
    const all = Object.values(JSON.parse(text) as Record<string, unknown>);
    // Fields are objects that each say their type; anything else is saved values.
    return all.length > 0 && all.every((v) => typeof v === 'object' && v !== null && 'type' in v) ? 'fields' : 'data';
  } catch {
    return null;
  }
}

const tidy = (s: string) => s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The widgets in a set of files: a folder counts when it has JS, or HTML with fields. */
export function widgetsIn(files: { path: string; text: string }[]): Found[] {
  const folders = new Map<string, Parts>();
  for (const f of files) {
    const part = partFor(f.path, f.text);
    if (!part) continue;
    const folder = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    const parts = folders.get(folder) ?? { html: '', css: '', js: '', fields: '', data: '' };
    if (!parts[part]) parts[part] = f.text;
    folders.set(folder, parts);
  }
  const found: Found[] = [];
  for (const [folder, parts] of folders) {
    if (!parts.js && !(parts.html && parts.fields)) continue;
    const names = folder.split('/').filter(Boolean);
    let name = names.pop() ?? '';
    // A folder called "widget" takes the name of the one around it.
    if (/^(widgets?|code|files|src|se|streamelements)$/i.test(name) && names.length) name = names.pop()!;
    found.push({ name: tidy(name) || 'Imported widget', parts });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** What's wrong with a widget, in words; null when it can come in. */
export function problemWith(parts: Parts): string | null {
  if (!parts.html.trim() && !parts.js.trim()) return 'It has no HTML or JS.';
  const fields = readFields(parts.fields);
  if (fields.error) return fields.error;
  if (parts.data.trim()) {
    try {
      const d = JSON.parse(parts.data);
      if (!d || typeof d !== 'object' || Array.isArray(d)) return 'Its data should be one JSON object.';
    } catch (x) {
      return `Its data isn't valid JSON: ${(x as Error).message}`;
    }
  }
  const size = new Blob(Object.values(parts)).size;
  if (size > MAX_CODE_BYTES) return `It's ${Math.round(size / 1000)} KB, and ${MAX_CODE_BYTES / 1000} KB is the most.`;
  return null;
}

/** The widget as moomu code. Saved values from Data sit over the fields' defaults. */
export function asCode(found: Found, alerts: boolean): Code {
  let values: Record<string, unknown> = {};
  try {
    if (found.parts.data.trim()) values = JSON.parse(found.parts.data);
  } catch {
    values = {};
  }
  const { html, css, js, fields } = found.parts;
  return { name: found.name.slice(0, 40), html, css, js, fields, values, alerts };
}
