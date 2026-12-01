"""Estado de las fuentes: los avisos se asignan a su fuente y una ejecución sin aviso apunta la hora de respuesta."""
import sys, pathlib, json, tempfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'pipeline'))
import sources as S
S.FILE = pathlib.Path(tempfile.mkdtemp()) / 's.json'
for m in ['xG EPL 2026: Expecting value', 'ClubElo: timeout', 'tenis http://www.tennis-data.co.uk/x: 403', 'tenis ESPN atp 20261130: 500', 'OddsPapi: 429', 'tenis: KeyError', 'algo sin fuente']:
    S.note(m)
assert set(S.ERR) == {'understat', 'clubelo', 'tennisdata', 'espn_tenis', 'oddspapi'}, S.ERR
S.save(['fd', 'understat'])
st = json.loads(S.FILE.read_text())
assert st['fd']['ok'] and 'err' not in st['fd'] and 'ok' not in st['understat'] and st['understat']['err'].startswith('xG'), st
S.ERR.clear(); S.save(['understat']); st = json.loads(S.FILE.read_text())
assert st['understat']['ok'] and 'err' not in st['understat'], st
print('ok fuentes')
