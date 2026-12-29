# DwarfBox

DwarfBox is a Pluto TV client for **LG webOS TVs** and **iOS**. It provides
the live guide, movies, series/episodes, search, favourites, and continue
watching, with saved positions in *film time* (advertising-padded stream
time is not counted).

For films and episodes, DwarfBox can remove Pluto's ad breaks by rewriting
the HLS playlist before playback: it classifies each segment from its
address, keeps only the film segments, and publishes a film-only playlist.
Nothing is remuxed or stored, and the player still streams the original
segments from Pluto. Live channels are unchanged. If the film cannot be
told from the ads confidently, playback falls back to Pluto's original
stream and shows the reason. See [`RESEARCH.md`](RESEARCH.md) for how the
filter was worked out.

## Downloads

The latest builds are attached to
[GitHub Releases](releases/latest):

- **webOS:** `com.velocedigital.plutotv_0.9.23_arm.ipk` — sideload on a
  developer-mode TV with the webOS SDK tools.
- **iOS:** `DwarfBox-iOS-*-unsigned-arm64.ipa` — unsigned ARM64 build. Sign
  it with your own certificate/installer before installing on an iPhone.

On webOS the player tries, in order: **Ad-free** (local streamer re-times
segments), **Ad-free Direct** (TV fetches the film segments itself), then
**Direct** (Pluto's stream, if the film-only playlist cannot be produced
safely).

## Building

Full instructions for both platforms are in [`BUILDING.md`](BUILDING.md).
Short version:

```sh
# webOS (produces dist/webos/com.velocedigital.plutotv_0.9.23_arm.ipk)
npm ci
npm test
npm run build:webos

# iOS (macOS + Xcode 26 + CocoaPods required; see BUILDING.md)
cd apps/ios
npm ci
bundle install
(cd ios && bundle exec pod install)
npm test
npm run ios
```

The iOS unsigned IPA can also be built by the
[Build DwarfBox iOS](.github/workflows/build-ios.yml) GitHub Actions
workflow.

## Repository layout

| Path | Contents |
|---|---|
| `App.js`, `src/` | webOS app (guide, player, TV UI) |
| `apps/ios/` | iOS app (`MobileApp.js`, Xcode project, `FilmPlaylists` host) |
| `packages/core/` | Shared catalogue/session/provider logic and the ad-free filter |
| `webos/` | `appinfo.json`, icons, vendored native module and helper binaries (checksums pinned) |
| `native-integration/` | Native streamer sources (`v0918-adfree`, `v0912`) |
| `scripts/build-webos.sh` | Reproducible webOS `.ipk` packaging |
| `tests/` | Shared filter tests, including a real captured Pluto ad break |

## Documentation

- [`BUILDING.md`](BUILDING.md) — how to compile both versions
- [`RESEARCH.md`](RESEARCH.md) — evidence trail for the ad-free filter:
  captured breaks, catalogue/runner surveys, simulations, bugs and fixes
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — shared-core/platform split
- [`FEATURES.md`](FEATURES.md) — platform feature parity status

## Credits and references

The ad-free filtering was developed from observing Pluto's own traffic
(boot/session calls, catalogue responses, and captured VOD playlists).
Two published projects described the same problem first and are credited
where their rules corroborate ours:

- **Streamlink** — Pluto ad-segment heuristics (`dai.google.com`; `_ad` /
  `_bumper` / `filler` markers):
  <https://github.com/streamlink/streamlink/blob/master/src/streamlink/plugins/pluto.py>
- **yt-dlp PR #11944** — keep the longest segment group by address family;
  do not trust `DISCONTINUITY` tags:
  <https://github.com/yt-dlp/yt-dlp/pull/11944>

See [`RESEARCH.md`](RESEARCH.md#7-references--what-came-from-elsewhere) for
the full reference list, including projects consulted but not used. The app
skeleton derives from a supplied Tubi 0.5.0 baseline; the playlist parsing,
filter, local streamer, and iOS segment hosting are original to this
repository.
