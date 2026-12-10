importScripts("teams.js");

// Twitch's public web client id (the same one twitch.tv uses for anonymous reads).
const GQL_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const CLAIM_EVERY_MS = 10 * 60 * 1000;     // inventory check (claim + read %) interval
const STALL_MIN_CREDIT_MS = 8 * 60 * 1000; // only judge a stall after this much counted watch time
const MAX_STALLS = 3;                      // after this many stalls in a row, move to another team
const CLAIM_TAB_TIMEOUT_MS = 90 * 1000;

const DEFAULTS = {
  running: false,
  hoursPerTeam: 2,
  requireRust: true,
  includeRivals: true,
  progress: {},        // team name -> ms watched
  teamIndex: 0,
  channel: null,       // login currently being watched
  watchTabId: null,
  claimTabId: null,
  claimOpenedAt: 0,
  lastTick: 0,
  lastClaim: 0,
  lastPlaying: 0,      // last time the watch tab reported the video actually playing
  switchedAt: 0,
  lastKick: 0,
  drops: [],           // last read of the inventory's In Progress drops
  dropsAt: 0,
  checkpoint: null,    // { team, pct, prog } from the previous inventory check
  stallCount: 0,
  watched: {},         // team name -> real time spent on the team's stream (never reduced by stall refunds)
  confirmed: {},       // team name -> true once Twitch showed 100% (or marked complete by hand)
  log: []
};

let ticking = false;

async function getState() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(null)) };
}
const setState = (patch) => chrome.storage.local.set(patch);

async function log(msg) {
  const { log = [] } = await chrome.storage.local.get("log");
  log.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
  await chrome.storage.local.set({ log: log.slice(0, 150) });
}

const teamList = (s) => orderedTeams(s);
const SKIP_MS = 30 * 60 * 1000; // a skipped / stuck team is passed over for this long
const BAD_CHANNEL_MS = 60 * 60 * 1000; // a streamer whose stream stalled is avoided for this long
const targetMs = (s) => s.hoursPerTeam * 3600 * 1000;

async function getTab(id) {
  if (id == null) return null;
  try { return await chrome.tabs.get(id); } catch { return null; }
}

// ---------- live status ----------
async function fetchLive(logins) {
  const query = `query{users(logins:${JSON.stringify(logins)}){login stream{id game{name}}}}`;
  try {
    const r = await fetch("https://gql.twitch.tv/gql", {
      method: "POST",
      headers: { "Client-Id": GQL_CLIENT_ID, "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({ query })
    });
    const j = await r.json();
    if (!j.data || !j.data.users) throw new Error(JSON.stringify(j.errors || j).slice(0, 150));
    const out = {};
    for (const u of j.data.users) {
      if (!u) continue;
      out[u.login.toLowerCase()] = u.stream
        ? { live: true, game: (u.stream.game && u.stream.game.name) || "" }
        : { live: false };
    }
    for (const l of logins) if (!out[l]) out[l] = { live: false };
    return out;
  } catch (e) {
    await log("Live check via GQL failed, using page fallback: " + e.message);
    return fetchLiveFallback(logins);
  }
}

async function fetchLiveFallback(logins) {
  const out = {};
  for (const l of logins) {
    try {
      const html = await (await fetch(`https://www.twitch.tv/${l}`)).text();
      out[l] = { live: html.includes('"isLiveBroadcast":true'), game: null }; // game unknown
    } catch {
      out[l] = { live: false };
    }
  }
  return out;
}

function eligible(info, s) {
  if (!info || !info.live) return false;
  if (!s.requireRust || info.game == null) return true;
  return info.game.toLowerCase() === "rust";
}

// Picks the first eligible streamer on a team, skipping any that recently stalled.
function pickStreamer(team, status, s, exclude) {
  const bad = s.badChannels || {};
  return team.channels.find((c) => c !== exclude && !(bad[c] > Date.now()) && eligible(status[c], s));
}

// ---------- tabs ----------
async function watchTabOk(s) {
  const tab = await getTab(s.watchTabId);
  if (!tab || !tab.url) return false;
  try {
    return new URL(tab.url).pathname.split("/")[1].toLowerCase() === s.channel;
  } catch { return false; }
}

// The stream lives in a pinned tab in your main Chrome window.
// Chrome won't start video in a tab that hasn't been shown since it loaded, so after
// every switch we briefly show that tab ("kick"), then switch back to the tab you were on.
async function mainWindowId(exceptWindowId) {
  const wins = await chrome.windows.getAll({ windowTypes: ["normal"], populate: true });
  // Prefer the window you used last; skip the old one-tab stream window from the previous version.
  let last = null;
  try { last = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }); } catch {}
  if (last && last.id !== exceptWindowId) return last.id;
  const other = wins.filter((w) => w.id !== exceptWindowId).sort((a, b) => b.tabs.length - a.tabs.length)[0];
  return other ? other.id : null;
}

