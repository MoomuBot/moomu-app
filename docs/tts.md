# Text to speech

Use [Stream → Text to speech](https://moomu.live/app/tts) to control what can speak, where it plays and which words to filter. The page replaces the old Speech tab under platform rewards. Existing channels keep their audio routing and prior tip filter choice.

## Product decisions

1. **One place for playback.** [Streamlabs](https://support.streamlabs.com/hc/en-us/articles/4413183793563-How-to-Add-Text-to-Speech-for-Tips-and-Bits-to-Your-Stream) puts speech beside individual alert types. That works for a few paid events. Moomu also has rewards, bot commands and a store. A shared page makes a channel-wide change possible without opening each tool. Tips keep their own minimum, template, volume, timing and additional word list. Reward pricing and cooldowns stay beside the currencies they use.
2. **Two ways to mix.** The default uses the existing Alerts and Rewards sources. A dedicated audio-only browser source gives speech a mixer track for separate volume, effects and recording routes. It adds a setup step, so it stays optional. [OBS browser source](https://obsproject.com/kb/browser-source), [OBS track routing](https://obsproject.com/kb/multiple-audio-track-recording-guide) and [Meld Studio audio](https://meldstudio.co/blog/docs/quickstart-with-audio-for-your-microphone-game-and-alerts/) explain how these controls work.
3. **One speaker per alert.** [Mix It Up](https://mixitup.bot/docs/actions/text-to-speech-action) and [Streamer.bot](https://docs.streamer.bot/api/sub-actions/speakerbot/speak/) illustrate independent speech actions. Moomu keeps the alert and its voice together for skip, timing and playback. The channel server coordinates the two queues. Browser-only coordination would miss other machines and browser contexts outside the same [storage partition](https://developer.mozilla.org/en-US/docs/Web/API/Broadcast_Channel_API).
4. **Check the spoken result.** Apply severe-slur checks to viewer text, names, and the final line after substitutions and cleanup. The owner controls additional checks for disguised spellings and sound-alikes. These are heuristics, with possible misses and false matches. They do not attempt to judge intent or ban ordinary profanity. Creator word lists remain separate. Send filtered text to a single voice. Never substitute a browser voice.
5. **Separate money from audio.** Speech failure leaves the tip paid and the visual alert eligible. The store checks filters, availability and balance before committing points. For Moomu-managed platform rewards, Moomu requests cancellation on failure where permissions allow. [Twitch](https://dev.twitch.tv/docs/api/reference/channel-points#update-redemption-status) limits settlement to the app that made the reward. [Kick](https://help.kick.com/en/articles/11033027-guide-to-channel-points-for-streamers) returns points on rejection. An accepted queue entry is not proof the audience heard audio.

## Set up a separate track

1. In Playback, expand **Add the TTS source** and copy the private browser link. Anyone with the link may be able to receive stream content. Keep it out of screenshots.
2. In OBS, add one Browser source, enable **Control audio via OBS** and leave shutdown when hidden and refresh on scene activation off. Reuse that source across scenes. In Meld Studio, add a Browser layer with its audio track enabled.
3. Wait for the connection in Playback, then enable **Use a separate TTS source**. Keep your visual overlays if you want animations and sound effects. Leave the source connected for the entire stream. Losing it will not redirect speech to another mixer track.
4. **Preview here** plays through the dashboard browser and never enters the queue. Desktop audio capture can still pick it up. **Play on stream** sends a real queue entry after confirmation. Use it before going live to check the mixer, monitor and recording tracks. A connection alone cannot confirm the audience mix.

## Implementation boundaries

- Channel editors can save playback rules at `/speech` and request an ephemeral preview at `/speech/preview`. Only the owner may write `/speech/guard`. The previous tips setting supplies the initial value. Saving another tool cannot overwrite this choice.
- The server checks the selected source, volume, mute and pause before and after synthesizing spoken point rewards. A disconnect after queue acceptance or an intentional skip does not automatically unwind a completed purchase.
- Each stored clip carries the strictest slur check its script passed. Dispatch and audio retrieval check the current requirement and a two-day playback window. Earlier unverified clips are unavailable. This check cannot recall audio already downloaded to a player.
