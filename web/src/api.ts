// Types and calls for Moomu's API. Shapes match crates/moomu-core (event.rs,
// protocol.rs) and workers/edge (account.rs, twitch_api.rs).

import { modView } from './mod-shape';

export type Kind =
  | 'follow' | 'subscriber' | 'giftedSub' | 'communityGift' | 'cheer'
  | 'tip' | 'redemption' | 'raid' | 'charity' | 'hypeTrain' | 'chat' | 'other';

export interface Actor { id: string; login: string; displayName: string }

export interface MoomuEvent {
  seq: number;
  receivedAt: number;
  id: string;
  channel: string;
  platform: EventPlatform;
  kind: Kind;
  rawType: string;
  createdAt: string;
  actor?: Actor;
  amount?: number;
  currency?: string;
  message?: string;
  tier?: string;
  gifted: boolean;
  sender?: string;
  redemption?: string;
  raw: Record<string, unknown> | null;
  /** How a chat line looks on Kick or YouTube; Twitch lines keep raw. */
  chat?: ChatMeta;
}

export type EventPlatform = 'twitch' | 'sylva' | 'stripe' | LinkPlatform;
/** Platforms a channel can link. None is the main one: a channel is made
 * with whichever the streamer signed in with, and links the rest. */
export type LinkPlatform = 'kick' | 'twitch' | 'youtube';
export const PLATFORM_NAMES: Record<LinkPlatform, string> = { kick: 'Kick', twitch: 'Twitch', youtube: 'YouTube' };
/** The platforms someone can sign in to Moomu with, in alphabetical order. */
export const SIGNIN_PLATFORMS = ['kick', 'twitch', 'youtube'] as const;
export type SignInPlatform = typeof SIGNIN_PLATFORMS[number];
/** The platform a channel was made with, read from its key. */
export function homePlatform(key: string): SignInPlatform | null {
  const p = key.split(':')[0];
  return (SIGNIN_PLATFORMS as readonly string[]).includes(p) ? p as SignInPlatform : null;
}
export interface ChatMeta {
  messageId?: string;
  /** `#rrggbb`. */
  color?: string;
  /** broadcaster, moderator, vip, subscriber, verified. */
  roles?: string[];
  /** The platform's own badges, served by Moomu (Kick: `/badges/kick/<file>.svg`). */
  badges?: { type: string; title: string; url: string }[];
  avatar?: string;
  emotes?: { text: string; url: string }[];
  replyTo?: { messageId: string; userName: string; text: string };
}

/** What Moomu can do on a platform through its official API. */
export interface PlatformCaps {
  platform: LinkPlatform;
  chatRead: boolean; chatSend: boolean; follows: boolean; subs: boolean; tips: boolean;
  raids: boolean; redemptions: boolean; moderation: boolean; liveStatus: boolean;
}
/** A linked account: never its tokens. */
export interface LinkedAccount {
  platform: LinkPlatform; id: string; login: string; name: string; avatar: string; url: string;
  linkedAt: number; live: boolean; followers?: number; needsRelink: boolean;
}
export interface PlatformView {
  platform: LinkPlatform; label: string;
  /** Whether this Moomu server has the platform's keys. */
  ready: boolean;
  capabilities: PlatformCaps;
  /** Kick only: Moomu Chat and Moomu Control may change the title too. */
  canEditTitle?: boolean;
  /** The platform the channel was made with. Its link stays while the account does. */
  home?: boolean;
  account?: LinkedAccount;
  /** Off: the link stays, but Moomu ignores the platform until it is switched on. */
  enabled: boolean;
}
export interface PublicPlatform { platform: LinkPlatform; label: string; login: string; name: string; url: string; live: boolean }

export type HoldMode = 'off' | 'delay' | 'approve';
export interface TipSettings {
  enabled: boolean; currency: string; min: number; max: number; suggested: number[];
  hold: HoldMode; holdOver: number; holdFirst: boolean; holdUnverified: boolean; delaySeconds: number;
  mismatch: 'allow' | 'hold' | 'block'; refundOnWarning: boolean; autoEvidence: boolean;
  tts: boolean; ttsMin: number; 
  ttsTemplate: string; ttsDelayMs: number; ttsVolume: number; ttsMaxChars: number; ttsWords: string[]; ttsWordMode: 'remove' | 'skip';
  note: string;
  avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number;
}
export interface Tip {
  id: string; name: string; message: string; amount: number; currency: string; base: number; email: string;
  method?: string; status: 'held' | 'shown' | 'rejected' | 'refunded' | 'disputed' | 'failed';
  verified: boolean; risk?: string; holdReason?: string; needsApproval: boolean; releaseAt?: number;
  createdAt: number; paidAt?: number; shownAt?: number; country?: string; cardCountry?: string;
  clip?: string; disputeStatus?: string; evidenceSent: boolean; blocked: boolean; note?: string; test?: boolean;
}
export interface StripeAccount { id: string; country: string; chargesEnabled: boolean; detailsSubmitted: boolean; due: number; domain: string; stripeStatus?: string; reasons?: string[]; needs?: string[] }
export interface TipsView {
  platformReady: boolean; testMode?: boolean; account: StripeAccount | null; settings: TipSettings; tips: Tip[];
  /** Test tips left out of `tips` (all but held ones), when not asked for. */
  testTips?: number;
  pageUrl: string | null; currencies: string[]; countries: string[]; brianReady?: boolean;
}
export interface TipCurrency {
  code: string; decimals: number; min: number; max: number; suggested: number[];
  /** The least tip that adds a video, when tips can. */
  video?: number | null;
  /** The least tip that plays each clip in `PublicTipPage.clips`, same order. */
  clips?: number[];
}
export interface PublicTipPage {
  open: boolean; account: string | null; currency: string; baseCurrency: string; currencies: TipCurrency[];
  excluded: string[]; allowed?: string[]; order: string[]; messageMax: number; nameMax: number; note: string;
  login: string; name: string; avatar: string; publishableKey?: string; testMode?: boolean;
  top?: { name: string; amount: number }[];
  key?: string; banner?: string; look?: TipLook;
  /** Clips a tip can play, by name. */
  clips?: string[];
}
/** What a tip asks to play: a YouTube link and a clip name. */
export interface TipMedia { video?: string; clip?: string }
export interface TipLook { avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number }

