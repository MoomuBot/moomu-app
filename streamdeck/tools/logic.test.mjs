// Run with `npm test`. Node strips the types from src/logic.ts as it loads it.
import assert from "node:assert/strict";
import test from "node:test";

import { adLength, channelLabel, failText, keyRequest, pickChannel, roleAllows, usableChannels } from "../src/logic.ts";

const own = { key: "twitch:1", name: "Haru", login: "haru", role: "owner" };
const mod = { key: "kick:2", name: "Pal", login: "pal", role: "moderator" };
const viewer = { key: "twitch:3", name: "Fan", login: "fan", role: "viewer" };

test("a viewer's channel is never offered", () => {
	assert.deepEqual(usableChannels([viewer, mod]), [mod]);
	assert.equal(pickChannel([viewer]), undefined);
});

test("the channel picked before stays, else the first one owned", () => {
	assert.equal(pickChannel([mod, own]), "twitch:1");
	assert.equal(pickChannel([mod, own], "kick:2"), "kick:2");
	assert.equal(pickChannel([mod, own], "twitch:3"), "twitch:1");
	assert.equal(pickChannel([mod]), "kick:2");
});

test("moderators get the keys they could do in chat, editors get all", () => {
	for (const k of ["shoutout", "clip", "skip-song", "skip-alert", "skip-redeem", "skip-video", "pause-alerts", "mute-alerts"]) {
		assert.ok(roleAllows("moderator", k), k);
	}
	assert.ok(!roleAllows("moderator", "ad"));
	assert.ok(!roleAllows("moderator", "chat"));
	assert.ok(roleAllows("editor", "ad"));
	assert.ok(roleAllows("owner", "chat"));
	assert.ok(!roleAllows("viewer", "clip"));
});

test("labels name the platform and any role short of owner", () => {
	assert.equal(channelLabel(own), "Haru (Twitch)");
	assert.equal(channelLabel(mod), "Pal (Kick, moderator)");
});

test("ad lengths snap to what Twitch takes", () => {
	assert.equal(adLength(undefined), 30);
	assert.equal(adLength("60"), 60);
	assert.equal(adLength(100), 90);
	assert.equal(adLength(900), 180);
	assert.equal(adLength(-5), 30);
});

test("each key calls its own path, and toggles flip what Moomu says", () => {
	assert.deepEqual(keyRequest("shoutout", { login: "deckpal" }), { path: "deck/shoutout", body: { login: "deckpal" } });
	assert.deepEqual(keyRequest("clip", {}), { path: "deck/clip", body: { title: "", post: true } });
	assert.deepEqual(keyRequest("clip", { post: false, title: "gg" }), { path: "deck/clip", body: { title: "gg", post: false } });
	assert.deepEqual(keyRequest("ad", { length: 120 }), { path: "deck/ad", body: { length: 120 } });
	assert.deepEqual(keyRequest("chat", { text: 5 }), { path: "deck/chat", body: { text: "" } });
	assert.equal(keyRequest("skip-redeem", {}).path, "alerts/skip-redeem");
	assert.equal(keyRequest("skip-video", {}).path, "viewer-media/skip");
	assert.equal(keyRequest("pause-alerts", {}, { paused: false }).path, "alerts/pause");
	assert.equal(keyRequest("pause-alerts", {}, { paused: true }).path, "alerts/resume");
	assert.equal(keyRequest("mute-alerts", {}, { muted: true }).path, "alerts/unmute");
});

test("failures read as sentences, never as raw pages", () => {
	assert.match(failText(401, ""), /Sign in again/);
	assert.match(failText(403, ""), /role/);
	assert.equal(failText(409, "Nothing is playing."), "Nothing is playing.");
	assert.equal(failText(502, "<html>bad gateway</html>"), "Moomu couldn't do that just now. Try again in a moment.");
});
