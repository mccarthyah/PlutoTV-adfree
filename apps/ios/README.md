# DwarfBox for iOS

This folder contains the iOS app: React Native UI in `MobileApp.js`, the
`DwarfBox` Xcode workspace/scheme under `ios/`, and the in-process
playlist host (`ios/DwarfBox/FilmPlaylists.swift` / `.m`) used for ad-free
film playback.

Build, run, and IPA-packaging instructions for this app — including the
unsigned ARM64 release build used by CI — are in the repository-level
[`BUILDING.md`](../../BUILDING.md#ios).

Quick start:

```sh
npm ci
bundle install
(cd ios && bundle exec pod install)
npm test
npm run ios
```

The `android/` folder is leftover React Native template scaffolding and is
not a supported DwarfBox target.
