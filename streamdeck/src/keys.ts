import streamDeck, {
	action,
	type KeyDownEvent,
	type PropertyInspectorDidAppearEvent,
	type SendToPluginEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import type { JsonObject, JsonValue } from "@elgato/utils";

import * as account from "./account";
import { type KeyKind, keyRequest, roleAllows } from "./logic";

/** The last thing each key on the deck said, to show in its settings. */
const lastWords = new Map<string, string>();

/** Sends the account and this key's last result to the open settings panel. */
async function tellPanel(): Promise<void> {
	const open = streamDeck.ui.action;
	const payload = { ...account.status(), last: open ? (lastWords.get(open.id) ?? "") : "" };
	try {
		await streamDeck.ui.sendToPropertyInspector(payload as unknown as JsonValue);
	} catch {
		// No panel is open.
	}
}

account.onAccountChange(() => {
	void tellPanel();
	void syncToggles();
});

let lastRefresh = 0;

/** A Moomu key: pressing it runs one action on the signed-in channel. */
class MoomuKey<T extends JsonObject = JsonObject> extends SingletonAction<T> {
	constructor(readonly kind: KeyKind) {
		super();
	}

	override async onKeyDown(ev: KeyDownEvent<T>): Promise<void> {
		await account.load();
		let ok = false;
		let message: string;
		if (!account.signedIn()) {
			message = "Sign in to Moomu first, from any Moomu key's settings.";
		} else if (!roleAllows(account.role(), this.kind)) {
			message = "Your role on this channel can't use this key. Ask the owner to make you an editor.";
		} else {
			const out = await account.channelCall("POST", ...this.request(ev.payload.settings));
			ok = out.ok;
			await this.after(out.data);
			message = ok && out.message === "Done." ? this.doneText() : out.message;
		}
		lastWords.set(ev.action.id, message);
		streamDeck.logger.info(`${this.kind}: ${message}`);
		if (ev.action.isKey()) await (ok ? ev.action.showOk() : ev.action.showAlert());
		if (streamDeck.ui.action?.id === ev.action.id) await tellPanel();
	}

	protected request(settings: T): [string, Record<string, unknown>] {
		const r = keyRequest(this.kind, settings as Record<string, unknown>);
		return [r.path, r.body];
	}

	/** What a key says when Moomu did it and had nothing to add. */
	protected doneText(): string {
		switch (this.kind) {
			case "skip-song":
				return "Skipped the song.";
			case "skip-alert":
				return "Skipped the alert.";
			case "skip-redeem":
				return "Skipped the redeem.";
			case "skip-video":
				return "Skipped the video.";
			default:
				return "Done.";
		}
	}

	/** Runs after a press with what Moomu sent back. */
	protected async after(_data: unknown): Promise<void> {}

	override async onPropertyInspectorDidAppear(_ev: PropertyInspectorDidAppearEvent<T>): Promise<void> {
		await account.load();
		await tellPanel();
		if (account.signedIn() && Date.now() - lastRefresh > 60_000) {
			lastRefresh = Date.now();
			await account.refresh();
		}
	}

	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, T>): Promise<void> {
		const msg = (ev.payload ?? {}) as { type?: string; key?: string };
		await account.load();
		switch (msg.type) {
			case "signin":
				await account.signIn();
				break;
			case "cancel":
				account.cancelSignIn();
				break;
			case "signout":
				await account.signOut();
				break;
			case "channel":
				if (typeof msg.key === "string") await account.useChannel(msg.key);
				break;
			default:
				await tellPanel();
		}
	}
}

@action({ UUID: "live.moomu.streamdeck.shoutout" })
export class Shoutout extends MoomuKey {
	constructor() {
		super("shoutout");
	}
}

@action({ UUID: "live.moomu.streamdeck.clip" })
export class Clip extends MoomuKey {
	constructor() {
		super("clip");
	}
}

@action({ UUID: "live.moomu.streamdeck.ad" })
export class Ad extends MoomuKey {
	constructor() {
		super("ad");
	}
}

