#!/bin/zsh
# Live preview of the SwiftUI phone app in the iOS Simulator: build, install, launch, then rebuild and relaunch
# every time a Swift file under ThreePace/ changes. Usage:
#   packages/ios/scripts/dev.sh [simulator name] [server url]
# Defaults: "iPhone 18 Pro Max", http://127.0.0.1:19300 (the Mac's own 3pace server; the simulator shares localhost).
set -u
cd "${0:A:h}/.."

SIM="${1:-iPhone 18 Pro Max}"
SERVER="${2:-http://127.0.0.1:19300}"
BUNDLE=io.3pace.mobile
DERIVED=build/derived
APP="$DERIVED/Build/Products/Debug-iphonesimulator/ThreePace.app"
STAMP=build/.last-build
mkdir -p build

xcrun simctl boot "$SIM" 2>/dev/null || true

build_and_run() {
  echo "[ios-dev] $(date +%H:%M:%S) building…"
  xcodegen generate --quiet || return 1
  if ! xcodebuild -project ThreePace.xcodeproj -scheme ThreePace -configuration Debug \
      -destination "platform=iOS Simulator,name=$SIM" -derivedDataPath "$DERIVED" \
      CODE_SIGNING_ALLOWED=NO -quiet build 2>&1 | grep -E "error:|warning: unre|BUILD" ; then :; fi
  if [[ ! -d "$APP" ]]; then echo "[ios-dev] build failed"; return 1; fi
  touch "$STAMP"
  xcrun simctl terminate "$SIM" "$BUNDLE" 2>/dev/null || true
  xcrun simctl install "$SIM" "$APP" && xcrun simctl launch "$SIM" "$BUNDLE" -serverURL "$SERVER" >/dev/null \
    && echo "[ios-dev] $(date +%H:%M:%S) running on $SIM → $SERVER"
}

build_and_run
[[ "${ONCE:-0}" == "1" ]] && exit 0

echo "[ios-dev] watching ThreePace/ for changes (Ctrl-C to stop)"
while true; do
  sleep 1
  if [[ -n "$(find ThreePace -name '*.swift' -newer "$STAMP" -print -quit)" ]]; then
    build_and_run
  fi
done
