// GCM Track — predicts which track your train leaves from at big New York stations
// (Grand Central Madison and Penn Station for the LIRR, Grand Central Terminal for Metro-North). Stations live in hubs.js.
const TZ = "America/New_York";
const HALF_LIFE_DAYS = 45;          // older observations count less
const WINDOW_BEFORE = 15 * 60;      // keep departed trains visible for 15 min
const WINDOW_AFTER = 5 * 3600;      // look ahead 5 hours
const MINE_AHEAD = 24 * 3600;       // "My trains" looks a day ahead
const HUB_KEY = "gcm-hub";
const VOTES_KEY = "gcm-votes";

const TT_BASE = "https://backend-unified.mylirr.org/arrivals/"; // server behind the MTA TrainTime app (unofficial)
// true = use only the MTA's official public feeds (safe for a paid/App Store build; tracks post a few minutes later,
// and no "planned" track). Keep in step with DATA_SOURCE in worker/wrangler.toml and OFFICIAL_ONLY in the workflow.
const OFFICIAL_ONLY = false;

const state = {
  hub: HUBS.gcm, gen: 0, schedule: null, byStart: new Map(), history: {}, planned: {}, live: new Map(), tt: new Map(),
  liveAt: null, filter: "direct", dest: null, destIdx: null, error: null,
};
// Per-station storage keys. For Grand Central Madison these are the original keys ("gcm-dest", ...).
const key = (name) => `${state.hub.id}-${name}`;
// Alert / train id across stations: plain number for Grand Central Madison, "penn:1234" etc. elsewhere.
const alertId = (n) => state.hub.id === "gcm" ? n : `${state.hub.id}:${n}`;
const store = {
  get(k, fallback) { try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---------- time helpers (always New York time, whatever the phone is set to) ----------
const nyParts = (ms) => Object.fromEntries(new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
}).formatToParts(ms).map(p => [p.type, p.value]));
const ymd = (ms) => { const p = nyParts(ms); return p.year + p.month + p.day; };
function nyOffsetMs(ms) { const p = nyParts(ms); return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000; }
// GTFS time = seconds after (noon - 12h) on the service date, New York time.
function gtfsToEpoch(date, secs) {
  const noonGuess = Date.UTC(+date.slice(0, 4), date.slice(4, 6) - 1, +date.slice(6, 8), 12);
  const noon = noonGuess - nyOffsetMs(noonGuess);
  return noon - 12 * 3600e3 + secs * 1000;
}
const hmsToSecs = (t) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };
const fmtTime = (ms) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(ms);
const daysBetween = (a, b) => Math.round((gtfsToEpoch(a, 43200) - gtfsToEpoch(b, 43200)) / 86400e3);
const isWeekend = (date) => { const d = new Date(gtfsToEpoch(date, 43200)).getUTCDay(); return d === 0 || d === 6; };

// ---------- history (shared file + what this phone has seen) ----------
const loadLocal = () => store.get(key("local-history"), {});
function mergeHistory(shared) {
  const merged = {};
  for (const src of [shared, loadLocal()]) for (const [train, days] of Object.entries(src || {})) Object.assign(merged[train] ||= {}, days);
  state.history = merged;
}
function recordObservations(obs) {
  const local = loadLocal(); let changed = false;
  for (const { train, date, track } of obs) {
    if (date && state.hub.isTrack(track) && local[train]?.[date] !== track) { (local[train] ||= {})[date] = track; changed = true; }
  }
  if (changed) { store.set(key("local-history"), local); for (const [k, v] of Object.entries(local)) Object.assign(state.history[k] ||= {}, v); }
}
// How often the MTA's planned track turned out to be the real one (all trains, past days).
function planReliability(today) {
  let hit = 0, n = 0;
  for (const [train, days] of Object.entries(state.planned)) for (const [date, plan] of Object.entries(days)) {
    const actual = state.history[train]?.[date];
    if (date < today && actual) { n++; if (actual === plan) hit++; }
  }
  return n ? { track: hit / n, n } : null;
}

