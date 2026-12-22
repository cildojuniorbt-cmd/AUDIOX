#!/bin/bash
# Used by .github/workflows/mobile-smoke.yml with the emulator running and app.apk built with VITE_SELFTEST=1.
set -u
mkdir -p smoke
adb install -r app.apk || exit 1
adb logcat -G 16M; adb logcat -c
adb logcat -v time > smoke/logcat.txt &
adb shell monkey -p com.nexusworks.audiox -c android.intent.category.LAUNCHER 1 > /dev/null
shown=0; tapped=0
for _ in $(seq 1 300); do
  sleep 5
  grep -a "AUDIOX-SELFTEST" smoke/logcat.txt | sed 's/.*AUDIOX-SELFTEST/>/' > smoke/result.txt
  total=$(wc -l < smoke/result.txt); [ "$total" -gt "$shown" ] && tail -n +$((shown + 1)) smoke/result.txt; shown=$total
  if [ $tapped = 0 ] && grep -q SAVE_REQUESTED smoke/result.txt; then
    sleep 6; adb exec-out screencap -p > smoke/save-dialog.png
    adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1; adb pull /sdcard/ui.xml smoke/ui.xml > /dev/null 2>&1
    point=$(python3 -c "
import re
for node in re.findall(r'<node[^>]*>', open('smoke/ui.xml').read()):
    if re.search(r'text=\"save\"', node, re.I):
        a, b, c, d = map(int, re.search(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node).groups()); print((a + c) // 2, (b + d) // 2); break")
    echo "tap save at: $point"; [ -n "$point" ] && adb shell input tap $point && tapped=1
    sleep 8; adb exec-out screencap -p > smoke/after-save.png; adb shell ls -l /sdcard/Download/ | tee smoke/downloads.txt
  fi
  grep -qE "DONE_ALL|FAILED" smoke/result.txt && break
  if ! adb shell pidof com.nexusworks.audiox > /dev/null; then echo "APP PROCESS DIED"; echo DIED >> smoke/died.txt; break; fi
done
grep -aE "FATAL|Fatal signal|lowmemorykiller.*audiox" smoke/logcat.txt | head -20
grep -q DONE_MAIN smoke/result.txt || exit 1
grep 'RESULT auto wav' smoke/result.txt | grep -q 'motor nativo' || { echo "native engine was not used"; exit 1; }
grep -q 'NOTICE Arquivo salvo' smoke/result.txt || { echo "saving did not work"; exit 1; }
grep -q DONE_ALL smoke/result.txt || echo "::warning::accelerator (experimental) run did not finish"
