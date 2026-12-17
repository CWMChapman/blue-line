#!/bin/sh
# Builds Blue Line as a Tizen web app, signs it, and installs and launches it on a Samsung TV.
#
#   TIZEN_PROFILE  Samsung certificate profile made in Tizen Studio's Certificate Manager
#   TV_TARGET      the TV's sdb serial, as `sdb devices` lists it (for example 192.168.1.20:26101)
#   TIZEN_STUDIO   Tizen Studio folder (default ~/tizen-studio)
set -eu

: "${TIZEN_PROFILE:?Set TIZEN_PROFILE to a Samsung certificate profile}"
: "${TV_TARGET:?Set TV_TARGET to the TV serial from sdb devices}"
TIZEN="${TIZEN_STUDIO:-$HOME/tizen-studio}/tools/ide/bin/tizen"
APP_ID=BlueLine01.BlueLine
OUT=dist-tv
WGT=BlueLine.wgt

cd "$(dirname "$0")/.."
npm run build:tv
cp tizen/config.xml tizen/icon.png "$OUT/"

"$TIZEN" package -t wgt -s "$TIZEN_PROFILE" -- "$OUT"
# The package is named after the app ("Blue Line.wgt"), and the TV fails to
# install a package whose file name has a space in it.
mv "$OUT/Blue Line.wgt" "$WGT"

# The tizen CLI can exit 0 after a failed install, so check what it printed.
log=$("$TIZEN" install -n "$WGT" -t "$TV_TARGET" 2>&1) || true
printf '%s\n' "$log"
case "$log" in
  *"successfully installed"*) ;;
  *) echo "Install failed." >&2; exit 1 ;;
esac

"$TIZEN" run -p "$APP_ID" -t "$TV_TARGET"
