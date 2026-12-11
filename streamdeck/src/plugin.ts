import streamDeck from "@elgato/streamdeck";

import { Ad, Chat, Clip, MuteAlerts, PauseAlerts, Shoutout, SkipAlert, SkipRedeem, SkipSong, SkipVideo } from "./keys";

// "info" keeps the sign-in token out of the log: "trace" would write every message, settings included.
streamDeck.logger.setLevel("info");

for (const key of [
	new Shoutout(),
	new Clip(),
	new Ad(),
	new Chat(),
	new SkipSong(),
	new SkipAlert(),
	new SkipRedeem(),
	new SkipVideo(),
	new PauseAlerts(),
	new MuteAlerts(),
]) {
	streamDeck.actions.registerAction(key);
}

streamDeck.connect();
