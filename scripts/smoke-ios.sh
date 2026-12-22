#!/bin/bash
# Used by .github/workflows/mobile-smoke.yml after building the simulator app with VITE_SELFTEST=1.
set -u
mkdir -p smoke
APP=$(find build/ios/Build/Products -maxdepth 2 -name '*.app' -type d | head -1)
DEVICE=$(xcrun simctl list devices available | grep -E "iPhone 1[5-9]" | head -1 | grep -oE "[0-9A-F-]{36}")
echo "app=$APP device=$DEVICE"
xcrun simctl boot "$DEVICE"; xcrun simctl bootstatus "$DEVICE" -b > /dev/null
xcrun simctl install "$DEVICE" "$APP" || exit 1
xcrun simctl launch --console "$DEVICE" com.nexusworks.audiox > smoke/console.txt 2>&1 &
LAUNCH=$!
shown=0; shot=0
for i in $(seq 1 480); do
  sleep 5
  FILE=$(find "$(xcrun simctl get_app_container "$DEVICE" com.nexusworks.audiox data)" -name selftest.txt 2>/dev/null | head -1)
  [ -n "$FILE" ] && cp "$FILE" smoke/raw.txt
  [ $i -gt 60 ] && [ ! -s smoke/raw.txt ] && { echo "the app never reported"; break; }
  touch smoke/raw.txt; grep -a "AUDIOX-SELFTEST" smoke/raw.txt | sed 's/.*AUDIOX-SELFTEST/>/' > smoke/result.txt
  total=$(wc -l < smoke/result.txt); [ "$total" -gt "$shown" ] && tail -n +$((shown + 1)) smoke/result.txt; shown=$total
  if [ $shot = 0 ] && grep -q SAVE_REQUESTED smoke/result.txt; then sleep 8; xcrun simctl io "$DEVICE" screenshot smoke/save-dialog.png; shot=1; fi
  grep -qE "DONE_ALL|FAILED" smoke/result.txt && break
  kill -0 $LAUNCH 2>/dev/null || { echo "APP PROCESS DIED"; break; }
done
xcrun simctl io "$DEVICE" screenshot smoke/end.png
# Small copies in the log, for whoever cannot download the artifact.
for shot_file in smoke/save-dialog.png smoke/end.png; do
  [ -f $shot_file ] || continue
  sips -s format jpeg -s formatOptions 45 -Z 700 $shot_file --out smoke/small.jpg > /dev/null
  echo "IMG $shot_file $(base64 -i smoke/small.jpg | tr -d '\n')"
done
xcrun simctl spawn "$DEVICE" log show --last 50m --style compact --predicate 'process == "AUDIOX" AND (messageType == error OR messageType == fault)' 2>/dev/null | tail -25 | cut -c1-300
grep -av "AUDIOX-SELFTEST" smoke/console.txt | tail -20
grep -q DONE_MAIN smoke/result.txt || exit 1
[ "${EXPECT_NATIVE:-1}" = 0 ] || grep 'RESULT auto wav' smoke/result.txt | grep -q 'motor nativo' || { echo "native engine was not used"; exit 1; }
grep -q DONE_ALL smoke/result.txt || echo "::warning::accelerator (experimental) run did not finish"
