"""Stations ("hubs") the app covers. Keep in step with hubs.js (used by the app and the alert worker).

match = how live trips are tied to timetable trains:
  "train" - the live trip id carries the train number (LIRR)
  "start" - match on route + scheduled start time (Metro-North's live ids are internal numbers)
"""
LIRR_GTFS = "https://rrgtfsfeeds.s3.amazonaws.com/gtfslirr.zip"
MNR_GTFS = "https://rrgtfsfeeds.s3.amazonaws.com/gtfsmnr.zip"
LIRR_RT = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/lirr%2Fgtfs-lirr"
MNR_RT = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/mnr%2Fgtfs-mnr"

HUBS = {
    "gcm": {"name": "Grand Central Madison (LIRR)", "gtfs": LIRR_GTFS, "rt": LIRR_RT, "stop": "349", "tt": "GCT",
            "track": r"^[23]0[1-4]$", "match": "train", "schedule": "schedule.json", "history": "history.json"},
    "penn": {"name": "Penn Station (LIRR)", "gtfs": LIRR_GTFS, "rt": LIRR_RT, "stop": "237", "tt": "NYK",
             "track": r"^\d{1,2}$", "match": "train", "schedule": "schedule-penn.json", "history": "history-penn.json"},
    "gct": {"name": "Grand Central Terminal (Metro-North)", "gtfs": MNR_GTFS, "rt": MNR_RT, "stop": "1", "tt": None,
            "track": r"^\d{1,3}$", "match": "start", "schedule": "schedule-gct.json", "history": "history-gct.json"},
}


def sched_to_track(hub, s):
    """TrainTime's planned track code -> track number. GCM uses U1-U4 / L1-L4; Penn gives the number."""
    s = s or ""
    if hub == "gcm":
        return ("2" if s[0] == "U" else "3") + "0" + s[1] if len(s) == 2 and s[0] in "UL" and s[1] in "1234" else ""
    return s if s.isdigit() else ""


def secs(t):
    h, m, s = map(int, t.split(":")); return h * 3600 + m * 60 + s
