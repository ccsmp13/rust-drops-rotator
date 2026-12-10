// Runs on every twitch.tv page, but only acts in the tabs the extension opened.
// Asks a few times, in case the page loaded before the extension finished saving which tab is which.
(async () => {
  for (let i = 0; i < 6; i++) {
    let role = null;
    try { role = await chrome.runtime.sendMessage({ type: "role" }); } catch {}
    if (role === "watch") return runWatch();
    if (role === "claim") return runClaim();
    await new Promise((r) => setTimeout(r, 5000));
  }
})();

function click(el) { if (el) { el.click(); return true; } return false; }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Finds a spot on the page where a click does nothing: not on a link, button, text box,
// the video player (a click there pauses it) or the chat box.
function safeClickPoint() {
  const unsafe =
    'a, button, input, textarea, select, video, label, [role="button"], [role="link"], [role="tab"], ' +
    '[contenteditable], [tabindex], [data-a-target="video-player"], .video-player, .chat-input, .chat-wysiwyg-input';
  const W = innerWidth, H = innerHeight;
  for (const fy of [0.97, 0.93, 0.88, 0.8, 0.7, 0.5, 0.3]) {
    for (const fx of [0.5, 0.35, 0.65, 0.2, 0.05, 0.8]) {
      const x = Math.round(W * fx), y = Math.round(H * fy);
      const el = document.elementFromPoint(x, y);
      if (el && el !== document.documentElement && !el.closest(unsafe)) return { x, y };
    }
  }
  return null;
}

