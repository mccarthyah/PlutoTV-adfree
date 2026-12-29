# Building DwarfBox

DwarfBox ships for two platforms from this one repository:

| Platform | Source | Current version | Build output |
|---|---|---:|---|
| LG webOS TV | repository root (`App.js`, `src/`, `packages/core/`) | **0.9.23** (`webos/appinfo.json`) | `.ipk` |
| iOS | [`apps/ios/`](apps/ios/) | **0.1.8** (`MARKETING_VERSION` in the Xcode project) | unsigned ARM64 `.ipa` |

The ad-free VOD filter is shared between the platforms in
`packages/core/services/adfree.js`. See [`RESEARCH.md`](RESEARCH.md) for how
it was worked out, and [`ARCHITECTURE.md`](ARCHITECTURE.md) for the layout.

---

## Common prerequisites

- Git
- Node.js **24** (see [`.nvmrc`](.nvmrc)) and npm
- Platform tools described below

Clone and install the webOS/root dependencies once:

```sh
git clone https://github.com/mccarthyah/PlutoTV-adfree.git
cd PlutoTV-adfree
npm ci
```

Run the shared filter tests before packaging either platform:

```sh
npm test
```

---

## webOS

### Prerequisites

- Linux or macOS with `bash`, `tar`, and `ar` (the packaging step is tested
  on Linux; on macOS use the same commands in a Linux/WSL environment if your
  `ar` produces BSD-style archives)
- Node.js 24 and npm
- Optional, only for installing/launching on a TV or emulator: the LG webOS
  SDK command-line tools (`ares-install`, `ares-launch`)
- Optional, only if rebuilding the native streamer binary: Docker with
  Buildx

### Build the `.ipk`

```sh
npm ci
npm test
npm run build:webos
```

Output:

```text
dist/webos/com.velocedigital.plutotv_0.9.23_arm.ipk
```

`scripts/build-webos.sh` does the following:

1. Verifies the vendored ARM helper binaries in `webos/bin/` against
   `webos/bin/SHA256SUMS`.
2. Bundles the React Native app for the `webos` platform.
3. Compiles the bundle to Hermes bytecode (`index.hbc`) with the
   `hermesc` shipped in `node_modules/hermes-compiler`.
4. Stages the package using the same layout as the previously shipped
   packages:
   - `rnwebos` host binary from `node_modules/react-native-webos-core`
   - `lib/modules/libdwarfbox_streamer.so` (vendored in `webos/modules/`)
   - `ffmpeg`, `ffprobe`, and `pluto-streamer` (vendored in `webos/bin/`)
   - `appinfo.json`, `icon.png`, and `largeIcon.png` from `webos/`
   - Metro assets and `packageinfo.json`
5. Assembles the Debian-style `.ipk` (`debian-binary`, `control.tar.gz`,
   `data.tar.gz`) and prints its SHA-256.

Verify a built package with:

```sh
ar t dist/webos/com.velocedigital.plutotv_0.9.23_arm.ipk
sha256sum dist/webos/com.velocedigital.plutotv_0.9.23_arm.ipk
```

### Vendored native binaries

A normal webOS build compiles the JavaScript/Hermes payload and packages
the ARM32 runtime pieces that are not produced by the npm install:

| File | Source / rebuilding |
|---|---|
| `node_modules/react-native-webos-core/runtime/rnwebos` | Installed by `npm ci` from the lockfile. |
| `webos/modules/libdwarfbox_streamer.so` | Prebuilt ARM32 native module. Source is retained in `native-integration/v0912/source/`; rebuilding it requires the webOS SDK CMake toolchain. |
| `webos/bin/pluto-streamer` | Built from `native-integration/v0918-adfree/streamer.c`. The vendored copy is used by default so packaging is reproducible without Docker. |
| `webos/bin/ffmpeg`, `webos/bin/ffprobe` | Prebuilt ARM32 FFmpeg binaries used by the streamer. Checksums are pinned in `webos/bin/SHA256SUMS`. |

Important version pairing: `src/services/nativeStreamer.js` expects the
local service to report version **0.9.18** and the native module to report
**0.9.12**. Do not mix in a `pluto-streamer` built from a different source
revision without updating those expectations.

To rebuild `pluto-streamer` for ARMv7 with Docker Buildx instead of using
the vendored binary:

```sh
docker buildx build \
  --platform linux/arm/v7 \
  --output type=local,dest=/tmp/pluto-streamer-out \
  native-integration/v0918-adfree
```

Or let the packaging script do it:

```sh
BUILD_WEBOS_REBUILD_STREAMER=1 npm run build:webos
```

If you replace a vendored binary, regenerate its checksum line in
`webos/bin/SHA256SUMS`.

