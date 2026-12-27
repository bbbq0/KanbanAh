#!/bin/sh
# Builds the iPhone app and runs its checks in the simulator. Needs a Mac with Xcode 16 or later.
set -e
cd "$(dirname "$0")"
out=../build/ios
id=com.bbbq0.kanbanah
mkdir -p "$out"
xcodebuild -quiet -project KanbanAh.xcodeproj -scheme KanbanAh -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$out/derived" build
device=$(xcrun simctl list devices available | sed -n 's/^ *iPhone.*(\([0-9A-F-]\{36\}\)).*/\1/p' | head -1)
xcrun simctl boot "$device" 2>/dev/null || true
xcrun simctl bootstatus "$device"
xcrun simctl uninstall "$device" $id 2>/dev/null || true
xcrun simctl install "$device" "$out/derived/Build/Products/Debug-iphonesimulator/KanbanAh.app"
result="$(xcrun simctl get_app_container "$device" $id data)/Documents/smoke.txt"

for launch in first second; do
  rm -f "$result"
  xcrun simctl launch --terminate-running-process "$device" $id -smoke
  n=0
  while [ ! -f "$result" ] && [ $n -lt 90 ]; do sleep 1; n=$((n + 1)); done
  sleep 2
  xcrun simctl io "$device" screenshot "$out/$launch.png"
  echo "--- $launch launch"
  cat "$result"
  echo
  grep -q PASSED "$result"
done
