import { Tooltip } from '@/components/motion/tooltip';
// Each platform's own mark, drawn from its official logo (paths from Simple Icons, CC0).
// The mark sits beside the platform's name wherever the name appears. Brand colours
// that read too faintly on a light page (Kick, Spotify) use the page's ink there and
// their own colour in dark mode, as both brands' guidelines allow.
import type { ReactNode, SVGProps } from 'react';
import { cn } from '@/lib/utils';
import type { Platform } from '@/app/api';

export type Brand = 'twitch' | 'kick' | 'youtube' | 'discord' | 'spotify' | 'stripe' | 'soundcloud' | 'elgato' | 'obsstudio' | 'meld';

export const BRANDS: Record<Brand, { name: string; tone: string; chip: [string, string]; d: string }> = {
  twitch: { chip: ['#9146FF', '#FFFFFF'], name: 'Twitch', tone: 'text-[#9146FF]', d: 'M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z' },
  kick: { chip: ['#53FC19', '#000000'], name: 'Kick', tone: 'text-foreground dark:text-[#53FC19]', d: 'M1.333 0h8v5.333H12V2.667h2.667V0h8v8H20v2.667h-2.667v2.666H20V16h2.667v8h-8v-2.667H12v-2.666H9.333V24h-8Z' },
  youtube: { chip: ['#FFFFFF', '#FF0000'], name: 'YouTube', tone: 'text-[#FF0000]', d: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z' },
  discord: { chip: ['#5865F2', '#FFFFFF'], name: 'Discord', tone: 'text-[#5865F2]', d: 'M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z' },
  spotify: { chip: ['#000000', '#1ED760'], name: 'Spotify', tone: 'text-foreground dark:text-[#1ED760]', d: 'M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z' },
  stripe: { chip: ['#635BFF', '#FFFFFF'], name: 'Stripe', tone: 'text-[#635BFF] dark:text-[#8A84FF]', d: 'M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z' },
  soundcloud: { chip: ['#FF5500', '#FFFFFF'], name: 'SoundCloud', tone: 'text-[#FF5500]', d: 'M23.999 14.165c-.052 1.796-1.612 3.169-3.4 3.169h-8.18a.68.68 0 0 1-.675-.683V7.862a.747.747 0 0 1 .452-.724s.75-.513 2.333-.513a5.364 5.364 0 0 1 2.763.755 5.433 5.433 0 0 1 2.57 3.54c.282-.08.574-.121.868-.12.884 0 1.73.358 2.347.992s.948 1.49.922 2.373ZM10.721 8.421c.247 2.98.427 5.697 0 8.672a.264.264 0 0 1-.53 0c-.395-2.946-.22-5.718 0-8.672a.264.264 0 0 1 .53 0ZM9.072 9.448c.285 2.659.37 4.986-.006 7.655a.277.277 0 0 1-.55 0c-.331-2.63-.256-5.02 0-7.655a.277.277 0 0 1 .556 0Zm-1.663-.257c.27 2.726.39 5.171 0 7.904a.266.266 0 0 1-.532 0c-.38-2.69-.257-5.21 0-7.904a.266.266 0 0 1 .532 0Zm-1.647.77a26.108 26.108 0 0 1-.008 7.147.272.272 0 0 1-.542 0 27.955 27.955 0 0 1 0-7.147.275.275 0 0 1 .55 0Zm-1.67 1.769c.421 1.865.228 3.5-.029 5.388a.257.257 0 0 1-.514 0c-.21-1.858-.398-3.549 0-5.389a.272.272 0 0 1 .543 0Zm-1.655-.273c.388 1.897.26 3.508-.01 5.412-.026.28-.514.283-.54 0-.244-1.878-.347-3.54-.01-5.412a.283.283 0 0 1 .56 0Zm-1.668.911c.4 1.268.257 2.292-.026 3.572a.257.257 0 0 1-.514 0c-.241-1.262-.354-2.312-.023-3.572a.283.283 0 0 1 .563 0Z' },
  elgato: { chip: ['#101010', '#FFFFFF'], name: 'Stream Deck', tone: 'text-foreground', d: 'm13.8818 8.3964.0261.0196 9.9494 5.7172c-.4884 2.729-1.9196 5.2223-4.0384 7.0253A11.9262 11.9262 0 0 1 12.097 24c-3.1925 0-6.1939-1.2477-8.4527-3.5144C1.3868 18.2188.1427 15.2044.1427 12c0-3.2042 1.244-6.2187 3.5015-8.4854C5.9019 1.248 8.9032 0 12.097 0c2.4394 0 4.7847.7333 6.783 2.1187 1.9526 1.354 3.4466 3.2357 4.3227 5.4422.1112.2829.2149.5736.3051.8657l-2.1255 1.2359a9.4924 9.4924 0 0 0-.2619-.8694c-1.354-3.8303-4.9813-6.4048-9.0237-6.4048C6.8171 2.3883 2.522 6.7005 2.522 12c0 5.2995 4.295 9.6115 9.5748 9.6115 2.052 0 4.0084-.6442 5.6596-1.8647 1.6172-1.1955 2.8036-2.8337 3.4309-4.7364l.0065-.0419L9.5906 8.3048v7.2256l4.0004-2.3138 2.06 1.1811-5.9962 3.4688-2.12-1.2126V7.1943l2.1174-1.2245 4.2309 2.4279-.0013-.0013' },
  // Meld Studio mark from https://meldstudio.co/favicon.svg (32-unit viewBox).
  meld: { chip: ['#302060', '#FFFFFF'], name: 'Meld Studio', tone: 'text-foreground', d: 'M21.0697 9.28603C22.9669 9.28603 24.5803 9.89056 25.9099 11.0996C27.2395 12.2952 27.9043 13.7394 27.9043 15.4321V23.3265C27.9043 23.4961 27.7668 23.6336 27.5973 23.6336H22.207C22.0374 23.6336 21.8999 23.4975 21.8999 23.328C21.8999 22.311 21.8999 18.96 21.8999 16.3821C21.8999 15.9922 21.9779 14.5106 20.6133 14.5106C19.2487 14.5106 19.3266 16.0701 19.3266 16.3821V23.3265C19.3266 23.4961 19.1892 23.6336 19.0196 23.6336H13.7853C13.6157 23.6336 13.4782 23.4961 13.4782 23.3266V16.3821C13.4782 16.0312 13.5952 14.5106 12.1916 14.5106C10.8305 14.5106 10.9359 16.05 10.908 16.357C10.9065 16.3738 10.9049 16.3905 10.9049 16.4074V23.3265C10.9049 23.4961 10.7675 23.6336 10.5979 23.6336H4.97368C4.80412 23.6336 4.66666 23.4961 4.66666 23.3266V9.57462C4.66666 9.40505 4.80412 9.26759 4.97368 9.26759H8.85206C9.02162 9.26759 9.15908 9.40513 9.15908 9.57469C9.15908 9.76438 9.15908 9.90036 9.15908 9.9905C9.15908 10.0719 9.20234 10.1088 9.27068 10.0646C9.55924 9.87762 10.4495 9.28602 12.6205 9.28602C14.9571 9.28603 15.6734 9.9467 16.2729 10.6424C16.3877 10.7757 16.5893 10.7866 16.7135 10.662C17.4183 9.95531 18.087 9.26413 21.0697 9.28603Z' },
  obsstudio: { chip: ['#302E31', '#FFFFFF'], name: 'OBS', tone: 'text-foreground', d: 'M12,24C5.383,24,0,18.617,0,12S5.383,0,12,0s12,5.383,12,12S18.617,24,12,24z M12,1.109 C5.995,1.109,1.11,5.995,1.11,12C1.11,18.005,5.995,22.89,12,22.89S22.89,18.005,22.89,12C22.89,5.995,18.005,1.109,12,1.109z M6.182,5.99c0.352-1.698,1.503-3.229,3.05-3.996c-0.269,0.273-0.595,0.483-0.844,0.78c-1.02,1.1-1.48,2.692-1.199,4.156 c0.355,2.235,2.455,4.06,4.732,4.028c1.765,0.079,3.485-0.937,4.348-2.468c1.848,0.063,3.645,1.017,4.7,2.548 c0.54,0.799,0.962,1.736,0.991,2.711c-0.342-1.295-1.202-2.446-2.375-3.095c-1.135-0.639-2.529-0.802-3.772-0.425 c-1.56,0.448-2.849,1.723-3.293,3.293c-0.377,1.25-0.216,2.628,0.377,3.772c-0.825,1.429-2.315,2.449-3.932,2.756 c-1.244,0.261-2.551,0.059-3.709-0.464c1.036,0.302,2.161,0.355,3.191-0.011c1.381-0.457,2.522-1.567,3.024-2.935 c0.556-1.49,0.345-3.261-0.591-4.54c-0.7-1.007-1.803-1.717-3.002-1.969c-0.38-0.068-0.764-0.098-1.148-0.134 c-0.611-1.231-0.834-2.66-0.528-3.996L6.182,5.99z' },
};

export const isBrand = (s: string): s is Brand => Object.hasOwn(BRANDS, s);

/** Viewer IDs are namespaced except for legacy numeric Twitch IDs.
 * Missing or unrecognised IDs must not imply a Twitch account. */
export function ViewerPlatform({ id }: { id?: string }) {
  if (!id) return null;
  const brand = /^\d+$/.test(id) ? 'twitch' : /^(kick|twitch|youtube):.+/.exec(id)?.[1];
  return brand && isBrand(brand) ? <Tooltip content={BRANDS[brand].name}><span className="inline-flex shrink-0 items-center align-[-0.12em]">
    <Mark brand={brand} className="size-[1em]" /><span className="sr-only">{BRANDS[brand].name} </span>
  </span></Tooltip> : null;
}

/**
 * The platform's mark alone. Decorative unless given a title. As a chip it
 * sits on the brand's own app-icon square, which reads on any background
 * (the blue field, a button, dark mode).
 */
export function Mark({ brand, title, chip, className, ...rest }: { brand: Brand; title?: string; chip?: boolean } & SVGProps<SVGSVGElement>) {
  const b = BRANDS[brand];
  const svg = (
    <svg viewBox={brand === 'meld' ? '4 4 24 24' : '0 0 24 24'} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true}
      className={cn('shrink-0 fill-current', chip ? 'size-[62%]' : cn('size-4', b.tone, className))}
      style={chip ? { color: b.chip[1] } : undefined} {...rest}>
      {title && <title>{title}</title>}
      {/* YouTube's play triangle is white in its logo, not a hole. */}
      {brand === 'youtube' && <path d="M9.545 15.568V8.432L15.818 12z" fill="#fff" />}
      <path d={b.d} />
    </svg>
  );
  if (!chip) return svg;
  return (
    <span aria-hidden={title ? undefined : true} className={cn('inline-grid size-6 shrink-0 place-items-center rounded-[28%]', className)} style={{ background: b.chip[0] }}>
      {svg}
    </span>
  );
}

