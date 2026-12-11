import streamDeck from "@elgato/streamdeck";

import { type Channel, channelLabel, failText, pickChannel, usableChannels } from "./logic";

/** Where Moomu lives. Every call goes here and nowhere else. */
export const MOOMU = "https://moomu.live";

/** Kept in the plugin's global settings, on this computer only. */
type Saved = {
	token?: string;
	who?: string;
	channel?: string;
	channels?: Channel[];
};

/** A sign in waiting for the person to allow it on moomu.live. */
type Pending = { code: string; url: string; deviceCode: string; until: number; every: number };

/** What the settings panel shows about the account. */
export type Status = {
	type: "status";
	signedIn: boolean;
	who: string;
	channel: string;
	channels: { key: string; label: string }[];
	pending: { code: string; url: string } | null;
	error: string;
};

let saved: Saved = {};
let loaded: Promise<void> | undefined;
let pending: Pending | null = null;
let error = "";
const listeners = new Set<() => void>();

/** Runs `fn` whenever sign in, sign out or the channel changes. */
export function onAccountChange(fn: () => void): void {
	listeners.add(fn);
}

function changed(): void {
	for (const fn of listeners) fn();
}

export function load(): Promise<void> {
	loaded ??= streamDeck.settings.getGlobalSettings<Saved>().then((s) => {
		saved = s ?? {};
	});
	return loaded;
}

async function save(next: Saved): Promise<void> {
	saved = next;
	await streamDeck.settings.setGlobalSettings(saved);
	changed();
}

export function status(): Status {
	const channels = usableChannels(saved.channels ?? []);
	return {
		type: "status",
		signedIn: !!saved.token,
		who: saved.who ?? "",
		channel: saved.channel ?? "",
		channels: channels.map((c) => ({ key: c.key, label: channelLabel(c) })),
		pending: pending ? { code: pending.code, url: pending.url } : null,
		error,
	};
}

/** The role the account has on the channel the keys use. */
export function role(): string {
	return saved.channels?.find((c) => c.key === saved.channel)?.role ?? "";
}

export function signedIn(): boolean {
	return !!saved.token && !!saved.channel;
}

async function call(method: string, path: string, body?: unknown, token = saved.token): Promise<Response> {
	const headers: Record<string, string> = { Accept: "application/json" };
	if (token) headers.Authorization = `Bearer ${token}`;
	if (body !== undefined) headers["Content-Type"] = "application/json";
	return fetch(`${MOOMU}${path}`, {
		method,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(15_000),
	});
}

/** Starts a sign in: opens moomu.live in the browser with the code filled in. */
export async function signIn(): Promise<void> {
	error = "";
	try {
		const res = await call("POST", "/v1/device/code", { clientName: "Stream Deck" }, "");
		if (!res.ok) throw new Error(failText(res.status, await res.text()));
		const d = (await res.json()) as {
			device_code: string;
			user_code: string;
			verification_uri_complete: string;
			expires_in: number;
			interval: number;
		};
		pending = {
			code: d.user_code,
			url: d.verification_uri_complete,
			deviceCode: d.device_code,
			until: Date.now() + d.expires_in * 1000,
			every: Math.max(d.interval, 2),
		};
		changed();
		await streamDeck.system.openUrl(d.verification_uri_complete);
		void poll(pending);
	} catch (e) {
		pending = null;
		error = e instanceof Error && e.name !== "TimeoutError" ? e.message : "Moomu could not be reached. Check the internet connection and try again.";
		changed();
	}
}

export function cancelSignIn(): void {
	pending = null;
	error = "";
	changed();
}

async function poll(p: Pending): Promise<void> {
	let every = p.every;
	while (pending === p) {
		await new Promise((r) => setTimeout(r, every * 1000));
		if (pending !== p) return;
		if (Date.now() > p.until) {
			pending = null;
			error = "The code ran out. Press Sign in to get a new one.";
			changed();
			return;
		}
		try {
			const res = await call("POST", "/v1/device/token", { deviceCode: p.deviceCode }, "");
			const d = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
			if (pending !== p) return;
			if (res.ok && d.access_token) {
				pending = null;
				await finishSignIn(d.access_token);
				return;
			}
			if (d.error === "slow_down") every += 5;
			else if (d.error === "access_denied") {
				pending = null;
				error = "The sign in was turned down on moomu.live.";
				changed();
				return;
			} else if (d.error === "expired_token") {
				pending = null;
				error = "The code ran out. Press Sign in to get a new one.";
				changed();
				return;
			}
		} catch {
			// The network blinked: keep waiting until the code runs out.
		}
	}
}

async function finishSignIn(token: string): Promise<void> {
	const me = await fetchMe(token);
	if (!me) {
		error = "Signed in, but Moomu didn't say which channels you have. Try again.";
		changed();
		return;
	}
	error = me.channels.length ? "" : "This Moomu account doesn't run or help on a channel yet.";
	await save({ token, who: me.who, channels: me.channels, channel: pickChannel(me.channels, saved.channel) });
	streamDeck.logger.info("Signed in to Moomu.");
}

async function fetchMe(token: string): Promise<{ who: string; channels: Channel[] } | null> {
	try {
		const res = await call("GET", "/v1/me", undefined, token);
		if (!res.ok) return null;
		const me = (await res.json()) as {
			identities?: { display_name?: string; displayName?: string; login?: string }[];
			channels?: Channel[];
		};
		const first = me.identities?.[0];
		const who = first?.displayName || first?.display_name || first?.login || "";
		const channels = (me.channels ?? []).map((c) => ({ key: c.key, name: c.name ?? "", login: c.login ?? "", role: c.role }));
		return { who, channels };
	} catch {
		return null;
	}
}

/** Looks again at which channels the account has, such as after being added to a team. */
export async function refresh(): Promise<void> {
	if (!saved.token) return;
	const me = await fetchMe(saved.token);
	if (!me) return;
	await save({ ...saved, who: me.who, channels: me.channels, channel: pickChannel(me.channels, saved.channel) });
}

export async function signOut(): Promise<void> {
	pending = null;
	error = "";
	await save({});
}

export async function useChannel(key: string): Promise<void> {
	if (!usableChannels(saved.channels ?? []).some((c) => c.key === key)) return;
	await save({ ...saved, channel: key });
}

/** The result of pressing a key. */
export type Outcome = { ok: boolean; message: string; data?: unknown };

/** Calls the channel API for the channel the keys use. */
export async function channelCall(method: "GET" | "POST", path: string, body?: unknown): Promise<Outcome> {
	await load();
	if (!saved.token || !saved.channel) {
		return { ok: false, message: "Sign in to Moomu first, from any Moomu key's settings." };
	}
	let res: Response;
	try {
		res = await call(method, `/v1/channels/${saved.channel}/${path}`, body);
	} catch {
		return { ok: false, message: "Moomu could not be reached. Check the internet connection." };
	}
	const text = await res.text();
	if (res.status === 401) {
		// The app was removed in Moomu's settings, or the account is gone.
		error = failText(401, "");
		await save({});
		return { ok: false, message: error };
	}
	if (!res.ok) return { ok: false, message: failText(res.status, text) };
	let data: unknown;
	try {
		data = text ? JSON.parse(text) : undefined;
	} catch {
		data = undefined;
	}
	const said = data as { ok?: boolean; message?: string } | undefined;
	if (said && typeof said.ok === "boolean") return { ok: said.ok, message: said.message ?? "", data };
	return { ok: true, message: "Done.", data };
}
