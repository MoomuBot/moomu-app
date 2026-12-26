// The document restores this browser preference before the app starts (index.html).
export type InterfaceFont = 'jetbrains' | 'inter' | 'system';

export function currentFont(): InterfaceFont {
  const value = document.documentElement.dataset.font;
  return value === 'inter' || value === 'system' ? value : 'jetbrains';
}

export function applyFont(value: InterfaceFont) {
  document.documentElement.dataset.font = value;
  try {
    if (value === 'jetbrains') localStorage.removeItem('moomu.font.v1');
    else localStorage.setItem('moomu.font.v1', value);
  } catch { /* The selection still applies in this tab when storage is blocked. */ }
}

// Stripe's embedded controls have their own document and need an absolute font URL.
export function stripeFonts() {
  const font = currentFont();
  if (font === 'system' || location.protocol !== 'https:') return undefined;
  const inter = font === 'inter';
  const file = inter ? 'inter-latin-wght.woff2' : 'jetbrains-mono-wght.woff2';
  return [{
    family: inter ? 'Inter' : 'JetBrains Mono',
    src: `url("${location.origin}/fonts/${file}") format("woff2")`,
    weight: inter ? '100 900' : '100 800',
    display: 'swap',
  }];
}
