#!/bin/bash
#
# move_window_display.sh <left|right>
# Send the focused window to the left or right display and keep it focused.
# Does nothing if it's already on that display.

case "$1" in
  left)  pick=min_by ;;
  right) pick=max_by ;;
  *) echo "Usage: $0 <left|right>" >&2; exit 1 ;;
esac

target=$(yabai -m query --displays | jq -r "$pick(.frame.x).index")

# Only move real windows, never overlays or panels.
read -r win display < <(yabai -m query --windows --window 2>/dev/null |
  jq -r 'select(.subrole == "AXStandardWindow") | "\(.id) \(.display)"')

[ -z "$win" ] && exit 0
[ "$display" = "$target" ] && exit 0

yabai -m window "$win" --display "$target" || exit 1

# macOS hands focus to another app right after a window changes display,
# so focus the moved window, then check and retry once.
for _ in 1 2; do
  yabai -m window --focus "$win"
  sleep 0.15
  [ "$(yabai -m query --windows --window 2>/dev/null | jq -r '.id')" = "$win" ] && exit 0
done
