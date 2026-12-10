# Rust Drops Rotator (Chrome extension)

Watches one live streamer per team, in the **Rust** category, for 2 hours (you can change this). Then it claims your drops and moves on to the next team. It runs in your normal Chrome, where you're already logged in to Twitch, so it never asks for a password or token.

## Before the event
1. Go to https://www.twitch.tv/drops/campaigns and **link your Rust/Steam account** to the Rust campaign. If you skip this, drops can't be claimed.
2. Make sure you're logged in to Twitch in Chrome.

## Install
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose this `rust-drops-rotator` folder.
3. Pin the extension and click its icon to open the panel.

## Use
- Click **Start**. Keep Chrome open and the PC awake. It's fine if you start before the event goes live: it waits until a streamer on the list is live in Rust.
- It opens a pinned, muted tab and plays one team's stream. If that streamer goes offline or raids someone else, it switches to another live member of the **same team**. The team's timer keeps running.
- When a team reaches the time limit, it opens your drops inventory, clicks every **Claim** button, and moves to the next team. A claim pass also runs every 15 minutes.
- If a team has nobody live in Rust, the extension skips it for now and comes back to it later.
- **Skip team**, **Claim now** and **Reset** are in the panel. You can also turn the TwitchRivals (MP5) channel on or off there.

## AFK mode
Turn on **AFK mode** in the panel when you're leaving the PC. The stream tab then stays the front tab in its window instead of switching back to your tab. Every minute the extension brings it back to the front and un-minimizes the window if needed. An on-screen tab is the most reliable way to keep Twitch counting. Turn it off when you're back at the PC to get the switch-back behavior again.

## Sound (player unmuted, tab silent)
Chrome mutes the stream tab so you hear nothing. The extension then turns on the sound in Twitch's player, so Twitch sees a normal viewer. Chrome only lets a page turn its sound on after you've clicked it. Without that click, the player stays muted and the panel shows "Chrome blocked sound".
- **Quick fix:** click once anywhere inside the stream tab. That works until the stream changes.
- **Permanent fix:** start Chrome with autoplay allowed. Close Chrome completely, right-click your Chrome shortcut, choose Properties, and add this to the end of **Target**, after the closing quote:
  ` --autoplay-policy=no-user-gesture-required`
  Then always open Chrome from that shortcut.

## Tips
- The stream plays in a pinned tab in your main Chrome window. Don't close it. When the stream changes or needs a reload, Chrome switches to that tab until the page loads, plus 2 seconds, so the video starts. Then it switches back to the tab you were on.
- Time only counts while the video is actually playing. If it isn't, the panel shows "⚠ video not playing", and the extension reloads the stream and brings its window forward again.
- Your progress is saved, so restarting Chrome is fine. Click Start again afterward.
- Twitch's own drop progress is what counts. Check https://www.twitch.tv/drops/inventory now and then.
