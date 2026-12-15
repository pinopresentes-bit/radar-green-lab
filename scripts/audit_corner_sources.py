#!/usr/bin/env python3
"""Audit real ESPN corner coverage on completed matches, not future fixtures."""
import json
import pathlib
import re
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ROOT = pathlib.Path("data")
ROOT.mkdir(exist_ok=True)
source = json.loads((ROOT / "latest.json").read_text(encoding="utf-8"))
games = source.get("games", [])
leagues = list(dict.fromkeys(g.get("league") for g in games if g.get("league")))
# Keep recently audited leagues when the current fixture list is sparse.
try:
    previous = json.loads((ROOT / "corner-source-audit.json").read_text(encoding="utf-8"))
    leagues = list(dict.fromkeys(leagues + [m["league"] for m in previous.get("matches", []) if isinstance(m, dict) and m.get("league")]))[:19]
except (OSError, ValueError, TypeError, AttributeError):
    pass
report = {"checkedAt": datetime.now(timezone.utc).isoformat(), "source": "ESPN public unofficial API",
          "gamesChecked": 0, "totalCornersAvailable": 0, "periodCornersVerified": 0,
          "scheduledSkipped": 0, "historicalGamesFound": 0, "errors": [], "matches": []}

def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "GreenLabPRO/1.0"})
    with urllib.request.urlopen(req, timeout=12) as response:
        return json.load(response)

def corner_value(stats):
    """Read ESPN team statistics without confusing missing data with zero."""
    if isinstance(stats, dict):
        stats = stats.get("statistics") or stats.get("stats") or list(stats.values())
    for stat in stats or []:
        if not isinstance(stat, dict):
            continue
        labels = [stat.get(k) for k in ("name", "abbreviation", "label", "displayName", "shortDisplayName", "type")]
        normalized = [str(v).lower().replace(" ", "").replace("_", "").replace("-", "") for v in labels if v]
        if not any(k in ("cornerkicks", "corners", "cornerkick", "ck") for k in normalized):
            continue
        value = stat.get("displayValue")
        if value is None:
            value = stat.get("value")
        try:
            n = float(str(value).replace(",", "."))
            return int(n) if n >= 0 and n.is_integer() else None
        except (TypeError, ValueError):
            return None
    return None


def team_corner_totals(data):
    """Try the two ESPN summary structures, retaining the provenance."""
    competition = (data.get("header", {}).get("competitions") or [{}])[0]
    for label, sides in (
        ("header.competitors", competition.get("competitors") or []),
        ("boxscore.teams", (data.get("boxscore") or {}).get("teams") or []),
    ):
        if len(sides) != 2:
            continue
        values = [corner_value(side.get("statistics") or side.get("stats")) for side in sides]
        if all(v is not None for v in values):
            return values, label, [{"teamId": str((side.get("team") or {}).get("id") or "") or None, "homeAway": side.get("homeAway"), "corners": value} for side, value in zip(sides, values)]
    return None, None, None


def corner_events(feed):
    if not isinstance(feed, list):
        return []
    result = []
    for event in feed:
        if not isinstance(event, dict):
            continue
        event_type = event.get("type")
        labels = []  # Narrative mentions alone do not establish a corner event.
        if isinstance(event_type, dict):
            labels += [event_type.get(k) for k in ("text", "name", "slug")]
        else:
            labels.append(event_type)
        if any(str(label).strip().lower().replace("_", " ").replace("-", " ") in ("corner", "corner kick", "cornerkick") for label in labels if label):
            result.append(event)
    return result


def event_period(event):
    period = event.get("period")
    if isinstance(period, dict):
        period = period.get("number", period.get("value"))
    try:
        n = int(period)
        return n if n in (1, 2) else None
    except (TypeError, ValueError):
        return None

def commentary_plays(data):
    """Unwrap structured play objects, never count narrative mentions."""
    rows = data.get("commentary")
    if isinstance(rows, dict):
        rows = rows.get("items") or rows.get("entries")
    if not isinstance(rows, list):
        return []
    return [row["play"] for row in rows if isinstance(row, dict) and isinstance(row.get("play"), dict)]


def early_class(event):
    """Exact clock or conservative minute interval. 10' alone is ambiguous."""
    if event_period(event) != 1:
        return (0, 0) if event_period(event) == 2 else None
    clock = event.get("clock")
    if not isinstance(clock, dict):
        return None
    stamp = str(clock.get("displayValue") or "").strip()
    exact = re.fullmatch(r"(\d{1,3}):(\d{2})", stamp)
    if exact:
        minute, sec = map(int, exact.groups())
        if sec >= 60 or minute > 59:
            return None
        before = int(minute * 60 + sec < 600)
        return before, before
    plain = re.fullmatch(r"(\d{1,2})[’']?", stamp)
    if plain:
        minute = int(plain.group(1))
        if minute > 59:
            return None
        return int(minute < 10), int(minute <= 10)
    if re.fullmatch(r"45\s*\+\s*\d{1,2}[’']?", stamp):
        return 0, 0
    return None


def self_test():
    p = {"id": "1", "type": {"slug": "corner-kick"}, "period": {"number": 1},
         "team": {"id": "a"}, "clock": {"displayValue": "09:59"}}
    assert commentary_plays({"commentary": [{"play": p}, {"text": "following a corner"}]}) == [p]
    assert commentary_plays({"commentary": {"items": [{"play": p}]}}) == [p]
    assert commentary_plays({"commentary": None}) == []
    assert corner_events([p, {"text": "following a corner"}]) == [p]
    assert early_class(p) == (1, 1)
    assert early_class(dict(p, clock={"displayValue": "10:00"})) == (0, 0)
    assert early_class(dict(p, clock={"displayValue": "10'"})) == (0, 1)
    assert early_class(dict(p, clock={"displayValue": "09:60"})) is None
    assert early_class(dict(p, clock={"value": 400})) is None
    assert early_class(dict(p, period={"number": 2})) == (0, 0)
    assert early_class(dict(p, clock={"displayValue": "45+2'"})) == (0, 0)
    print("11 synthetic commentary and clock checks passed")


