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
for _ in $(seq 1 480); do
  sleep 5
  grep -a "AUDIOX-SELFTEST" smoke/console.txt | sed 's/.*AUDIOX-SELFTEST/>/' > smoke/result.txt
  total=$(wc -l < smoke/result.txt); [ "$total" -gt "$shown" ] && tail -n +$((shown + 1)) smoke/result.txt; shown=$total
  if [ $shot = 0 ] && grep -q SAVE_REQUESTED smoke/result.txt; then sleep 8; xcrun simctl io "$DEVICE" screenshot smoke/save-dialog.png; shot=1; fi
  grep -qE "DONE_ALL|FAILED" smoke/result.txt && break
  kill -0 $LAUNCH 2>/dev/null || { echo "APP PROCESS DIED"; break; }
done
xcrun simctl io "$DEVICE" screenshot smoke/end.png
grep -av "AUDIOX-SELFTEST" smoke/console.txt | tail -20
grep -q DONE_MAIN smoke/result.txt || exit 1
[ "${EXPECT_NATIVE:-1}" = 0 ] || grep 'RESULT auto wav' smoke/result.txt | grep -q 'motor nativo' || { echo "native engine was not used"; exit 1; }
grep -q DONE_ALL smoke/result.txt || echo "::warning::accelerator (experimental) run did not finish"
