"""ClubElo caído: la última foto se pone al día con resultados de liga (sin acumular entre ejecuciones)."""
import sys, pathlib, json, tempfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'pipeline'))
import data as D
tmp = pathlib.Path(tempfile.mkdtemp()); D.CE_BASE = tmp / 'base.json'
saved = {}; D.save = lambda name, obj: saved.__setitem__(name, obj)
D.CE_BASE.write_text(json.dumps({'date': '2026-11-16', 'clubs': [['Man City', 'ENG', 1900.0], ['Forest', 'ENG', 1700.0], ['Betis', 'ESP', 1750.0]]}))
d0 = D.day(D.dt.date(2026, 11, 16))
rows = [{'div': 'E0', 'd': d0 + 3, 'h': "Nott'm Forest", 'a': 'Man City', 'hg': 2, 'ag': 0}, {'div': 'E0', 'd': d0 - 5, 'h': 'Man City', 'a': 'Forest', 'hg': 0, 'ag': 4}]
assert D.clubelo_own(rows) == 1, saved
c = {x[0]: x[2] for x in saved['clubelo.json']['clubs']}
assert c['Forest'] > 1700 and c['Man City'] < 1900 and c['Betis'] == 1750 and saved['clubelo.json']['own'], c
assert D.clubelo_own(rows) == 1 and {x[0]: x[2] for x in saved['clubelo.json']['clubs']} == c   # no acumula
print('ok ClubElo propio')