if "--self-test" in sys.argv:
    self_test()
    sys.exit(0)


# The live snapshot contains future/in-progress matches, for which complete
# historical corner totals cannot exist. Audit finished matches instead.
candidates = {}
for game in games:
    if game.get("status") in ("STATUS_FINAL", "STATUS_FULL_TIME"):
        candidates[(game["league"], str(game["id"]))] = game
    else:
        report["scheduledSkipped"] += 1

audit_today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
for league in leagues:
    for days_ago in (1, 2, 3, 4, 5, 6, 7):
        date = (audit_today - timedelta(days=days_ago)).strftime("%Y%m%d")
        try:
            board = get_json(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/scoreboard?dates={date}&limit=100")
            for event in board.get("events", []):
                status = event.get("status", {}).get("type", {})
                if status.get("completed") is True or status.get("name") in ("STATUS_FINAL", "STATUS_FULL_TIME"):
                    event_id = str(event.get("id") or "")
                    if event_id:
                        candidates[(league, event_id)] = {"league": league, "id": event_id}
        except Exception as exc:
            report["errors"].append({"league": league, "date": date, "error": type(exc).__name__})

report["historicalGamesFound"] = len(candidates)
for (league, event), game in list(candidates.items())[:60]:
    entry = {"id": event, "league": league, "total": None, "firstHalf": None,
             "secondHalf": None, "first10": None, "status": "unavailable"}
    try:
        data = get_json(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/summary?event={event}")
        report["gamesChecked"] += 1
        totals, location, team_totals = team_corner_totals(data)
        entry["statLocation"] = location
        entry["boxscoreTeamCount"] = len((data.get("boxscore") or {}).get("teams") or [])
        entry["headerTeamCount"] = len((data.get("header", {}).get("competitions") or [{}])[0].get("competitors") or [])
        if totals is not None:
            entry["total"] = sum(totals)
            entry["teamCorners"] = team_totals
            entry["status"] = "total_only"
            report["totalCornersAvailable"] += 1
            commentary = commentary_plays(data)
            entry["commentaryPlayCount"] = len(commentary)
            entry["commentaryCornerCount"] = len(corner_events(commentary))
            feeds = (("commentary.play", commentary), ("plays", data.get("plays")),
                     ("keyEvents", data.get("keyEvents")),
                     ("details.plays", (data.get("details") or {}).get("plays")),
                     ("details.keyEvents", (data.get("details") or {}).get("keyEvents")))
            # Verified zero team totals imply zero corners in every interval.
            # Missing event feeds alone never imply zero.
            if entry["total"] == 0:
                entry.update(firstHalf=0, secondHalf=0, first10=0, status="periods_verified")
                report["periodCornersVerified"] += 1
                feeds = ()
            for feed_name, feed in feeds:
                corners = corner_events(feed)
                if not corners or len(corners) != entry["total"]:
                    continue
                # Require distinct event IDs and reconcile each team, not only the sum.
                ids = [str(p.get("id") or "").strip() for p in corners]
                if not all(ids) or len(set(ids)) != len(ids):
                    continue
                expected = {t["teamId"]: t["corners"] for t in team_totals if t["teamId"]}
                if len(expected) != 2:
                    continue
                actual = dict.fromkeys(expected, 0)
                for p in corners:
                    team = p.get("team") or {}
                    team_id = str(team.get("id") or "") if isinstance(team, dict) else ""
                    if team_id not in actual:
                        break
                    actual[team_id] += 1
                else:
                    team_id = None
                if team_id is not None:
                    continue
                if actual != expected:
                    continue
                periods = [event_period(p) for p in corners]
                if all(n in (1, 2) for n in periods):
                    entry["firstHalf"] = periods.count(1)
                    entry["secondHalf"] = periods.count(2)
                    entry["periodSource"] = feed_name
                    bounds = [early_class(p) for p in corners]
                    if all(b is not None for b in bounds):
                        lo, hi = sum(b[0] for b in bounds), sum(b[1] for b in bounds)
                        entry["first10Ambiguous"] = lo != hi
                        if lo == hi:
                            entry["first10"] = lo
                    entry["status"] = "periods_verified"
                    report["periodCornersVerified"] += 1
                    break
        else:
            entry["reason"] = "ESPN summary has no verifiable two-team corner totals"
    except Exception as exc:
        entry["error"] = type(exc).__name__
        entry["status"] = "fetch_error"
        report["errors"].append({"league": league, "event": event, "error": type(exc).__name__})
    report["matches"].append(entry)

report["first10Verified"] = sum(m.get("first10") is not None for m in report["matches"])
report["commentaryFeedsFound"] = sum(m.get("commentaryPlayCount", 0) > 0 for m in report["matches"])
report["commentaryCornerFeedsFound"] = sum(m.get("commentaryCornerCount", 0) > 0 for m in report["matches"])
report["commentaryPeriodsVerified"] = sum(m.get("periodSource") == "commentary.play" for m in report["matches"])

(ROOT / "corner-source-audit.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"Checked {report['gamesChecked']} | total {report['totalCornersAvailable']} | periods {report['periodCornersVerified']} | historical {report['historicalGamesFound']} | skipped live/future {report['scheduledSkipped']} | errors {len(report['errors'])}")
