// Only mapped fields leave the browser. Never send raw exports, tokens or scripts.
export type Level = 'everyone' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster';
export interface ImportedCommand {
  name: string;
  reply: string;
  level: Level;
  cooldown: number;
  userCooldown: number;
  aliases: string[];
  enabled: boolean;
}
interface Balance { login: string; n: number; userId: string }
export interface Found {
  commands: ImportedCommand[];
  points: Balance[];
  watchtime: Balance[];
  tips: { name: string; amount: number; at: number }[];
}
export interface Skipped { what: string; why: string }
export interface Parsed { data: Found; skipped: Skipped[]; names: string[] }
export const commandTemplate = 'command,reply,level,cooldown,userCooldown,aliases,enabled\r\n!hello,"Welcome, $(user)!",everyone,10,30,hi,true\r\n';

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]/g, '');
const levels = new Map<string, Level>([
  ['everyone', 'everyone'], ['all', 'everyone'], ['anyone', 'everyone'],
  ['subscriber', 'subscriber'], ['subscribers', 'subscriber'], ['sub', 'subscriber'], ['member', 'subscriber'],
  ['vip', 'vip'], ['twitchvip', 'vip'], ['moderator', 'moderator'], ['moderators', 'moderator'], ['mod', 'moderator'],
  ['broadcaster', 'broadcaster'], ['owner', 'broadcaster'], ['streamer', 'broadcaster'],
]);
const maxRows = 5000;
const tooMany = 'Choose up to 5,000 rows at a time.';
const invalid = 'Use a command and reply, viewer and points or watch time, or tip amount and date.';
const objectRow = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function csv(text: string) {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].reduce((a, b) => first.split(b).length > first.split(a).length ? b : a);
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  const endCell = () => {
    if (row.length >= 256) throw new Error('Use up to 256 columns per row.');
    row.push(cell);
    cell = '';
    closed = false;
  };
  const endRow = () => {
    endCell();
    if (row.some(x => x.trim())) records.push(row);
    if (records.length > maxRows + 1) throw new Error(tooMany);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else cell += c;
    } else if (c === sep) endCell();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (closed && c.trim()) throw new Error('Unexpected text after a closing quote.');
    else cell += c;
  }
  if (quoted) throw new Error('A quoted cell is missing its closing quote.');
  endRow();
  return records;
}

function jsonRows(text: string): unknown[] {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error('This JSON file is incomplete or invalid.'); }
  if (objectRow(data) && objectRow(data.settings)) data = data.settings;
  if (objectRow(data)) data = data.commands;
  if (!Array.isArray(data)) throw new Error('Use a JSON array of commands or an object with a commands array.');
  return data;
}

function boolean(s: string, fallback: boolean) {
  if (!s) return fallback;
  if (/^(1|true|yes|on|enabled)$/i.test(s)) return true;
  if (/^(0|false|no|off|disabled)$/i.test(s)) return false;
  throw new Error('Use true or false for enabled or disabled.');
}

function seconds(s: string) {
  if (!s) return 0;
  if (!/^\d+$/.test(s) || Number(s) > 3600) throw new Error('Cooldowns must be 0 to 3,600 whole seconds.');
  return Number(s);
}

function amount(s: string) {
  const value = s.replace(/^[€£$]\s*/, '').replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  return /^\d+(?:\.\d+)?$/.test(value) && Number(value) <= Number.MAX_SAFE_INTEGER ? Number(value) : NaN;
}