export interface AlertState {
  paused: boolean;
  muted: boolean;
  playing: number | null;
  queued: number;
  overlaysConnected: number;
  /** The redemption the redeems overlay is showing. */
  redeemPlaying?: number | null;
  redeemsQueued?: number;
  redeemOverlaysConnected?: number;
}

export interface Identity {
  platform: string;
  id: string;
  login: string;
  displayName: string;
  avatar: string;
  scopes: string[];
}

export type Role = 'owner' | 'editor' | 'moderator' | 'viewer';

/** A channel the account can open: its own, or one it helps run. */
export interface ChannelRef { key: string; role: Role; name: string; login: string; avatar: string }

export interface Me {
  accountId: string;
  identities: Identity[];
  channels: ChannelRef[];
}

export interface TeamMember { id: string; login: string; name: string; avatar: string; role: Exclude<Role, 'owner'>; addedAt: number; joined: boolean }
export interface TeamView { team: TeamMember[]; max: number }

export interface Summary { since: number; counts: Partial<Record<Kind, number>>; bits: number }

export interface KindSettings {
  kind: Kind;
  enabled: boolean;
  minAmount: number;
  durationMs: number;
  label: string;
  template: string;
  showMessage: boolean;
  /** Uploaded media ids (see MediaFile). */
  sound?: string;
  image?: string;
  volume: number;
}
export interface Leader { name: string; amount: number }
export interface Recap {
  startedAt: number; endedAt: number | null;
  follows: number; subs: number; gifted: number; bits: number; raids: number; raiders: number;
  tips: number; redemptions: number; chatLines: number; chatters: number;
  topChatter: Leader | null; topCheerer: Leader | null; topGifter: Leader | null;
  peakViewers?: number | null; avgViewers?: number | null;
  /** 'streamelements' when brought over from there: chat lines and viewers are not known. */
  source?: string;
}
export interface StatTotals {
  follows: number; subs: number; gifted: number; bits: number; raids: number; raiders: number;
  tips: number; redemptions: number; chat: number; chatters: number;
}
export interface Ranked { name: string; amount: number }
export interface Stats {
  days: number; end?: number; from: number;
  series: (StatTotals & { start: number })[];
  totals: StatTotals; previous: StatTotals;
  /** The period before, day for day, lined up with `series`. */
  previousSeries: (StatTotals & { start: number })[];
  topChatters: Ranked[]; topCheerers: Ranked[]; topGifters: Ranked[]; topRaiders: Ranked[];
  commands: Ranked[];
  /** Chat lines by weekday (0 is Sunday) then hour, in the browser's time. */
  heatmap: number[][];
  /** Each sample's total, and each platform's part where it was counted. */
  viewers: { at: number; viewers: number; twitch?: number; kick?: number; youtube?: number }[];
  streams: Recap[];
  /** People whose first message ever came in this range. */
  newChatters: number;
  /** The period before, for what `previous` does not cover. */
  before: { newChatters: number; streams: number; liveMs: number; peakViewers: number | null; avgViewers: number | null };
}
export interface MediaFile { id: string; name: string; size: number; at: number }
/** Where an uploaded file is served. */
export const mediaUrl = (key: string, id: string) => `/media/${key}/${encodeURIComponent(id)}`;
export const isSound = (id: string) => /\.(mp3|ogg|wav)$/.test(id);
export const isVideo = (id: string) => /\.(mp4|webm)$/.test(id);
export interface AlertSettings { kinds: KindSettings[] }

export type GoalKind = 'follows' | 'subs' | 'bits';
export interface Goal { title: string; kind: GoalKind; target: number; since: number }
export interface WidgetSettings { goal?: Goal | null }

export type WidgetKind = 'alerts' | 'feed' | 'latest' | 'top' | 'goal' | 'chat' | 'custom';
export interface CustomCode {
  name: string; html: string; css: string; js: string; fields: string;
  values: Record<string, unknown>; alerts: boolean;
}
export interface SceneItem {
  id: string; widget: WidgetKind; x: number; y: number; w: number; h: number;
  kind?: string | null; limit?: number | null; code?: CustomCode | null;
}
export interface Scene { items: SceneItem[] }
export type SoundOn = 'any' | 'alert' | 'follow' | 'subscriber' | 'communityGift' | 'cheer' | 'raid' | 'redemption' | 'chat';
export interface OverlaySound { on: SoundOn; media: string; volume: number }
/** One overlay: a single element that fills its own OBS Browser Source. */
/** Moomu's own overlay designs: two for alerts, one for chat. */
export type OverlayDesign = 'alerts' | 'spotlight' | 'chat';

export interface Overlay {
  id: string; name: string;
  /**
   * 'alerts', 'spotlight' or 'chat' for Moomu's own kinds, which use Moomu's
   * code with the streamer's values. An alerts one with `code` runs that code
   * instead.
   */
  builtin?: OverlayDesign;
  values?: Record<string, unknown>;
  code?: CustomCode;
  /**
   * The alert overlay that every alert link shows. The server keeps exactly
   * one alert overlay active while there is any.
   */
  active?: boolean;
  sounds: OverlaySound[];
  /**
   * The OBS Browser Source's height when it is not 1080p: 720, 1440 or 2160.
   * The overlay is laid out at 1920 by 1080 and scaled to the source, so it
   * draws sharp on a bigger canvas. Left out for 1080p.
   */
  resolution?: number | null;
}
export interface SceneState {
  draft: Scene;
  draftSavedAt: number;
  published?: { version: number; publishedAt: number; scene: Scene } | null;
  versions: { version: number; publishedAt: number; items: number }[];
}

