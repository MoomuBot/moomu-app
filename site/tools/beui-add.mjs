// Copies beUI components into site/src the way `npx shadcn add @beui/<slug>`
// would: the component's files plus every file they import through `@/` or a
// relative path. beUI (https://github.com/starc007/ui-components, MIT) is
// copy-paste source with no runtime package, so the copies live in this repo.
//
//   node site/tools/beui-add.mjs <path to a beUI checkout> <file> [<file> ...]
//   e.g. components/motion/button/base.tsx lib/ease.ts
//
// Files that already exist are left alone, so local edits survive.
import { existsSync, mkdirSync, readFileSync, copyFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const [beui, ...files] = process.argv.slice(2);
if (!beui || !files.length) {
  console.error('usage: node site/tools/beui-add.mjs <beui checkout> <file>...');
  process.exit(1);
}
const out = resolve(dirname(new URL(import.meta.url).pathname), '../src');
const seen = new Set();
const packages = new Set();
const EXT = ['', '.tsx', '.ts', '/index.tsx', '/index.ts'];

function find(base) {
  for (const e of EXT) if (existsSync(join(beui, base + e)) && !base.endsWith('/') ) {
    const p = base + e;
    try { readFileSync(join(beui, p)); return p; } catch { /* a folder */ }
  }
  return null;
}

function add(rel) {
  if (seen.has(rel)) return;
  seen.add(rel);
  const src = join(beui, rel);
  const dst = join(out, rel);
  const text = readFileSync(src, 'utf8');
  if (!existsSync(dst)) {
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    console.log('added', rel);
  }
  for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
    const spec = m[1];
    if (spec.startsWith('@/')) {
      const f = find(spec.slice(2));
      if (f) add(f); else console.warn('missing', spec, 'from', rel);
    } else if (spec.startsWith('.')) {
      const f = find(relative(beui, resolve(dirname(src), spec)));
      if (f) add(f); else console.warn('missing', spec, 'from', rel);
    } else {
      packages.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
    }
  }
}

for (const f of files) add(f);
console.log('packages:', [...packages].sort().join(' '));