// ---------- destination ----------
const destName = () => state.schedule?.stations?.find(s => s.id === state.dest)?.name || state.hub.defaultDest;
// Minutes from leaving the hub to arriving at the chosen station, or null if the train doesn't stop there.
function minsTo(trip) {
  const i = state.destIdx;
  if (i == null || !trip.x) return null;
  for (let k = 0; k < trip.x.length; k += 2) if (trip.x[k] === i) return trip.x[k + 1];
  return null;
}
function defaultDest() {
  const st = state.schedule.stations;
  return (st.find(s => s.name === state.hub.defaultDest) || st[0])?.id;
}
function setDest(id) {
  state.dest = id;
  const i = state.schedule?.stations ? state.schedule.stations.findIndex(s => s.id === id) : -1;
  state.destIdx = i < 0 ? null : i;
  store.set(key("dest"), id);
  updateHeader();
}
function updateHeader() {
  const name = destName();
  document.getElementById("hub-name").textContent = state.hub.short;
  document.getElementById("dest-name").textContent = name;
  document.getElementById("f-direct").textContent = name + " trains";
  document.getElementById("hub-note").innerHTML = state.hub.note;
  document.title = `GCM Track · ${state.hub.short} → ${name}`;
}

// ---------- my trains (saved train numbers, per station) ----------
let saved = new Set();
const loadSaved = () => { saved = new Set(store.get(key("saved"), [])); };
function toggleSaved(train) {
  if (saved.has(train)) saved.delete(train);
  else if (saved.size >= Pro.limit("saved")) return Pro.show(`The free version saves ${Pro.FREE.saved} train. Pro saves as many as you like.`);
  else saved.add(train);
  store.set(key("saved"), [...saved]);
  render();
}

// ---------- prediction ----------
function tally(obs, today, weight, out) {
  for (const [date, track] of Object.entries(obs || {})) {
    if (date >= today || !state.hub.isTrack(track)) continue;
    const age = daysBetween(today, date);
    const sameKind = isWeekend(date) === isWeekend(today) ? 1 : 0.4;
    const w = weight * sameKind * Math.pow(0.5, age / HALF_LIFE_DAYS);
    out.scores[track] = (out.scores[track] || 0) + w; out.n++;
  }
}
function predict(trip, date) {
  let res = { scores: {}, n: 0, basis: "this train" };
  tally(state.history[trip.n], date, 1, res);
  if (res.n < 3) {
    // Not enough history for this exact train: borrow from same-line trains leaving within an hour.
    const similar = { scores: {}, n: 0 }, servesDest = minsTo(trip) != null;
    for (const o of state.schedule.trips) if (o.n !== trip.n && o.r === trip.r && Math.abs(o.d - trip.d) <= 3600 && (!servesDest || minsTo(o) != null)) tally(state.history[o.n], date, 0.35, similar);
    if (res.n === 0 && similar.n) res = { ...similar, basis: "similar trains" };
    else for (const [k, v] of Object.entries(similar.scores)) res.scores[k] = (res.scores[k] || 0) + v;
  }
  const total = Object.values(res.scores).reduce((a, b) => a + b, 0);
  if (!total) return null;
  const ranked = Object.entries(res.scores).map(([track, s]) => ({ track, p: s / total })).sort((a, b) => b.p - a.p);
  return { ranked, n: res.n, basis: res.basis };
}