### Install on a TV/emulator (optional)

With the webOS SDK tools and a configured device/emulator:

```sh
ares-install --device <device> dist/webos/com.velocedigital.plutotv_0.9.23_arm.ipk
ares-launch --device <device> com.velocedigital.plutotv
```

---

## iOS

### Prerequisites

- macOS with **Xcode 26** (the GitHub Actions workflow requires Xcode 26)
- Node.js 24 and npm
- Ruby/Bundler and CocoaPods (via the `Gemfile` in `apps/ios/`)

The iOS app uses the in-process playlist host in
`apps/ios/ios/DwarfBox/FilmPlaylists.swift` / `.m`. Those files are already
part of `DwarfBox.xcodeproj`; do not regenerate the React Native app or
recreate the Xcode project.

### Set up and test

```sh
cd apps/ios
npm ci
bundle install
(cd ios && bundle exec pod install)
npm test
```

Validate the production JavaScript bundle (the same check CI runs):

```sh
npx react-native bundle \
  --platform ios \
  --dev false \
  --entry-file index.js \
  --bundle-output /tmp/DwarfBox-main.jsbundle \
  --assets-dest /tmp/DwarfBox-assets
```

### Run locally

With an iOS simulator or a connected device:

```sh
cd apps/ios
npm run ios
```

Or open the workspace in Xcode, select the `DwarfBox` scheme and a
simulator/device, and run. For a physical device, select your Apple
developer team under Signing & Capabilities so Xcode can sign the app for
your device.

### Build an unsigned ARM64 IPA (release/CI style)

This matches `.github/workflows/build-ios.yml`: a Release, device (`iphoneos`)
build for ARM64 with code signing disabled. The resulting `.ipa` is
**unsigned** and must be signed by the installer/sideloading tool before it
can be installed on an iPhone.

From the repository root:

```sh
cd apps/ios
npm ci
bundle install
(cd ios && bundle exec pod install)

BUILD_DIR="$(mktemp -d)"
xcodebuild \
  -workspace ios/DwarfBox.xcworkspace \
  -scheme DwarfBox \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$BUILD_DIR/DerivedData" \
  CURRENT_PROJECT_VERSION="${CURRENT_PROJECT_VERSION:-1}" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=NO \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build

APP="$BUILD_DIR/DerivedData/Build/Products/Release-iphoneos/DwarfBox.app"
mkdir -p dist/Payload
ditto "$APP" dist/Payload/DwarfBox.app
(cd dist && zip -qry DwarfBox-iOS-unsigned-arm64.ipa Payload)
ls -lh dist/DwarfBox-iOS-unsigned-arm64.ipa
```

Notes:

- The marketing version (**0.1.8**) comes from `MARKETING_VERSION` in
  `apps/ios/ios/DwarfBox.xcodeproj/project.pbxproj`. `CURRENT_PROJECT_VERSION`
  above becomes `CFBundleVersion`.
- CI overwrites `apps/ios/buildInfo.json` with the commit/run number and
  uploads the `.ipa` as the `DwarfBox-iOS-unsigned-arm64` artifact.
- The workflow runs on pushes to `main` that touch the iOS/shared-core
  paths, and can also be started manually with **Actions → Build DwarfBox
  iOS → Run workflow**.

### Install an unsigned IPA (optional)

An unsigned IPA cannot be installed directly. Sign it with your own
certificate first (for example by opening the project in Xcode with your
team selected, or with a sideloading tool that signs with your Apple ID),
then install the signed `.ipa`.

---

## Cutting a release

1. Bump versions consistently:
   - webOS: `webos/appinfo.json`, the `VERSION` constant in `App.js`, and the
     root `package.json` version (then run
     `npm install --package-lock-only --ignore-scripts`).
   - iOS: `MARKETING_VERSION` in
     `apps/ios/ios/DwarfBox.xcodeproj/project.pbxproj` (Debug and Release)
     and the generated `buildInfo.json` version string in
     `.github/workflows/build-ios.yml`.
2. Run `npm test` at the root and `npm test` in `apps/ios/`.
3. Build both artifacts (`npm run build:webos`, and the iOS build above or
   the GitHub Actions workflow).
4. Smoke-test playback on real hardware if available — compilation alone
   does not prove on-device playback.
5. Tag the release as `v<webOS-version>` (for example `v0.9.23`; note the
   iOS version in the release title/notes if it differs) and attach the
   `.ipk`, the `.ipa`, and a `SHA256SUMS` file.

Built packages are intentionally not tracked in Git: `dist/` and `*.ipk` /
`*.ipa` are ignored. Publish them as GitHub Release assets instead.