export type UserLevel = 'everyone' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster';
export interface BotCommand {
  name: string; aliases: string[]; reply: string; level: UserLevel;
  cooldown: number; userCooldown: number; enabled: boolean; count: number;
}
export interface BotTimer {
  id: string; name: string; message: string; interval: number; lines: number; liveOnly: boolean; enabled: boolean;
}
export interface BotCounter { name: string; label: string; value: number; enabled: boolean }
export interface QuoteSettings { enabled: boolean; addLevel: UserLevel }
export interface BuiltinSetting { name: string; enabled: boolean; level: UserLevel; cooldown: number }
export interface BotSettings {
  enabled: boolean; commands: BotCommand[]; timers: BotTimer[]; counters: BotCounter[]; quotes: QuoteSettings;
  builtins: BuiltinSetting[];
}
export type BuiltinGroup = 'info' | 'fun' | 'commands' | 'quotes' | 'stream' | 'moderation' | 'music' | 'media';
export interface Builtin {
  name: string; aliases: string[]; group: BuiltinGroup; about: string; usage: string;
  level: UserLevel; min: UserLevel; cooldown: number; on: boolean; needs: 'nothing' | 'commands' | 'moderation';
}
export type Permission = 'ok' | 'missing' | 'expired';
/** The extra Twitch permissions a streamer gives one feature at a time. */
export type Grant = 'commands' | 'moderation' | 'loyalty' | 'alerts' | 'apps' | 'redeems';
/** Each one's state on the open channel. Moderation can also be MoomuBot's. */
export type GrantStates = Record<Grant, Permission | 'notMod' | 'botMissing'>;
/** Moderation also knows whether MoomuBot is a moderator in the chat. */
export type ModPermission = Permission | 'notMod' | 'botMissing';
export interface Quote { id: number; text: string; by: string; game: string; at: number }
export interface TimerStatus { id: string; nextAt?: number; waiting?: 'off' | 'bot' | 'live' | 'chat'; linesNeeded?: number }
export interface BotView {
  settings: BotSettings;
  sender: { kind: 'sylva' | 'streamer'; id: string; login?: string };
  timers: TimerStatus[];
  live: boolean;
  builtins: Builtin[];
  permissions: { commands: Permission; moderation: ModPermission };
  ask: AskView;
  chatbot: ChatbotSettings;
  shoutout: ShoutoutView;
  translate: TranslateView;
}
/** `free` is Google Translate, no key needed; `ai` is the AI set up for !ask. */
export interface TranslateSettings { aliases: string[]; engine: 'free' | 'ai' }
export interface TranslateView { settings: TranslateSettings }
export interface ShoutoutSettings { message: string; native: boolean; onRaid: boolean; minRaiders: number; streamers: string[] }
/** `native` is how the last try at Twitch's own shoutout went. */
export interface ShoutoutView { settings: ShoutoutSettings; native?: 'ok' | 'missing' | 'notMod' }
export type AskProvider = 'anthropic' | 'openai' | 'gemini' | 'xai' | 'deepseek' | 'mistral' | 'openrouter';
export interface AskSettings { provider: AskProvider; model: string; instructions: string; answerOffline: boolean }
export interface AskView { settings: AskSettings; keyHint?: string; keyLost?: boolean }
export interface AskUpdate extends AskSettings { key?: string; clearKey?: boolean }
/** The AI chatbot beside !ask's own switch: other names for !ask, and whether the bot answers replies and @-mentions. */
export interface ChatbotSettings { aliases: string[]; mentions: boolean }
export type BotSkip = 'notACommand' | 'unknown' | 'off' | 'level' | 'cooldown';
export interface BotTry { reply?: string; skip?: BotSkip; command?: string }

export type ModPreset = 'off' | 'relaxed' | 'standard' | 'strict' | 'custom';
export interface ModShare { on: boolean; min: number; percent: number }
export interface ModLimit { on: boolean; max: number }
export interface ModRules {
  links: boolean; caps: ModShare; symbols: ModShare; emotes: ModLimit; length: ModLimit; repeats: ModLimit; zalgo: boolean;
}
export type ModRule = 'words' | 'links' | 'zalgo' | 'length' | 'repeats' | 'caps' | 'symbols' | 'emotes' | 'nuke';
/** How far moderation trusts a chatter. A regular has no badge but has sent enough messages. */
export type ModTrust = 'everyone' | 'regular' | 'subscriber' | 'vip' | 'moderator';
/** What a filter does instead of following the timeouts. */
export type ModAction = { kind: 'ladder' } | { kind: 'remove' } | { kind: 'timeout'; seconds: number } | { kind: 'ban' };
/** One filter's own settings. A missing skip follows the channel's. */
export interface ModTuning { skip?: ModTrust | null; action: ModAction }
export type ModFilter = Exclude<ModRule, 'nuke'>;
export interface ModSettings {
  preset: ModPreset; rules: ModRules; exempt: ModTrust; steps: [number, number, number];
  words: string[]; allowedLinks: string[]; notice: boolean;
  tuning: Partial<Record<ModFilter, ModTuning>>;
  /** Messages Moomu has to have seen from a chatter before they count as a regular. */
  regulars: number;
}
export interface ModView {
  settings: ModSettings;
  permission: ModPermission;
  operator: boolean;
  botLogin: string;
  presets: [ModPreset, { rules: ModRules; exempt: ModTrust; steps: [number, number, number]; tuning: ModSettings['tuning'] }][];
}
export interface ModEntry {
  id: number; at: number; userId: string; user: string; rule: ModRule; message: string;
  action: 'delete' | 'timeout' | 'ban'; seconds: number; result: 'done' | 'failed'; detail?: string; undoneAt?: number;
}
export interface ModTry { rule?: ModRule; skipped: boolean; steps: [number, number, number]; action?: ModAction }

export interface LoyaltySettings {
  enabled: boolean; name: string; watch: number; active: number; follow: number; sub: number;
  gift: number; cheer: number; give: boolean; games: GameSettings; raffle: RaffleSettings;
}
export interface RaffleSettings {
  enabled: boolean; duration: number; maxAmount: number; start: string; running: string; end: string;
}
export interface GameSettings {
  gamble: boolean; roulette: boolean; slots: boolean; blackjack: boolean; duel: boolean;
  /** Shared limits, used where a game has none of its own. */
  minBet: number; maxBet: number; cooldown: number;
  rules: Record<'gamble' | 'roulette' | 'slots' | 'blackjack' | 'duel', GameRule>;
  odds: GameOdds;
  /** Slots and blackjack on the channel's public Games page. */
  page: boolean;
  /** Seconds between spins or deals on the page, per viewer. */
  pageCooldown: number;
}
export interface GameRule { level: UserLevel; cooldown: number | null; globalCooldown: number; minBet: number | null; maxBet: number | null }
/** Payouts as the percent of a bet that comes back (200 doubles it). */
export interface GameOdds {
  gambleWinAt: number; gambleWin: number; gambleJackpot: number; rouletteColor: number; rouletteNumber: number;
  slotsPair: number; slotsTriple: number; slotsJackpot: number; blackjackNatural: number; duelWait: number;
}
export interface LoyaltyView {
  settings: LoyaltySettings; permission: 'ok' | 'missing' | 'expired'; live: boolean; botOn: boolean;
  viewers: number; everyMinutes: number;
}
export interface ChatAlert { enabled: boolean; message: string }
export interface ChatAlertSettings {
  alerts: Record<string, ChatAlert>; raidMin: number; bitsMin: number; charityMin: number;
  watchStreakMin: number; adAutomatic: boolean;
}
export interface ChatAlertInfo { id: string; label: string; default: string; variables: string[] }
export interface ChatAlertGroup { id: string; title: string; desc: string; alerts: ChatAlertInfo[] }
export interface ChatAlertsView {
  settings: ChatAlertSettings; groups: ChatAlertGroup[]; needsGrant: string[];
  permission: 'ok' | 'missing' | 'expired'; sender: { kind: 'sylva' | 'streamer'; id: string; login?: string };
}
export interface PointsViewer { id: string; platform: LinkPlatform; login: string; name: string; balance: number; earned: number }
export interface PointsEntry { id: number; delta: number; reason: string; at: number }

