// The app starts dark. Public pages follow the device by default. Explicit
// preferences are stored in this browser and applied before paint in index.html.
// The landing page keeps its own appearance.

export type Theme = 'dark' | 'light' | 'system';
export type Density = 'comfortable' | 'compact';
/** "system" follows the device's reduce motion setting. */
export type Motion = 'system' | 'reduce' | 'full';
const KEY = 'moomu.theme';
const media = () => matchMedia('(prefers-color-scheme: light)');
const motionMedia = () => matchMedia('(prefers-reduced-motion: reduce)');

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* private window: still applies for this visit */ }
}

export function getTheme(): Theme {
  return chosen() ?? (area === 'app' ? 'dark' : 'system');
}

/** Which part of Moomu is on screen; it decides the theme when none was chosen.
 * Every area but the landing page wears the dashboard's neutral greys. */
export type Area = 'app' | 'site' | 'tip' | 'landing';
// index.html works out the area before the page paints and leaves it here.
const first = document.documentElement.dataset.area;
let area: Area = first === 'site' || first === 'tip' || first === 'landing' ? first : 'app';

/** The theme chosen in Settings, or null when none was. */
function chosen(): Theme | null {
  const t = read(KEY);
  return t === 'light' || t === 'system' || t === 'dark' ? t : null;
}

function apply() {
  const t = chosen();
  // The app starts dark. An explicit choice always wins.
  const light = t ? t === 'light' || (t === 'system' && media().matches) : area !== 'app' && area !== 'landing' && media().matches;
  if (light) document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  const bar = area === 'landing' ? '#0a0a0a' : light ? '#ffffff' : area === 'app' ? '#0e0f11' : '#141516';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bar);
}

/** Called as the page changes between the dashboard, the website and the landing page. */
export function setArea(a: Area) {
  document.documentElement.dataset.area = a;
  if (a === area) return;
  area = a;
  apply();
}

export function setTheme(t: Theme) {
  write(KEY, t);
  apply();
}

export const getDensity = (): Density => (read('moomu.density') === 'compact' ? 'compact' : 'comfortable');
export function setDensity(d: Density) {
  write('moomu.density', d);
  if (d === 'compact') document.documentElement.dataset.density = 'compact';
  else delete document.documentElement.dataset.density;
}

export function getMotion(): Motion {
  const m = read('moomu.motion');
  return m === 'reduce' || m === 'full' ? m : 'system';
}
function applyMotion(m: Motion) {
  if (m === 'reduce' || (m === 'system' && motionMedia().matches)) document.documentElement.dataset.motion = 'reduce';
  else delete document.documentElement.dataset.motion;
}
export function setMotion(m: Motion) {
  write('moomu.motion', m);
  applyMotion(m);
}

/** Keep "System" in step with the device, and set the browser's bar color. */
export function watchTheme() {
  apply();
  applyMotion(getMotion());
  media().addEventListener('change', () => {
    const t = chosen();
    if (t === null || t === 'system') apply();
  });
  motionMedia().addEventListener('change', () => applyMotion(getMotion()));
}
