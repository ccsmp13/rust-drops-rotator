const $ = (id) => document.getElementById(id);
const send = (type) => chrome.runtime.sendMessage({ type });

function fmt(ms) {
  const m = Math.floor(ms / 60000);
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}

let dragging = null; // name of the team being dragged; pauses re-rendering meanwhile

function dropOn(targetName, teams) {
  const all = teams.map((t) => t.name);
  const movingDown = all.indexOf(dragging) < all.indexOf(targetName);
  const names = all.filter((n) => n !== dragging);
  // The dragged team takes the spot of the row it was dropped on.
  names.splice(names.indexOf(targetName) + (movingDown ? 1 : 0), 0, dragging);
  dragging = null;
  chrome.runtime.sendMessage({ type: "reorder", order: names });
}

async function render() {
  if (dragging) return;
  const s = await chrome.storage.local.get(null);
  const hours = s.hoursPerTeam ?? 2;
  const includeRivals = s.includeRivals ?? true;
  const progress = s.progress || {};
  const teams = orderedTeams(s);
  const target = hours * 3600000;
  const cur = teams[(s.teamIndex || 0) % teams.length];

  $("status").textContent = !s.running
    ? "Stopped"
    : s.channel
      ? `Watching ${s.channel} (${cur.name})` +
        (Date.now() - (s.lastPlaying || 0) > 90000 ? " — ⚠ video not playing yet, time paused" : " — ▶ playing") +
        (!s.player || s.player.muted == null
          ? ""
          : s.player.muted
            ? s.player.soundBlocked
              ? " · 🔇 player muted (Chrome blocked sound — click once in the stream window)"
              : " · 🔇 player muted"
            : " · 🔈 player sound on (tab silenced)") +
        (s.player && s.player.hidden ? " · window hidden/covered" : "")
      : "Running — waiting for a live Rust stream";

  if (document.activeElement !== $("hours")) $("hours").value = hours;
  $("rust").checked = s.requireRust ?? true;
  $("rivals").checked = includeRivals;
  $("unmute").checked = s.unmutePlayer ?? true;
  $("afk").checked = !!s.afkMode;
  $("autoclick").checked = s.autoClickSound ?? true;

  $("teams").innerHTML =
    '<div class="team head"><span>Team</span><span></span><span>Timer</span><span>Spent</span><span></span><span></span></div>';
  for (const t of teams) {
    const ms = Math.min(progress[t.name] || 0, target);
    const drop = findTeamDrop(t, s.drops);
    const confirmed = (s.confirmed || {})[t.name];
    // ✓ = done; ⏳NN% = timer finished but Twitch still shows the drop under 100%
    const label = confirmed || (ms >= target && !(drop && drop.pct < 100))
      ? "✓"
      : ms >= target ? `⏳${drop.pct}%` : fmt(ms);
    const row = document.createElement("div");
    row.className = "team" + (s.running && s.channel && t === cur ? " cur" : "");
    const spent = (s.watched || {})[t.name] || 0;
    row.title = `Time spent: ${fmt(spent)} · Timer: ${fmt(progress[t.name] || 0)}` + (drop ? ` · Twitch: ${drop.name} ${drop.pct}%` : "");
    row.innerHTML = `<span></span><div class="bar"><i style="width:${(100 * ms) / target}%"></i></div><span>${label}</span><span class="spent">${spent ? fmt(spent) : "–"}</span><button class="mini" title="Mark this team complete">✓</button><button class="mini" title="Reset this team">↺</button>`;
    row.firstChild.textContent = `⠿ ${teams.indexOf(t) + 1}. ${t.name.replace(/^Team /, "")}`;
    // Drag a row onto another to put it in that spot.
    row.draggable = true;
    row.ondragstart = (e) => { dragging = t.name; e.dataTransfer.effectAllowed = "move"; row.classList.add("dragging"); };
    row.ondragend = () => { if (dragging) { dragging = null; render(); } };
    row.ondragover = (e) => { e.preventDefault(); row.classList.add("over"); };
    row.ondragleave = () => row.classList.remove("over");
    row.ondrop = (e) => { e.preventDefault(); if (dragging && dragging !== t.name) dropOn(t.name, teams); else { dragging = null; render(); } };
    row.children[4].onclick = () => {
      if (confirm(`Mark ${t.name} as complete and skip it?`)) chrome.runtime.sendMessage({ type: "completeTeam", team: t.name });
    };
    row.lastChild.onclick = () => {
      if (confirm(`Reset progress for ${t.name}?`)) chrome.runtime.sendMessage({ type: "resetTeam", team: t.name });
    };
    $("teams").appendChild(row);
  }
  const drops = s.drops || [];
  $("drops").textContent = s.dropsAt
    ? `Twitch drop progress (checked ${new Date(s.dropsAt).toLocaleTimeString()}): ` +
      (drops.length ? drops.map((d) => `${d.name} ${d.pct}%`).join(" · ") : "nothing in progress")
    : "Twitch drop progress: not checked yet (checks every 10 min, or press Claim now)";
  $("log").textContent = (s.log || []).join("\n");
}

$("start").onclick = () => send("start");
$("stop").onclick = () => send("stop");
$("skip").onclick = () => send("skip");
$("claim").onclick = () => send("claim");
$("reset").onclick = () => { if (confirm("Reset all team progress?")) send("reset"); };
$("hours").onchange = () => chrome.storage.local.set({ hoursPerTeam: Math.max(0.25, parseFloat($("hours").value) || 2) });
$("rust").onchange = () => chrome.storage.local.set({ requireRust: $("rust").checked });
$("rivals").onchange = () => chrome.storage.local.set({ includeRivals: $("rivals").checked });
$("autoclick").onchange = () => chrome.storage.local.set({ autoClickSound: $("autoclick").checked, soundNeedsClick: false });
$("afk").onchange =() => chrome.storage.local.set({ afkMode: $("afk").checked });
$("unmute").onchange =() => chrome.storage.local.set({ unmutePlayer: $("unmute").checked });

chrome.storage.onChanged.addListener(render);
render();
