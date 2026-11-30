#!/usr/bin/env bash
# Atlas follow-up on this Mac: morning/evening/weekly digests and one reminder per open loop in
# Apple Reminders (list "Atlas", synced to the iPhone). No Claude call, no payment.
# Safe to run again. macOS asks once to allow controlling Reminders.
set -euo pipefail
HOME_DIR="$HOME/Atlas"; APP="$HOME_DIR/app"
PLIST="$HOME/Library/LaunchAgents/com.atlas.followup.plist"
PY="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$HOME/Library/LaunchAgents/com.atlas.folder.plist" 2>/dev/null || command -v python3)"
[ -f "$HOME_DIR/followup.json" ] || cat > "$HOME_DIR/followup.json" <<J
{"list": "Atlas", "interval_seconds": 60,
 "schedule": {"morning": {"time": "07:00", "days": [0,1,2,3,4,5]},
              "evening": {"time": "19:00", "days": [0,1,2,3,4,5]},
              "weekly":  {"time": "18:00", "days": [6]}}}
J
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.atlas.followup</string>
  <key>ProgramArguments</key><array>
    <string>$PY</string><string>-m</string><string>atlas.followup</string>
    <string>--db</string><string>$HOME_DIR/atlas.db</string>
  </array>
  <key>WorkingDirectory</key><string>$APP</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME_DIR/logs/followup.log</string>
  <key>StandardErrorPath</key><string>$HOME_DIR/logs/followup.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/com.atlas.followup" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 3
launchctl print "gui/$(id -u)/com.atlas.followup" | grep -E "state =" || true
echo "follow-up log: $HOME_DIR/logs/followup.log   ledger: $HOME_DIR/followup.db   texts: $HOME_DIR/digests/"
