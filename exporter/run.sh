#!/bin/bash
# Wrapper: run the exporter and append output to the log.
# Usage: exporter/run.sh [--dry-run] [--full]
set -o pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="${NOTES_BRIDGE_LOG:-$HOME/Library/Logs/notes-bridge.log}"
STATE_DIR="$HOME/Library/Application Support/notes-bridge"
FAILS="$STATE_DIR/failures"
mkdir -p "$(dirname "$LOG")" "$STATE_DIR"
cd "$DIR" || exit 1
# Local config (NOTES_BRIDGE_URL etc.), not committed.
# shellcheck disable=SC1091
[ -f "$DIR/.env" ] && set -a && . "$DIR/.env" && set +a

# Keep the log under 1 MB: drop the older half.
if [ "$(/usr/bin/stat -f %z "$LOG" 2>/dev/null || echo 0)" -gt 1048576 ]; then
  tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

{
  echo "--- $(date '+%Y-%m-%d %H:%M:%S') $*"
  /usr/bin/osascript -l JavaScript "$DIR/notes-export.js" "$@" 2>&1
} | tee -a "$LOG"
status=$?

# Notify once, on the third failure in a row.
if [ $status -eq 0 ]; then
  rm -f "$FAILS"
else
  n=$(( $(cat "$FAILS" 2>/dev/null || echo 0) + 1 ))
  echo $n > "$FAILS"
  [ $n -eq 3 ] && /usr/bin/osascript -e "display notification \"Sync failed 3 times in a row. See $LOG\" with title \"notes-bridge\""
fi
exit $status
