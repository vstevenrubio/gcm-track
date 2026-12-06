"""Record the track each departure actually used, for every hub in hubs.py -> data/history*.json.

The live feeds keep tracks for departures from the last ~2.5 hours, so running this
every 30-60 minutes captures every train.
"""
import datetime, json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
import gtfsrt, traintime
from hubs import HUBS, secs

KEEP_DAYS = 180
DATA = os.path.join(os.path.dirname(__file__), "..", "data")


def log_hub(hub, cfg, feeds, official_only):
    path = os.path.join(DATA, cfg["history"])
    hist, planned = {}, {}
    if os.path.exists(path):
        with open(path) as f:
            old = json.load(f)
            hist, planned = old.get("trains", {}), old.get("planned", {})
    valid = lambda t: bool(t) and re.match(cfg["track"], t) is not None
    added = 0

    def put(store, train, date, track):
        nonlocal added
        day = store.setdefault(train, {})
        if day.get(date) != track:
            day[date] = track; added += 1

    if cfg["tt"] and not official_only:
        try:  # TrainTime server: planned track for upcoming trains, posted track shortly before departure
            for d in traintime.departures(hub, cfg["tt"]):
                if d["train"] and d["date"]:
                    if valid(d["planned"]):
                        put(planned, d["train"], d["date"], d["planned"])
                    if valid(d["track"]):
                        put(hist, d["train"], d["date"], d["track"])
        except Exception as e:
            print(hub, "TrainTime server unavailable:", e)

    by_start = {}
    if cfg["match"] == "start":  # Metro-North: tie live trips to timetable trains by route + start time
        with open(os.path.join(DATA, cfg["schedule"])) as f:
            for t in json.load(f)["trips"]:
                by_start[(t["r"], t["d"])] = t["n"]
    if cfg["rt"] not in feeds:
        try:
            feeds[cfg["rt"]] = list(gtfsrt.trips(gtfsrt.fetch(cfg["rt"])))
        except Exception as e:
            print(hub, "live feed unavailable:", e); feeds[cfg["rt"]] = []
    for t in feeds[cfg["rt"]]:
        if not t["start_date"]:
            continue
        if cfg["match"] == "train":
            if t["direction"] != 0:
                continue
            train = t["train"]
        else:
            train = by_start.get((t["route_id"], secs(t["start_time"]))) if t["start_time"] else None
            if not train:
                continue
        for st in t["stops"]:
            if st["stop"] == cfg["stop"] and valid(st["track"]):
                put(hist, train, t["start_date"], st["track"])

    cutoff = (datetime.date.today() - datetime.timedelta(days=KEEP_DAYS)).strftime("%Y%m%d")
    trim = lambda h: {k: v for k, v in ((k, {d: t for d, t in sorted(days.items()) if d >= cutoff}) for k, days in sorted(h.items())) if v}
    hist, planned = trim(hist), trim(planned)
    if added or not os.path.exists(path):
        with open(path, "w") as f:
            json.dump({"updated": datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"), "trains": hist, "planned": planned}, f, separators=(",", ":"))
    print(f"{hub}: {added} new track observations; {len(hist)} trains in history")


def main():
    # OFFICIAL_ONLY=1 -> use only the MTA's official public feeds (no planned tracks), e.g. for a paid build.
    official_only = os.environ.get("OFFICIAL_ONLY") == "1"
    feeds = {}
    for hub, cfg in HUBS.items():
        log_hub(hub, cfg, feeds, official_only)


if __name__ == "__main__":
    main()