function runWatch() {
  // Chrome mutes this whole tab, so you hear nothing — but Twitch can't see that. What Twitch
  // CAN see is its own player's mute button. So we turn the player's sound on.
  // Chrome may refuse sound until you've clicked the page once; then we go back to a muted
  // player (so the video keeps playing) and report it in the panel.
  // Only ONE attempt per page load, so you don't see it flip back and forth. A real click
  // by you anywhere on the page gives Chrome's permission and allows one more attempt.
  let soundBlocked = false;
  let unmuteTried = false;
  let reported = false; // the extension keeps this tab in front until we report a final result
  let busy = false;
  document.addEventListener("pointerdown", () => { soundBlocked = false; unmuteTried = false; reported = false; }, true);

  const report = (note) => {
    if (reported) return;
    reported = true;
    chrome.runtime.sendMessage({ type: "soundResult", note }).catch(() => {});
  };

  const tryUnmute = async () => {
    if (busy) return;
    busy = true;
    try { await tryUnmuteOnce(); } finally { busy = false; }
  };

  const tryUnmuteOnce = async () => {
    const { unmutePlayer = true, soundNeedsClick = false, autoClickSound = true } =
      await chrome.storage.local.get(["unmutePlayer", "soundNeedsClick", "autoClickSound"]);
    let v = document.querySelector("video");
    if (!unmutePlayer) return report("unmuting is turned off in the panel");
    if (!v || v.paused || v.readyState < 3) return; // not playing yet: try again in 2s
    if (!(v.muted || v.volume === 0)) return report("player sound already on ✓");
    if (unmuteTried) return;
    const isActivated = () => !!(navigator.userActivation && navigator.userActivation.hasBeenActive);
    // No click on this page yet: have the extension click a blank spot for you.
    if (!isActivated() && autoClickSound) {
      const pt = safeClickPoint();
      if (pt) {
        try { await chrome.runtime.sendMessage({ type: "trustedClick", x: pt.x, y: pt.y }); } catch {}
        await sleep(300);
      }
    }
    const activated = isActivated();
    // Chrome already refused once ("Unmuting failed … user didn't interact with the document")
    // and nobody has clicked this page: don't try, because trying makes Chrome pause the video.
    if (soundNeedsClick && !activated) {
      soundBlocked = true;
      unmuteTried = true;
      return report(autoClickSound
        ? "sound blocked — the auto-click didn't count as a click"
        : "sound blocked — auto-click is off; click the stream once");
    }
    unmuteTried = true;

    // If Chrome pauses the video for trying to play sound, put it straight back to muted playback.
    let pausedByChrome = false;
    const onPause = () => { pausedByChrome = true; v.muted = true; v.play().catch(() => {}); };
    v.addEventListener("pause", onPause, { once: true });

    // Use Twitch's own button, but only if it currently says "Unmute" (it's a toggle).
    const btn = document.querySelector('[data-a-target="player-mute-unmute-button"]');
    const label = ((btn && btn.getAttribute("aria-label")) || "").toLowerCase();
    if (btn && label.startsWith("unmute")) btn.click();
    else v.muted = false;
    if (v.volume < 0.05) v.volume = 0.25;
    await sleep(3000);
    v.removeEventListener("pause", onPause);

    v = document.querySelector("video"); // Twitch sometimes swaps the element
    const failed = pausedByChrome || !v || v.paused || v.muted;
    report(failed ? `sound still blocked (page clicked: ${activated ? "yes" : "no"})` : "player sound is on ✓");
    if (failed) {
      soundBlocked = true;
      if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
      // Remember it, so later streams don't try (and get paused) again until Chrome restarts.
      if (!activated) chrome.storage.local.set({ soundNeedsClick: true });
    } else {
      chrome.storage.local.set({ soundNeedsClick: false });
    }
  };

  const keepAlive = async () => {
    // Mature-content gate
    click(document.querySelector(
      '[data-a-target="content-classification-gate-overlay-start-watching-button"], [data-a-target="player-overlay-mature-accept"]'
    ));
    // Make sure the video is playing
    const v = document.querySelector("video");
    if (v && v.paused) v.play().catch(() => click(document.querySelector('[data-a-target="player-play-pause-button"]')));
    // Free channel-points bonus while we're here
    const bonus = document.querySelector('.claimable-bonus__icon, [aria-label="Claim Bonus"]');
    if (bonus) click(bonus.closest("button") || bonus);
    // Tell the extension whether the video is really moving; time only counts while it is.
    const playing = !!v && !v.paused && v.readyState > 2 && v.currentTime !== lastTime;
    lastTime = v ? v.currentTime : -1;
    await tryUnmute();
    chrome.runtime.sendMessage({
      type: "watchStatus",
      playing,
      playerMuted: v ? v.muted || v.volume === 0 : null, // what Twitch sees
      hidden: document.hidden,                           // tab not visible on screen
      soundBlocked
    }).catch(() => {});
  };
  let lastTime = -1;
  setTimeout(keepAlive, 5000);
  setInterval(keepAlive, 20000);
  // Try the unmute every 2s as soon as the video is playing, instead of waiting for keepAlive.
  setInterval(() => { if (!reported) tryUnmute(); }, 2000);
}

// Reads the "In Progress" drops: each has a progress bar (aria-valuenow = percent)
// and, a level or two up, the drop name as the first line of text.
function readDrops() {
  return [...document.querySelectorAll('[role="progressbar"]')].map((bar) => {
    let p = bar.parentElement;
    const lines = (el) => (el.innerText || "").split("\n").map((x) => x.trim()).filter(Boolean);
    while (p && lines(p).length < 2) p = p.parentElement;
    return { name: (p && lines(p)[0]) || "?", pct: Number(bar.getAttribute("aria-valuenow")) || 0 };
  });
}

function runClaim() {
  const clicked = new WeakSet();
  let count = 0;
  const start = Date.now();
  const sweep = () => {
    const buttons = [...document.querySelectorAll("button")].filter(
      (b) => !clicked.has(b) && !b.disabled && /^\s*claim( now)?\s*$/i.test(b.innerText || "")
    );
    for (const b of buttons) { clicked.add(b); b.click(); count++; }
    if (Date.now() - start < 30000) setTimeout(sweep, 2000);
    else chrome.runtime.sendMessage({ type: "claimDone", count, drops: readDrops() });
  };
  setTimeout(sweep, 6000); // let the inventory render
}
