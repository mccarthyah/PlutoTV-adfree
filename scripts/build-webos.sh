#!/usr/bin/env bash
# Build the webOS .ipk from a clean checkout.
#
# Outputs dist/webos/com.velocedigital.plutotv_<version>_arm.ipk by default.
# Override the output directory with WEBOS_OUT_DIR.
# Set BUILD_WEBOS_REBUILD_STREAMER=1 (requires Docker Buildx) to rebuild the
# ARM pluto-streamer binary from native-integration/v0918-adfree instead of
# using the vendored webos/bin/pluto-streamer.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export COPYFILE_DISABLE=1

APP_ID="$(node -p "require('./webos/appinfo.json').id")"
VERSION="$(node -p "require('./webos/appinfo.json').version")"
OUT_DIR="${WEBOS_OUT_DIR:-$ROOT/dist/webos}"
IPK="$OUT_DIR/${APP_ID}_${VERSION}_arm.ipk"

BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/dwarfbox-webos.XXXXXX")"
trap 'rm -rf "$BUILD_DIR"' EXIT

PKG_DIR="$BUILD_DIR/pkg"
APP_STAGE="$BUILD_DIR/app/$APP_ID"
CONTROL_STAGE="$BUILD_DIR/control"
mkdir -p \
  "$OUT_DIR" \
  "$APP_STAGE/lib/modules" \
  "$APP_STAGE/assets" \
  "$PKG_DIR/usr/palm/applications" \
  "$PKG_DIR/usr/palm/packages/$APP_ID" \
  "$CONTROL_STAGE"

if [ ! -x "node_modules/.bin/react-native" ]; then
  echo "Installing root dependencies..."
  npm ci
fi

# Fail fast if the vendored ARM helper binaries have been corrupted/replaced.
if command -v sha256sum >/dev/null 2>&1; then
  (cd webos/bin && sha256sum -c SHA256SUMS)
elif command -v shasum >/dev/null 2>&1; then
  (cd webos/bin && shasum -a 256 -c SHA256SUMS)
else
  echo "WARNING: neither sha256sum nor shasum found; skipping webos/bin checksum verification." >&2
fi

echo "Bundling webOS JavaScript..."
npx react-native bundle \
  --platform webos \
  --dev true \
  --minify false \
  --entry-file index.js \
  --bundle-output "$BUILD_DIR/index.jsbundle" \
  --assets-dest "$BUILD_DIR/metro-assets"
cp -R "$BUILD_DIR/metro-assets/assets/." "$APP_STAGE/assets/"

case "$(uname -s)" in
  Linux) HERMESC="node_modules/hermes-compiler/hermesc/linux64-bin/hermesc" ;;
  Darwin) HERMESC="node_modules/hermes-compiler/hermesc/osx-bin/hermesc" ;;
  *) echo "Unsupported host OS: $(uname -s)" >&2; exit 1 ;;
esac

echo "Compiling Hermes bytecode..."
"$HERMESC" -emit-binary -O -w \
  -out "$APP_STAGE/index.hbc" \
  "$BUILD_DIR/index.jsbundle"

cp webos/appinfo.json "$APP_STAGE/appinfo.json"
cp webos/icon.png "$APP_STAGE/icon.png"
cp webos/largeIcon.png "$APP_STAGE/largeIcon.png"
cp node_modules/react-native-webos-core/runtime/rnwebos "$APP_STAGE/rnwebos"
cp webos/modules/libdwarfbox_streamer.so "$APP_STAGE/lib/modules/libdwarfbox_streamer.so"
cp webos/bin/ffmpeg "$APP_STAGE/ffmpeg"
cp webos/bin/ffprobe "$APP_STAGE/ffprobe"

if [ "${BUILD_WEBOS_REBUILD_STREAMER:-0}" = "1" ]; then
  echo "Rebuilding ARM pluto-streamer with Docker Buildx..."
  STREAMER_OUT="$BUILD_DIR/streamer-out"
  mkdir -p "$STREAMER_OUT"
  docker buildx build \
    --platform linux/arm/v7 \
    --output "type=local,dest=$STREAMER_OUT" \
    "$ROOT/native-integration/v0918-adfree"
  cp "$STREAMER_OUT/pluto-streamer" "$APP_STAGE/pluto-streamer"
else
  cp webos/bin/pluto-streamer "$APP_STAGE/pluto-streamer"
fi

chmod +x \
  "$APP_STAGE/rnwebos" \
  "$APP_STAGE/ffmpeg" \
  "$APP_STAGE/ffprobe" \
  "$APP_STAGE/pluto-streamer"

cat > "$PKG_DIR/usr/palm/packages/$APP_ID/packageinfo.json" <<EOF
{
  "id": "$APP_ID",
  "version": "$VERSION",
  "app": "$APP_ID"
}
EOF

cp -R "$APP_STAGE" "$PKG_DIR/usr/palm/applications/$APP_ID"

INSTALLED_SIZE="$(find "$PKG_DIR" -type f -exec cat {} + | wc -c | tr -d ' ')"
cat > "$CONTROL_STAGE/control" <<EOF
Package: $APP_ID
Version: $VERSION
Section: misc
Priority: optional
Architecture: arm
Installed-Size: $INSTALLED_SIZE
Maintainer: N/A <nobody@example.com>
Description: This is a webOS application.
webOS-Package-Format-Version: 2
webOS-Packager-Version: x.y.x
EOF

printf '2.0\n' > "$BUILD_DIR/debian-binary"
(cd "$CONTROL_STAGE" && tar -czf "$BUILD_DIR/control.tar.gz" control)
(cd "$PKG_DIR" && tar -czf "$BUILD_DIR/data.tar.gz" usr)
(cd "$BUILD_DIR" && rm -f "$IPK" && ar rcs "$IPK" debian-binary control.tar.gz data.tar.gz)

ar t "$IPK"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$IPK"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$IPK"
fi
echo "Built $IPK"
