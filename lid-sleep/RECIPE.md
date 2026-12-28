# Lid sleep

A native macOS toolbar button showing the actual `pmset` system sleep setting.
The dozing laptop allows sleep; the wide-eyed laptop disables system sleep,
including with the lid closed. Both are original line-drawn SVG icons.
Hover for the explanation; screen readers retain the explicit On/Off label.
This affects battery and charger and persists after Herdr exits. External displays
and other apps can still prevent sleep when this setting allows it.

| Toolbar (`lid-sleep`) | Right-click menu (`lid-sleep-menu`) |
| --- | --- |
| ![Awake laptop icon with a rounded two-hour timer badge](preview.png) | ![Awake for another hour and 42 minutes, with duration choices and Allow sleep now](screenshots/lid-sleep-menu.png) |

Install the `lid-sleep` pack (it includes the `lid-sleep-menu` popup) and add this block beside the project toolbar:

```json
{
  "id": "lid-sleep",
  "type": "block",
  "size": { "px": 44 },
  "resizable": false,
  "content": { "mod": "lid-sleep" }
}
```

Click to toggle. macOS asks for administrator authorization through its normal
dialog; the mod never handles passwords. The label changes only after a fresh
read confirms the setting. An exclamation mark means an error; click to retry.
An hourglass means checking or changing; a question mark means an unknown state.
Readings refresh every 30 seconds while the window is visible. The command
palette also offers **Toggle this Mac's lid sleep**.

Right-click the button to stay awake for 1, 2, 3, 5, 8 or 13 hours. The same
authorization starts a small root timer that turns sleep back on when the time
is up, even if Herdr has quit; it checks the clock every 30 seconds. A badge on
the icon shows the time left (`8h`, then minutes in the last hour), and the menu's
first line says whether a timer, no time limit, or sleep is in effect. Picking another duration replaces the timer, and turning
sleep back on cancels it. The palette offers **Keep this Mac awake for N hours**,
and keys can bind `lid-sleep.awake-3h` (any listed duration) or `lid-sleep.toggle`.
A restart ends the timer but not the setting: the button then shows Off with no
time left, so turn sleep back on by hand.

Access: local `/usr/bin/pmset -g`, `/bin/ps` (to find the timer) and `/usr/bin/osascript`,
which authorizes only `/usr/bin/pmset -a disablesleep 0` or `1`, stopping an earlier
timer with `pkill`, and the timer itself (detached into its own session with `/usr/bin/perl`). No network, credentials or remote hosts.
Enable sleep before packing the Mac in a bag. Other platforms show a disabled
**macOS only** control. Remove the layout block to remove the button; this does
not change the macOS sleep setting.
