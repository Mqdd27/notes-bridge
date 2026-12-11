#!/bin/bash
# Remove the LaunchAgent. Keeps the log and sync state.
LABEL="${NOTES_BRIDGE_LABEL:-local.notes-bridge}"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
rm -rf "$HOME/Library/Application Support/notes-bridge/bin"
echo "uninstalled $LABEL"