// ---------- data loading ----------
async function loadStatic() {
  const hub = state.hub;
  const [sched, hist] = await Promise.all([
    fetch(hub.schedule, { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error("timetable " + r.status); return r.json(); }),
    fetch(hub.history, { cache: "no-cache" }).then(r => r.ok ? r.json() : { trains: {} }).catch(() => ({ trains: {} })),
  ]);
  if (hub !== state.hub) return false;
  state.schedule = sched; mergeHistory(hist.trains); state.planned = hist.planned || {};
  state.byStart = new Map();
  if (hub.match === "start") for (const t of sched.trips) state.byStart.set(t.r + "|" + t.d, t.n);
  return true;
}
async function loadGtfsRt(gen) {
  const hub = state.hub, feed = await GtfsRt.fetchFeed(RT_FEEDS[hub.rt]), live = new Map(), obs = [];
  for (const t of feed.trips) {
    let train;
    if (hub.match === "train") { if (t.dir !== 0) continue; train = t.train; }
    else { train = t.startTime && state.byStart.get(t.route + "|" + hmsToSecs(t.startTime)); if (!train) continue; }
    const s = t.stops.find(x => x.stop === hub.stop);
    if (s || t.canceled) live.set(train + "|" + t.date, { time: s?.time ?? null, track: hub.isTrack(s?.track) ? s.track : "", canceled: t.canceled });
    if (s) obs.push({ train, date: t.date, track: s.track });
  }
  if (gen !== state.gen) return;
  state.live = live; recordObservations(obs);
}
async function loadTrainTime(gen) {
  const hub = state.hub;
  const r = await fetch(TT_BASE + hub.tt, { cache: "no-store", headers: { "Accept-Version": "3.0" } });
  if (!r.ok) throw new Error("TrainTime " + r.status);
  const tt = new Map(), obs = [];
  for (const a of (await r.json()).arrivals || []) {
    if (a.direction !== "E" || a.railroad !== "LIRR") continue;
    const date = (a.run_date || "").replace(/-/g, "");
    const rec = { time: a.time, track: hub.isTrack(a.track) ? a.track : "", planned: hub.planned(a.sched_track), canceled: !!a.status?.canceled, unusual: !!a.nonstandard_track };
    tt.set(a.train_num + "|" + date, rec);
    obs.push({ train: a.train_num, date, track: rec.track });
  }
  if (gen !== state.gen) return;
  state.tt = tt; recordObservations(obs);
}
async function loadLive() {
  const gen = state.gen, useTT = state.hub.tt && !OFFICIAL_ONLY;
  const results = await Promise.allSettled([useTT ? loadTrainTime(gen) : Promise.reject(new Error("off")), loadGtfsRt(gen)]);
  if (gen !== state.gen) return;
  if (results.every(r => r.status === "rejected")) { state.error = "Can’t reach live train info right now, so you’re seeing the regular timetable."; return; }
  state.liveAt = Date.now(); state.error = null;
}

