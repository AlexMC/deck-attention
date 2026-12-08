#!/bin/sh
# Keeps rex-attention.lua running in the background with a LaunchAgent, so Rex publishes what needs you.
#   sh publishers/rex/install.sh              install, or update after moving the repo
#   sh publishers/rex/install.sh --uninstall  stop it and remove the published file
set -eu
label=me.alexcarvalho.deck-attention.rex
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/deck-attention-rex.log"
domain="gui/$(id -u)"

if [ "$(uname -s)" != Darwin ]; then
  echo "This installer uses launchd, so it's macOS only. Elsewhere, run: rex do $here/rex-attention.lua --all" >&2
  exit 1
fi

launchctl bootout "$domain/$label" 2>/dev/null || true
if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$plist" "$HOME/Library/Application Support/deck-attention/sources/com.superlogical.rex.json"
  echo "Rex no longer publishes to deck-attention."
  exit 0
fi

rex_path=$(command -v rex || true)
if [ -z "$rex_path" ]; then
  echo "The rex command isn't on PATH. Open Rex once, or add its CLI to PATH, then rerun." >&2
  exit 1
fi

mkdir -p "$(dirname "$plist")" "$(dirname "$log")"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$rex_path</string>
    <string>do</string>
    <string>$here/rex-attention.lua</string>
    <string>--all</string>
  </array>
  <key>RunAtLoad</key><true/>
  <!-- Rex's server may not be up yet at login, or may restart: try again, but not more than every 30 seconds. -->
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict>
</plist>
PLIST
launchctl bootstrap "$domain" "$plist"
echo "Rex publishes what needs you to deck-attention. Log: $log"