@action({ UUID: "live.moomu.streamdeck.chat" })
export class Chat extends MoomuKey {
	constructor() {
		super("chat");
	}
}

@action({ UUID: "live.moomu.streamdeck.skip-song" })
export class SkipSong extends MoomuKey {
	constructor() {
		super("skip-song");
	}
}

@action({ UUID: "live.moomu.streamdeck.skip-alert" })
export class SkipAlert extends MoomuKey {
	constructor() {
		super("skip-alert");
	}
}

@action({ UUID: "live.moomu.streamdeck.skip-redeem" })
export class SkipRedeem extends MoomuKey {
	constructor() {
		super("skip-redeem");
	}
}

@action({ UUID: "live.moomu.streamdeck.skip-video" })
export class SkipVideo extends MoomuKey {
	constructor() {
		super("skip-video");
	}
}

/** Paused and muted, as Moomu last said. */
const alerts = { paused: false, muted: false, known: false };
const toggles = new Set<AlertToggle>();
let polling: ReturnType<typeof setInterval> | undefined;

/** Reads the alert state and shows it on every pause and mute key. */
async function syncToggles(): Promise<void> {
	const visible = [...toggles].some((t) => [...t.actions].length > 0);
	if (!visible) return;
	if (!account.signedIn()) {
		alerts.known = false;
		showToggles();
		return;
	}
	const out = await account.channelCall("GET", "state");
	if (out.ok) setAlerts(out.data);
}

function setAlerts(data: unknown): void {
	const s = data as { paused?: unknown; muted?: unknown } | undefined;
	if (!s || typeof s.paused !== "boolean" || typeof s.muted !== "boolean") return;
	alerts.paused = s.paused;
	alerts.muted = s.muted;
	alerts.known = true;
	showToggles();
}

function showToggles(): void {
	for (const t of toggles) {
		const on = t.kind === "pause-alerts" ? alerts.paused : alerts.muted;
		for (const a of t.actions) {
			if (a.isKey()) void a.setState(on ? 1 : 0);
		}
	}
}

/** A key with two states: alerts on, or paused (or muted). Pressing flips it. */
class AlertToggle extends MoomuKey {
	constructor(kind: "pause-alerts" | "mute-alerts") {
		super(kind);
		toggles.add(this);
	}

	protected override request(settings: JsonObject): [string, Record<string, unknown>] {
		const r = keyRequest(this.kind, settings, alerts);
		return [r.path, r.body];
	}

	protected override async after(data: unknown): Promise<void> {
		setAlerts(data);
	}

	protected override doneText(): string {
		if (this.kind === "pause-alerts") return alerts.paused ? "Alerts paused. They wait in line." : "Alerts play again.";
		return alerts.muted ? "Alerts muted." : "Alert sound is back on.";
	}

	override async onKeyDown(ev: KeyDownEvent<JsonObject>): Promise<void> {
		// Know the state before flipping it, so a key that was out of date still does what it shows.
		if (!alerts.known && account.signedIn()) await syncToggles();
		await super.onKeyDown(ev);
		if (!alerts.known) showToggles();
	}

	override async onWillAppear(_ev: WillAppearEvent<JsonObject>): Promise<void> {
		await account.load();
		await syncToggles();
		// Paused and muted can change from the dashboard or an app, so look again now and then.
		polling ??= setInterval(() => void syncToggles(), 20_000);
	}

	override async onWillDisappear(_ev: WillDisappearEvent<JsonObject>): Promise<void> {
		const left = [...toggles].reduce((n, t) => n + [...t.actions].length, 0);
		// The key going away is still counted here.
		if (left <= 1 && polling) {
			clearInterval(polling);
			polling = undefined;
		}
	}
}

@action({ UUID: "live.moomu.streamdeck.pause-alerts" })
export class PauseAlerts extends AlertToggle {
	constructor() {
		super("pause-alerts");
	}
}

@action({ UUID: "live.moomu.streamdeck.mute-alerts" })
export class MuteAlerts extends AlertToggle {
	constructor() {
		super("mute-alerts");
	}
}