// ---------- rendering ----------
function departures() {
  const now = Date.now(), { trips, services } = state.schedule;
  const dates = [ymd(now - 86400e3), ymd(now), ymd(now + 86400e3)];
  const out = [];
  for (const date of dates) for (const t of trips) {
    if (!services[t.s].includes(date)) continue;
    if (state.filter === "direct" && minsTo(t) == null) continue;
    if (state.filter === "mine" && !saved.has(t.n)) continue;
    const sched = gtfsToEpoch(date, t.d);
    const rt = state.live.get(t.n + "|" + date), tt = state.tt.get(t.n + "|" + date);
    const live = (rt || tt) && {
      time: tt?.time ?? rt?.time ?? null,
      track: tt?.track || rt?.track || "",
      planned: tt?.planned || state.planned[t.n]?.[date] || "",
      canceled: !!(tt?.canceled || rt?.canceled),
      unusual: !!tt?.unusual,
    };
    const actual = live?.time ? live.time * 1000 : sched;
    const ahead = state.filter === "mine" ? MINE_AHEAD : WINDOW_AFTER;
    if (actual < now - WINDOW_BEFORE * 1000 || sched > now + ahead * 1000) continue;
    out.push({ t, date, sched, actual, live });
  }
  out.sort((a, b) => a.actual - b.actual);
  if (state.filter !== "mine") return out;
  const seen = new Set();   // My trains: just the next run of each saved train
  return out.filter(d => !seen.has(d.t.n) && seen.add(d.t.n));
}
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (p) => Math.round(p * 100) + "%";
function card({ t, date, sched, actual, live }) {
  const hub = state.hub, now = Date.now(), mins = Math.round((actual - now) / 60000);
  const late = Math.round((actual - sched) / 60000);
  const route = state.schedule.routes[t.r] || { name: "", color: "#888" };
  const when = live?.canceled ? "Canceled" : mins < 0 ? "left" : mins === 0 ? "leaving now" : `in ${mins} min`;
  const m = minsTo(t);
  const arrive = m != null ? ` · ${esc(destName())} ${fmtTime(actual + m * 60000)}` : "";
  let badge, where = "";
  // Badge: big track number, level (Upper/Lower) in small letters underneath when the station has levels.
  const level = (tr) => hub.level(tr);
  const paren = (tr) => level(tr) ? ` (${level(tr).toLowerCase()} level)` : "";
  const trk = (kind, lbl, tr, foot) => `<div class="trk ${kind}"><div class="lbl">${lbl}</div>`
    + `<div class="num">${tr}</div><div class="pct">${foot}</div></div>`;
  const warn = live?.unusual ? `<br><span class="late">⚠ Heads up: this train isn’t using its usual track today.</span>` : "";
  const planned = live?.planned || state.planned[t.n]?.[date] || "";
  if (live?.track) {
    badge = trk("posted", "Confirmed", live.track, level(live.track) || "Posted");
    where = `<div class="where"><b>Track ${live.track} is posted.</b> ${level(live.track) ? `Head to the ${level(live.track).toLowerCase()} level.` : "Head to your train."}${warn}</div>`;
  } else if (planned) {
    const rel = planReliability(date), hist = predict(t, date);
    badge = trk("guess", "Planned", planned, level(planned) || "MTA plan");
    const histNote = hist && hist.ranked[0].track !== planned ? ` This train has often used track ${hist.ranked[0].track}, though.` : "";
    const outOf10 = rel && Math.round(rel.track * 10);
    const relNote = !rel ? "This is the MTA’s plan. It can still change before the track is posted."
      : rel.track >= 0.8 ? "This is the MTA’s plan, and it usually holds."
      : `This is the MTA’s plan. Lately it’s been right about ${outOf10} out of 10 times, so watch for a change.`;
    where = `<div class="where"><b>Probably track ${planned}</b>${paren(planned)}`
      + `<br><span class="alts">${relNote}${histNote}</span>${warn}</div>`;
  } else {
    const p = predict(t, date);
    if (p) {
      const top = p.ranked[0], alts = p.ranked.slice(1, 3).map(x => x.track);
      const basis = p.basis === "this train" ? `the last ${p.n === 1 ? "time" : p.n + " times"} this train ran` : "similar trains around this time";
      badge = trk("guess", "Best guess", top.track, `${level(top.track) ? level(top.track) + " · " : ""}${pct(top.p)}`);
      where = `<div class="where"><b>Probably track ${top.track}</b>${paren(top.track)}`
        + `<br><span class="alts">Our guess, based on ${basis}.${alts.length ? ` Could also be ${alts.join(" or ")}.` : ""}</span></div>`;
    } else {
      badge = `<div class="trk none"><div class="lbl">Track</div><div class="num">?</div><div class="pct">${mins < 0 ? "not recorded" : "not posted yet"}</div></div>`;
      if (mins >= 0) where = `<div class="where"><span class="alts">No guess yet. The track usually posts about 10 minutes before the train leaves.</span></div>`;
    }
  }
  const star = saved.has(t.n);
  const day = state.filter === "mine" && date > ymd(now) ? `<small>tomorrow</small>` : "";
  return `<article class="card${mins < 0 ? " past" : ""}${live?.canceled ? " canceled" : ""}" style="--rc:${esc(route.color)}" data-train="${esc(t.n)}" data-date="${date}">
    <div class="time">${fmtTime(actual)}${day}<small>${when}</small><button class="star${star ? " on" : ""}" data-star="${esc(t.n)}" aria-label="${star ? "Remove from" : "Save to"} my trains">${star ? "★" : "☆"}</button></div>
    ${badge}
    <div class="sub">${esc(t.h)} · Train ${esc(t.n)}${late > 0 ? ` · <span class="late">${late} min late</span>` : ""}</div>
    <div class="sub">${esc(route.name)}${arrive} · <span class="hist-link">Track history ›</span></div>
    ${where}
    ${mins >= 0 && !live?.canceled ? `<div class="alert-row">${Alerts.button(alertId(t.n), date)}</div>` : ""}
  </article>`;
}
function render() {
  const status = document.getElementById("status");
  if (!state.schedule) { status.textContent = `${state.hub.line} · Loading…`; return; }
  const list = departures();
  const emptyMine = `<div class="empty">You haven’t saved any trains yet.<br>Tap the ☆ next to a train’s time and it’ll show up here.</div>`;
  const tryJamaica = state.filter === "direct" && state.hub.line === "LIRR" && destName() !== "Jamaica" ? "<br>Try “All trains” and change at Jamaica." : "";
  document.getElementById("list").innerHTML = list.length ? list.map(card).join("")
    : state.filter === "mine" ? (saved.size ? `<div class="empty">None of your saved trains run in the next 24 hours.</div>` : emptyMine)
    : `<div class="empty">No ${state.filter === "direct" ? "direct trains to " + esc(destName()) : "trains"} in the next ${WINDOW_AFTER / 3600} hours.${tryJamaica}</div>`;
  status.textContent = `${state.hub.line} · ` + (state.error || (state.liveAt ? `Live · updated ${fmtTime(state.liveAt)}` : "Showing the regular timetable"));
}

