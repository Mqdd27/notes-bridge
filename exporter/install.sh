#!/bin/bash
# Install a LaunchAgent that runs the exporter every 5 minutes and at login.
# launchd may not read ~/Documents, ~/Desktop or iCloud Drive, so the exporter
# is copied out of the repo. Re-run after updating the exporter or .env.
set -euo pipefail
LABEL="${NOTES_BRIDGE_LABEL:-local.notes-bridge}"
SRC="$(cd "$(dirname "$0")" && pwd)"
BIN="$HOME/Library/Application Support/notes-bridge/bin"
RUN="$BIN/run.sh"

mkdir -p "$BIN"
cp "$SRC/run.sh" "$SRC/notes-export.js" "$BIN/"
if [ -f "$SRC/.env" ]; then cp "$SRC/.env" "$BIN/.env" && chmod 600 "$BIN/.env"; fi
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$RUN</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF
plutil -lint -s "$PLIST"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "installed $PLIST (runs every 5 min; log: ~/Library/Logs/notes-bridge.log)"
