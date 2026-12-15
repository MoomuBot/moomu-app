// The chat bot's data, as GET /v1/channels/{key}/bot sends it. The server
// checks every save again (crates/moomu-core/src/bot.rs).
import type { Platform } from '@/app/api';

export type UserLevel = 'everyone' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster';
export interface BotCommand { name: string; aliases: string[]; reply: string; level: UserLevel; cooldown: number; userCooldown: number; enabled: boolean; count: number }
export interface BotTimer { id: string; name: string; message: string; interval: number; lines: number; liveOnly: boolean; enabled: boolean }
export interface BotCounter { name: string; label: string; value: number; enabled: boolean }
export interface BuiltinSetting { name: string; enabled: boolean; level: UserLevel; cooldown: number }
export interface BotSettings {
  enabled: boolean; commands: BotCommand[]; timers: BotTimer[]; counters: BotCounter[];
  quotes: { enabled: boolean; addLevel: UserLevel }; builtins: BuiltinSetting[];
}
export type BuiltinGroup = 'info' | 'fun' | 'commands' | 'quotes' | 'stream' | 'moderation' | 'music' | 'media';
export interface Builtin {
  name: string; aliases: string[]; group: BuiltinGroup; about: string; usage: string;
  level: UserLevel; min: UserLevel; cooldown: number; on: boolean; needs: 'nothing' | 'commands' | 'moderation';
}
export type Permission = 'ok' | 'missing' | 'expired';
export interface TimerStatus {
  id: string;
  nextAt?: number;
  waiting?: 'off' | 'bot' | 'live' | 'chat' | 'platform' | 'relink' | 'unavailable' | 'quiet';
  linesNeeded?: number;
}
export interface TimerPlatform { platform: Platform; canSend: boolean; timers: TimerStatus[] }
export type AskProvider = 'anthropic' | 'openai' | 'gemini' | 'xai' | 'deepseek' | 'mistral' | 'openrouter';
export interface AskSettings { provider: AskProvider; model: string; instructions: string; answerOffline: boolean }
export interface ShoutoutSettings { message: string; native: boolean; onRaid: boolean; minRaiders: number; streamers: string[] }
export interface TranslateSettings { aliases: string[]; engine: 'free' | 'ai' }
export interface ChatbotSettings { aliases: string[]; mentions: boolean }
export interface BotView {
  settings: BotSettings;
  sender: { kind: 'moomu' | 'streamer'; id: string; login?: string };
  timers: TimerStatus[];
  timerPlatforms?: TimerPlatform[];
  live: boolean;
  builtins: Builtin[];
  activeChats?: Platform[];
  commandPlatforms?: Record<string, Platform[]>;
  permissions: { commands: Permission; moderation: Permission | 'notMod' | 'botMissing' };
  ask: { settings: AskSettings; keyHint?: string; keyLost?: boolean };
  chatbot: ChatbotSettings;
  shoutout: { settings: ShoutoutSettings; native?: 'ok' | 'missing' | 'notMod' };
  translate: { settings: TranslateSettings };
}
/** Filter only the visible library. Keep all built-in settings on save. */
export function availableChats(view: BotView, name: string): Platform[] {
  const supported = view.commandPlatforms?.[name] ?? [];
  return (view.activeChats ?? []).filter((p) => !supported.length || supported.includes(p));
}

export interface Quote { id: number; text: string; by: string; game: string; at: number }
export interface BotTry { reply?: string; skip?: 'notACommand' | 'unknown' | 'off' | 'level' | 'cooldown'; command?: string }
