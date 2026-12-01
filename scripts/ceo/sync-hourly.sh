#!/bin/zsh
# CEO dashboard hourly sync (runs on Niko's Mac via launchd until it moves to GitHub Actions).
# Quinos + Solis (incremental, 2-day lookback) → daily tables → anomaly detection; mentions every 3 h.
# Only runs 07:00–23:59 WIB, plus one late pass at 02:00 WIB to catch bills closed after midnight.
set -u
cd /Users/questmotors/strada-brew || exit 1
export PATH="/opt/homebrew/bin:/Users/questmotors/.npm-global/bin:/usr/bin:/bin"
LOG=_private/sync-cron.log
HOUR_WIB=$(TZ=Asia/Jakarta date +%H)
if [[ "$HOUR_WIB" -lt 7 && "$HOUR_WIB" -ne 2 ]]; then exit 0; fi
# Skip if the previous run is still going.
LOCK=_private/.sync.lock
if ! mkdir "$LOCK" 2>/dev/null; then echo "$(TZ=Asia/Jakarta date '+%F %T') skipped: previous run still active" >> $LOG; exit 0; fi
trap 'rmdir "$LOCK"' EXIT

{
  echo "=== $(TZ=Asia/Jakarta date '+%F %T') WIB ==="
  npx tsx sync/quinos.ts    2>&1 | grep -v -i deprecat | grep -E "✗|mismatch|$(TZ=Asia/Jakarta date +%F)" 
  npx tsx sync/solis.ts     2>&1 | grep -v -i deprecat | grep -E "✗|mismatch|$(TZ=Asia/Jakarta date +%F)"
  npx tsx sync/anomalies.ts 2>&1 | grep -v -i deprecat | head -1
  if (( 10#$HOUR_WIB % 3 == 0 )); then npx tsx sync/mentions.ts 2>&1 | grep -v -i deprecat; fi
} >> $LOG 2>&1
