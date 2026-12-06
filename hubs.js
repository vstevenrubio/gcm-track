// Stations ("hubs") the app covers. Used by the app and by the alert worker; keep in step with scripts/hubs.py.
// Adding a city = add an entry here + in hubs.py (timetable, live feed, stop id, track format).
const RT_FEEDS = {
  lirr: "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/lirr%2Fgtfs-lirr",
  mnr: "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/mnr%2Fgtfs-mnr",
};
const HUBS = {
  gcm: {
    id: "gcm", name: "Grand Central Madison", short: "Grand Central Madison", line: "LIRR", city: "New York",
    stop: "349", tt: "GCT", rt: "lirr", match: "train", defaultDest: "Mineola",
    schedule: "data/schedule.json", history: "data/history.json",
    isTrack: (t) => /^[23]0[1-4]$/.test(t || ""),
    level: (t) => t[0] === "3" ? "Lower" : "Upper",
    planned: (s) => /^[UL][1-4]$/.test(s || "") ? (s[0] === "U" ? "20" : "30") + s[1] : "",   // TrainTime U1-U4 / L1-L4
    note: "<b>Upper level</b>: tracks 201–204 · <b>Lower level</b>: tracks 301–304",
  },
  penn: {
    id: "penn", name: "Penn Station", short: "Penn Station", line: "LIRR", city: "New York",
    stop: "237", tt: "NYK", rt: "lirr", match: "train", defaultDest: "Jamaica",
    schedule: "data/schedule-penn.json", history: "data/history-penn.json",
    isTrack: (t) => /^\d{1,2}$/.test(t || ""),
    level: () => "",
    planned: (s) => /^\d{1,2}$/.test(s || "") ? s : "",
    note: "LIRR trains usually leave from tracks 13–21.",
  },
  gct: {
    id: "gct", name: "Grand Central Terminal", short: "Grand Central", line: "Metro-North", city: "New York",
    stop: "1", tt: null, rt: "mnr", match: "start", defaultDest: "Stamford",
    schedule: "data/schedule-gct.json", history: "data/history-gct.json",
    isTrack: (t) => /^\d{1,3}$/.test(t || ""),
    level: (t) => +t >= 100 ? "Lower" : "Upper",
    planned: () => "",
    note: "<b>Upper level</b>: tracks 11–42 · <b>Lower level</b>: tracks 100–117",
  },
};
// Stations people have asked for; shown in the station list so they can vote with a tap.
const HUBS_SOON = ["NJ Transit · Penn Station", "Amtrak · Penn Station", "London Euston", "London King’s Cross", "Paris Gare de Lyon"];
globalThis.HUBS = HUBS; globalThis.RT_FEEDS = RT_FEEDS; globalThis.HUBS_SOON = HUBS_SOON;