export interface StoreItem {
  id: string; name: string; description: string; cost: number; enabled: boolean;
  stock: number | null; cooldown: number; input: boolean;
}
export interface StoreSettings { enabled: boolean; items: StoreItem[] }
export interface StoreView {
  settings: StoreSettings; pointsOn: boolean; pointsName: string; botOn: boolean; login?: string; pending: number;
}
/** A channel point redeem Moomu makes on Twitch and Kick (crates/moomu-core/src/redeems.rs). */
export interface PlatformReward { id: string; error: string }
export interface PointRedeem {
  id: string; kind: 'tts' | 'plain'; title: string; prompt: string; cost: number; enabled: boolean;
  input: boolean; cooldown: number; twitch: boolean; kick: boolean; onTwitch: PlatformReward; onKick: PlatformReward;
  /** The icon on the redeems overlay; empty for the default. */
  icon: string;
  /** Show only the icon, who redeemed it and the reward. */
  iconOnly: boolean;
}
export interface TtsRules { maxChars: number; words: string[]; wordMode: 'remove' | 'skip'; readName: boolean; volume: number; delayMs: number; alertSound: boolean }
/** How redemptions show on the redeems overlay. */
export interface RedeemOverlay { enabled: boolean; sound: string | null; volume: number; durationMs: number; showCost: boolean; accent: string }
export interface RedeemSettings { redeems: PointRedeem[]; tts: TtsRules; overlay: RedeemOverlay }
export interface RedeemIcon { id: string; name: string; svg: string }
/** What the redeems overlay draws for one redemption (moomu_core::redeems::RedeemView). */
export interface RedeemView {
  name: string; reward: string; cost?: string; platform: string; message?: string; icon: string; iconSvg: string;
  iconOnly: boolean; accent: string; durationMs: number; sound?: string; volume: number; tts?: string;
  ttsDelayMs: number; ttsVolume?: number; ttsMs: number; ttsLead: number;
}
export interface RedeemsView {
  settings: RedeemSettings;
  icons: RedeemIcon[];
  twitch: { linked: boolean; permission: Permission };
  kick: { linked: boolean; allowed: boolean };
  youtubeLinked: boolean;
}
export interface Redemption {
  id: number; itemId: string; itemName: string; cost: number; userId: string; login: string; name: string;
  input: string; at: number; status: 'pending' | 'done' | 'refunded'; doneAt?: number;
}
export interface MigrateBody {
  source: 'nightbot' | 'fossabot' | 'file' | 'streamlabs' | 'other';
  label: string;
  login: string;
  commands: { name: string; reply: string; level: 'everyone' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster'; cooldown: number; userCooldown: number; aliases: string[]; enabled: boolean }[];
  points: { login: string; n: number }[];
  watchtime: { login: string; n: number }[];
  tips: { name: string; amount: number; at: number }[];
}
export interface MigrateResult { commands: number; points: number; watchtime: number; tips: number; skipped: { what: string; why: string }[] }
export interface ImportResult { counters: number; rewards: number; loyalty: boolean; chatMessages: number; commands: number; timers: number; points: number; watchtime: number; streams: number; activities: number; skipped: { what: string; why: string }[] }
export interface PublicCommand {
  name: string; aliases: string[]; text: string; usage: string; level: UserLevel; cooldown: number; builtin: boolean;
}
export interface PublicCommands {
  channel: string; login: string; commands: PublicCommand[]; counters: BotCounter[];
}
export type SongWho = 'everyone' | 'followers' | 'subscriber' | 'vip' | 'moderator';
export type SongService = 'spotify' | 'youtube' | 'soundcloud';
export interface SongSettings { enabled: boolean; service: SongService; who: SongWho; maxQueue: number; maxPerUser: number; maxDurationS: number; liveOnly: boolean; voteskipVotes: number }
export interface Song { id: number; track: string; videoId: string; title: string; author: string; durationS: number; by: string; byId: string; at: number; removed?: boolean }
export interface NowPlaying { track: string; title: string; author: string; durationMs: number; positionMs: number; playing: boolean; requestId: number | null; at: number }
export type DiscordPlatform = 'twitch' | 'kick' | 'youtube';
export interface DiscordSettings {
  live: boolean; message: string; mention: 'none' | 'here' | 'everyone' | 'role' | 'custom'; mentionRole: string; mentionCustom: string;
  headline: 'title' | 'custom' | 'none'; headlineText: string;
  ended: boolean; endedMessage: string; recapMessage: string;
  liveFooter: string; watchLabel: string; endedDescription: string; endedFooter: string; recapTitle: string; thanksLabel: string;
  platforms: DiscordPlatform[]; recap: boolean; recapMinMinutes: number;
  videos: boolean; videoOwnChannel: boolean; videoMessage: string; videoFooter: string;
  videoMention: DiscordSettings['mention']; videoMentionRole: string; videoMentionCustom: string;
}
export interface DiscordChannel { name: string | null; channelUrl: string | null }
export interface DiscordView {
  ready: boolean; connected: boolean; name: string | null; channelUrl: string | null;
  settings: DiscordSettings; error: string | null;
  last: { kind: 'live' | 'recap' | 'test' | 'video'; at: number } | null;
  live: DiscordPlatform[]; messageMax: number;
  roles: { id: string; name: string; color: number }[]; addBotUrl: string | null;
  videoHook: DiscordChannel | null; videoRoles: { id: string; name: string; color: number }[];
  youtube: string | null; videoError: string | null;
}
export interface SpotifyLink { ready: boolean; name: string | null; needsPremium: boolean; needsReconnect: boolean }
export interface BannedSong { track: string; title: string; author: string }
export interface SongsView { settings: SongSettings; now: NowPlaying | null; playing: Song | null; requests: Song[]; skipping: number; history: Song[]; spotify: SpotifyLink; banned: BannedSong[] }
export interface VideoRules { enabled: boolean; who: SongWho; points: number; tip: number; maxSeconds: number; maxQueue: number; perViewer: number; approve: boolean }
export interface MediaClip { name: string; file: string; points: number; tip: number; enabled: boolean }
export interface ClipRules { enabled: boolean; who: SongWho; cooldownS: number; list: MediaClip[] }
export interface MediaSettings { videos: VideoRules; clips: ClipRules; volume: number; liveOnly: boolean }
export type MediaPaid = { type: 'free' } | { type: 'points'; points: number } | { type: 'tip'; amount: string };
export interface MediaItem {
  id: string; lane: 'video' | 'clip'; source: string; title: string; author: string;
  by: string; byId: string; byLogin: string; paid: MediaPaid; held: boolean; at: number;
}
export interface MediaPlaying { item: MediaItem; started: number; deadline: number }
export interface MediaView {
  settings: MediaSettings; queue: MediaItem[]; playing: MediaPlaying[]; paused: boolean; history: MediaItem[];
  overlays: number; pointsOn: boolean; pointsName: string; currency: string;
}
export interface PublicSong { title: string; author: string; track?: string; videoId: string; durationS: number; by: string }
export interface PublicSongs { enabled: boolean; who: SongWho; current: PublicSong | null; queue: PublicSong[]; playing: boolean; positionMs: number; at: number }
export interface PublicProfile {
  login: string; name: string; avatar: string; banner: string; description: string;
  bot: boolean; points: boolean; tips: boolean; live: boolean;
  /** Slots or blackjack can be played on the channel's Games tab. */
  games?: boolean;
  platforms?: PublicPlatform[];
}
/** The Games tab on a channel page: workers/edge/src/page_games.rs. */
export interface PageGameLimits { on: boolean; minBet: number; maxBet: number }
export interface PageHand {
  bet: number; player: number[]; playerTotal: number; dealer: number[]; dealerTotal: number;
  outcome: 'blackjack' | 'win' | 'push' | 'lose' | 'bust' | null; back: number;
}
export interface PageGamesView {
  key: string; on: boolean; pointsName: string; cooldown: number;
  slots: PageGameLimits; blackjack: PageGameLimits;
  odds: { slotsPair: number; slotsTriple: number; slotsJackpot: number; slotsPayback: number; blackjackNatural: number };
  seats: { platform: string; name: string | null; balance: number }[];
  me: null | {
    platform: string; name: string | null; balance: number; hand: PageHand | null;
    wait: { slots: number; blackjack: number };
  };
}
export type PagePlayResult =
  | { game: 'slots'; reels: [number, number, number]; bet: number; back: number }
  | { game: 'blackjack'; hand: PageHand };
export interface PagePlay { result: PagePlayResult; view: Omit<PageGamesView, 'key'> }
export interface ChatEmote { id: string; name: string; uses: number; url: string }
export interface ChatStats {
  channel: { login: string; name: string; avatar: string; banner: string };
  since: number | null; total: number; perSecond: number | null; live: boolean;
  chatters: { login: string; name: string; messages: number }[];
  emotes: { twitch: ChatEmote[]; '7tv': ChatEmote[]; bttv: ChatEmote[]; ffz: ChatEmote[] };
  commands: { name: string; uses: number }[];
  hashtags: { name: string; uses: number }[];
  imported: { messages: number; chatters: number } | null;
}
export interface ChatTopRow { login: string; name: string; avatar?: string; total: number }
export interface PublicViewer { name: string; balance: number; rank: number }
export interface PublicStore {
  channel: string; pointsName: string; storeOn: boolean;
  items: { number: number; name: string; description: string; cost: number; stock?: number | null; cooldown: number; input: boolean }[];
  top: PublicViewer[]; viewer?: PublicViewer;
}

export interface GiveawaySettings { prize: string; keyword: string; level: UserLevel; cost: number; subLuck: number }
export interface Giveaway {
  id: number; settings: GiveawaySettings; status: 'open' | 'closed' | 'ended' | 'cancelled'; seedHash: string; seed?: string;
  openedAt: number; closedAt?: number; endedAt?: number;
  winners: { userId: string; name: string; round: number; at: number }[]; entries: number; tickets: number;
}
export interface GiveawaysView {
  current?: Giveaway; entries: { userId: string; name: string; tickets: number; at: number }[]; past: Giveaway[];
  pointsOn: boolean; pointsName: string; botOn: boolean;
}

export interface AppToken { id: string; name: string; createdAt: number; lastUsedAt?: number | null }

export type Feature = 'follows' | 'subs' | 'cheers' | 'chat' | 'raids' | 'stream';
export interface FeatureStatus { feature: Feature; on: boolean; problems: string[] }

/** An error with the server's own words, ready for a toast. */
/** What a sign-in step answers: where to go next, or that a second step is needed. */
export interface LoginResult { next?: string; twoFactor?: boolean; sent?: boolean }
export interface SignInPasskey { id: string; name: string; synced: boolean; createdAt: number; lastUsedAt: number | null }
export interface SignInOverview {
  email: string | null;
  emailVerifiedAt: number | null;
  /** What a password signs in with, besides the email address. */
  username: string | null;
  password: boolean;
  passwordUpdatedAt: number | null;
  totp: boolean;
  totpSince: number | null;
  recoveryLeft: number;
  passkeys: SignInPasskey[];
  platforms: { platform: string; login: string; displayName: string }[];
  emailReady: boolean;
  /** Until when changes need no new check that it's you. */
  recentUntil: number | null;
  /** Ways in: linked platforms, the email address, the password and each passkey. */
  methods: number;
  sessions: number;
  operator: boolean;
  rpId: string;
  recoveryCodes?: string[];
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': body instanceof Blob ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Moomu could not be reached. Check your connection.', 0);
  }
  const text = await res.text();
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text error */ }
  if (!res.ok) {
    const said = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined;
    const message = typeof data === 'string' && data ? data : typeof said === 'string' && said ? said : `Request failed (${res.status})`;
    throw new ApiError(message, res.status, data);
  }
  return data as T;
}

