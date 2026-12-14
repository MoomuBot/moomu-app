# Moomu Marketplace

The first release tests one question. Can someone find a design that fits their own scene, then add it without changing what viewers see?

## Research and decisions

- [StreamElements’ gallery and setup guide](https://support.streamelements.com/hc/en-us/articles/10474479981074-Overlays-The-Complete-Guide-Gallery-OBS-Setup-Widgets-Alerts-Data) separates discovery, owned overlays, editing and browser-source setup. In Moomu the public catalog leads into the existing Alerts and Overlays libraries. Each installed piece links to its editor and Setup.
- [Streamlabs’ theme library](https://streamlabs.com/themes) lets a streamer choose matching widgets during installation. A collection opens with its included pieces selected. Opening one design selects only that piece. Existing copies stay untouched when adding the rest.
- [Elgato’s Valor Essentials listing](https://marketplace.elgato.com/product/valor-essentials-0b2129f8-1991-48fd-a409-17066047e4b7) shows how much can go into a matching package. A seller chooses which pieces to include and supplies the source for each. Each can be edited independently.

These examples suggest design patterns. Demand for paid products remains unproven. The catalog starts empty and shows only reviewed seller work. The [seller pilot](marketplace-sellers.md) adds reviewed creator collections, account-free downloads and an optional test checkout.

## Standalone downloads

A free listing offers a ZIP without sign-in. The export uses the seller’s approved version. It never reads the channel library. A local scene screenshot stays outside both the ZIP and the sandbox. The dashboard links back to this public flow.

- The intro screen is one standalone HTML file for the [OBS local browser source](https://obsproject.com/kb/browser-source). Refreshing the source restarts the optional timer.
- Alerts, chat and labels are [StreamElements custom widgets](https://docs.streamelements.com/overlays/custom-widget). A small adapter translates [documented widget events](https://docs.streamelements.com/overlays/events) into the inputs used by the Moomu designs. Live events need the connected service. Exports contain no audio files. Platform event coverage can differ.

Verify each archive in a real broadcast setup before advertising compatibility as tested. Ask independent buyers which software they use and whether they could reach a working preview from the downloaded files. Validate actual purchase intent separately. Free downloads alone cannot tell us what buyers will pay.

## What to try

1. Browse /marketplace without signing in. Until a seller publishes a set, there are no items or filters. Once a set is available, search, filter by type or bookmark it in this browser.
2. Open a free listing. If the seller supplied a gallery, enlarge an image or play a demo, then choose **Interactive preview**. Try a raid or a sub on an alert. Use **Try my scene** with a screenshot. That image stays in the page, behind the sandboxed widget. Installed size shows placement on a 16:9 canvas. The screenshot is discarded when the preview closes.
3. Download the selected pieces or continue to /app/marketplace. Sign-in carries the collection and piece selection. Adding designs requires owner or editor access and available library slots.
4. Open **Edit** after the server confirms the save. Alerts use the channel’s event settings. Choose **Use for alerts** to switch the live design. An overlay gets its own browser source for OBS or Meld Studio.
5. In either editor, use **Events** for sounds. A specific event sound wins over an overlay default. Imported widget audio is a fallback. Choose **Listen on replay** to hear the local preview.

## Validation

After building the site, run `node site/tools/marketplace.mjs`, `node site/tools/seller.mjs` and `node site/tools/sounds.mjs` with Playwright Core and a browser installed. For Edge, set BROWSER_CHANNEL to msedge. These use simulated channels and orders.

After rebuilding the Worker, `node tools/market-orders.mjs` checks gallery ownership, approval, byte ranges, editing, visibility and removal with isolated local storage. Set `MARKET_GALLERY_BROWSER=1` for the full browser flow with a WebM clip. Set `GALLERY_MP4` to a short local MP4 file to exercise both video formats. Set `MARKET_GALLERY_SWEEP=1` to verify storage cleanup after the two-minute hold for concurrent saves.

For the first creator sessions, observe whether people can select only one component, recognize the installed position, and set it up in their broadcast software without help. Record any accidental activation or confusion over the active alert. Ask what they paid for their last design before testing prices. A bookmark alone does not indicate willingness to pay.
