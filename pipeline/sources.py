"""Estado de las fuentes: cada script apunta si cada fuente respondió en esta ejecución (data/sources_state.json).
predict.mjs lo junta con la fecha de los datos y lo publica en docs/data/sources.json (pestaña «Fuentes» y avisos por Telegram)."""
import re, json, datetime as dt
from pathlib import Path

FILE = Path(__file__).resolve().parents[1] / 'data' / 'sources_state.json'
# aviso -> fuente (por el principio del mensaje)
RULES = [(re.compile(p), sid) for p, sid in [
    (r'^(fútbol |calendario de fútbol|cuotas de casas españolas|football:)', 'fd'), (r'^xG', 'understat'), (r'^(ClubElo|uefa:)', 'clubelo'),
    (r'^football-data\.org', 'fdorg'), (r'^(ESPN fútbol|ESPN resumen|UEFA ESPN|update_soccer_espn)', 'espn_futbol'),
    (r'^(bajas|update_injuries|update_fpl|update_sportsgambler)', 'bajas'), (r'^(árbitros|update_referees)', 'arbitros'),
    (r'^(NBA |ESPN NBA|nba:)', 'nba'), (r'^(baloncesto |Liga ACB|euroliga:|basket:|update_basket_periods)', 'basket_eu'),
    (r'^tenis https?:', 'tennisdata'), (r'^tenis( ESPN|:)', 'espn_tenis'), (r'^(noticias|redes|Bluesky)', 'noticias'),
    (r'^fotos', 'fotos'), (r'^escudos', 'escudos'), (r'^cuotas', 'oddsapi'), (r'^OddsPapi', 'oddspapi')]]
ERR = {}


def note(msg):
    for rx, sid in RULES:
        if rx.search(msg):
            ERR.setdefault(sid, []).append(str(msg)[:200]); return


def save(ran):
    """ran: fuentes que se han intentado en esta ejecución. Sin aviso = respondió bien (se apunta la hora)."""
    st = json.loads(FILE.read_text()) if FILE.exists() else {}
    now = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')
    for sid in ran:
        s = st.setdefault(sid, {}); s['try'] = now
        if sid in ERR:
            s['err'] = ERR[sid][0]; s['nerr'] = len(ERR[sid])
        else:
            s['ok'] = now; s.pop('err', None); s.pop('nerr', None)
    FILE.parent.mkdir(exist_ok=True); FILE.write_text(json.dumps(st, ensure_ascii=False, indent=1))
