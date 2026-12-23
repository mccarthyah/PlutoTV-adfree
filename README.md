# Pluto Guide native webOS prototype
Derived from the supplied Tubi 0.5.0 baseline. Uses the same native Video and remote focus implementation. No added client advertising. Provider stream ads are unchanged. The legacy public guide endpoint is experimental and may fail or return channels without playable URLs; no current session authentication or VOD API has been verified. Settings accepts a compatible JSON catalogue with authorized streams, including movies and series. Region is determined by the provider. No device or network testing performed.

## 0.3.0
Experimental live commercial masking: opt in via Auto mask in playback controls. Only explicit native ad lifecycle events trigger automatic masking; the LG player may not emit them. Manual Mask break / Restore picture works independently. Automatic mask has a three-minute safety timeout. No stream rewriting, VOD integration or commercial skipping. Native video overlay and volume behavior require TV testing. The 0.2.0 session and guide code are unchanged.

## 0.5.2 diagnostic build
VOD diagnostics show playlist request levels, video signature changes and manual ad annotations with playback positions. Save report stores the latest report in AsyncStorage and prints VOD_REPORT to the application log. No playback URL or ad behavior changes. HTTP 400 may persist; the probe now distinguishes failing levels and response types. Native build and remote focus require device testing.

## 0.9.18 ad-free films
Films and episodes open without ads. The app reads Pluto's playlists, keeps the segments that belong to the film (told apart by their addresses) and gives the TV a playlist with only those. Nothing is remuxed or stored, so all of the film can be seeked at once. Live channels are unchanged.

The player tries these in order and moves on when one fails:

1. **Ad-free**: the local service (`pluto-streamer`) fetches each segment when the TV asks for it and shifts its time codes, so the whole film runs on one clock. Audio and video data are not touched.
2. **Ad-free Direct**: the TV fetches the same segments from Pluto itself and has to handle the clock restarting after each removed break.
3. **Direct (with ads)**: Pluto's own stream. Used when the film can't be told from the ads; the reason is shown beside the buttons.

Positions are saved in film time, not counting ads. Diagnostics lists what was removed.

- `src/services/adfree.js`: the filter and playlists. `src/services/film.js`: its connection to the app.
- `native-integration/v0918-adfree/`: the service. The app and `pluto-streamer` must both be 0.9.18.
- `npm test` runs the filter's tests, which include a real Pluto ad break.