function readRow(raw: unknown, out: Found, commandOnly: boolean) {
  if (!objectRow(raw)) throw new Error('Expected a command object.');
  const values = new Map<string, unknown>();
  for (const [key, val] of Object.entries(raw)) {
    const k = norm(key);
    if (k && values.has(k)) throw new Error('Duplicate field ' + key + '.');
    values.set(k, val);
  }
  function field(...names: string[]) {
    for (const name of names) {
      const v = values.get(name);
      if (v == null || v === '') continue;
      if (typeof v === 'object') throw new Error('Use a single value for ' + name + '.');
      return String(v).trim();
    }
    return '';
  }
  const tip = field('amount', 'donationamount', 'tipamount', 'total');
  const date = field('createdat', 'date', 'datetime', 'timestamp', 'time', 'created');
  const login = field('login', 'username', 'user', 'viewer', 'donorname', 'donor', 'from', 'displayname', 'name');
  if (!commandOnly && (tip || date) && ['amount', 'donationamount', 'tipamount', 'total'].some(k => values.has(k))) {
    const at = /^\d{9,13}$/.test(date) ? Number(date) * (date.length <= 10 ? 1000 : 1) : Date.parse(date);
    const value = Math.round(amount(tip) * 100) / 100;
    if (!(at > 0 && value > 0)) throw new Error('Check the tip amount and date.');
    out.tips.push({ name: login, amount: value, at });
    return;
  }

  const name = field('command', 'trigger', 'cmd', 'name').replace(/^!/, '');
  const reply = field('response', 'reply', 'output', 'message', 'text');
  if (commandOnly || name && reply || values.has('command') || values.has('trigger')) {
    if (!name || !reply) throw new Error('A command needs both a name and a reply.');
    if (name.length > 100 || reply.length > 2_000) throw new Error('Shorten this command name or reply before importing.');
    if (['roles', 'roleids', 'allowedroles', 'allowedusers', 'subonly', 'modonly', 'followersonly', 'enabledonline', 'enabledoffline'].some(key => values.has(key))) {
      throw new Error('This command has custom audience or scheduling rules. Set its level and enabled flag by hand.');
    }
    const permission = field('permission', 'permissions', 'userlevel', 'level', 'access', 'accesslevel', 'role', 'requiredlevel');
    const level = permission ? levels.get(norm(permission)) : 'everyone';
    if (!level) throw new Error('Unknown access level. Set this command’s permission by hand.');
    const alias = values.get('aliases');
    const entries = Array.isArray(alias) ? alias : field('aliases', 'alias').split(/[\s,|]+/);
    const aliases = entries.map(a => {
      if (typeof a !== 'string') throw new Error('Aliases must be text.');
      return a.trim().replace(/^!/, '');
    }).filter(Boolean);
    const enabled = boolean(field('enabled', 'isenabled', 'active', 'isactive', 'status'), true);
    const disabled = boolean(field('disabled', 'isdisabled'), false);
    out.commands.push({
      name, reply, aliases, level, enabled: enabled && !disabled,
      cooldown: seconds(field('cooldown', 'globalcooldown', 'cooldownseconds')),
      userCooldown: seconds(field('usercooldown', 'usercooldownseconds')),
    });
    return;
  }

  const userId = field('userid', 'channelid', 'viewerid');
  const points = field('points', 'balance', 'loyalty', 'pts', 'currency');
  const minutes = field('minutes', 'watchtime', 'watchminutes', 'watchtimeminutes');
  const hours = field('hours', 'watchhours', 'hourswatched', 'watchtimehours');
  if (!login || !(points || minutes || hours)) throw new Error(invalid);
  const p = points ? Math.round(amount(points)) : 0;
  const m = minutes ? Math.round(amount(minutes)) : hours ? Math.round(amount(hours) * 60) : 0;
  if (!Number.isSafeInteger(p) || !Number.isSafeInteger(m) || !(p || m)) throw new Error('Check the points and watch time.');
  if (p > 0) out.points.push({ login, n: p, userId });
  if (m > 0) out.watchtime.push({ login, n: m, userId });
}

export function readExports(files: {name: string; text: string}[]): Parsed {
  const data: Found = { commands: [], points: [], watchtime: [], tips: [] };
  const skipped: Skipped[] = [];
  let total = 0;
  for (const file of files) {
    const text = file.text.trim();
    const json = /\.json$/i.test(file.name) || text.startsWith('{') || text.startsWith('[');
    const table = json ? [] : csv(text);
    const head = table.shift() ?? [];
    if (new Set(head.map(norm)).size !== head.length) throw new Error(file.name + ' has duplicate column names.');
    const rows = json ? jsonRows(text) : table;
    if (!rows.length) throw new Error(file.name + ' has no data rows.');
    total += rows.length;
    if (total > maxRows) throw new Error(tooMany);
    rows.forEach((row, i) => {
      try {
        if (!json && (!Array.isArray(row) || row.length !== head.length)) throw new Error('The number of columns doesn’t match the header.');
        readRow(json ? row : Object.fromEntries(head.map((h, j) => [h, (row as string[])[j]])), data, json);
      } catch (error) {
        skipped.push({ what: file.name + ' · row ' + (i + (json ? 1 : 2)), why: (error as Error).message });
      }
    });
  }
  return { data, skipped, names: files.map(file => file.name) };
}
