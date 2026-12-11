#!/bin/bash
# Wrapper: run the exporter and append output to the log.
# Usage: exporter/run.sh [--dry-run] [--full]
set -o pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="${NOTES_BRIDGE_LOG:-$HOME/Library/Logs/notes-bridge.log}"
mkdir -p "$(dirname "$LOG")"
cd "$DIR" || exit 1
# Local config (NOTES_BRIDGE_URL etc.), not committed.
[ -f "$DIR/.env" ] && set -a && . "$DIR/.env" && set +a
{
  echo "--- $(date '+%Y-%m-%d %H:%M:%S') $*"
  /usr/bin/osascript -l JavaScript "$DIR/notes-export.js" "$@" 2>&1
} | tee -a "$LOG"