async function getWatchTab(s) {
  let tab = await getTab(s.watchTabId);
  if (tab) {
    // Previous version kept the stream in its own window: move it into your main window.
    const win = await chrome.windows.get(tab.windowId, { populate: true });
    if (win.tabs.length === 1) {
      const target = await mainWindowId(win.id);
      if (target != null) {
        await chrome.tabs.move(tab.id, { windowId: target, index: 0 }); // the empty window closes itself
        await chrome.tabs.update(tab.id, { pinned: true });
        tab = await getTab(tab.id);
      }
    }
  } else {
    const windowId = await mainWindowId();
    tab = await chrome.tabs.create({ url: "about:blank", active: false, pinned: true, ...(windowId != null ? { windowId } : {}) });
  }
  return tab;
}

const KICK_HOLD_MS = 2000; // how long the stream stays in view after its page has loaded

async function waitForLoad(tabId, maxMs = 15000) {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    const t = await getTab(tabId);
    if (!t || t.status === "complete") return;
    await new Promise((r) => setTimeout(r, 500));
  }
}

const SOUND_WAIT_MS = 25000; // longest the stream stays in front waiting for click + unmute

// Waits until the stream page reports its sound result (click + unmute done, or already on),
// or SOUND_WAIT_MS passes. Returns right away if unmuting is turned off.
async function waitForSound(since) {
  const end = since + SOUND_WAIT_MS;
  while (Date.now() < end) {
    const s = await getState();
    if (s.unmutePlayer === false) return true;
    if ((s.soundDoneAt || 0) >= since) return true;
    if (!(await getTab(s.watchTabId))) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
  await log(`Gave up waiting for the click/unmute after ${SOUND_WAIT_MS / 1000}s — switching back anyway.`);
  return false;
}

// Switches to the stream tab, optionally reloads it while it's on screen, waits for the page
// to finish loading, holds it in view KICK_HOLD_MS, then switches back to the tab you were on.
async function kick(tabId, reload = false) {
  const tab = await getTab(tabId);
  if (!tab) return;
  let prevTab = null;
  let prevWin = null;
  try {
    [prevTab] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    prevWin = await chrome.windows.getLastFocused();
  } catch {}
  try {
    await chrome.tabs.update(tabId, { active: true });
    const win = await chrome.windows.get(tab.windowId);
    if (win.state === "minimized") await chrome.windows.update(tab.windowId, { state: "normal" });
    await chrome.windows.update(tab.windowId, { focused: true });
    if (reload) {
      await new Promise((r) => setTimeout(r, 500));
      await chrome.tabs.reload(tabId);
      await new Promise((r) => setTimeout(r, 500));
    }
    const since = Date.now();
    await waitForLoad(tabId);
    await new Promise((r) => setTimeout(r, KICK_HOLD_MS));
    await waitForSound(since); // stay in front until the click + unmute is confirmed
    // AFK mode: leave the stream as the front tab.
    if ((await getState()).afkMode) { await setState({ lastKick: Date.now() }); return; }
    // Back to the tab you were on (if you didn't click somewhere else meanwhile).
    const [nowActive] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (prevTab && prevTab.id !== tabId && nowActive && nowActive.id === tabId) {
      await chrome.tabs.update(prevTab.id, { active: true }).catch(() => {});
    }
    if (prevWin && prevWin.id !== tab.windowId && prevWin.state !== "minimized") {
      await chrome.windows.update(prevWin.id, { focused: true }).catch(() => {});
    }
  } catch {}
  await setState({ lastKick: Date.now() });
}

async function switchTo(s, i, login) {
  const url = `https://www.twitch.tv/${login}`;
  const tab = await getWatchTab(s);
  // Save the tab id and channel BEFORE navigating, so the page's script recognizes it as the watch tab.
  await setState({ teamIndex: i, channel: login, watchTabId: tab.id, switchedAt: Date.now(), lastPlaying: 0 });
  await chrome.tabs.update(tab.id, { url, autoDiscardable: false, muted: true });
  await log(`Now watching ${login} for ${teamList(s)[i].name}`);
  await new Promise((r) => setTimeout(r, 500));
  await kick(tab.id); // waits for the page to load, then holds it in view 5s
}

async function closeTab(id) {
  try { if (id != null) await chrome.tabs.remove(id); } catch {}
}

async function claimSweep() {
  const s = await getState();
  await closeTab(s.claimTabId);
  const watch = await getTab(s.watchTabId); // open it in the same window as the stream
  const tab = await chrome.tabs.create({
    url: "https://www.twitch.tv/drops/inventory",
    active: false,
    ...(watch ? { windowId: watch.windowId } : {})
  });
  await chrome.tabs.update(tab.id, { muted: true });
  await setState({ claimTabId: tab.id, claimOpenedAt: Date.now(), lastClaim: Date.now() });
  await log("Opened drops inventory to claim rewards…");
}

// ---------- drop progress / stall detection ----------
// A team is finished when Twitch confirmed its drop at 100% (or you pressed ✓).
// Reaching the timer alone isn't enough while the inventory still shows its drop below 100%.
// If the drop can't be found on the page at all, the timer decides, so a team can't get stuck forever.
function waitingFor100(s, t) {
  const d = findTeamDrop(t, s.drops);
  return !!d && d.pct < 100 && !(s.confirmed || {})[t.name];
}
function teamDone(s, t) {
  if ((s.confirmed || {})[t.name]) return true;
  return (s.progress[t.name] || 0) >= targetMs(s) && !waitingFor100(s, t);
}

async function checkDropProgress(drops) {
  const s = await getState();
  await setState({ drops, dropsAt: Date.now() });
  await log("Drop progress: " + (drops.length ? drops.map((d) => `${d.name} ${d.pct}%`).join(", ") : "nothing in progress"));
  if (!s.running || !s.channel) return setState({ checkpoint: null });

  const teams = teamList(s);
  const idx = s.teamIndex % teams.length;
  const team = teams[idx];
  const drop = findTeamDrop(team, drops);
  const pct = drop ? drop.pct : 0; // a drop that hasn't started yet isn't listed at all
  const prog = s.progress[team.name] || 0;
  const cp = s.checkpoint;
  const mins = (ms) => `${Math.floor(ms / 3600000)}h${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}`;
  await log(
    `${team.name}: time spent ${mins((s.watched || {})[team.name] || 0)}, timer ${mins(prog)}, ` +
    `Twitch ${drop ? pct + "%" : "drop not listed yet"}`
  );

  if (drop && pct >= 100) {
    s.progress[team.name] = Math.max(prog, targetMs(s));
    const confirmed = { ...(s.confirmed || {}), [team.name]: true };
    await setState({ progress: s.progress, confirmed, checkpoint: null, stallCount: 0, channel: null });
    await log(`${team.name}: Twitch shows the drop at 100% — marking team complete.`);
    await claimSweep();
    return;
  }

  // First check for this team: just remember where we are.
  if (!cp || cp.team !== team.name) {
    return setState({ checkpoint: { team: team.name, pct, prog }, stallCount: 0 });
  }

  const credited = prog - cp.prog;
  if (credited < STALL_MIN_CREDIT_MS) return; // not enough watch time since last check to judge

  if (pct > cp.pct) {
    return setState({ checkpoint: { team: team.name, pct, prog }, stallCount: 0 });
  }

  // Stalled: Twitch didn't count the time. Give it back and restart the same stream.
  const stalls = s.stallCount + 1;
  s.progress[team.name] = cp.prog;
  await setState({ progress: s.progress, checkpoint: { team: team.name, pct, prog: cp.prog }, stallCount: stalls });
  await log(
    `⚠ ${team.name} drop stuck at ${pct}% after ${Math.round(credited / 60000)} min — ` +
    `gave ${Math.round(credited / 60000)} min back to the timer (stall ${stalls}/${MAX_STALLS}).`
  );

  if (stalls >= MAX_STALLS) {
    await log(`${team.name} isn't progressing — moving on, will retry it in ${SKIP_MS / 60000} min.`);
    const skipUntil = { ...(s.skipUntil || {}), [team.name]: Date.now() + SKIP_MS };
    await setState({ skipUntil, channel: null, stallCount: 0, checkpoint: null });
    tick();
    return;
  }
  // Don't count on this streamer for the next hour (their drops may be off), and try a
  // different live player on the same team. If nobody else is live, reopen the same one.
  const channel = s.channel;
  const badChannels = { ...(s.badChannels || {}), [channel]: Date.now() + BAD_CHANNEL_MS };
  await setState({ badChannels });
  const fresh = await getState();
  const other = pickStreamer(team, await fetchLive(team.channels), fresh, channel);
  await closeTab(s.watchTabId); // closes the stream window
  await setState({ watchTabId: null });
  if (other) {
    await log(`Switching from ${channel} to ${other} (same team). ${channel} won't be used again for ${BAD_CHANNEL_MS / 60000} min.`);
  } else {
    await log(`No other ${team.name} streamer is live — reopening ${channel}.`);
  }
  await switchTo(await getState(), idx, other || channel);
}

// ---------- main loop ----------
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const s = await getState();

    // Clean up a stuck claim tab.
    if (s.claimTabId != null && Date.now() - s.claimOpenedAt > CLAIM_TAB_TIMEOUT_MS) {
      await closeTab(s.claimTabId);
      await setState({ claimTabId: null });
    }
    if (!s.running) return;

    const teams = teamList(s);
    const target = targetMs(s);
    const now = Date.now();
    let delta = s.lastTick ? now - s.lastTick : 0;
    if (delta < 0) delta = 0;
    if (delta > 3 * 60 * 1000) delta = 60 * 1000; // PC slept / browser closed: don't over-credit
    await setState({ lastTick: now });

    const isDone = (t) => teamDone(s, t);

    if (teams.every(isDone)) {
      await log("All teams complete! Running final claim and stopping.");
      await claimSweep();
      await closeTab(s.watchTabId);
      await setState({ running: false, channel: null, watchTabId: null });
      return;
    }

    const idx = s.teamIndex % teams.length;
    const team = teams[idx];
    const status = await fetchLive(team.channels);
    const curOk =
      s.channel && team.channels.includes(s.channel) && eligible(status[s.channel], s) && (await watchTabOk(s));

    // AFK mode: every minute, make sure the stream is the front tab and its window isn't minimized.
    if (s.afkMode && curOk) {
      const wt = await getTab(s.watchTabId);
      if (wt && !wt.active) await chrome.tabs.update(wt.id, { active: true }).catch(() => {});
      if (wt) {
        const w = await chrome.windows.get(wt.windowId).catch(() => null);
        if (w && w.state === "minimized") await chrome.windows.update(w.id, { state: "normal" }).catch(() => {});
      }
    }

    const playing = now - s.lastPlaying < 90 * 1000;
    if (curOk && !playing && now - s.switchedAt > 60 * 1000 && now - s.lastKick > 3 * 60 * 1000) {
      await log(`Video on ${s.channel} isn't playing — bringing its window forward to start it.`);
      await kick(s.watchTabId, true); // reload happens while the window is in view
    }

    // Real time spent: counts any minute the team's stream was open and live, playing or not.
    if (curOk && delta > 0) {
      const watched = (await getState()).watched || {};
      watched[team.name] = (watched[team.name] || 0) + delta;
      await setState({ watched });
    }

    if (curOk && playing && !isDone(team)) {
      // Re-read first: a drop check may have just given time back to this team.
      s.progress = (await getState()).progress;
      const before = s.progress[team.name] || 0;
      s.progress[team.name] = before + delta;
      await setState({ progress: s.progress });
      if (before < target && s.progress[team.name] >= target) {
        await log(`${team.name}: ${s.hoursPerTeam}h timer reached — checking Twitch; staying until the drop shows 100%.`);
        await claimSweep(); // reads the real % right away
      }
    }

    if (isDone(team) || !curOk) {
      if (!curOk && s.channel) await log(`${s.channel} is offline / not in Rust / tab changed — finding another stream.`);
      // If we were mid-team (streamer went offline), try that team's other players first.
      // Otherwise go down your priority list from the top. Skipped/stuck teams are tried last.
      const byPriority = teams.map((_, i) => i);
      const order = s.channel ? [idx, ...byPriority.filter((i) => i !== idx)] : byPriority;
      const skipped = (t) => ((s.skipUntil || {})[t.name] || 0) > now;
      const cache = { [idx]: status };
      let found = false;
      // Pass 1: teams not skipped, using streamers that haven't stalled recently.
      // Pass 2 (only if pass 1 finds nothing): any unfinished team, any live streamer.
      for (const lastResort of [false, true]) {
        for (const i of order) {
          const t = teams[i];
          if (isDone(t) || (!lastResort && skipped(t))) continue;
          const st = cache[i] || (cache[i] = await fetchLive(t.channels));
          const pick = lastResort
            ? t.channels.find((c) => eligible(st[c], s))
            : pickStreamer(t, st, s);
          if (pick) {
            await switchTo(s, i, pick);
            found = true;
            break;
          }
        }
        if (found) break;
      }
      if (!found) {
        if (s.channel !== null) await log("No unfinished team has a live Rust streamer right now — waiting.");
        await setState({ channel: null });
      }
    }

    if (now - s.lastClaim > CLAIM_EVERY_MS) await claimSweep();
  } catch (e) {
    await log("Error: " + e.message);
  } finally {
    ticking = false;
  }
}

