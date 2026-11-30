"""Cuotas de casas españolas de football-data: mejor precio entre Bet365, Bwin y William Hill, y fichero para la simulación."""
import sys, pathlib, json, tempfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'pipeline'))
import data as D
row = {'B365H': 2.0, 'BWH': 2.1, 'WHH': None, 'PSH': 2.4, 'B365D': 3.3, 'B365A': 3.6, 'BWA': 3.5, 'B365>2.5': 1.9, 'PSD': 3.4, 'PSA': 3.2, 'Avg>2.5': 1.85, 'Avg<2.5': 1.95}
e = D.es_best(lambda c: D.num(row.get(c)))
f = e.pop('fair'); assert abs(sum(1 / f[k] for k in 'HDA') - 1) < 0.01 and set(f) == {'H', 'D', 'A', 'O', 'U'} and f['O'] < f['U'], f
assert e == {'H': [2.1, 'Bwin'], 'D': [3.3, 'Bet365'], 'A': [3.6, 'Bet365'], 'O': [1.9, 'Bet365']}, e   # Pinnacle (2,4) no opera en España
D.ES_ODDS = pathlib.Path(tempfile.mkdtemp()) / 'odds_es.json'
fx = [{'h': 'Getafe', 'a': 'Elche', 'date': D.TODAY.isoformat(), 'es': {'H': [2.2, 'Bet365']}}]
D.save_es([{'d': (D.TODAY - D.EPOCH).days, 'h': 'Betis', 'a': 'Celta', 'es': e}, {'d': 1, 'h': 'Viejo', 'a': 'Partido', 'es': e}], fx)
got = json.loads(D.ES_ODDS.read_text())
assert set(got) == {f'{D.TODAY}|Betis|Celta', f'{D.TODAY}|Getafe|Elche'} and 'es' not in fx[0] and 'date' not in fx[0], got
print('ok cuotas de casas españolas')
