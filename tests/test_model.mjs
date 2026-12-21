// Pruebas de coherencia del motor de pronósticos. Uso: node tests/test_model.mjs   (falla con código 1 si algo no cuadra)
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = createRequire(import.meta.url)(path.join(ROOT, 'app', 'model.js'));
let fails = 0, checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) { fails++; console.log('FALLO:', msg); } };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg}: ${a} frente a ${b}`);
const sum = a => a.reduce((s, x) => s + x, 0);

// ---- fútbol: datos sintéticos de una liga de 10 equipos ----
const teams = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'], rows = [];
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pois = l => { let k = 0, p = Math.exp(-l), s = p; const u = rnd(); while (u > s && k < 15) { k++; p *= l / k; s += p; } return k; };
const strength = Object.fromEntries(teams.map((t, i) => [t, 0.6 + i * 0.12]));
for (let d = 19000; d < 19700; d += 7) for (let i = 0; i < 5; i++) {
  const h = teams[(i + d) % 10], a = teams[(i + 5 + d) % 10]; if (h === a) continue;
  const hg = pois(1.4 * strength[h] / strength[a]), ag = pois(1.1 * strength[a] / strength[h]);
  const hth = Math.min(hg, pois(0.45 * hg + 0.1)), hta = Math.min(ag, pois(0.45 * ag + 0.1));
  rows.push({ d, div: 'SP1', h, a, hg, ag, hth, hta, hc: pois(5.2), ac: pois(4.4), hy: pois(2.1), ay: pois(2.4), hr: 0, ar: 0, hxg: hg * 0.8 + 0.3, axg: ag * 0.8 + 0.2 });
}
const set = M.fitFootballSet(rows, 19700, 0.0015), R = M.footballRatings(rows);
ok(set.ft && set.ht && set.sh && set.co && set.ca && set.fx, 'se ajustan los seis modelos de fútbol');
ok(set.caTrend > 0.7 && set.caTrend < 1.3, `tendencia de tarjetas razonable (${set.caTrend})`);
for (const adj of [null, { h: 0.85, a: 1.1 }]) {
  const P = M.footballPredict(set, R.feat('J', 'A'), 'J', 'A', adj), g = Object.fromEntries(P.groups.map(x => [x.title, x.rows]));
  near(sum(g['Resultado'].map(r => r.p)), 1, 1e-9, '1X2 suma 1');
  near(sum(g['Goles exactos'].map(r => r.p)), 1, 1e-6, 'goles exactos suma 1');
  near(sum(g['Margen de victoria'].map(r => r.p)), 1, 1e-6, 'margen de victoria suma 1');
  near(sum(g['Descanso/final'].map(r => r.p)), 1, 1e-6, 'descanso/final suma 1');
  near(sum(g['Par o impar'].map(r => r.p)), 1, 1e-9, 'par/impar suma 1');
  for (const t of ['Goles totales', 'Córners', 'Tarjetas (amarillas + rojas)']) {
    const over = g[t].filter(r => r.label.startsWith('Más de')).map(r => r.p), under = g[t].filter(r => r.label.startsWith('Menos de')).map(r => r.p);
    over.forEach((p, i) => near(p + under[i], 1, 1e-9, `${t}: más + menos = 1`));
    ok(over.every((p, i) => i === 0 || p <= over[i - 1] + 1e-12), `${t}: «más de» baja al subir la línea`);
  }
  for (const r of g['Hándicap asiático']) ok(r.p >= 0 && r.p <= 1 && (r.push || 0) >= 0 && r.p + (r.push || 0) <= 1 + 1e-9, `hándicap ${r.label} válido`);
  ok(P.summary.H > P.summary.A, 'el equipo fuerte en casa es favorito');
  ok(P.groups.flatMap(x => x.rows).every(r => r.p >= -1e-12 && r.p <= 1 + 1e-12), 'todas las probabilidades entre 0 y 1');
}
const base = M.footballPredict(set, R.feat('J', 'A'), 'J', 'A'), injured = M.footballPredict(set, R.feat('J', 'A'), 'J', 'A', { h: 0.8, a: 1 });
ok(injured.summary.H < base.summary.H && injured.summary.lam < base.summary.lam, 'las bajas del local bajan su victoria y sus goles');
const pick = M.footballPick(base.summary, 'J', 'A'); ok(pick.p >= 0.5 || pick.market === '1X2', 'el pronóstico principal es coherente');
// ---- liga sin xG: el más/menos 2,5 pasa por la calibración y el 1X2 no cambia ----
const setNoXg = M.fitFootballSet(rows.map(r => ({ ...r, hxg: null, axg: null })), 19700, 0.0015);
ok(!setNoXg.fx, 'sin xG no hay modelo mezcla');
const Pc = M.footballPredict(setNoXg, R.feat('J', 'A'), 'J', 'A'), gc = Object.fromEntries(Pc.groups.map(x => [x.title, x.rows]));
near(sum(gc['Resultado'].map(r => r.p)), 1, 1e-9, 'calibrado: 1X2 suma 1');
near(sum(gc['Goles exactos'].map(r => r.p)), 1, 1e-6, 'calibrado: goles exactos suma 1');
const raw = M.footballMarkets(M.rescaleGrid(M.dcGrid(setNoXg.ft, 'J', 'A'), [Pc.summary.H, Pc.summary.D, Pc.summary.A])).over(2.5);
const want = 1 / (1 + Math.exp(-(0.725 * Math.log(raw / (1 - raw)) + 0.092)));
near(Pc.summary.o25, want, 2e-3, 'calibrado: más de 2,5 sigue la fórmula validada');
// ---- ratings de cuotas pasadas y GAP (tiros a puerta) ----
const rowsMk = rows.map(r => ({ ...r, il: 1.4 * strength[r.h] / strength[r.a], im: 1.1 * strength[r.a] / strength[r.h], hst: 3 + 2 * strength[r.h], ast: 3 + 2 * strength[r.a] }));
const setMk = M.fitFootballSet(rowsMk, 19700, 0.0015), Rmk = M.footballRatings(rowsMk), mkJA = M.marketPredict(setMk.mk, "J", "A");
ok(setMk.mk && mkJA && mkJA.p[0] > 0.6, `ratings de cuotas: el fuerte en casa es claro favorito (${mkJA && mkJA.p[0].toFixed(3)})`);
{ const rr = []; for (let d = 19000; d < 19700; d++) { const h = teams[Math.floor(rnd() * 10)]; let a = h; while (a === h) a = teams[Math.floor(rnd() * 10)]; rr.push({ d, h, a, il: 1.4 * strength[h] / strength[a], im: 1.1 * strength[a] / strength[h] }); }
  const p = M.marketPredict(M.fitMarket(rr, 19700), 'J', 'A'); near(p.l, 1.4 * strength.J / strength.A, 0.4, 'ratings de cuotas: recupera los goles implícitos del local'); near(p.m, 1.1 * strength.A / strength.J, 0.06, 'ratings de cuotas: y los del visitante'); }
ok(Rmk.feat('J', 'A').gap > 0.5, 'GAP: el equipo que más tira a puerta tiene ventaja');
const Pm = M.footballPredict(setMk, Rmk.feat('J', 'A'), 'J', 'A'), gm = Object.fromEntries(Pm.groups.map(x => [x.title, x.rows]));
near(sum(gm['Resultado'].map(r => r.p)), 1, 1e-9, 'con cuotas: 1X2 suma 1'); near(sum(gm['Goles exactos'].map(r => r.p)), 1, 1e-6, 'con cuotas: goles exactos suma 1');
near(Pm.summary.o25, (1 - M.MK.ou) * Pc.summary.o25 + M.MK.ou * M.marketPredict(setMk.mk, 'J', 'A').o, 0.08, 'con cuotas: más de 2,5 mezcla modelo y cuotas');
// ---- europeo ----
const E = M.eloPredict(1900, 1700, 'X', 'Y'); near(E.summary.H + E.summary.D + E.summary.A, 1, 1e-9, 'europeo 1X2 suma 1'); ok(E.summary.H > 0.5, 'Elo +200 en casa es favorito claro');
const En = M.eloPredict(1800, 1800, 'X', 'Y', true); near(En.summary.H, En.summary.A, 1e-9, 'campo neutral e igual Elo: simétrico');
// ---- cuotas sin margen ----
near(sum(M.fairProbs([1.9, 3.5, 4.2])), 1, 1e-9, 'Shin suma 1'); near(sum(M.fairProbs([1.8, 2.1])), 1, 1e-9, 'potencia suma 1');
// ---- baloncesto ----
const brow = []; for (let d = 19000; d < 19300; d++) { const h = teams[d % 10], a = teams[(d + 3) % 10]; brow.push({ d, h, a, hp: Math.round(110 + 8 * strength[h] - 6 * strength[a] + (rnd() - 0.5) * 20), ap: Math.round(108 + 8 * strength[a] - 6 * strength[h] + (rnd() - 0.5) * 20) }); }
const bm = M.fitPts(brow, 19300, 0.01), sd = M.ptsSD(bm, brow), B = M.basketPredict(bm, sd, 'J', 'A');
ok(sd.margin > 3 && sd.margin < 25, `dispersión del margen razonable (${sd.margin})`);
near(B.groups[0].rows[0].p + B.groups[0].rows[1].p, 1, 1e-9, 'baloncesto: ganador suma 1');
for (const g of B.groups.slice(1)) for (let i = 0; i < g.rows.length; i += 2) near(g.rows[i].p + g.rows[i + 1].p + (g.rows[i].push || 0), 1, 1e-6, `${g.title}: suma 1`);
const fat0 = M.nbaFatigue([{ d: 10, h: 'Boston Celtics', a: 'Miami Heat' }], 'Boston Celtics', 'Miami Heat', 12); near(fat0.adj, 0, 1e-9, 'mismo descanso y sin viaje: sin ajuste');
const fat1 = M.nbaFatigue([{ d: 10, h: 'Boston Celtics', a: 'Miami Heat' }, { d: 11, h: 'LA Clippers', a: 'Miami Heat' }], 'Boston Celtics', 'Miami Heat', 12);
ok(fat1.adj > 2, 'rival en segunda noche seguida tras cruzar el país: ventaja para el local');
// ---- tenis ----
for (const bo of [3, 5]) for (const p of [0.3, 0.5, 0.8]) {
  const T = M.tennisFromProb(p, bo, 0.62); near(sum(T.dist.map(x => x.p)), 1, 1e-6, `tenis bo${bo}: distribución suma 1`);
  near(sum(T.dist.filter(x => x.sa > x.sb).map(x => x.p)), p, 2e-3, `tenis bo${bo}: reproduce la probabilidad ${p}`);
  const X = M.tennisExtras(T.pa, T.pb, T.dist); ok(X.tieBreak >= 0 && X.tieBreak <= 1 && X.firstSetA >= 0 && X.firstSetA <= 1, 'tenis: extras válidos');
}
near(M.matchWin(0.62, 0.62, 3), 0.5, 1e-9, 'tenis: jugadores iguales, 50%');
// ---- apuesta del día y selección ----
const P2 = await import(path.join(ROOT, 'pipeline', 'predict.mjs'));
const mk = (id, iso, p, hit) => ({ id, home: id, away: 'x', kickoff: iso, pick: { p, label: id }, ...(hit === undefined ? {} : { eval: { pick: { p, hit } } }) });
const H = { a: mk('a', '2026-01-10T18:00:00Z', 0.9, true), b: mk('b', '2026-01-10T20:00:00Z', 0.7, false), c: mk('c', '2026-01-10T21:00:00Z', 0.5, true),
  d: mk('d', '2026-01-11T18:00:00Z', 0.8, false), e: mk('e', '2026-01-12T18:00:00Z', 0.95) };
const S1 = P2.dailyPicks(Object.values(H), '2026-01-10');
ok(S1.bet.id === 'a' && S1.picks.map(e => e.id).join() === 'a,b', 'apuesta del día: la más probable y selección ≥65% ordenada');
ok(P2.dailyFor(Object.values(H), Date.parse('2026-01-10T19:00:00Z')).day === '2026-01-10', 'apuesta del día: se mantiene el día con partidos pendientes');
ok(P2.dailyFor(Object.values(H), Date.parse('2026-01-10T22:00:00Z')).day === '2026-01-11', 'apuesta del día: pasa al día siguiente al empezar todos');
const DP = P2.performance(H).daily;
ok(DP.bet.n === 2 && DP.bet.hits === 1 && DP.picks.n === 3 && DP.picks.hits === 1 && DP.full.n === 1 && DP.full.hits === 0, `seguimiento de la apuesta del día (${JSON.stringify(DP)})`);
// ---- motivos de cada pronóstico ----
const Th = new Map([['A', [{ f: 2, a: 0 }, { f: 3, a: 1 }, { f: 1, a: 1 }, { f: 2, a: 1 }, { f: 4, a: 0 }]], ['B', [{ f: 0, a: 2 }, { f: 1, a: 1 }, { f: 0, a: 3 }, { f: 1, a: 2 }, { f: 0, a: 1 }]]]);
const Wf = P2.whyFootball({ home: 'A', away: 'B', lam: 2.1, mu: 0.6, pick: { code: 'H' } }, Th, new Map([['A', 1700], ['B', 1500]]), { B: { players: [{}, {}] } });
ok(Wf.length === 3 && Wf[0] === 'B tiene 2 bajas' && Wf[1].includes('200 puntos') && Wf[2].includes('4V 1E 0D'), `motivos del fútbol (${Wf.join(' | ')})`);
const Wo = P2.whyFootball({ home: 'A', away: 'B', lam: 2.1, mu: 0.6, pick: { code: 'O' } }, Th, null);
ok(Wo[0].includes('2,7') && Wo[1].includes('A 3'), `motivos del más de 2,5 (${Wo.join(' | ')})`);
const Wb = P2.whyBasket({ home: 'A', away: 'B', ph: 112, pa: 104, margin: 8, pick: { code: 'H' }, fatigue: { b2bA: true } }, Th);
ok(Wb[0] === 'B juega su segunda noche seguida' && Wb[1].includes('por 8,0'), `motivos del baloncesto (${Wb.join(' | ')})`);
// mejor cuota: casa los nombres de dos fuentes distintas y no confunde equipos de la misma ciudad
const MB = [{ home: 'Ath Madrid', away: 'Sevilla', kickoff: '2026-10-25T19:00:00Z', pick: { code: 'H' } }, { home: 'Real Madrid', away: 'Getafe', kickoff: '2026-10-25T14:00:00Z', pick: { code: 'O' } }];
const nb = P2.attachBest(MB, { best: [{ home: 'Atlético Madrid', away: 'Sevilla FC', kickoff: '2026-10-25T19:00:00Z', H: [1.9, 'Pinnacle', 8] },
  { home: 'Real Madrid', away: 'Getafe CF', kickoff: '2026-10-25T14:00:00Z', O: [1.8, 'Codere', 6] }] });
ok(nb === 2 && MB[0].best.odds === 1.9 && MB[1].best.book === 'Codere', `mejor cuota casada (${JSON.stringify(MB.map(m => m.best))})`);
{ const H = { x: { id: 'x', sport: 'nba', leagueName: 'NBA', home: 'A', away: 'B', kickoff: new Date(Date.now() - 864e5).toISOString(), pick: { label: 'Gana A', p: 0.7123, code: 'H' }, best: { odds: 1.5 }, fair: { H: 1.45 },
    eval: { ganador: { p: 0.7123, hit: true }, pick: { p: 0.7123, hit: true } } }, y: { id: 'y', kickoff: new Date().toISOString(), pick: { p: 0.6 } } };
  const { names, rows: R } = P2.historyRows(H, Date.now());
  ok(R.length === 1 && R[0].p === 0.712 && R[0].r === 1 && R[0].o === 1.5 && R[0].f === 1.45 && names[R[0].m[0][0]] === 'ganador' && R[0].m[0][2] === 1 && !names.includes('pick'), 'historial: solo resueltos, con cuota y mercados'); }
{ // todos los mercados: código «tipo>línea» o «tipo=valor», probabilidades en tantos por mil, comprobados con el resultado
  const MKm = await import('../pipeline/markets.mjs');
  const G = MKm && M.calibrateOU(M.rescaleGrid(M.poisGrid(1.5, 1.1), [0.45, 0.27, 0.28]), [0.45, 0.27, 0.28], 0.5);
  const fm = MKm.footballMarkets({ G }, { corners: 10, cards: 4.5 });
  const csSum = Object.entries(fm).filter(([k]) => k.startsWith('cs=')).reduce((s, [, v]) => s + v, 0);
  ok(Math.abs(fm['tot>2.5'] - 500) <= 1 && fm['marg>-0.5'] > fm['marg>0.5'] && csSum > 950 && csSum <= 1001 && fm['co>9.5'] > 0 && Object.keys(fm).length > 80, `fútbol: ${Object.keys(fm).length} mercados coherentes`);
  const V = MKm.values('futbol', { hg: 2, ag: 1, hth: 0, hta: 1, corners: 11, cards: 3, ch: 7, cA: 4, kh: 1, ka: 2 });
  ok(V.tot === 3 && V.hf === '2/1' && V.half === '2' && V.shr === '1' && V.cs === '2-1' && V.wm === 'L1' && V.cor === '1' && V.car === '2' && V.hBtts === 1, 'fútbol: magnitudes del resultado');
  const tm = MKm.tennisMarkets(0.7, 3, 0.62), ss = Object.entries(tm).filter(([k]) => k.startsWith('ss=')).reduce((s, [, v]) => s + v, 0);
  ok(Math.abs(ss - 1000) <= 3 && tm['sa>0.5'] > 800 && Object.keys(tm).length > 40, `tenis: ${Object.keys(tm).length} mercados coherentes`);
  const bm = MKm.basketMarkets({ P: { margin: 6, total: 220, ph: 113, pa: 107 } }, M.NBA_SD), wm = Object.entries(bm).filter(([k]) => k.startsWith('wm=')).reduce((s, [, v]) => s + v, 0);
  ok(Math.abs(wm - 1000) <= 3 && bm['marg>6.5'] < 500 && bm['marg>4.5'] > 500, 'baloncesto: mercados coherentes');
  const A = MKm.aggregate([{ s: 'futbol', r: { hg: 2, ag: 1 }, m: { 'tot>2.5': 600, 'tot>3.5': 300, 'cs=1-0': 100, 'cs=2-1': 120 } },
    { s: 'tenis', r: { hp: 2, ap: 0, games: 20, gdiff: 6 }, m: { 'tot>21.5': 300, 'tot>22.5': 450, 'tot>23.5': 600, 'ss=2-0': 550, 'ss=2-1': 250 } }]);
  const f = k => A.futbol.find(x => x.k === k), tn = k => A.tenis.find(x => x.k === k);
  ok(f('tot>2.5').hits === 1 && f('tot>3.5').hits === 1 && f('cs=').hits === 1 && f('cs=').l === 'Marcador exacto (el más probable)' && tn('tot>0').hits === 1 && tn('tot>-1').hits === 1 && tn('ss=').hits === 1, 'agregado: acierto por mercado y líneas relativas en tenis');
  const old = P2.evaluate({ sport: 'nba', pick: { code: 'A', p: 0.6 }, result: { hp: 90, ap: 100 } }); ok(Object.keys(old).length === 2, 'evaluación principal sin cambios');
  // ESPN: primer gol, fueras de juego y goleadores (el gol en propia puerta se corrige si no cuadra con el marcador)
  const rec = { div: 'SP1', date: '2026-10-25', h: 'Real Madrid', a: 'FC Barcelona', hg: 2, ag: 1, offH: 3, offA: 1,
    goals: [{ min: 12, side: 'A', p: 'Lewandowski', og: false }, { min: 40, side: 'A', p: 'Araujo', og: true }, { min: 70, side: 'H', p: 'Mbappé', og: false }] };
  const er = P2.espnResult(rec, 'Mbappé', 'Yamal');
  ok(er.fg === '2' && er.fgm === 12 && er.offH === 3 && er.tsh === 1 && er.tsa === 0, `ESPN: primer gol y goleadores (${JSON.stringify(er)})`);
  ok(Object.keys(P2.espnResult({ ...rec, hg: 5 })).length === 0, 'ESPN: si los goles no cuadran con el marcador, no se usa');
  const Ff = { divs: ['SP1'], teams: ['Real Madrid', 'Barcelona'], date: [Math.floor(Date.parse('2026-10-25') / 864e5)], div: [0], h: [0], a: [1] };
  const ix = P2.espnIndex(Ff, { k: rec });
  ok(ix.find('SP1', Ff.date[0], 'Real Madrid', 'Barcelona') === rec && ix.off('SP1', 'Real Madrid') === null, 'ESPN: enlace de nombres y mínimo de partidos');
  const Vf = MKm.values('futbol', { hg: 1, ag: 0, hsh: 12, ash: 9, hst: 5, ast: 2, hfo: 10, afo: 14, fg: '1', fgm: 33, offH: 2, offA: 1, tsh: 1 });
  ok(Vf.sst === 21 && Vf.sor === '1' && Vf.fo1 === '2' && Vf.fgm === 33 && Vf.off === 3 && Vf.tsh === 1, 'fútbol: tiros, faltas, primer gol y fueras de juego');
  const Fm = MKm.footballMarkets({ G: M.poisGrid(1.4, 1.1), GSS: M.poisGrid(13, 10, 40), GFO: M.poisGrid(11, 12, 35) }, {}, { offH: 2, offA: 1.5, tsH: { name: 'X', rate: 0.5 } });
  const Fs = MKm.footballMarkets({ G: M.poisGrid(1.4, 1.1) }, {}, { stats: { pass: { mH: 480, mA: 400, sd: 80 }, sav: { mH: 3, mA: 4, sd: 1.5 }, pos: { mH: 55, mA: 48, sd: 6 } } });
  ok(Math.abs(Fs['passt>880.5'] - 500) < 10 && Fs['passr=1'] > 700 && Fs['savh>3.5'] < 500 && Fs['posh>50.5'] > 600, 'fútbol: mercados de estadísticas de ESPN');
  const Vs = MKm.values('futbol', { hg: 1, ag: 1, st: { H: { pass: 500, sav: 2, pos: 61 }, A: { pass: 350, sav: 5, pos: 39 } } });
  ok(Vs.passt === 850 && Vs.passr === '1' && Vs.sava === 5 && Vs.posh === 61, 'fútbol: magnitudes de las estadísticas de ESPN');
  const As = MKm.aggregate([{ s: 'futbol', r: { hg: 1, ag: 1, st: { H: { pass: 500 }, A: { pass: 350 } } }, m: { 'passt>800.5': 700, 'passt>840.5': 520, 'passt>880.5': 400 } }]).futbol;
  ok(As.find(x => x.k === 'passt>0') && As.find(x => x.k === 'passt>0').hits === 1 && As.find(x => x.k === 'passt>0').l.startsWith('Pases (total'), 'fútbol: estadísticas agrupadas por distancia a la línea justa');
  ok(Fm['fg=1'] > Fm['fg=2'] && Fm['fgm>15'] > Fm['fgm>45'] && Fm['sst>22.5'] > 0 && Fm['off>3.5'] > 0 && Math.abs(Fm['tsh>0.5'] - 393) <= 1, 'fútbol: mercados de tiros, primer gol, fueras de juego y goleador'); }
{ const now = Date.parse('2026-11-20T12:00:00Z'), e = (k, ev) => ({ kickoff: k, ...(ev ? { eval: { pick: { hit: true } } } : {}) });
  const { active, months } = P2.splitHistory({ a: e('2026-10-01T18:00:00Z', 1), b: e('2026-11-18T18:00:00Z', 1), c: e('2026-09-30T18:00:00Z', 0), d: e('2026-11-25T18:00:00Z', 0) }, now);
  ok(Object.keys(active).sort().join() === 'b,c,d' && Object.keys(months['2026-10']).join() === 'a' && Object.keys(months).length === 1, 'historial: resueltos de hace más de 10 días al archivo mensual'); }
{ const MKc = await import('../pipeline/markets.mjs'), L = [];   // calibración por mercado: el modelo dice 35% y pasa el 55% -> se corrige al alza
  for (let i = 0; i < 400; i++) L.push({ s: 'futbol', d: `2026-11-${String(3 + i % 25).padStart(2, '0')}`, r: { hg: i % 2 ? 3 : 1, ag: 0, corners: i % 20 < 11 ? 11 : 8 }, m: { 'co>9.5': 350, 'tot>2.5': 500 } });
  const C = MKc.fitMarketCalib(L), k = C.futbol?.['co>9.5'];
  ok(k && MKc.calibrate(0.35, k) > 0.48 && MKc.calibrate(0.35, k) < 0.62 && !C.futbol['tot>2.5'], `calibración por mercado (${JSON.stringify(k)})`);
  const m = [{ sport: 'futbol', home: 'A', away: 'B', H: 0.4, D: 0.3, A: 0.3, o25: 0.35, btts: 0.5, co95: 0.35, pick: { code: 'H', p: 0.4 } }];
  P2.applyCalib(m, {}, { futbol: { 'tot>2.5': { a: 0.8, c: 1 } } });
  ok(m[0].o25 > 0.5 && m[0].raw.o25 === 0.35 && m[0].pick.code === 'O', 'calibración aplicada al más/menos 2,5 y al pronóstico principal'); }
{ const r = P2.marketReport({ futbol: [{ l: 'Córners: más/menos 9,5', n: 180, hits: 83, exp: 117 }, { l: 'Goles: más/menos 1,5', n: 180, hits: 146, exp: 135 }, { l: 'Poco', n: 10, hits: 1, exp: 9 }] });
  ok(r && r.join('\n').includes('Córners') && r.join('\n').includes('+6,1') && !r.join('\n').includes('Poco'), 'informe semanal de mercados'); }
{ const mk = (i, p, hit, odds) => ({ sport: 'tenis', kickoff: new Date(Date.UTC(2026, 9, 1) + i * 36e5).toISOString(), pick: { p, code: 'H' }, best: { odds }, eval: { pick: { hit } } });
  const D = []; for (let i = 0; i < 420; i++) D.push(mk(i, i % 2 ? 0.6 : 0.7, i % 4 !== 0, 1.5));
  const R = P2.compareRules(D), a = R.find(x => x.name.startsWith('Más probable')), b = R.find(x => x.name.startsWith('Con cuota'));
  ok(a.n === 210 && Math.abs(a.roi + 0.25) < 0.01 && !a.ok && b.ok && b.roi === 0.5 && R.length === 15, 'comparador de reglas'); }

// ---- valor también en otras salidas del fútbol (goles, 1X2) ----
{ const e = { id: 'f1', sport: 'futbol', league: 'SP1', home: 'Betis', away: 'Celta', kickoff: '2026-12-01T20:00:00Z', H: 0.5, D: 0.27, A: 0.23, o25: 0.70,
    pick: { p: 0.5, code: 'H', label: 'Gana Betis' }, best: { odds: 1.9, book: 'Bet365' }, fair: { H: 2.1, D: 3.5, A: 4.2, O: 1.55, U: 2.6 },
    esOdds: { H: [1.9, 'Bet365'], O: [1.5, 'Bwin'], U: [2.5, 'Bet365'] }, result: { hg: 2, ag: 1 }, eval: { pick: { hit: true } } };
  const C = P2.valueCands(e), o = C.find(v => v.pick.code === 'O');
  ok(C.length === 3 && o.pick.label === 'Más de 2,5 goles' && o.best.odds === 1.5 && o.eval.pick.hit === true && P2.isValueBet(o) && !P2.isValueBet(C[0]), `candidatas de goles (${C.map(v => v.pick.code)})`);
  const d = P2.dailyPicks([e], '2026-12-01'); ok(d.value.length === 1 && d.value[0].pick.code === 'O', 'valor: elige la salida de goles');
  const eW = { ...e, blendW: 0 }, oW = P2.valueCands(eW).find(v => v.pick.code === 'O');
  ok(Math.abs(oW.pick.p - 1 / 1.55) < 1e-9 && !P2.isValueBet(oW), `con peso 0 (fútbol) la salida alternativa es el mercado: sin «valor» falso (${oW.pick.p})`);
  const sent = {}; ok(P2.valueAlerts([e], sent, Date.parse('2026-12-01T10:00:00Z')).length === 1, 'aviso temprano de apuesta nueva');
  sent['f1|O'] = { t: '2026-12-01T09:00:00Z' }; ok(P2.valueAlerts([e], sent, Date.parse('2026-12-01T10:00:00Z')).length === 0, 'no repite el aviso'); }
// ---- tenis: cuotas guardadas rellenan partidos sin cuotas ----
{ const T = { players: ['Alcaraz C.', 'Sinner J.'], date: [20787], w: [1], l: [0], pW: [null], pL: [null], bW: [null], mW: [null] };
  const n = P2.fillTennisOdds(T, [{ sport: 'tenis', home: 'Alcaraz C.', away: 'Sinner J.', kickoff: '2026-12-01T10:00:00Z', fair: { H: 1.8, A: 2.25 } }]);
  ok(n === 1 && T.pW[0] === 2.25 && T.pL[0] === 1.8, `tenis: cuotas rellenadas al ganador (${T.pW},${T.pL})`); }

// ---- estado de las fuentes ----
{ const now = Date.parse('2026-12-01T12:00:00Z'), h = x => new Date(now - x * 36e5).toISOString();
  const L = P2.sourceStatus({ fd: { try: h(0), ok: h(0) }, clubelo: { try: h(0), ok: h(100), err: 'timeout' }, understat: { try: h(0), err: 'HTML' }, nba: { try: h(0), ok: h(5), err: 'x' } },
    { fd: { date: h(24 * 9) } }, now);
  const S = Object.fromEntries(L.map(x => [x.id, x.status]));
  ok(S.fd === 'stale' && S.clubelo === 'down' && S.understat === 'down' && S.nba === 'warn' && S.fotos === 'pending', `estados de fuentes (${JSON.stringify(S)})`);
  const seen = {}, a1 = P2.sourceAlerts(L, seen), a2 = P2.sourceAlerts(L, seen);
  ok(a1.bad.length === 3 && a2.bad.length === 0, 'aviso de fuentes una sola vez');
  const L2 = L.map(x => x.id === 'clubelo' ? { ...x, status: 'ok' } : x), a3 = P2.sourceAlerts(L2, seen);
  ok(a3.back.length === 1 && a3.back[0].id === 'clubelo' && !seen.clubelo, 'aviso de fuente recuperada'); }

// ---- cuota del aviso frente al cierre ----
{ const H = { a: { kickoff: '2026-11-01T20:00:00Z', pick: { code: 'H' }, best: { odds: 1.5 }, close: { H: 1.4, O: 1.6 }, esOdds: { O: [1.7, 'Bwin'] } } };
  const r = P2.earlyOdds(H, { 'a|H': { t: '2026-11-01T08:00:00Z', odds: 1.54 }, 'a|O': { t: '2026-11-01T08:00:00Z', odds: 1.6 }, 'zz|H': { t: '2026-11-01T08:00:00Z', odds: 2 } });
  ok(r.n === 2 && r.nClose === 2 && Math.abs(r.vsClose - ((1.54 / 1.4 - 1) + 0) / 2) < 1e-9 && r.nLast === 2, `cuota del aviso (${JSON.stringify(r)})`); }

// ---- revisión mensual ----
{ const C = P2.cartera([]); const t = P2.monthlyReview({ daily: { cartera: { ...C, from: '2026-11-30' }, vsMarket: { tenis: { n: 116, modelo: 0.641, mercado: 0.64 } }, early: { n: 0 } } }, Date.parse('2026-12-01T09:00:00Z'));
  ok(/REVISIÓN MENSUAL/.test(t) && /noviembre de 2026/.test(t) && /Seguir en prueba/.test(t) && /30\/11\/2026/.test(t) && /Tenis: empate/.test(t), `revisión mensual (${t.slice(0, 120)})`); }
// ---- «Para apostar hoy»: cuota 1,30–1,60 de casa española, margen sobre el mercado (más en baloncesto), sin segunda fila, máx. 3 ----
{ const V = (o) => ({ sport: 'futbol', league: 'SP1', home: 'A', away: 'B', kickoff: '2026-12-01T20:00:00Z', pick: { p: 0.75, code: 'H' }, best: { odds: 1.45, book: 'Bet365' }, fair: { H: 1.45 }, ...o });
  ok(P2.isValueBet(V({})), 'valor: 75% contra 69% del mercado a 1,45');
  ok(!P2.isValueBet(V({ best: { odds: 1.2, book: 'Bet365' }, fair: { H: 1.5 } })), 'valor: cuota baja no compensa');
  ok(!P2.isValueBet(V({ best: { odds: 1.45, book: '1xBet' } })), 'valor: casa sin licencia española');
  ok(!P2.isValueBet(V({ league: 'E2' })), 'valor: fuera ligas de segunda fila');
  ok(!P2.isValueBet(V({ sport: 'nba', pick: { p: 0.72, code: 'H' } })) && P2.isValueBet(V({ sport: 'nba', pick: { p: 0.745, code: 'H' } })), 'valor: baloncesto pide 5 puntos');
  ok(!P2.isValueBet(V({ fair: undefined, cons: undefined })), 'valor: sin precio de mercado no se apuesta');
  const L = [0.7, 0.72, 0.74, 0.76, 0.78].map((p, i) => V({ id: 'x' + i, home: 'H' + i, pick: { p, code: 'H' } }));
  const d = P2.dailyPicks(L, '2026-12-01');
  ok(d.value.length === 3 && d.value[0].pick.p === 0.78, `valor: como mucho 3, los de más margen (${d.value.map(e => e.pick.p)})`); }
ok(P2.keepBest({ pick: { code: 'H' } }, { pick: { code: 'H' }, best: { odds: 1.5, book: 'Bet365' }, fair: { H: 1.6 } }).best?.odds === 1.5, 'conserva la mejor cuota vista si la pasada nueva no trae el partido');
ok(!P2.keepBest({ pick: { code: 'H' } }, { pick: { code: 'H' }, best: { odds: 1.5, book: '1xBet' } }).best, 'no conserva cuotas de casas sin licencia en España');
// ---- solo casas españolas: fuera 1xBet/Pinnacle; en fútbol se completa con football-data ----
{ const L = [{ sport: 'futbol', home: 'Betis', away: 'Celta', kickoff: '2026-11-29T20:00:00Z', pick: { code: 'H' }, best: { odds: 2.3, book: '1xBet' } },
             { sport: 'nba', home: 'A', away: 'B', kickoff: '2026-11-29T20:00:00Z', pick: { code: 'H' }, best: { odds: 1.9, book: 'Unibet (SE)' } }];
  const n = P2.spanishBest(L, { '2026-11-29|Betis|Celta': { H: [2.1, 'Bwin'], fair: { H: 2.2, D: 3.4, A: 3.5 } } });
  ok(n === 1 && L[0].best.odds === 2.1 && L[0].best.book === 'Bwin' && L[0].bestAny.book === '1xBet' && L[1].best.odds === 1.9 && L[0].fair.H === 2.2, `casas españolas (${JSON.stringify(L)})`); }
// ---- cartera de prueba: 2 € planos, banca y criterio de seguir o parar ----
{ const mk = (i, hit, odds, fair) => ({ kickoff: new Date(Date.UTC(2026, 9, 1) + i * 864e5).toISOString(), pick: { p: 0.6, code: 'H' }, best: odds ? { odds } : null, fair: { H: fair }, eval: { pick: { hit } } });
  const C = P2.cartera([mk(0, true, 2, 1.9), mk(1, false, 2, 1.9), mk(2, true, null, 1.9)]);
  ok(C.n === 2 && C.final === 100 && C.roi === 0 && C.state === 'test' && Math.abs(C.maxDD - 0.02 / 1.02) < 1e-3 && C.series.length === 2, `cartera corta (${JSON.stringify(C)})`);
  const L = []; for (let i = 0; i < 300; i++) L.push({ ...mk(i, i % 2 === 0, 2.1, 1.95), pick: { p: 0.5, code: 'H' } });
  ok(P2.cartera(L).state === 'go', 'cartera: luz verde con 300, beneficio y CLV positivo');
  const L2 = L.map((e, i) => ({ ...e, best: { odds: 1.8 }, eval: { pick: { hit: i % 2 === 0 } } }));
  ok(P2.cartera(L2).state === 'stop', 'cartera: parar si con 300 pierde'); }
// ---- ¿quién predice mejor? ----
{ const V = P2.marketVs([{ sport: 'tenis', pick: { p: 0.8, code: 'H' }, fair: { H: 1.5 }, eval: { pick: { hit: true } } }, { sport: 'tenis', pick: { p: 0.6, code: 'H' }, fair: { H: 1.6 }, eval: { pick: { hit: false } } }]).tenis;
  ok(V.n === 2 && V.modelo < V.mercado && V.dis.n === 1 && V.dis.hits === 1, `modelo contra mercado (${JSON.stringify(V)})`); }
ok(!P2.keepBest({ pick: { code: 'A' } }, { pick: { code: 'H' }, best: { odds: 1.5, book: 'X' } }).best, 'no conserva la cuota si el pronóstico ha cambiado');
ok(P2.keepBest({ pick: { code: 'H' }, best: { odds: 1.7 } }, { pick: { code: 'H' }, best: { odds: 1.5 } }).best.odds === 1.7, 'la cuota nueva manda sobre la vieja');
ok(P2.attachBest([{ home: 'Real Madrid', away: 'Sevilla', kickoff: '2026-10-25T19:00:00Z', pick: { code: 'H' } }], { best: [{ home: 'Atlético Madrid', away: 'Getafe', kickoff: '2026-10-25T19:00:00Z', H: [2, 'X', 3] }] }) === 0, 'no casa partidos distintos a la misma hora');
// resumen de Telegram: secciones con título y etiquetas HTML equilibradas
{
  const t0 = Date.now() + 3 * 3600e3, day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date(t0 - 6 * 3600e3));   // jornada de 6:00 a 6:00
  const m = { sport: 'futbol', league: 'SP1', leagueName: 'España - LaLiga', kickoff: new Date(t0).toISOString(), home: 'A & B', away: 'C', H: .5, D: .3, A: .2, o25: .6, pick: { label: 'Gana A', p: .7, code: 'H' }, best: { odds: 1.5, book: 'X' } };
  const S = P2.digest([m], { recent: [] }, day, {}, { day, bet: m, picks: [m] });
  const T = S.join('\n\n');
  const Sc = P2.digest([m], { recent: [] }, day, { corto: true }, { day, bet: m, picks: [m] }).join('\n');
  ok(Sc.includes('APUESTA DEL DÍA') && !Sc.includes('TODOS LOS PARTIDOS') && !Sc.includes('MÁS CONFIANZA'), 'resumen corto de la mañana');
  ok(Array.isArray(S) && T.includes('APUESTA DEL DÍA') && T.includes('TODOS LOS PARTIDOS') && T.includes('A &amp; B') && T.includes('1,50 en X'), 'resumen de Telegram con secciones');
  ok(S.every(x => (x.match(/<blockquote/g) || []).length === (x.match(/<\/blockquote>/g) || []).length && (x.match(/<b>/g) || []).length === (x.match(/<\/b>/g) || []).length), 'cada sección cierra sus etiquetas');
}
// jornada de 6:00 a 6:00: un NBA a la 1:30 (hora de Madrid) del viernes cuenta para el jueves
{
  const e = { kickoff: '2026-10-22T23:30:00Z', pick: { p: 0.8 } }, f = { kickoff: '2026-10-22T18:00:00Z', pick: { p: 0.7 } };
  const sel = P2.dailyPicks([e, f], '2026-10-22');
  ok(sel && sel.bet === e && sel.picks.length === 2 && !P2.dailyPicks([e], '2026-10-23'), 'la madrugada cuenta para la jornada anterior');
}
// el registro de apuestas recibe la cuota justa de cierre y el resultado de cada partido pronosticado
{
  const k = new Date(Date.now() - 864e5).toISOString();
  const pf = P2.performance({ x: { id: 'x', sport: 'futbol', league: 'SP1', leagueName: 'L', kickoff: k, home: 'A', away: 'B', pick: { p: .6, code: 'H', label: 'Gana A' }, fair: { H: 1.8, D: 3.6, A: 4.5 }, result: { hg: 2, ag: 1 } } });
  ok(pf.closing.x && pf.closing.x.fair.H === 1.8 && pf.closing.x.result.hg === 2, 'cierre y resultado para el registro');
}
// simulación sin dinero de la selección: 1 u a la mejor cuota
{
  const mk = (id, d, p, hit, odds) => ({ id, sport: 'futbol', league: 'SP1', leagueName: 'L', kickoff: `2026-10-${d}T18:00:00Z`, home: id, away: 'Z', pick: { p, code: 'H', label: 'Gana' },
    best: odds ? { odds } : undefined, fair: { H: 1.5 }, result: { hg: hit ? 1 : 0, ag: 0 }, eval: { pick: { p, hit: hit ? 1 : 0 } } });
  const H = { a: mk('a', 10, .8, 1, 1.4), b: mk('b', 10, .7, 0, 1.6), c: mk('c', 11, .75, 1, null) };
  const sm = P2.performance(H).daily.sim;
  ok(sm.picks.n === 3 && sm.picks.withOdds === 2 && Math.abs(sm.picks.profit - (0.4 - 1)) < 1e-9 && Math.abs(sm.picks.roi + 0.3) < 1e-9 && sm.bet.n === 2 && !sm.ready.ok, `simulación de la selección (${JSON.stringify(sm.picks)})`);
}
// combinadas: la segura junta los más probables; la de valor solo los que pagan más que la cuota justa
{
  const e = (id, p, odds, pin) => ({ id, pick: { p, code: 'H' }, best: odds ? { odds } : undefined, fair: pin ? { H: pin } : undefined });
  const C = P2.combos([e('a', .85, 1.15), e('b', .75, 1.45, 1.42), e('c', .7, 1.40), e('d', .66, 1.60, 1.62), e('e', .55, 2.0)]);
  ok(C.safe.ids.join() === 'a,b,c' && Math.abs(C.safe.p - .85 * .75 * .7) < 1e-12 && Math.abs(C.safe.odds - 1.15 * 1.45 * 1.40) < 1e-9, `combinada segura (${C.safe.ids})`);
  ok(P2.combos([e('a', .9, 1.05)]).safe === null && !('value' in P2.combos([e('a', .9, 1.05), e('b', .8, 1.1)])), 'sin combinada si no hay dos partidos que cumplan');
}
// bot de Telegram: resultados de la noche, avisos de valor, resumen semanal y comandos
{
  const now = Date.now(), dayOf = ms => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date(ms - 6 * 3600e3));
  const d0 = dayOf(now - 30 * 3600e3), past = Date.parse(`${d0}T11:00:00Z`);   // mediodía de una jornada pasada: no depende de la hora a la que corra la prueba
  const e = (id, p, hit, k, extra = {}) => ({ id, sport: 'futbol', league: 'SP1', leagueName: 'España - LaLiga', kickoff: new Date(k).toISOString(), home: id + ' FC', away: 'Rival', pick: { p, code: 'H', label: `Gana ${id}` },
    ...(hit == null ? {} : { result: { hg: hit ? 2 : 0, ag: 1 }, eval: { pick: { p, hit: hit ? 1 : 0 } } }), ...extra });
  const H = { a: e('a', .8, 1, past), b: e('b', .7, 0, past + 3600e3), c: e('c', .66, null, past + 7200e3) };
  const N = P2.nightResults(H, d0).join('\n');
  ok(N.includes('RESULTADOS DE HOY') && N.includes('✅') && N.includes('❌') && N.includes('⏳') && N.includes('1 de 2 acertados'), 'resultados de la noche');
  const W = P2.weeklySummary(H, null, now + 864e5);
  ok(W && W.join().includes('RESUMEN SEMANAL') && W.join().includes('1 de 2'), 'resumen semanal');
  const U = [{ update_id: 1, message: { chat: { id: -100 }, text: '/hoy@AldanaBot' } }, { update_id: 2, message: { chat: { id: 555 }, text: '/hoy' } }, { update_id: 3, message: { chat: { id: -100 }, text: 'hola' } }];
  const C = P2.parseCommands(U, ['-100']);
  ok(C.length === 1 && C[0].cmd === 'hoy' && C[0].chat === '-100', 'comandos: solo en tus chats');
  const J = P2.parseCommands([{ update_id: 4, message: { chat: { id: -100 }, new_chat_members: [{ first_name: 'Ana' }, { first_name: 'Bot', is_bot: true }] } }], ['-100']);
  ok(J.length === 1 && J[0].cmd === 'bienvenida' && J[0].names.join() === 'Ana' && P2.welcomeText(J[0].names).includes('/hoy'), 'bienvenida a los nuevos con los comandos');
}
// tenis automático: pronóstico de los partidos próximos y su resultado
{
  const players = ['Alto A.', 'Bajo B.', 'Medio C.'], T = { players, date: [], tour: [], surf: [], bo: [], completed: [], w: [], l: [], tourns: ['X'], tourn: [] };
  for (const c of ['W1', 'L1', 'W2', 'L2', 'W3', 'L3', 'W4', 'L4', 'W5', 'L5', 'bW', 'bL', 'pW', 'pL', 'mW', 'mL']) T[c] = [];
  const add = (d, w, l, sets) => { T.date.push(d); T.tour.push(0); T.surf.push(0); T.bo.push(3); T.completed.push(1); T.w.push(w); T.l.push(l); T.tourn.push(0);
    for (let i = 1; i <= 5; i++) { T['W' + i].push(sets[i - 1]?.[0] ?? null); T['L' + i].push(sets[i - 1]?.[1] ?? null); } for (const c of ['bW', 'bL', 'pW', 'pL', 'mW', 'mL']) T[c].push(null); };
  for (let k = 0; k < 14; k++) { add(20000 + k, 0, 1, [[6, 3], [6, 4]]); add(20000 + k, 2, 1, [[6, 4], [3, 6], [6, 2]]); add(20000 + k, 0, 2, [[6, 4], [6, 4]]); }
  const ko = new Date((20020 + 0.6) * 864e5).toISOString();
  const P = P2.predictTennis(T, [{ tour: 0, kickoff: ko, a: 'Bajo B.', b: 'Alto A.', tourn: 'Open', surf: 0, bo: 3 }, { tour: 0, kickoff: ko, a: 'Nuevo N.', b: 'Alto A.', tourn: 'Open', surf: 0, bo: 3 }]);
  ok(P.length === 1 && P[0].pick.code === 'A' && P[0].pick.label === 'Gana Alto A.' && P[0].pick.p > 0.7 && P[0].sport === 'tenis', `tenis: pronóstico (${P[0]?.pick.label} ${P[0]?.pick.p.toFixed(2)})`);
  add(20020, 0, 1, [[6, 2], [4, 6], [7, 5]]);
  const r = P2.tennisResult(P[0], T);
  ok(r && r.hp === 1 && r.ap === 2 && P2.evaluate({ ...P[0], result: r }).pick.hit === true, `tenis: resultado y acierto (${JSON.stringify(r)})`);
}
// rachas
{
  const day = k => new Date((20000 + k) * 864e5 + 18 * 3600e3).toISOString();
  const e = (id, k, hit, extra = {}) => ({ id, sport: 'futbol', league: 'SP1', leagueName: 'L', kickoff: day(k), home: id, away: 'Z', H: .6, D: .25, A: .15, pick: { p: .8, code: 'H', label: 'Gana' },
    result: { hg: hit ? 2 : 0, ag: hit ? 0 : 1 }, eval: { pick: { p: .8, hit: hit ? 1 : 0 } }, ...extra });
  const H = { a: e('a', 0, 0), b: e('b', 1, 1), c: e('c', 2, 1), d: e('d', 3, 1) };
  const sd = k => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date(Date.parse(day(k)) - 6 * 3600e3));
  const rk = P2.betStreak(H, sd(3));
  ok(rk.n === 3 && rk.hit === true, `racha de aciertos (${JSON.stringify(rk)})`);
  ok(P2.nightResults(H, sd(3)).join().includes('3 aciertos seguidos'), 'la racha sale en los resultados de la noche');
}
// mejor cuota en tenis con los jugadores en orden distinto
{ const T = [{ sport: 'tenis', home: 'Sinner J.', away: 'Alcaraz C.', kickoff: '2026-10-30T12:00:00Z', pick: { code: 'H', p: .6 } }];
  P2.attachBest(T, { best: [{ home: 'Carlos Alcaraz', away: 'Jannik Sinner', kickoff: '2026-10-30T12:00:00Z', H: [2.1, 'X', 9], A: [1.8, 'Y', 9], fair: { H: 2.2, A: 1.75 } }] });
  ok(T[0].best?.odds === 1.8 && T[0].best.fair === 1.75, `tenis: mejor cuota con orden cambiado (${JSON.stringify(T[0].best)})`); }
ok(!P2.activeCommands().some(c => ['porra', 'valor'].includes(c[0])) && P2.helpText(P2.activeCommands()).includes('/hoy'), 'comandos sin porra ni /valor');
// reajuste semanal y informe mensual
{
  const now = Date.UTC(2026, 10, 1, 10), H = {}; let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 400; k++) { const p = 0.55 + 0.4 * rnd(), real = 0.5 + (p - 0.5) * 0.6;   // el modelo exagera: lo real está más cerca del 50%
    H['t' + k] = { id: 't' + k, sport: 'tenis', league: 'atp', leagueName: 'ATP · X', kickoff: new Date(now - (100 - k / 5) * 864e5).toISOString(), home: 'A', away: 'B', pw: p, pick: { p, code: 'H', label: 'Gana A' }, result: {}, eval: { pick: { p, hit: rnd() < real ? 1 : 0 } } }; }
  const C = P2.fitCalib(H, now);
  ok(C.tenis && C.tenis.c < 0.9 && !C.baloncesto, `reajuste: corrige el exceso de confianza (${JSON.stringify(C)})`);
  const few = P2.fitCalib({ a: { ...H.t0 } }, now); ok(few.tenis.c === 1, 'reajuste: sin datos suficientes no cambia nada');
  const M2 = [{ sport: 'tenis', pw: 0.8, pick: { p: 0.8, code: 'H' } }, { sport: 'futbol', pw: 0.8, pick: { p: 0.8, code: 'H' } }]; P2.applyCalib(M2, { tenis: { c: 0.8 } });
  ok(M2[0].pick.p < 0.8 && M2[0].pwRaw === 0.8 && M2[1].pick.p === 0.8, 'reajuste: se aplica solo donde toca');
  const R = P2.monthlyReport(Object.fromEntries(Object.entries(H).map(([k, e]) => [k, { ...e, kickoff: '2026-10-15T12:00:00Z' }])), null, now);
  ok(R && R[0].includes('OCTUBRE') && R.join().includes('Tenis'), 'informe mensual');
}
// un corte de red con Telegram no para la actualización
{ const f0 = globalThis.fetch, t0 = process.env.TELEGRAM_TOKEN;
  globalThis.fetch = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } }); }; process.env.TELEGRAM_TOKEN = 'x';
  let threw = false, r; try { r = await P2.telegram(['hola'], ['-1']); } catch { threw = true; }
  globalThis.fetch = f0; if (t0 == null) delete process.env.TELEGRAM_TOKEN; else process.env.TELEGRAM_TOKEN = t0;
  ok(!threw && r === false, 'Telegram sin red: no rompe, devuelve false'); }
// ---- tenis: la forma del día mantiene la probabilidad de ganar y baja los juegos esperados ----
{ const g = T => M.sum(T.dist.map(x => (x.ga + x.gb) * x.p)), w = T => M.sum(T.dist.filter(x => x.sa > x.sb).map(x => x.p));
  const A = M.tennisFromProb(0.6, 3, 0.56, 0), B = M.tennisFromProb(0.6, 3, 0.56, 0.03);
  near(w(B), 0.6, 1e-4, 'tenis forma del día: misma probabilidad de ganar'); near(M.sum(B.dist.map(x => x.p)), 1, 1e-9, 'tenis forma del día: suma 1');
  ok(g(B) < g(A) - 0.5, `tenis forma del día: menos juegos (${g(A).toFixed(2)} → ${g(B).toFixed(2)})`); }
// ---- cuota de cierre (football-data): sin margen y buscando también el día anterior (hora UTC) ----
{ const C = { '2026-11-01|Wigan|Barnsley': [2.05, 3.4, 3.6, 1.9, 1.95] };
  const c = P2.closingFor({ sport: 'futbol', kickoff: '2026-11-02T00:30:00Z', home: 'Wigan', away: 'Barnsley' }, C);
  ok(c && c.H > 2.05 && Math.abs(1 / c.H + 1 / c.D + 1 / c.A - 1) < 1e-3 && Math.abs(1 / c.O + 1 / c.U - 1) < 1e-3, 'cierre: cuotas justas que suman 1');
  ok(P2.closingFor({ sport: 'tenis', kickoff: '2026-11-01T12:00:00Z', home: 'Wigan', away: 'Barnsley' }, C) === null, 'cierre: solo fútbol'); }
// ---- corrección por liga: una liga sistemáticamente sobrevalorada se corrige; sin sesgo no se activa ----
{ const now = Date.parse('2026-11-01T00:00:00Z'), H = {}, H2 = {};
  for (let i = 0; i < 600; i++) {
    const lgA = i % 2 === 0, j = i >> 1, k = new Date(now - (i + 1) * 36e5 * 6).toISOString(), hit = lgA ? j % 2 === 0 : j % 10 < 7;
    H['x' + i] = { sport: 'futbol', league: lgA ? 'E2' : 'SP1', leagueName: 'x', kickoff: k, pick: { p: 0.7 }, eval: { pick: { hit } } };
    H2['x' + i] = { ...H['x' + i], eval: { pick: { hit: j % 10 < 7 } } };
  }
  const L = P2.fitLeague(H, now), L2 = P2.fitLeague(H2, now);
  ok(L.on && L.off['futbol|E2'].b < -0.3 && !L.off['futbol|SP1'], `liga: corrige la liga sesgada (${JSON.stringify(L.off)})`);
  ok(!L2.on, 'liga: sin sesgo no se activa');
  const m = [{ sport: 'futbol', league: 'E2', pick: { p: 0.7 } }]; P2.applyLeague(m, L); ok(m[0].pick.p < 0.6 && m[0].pickLg === 0.7, 'liga: se aplica y guarda la original'); }
// ---- segundo modelo (apilado): aprende que el tenis está sobrevalorado; si todo cuadra, no se activa ----
{ const now = Date.parse('2026-11-01T00:00:00Z'), H = {}, H2 = {};
  for (let i = 0; i < 800; i++) {
    const ten = i % 2 === 0, j = i >> 1, k = new Date(now - (i + 1) * 36e5 * 4).toISOString(), p = 0.6 + (j % 5) * 0.06;
    const e = { sport: ten ? 'tenis' : 'futbol', league: 'x', kickoff: k, pick: { p, code: 'H' } };
    H['s' + i] = { ...e, eval: { pick: { hit: ((j * 37) % 100) / 100 < (ten ? p - 0.15 : p) } } };
    H2['s' + i] = { ...e, eval: { pick: { hit: ((j * 37) % 100) / 100 < p } } };
  }
  const S = P2.fitStack(H, now), S2 = P2.fitStack(H2, now);
  ok(S.on && S.gain > 0.01, `apilado: detecta el sesgo del tenis (${S.gain})`);
  ok(!S2.on, `apilado: sin sesgo no se activa (${S2.gain})`);
  const m = [{ sport: 'tenis', pick: { p: 0.75, code: 'H' } }]; P2.applyStack(m, S); ok(m[0].pick.p < 0.68 && m[0].pickSt === 0.75, `apilado: baja el tenis (${m[0].pick.p.toFixed(3)})`); }
// ---- Betfair: encuentra el partido aunque el orden venga al revés (tenis) y gira las cuotas ----
{ const ev = [{ home: 'Alcaraz C.', away: 'Sinner J.', kickoff: '2026-11-30T15:00:00Z', fair: { H: 1.8, A: 2.25 } }];
  const f = P2.findBf({ sport: 'tenis', home: 'Jannik Sinner', away: 'Carlos Alcaraz', kickoff: '2026-11-30T16:00:00Z' }, ev);
  ok(f && f.H === 2.25 && f.A === 1.8, `betfair: tenis al revés (${JSON.stringify(f)})`);
  ok(!P2.findBf({ sport: 'tenis', home: 'Jannik Sinner', away: 'Carlos Alcaraz', kickoff: '2026-12-02T16:00:00Z' }, ev), 'betfair: otra fecha no cuenta'); }
// ---- mezcla con Pinnacle: si el mercado acierta mejor, el peso del modelo baja; si no, se queda en 1 ----
{ const now = Date.parse('2026-11-01T00:00:00Z'), H = {}, H2 = {};
  for (let i = 0; i < 200; i++) {
    const q = 0.5 + (i % 40) / 100, hit = ((i * 7919) % 100) / 100 < q, k = new Date(now - (i + 1) * 36e5 * 10).toISOString();
    const base = { sport: 'baloncesto', kickoff: k, eval: { pick: { hit } }, fair: { H: 1 / q } };
    H['b' + i] = { ...base, pick: { code: 'H', p: 0.62 } };   // modelo plano, mercado informativo
    H2['b' + i] = { ...base, pick: { code: 'H', p: q }, fair: { H: 1 / 0.6 } };   // ahora el modelo sabe y el mercado no
  }
  const B = P2.fitBlend(H, now).baloncesto, B2 = P2.fitBlend(H2, now).baloncesto;
  ok(B.w < 0.5 && B.mercado < B.modelo, `mezcla: con mercado mejor el peso del modelo baja (${B.w})`);
  ok(B2.w >= 0.8, `mezcla: con modelo mejor el peso se queda alto (${B2.w})`);
  const m = [{ sport: 'baloncesto', pick: { code: 'H', p: 0.7 }, fair: { H: 2 } }];
  P2.applyBlend(m, { baloncesto: { w: 0.5 } });
  near(m[0].pick.p, 1 / (1 + Math.sqrt(0.3 / 0.7)), 1e-9, 'mezcla: media en logit con peso 0,5');
  ok(m[0].pickRaw === 0.7, 'mezcla: se guarda la probabilidad sin mezclar');
  const m2 = [{ sport: 'tenis', pick: { code: 'H', p: 0.7 } }]; P2.applyBlend(m2, { tenis: { w: 0.5 } }); ok(m2[0].pick.p === 0.7, 'mezcla: sin cuota de Pinnacle no cambia'); }
console.log(`${checks - fails} de ${checks} comprobaciones correctas`);
process.exit(fails ? 1 : 0);
