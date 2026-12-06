"""Read the MTA TrainTime server (the one the TrainTime app uses) for LIRR departures from a station.
It posts tracks earlier than the GTFS-realtime feed and also gives the planned track (sched_track)."""
import json, urllib.request
from hubs import sched_to_track

URL = "https://backend-unified.mylirr.org/arrivals/"


def departures(hub, code):
    req = urllib.request.Request(URL + code, headers={"Accept-Version": "3.0", "User-Agent": "gcm-track-logger"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)
    for a in data.get("arrivals", []):
        if a.get("direction") != "E" or a.get("railroad") != "LIRR":
            continue
        yield {"train": a.get("train_num", ""), "date": a.get("run_date", "").replace("-", ""),
               "track": a.get("track") or "", "planned": sched_to_track(hub, a.get("sched_track"))}
