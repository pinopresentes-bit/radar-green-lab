"""Snapshot público ESPN, sem odds nem confirmação oficial de escalação."""
import datetime as dt
import json
import pathlib
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from zoneinfo import ZoneInfo

BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer/"
LEAGUES = ["bra.1", "bra.2", "eng.1", "esp.1", "ita.1", "ger.1", "fra.1",
           "uefa.champions", "uefa.europa", "conmebol.libertadores",
           "conmebol.sudamericana", "fifa.world", "fifa.friendly",
           "concacaf.nations.league", "uefa.nations", "usa.1", "mex.1", "arg.1", "uru.1", "afc.champions", "afc.cup", "jpn.1", "kor.1", "chn.1", "aus.1", "ind.1", "tha.1", "mas.1", "idn.1", "vie.1", "ksa.1",
           # Broader calendar: cups and leagues active outside the major-league schedule.
           "gre.1", "sco.2", "sco.3", "sco.4", "tur.cup", "egy.1", "rsa.1", "jpn.emperors_cup", "all"]
TZ = ZoneInfo("America/Sao_Paulo")
now = dt.datetime.now(dt.timezone.utc)
today = now.astimezone(TZ).date()
# ESPN dates can include UTC kickoffs after local midnight; query the extra UTC day.
dates = [(today + dt.timedelta(days=i)).strftime("%Y%m%d") for i in range(5)]

def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "GreenLabPRO/1.0 (public scoreboard)"})
    with urllib.request.urlopen(req, timeout=12) as response:
        return json.load(response)

def fetch(item):
    league, day = item
    try:
        data = get_json(f"{BASE}{league}/scoreboard?dates={day}&limit=200")
        if not isinstance(data.get("events"), list):
            raise ValueError("invalid scoreboard schema")
        out = []
        for event in data["events"]:
            competition = (event.get("competitions") or [{}])[0]
            competitors = competition.get("competitors") or []
            teams = {x.get("homeAway"): x.get("team", {}).get("displayName", "") for x in competitors}
            state = event.get("status", {}).get("type", {}).get("state", "")
            out.append({"id": str(event.get("id", "")), "league": league,
                        "start": event.get("date"), "home": teams.get("home"),
                        "away": teams.get("away"), "state": state,
                        "source": "ESPN (não oficial)"})
        return out, None
    except Exception as exc:
        return [], {"league": league, "date": day, "error": type(exc).__name__}

games, errors = {}, []
with ThreadPoolExecutor(max_workers=6) as pool:
    futures = [pool.submit(fetch, item) for item in ((league, day) for league in LEAGUES for day in dates)]
    for future in as_completed(futures):
        found, error = future.result()
        if error:
            errors.append(error)
        for game in found:
            if game["id"] and game["home"] and game["away"]:
                previous = games.get(game["id"])
                # Prefer an explicit competition over the broad fallback; deduplicate IDs.
                if previous is None or (previous["league"] == "all" and game["league"] != "all"):
                    games[game["id"]] = game
def kickoff(game):
    try:
        return dt.datetime.fromisoformat(game["start"].replace("Z", "+00:00"))
    except (ValueError, TypeError, AttributeError):
        return None

# The extra query date is for timezone coverage only, not a fifth local day.
games = {gid: g for gid, g in games.items() if kickoff(g) is not None
         and today <= kickoff(g).astimezone(TZ).date() < today + dt.timedelta(days=4)}

for game in games.values():
    start = kickoff(game)
    if start is None:
        game["agenda_status"] = "horário indisponível"
    elif start > now:
        game["agenda_status"] = "em estudo" if game["state"] == "pre" else "status divergente — reconfirmar"
        game["minutes_to_start"] = int((start - now).total_seconds() / 60)
        game["validation_deadline"] = (start - dt.timedelta(minutes=20)).isoformat()
        game["corner10_status"] = "SEM DADO CONFIÁVEL — NÃO VALIDADO"
    else:
        game["agenda_status"] = "fora da janela pré-jogo"
future_games = [g for g in games.values() if kickoff(g) is not None and kickoff(g) > now and g["state"] == "pre"
                and today <= kickoff(g).astimezone(TZ).date() < today + dt.timedelta(days=4)]
today_games = [g for g in future_games if kickoff(g).astimezone(TZ).date() == today]
result = {"coverage": {"days": 4, "leagues": len(LEAGUES), "requests": len(LEAGUES) * len(dates), "failed": len(errors), "future_games": len(future_games), "today_future_games": len(today_games), "partial": bool(errors)}, "generated_at_utc": now.isoformat(), "timezone": "America/Sao_Paulo",
          "source": "ESPN scoreboard (não oficial)", "games": sorted(games.values(), key=lambda g: g["start"] or ""),
          "failed_requests": errors, "lineups_officially_confirmed": False,
          "odds_available": False, "warning": "Sem cotações e sem validação oficial de titulares; não constitui sinal de aposta."}
path = pathlib.Path("data/radar-snapshot.json")
path.parent.mkdir(parents=True, exist_ok=True)
path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"Jogos: {len(games)}; falhas: {len(errors)}")