/** The mark and the name together, inline in a sentence or a list. */
export function Named({ brand, children, className, markClass, chip }: { brand: Brand; children?: ReactNode; className?: string; markClass?: string; chip?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap align-[-0.15em]', className)}>
      <Mark brand={brand} chip={chip} className={cn(chip ? 'size-[1.15em]' : 'size-[1em]', markClass)} />
      {children ?? BRANDS[brand].name}
    </span>
  );
}

/** Show which chats share a setting. A platform-specific permission prompt
 * nearby doesn't describe the scope of the setting itself. */
export function ChatScope({ platforms, children }: { platforms?: Platform[]; children: ReactNode }) {
  if (!platforms?.length) return null;
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
    <span>{children}</span>
    {[...new Set(platforms)].sort().map(p => <Named key={p} brand={p} className="gap-1.5 font-medium text-foreground" />)}
  </div>;
}

const WORDS: Record<string, Brand> = {
  Twitch: 'twitch', Kick: 'kick', YouTube: 'youtube', Discord: 'discord', Spotify: 'spotify',
  Stripe: 'stripe', SoundCloud: 'soundcloud', 'Stream Deck': 'elgato', OBS: 'obsstudio', 'Meld Studio': 'meld',
};
const FIND = new RegExp(`\\b(${Object.keys(WORDS).join('|')})\\b(?!s\\b)`, 'g');

/** Text with each platform name it mentions given its mark. */
export function WithMarks({ text, chip }: { text: string; chip?: boolean }): ReactNode {
  const parts = text.split(FIND);
  if (parts.length === 1) return text;
  return parts.map((part, i) => (i % 2 ? <Named key={i} brand={WORDS[part]} chip={chip}>{part}</Named> : part));
}

/** Strings get their platform marks; anything else passes through. */
export const marked = (node: ReactNode): ReactNode => (typeof node === 'string' ? <WithMarks text={node} /> : node);
