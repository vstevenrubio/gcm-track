"""Build data/schedule*.json: every departure from each hub (see hubs.py), with every later stop,
so the app can filter by whichever station you're going to.

Each trip's "x" is a flat list [station index, minutes after leaving the hub, ...] into "stations"."""
import csv, datetime, io, json, os, sys, urllib.request, zipfile
sys.path.insert(0, os.path.dirname(__file__))
from hubs import HUBS, secs

DATA = os.path.join(os.path.dirname(__file__), "..", "data")
DAYS_AHEAD = 8


def load_zip(url, cache={}):
    if url not in cache:
        req = urllib.request.Request(url, headers={"User-Agent": "gcm-track-builder"})
        cache[url] = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(req, timeout=90).read()))
    return cache[url]


def build(hub_id, cfg):
    z = load_zip(cfg["gtfs"])
    rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), encoding="utf-8-sig"))
    routes = {r["route_id"]: {"name": r["route_long_name"] or r["route_short_name"], "color": "#" + (r.get("route_color") or "0039A6")} for r in rd("routes.txt")}
    trips = {r["trip_id"]: r for r in rd("trips.txt")}
    # yesterday .. 8 days out; the daily rebuild keeps this window moving (keeps the file small)
    today = (datetime.date.today() - datetime.timedelta(days=1)).strftime("%Y%m%d")
    until = (datetime.date.today() + datetime.timedelta(days=DAYS_AHEAD)).strftime("%Y%m%d")
    dates = {}
    for r in rd("calendar_dates.txt"):
        if r["exception_type"] == "1" and today <= r["date"] <= until:
            dates.setdefault(r["service_id"], []).append(r["date"])
    names = {r["stop_id"]: r["stop_name"] for r in rd("stops.txt")}
    stops = {}
    for r in rd("stop_times.txt"):
        if r.get("drop_off_type") == "1" and r["stop_id"] != cfg["stop"]:
            continue  # train doesn't let passengers off here (e.g. a yard)
        stops.setdefault(r["trip_id"], []).append((int(r["stop_sequence"]), r["stop_id"], secs(r["arrival_time"] or r["departure_time"]), secs(r["departure_time"])))
    services, sidx, out, stations, stidx = [], {}, [], [], {}
    for tid, st in stops.items():
        tr = trips.get(tid)
        if not tr or tr["service_id"] not in dates:
            continue
        st.sort()
        g = next((i for i, x in enumerate(st) if x[1] == cfg["stop"]), None)
        if g is None or g == len(st) - 1:
            continue  # doesn't stop at the hub, or ends there (an arrival, not a departure)
        if tr["service_id"] not in sidx:
            sidx[tr["service_id"]] = len(services); services.append(sorted(dates[tr["service_id"]]))
        dep, x = st[g][3], []
        for _, sid, arr, _ in st[g + 1:]:
            if sid not in stidx:
                stidx[sid] = len(stations); stations.append({"id": sid, "name": names.get(sid, sid)})
            x += [stidx[sid], round((arr - dep) / 60)]
        out.append({"id": tid, "n": tr["trip_short_name"], "s": sidx[tr["service_id"]], "d": dep,
                    "h": tr["trip_headsign"], "r": tr["route_id"], "x": x})
    out.sort(key=lambda t: t["d"])
    path = os.path.join(DATA, cfg["schedule"])
    with open(path, "w") as f:
        json.dump({"built": datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"), "hub": hub_id, "routes": routes,
                   "services": services, "stations": stations, "trips": out}, f, separators=(",", ":"))
    print(f"{hub_id}: {len(out)} departures, {len(services)} service patterns, {len(stations)} stations, {os.path.getsize(path) // 1024} KB")


def main():
    for hub_id, cfg in HUBS.items():
        build(hub_id, cfg)


if __name__ == "__main__":
    main()
