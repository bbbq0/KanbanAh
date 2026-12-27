#!/bin/sh
# Builds build/KanbanAh-iPhone-unsigned.ipa. Needs a Mac with Xcode 16 or later.
# iPhones only accept signed apps: sign this file before installing it, or open
# KanbanAh.xcodeproj, choose your team under Signing & Capabilities and press Run.
set -e
cd "$(dirname "$0")"
out=../build/ios
rm -rf "$out/ipa"
mkdir -p "$out/ipa/Payload"
xcodebuild -quiet -project KanbanAh.xcodeproj -scheme KanbanAh -configuration Release -sdk iphoneos \
  -destination 'generic/platform=iOS' -derivedDataPath "$out/derived" CODE_SIGNING_ALLOWED=NO build
cp -R "$out/derived/Build/Products/Release-iphoneos/KanbanAh.app" "$out/ipa/Payload/"
(cd "$out/ipa" && zip -qry ../../KanbanAh-iPhone-unsigned.ipa Payload)
echo "Built build/KanbanAh-iPhone-unsigned.ipa"