function ensureAlarm() {
  chrome.alarms.create("tick", { periodInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  // Chrome restarted (maybe with the autoplay setting added): allow one fresh unmute attempt.
  chrome.storage.local.set({ soundNeedsClick: false });
});
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "tick") tick(); });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const s = await getState();
    switch (msg.type) {
      case "soundResult":
        if (sender.tab && sender.tab.id === s.watchTabId) {
          await setState({ soundDoneAt: Date.now() }); // lets the tab switch back now
          await log(`Sound on ${s.channel}: ${msg.note}`);
        }
        break;
      case "trustedClick": {
        // A real mouse click (via Chrome's debugger API) on a blank spot of the stream page.
        // Chrome treats it like your own click, which is what it requires before a page may play sound.
        // Chrome shows a "started debugging this browser" bar for a moment while this runs.
        const target = { tabId: sender.tab && sender.tab.id };
        let ok = false;
        if (target.tabId === s.watchTabId && (s.autoClickSound ?? true)) {
          // Chrome doesn't deliver clicks to a hidden tab, so show the stream tab for a moment first.
          const tab = await getTab(target.tabId);
          let prevTab = null;
          if (tab && !tab.active) {
            [prevTab] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
            await chrome.tabs.update(tab.id, { active: true });
            await new Promise((r) => setTimeout(r, 600));
          }
          try {
            await chrome.debugger.attach(target, "1.3");
            const at = { x: msg.x, y: msg.y };
            await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
            for (const type of ["mousePressed", "mouseReleased"]) {
              await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
                type, ...at, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1
              });
            }
            ok = true;
            await log(`Clicked a blank spot on ${s.channel}'s page (${at.x},${at.y}) so Chrome allows sound.`);
          } catch (e) {
            await log("Couldn't click the stream page for sound: " + e.message);
          } finally {
            await chrome.debugger.detach(target).catch(() => {});
          }
          // Back to your tab, unless AFK mode wants the stream in front.
          // Done after replying: stay on the stream until the page reports the unmute result.
          if (prevTab && !s.afkMode) {
            const since = Date.now();
            (async () => {
              await waitForSound(since);
              const [now] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
              if (now && now.id === tab.id) await chrome.tabs.update(prevTab.id, { active: true }).catch(() => {});
            })();
          }
        } else {
          await log("Auto-click skipped (turned off, or not the stream tab).");
        }
        sendResponse(ok);
        return;
      }
      case "role": {
        const id = sender.tab && sender.tab.id;
        sendResponse(id === s.claimTabId ? "claim" : id === s.watchTabId && s.running ? "watch" : null);
        return;
      }
      case "watchStatus":
      {
        if (!sender.tab || sender.tab.id !== s.watchTabId) break;
        const player = { muted: msg.playerMuted, hidden: msg.hidden, soundBlocked: msg.soundBlocked, at: Date.now() };
        const patch = { player };
        if (msg.playing) patch.lastPlaying = Date.now();
        if (msg.soundBlocked && !(s.player && s.player.soundBlocked)) {
          await log(`Chrome won't let ${s.channel}'s player turn sound on — it's playing muted. ` +
            `Click once anywhere inside the stream window to allow sound (you still won't hear it).`);
        }
        await setState(patch);
        break;
      }
      case "claimDone":
        await log(msg.count ? `Claimed ${msg.count} drop(s)!` : "Nothing claimable yet.");
        setTimeout(() => closeTab(sender.tab && sender.tab.id), 3000);
        await setState({ claimTabId: null });
        if (Array.isArray(msg.drops)) await checkDropProgress(msg.drops);
        break;
      case "start":
        ensureAlarm();
        await setState({ running: true, lastTick: 0, channel: null });
        await log("Started.");
        tick();
        break;
      case "stop":
        await setState({ running: false });
        await closeTab(s.watchTabId);
        await setState({ watchTabId: null, channel: null });
        await log("Stopped.");
        break;
      case "skip":
      {
        const teams = teamList(s);
        const cur = teams[s.teamIndex % teams.length].name;
        const skipUntil = { ...(s.skipUntil || {}), [cur]: Date.now() + SKIP_MS };
        await setState({ skipUntil, channel: null });
        await log(`Skipping ${cur} for ${SKIP_MS / 60000} min.`);
        tick();
        break;
      }
      case "reorder": {
        // Keep pointing at the same team after the list moves around.
        const teams = teamList(s);
        const cur = teams[s.teamIndex % teams.length].name;
        const next = { ...s, teamOrder: msg.order };
        const teamIndex = Math.max(0, teamList(next).findIndex((t) => t.name === cur));
        await setState({ teamOrder: msg.order, teamIndex });
        await log("Team priority updated: " + msg.order.map((n) => n.replace(/^Team /, "")).join(" › "));
        break;
      }
      case "claim":
        await claimSweep();
        break;
      case "resetTeam": {
        const progress = { ...s.progress };
        delete progress[msg.team];
        const confirmed = { ...(s.confirmed || {}) };
        delete confirmed[msg.team];
        const watched = { ...(s.watched || {}) };
        delete watched[msg.team];
        await setState({ progress, confirmed, watched });
        await log(`Progress reset for ${msg.team}.`);
        break;
      }
      case "completeTeam": {
        const progress = { ...s.progress, [msg.team]: Math.max(s.progress[msg.team] || 0, targetMs(s)) };
        const confirmed = { ...(s.confirmed || {}), [msg.team]: true };
        await setState({ progress, confirmed });
        await log(`${msg.team} marked complete.`);
        // If we're watching this team right now, move on.
        const teams = teamList(s);
        if (teams[s.teamIndex % teams.length].name === msg.team && s.running) {
          await setState({ channel: null });
          tick();
        }
        break;
      }
      case "reset":
        await setState({ progress: {}, confirmed: {}, watched: {}, teamIndex: 0, channel: null });
        await log("Progress reset.");
        break;
    }
    sendResponse(true);
  })();
  return true;
});