const ch = (key: string) => `/v1/channels/${encodeURIComponent(key)}`;

export const api = {
  me: () => request<Me>('GET', '/v1/me'),
  /** Sign-in without a platform: workers/edge/src/login.rs. */
  login: <T = LoginResult>(path: string, body?: unknown) =>
    body === undefined ? request<T>('GET', `/v1/login/${path}`) : request<T>('POST', `/v1/login/${path}`, body),
  /** Settings > Sign-in & security. Every change answers the new overview. */
  signInSettings: <T = SignInOverview>(path = '', body?: unknown) =>
    body === undefined ? request<T>('GET', `/v1/account/sign-in${path ? '/' + path : ''}`)
      : request<T>('POST', `/v1/account/sign-in/${path}`, body),
  signOut: () => request<unknown>('POST', '/auth/sign-out'),
  deleteAccount: (confirm: string) => request<{ deleted: boolean }>('POST', '/v1/account/delete', { confirm }),
  history: (key: string, filter: 'alerts' | 'chat', limit: number, before?: number, q?: string) => {
    const p = new URLSearchParams({ filter, limit: String(limit) });
    if (before) p.set('before', String(before));
    if (q) p.set('q', q);
    return request<{ headSeq: number; events: MoomuEvent[] }>('GET', `${ch(key)}/history?${p}`);
  },
  summary: (key: string, since: number) => request<Summary>('GET', `${ch(key)}/summary?since=${since}`),
  alert: (key: string, action: 'pause' | 'resume' | 'mute' | 'unmute' | 'skip') =>
    request<AlertState>('POST', `${ch(key)}/alerts/${action}`),
  replay: (key: string, seq: number) => request<AlertState>('POST', `${ch(key)}/alerts/replay/${seq}`),
  testEvent: (key: string, e: { kind: Kind; name: string; amount?: number; message?: string }) =>
    request<{ seq: number; duplicate: boolean; alert: boolean }>('POST', `${ch(key)}/test-event`, e),
  overlays: (key: string) => request<Overlay[]>('GET', `${ch(key)}/overlays`),
  saveOverlays: (key: string, list: Overlay[]) => request<Overlay[]>('POST', `${ch(key)}/overlays`, list),
  /** `days` 0 is all time; `end` is how many days before today the range stops. */
  stats: (key: string, days: number, end = 0) =>
    request<Stats>('GET', `${ch(key)}/stats?days=${days}&end=${end}&tz=${new Date().getTimezoneOffset()}`),
  streams: (key: string) => request<{ live: Recap | null; past: Recap[] }>('GET', `${ch(key)}/streams`),
  media: (key: string) => request<MediaFile[]>('GET', `${ch(key)}/media`),
  uploadMedia: (key: string, file: File) =>
    request<MediaFile>('POST', `${ch(key)}/media?name=${encodeURIComponent(file.name.slice(0, 60))}`, file),
  deleteMedia: (key: string, id: string) => request<MediaFile[]>('POST', `${ch(key)}/media/${encodeURIComponent(id)}/delete`),
  alertSettings: (key: string) => request<AlertSettings>('GET', `${ch(key)}/alert-settings`),
  saveAlertSettings: (key: string, s: AlertSettings) => request<AlertSettings>('POST', `${ch(key)}/alert-settings`, s),
  widgetSettings: (key: string) => request<WidgetSettings>('GET', `${ch(key)}/widget-settings`),
  saveWidgetSettings: (key: string, s: WidgetSettings) => request<WidgetSettings>('POST', `${ch(key)}/widget-settings`, s),
  deviceLookup: (code: string) =>
    request<{ userCode: string; appName: string }>('GET', `/v1/device?code=${encodeURIComponent(code)}`),
  deviceDecide: (userCode: string, approve: boolean) =>
    request<{ approved: boolean; appName?: string; allowTwitch?: string }>('POST', '/v1/device', { userCode, approve }),
  apps: () => request<AppToken[]>('GET', '/v1/apps'),
  revokeApp: (id: string) => request<unknown>('POST', `/v1/apps/${encodeURIComponent(id)}/revoke`),
  bot: (key: string) => request<BotView>('GET', `${ch(key)}/bot`),
  permissions: (key: string) => request<GrantStates>('GET', `${ch(key)}/permissions`),
  saveBot: (key: string, s: BotSettings) => request<BotView>('POST', `${ch(key)}/bot`, s),
  saveAsk: (key: string, a: AskUpdate) => request<BotView>('POST', `${ch(key)}/bot/ask`, a),
  saveShoutout: (key: string, s: ShoutoutSettings) => request<BotView>('POST', `${ch(key)}/bot/shoutout`, s),
  saveChatbot: (key: string, s: ChatbotSettings) => request<BotView>('POST', `${ch(key)}/bot/chatbot`, s),
  saveTranslate: (key: string, s: TranslateSettings) => request<BotView>('POST', `${ch(key)}/bot/translate`, s),
  sendTimer: (key: string, id: string) => request<BotView>('POST', `${ch(key)}/bot/timers/${encodeURIComponent(id)}/send`),
  moderation: (key: string) => request<ModView>('GET', `${ch(key)}/moderation`).then(modView),
  saveModeration: (key: string, s: ModSettings) => request<ModView>('POST', `${ch(key)}/moderation`, s).then(modView),
  tryModeration: (key: string, message: string, level: UserLevel, regular: boolean, settings?: ModSettings) =>
    request<ModTry>('POST', `${ch(key)}/moderation/try`, { message, level, regular, settings }),
  modLog: (key: string, before?: number) =>
    request<{ entries: ModEntry[] }>('GET', `${ch(key)}/moderation/log${before ? `?before=${before}` : ''}`),
  undoModAction: (key: string, id: number) => request<ModEntry>('POST', `${ch(key)}/moderation/log/${id}/undo`),
  setCounter: (key: string, name: string, value: number) =>
    request<BotView>('POST', `${ch(key)}/bot/counters/${encodeURIComponent(name)}/set`, { value }),
  quotes: (key: string) => request<{ quotes: Quote[] }>('GET', `${ch(key)}/bot/quotes`),
  addQuote: (key: string, q: { text: string; by: string; game: string; id?: number; at?: number }) =>
    request<Quote>('POST', `${ch(key)}/bot/quotes`, q),
  editQuote: (key: string, id: number, q: { text: string; by: string; game: string }) =>
    request<Quote>('POST', `${ch(key)}/bot/quotes/${id}`, q),
  deleteQuote: (key: string, id: number) => request<Quote>('POST', `${ch(key)}/bot/quotes/${id}/delete`),
  tryBot: (key: string, message: string, level: UserLevel, extra: { settings?: BotSettings; user?: string; channel?: string } = {}) =>
    request<BotTry>('POST', `${ch(key)}/bot/try`, { message, level, ...extra }),
  chatAlerts: (key: string) => request<ChatAlertsView>('GET', `${ch(key)}/chat-alerts`),
  saveChatAlerts: (key: string, s: ChatAlertSettings) => request<ChatAlertsView>('POST', `${ch(key)}/chat-alerts`, s),
  loyalty: (key: string) => request<LoyaltyView>('GET', `${ch(key)}/loyalty`),
  saveLoyalty: (key: string, s: LoyaltySettings) => request<LoyaltyView>('POST', `${ch(key)}/loyalty`, s),
  pointsViewers: (key: string, q: string, offset: number, limit = 50, platform?: LinkPlatform) => {
    const p = new URLSearchParams({ q, offset: String(offset), limit: String(limit) });
    if (platform) p.set('platform', platform);
    return request<{ viewers: PointsViewer[]; total: number }>('GET', `${ch(key)}/loyalty/viewers?${p}`);
  },
  adjustPoints: (key: string, id: string, delta: number, reason: string) =>
    request<PointsViewer>('POST', `${ch(key)}/loyalty/viewers/${encodeURIComponent(id)}/adjust`, { delta, reason }),
  pointsLedger: (key: string, id: string) =>
    request<{ entries: PointsEntry[] }>('GET', `${ch(key)}/loyalty/viewers/${encodeURIComponent(id)}/ledger`),
  store: (key: string) => request<StoreView>('GET', `${ch(key)}/loyalty/store`),
  saveStore: (key: string, s: StoreSettings) => request<StoreView>('POST', `${ch(key)}/loyalty/store`, s),
  redeems: (key: string) => request<RedeemsView>('GET', `${ch(key)}/redeems`),
  saveRedeems: (key: string, s: RedeemSettings) => request<RedeemsView>('POST', `${ch(key)}/redeems`, s),
  /** `tts` is the voice's id under /tts/{key}/, `overlays` how many redeems overlays heard it. */
  tryRedeemTts: (key: string, message: string) =>
    request<{ text: string; tts?: string; ms?: number; overlays?: number; muted?: boolean }>('POST', `${ch(key)}/redeems/test`, { message }),
  tryRedeem: (key: string, redeem: string, message = '') =>
    request<{ text: string }>('POST', `${ch(key)}/redeems/test`, { message, redeem }),
  redemptions: (key: string, status: 'pending' | 'done', before?: number) =>
    request<{ redemptions: Redemption[] }>('GET', `${ch(key)}/loyalty/redemptions?status=${status}&limit=${status === 'pending' ? 200 : 50}${before ? `&before=${before}` : ''}`),
  settle: (key: string, id: number, action: 'done' | 'reopen' | 'refund') =>
    request<Redemption>('POST', `${ch(key)}/loyalty/redemptions/${id}/${action}`),
  importStreamElements: (key: string, body: { token: string } & Record<string, boolean | string>) =>
    request<ImportResult>('POST', `${ch(key)}/import/streamelements`, body),
  importOther: (key: string, body: MigrateBody) => request<MigrateResult>('POST', `${ch(key)}/import/other`, body),
  tips: (key: string, withTests = false) => request<TipsView>('GET', `${ch(key)}/tips${withTests ? '?test=1' : ''}`),
  heldTips: (key: string) => request<Tip[]>('GET', `${ch(key)}/tips/held`),
  saveTipSettings: (key: string, s: TipSettings) => request<TipSettings>('POST', `${ch(key)}/tips/settings`, s),
  connectStripe: (key: string, country: string) => request<{ url: string }>('POST', `${ch(key)}/tips/connect`, { country }),
  disconnectStripe: (key: string) => request<unknown>('POST', `${ch(key)}/tips/disconnect`),
  tipAction: (key: string, id: string, action: 'approve' | 'reject' | 'refund' | 'block' | 'unblock') =>
    request<Tip>('POST', `${ch(key)}/tips/${encodeURIComponent(id)}/${action}`),
  publicTip: (login: string) => request<PublicTipPage>('GET', `/v1/public/${encodeURIComponent(login)}/tip`),
  sendTip: (login: string, body: { amount: number; currency: string; name: string; message: string; agreed: boolean; confirmationToken: string; media?: TipMedia }) =>
    request<{ id: string; status: string; clientSecret?: string }>('POST', `/v1/public/${encodeURIComponent(login)}/tip`, body),
  tipStatus: (login: string, id: string) =>
    request<{ status: 'pending' | 'paid' | 'failed' | 'closed'; note?: string }>('GET', `/v1/public/${encodeURIComponent(login)}/tip/${encodeURIComponent(id)}`),
  songs: (key: string) => request<SongsView>('GET', `${ch(key)}/songs`),
  viewerMedia: (key: string) => request<MediaView>('GET', `${ch(key)}/viewer-media`),
  saveViewerMedia: (key: string, s: MediaSettings) => request<MediaView>('POST', `${ch(key)}/viewer-media`, s),
  addViewerVideo: (key: string, link: string) => request<MediaView>('POST', `${ch(key)}/viewer-media/add`, { link }),
  viewerMediaAction: (key: string, action: 'skip' | 'skip-clip' | 'pause' | 'resume' | 'clear') =>
    request<MediaView>('POST', `${ch(key)}/viewer-media/${action}`),
  viewerMediaItem: (key: string, id: string, action: 'approve' | 'remove' | 'test') =>
    request<MediaView>('POST', `${ch(key)}/viewer-media/${encodeURIComponent(id)}/${action}`),
  saveSongSettings: (key: string, s: SongSettings) => request<SongsView>('POST', `${ch(key)}/songs/settings`, s),
  addSong: (key: string, query: string) => request<SongsView>('POST', `${ch(key)}/songs/add`, { query }),
  skipSong: (key: string, id: number | null) => request<SongsView>('POST', `${ch(key)}/songs/skip`, { id }),
  clearSongs: (key: string) => request<SongsView>('POST', `${ch(key)}/songs/clear`),
  removeSong: (key: string, id: number) => request<SongsView>('POST', `${ch(key)}/songs/${id}/remove`),
  unbanSong: (key: string, track: string) => request<SongsView>('POST', `${ch(key)}/songs/unban`, { track }),
  discord: (key: string) => request<DiscordView>('GET', `${ch(key)}/discord`),
  saveDiscord: (key: string, s: DiscordSettings) => request<DiscordView>('POST', `${ch(key)}/discord/settings`, s),
  discordConnect: (key: string) => request<{ url: string }>('POST', `${ch(key)}/discord/connect`),
  discordWebhook: (key: string, url: string) => request<DiscordView>('POST', `${ch(key)}/discord/webhook`, { url }),
  discordTest: (key: string) => request<DiscordView>('POST', `${ch(key)}/discord/test`),
  discordDisconnect: (key: string) => request<DiscordView>('POST', `${ch(key)}/discord/disconnect`),
  discordVideoConnect: (key: string) => request<{ url: string }>('POST', `${ch(key)}/discord/videos/connect`),
  discordVideoWebhook: (key: string, url: string) => request<DiscordView>('POST', `${ch(key)}/discord/videos/webhook`, { url }),
  discordVideoTest: (key: string) => request<DiscordView>('POST', `${ch(key)}/discord/videos/test`),
  discordVideoDisconnect: (key: string) => request<DiscordView>('POST', `${ch(key)}/discord/videos/disconnect`),
  spotifyConnect: (key: string) => request<{ url: string }>('POST', `${ch(key)}/songs/spotify/connect`),
  spotifyDisconnect: (key: string) => request<SongsView>('POST', `${ch(key)}/songs/spotify/disconnect`),
  platforms: (key: string) => request<PlatformView[]>('GET', `${ch(key)}/platforms`),
  linkPlatform: (key: string, p: LinkPlatform, edits = false, rewards = false) =>
    request<{ url: string }>('POST', `${ch(key)}/platforms/${p}/link${edits ? '?edits=1' : ''}${rewards ? `${edits ? '&' : '?'}rewards=1` : ''}`),
  unlinkPlatform: (key: string, p: LinkPlatform) => request<PlatformView[]>('POST', `${ch(key)}/platforms/${p}/unlink`),
  refreshPlatform: (key: string, p: LinkPlatform) => request<PlatformView[]>('POST', `${ch(key)}/platforms/${p}/refresh`),
  switchPlatform: (key: string, p: LinkPlatform, on: boolean) =>
    request<PlatformView[]>('POST', `${ch(key)}/platforms/${p}/${on ? 'on' : 'off'}`),
  publicSongs: (login: string) => request<PublicSongs>('GET', `/v1/public/${encodeURIComponent(login)}/songs`),
  publicProfile: (login: string) => request<PublicProfile>('GET', `/v1/public/${encodeURIComponent(login)}/profile`),
  pageGames: (login: string, as?: string) =>
    request<PageGamesView>('GET', `/v1/public/${encodeURIComponent(login)}/games${as ? `?as=${encodeURIComponent(as)}` : ''}`),
  pagePlay: (key: string, game: 'slots' | 'blackjack', body: { platform?: string; action?: 'deal' | 'hit' | 'stand'; bet?: number }) =>
    request<PagePlay>('POST', `/v1/games/${encodeURIComponent(key)}/${game}`, body),
  chatTop: () => request<ChatTopRow[]>('GET', '/v1/chatstats/top'),
  chatStats: (login: string) => request<ChatStats>('GET', `/v1/public/${encodeURIComponent(login)}/chatstats`),
  publicCommands: (login: string) => request<PublicCommands>('GET', `/v1/public/${encodeURIComponent(login)}/commands`),
  publicStore: (login: string, viewer?: string) =>
    request<PublicStore>('GET', `/v1/public/${encodeURIComponent(login)}${viewer ? `?viewer=${encodeURIComponent(viewer)}` : ''}`),
  giveaways: (key: string) => request<GiveawaysView>('GET', `${ch(key)}/giveaways`),
  startGiveaway: (key: string, s: GiveawaySettings) => request<GiveawaysView>('POST', `${ch(key)}/giveaways`, s),
  giveawayAction: (key: string, id: number, action: 'close' | 'draw' | 'end' | 'cancel') =>
    request<GiveawaysView>('POST', `${ch(key)}/giveaways/${id}/${action}`),
  team: (key: string) => request<TeamView>('GET', `${ch(key)}/team`),
  setTeammate: (key: string, login: string, role: TeamMember['role']) => request<TeamView>('POST', `${ch(key)}/team`, { login, role }),
  removeTeammate: (key: string, id: string) => request<TeamView>('POST', `${ch(key)}/team/${encodeURIComponent(id)}/remove`),
  scene: (key: string) => request<SceneState>('GET', `${ch(key)}/scene`),
  saveScene: (key: string, scene: Scene) => request<SceneState>('POST', `${ch(key)}/scene`, scene),
  publishScene: (key: string) => request<SceneState>('POST', `${ch(key)}/scene/publish`),
  restoreScene: (key: string, version: number) => request<SceneState>('POST', `${ch(key)}/scene/restore/${version}`),
  overlay: (key: string) => request<{ url: string }>('GET', `${ch(key)}/overlay`),
  rotateOverlay: (key: string) => request<{ url: string }>('POST', `${ch(key)}/overlay/rotate`),
  /** `linked` is false when the channel has no Twitch linked. */
  twitch: (key: string) => request<{ features: FeatureStatus[]; linked?: boolean }>('GET', `${ch(key)}/twitch`),
  twitchSubscribe: (key: string) => request<{ features: FeatureStatus[] }>('POST', `${ch(key)}/twitch/subscribe`),
  socketUrl: (key: string) =>
    `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${ch(key)}/ws`,
};