// ---------- track history for one train ----------
function showHistory(train) {
  const trip = state.schedule.trips.find(t => t.n === train);
  const today = ymd(Date.now()), maxDays = Pro.limit("historyDays");
  const days = Object.entries(state.history[train] || {}).sort((a, b) => b[0].localeCompare(a[0]));
  const shown = days.filter(([d]) => maxDays === Infinity || daysBetween(today, d) < maxDays);
  const counts = {};
  for (const [, tr] of days) counts[tr] = (counts[tr] || 0) + 1;
  const bars = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([tr, n]) =>
    `<div class="bar"><span class="bar-lbl">${tr}<small>${state.hub.level(tr)}</small></span>`
    + `<span class="bar-track"><span style="width:${Math.round(n / days.length * 100)}%"></span></span><span class="bar-n">${pct(n / days.length)}</span></div>`).join("");
  let match = 0, compared = 0;
  for (const [d, tr] of days) { const p = state.planned[train]?.[d]; if (p) { compared++; if (p === tr) match++; } }
  const fmtDay = (d) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" }).format(gtfsToEpoch(d, 43200));
  const rows = shown.map(([d, tr]) => { const p = state.planned[train]?.[d];
    return `<li><span>${fmtDay(d)}</span><b>${tr}</b><span class="muted">${p && p !== tr ? `plan said ${p}` : p ? "as planned" : ""}</span></li>`; }).join("");
  const hidden = days.length - shown.length;
  document.getElementById("hist-title").textContent = `Train ${train}` + (trip ? ` · ${fmtTime(gtfsToEpoch(today, trip.d))} to ${trip.h}` : "");
  document.getElementById("hist-body").innerHTML = days.length ? `
    <p class="muted">Tracks this train used at ${esc(state.hub.short)} over ${days.length} ${days.length === 1 ? "day" : "days"}${compared ? `. The MTA’s plan was right ${match} of ${compared} times.` : "."}</p>
    <div class="bars">${bars}</div>
    <ul class="hist-days">${rows}</ul>
    ${hidden ? `<button class="link pro-more">See ${hidden} older ${hidden === 1 ? "day" : "days"} with Pro</button>` : ""}`
    : `<p class="muted">No history for this train yet. It fills in by itself each day the train runs.</p>`;
  document.getElementById("hist").showModal();
}

// ---------- destination picker ----------
function openPicker() {
  if (!state.schedule?.stations) return;
  const dlg = document.getElementById("picker"), q = document.getElementById("picker-q");
  document.getElementById("picker-note").textContent = `Show trains from ${state.hub.name} that stop at:`;
  q.value = ""; fillPicker(""); dlg.showModal();
  if (!matchMedia("(pointer: coarse)").matches) q.focus();
}
function fillPicker(query) {
  const qq = query.trim().toLowerCase();
  const list = state.schedule.stations.filter(s => s.name.toLowerCase().includes(qq)).sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById("picker-list").innerHTML = list.map(s =>
    `<li><button data-id="${esc(s.id)}" class="${s.id === state.dest ? "on" : ""}">${esc(s.name)}${s.id === state.dest ? " ✓" : ""}</button></li>`).join("")
    || `<li class="muted">No station matches “${esc(query)}”</li>`;
}

