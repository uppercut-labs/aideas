#!/bin/sh
# Runs a command inside the logged-in user's GUI session on macOS and waits for it, for checks
# that need the login keychain (AID-008, LEFTOVERS row 22). Over SSH the login keychain is
# locked; a LaunchAgent bootstrapped into gui/<uid> runs in the GUI session, where it is unlocked.
#
#   cli/scripts/gui-session.sh <work folder> <command> [arguments...]
#
# The work folder holds the LaunchAgent's plist, the command's log and its exit code. If the work
# folder has a file `secrets.env` (mode 600, NAME=value lines), the command runs with those
# variables exported, and the file is deleted as soon as they are read. The command's output is
# printed when it ends, and this script exits with its exit code. It waits at most
# GUI_SESSION_TIMEOUT seconds (default 900), then removes the LaunchAgent.
#
# Needs a user logged in at the Mac's console (`who` shows "console"). No sudo.
set -eu

if [ "$#" -lt 2 ]; then
  echo "usage: $0 <work folder> <command> [arguments...]" >&2
  exit 2
fi
work=$(cd "$1" && pwd)
shift
uid=$(id -u)
label="com.uppercut-labs.aideas.gui-session.$$"
plist="$work/gui-session.plist"
runner="$work/gui-session-run.sh"
log="$work/gui-session.log"
code="$work/gui-session.exit"
rm -f "$log" "$code"

# The runner script carries the command, quoted for sh, so no argument is reinterpreted.
{
  echo '#!/bin/sh'
  echo "cd '$work' || exit 97"
  echo "if [ -f secrets.env ]; then set -a; . ./secrets.env; set +a; rm -f secrets.env; fi"
  printf 'exec'
  for arg in "$@"; do
    printf " '%s'" "$(printf '%s' "$arg" | sed "s/'/'\\\\''/g")"
  done
  echo
} > "$runner"
chmod 700 "$runner"

cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array>
<string>/bin/sh</string><string>-c</string>
<string>'$runner' &gt; '$log' 2&gt;&amp;1; echo \$? &gt; '$code'</string>
</array>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>$PATH</string>
<key>HOME</key><string>$HOME</string>
</dict>
<key>RunAtLoad</key><true/>
</dict></plist>
EOF

launchctl bootstrap "gui/$uid" "$plist"
waited=0
limit=${GUI_SESSION_TIMEOUT:-900}
while [ ! -s "$code" ] && [ "$waited" -lt "$limit" ]; do
  sleep 2
  waited=$((waited + 2))
done
launchctl bootout "gui/$uid/$label" 2>/dev/null || true
rm -f "$work/secrets.env"
cat "$log" 2>/dev/null || true
if [ ! -s "$code" ]; then
  echo "The command did not finish within $limit seconds." >&2
  exit 124
fi
exit "$(cat "$code")"
