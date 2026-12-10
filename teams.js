// Teams in rotation order. Captain first; the bot prefers earlier names when several are live.
const RAW_TEAMS = {
  "Team Alexdieci": ["alexdieci", "ghosterino_tw", "kesi__", "noizeeTTV", "r00t9r", "tifirust", "ArosTv_", "Brwio", "grillo_ttv", "AdaM_zZ__", "Morphiw0w", "POW3R", "shexapex", "kyborgtv", "zGhoullll"],
  "Team Gevad1ch": ["GEVAD1CH", "Plashaa", "toonyx", "wash_fps", "xkevv", "DomerRust", "imPheetus", "ItzzSight", "JennaXL", "Alle", "BlueberryGabi", "Chad", "SmokiN", "RenegadeOWx", "JohnHawx"],
  "Team Oilrats": ["Oilrats", "Purpluu", "Posty", "qaixx", "trausi", "BlizzardID", "itsgorliac", "IxLongo", "Mammoth", "Bizzle", "crrr", "RoleDyr", "SwizzMB", "chet42", "Jozukai"],
  "Team ElMamene": ["ElMamene", "cocaoo_", "CrashDumpSG", "Cyqop", "PuNchy_FPS", "Exazd", "SegFaultSG", "wSerious_", "Skull_Sensei", "izhidan", "NanardBE", "NicklasWkey", "NokSs68", "Luccio", "orionours"],
  "Team Picco": ["Picco", "LEDOO", "SinksR", "snowmers", "winnie", "ChinaSlime", "Dakkiin", "FancyOrb", "ZA1N", "Arkhram", "mohr", "Morgausse", "SlightlyPoetic", "vGumiho", "bloomerr_"],
  "Team hJune": ["hJune", "KOOBY", "Blooprint", "Farmerlucas", "Frost_", "deathwingua", "Solutized", "Sven", "Zikzlol", "dapr", "JDXL", "SniperNamedG", "ZeaIand", "moons"],
  "Team Spinky_r": ["spinky_r", "2thy", "Chap", "chasetb20", "Coma", "drewdropemofff", "ferb", "hardstucck", "Kredbic", "LucMJ17", "lukasito", "murloc_cg", "Reworkd", "Rhino", "riqqeloff"],
  "Team S3kox": ["s3kox", "dilanzito", "itrol_", "xzeenn_", "nbfacu", "poionako", "xXxTheFocuSxXx", "alpacasita", "IsLautaARG00", "PasTorr5", "El_Aguss04", "loritaaaa", "marianno181", "SrAmilcar", "gustavocsgoyt"],
  "Team Junin": ["Junin", "itsGw_", "lipee_brr", "RubyHub", "tchubi", "B3ckbr", "R3crutaTV", "sh0cker", "Toddynho", "Binas", "coldzin", "floquinhoxd", "XAROLA_", "Pedrodbr", "SamukaPLM"],
  "Team Myko": ["Myko", "Kris_Siie", "kaminrust", "Riirex", "sukidingels", "NiniRust", "DONFLADI", "FunjiRUST", "FunkerLive", "iGroobli", "MAiHOPAWANGO", "Tabsy", "vkamz", "xHankyy", "Ringko1988"]
};

const TEAMS = Object.entries(RAW_TEAMS).map(([name, chans]) => ({
  name,
  channels: chans.map((c) => c.toLowerCase())
}));

// Official MP5 drop channel (optional, toggled in the popup).
// Teams in your priority order (s.teamOrder = list of team names, set by dragging in the panel).
// Teams not in the saved order keep their default position after the ordered ones.
function orderedTeams(s) {
  const all = (s.includeRivals ?? true) ? [...TEAMS, RIVALS] : TEAMS;
  const order = s.teamOrder || [];
  const rank = (t) => (order.includes(t.name) ? order.indexOf(t.name) : 1000 + all.indexOf(t));
  return [...all].sort((a, b) => rank(a) - rank(b));
}

// Finds a team's drop in the inventory list ("Team Elmamene Backpack" matches "Team ElMamene").
const norm = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
function findTeamDrop(team, drops) {
  const key = norm(team.dropKey || team.name.replace(/^team\s+/i, ""));
  return (drops || []).find((d) => {
    const n = norm(d.name);
    return n.includes(key) || (key.length > 4 && n.includes(key.slice(0, 5)));
  });
}

// dropKey is the word used to find this team's drop on the inventory page; teams use their name.
const RIVALS = { name: "TwitchRivals (MP5)", channels: ["twitchrivals"], dropKey: "mp5" };