// ---------- departure station ("hub") picker ----------
function openHubs() {
  const votes = store.get(VOTES_KEY, []);
  document.getElementById("hubs-list").innerHTML = Object.values(HUBS).map(h =>
    `<li><button data-hub="${h.id}" class="${h.id === state.hub.id ? "on" : ""}"><b>${esc(h.name)}</b>${h.id === state.hub.id ? " ✓" : ""}<br><span class="muted">${esc(h.line)} · ${esc(h.city)}</span></button></li>`).join("");
  document.getElementById("soon-list").innerHTML = HUBS_SOON.map(n => {
    const voted = votes.includes(n);
    return `<li><span>${esc(n)}</span><button class="vote${voted ? " on" : ""}" data-vote="${esc(n)}" ${voted ? "disabled" : ""}>${voted ? "✓ Asked" : "I want this"}</button></li>`;
  }).join("");
  document.getElementById("hubs").showModal();
}
async function vote(name, btn) {
  const votes = store.get(VOTES_KEY, []);
  if (votes.includes(name)) return;
  btn.disabled = true; btn.textContent = "✓ Asked"; btn.classList.add("on");
  store.set(VOTES_KEY, [...votes, name]);
  fetch(Alerts.API + "/vote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) }).catch(() => {});
}
async function setHub(id) {
  if (!HUBS[id]) id = "gcm";
  state.gen++;
  state.hub = HUBS[id]; store.set(HUB_KEY, id);
  state.schedule = null; state.live = new Map(); state.tt = new Map(); state.liveAt = null; state.error = null;
  loadSaved(); updateHeader();
  document.getElementById("list").innerHTML = ""; render();
  try { if (!(await loadStatic())) return; }
  catch (e) { document.getElementById("status").textContent = "Couldn’t load the timetable. Pull down to try again."; return; }
  const dest = store.get(key("dest"), null);
  setDest(dest && state.schedule.stations.some(s => s.id === dest) ? dest : defaultDest());
  render(); await refresh();
}

async function refresh() {
  if (!state.schedule) return;
  const btn = document.getElementById("refresh"); btn.classList.add("spin");
  await loadLive(); render(); btn.classList.remove("spin");
}
function setFilter(f) {
  state.filter = f;
  document.getElementById("f-direct").classList.toggle("on", f === "direct");
  document.getElementById("f-all").classList.toggle("on", f === "all");
  document.getElementById("f-mine").classList.toggle("on", f === "mine");
  store.set("gcm-filter", f);
  render();
}

(function init() {
  // Old versions saved these as plain strings; read them either way.
  try { const f = localStorage.getItem("gcm-filter"); if (f) state.filter = f.replace(/"/g, ""); } catch {}
  try { const d = localStorage.getItem("gcm-dest"); if (d && d[0] !== '"') localStorage.setItem("gcm-dest", JSON.stringify(d)); } catch {}
  const picker = document.getElementById("picker"), hubs = document.getElementById("hubs");
  document.getElementById("dest").onclick = openPicker;
  document.getElementById("hub").onclick = openHubs;
  document.getElementById("picker-q").oninput = (e) => fillPicker(e.target.value);
  document.getElementById("picker-close").onclick = () => picker.close();
  picker.addEventListener("click", (e) => {
    if (e.target === picker) return picker.close();                 // tap outside the sheet
    const b = e.target.closest("button[data-id]"); if (!b) return;
    setDest(b.dataset.id); picker.close();
    if (state.filter !== "direct") setFilter("direct"); else render();
    window.scrollTo(0, 0);
  });
  hubs.addEventListener("click", (e) => {
    const v = e.target.closest("button[data-vote]"); if (v) return vote(v.dataset.vote, v);
    const b = e.target.closest("button[data-hub]"); if (!b) return;
    hubs.close(); window.scrollTo(0, 0);
    if (b.dataset.hub !== state.hub.id) setHub(b.dataset.hub);
  });
  document.getElementById("refresh").onclick = refresh;
  document.getElementById("f-direct").onclick = () => setFilter("direct");
  document.getElementById("f-all").onclick = () => setFilter("all");
  document.getElementById("f-mine").onclick = () => setFilter("mine");
  document.getElementById("pro-link").onclick = () => Pro.show();
  for (const d of document.querySelectorAll("dialog.sheet")) {
    d.addEventListener("click", (e) => { if (e.target === d || e.target.closest(".close")) d.close(); });
  }
  document.getElementById("hist").addEventListener("click", (e) => {
    if (e.target.closest(".pro-more")) Pro.show(`The free version shows the last ${Pro.FREE.historyDays} days. Pro shows everything.`);
  });
  document.getElementById("list").addEventListener("click", async (e) => {
    const st = e.target.closest(".star"); if (st) return toggleSaved(st.dataset.star);
    const c = e.target.closest(".card"); const b = e.target.closest(".bell");
    if (c && !b) return showHistory(c.dataset.train);
    if (!b || b.disabled) return;
    b.disabled = true; b.textContent = "Saving…";
    try { await Alerts.toggle(b.dataset.train, b.dataset.date); } catch (err) { alert("Sorry, that alert didn’t save. " + err.message); }
    render();
  });
  setFilter(state.filter);
  setHub(store.get(HUB_KEY, "gcm"));
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  Alerts.sync().then(render);
})();
