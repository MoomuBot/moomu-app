// Plain rules the plugin follows, kept free of the Stream Deck SDK so they
// can be tested with `node --test` (see tools/logic.test.mjs).

/** A channel on the signed-in Moomu account, as /v1/me lists it. */
export type Channel = {
	key: string;
	name: string;
	login: string;
	role: string;
};

/** What each key does on Moomu. `path` is under /v1/channels/{key}/. */
export type KeyKind =
	| "shoutout"
	| "clip"
	| "ad"
	| "chat"
	| "skip-song"
	| "skip-alert"
	| "skip-redeem"
	| "skip-video"
	| "pause-alerts"
	| "mute-alerts";

/** Keys a moderator may press. The rest need an editor or the owner. */
const MODERATOR_KEYS: ReadonlySet<KeyKind> = new Set([
	"shoutout",
	"clip",
	"skip-song",
	"skip-alert",
	"skip-redeem",
	"skip-video",
	"pause-alerts",
	"mute-alerts",
]);

const RANK: Record<string, number> = { viewer: 0, moderator: 1, editor: 2, owner: 3 };

/** Channels a key could act on: a viewer can't press anything. */
export function usableChannels(channels: Channel[]): Channel[] {
	return channels.filter((c) => (RANK[c.role] ?? 0) >= RANK.moderator);
}

/** The channel to use: the one picked before if it is still there, else the first one they own. */
export function pickChannel(channels: Channel[], current?: string): string | undefined {
	const usable = usableChannels(channels);
	if (current && usable.some((c) => c.key === current)) return current;
	return (usable.find((c) => c.role === "owner") ?? usable[0])?.key;
}

/** Whether `role` on a channel may press a key of `kind`. */
export function roleAllows(role: string, kind: KeyKind): boolean {
	const rank = RANK[role] ?? 0;
	if (rank >= RANK.editor) return true;
	return rank === RANK.moderator && MODERATOR_KEYS.has(kind);
}

const PLATFORMS: Record<string, string> = { twitch: "Twitch", kick: "Kick", youtube: "YouTube" };

/** How a channel reads in the picker, such as "Haruxee (Twitch)". */
export function channelLabel(c: Channel): string {
	const platform = PLATFORMS[c.key.split(":")[0]] ?? "";
	const who = c.name || c.login || c.key;
	const role = c.role === "owner" ? "" : `, ${c.role}`;
	return platform ? `${who} (${platform}${role})` : `${who}${role ? ` (${c.role})` : ""}`;
}

export const AD_LENGTHS = [30, 60, 90, 120, 150, 180] as const;

/** An ad length Twitch takes: one of the steps above, 30 when unset. */
export function adLength(value: unknown): number {
	const n = Number(value);
	if (!Number.isFinite(n) || n <= 0) return 30;
	return AD_LENGTHS.reduce((best, step) => (Math.abs(step - n) < Math.abs(best - n) ? step : best), 30);
}

/** What to call on Moomu when a key is pressed. */
export function keyRequest(
	kind: KeyKind,
	settings: Record<string, unknown>,
	state: { paused?: boolean; muted?: boolean } = {},
): { path: string; body: Record<string, unknown> } {
	const text = (v: unknown) => (typeof v === "string" ? v : "");
	switch (kind) {
		case "shoutout":
			return { path: "deck/shoutout", body: { login: text(settings.login) } };
		case "clip":
			return { path: "deck/clip", body: { title: text(settings.title), post: settings.post !== false } };
		case "ad":
			return { path: "deck/ad", body: { length: adLength(settings.length) } };
		case "chat":
			return { path: "deck/chat", body: { text: text(settings.text) } };
		case "skip-song":
			return { path: "songs/skip", body: {} };
		case "skip-alert":
			return { path: "alerts/skip", body: {} };
		case "skip-redeem":
			return { path: "alerts/skip-redeem", body: {} };
		case "skip-video":
			return { path: "viewer-media/skip", body: {} };
		case "pause-alerts":
			return { path: state.paused ? "alerts/resume" : "alerts/pause", body: {} };
		case "mute-alerts":
			return { path: state.muted ? "alerts/unmute" : "alerts/mute", body: {} };
	}
}

/** The sentence to show for a failed call, from its status and body. */
export function failText(status: number, body: string): string {
	if (status === 401) return "Moomu signed this Stream Deck out. Sign in again from any Moomu key's settings.";
	if (status === 403) return "Your role on this channel can't use this key.";
	if (status === 429) return "Too many presses at once. Try again in a moment.";
	const said = body.trim();
	// Moomu's own errors are short plain sentences; anything else is not for people.
	if (said && said.length <= 160 && !said.startsWith("<") && !said.startsWith("{")) return said;
	if (status >= 500) return "Moomu couldn't do that just now. Try again in a moment.";
	return "Moomu couldn't do that.";
}
