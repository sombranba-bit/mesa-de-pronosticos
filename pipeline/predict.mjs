// Calcula los pronósticos de los próximos partidos, guarda el historial, evalúa aciertos y envía el resumen a Telegram.
// Uso: node pipeline/predict.mjs   (lee docs/data/*.json, data/history.json y config.json)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as MK from './markets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = createRequire(import.meta.url)(path.join(ROOT, 'app', 'model.js'));
const DATA = path.join(ROOT, 'docs', 'data'), STATE = path.join(ROOT, 'data');
const read = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(o)); fs.renameSync(f + '.tmp', f); };
const NOW = Date.now(), TODAY = Math.floor(NOW / 864e5);
const COUNTRY = { SP1: 'ES', SP2: 'ES', SP3: 'ES', E0: 'EN', E1: 'EN', I1: 'IT', I2: 'IT', D1: 'DE', D2: 'DE', F1: 'FR', F2: 'FR', N1: 'NL', P1: 'PT', SC0: 'SC', SC1: 'SC', E2: 'EL', E3: 'EL', EC: 'EL', SC2: 'SL', SC3: 'SL', B1: 'BE', T1: 'TR', G1: 'GR' };
const FB_FIELDS = ['hth', 'hta', 'hc', 'ac', 'hy', 'ay', 'hr', 'ar', 'hxg', 'axg', 'hst', 'ast', 'il', 'im', 'hsh', 'ash', 'hfo', 'afo'];
const usDay = ms => Math.round(Date.parse(new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(new Date(ms)) + 'T00:00:00Z') / 864e5);
const madridDate = ms => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date(ms));   // AAAA-MM-DD
// «Jornada» de apuestas: de 6:00 a 6:00 (hora de Madrid). Los partidos de NBA de madrugada cuentan para la noche anterior,
// que es cuando se pueden apostar desde España.
const slateDay = ms => madridDate(ms - 6 * 3600e3);
const madridTime = ms => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));

// Competiciones de baloncesto: NBA y Euroliga en sus ficheros; el resto (EuroCup, ACB, ...) en basket_extra.json
export function basketComps(B) {
  const list = [['nba', 'NBA', B.nba], ['euroliga', 'Euroliga', B.euroliga]];
  for (const [k, v] of Object.entries(B.extra?.comps || {})) list.push([k, v.name, v]);
  return list.filter(([, , D]) => D && D.date && D.date.length);
}

// ---------- motivos breves de cada pronóstico (solo con datos que usa el modelo) ----------
const n1 = x => x.toFixed(1).replace('.', ','), pcs = p => Math.round(p * 100) + '%';
function teamHistory(rows, gf, ga) {   // últimos partidos de cada equipo, del más antiguo al más reciente
  const T = new Map(), add = (t, f, a, d) => { if (!T.has(t)) T.set(t, []); T.get(t).push({ f, a, d }); };
  for (const r of rows) { add(r.h, r[gf], r[ga], r.d); add(r.a, r[ga], r[gf], r.d); }
  return T;
}
function formTxt(list, n, draws = true) {
  const g = (list || []).slice(-n); if (g.length < 3) return null;
  const w = g.filter(x => x.f > x.a).length, d = g.filter(x => x.f === x.a).length;
  return draws ? `${w}V ${d}E ${g.length - w - d}D` : `${w}-${g.length - w}`;
}
export function whyFootball(m, T, elo, inj = {}) {
  const c = m.pick.code, h = T.get(m.home) || [], a = T.get(m.away) || [], out = [];
  const lastN = (l, k) => l.slice(-k), avg = (l, f) => l.reduce((s, x) => s + f(x), 0) / l.length;
  const injTxt = t => { const n = inj[t]?.players?.length; return n ? `${t} tiene ${n} ${n === 1 ? 'baja' : 'bajas'}` : null; };
  if (c === 'H' || c === 'A') {
    const [fav, riv, fl, rl] = c === 'H' ? [m.home, m.away, h, a] : [m.away, m.home, a, h];
    const de = elo ? Math.round((elo.get(fav) ?? 1500) - (elo.get(riv) ?? 1500)) : null;
    if (de > 0) out.push(`${fav} está ${de} puntos de Elo por encima`);
    else if (de !== null && c === 'H') out.push(`Ventaja de jugar en casa pese a un Elo similar o menor`);
    const f1 = formTxt(fl, 5), f2 = formTxt(rl, 5);
    if (f1 && f2) out.push(`Forma (últimos 5): ${fav} ${f1}, ${riv} ${f2}`);
    out.push(`Goles esperados ${n1(m.lam)}–${n1(m.mu)}${c === 'H' ? ', y juega en casa' : ''}`);
    const ij = injTxt(riv); if (ij) out.unshift(ij);
  } else if (c === 'D') {
    const de = elo ? Math.abs(Math.round((elo.get(m.home) ?? 1500) - (elo.get(m.away) ?? 1500))) : null;
    if (de !== null) out.push(`Equipos muy igualados (${de} puntos de Elo de diferencia)`);
    out.push(`Pocos goles esperados: ${n1(m.lam + m.mu)} entre los dos`);
  } else if (c === 'O' || c === 'U') {
    out.push(`Goles esperados: ${n1(m.lam + m.mu)} entre los dos (${n1(m.lam)}–${n1(m.mu)})`);
    const hh = lastN(h, 8), aa = lastN(a, 8);
    if (hh.length >= 5 && aa.length >= 5) {
      const line = x => x.f + x.a > 2.5;
      out.push(`${c === 'O' ? 'Más' : 'Menos'} de 2,5 en sus últimos 8: ${m.home} ${hh.filter(x => line(x) === (c === 'O')).length}, ${m.away} ${aa.filter(x => line(x) === (c === 'O')).length}`);
      out.push(`Media de goles en esos partidos: ${n1(avg(hh, x => x.f + x.a))} y ${n1(avg(aa, x => x.f + x.a))}`);
    }
  } else {
    out.push(`Goles esperados de cada uno: ${n1(m.lam)} y ${n1(m.mu)}`);
    const hh = lastN(h, 8), aa = lastN(a, 8);
    if (hh.length >= 5 && aa.length >= 5) out.push(c === 'BY'
      ? `Marcaron en sus últimos 8: ${m.home} ${hh.filter(x => x.f > 0).length}, ${m.away} ${aa.filter(x => x.f > 0).length}`
      : `Se quedaron sin marcar en sus últimos 8: ${m.home} ${hh.filter(x => x.f === 0).length}, ${m.away} ${aa.filter(x => x.f === 0).length}`);
  }
  return out.slice(0, 3);
}
export function whyBasket(m, T) {
  const homeFav = m.pick.code === 'H', [fav, riv] = homeFav ? [m.home, m.away] : [m.away, m.home], out = [];
  out.push(`Marcador esperado ${Math.round(m.ph)}–${Math.round(m.pa)}: ${fav} por ${n1(Math.abs(m.margin))} puntos`);
  const f1 = formTxt(T.get(fav), 10, false), f2 = formTxt(T.get(riv), 10, false);
  if (f1 && f2) out.push(`Últimos 10: ${fav} ${f1}, ${riv} ${f2}`);
  const F = m.fatigue;
  if (F) { const b2bRiv = homeFav ? F.b2bA : F.b2bH; if (b2bRiv) out.unshift(`${riv} juega su segunda noche seguida`); }
  if (homeFav) out.push('Juega en casa');
  return out.slice(0, 3);
}
const r4 = x => Math.round(x * 1e4) / 1e4;
export function predictAll(F, B, fixtures, injuries = {}, X = {}) {
  const matches = [], skipped = [];
  // ---------- fútbol ----------
  if (F) {
    const rows = F.date.map((d, k) => { const r = { d, div: F.divs[F.div[k]], h: F.teams[F.h[k]], a: F.teams[F.a[k]], hg: F.hg[k], ag: F.ag[k] };
      for (const f of FB_FIELDS) r[f] = F[f] ? F[f][k] : null; return r; }).sort((a, b) => a.d - b.d);
    const R = M.footballRatings(rows), T = teamHistory(rows, 'hg', 'ag'), sets = {}, names = Object.fromEntries(F.divs.map((d, i) => [d, F.divNames[i]]));
    for (const f of fixtures.football || []) {
      const c = COUNTRY[f.league]; if (!c) continue;
      if (!sets[c]) { const cr = rows.filter(r => COUNTRY[r.div] === c); sets[c] = M.fitFootballSet(cr.filter(r => r.d >= TODAY - 3 * 365), TODAY, 0.0015); }
      const ih = injuries[`${f.league}|${f.h}`], ia = injuries[`${f.league}|${f.a}`];
      const adj = (ih?.att ?? 1) !== 1 || (ia?.att ?? 1) !== 1 ? { h: ih?.att ?? 1, a: ia?.att ?? 1 } : null;
      const P = M.footballPredict(sets[c], R.feat(f.h, f.a), f.h, f.a, adj);
      if (!P) { skipped.push(`${f.h}-${f.a}`); continue; }
      const s = P.summary, pick = M.footballPick(s, f.h, f.a), m = { id: `futbol|${f.league}|${f.kickoff.slice(0, 10)}|${f.h}|${f.a}`, sport: 'futbol', league: f.league, leagueName: names[f.league],
        kickoff: f.kickoff, home: f.h, away: f.a, H: s.H, D: s.D, A: s.A, o25: s.o25, btts: s.btts, lam: s.lam, mu: s.mu, corners: s.corners, cards: s.cards,
        co95: s.co95, ca45: s.ca45, score: `${s.score.x}-${s.score.y}`, pick, ...(f.noTime ? { noTime: true } : {}) };
      const tH = X.espn?.top(f.league, f.h), tA = X.espn?.top(f.league, f.a);
      const stats = {};
      for (const k of Object.keys(MK.STAT_STEP)) { const a = X.espn?.stat(f.league, f.h, k), b = X.espn?.stat(f.league, f.a, k), sd = X.espn?.sd?.[k];
        if (a && b && sd) stats[k] = { mH: (a.for + b.against) / 2, mA: (b.for + a.against) / 2, sd: sd * 0.8 }; }   // 0,8: la media del equipo explica parte de la dispersión
      m.mx = MK.footballMarkets(P, s, { offH: X.espn?.off(f.league, f.h), offA: X.espn?.off(f.league, f.a), tsH: tH, tsA: tA, stats });
      if (tH) m.tsH = tH.name; if (tA) m.tsA = tA.name;
      if (f.ref) m.ref = f.ref;
      m.why = whyFootball(m, T, R.elo, { [f.h]: ih, [f.a]: ia });
      if (adj) { const b = M.footballPredict(sets[c], R.feat(f.h, f.a), f.h, f.a).summary; m.base = { H: b.H, D: b.D, A: b.A };
        m.injuries = [...(ih?.players || []).map(p => ({ team: f.h, ...p })), ...(ia?.players || []).map(p => ({ team: f.a, ...p }))]; }
      matches.push(m);
    }
    // competiciones europeas: Elo de ClubElo -> goles
    for (const f of fixtures.uefa || []) {
      const P = M.eloPredict(f.eh, f.ea, f.h, f.a), s = P.summary;
      matches.push({ id: `futbol|UEFA|${f.kickoff.slice(0, 10)}|${f.h}|${f.a}`, sport: 'futbol', league: 'UEFA', leagueName: f.competition || 'Competiciones europeas', kickoff: f.kickoff, noTime: f.noTime !== false, ...(f.ref ? { ref: f.ref } : {}),
        home: f.h, away: f.a, H: s.H, D: s.D, A: s.A, o25: s.o25, btts: s.btts, lam: s.lam, mu: s.mu, score: `${s.score.x}-${s.score.y}`, mx: MK.footballMarkets(P), pick: M.footballPick(s, f.h, f.a) });
      const u = matches[matches.length - 1], c = u.pick.code;
      u.why = [c === 'H' || c === 'A' || c === 'D' ? `Elo de ClubElo: ${f.h} ${Math.round(f.eh)}, ${f.a} ${Math.round(f.ea)}${c === 'H' ? ' (y juega en casa)' : ''}` : null,
        `Goles esperados ${n1(s.lam)}–${n1(s.mu)}`].filter(Boolean);
    }
  }
  // ---------- baloncesto ----------
  for (const [sport, name, D] of basketComps(B)) {
    const fx = [...(fixtures[sport] || []), ...(fixtures.basket || []).filter(f => f.league === sport)]; if (!fx.length) continue;
    const rows = D.date.map((d, k) => ({ d, h: D.teams[D.h[k]], a: D.teams[D.a[k]], hp: D.hp[k], ap: D.ap[k] })).sort((a, b) => a.d - b.d);
    const last = rows[rows.length - 1].d, bf = M.bkFit(sport), m = M.fitPts(rows.filter(r => r.d >= last - bf.days), Math.max(TODAY, last + 1), bf.xi);
    const sd = sport === 'nba' ? M.NBA_SD : M.ptsSD(m, rows), T = teamHistory(rows, 'hp', 'ap');
    for (const f of fx) {
      const fat = sport === 'nba' ? M.nbaFatigue(rows, f.h, f.a, usDay(Date.parse(f.kickoff))) : { adj: 0 };
      const P = M.basketPredict(m, sd, f.h, f.a, undefined, undefined, fat.adj); if (!P) { skipped.push(`${f.h}-${f.a}`); continue; }
      const home = P.pw >= 0.5;
      matches.push({ id: `${sport}|${f.kickoff.slice(0, 10)}|${f.h}|${f.a}`, sport, league: sport, leagueName: name, kickoff: f.kickoff, home: f.h, away: f.a, ...(f.noTime ? { noTime: true } : {}),
        pw: P.pw, ph: P.P.ph, pa: P.P.pa, margin: P.P.margin, total: P.P.total, mx: MK.basketMarkets(P, sd),
        fatigue: fat.home ? { adj: +fat.adj.toFixed(2), b2bH: fat.home.rest === 1, b2bA: fat.away.rest === 1, restH: fat.home.rest, restA: fat.away.rest } : null,
        pick: { market: 'Ganador', label: `Gana ${home ? f.h : f.a}`, p: Math.max(P.pw, 1 - P.pw), code: home ? 'H' : 'A' } });
      matches[matches.length - 1].why = whyBasket(matches[matches.length - 1], T);
    }
  }
  return { matches, skipped };
}

// Busca el resultado de un partido guardado (±1 día por husos horarios)
// ---------- Tenis: partidos de ESPN de las próximas 48 h, con el Elo (general + superficie + cuotas pasadas) de la app ----------
const SURF_ES = ['pista dura', 'tierra', 'hierba', 'moqueta'], TN_MIN_N = 3;
// Partidos recientes de ESPN llegan sin cuotas: se completan con el precio justo guardado antes del partido (Pinnacle de OddsPapi o
// la mediana de casas), para que el rating de mercado del Elo siga al día. Solo en memoria: tennis.json no cambia.
export function fillTennisOdds(T, entries) {
  if (!T?.date) return 0;
  const ix = new Map(T.players.map((p, i) => [p, i])), byPair = new Map();
  T.date.forEach((d, k) => { const key = `${Math.min(T.w[k], T.l[k])}|${Math.max(T.w[k], T.l[k])}`; (byPair.get(key) || byPair.set(key, []).get(key)).push(k); });
  T.pW ||= []; T.pL ||= []; let n = 0;
  for (const e of entries) {
    if (e.sport !== 'tenis') continue;
    const f = e.fair?.H > 1 && e.fair?.A > 1 ? e.fair : e.cons?.H > 1 && e.cons?.A > 1 ? e.cons : null, a = ix.get(e.home), b = ix.get(e.away);
    if (!f || a == null || b == null) continue;
    const d0 = Math.floor(Date.parse(e.kickoff) / 864e5);
    for (const k of byPair.get(`${Math.min(a, b)}|${Math.max(a, b)}`) || []) {
      if (Math.abs(T.date[k] - d0) > 2 || T.pW[k] > 1 || T.bW?.[k] > 1 || T.mW?.[k] > 1) continue;
      [T.pW[k], T.pL[k]] = T.w[k] === a ? [f.H, f.A] : [f.A, f.H]; n++;
    }
  }
  return n;
}
export function predictTennis(T, fx = []) {
  if (!T || !fx.length) return [];
  const E = M.runElo(T, { from: Infinity }), ix = new Map(T.players.map((p, i) => [p, i])), out = [];
  for (const f of fx) {
    const ia = ix.get(f.a), ib = ix.get(f.b);
    if (ia == null || ib == null || ia === ib || E.N[ia] < TN_MIN_N || E.N[ib] < TN_MIN_N) continue;   // jugadores sin apenas partidos: sin pronóstico
    // con 3-9 partidos el Elo aún es poco preciso: se acerca un 15% al 50% (validado 2024-26: log-loss 0,6342 -> 0,6326, acierto 63,6%)
    const few = Math.min(E.N[ia], E.N[ib]) < 10, p3r = M.eloProb(E, ia, ib, f.surf), p3 = few ? 0.5 + (p3r - 0.5) * 0.85 : p3r;
    const p = f.bo === 5 ? M.bo3to5(p3) : p3, home = p >= 0.5, tour = f.tour ? 'wta' : 'atp';
    out.push({ id: `tenis|${tour}|${f.kickoff.slice(0, 10)}|${f.a}|${f.b}`, sport: 'tenis', league: tour, leagueName: `${tour.toUpperCase()} · ${f.tourn}`, kickoff: f.kickoff,
      ...(f.noTime ? { noTime: true } : {}), home: f.a, away: f.b, pw: p, surf: f.surf, bo: f.bo, round: f.round || '', mx: MK.tennisMarkets(p, f.bo, M.BASE_SERVE[f.tour ? 1 : 0][f.surf] ?? 0.62, M.FORM_SD[f.tour ? 1 : 0]),
      pick: { market: 'Ganador', label: `Gana ${home ? f.a : f.b}`, p: Math.max(p, 1 - p), code: home ? 'H' : 'A' },
      ...(few ? { fewData: true } : {}),
      why: [...(few ? ['Pocos partidos en los datos: pronóstico prudente'] : []), `Elo ${Math.round(E.R[ia])} frente a ${Math.round(E.R[ib])}`, `En ${SURF_ES[f.surf]}: ${Math.round(E.S[f.surf][ia])} frente a ${Math.round(E.S[f.surf][ib])}`,
        ...(f.bo === 5 ? ['A cinco sets: el favorito tiene más margen'] : [])] });
  }
  return out;
}
export function tennisResult(e, T) {
  if (!T) return null;
  const d0 = Math.floor(Date.parse(e.kickoff) / 864e5), ix = new Map(T.players.map((p, i) => [p, i])), a = ix.get(e.home), b = ix.get(e.away);
  if (a == null || b == null) return null;
  for (let k = T.date.length - 1; k >= 0 && T.date[k] >= d0 - 2; k--) {
    if (T.date[k] > d0 + 2 || !((T.w[k] === a && T.l[k] === b) || (T.w[k] === b && T.l[k] === a))) continue;
    if (!T.completed[k]) return null;   // retirada o walkover: las casas suelen anularlo; no cuenta
    let ws = 0, ls = 0, g = 0, gd = 0, tb = 0, s1 = null, s1w = 0, s1l = 0; for (let i = 1; i <= 5; i++) { const W = T['W' + i][k], L = T['L' + i][k]; if (W == null || L == null) break;
      if (W > L) ws++; else if (L > W) ls++; g += W + L; gd += W - L; if (W + L === 13) tb = 1; if (i === 1) { s1 = W > L; s1w = W; s1l = L; } }
    if (!ws) ws = 1;
    const aw = T.w[k] === a, ex = g ? { games: g, gdiff: aw ? gd : -gd, tb, s1: s1 == null ? null : +(s1 === aw), s1s: aw ? `${s1w}-${s1l}` : `${s1l}-${s1w}` } : {};   // s1: 1 si el jugador A ganó el primer set
    return aw ? { hp: ws, ap: ls, ...ex } : { hp: ls, ap: ws, ...ex };
  }
  return null;
}
// ESPN (fútbol): primer gol, goleadores y fueras de juego de cada partido de liga. Los nombres de ESPN se enlazan con los de football-data
// a través de los propios resultados (misma liga, ±1 día y los dos equipos parecidos).
export function espnIndex(F, SE) {
  const recs = Object.values(SE || {}), byDay = new Map(), map = new Map();
  if (F) for (let k = 0; k < F.date.length; k++) { const key = `${F.divs[F.div[k]]}|${F.date[k]}`; (byDay.get(key) || byDay.set(key, []).get(key)).push(k); }
  const dayOf = s => Math.floor(Date.parse(s) / 864e5);
  for (const r of recs) for (const d of [dayOf(r.date) - 1, dayOf(r.date), dayOf(r.date) + 1]) for (const k of byDay.get(`${r.div}|${d}`) || []) {
    const h = F.teams[F.h[k]], a = F.teams[F.a[k]]; if (sameTeam(h, r.h) && sameTeam(a, r.a)) { map.set(`${r.div}|${h}`, r.h); map.set(`${r.div}|${a}`, r.a); }
  }
  const team = (div, t) => map.get(`${div}|${t}`);
  const last = (div, t, n) => { const T = team(div, t); return T ? recs.filter(r => r.div === div && (r.h === T || r.a === T)).sort((x, y) => y.date.localeCompare(x.date)).slice(0, n).map(r => ({ r, home: r.h === T })) : []; };
  return {
    find: (div, d, h, a) => { const H = team(div, h), A = team(div, a); return H && A ? recs.find(r => r.div === div && r.h === H && r.a === A && Math.abs(dayOf(r.date) - d) <= 1) : null; },
    // estadísticas de ESPN (pases, entradas, paradas…): media a favor y en contra de cada equipo en sus últimos 10 partidos (5 como mínimo)
    stat: (div, t, k) => { const L = last(div, t, 10).filter(({ r }) => r.st?.H?.[k] != null && r.st?.A?.[k] != null); if (L.length < 5) return null;
      const avg = f => L.reduce((s, x) => s + f(x), 0) / L.length; return { for: avg(({ r, home }) => r.st[home ? 'H' : 'A'][k]), against: avg(({ r, home }) => r.st[home ? 'A' : 'H'][k]) }; },
    sd: (() => { const o = {}; for (const r of recs) for (const s of ['H', 'A']) for (const [k, v] of Object.entries(r.st?.[s] || {})) (o[k] ||= []).push(v);
      return Object.fromEntries(Object.entries(o).filter(([, v]) => v.length >= 30).map(([k, v]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return [k, Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length)]; })); })(),
    off: (div, t) => { const L = last(div, t, 10).map(({ r, home }) => home ? r.offH : r.offA).filter(x => x != null); return L.length >= 5 ? L.reduce((s, x) => s + x, 0) / L.length : null; },
    top: (div, t) => { const L = last(div, t, 15); if (L.length < 5) return null; const c = {};
      for (const { r, home } of L) for (const g of r.goals || []) if (!g.og && g.p && g.side === (home ? 'H' : 'A')) c[g.p] = (c[g.p] || 0) + 1;
      const b = Object.entries(c).sort((x, y) => y[1] - x[1])[0]; return b && b[1] >= 2 ? { name: b[0], rate: b[1] / L.length } : null; } };
}
// primer gol (equipo y minuto) y goleadores a partir del detalle de ESPN; si los goles no cuadran con el marcador, no se usa
export function espnResult(rec, tsH, tsA) {
  if (!rec || !rec.goals) return {};
  const cnt = gs => [gs.filter(g => g.side === 'H').length, gs.filter(g => g.side === 'A').length];
  let gs = rec.goals; const [h, a] = cnt(gs);
  if (h !== rec.hg || a !== rec.ag) { const fl = gs.map(g => g.og ? { ...g, side: g.side === 'H' ? 'A' : 'H' } : g), [h2, a2] = cnt(fl); if (h2 !== rec.hg || a2 !== rec.ag) return {}; gs = fl; }
  const out = { fg: gs.length ? (gs[0].side === 'H' ? '1' : '2') : 'none', fgm: gs.length ? gs[0].min ?? 999 : 999 };
  if (rec.offH != null && rec.offA != null) Object.assign(out, { offH: rec.offH, offA: rec.offA });
  if (rec.st) out.st = rec.st;
  const scored = side => new Set(gs.filter(g => g.side === side && !g.og).map(g => g.p));
  if (tsH) out.tsh = +scored('H').has(tsH);
  if (tsA) out.tsa = +scored('A').has(tsA);
  return out;
}
export function findResult(e, F, B, U, T, X = {}) {
  if (e.sport === 'tenis') return tennisResult(e, T);
  const d0 = Math.floor(Date.parse(e.kickoff) / 864e5), v = (c, k) => (F[c] ? F[c][k] : null);
  if (e.league === 'UEFA') {   // resultados de Champions de football-data.org, con nombres de ClubElo
    const r = (U?.results || []).find(x => Math.abs(x.d - d0) <= 1 && x.h === e.home && x.a === e.away);
    return r ? { hg: r.hg, ag: r.ag, corners: null, cards: null } : null;
  }
  if (e.sport === 'futbol') {
    if (!F) return null;
    for (let k = F.date.length - 1; k >= 0; k--) { const d = F.date[k]; if (d < d0 - 1) break;
      if (d <= d0 + 1 && F.teams[F.h[k]] === e.home && F.teams[F.a[k]] === e.away)
        return { hg: F.hg[k], ag: F.ag[k], ...(v('hth', k) != null ? { hth: v('hth', k), hta: v('hta', k) } : {}),
          ...(v('hc', k) != null ? { ch: v('hc', k), cA: v('ac', k) } : {}), ...Object.fromEntries(['hsh', 'ash', 'hst', 'ast', 'hfo', 'afo'].filter(c => v(c, k) != null).map(c => [c, v(c, k)])),
          ...(X.espn ? espnResult(X.espn.find(e.league, F.date[k], e.home, e.away), e.tsH, e.tsA) : {}), ...(v('hy', k) != null ? { kh: v('hy', k) + (v('hr', k) || 0), ka: v('ay', k) + (v('ar', k) || 0) } : {}), corners: v('hc', k) != null ? v('hc', k) + v('ac', k) : null,
          cards: v('hy', k) != null ? v('hy', k) + v('ay', k) + (v('hr', k) || 0) + (v('ar', k) || 0) : null }; }
  } else {
    const D = basketComps(B).find(([s]) => s === e.sport)?.[2]; if (!D) return null;
    for (let k = D.date.length - 1; k >= 0; k--) { const d = D.date[k]; if (d < d0 - 1) break;
      if (d <= d0 + 1 && D.teams[D.h[k]] === e.home && D.teams[D.a[k]] === e.away) {
        const q = X.periods && Object.entries(X.periods).find(([key]) => { const [s, dd, h, a] = key.split('|'); return s === e.sport && Math.abs(Math.floor(Date.parse(dd) / 864e5) - d) <= 1 && sameTeam(h, e.home) && sameTeam(a, e.away); });
        return { hp: D.hp[k], ap: D.ap[k], ...(q ? { q: q[1].q, ot: q[1].ot } : {}) }; } }
  }
  return null;
}
// Evalúa un pronóstico con su resultado: devuelve los aciertos por mercado
export function evaluate(e) {
  const r = e.result, ev = {};
  const side = (p, happened) => ({ p: Math.max(p, 1 - p), hit: (p > 0.5) === happened });
  if (e.sport === 'futbol') {
    const y = r.hg > r.ag ? 'H' : r.hg === r.ag ? 'D' : 'A', fav = [['H', e.H], ['D', e.D], ['A', e.A]].reduce((b, x) => x[1] > b[1] ? x : b);
    const over = r.hg + r.ag > 2.5, both = r.hg > 0 && r.ag > 0;
    ev['1X2'] = { p: fav[1], hit: fav[0] === y };
    if (e.base) { // comparación con y sin el ajuste por bajas, en los partidos en que hubo bajas
      const fb = [['H', e.base.H], ['D', e.base.D], ['A', e.base.A]].reduce((b, x) => x[1] > b[1] ? x : b);
      ev['1X2 con bajas'] = ev['1X2']; ev['1X2 sin bajas'] = { p: fb[1], hit: fb[0] === y };
    }
    ev['más/menos 2,5'] = side(e.o25, over);
    ev['ambos marcan'] = side(e.btts, both);
    if (e.co95 != null && r.corners != null) ev['córners más/menos 9,5'] = side(e.co95, r.corners > 9.5);
    if (e.ca45 != null && r.cards != null) ev['tarjetas más/menos 4,5'] = side(e.ca45, r.cards > 4.5);
    const c = e.pick.code;
    ev.pick = { p: e.pick.p, hit: c === 'H' || c === 'D' || c === 'A' ? c === y : c === 'O' ? over : c === 'U' ? !over : c === 'BY' ? both : !both };
    e.scoreText = `${r.hg}-${r.ag}`;
  } else {
    ev.ganador = { p: e.pick.p, hit: (e.pick.code === 'H') === (r.hp > r.ap) };
    ev.pick = ev.ganador;
    e.scoreText = `${r.hp}-${r.ap}`;
  }
  return ev;
}
// Apuesta del día y selección: los pronósticos de más probabilidad del día (hora de Madrid), uno por partido y de cualquier deporte.
// Los partidos ya empezados conservan su último pronóstico previo, así la elección es la misma en la app y al medir aciertos.
export const SEL_MIN = 0.65, SEL_MAX = 5, SIM_N = 300;
// «Con cuota»: pronósticos entre el 55% y el 69% (cuota justa de 1,45 a 1,82), para quien prefiere cuotas más altas.
// En la validación (fútbol 2024-26) rinden parecido a los muy probables: más premio por acierto, más fallos.
export const ODDS_PMIN = 0.55, ODDS_PMAX = 0.69;
// Apuestas del día, regla v2 CONGELADA el 21-12-2026 (no tocar los números; si no funciona, regla nueva y cuenta desde cero).
// v1 (30-11, 4 y 6 puntos) solo dio 1 apuesta en 3 semanas. v2: cualquier salida del 1X2 o de más/menos 2,5 (fútbol) o el ganador
// (tenis, baloncesto), cuota de casa española entre 1,30 y 1,60, la mesa al menos 3 puntos por encima del mercado sin margen (5 en
// baloncesto, donde el mercado suele tener razón cuando discrepan), sin ligas de segunda fila, como mucho 3 al día, una por partido.
export const VALUE = { from: '2026-12-21', min: 1.30, max: 1.60, edge: 0.03, edgeBk: 0.05, perDay: 3 };
export const SECOND_TIER = ['E2', 'E3', 'EC', 'SC2', 'SC3', 'SP2', 'E1', 'I2', 'D2', 'F2', 'SC1'];
export function valueGap(e) {   // puntos de probabilidad que la mesa ve por encima del mercado sin margen (null si no hay mercado)
  const f = mkt(e); return f > 1 ? e.pick.p - 1 / f : null;
}
export function isValueBet(e) {
  const o = e.best?.odds, g = valueGap(e);
  return o >= VALUE.min && o <= VALUE.max && esBook(e.best.book) && g != null && g >= (SPORT_G(e) === 'baloncesto' ? VALUE.edgeBk : VALUE.edge)
    && e.pick.p * o > 1 && !(e.sport === 'futbol' && SECOND_TIER.includes(e.league));
}
// Candidatas a apostar de un partido: su pronóstico y, en fútbol, cualquier otra salida del 1X2 o de más/menos 2,5 con cuota española
// (los mercados de goles de ligas medianas están menos vigilados que el ganador).
const ALT = { H: ['1X2', e => `Gana ${e.home}`], D: ['1X2', () => 'Empate'], A: ['1X2', e => `Gana ${e.away}`], O: ['Más/menos 2,5', () => 'Más de 2,5 goles'], U: ['Más/menos 2,5', () => 'Menos de 2,5 goles'] };
const altHit = (k, r) => { const t = r.hg + r.ag; return k === 'H' ? r.hg > r.ag : k === 'D' ? r.hg === r.ag : k === 'A' ? r.hg < r.ag : k === 'O' ? t > 2.5 : t < 2.5; };
export function valueCands(e) {
  const c = [e];
  if (e.sport === 'futbol' && e.esOdds) for (const [k, b] of Object.entries(e.esOdds)) {
    if (k === e.pick?.code || !ALT[k]) continue;
    const raw = k === 'O' ? e.o25 : k === 'U' ? (e.o25 == null ? null : 1 - e.o25) : e[k];
    if (!(raw > 0 && raw < 1)) continue;
    // misma mezcla con el mercado que el pronóstico principal: sin ella, el modelo solo (peor que el mercado en fútbol) fabricaba «valor»
    const w = e.blendW ?? (e.pickRaw != null ? BLEND_NOW[SPORT_G(e)]?.w : null), p = w != null && w < 1 && e.fair?.[k] > 1 ? blendP(raw, 1 / e.fair[k], w) : raw;
    const { eval: ev0, ...rest } = e, v = { ...rest, pick: { market: ALT[k][0], label: ALT[k][1](e), p, code: k }, best: { odds: b[0], book: b[1], src: 'fd' }, alt: true };
    if (ev0 && e.result?.hg != null) v.eval = { pick: { p, hit: altHit(k, e.result) } };
    c.push(v);
  }
  return c;
}
export function dailyPicks(entries, day) {
  const d = entries.filter(e => slateDay(Date.parse(e.kickoff)) === day).sort((a, b) => b.pick.p - a.pick.p);
  const mid = d.filter(e => e.pick.p >= ODDS_PMIN && e.pick.p <= ODDS_PMAX).slice(0, SEL_MAX);
  const per = new Map();   // una por partido: la de más margen
  for (const v of d.flatMap(valueCands).filter(isValueBet)) if (!per.has(v.id) || valueGap(v) > valueGap(per.get(v.id))) per.set(v.id, v);
  const value = [...per.values()].sort((a, b) => valueGap(b) - valueGap(a)).slice(0, VALUE.perDay);
  return d.length ? { day, bet: d[0], picks: d.filter(e => e.pick.p >= SEL_MIN).slice(0, SEL_MAX), mid, value, combos: combos(d) } : null;
}
// Combinadas de la jornada (máximo 3 partidos distintos):
// · segura: los pronósticos más probables (65% o más);
export const COMBO_MAX = 3;
export function combos(d) {
  const legs = list => { const L = list.slice(0, COMBO_MAX); if (L.length < 2) return null;
    const p = L.reduce((x, e) => x * e.pick.p, 1), odds = L.every(e => e.best?.odds) ? L.reduce((x, e) => x * e.best.odds, 1) : null;
    return { ids: L.map(e => e.id), p, fair: 1 / p, odds }; };
  return { safe: legs(d.filter(e => e.pick.p >= SEL_MIN)) };   // la combinada «con valor» se quitó: 0 de 4 y la regla de valor pierde (−26%)
}
// Día a mostrar: hoy si queda algún partido por empezar; si no, el siguiente día con partidos.
export function dailyFor(entries, now = NOW) {
  const next = entries.filter(e => Date.parse(e.kickoff) > now).map(e => slateDay(Date.parse(e.kickoff))).sort()[0];
  return next ? dailyPicks(entries, next) : null;
}
export function performance(hist) {
  const done = Object.values(hist).filter(e => e.eval).sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  const sports = {}, leagues = {};
  const tally = (o, e) => {
    o.n++;
    for (const [k, v] of Object.entries(e.eval)) { if (k === 'pick') continue; const mk = o.markets[k] || (o.markets[k] = { n: 0, hits: 0 }); mk.n++; mk.hits += v.hit; }
    const pk = o.markets['pronóstico principal'] || (o.markets['pronóstico principal'] = { n: 0, hits: 0 }); pk.n++; pk.hits += e.eval.pick.hit;
  };
  for (const e of done) {
    const s = sports[e.sport] || (sports[e.sport] = { n: 0, markets: {}, preds: [] });
    tally(s, e); s.preds.push({ p: +e.eval.pick.p.toFixed(3), hit: e.eval.pick.hit });
    tally(leagues[e.league] || (leagues[e.league] = { name: e.leagueName, sport: e.sport, n: 0, markets: {} }), e);
  }
  for (const s of Object.values(sports)) s.preds = s.preds.slice(-3000);
  const recent = done.slice(-40).reverse().map(e => ({ date: madridDate(Date.parse(e.kickoff)), sport: e.sport, home: e.home, away: e.away, label: e.pick.label, p: e.pick.p, hit: e.eval.pick.hit, score: e.scoreText }));
  const all = Object.values(hist), daily = { bet: { n: 0, hits: 0 }, picks: { n: 0, hits: 0 }, full: { n: 0, hits: 0 }, recent: [] }, cart = [], cartPast = [];
  // Simulación sin dinero: 1 unidad a cada pronóstico de la selección (y a la apuesta del día), cobrada a la mejor cuota vista antes del partido
  const simNew = () => ({ n: 0, hits: 0, pSum: 0, withOdds: 0, profit: 0, clvSum: 0, clvN: 0, clvcSum: 0, clvcN: 0 }), sim = { bet: simNew(), picks: simNew(), mid: simNew(), safe: simNew(), all65: simNew() };
  const byId = Object.fromEntries(Object.values(hist).map(e => [e.id, e]));
  const comboAdd = (o, c) => {   // una combinada cuenta cuando se han jugado todos sus partidos
    if (!c) return; const L = c.ids.map(id => byId[id]); if (L.some(e => !e?.eval)) return;
    const hit = L.every(e => e.eval.pick.hit); o.n++; o.hits += hit; o.pSum += c.p;
    if (c.odds) { o.withOdds++; o.profit += hit ? c.odds - 1 : -1; }
  };
  const simAdd = (o, e) => {
    o.n++; o.hits += e.eval.pick.hit; o.pSum += e.pick.p;
    if (e.best?.odds > 1) { o.withOdds++; o.profit += e.eval.pick.hit ? e.best.odds - 1 : -1; }
    const f = e.fair?.[e.pick.code]; if (f && e.best?.odds) { o.clvSum += e.best.odds / f - 1; o.clvN++; }
    const c = e.close?.[e.pick.code]; if (c && e.best?.odds) { o.clvcSum += e.best.odds / c - 1; o.clvcN++; }   // contra el cierre real (football-data)
  };
  for (const day of [...new Set(done.map(e => slateDay(Date.parse(e.kickoff))))].sort()) {
    const sel = dailyPicks(all, day);
    if (sel.bet.eval) { daily.bet.n++; daily.bet.hits += sel.bet.eval.pick.hit; simAdd(sim.bet, sel.bet);
      daily.recent.unshift({ date: day, home: sel.bet.home, away: sel.bet.away, label: sel.bet.pick.label, p: sel.bet.pick.p, hit: sel.bet.eval.pick.hit }); }
    for (const e of sel.picks) if (e.eval) { daily.picks.n++; daily.picks.hits += e.eval.pick.hit; simAdd(sim.picks, e); }
    for (const e of sel.value) if (e.eval) (day >= VALUE.from ? cart : cartPast).push(e);
    comboAdd(sim.safe, sel.combos.safe);
    for (const e of sel.mid || []) if (e.eval) simAdd(sim.mid, e);
    if (sel.picks.length >= 2 && sel.picks.every(e => e.eval)) { daily.full.n++; daily.full.hits += sel.picks.every(e => e.eval.pick.hit); }
  }
  for (const e of done) if (e.pick.p >= SEL_MIN) simAdd(sim.all65, e);   // misma regla del 65% pero con todos los partidos, no solo los 5 del día: más volumen
  daily.recent = daily.recent.slice(0, 30);
  for (const o of Object.values(sim)) Object.assign(o, { pAvg: o.n ? o.pSum / o.n : null, roi: o.withOdds ? o.profit / o.withOdds : null, clv: o.clvN ? o.clvSum / o.clvN : null, clvClose: o.clvcN ? o.clvcSum / o.clvcN : null });
  // listo para apostar con dinero: lo decide la cartera de prueba (300 apuestas con cuota española, rendimiento ≥ 0, CLV > 0, aciertos a la altura)
  daily.cartera = { ...cartera(cart), from: VALUE.from, rule: VALUE, past: (({ series, checks, ...r }) => r)(cartera(cartPast)) };   // past: la misma regla antes de congelarla (solo referencia)
  sim.ready = { need: SIM_N, have: daily.cartera.n, ok: daily.cartera.state === 'go' };
  daily.sim = sim;
  daily.vsMarket = marketVs(done);
  daily.rules = compareRules(done);
  daily.blend = fitBlend(hist);
  daily.league = fitLeague(hist);
  daily.stack = fitStack(hist);
  // última cuota justa de Pinnacle vista antes de empezar cada partido (para el CLV del registro de apuestas) y resultado
  const closing = {};
  for (const e of Object.values(hist)) if (NOW - Date.parse(e.kickoff) < 120 * 864e5 && (e.fair || e.result))
    closing[e.id] = { ...(e.fair ? { fair: e.fair } : {}), ...(e.result ? { result: e.result } : {}) };
  return { updated: new Date(NOW).toISOString(), sports, leagues, recent, daily, closing };
}

// Mejor cuota disponible para el pronóstico principal (de odds.json). En la validación 2025-26, cobrar los pronósticos de 65% o más
// a la mejor cuota del mercado en vez de a la de Bet365 subía el rendimiento de +0,2% a +2,7%.
const GENERIC = new Set(['club', 'real', 'sporting', 'city', 'united', 'olympique', 'stade', 'racing', 'deportivo', 'athletic', 'union', 'borussia', 'basket', 'calcio', 'football']);
const toks = s => norm(s).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(t => t.length >= 3 && !GENERIC.has(t));
const sameTeam = (a, b) => { const A = toks(a), B = toks(b); return A.some(x => B.some(y => x === y || (x.length >= 4 && y.length >= 4 && (x.startsWith(y) || y.startsWith(x))))); };
// base de datos pública de pronósticos ya resueltos (para filtrar y probar reglas en la web)
export function historyRows(hist, now = NOW) {
  const r2 = x => Math.round(x * 1000) / 1000, names = [], ix = n => { let i = names.indexOf(n); if (i < 0) { i = names.length; names.push(n); } return i; };
  const rows = Object.values(hist).filter(e => e.eval && now - Date.parse(e.kickoff) <= 365 * 864e5).sort((a, b) => Date.parse(b.kickoff) - Date.parse(a.kickoff)).map(e => ({
    d: madridDate(Date.parse(e.kickoff)), s: e.sport, l: e.leagueName, h: e.home, a: e.away, k: e.pick.label, p: r2(e.pick.p), r: e.eval.pick.hit ? 1 : 0,
    ...(e.best?.odds ? { o: e.best.odds } : {}), ...(e.fair?.[e.pick.code] ? { f: e.fair[e.pick.code] } : {}), ...(e.scoreText ? { sc: e.scoreText } : {}),
    m: Object.entries(e.eval).filter(([k]) => k !== 'pick').map(([k, v]) => [ix(k), r2(v.p), v.hit ? 1 : 0]) }));   // mercados: [índice en names, prob., acierto]
  return { names, rows };
}
const MK_DIR = path.join(STATE, 'mercados');
export function marketLine(e) { return { id: e.id, d: madridDate(Date.parse(e.kickoff)), s: e.sport, l: e.leagueName, r: e.result, m: e.mx }; }
function appendMarkets(e) { fs.mkdirSync(MK_DIR, { recursive: true }); fs.appendFileSync(path.join(MK_DIR, madridDate(Date.parse(e.kickoff)).slice(0, 7) + '.jsonl'), JSON.stringify(marketLine(e)) + '\n'); }
function readMarkets(months = 13) {   // último año
  if (!fs.existsSync(MK_DIR)) return [];
  return fs.readdirSync(MK_DIR).filter(f => f.endsWith('.jsonl')).sort().slice(-months).flatMap(f => fs.readFileSync(path.join(MK_DIR, f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)));
}
// Historial en dos partes para que el repositorio no crezca con cada ejecución: data/history.json (pendientes y últimos 10 días,
// se reescribe cada hora) y data/historial/AAAA-MM.json (resueltos más antiguos, se tocan una vez al día).
const ARCH_DIR = path.join(STATE, 'historial');
export function readHistory(file) {
  const h = {};
  if (fs.existsSync(ARCH_DIR)) for (const f of fs.readdirSync(ARCH_DIR).filter(f => f.endsWith('.json')).sort()) Object.assign(h, read(path.join(ARCH_DIR, f), {}));
  return Object.assign(h, read(file, {}));
}
export function splitHistory(hist, now = NOW) {
  const active = {}, months = {};
  for (const [id, e] of Object.entries(hist)) {
    if (!e.eval || now - Date.parse(e.kickoff) < 10 * 864e5) active[id] = e;
    else (months[madridDate(Date.parse(e.kickoff)).slice(0, 7)] ||= {})[id] = e;
  }
  return { active, months };
}
function writeHistory(file, hist) {
  const st = read(path.join(STATE, 'state.json'), {}), today = madridDate(NOW);
  if (st.histArch === today && fs.existsSync(ARCH_DIR)) {   // fuera del archivado diario: los ya archivados no se tocan
    const archived = new Set(fs.readdirSync(ARCH_DIR).flatMap(f => Object.keys(read(path.join(ARCH_DIR, f), {}))));
    write(file, Object.fromEntries(Object.entries(hist).filter(([id]) => !archived.has(id)))); return;
  }
  const { active, months } = splitHistory(hist);
  fs.mkdirSync(ARCH_DIR, { recursive: true });
  for (const f of fs.readdirSync(ARCH_DIR)) if (!months[f.replace('.json', '')]) fs.rmSync(path.join(ARCH_DIR, f));   // meses que ya salieron de los 400 días
  for (const [m, o] of Object.entries(months)) write(path.join(ARCH_DIR, m + '.json'), o);
  write(file, active);
  write(path.join(STATE, 'state.json'), { ...read(path.join(STATE, 'state.json'), {}), histArch: today });
}
// Cuota de cierre de football-data (Pinnacle o media del mercado) sin margen: {H, D, A, O, U} como cuotas justas
export function closingFor(e, C) {
  if (e.sport !== 'futbol' || !C) return null;
  const t = Date.parse(e.kickoff), r = [0, -864e5, 864e5].map(dd => C[`${new Date(t + dd).toISOString().slice(0, 10)}|${e.home}|${e.away}`]).find(Boolean);
  if (!r) return null;
  const out = {}, p3 = M.fairProbs(r.slice(0, 3)), p2 = M.fairProbs(r.slice(3, 5));
  if (p3) ['H', 'D', 'A'].forEach((k, i) => out[k] = +(1 / p3[i]).toFixed(3));
  if (p2) ['O', 'U'].forEach((k, i) => out[k] = +(1 / p2[i]).toFixed(3));
  return Object.keys(out).length ? out : null;
}
// Cartera de prueba: banca de 100 €, 2 € planos a cada «apuesta del día» (regla VALUE) desde que se congeló, por fecha.
// Luz verde con 300 apuestas, rendimiento ≥ 0, CLV > 0 y aciertos a menos de 3 puntos de lo esperado; parar si con 300 pierde más del 3 % o el CLV es < −1 %
export const CART = { bank: 100, stake: 2, need: SIM_N };
export function cartera(L) {
  let bank = CART.bank, peak = bank, maxDD = 0, n = 0, hits = 0, pSum = 0, clvS = 0, clvN = 0; const series = [];
  for (const e of L) {
    if (!(e.best?.odds > 1)) continue;
    n++; hits += e.eval.pick.hit; pSum += e.pick.p;
    bank += e.eval.pick.hit ? CART.stake * (e.best.odds - 1) : -CART.stake;
    peak = Math.max(peak, bank); maxDD = Math.max(maxDD, (peak - bank) / peak);
    const f = e.fair?.[e.pick.code]; if (f) { clvS += e.best.odds / f - 1; clvN++; }
    const d = madridDate(Date.parse(e.kickoff)); if (series.at(-1)?.[0] === d) series.at(-1)[1] = +bank.toFixed(2); else series.push([d, +bank.toFixed(2)]);
  }
  const roi = n ? (bank - CART.bank) / (n * CART.stake) : null, clv = clvN ? clvS / clvN : null, gap = n ? (hits - pSum) / n : null;
  const checks = [
    { k: 'n', ok: n >= CART.need, v: n },
    { k: 'roi', ok: roi != null && roi >= 0, v: roi },
    { k: 'clv', ok: clv != null && clv > 0, v: clv },
    { k: 'hits', ok: gap != null && gap >= -0.03, v: gap }];
  const state = checks.every(c => c.ok) ? 'go' : n >= CART.need && (roi < -0.03 || (clv != null && clv < -0.01)) ? 'stop' : 'test';
  return { ...CART, n, hits, pAvg: n ? +(pSum / n).toFixed(4) : null, final: +bank.toFixed(2), roi, clv, clvN, maxDD: +maxDD.toFixed(4), series: series.slice(-400), checks, state };
}
// Solo cuentan cuotas de casas con licencia en España (config.json «casas_es»); en fútbol, si falta, la de football-data (Bet365, Bwin, William Hill)
const ES_BOOKS = read(path.join(ROOT, 'config.json'), {}).casas_es || [];
export const esBook = b => { const n = String(b || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return ES_BOOKS.some(k => n.includes(k)); };
export function spanishBest(list, ES = {}) {
  let n = 0;
  for (const e of list) {
    if (e.best && !esBook(e.best.book)) { e.bestAny ??= e.best; delete e.best; }   // se guarda aparte: no se puede coger desde España
    if (e.sport !== 'futbol' || !e.pick) continue;
    const t = Date.parse(e.kickoff), r = [0, -864e5, 864e5].map(d => ES[`${new Date(t + d).toISOString().slice(0, 10)}|${e.home}|${e.away}`]).find(Boolean);
    if (r?.fair) e.fair = { ...r.fair, ...e.fair };   // Pinnacle de football-data: referencia de mercado si The Odds API no la trajo
    if (r) e.esOdds = Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'fair'));   // todas las salidas (1X2 y goles) para buscar valor
    if (e.best) continue;
    const b = r?.[e.pick.code];
    if (b) { e.best = { odds: b[0], book: b[1], src: 'fd' }; n++; }
  }
  return n;
}
// ¿Compensa apostar pronto? Cuota del momento del aviso frente a la de cierre (football-data) y frente a la última vista antes del partido
export function earlyOdds(hist, sent) {
  const o = { n: 0, close: [0, 0], last: [0, 0] };
  for (const [k, v] of Object.entries(sent || {})) {
    const i = k.lastIndexOf('|'), e = hist[k.slice(0, i)], code = k.slice(i + 1);
    if (!e || !(v.odds > 1) || Date.parse(e.kickoff) > NOW) continue;
    o.n++;
    const c = e.close?.[code], l = code === e.pick?.code ? e.best?.odds : e.esOdds?.[code]?.[0];
    if (c > 1) { o.close[0] += v.odds / c - 1; o.close[1]++; }
    if (l > 1) { o.last[0] += v.odds / l - 1; o.last[1]++; }
  }
  return { n: o.n, vsClose: o.close[1] ? o.close[0] / o.close[1] : null, nClose: o.close[1], vsLast: o.last[1] ? o.last[0] / o.last[1] : null, nLast: o.last[1] };
}
// Revisión mensual (día 1): cartera de prueba con su veredicto, requisitos, mesa frente al mercado y si compensa apostar pronto
export function monthlyReview(perf, now = NOW) {
  const C = perf?.daily?.cartera, V = perf?.daily?.vsMarket || {}, E = perf?.daily?.early, pcs = x => x == null ? '—' : `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%`;
  const mes = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', month: 'long', year: 'numeric' }).format(new Date(now - 864e5));
  if (!C) return null;
  const V2 = { go: '🟢 <b>Justificado empezar con poco dinero</b> (misma apuesta plana, banca que puedas perder)', stop: '🔴 <b>Parar y revisar</b>: con dinero real perderías', test: '🟡 <b>Seguir en prueba, sin dinero</b>' }[C.state];
  const req = { n: `${C.need} apuestas con cuota española: ${C.n}`, roi: `Rendimiento ≥ 0: ${pcs(C.roi)}`, clv: `CLV positivo: ${pcs(C.clv)}`, hits: `Aciertos a la altura: ${C.checks?.find(c => c.k === 'hits')?.v == null ? '—' : pcs(C.checks.find(c => c.k === 'hits').v).replace('%', ' pt')}` };
  const N = { futbol: '⚽ Fútbol', baloncesto: '🏀 Baloncesto', tenis: '🎾 Tenis' };
  return [`📆 <b>REVISIÓN MENSUAL</b> · ${html(mes)}`,
    `💶 <b>Cartera de prueba</b> (desde ${C.from ? C.from.split('-').reverse().join('/') : '—'})\nBanca ${String(C.final.toFixed(2)).replace('.', ',')} € de ${C.bank} € · ${C.n} de ${C.need} apuestas${C.n ? ` · aciertos ${pc(C.hits / C.n)} (esperaba ${pc(C.pAvg)})` : ''}\n${V2}`,
    (C.checks || []).map(c => `${c.ok ? '✅' : '❌'} ${req[c.k]}`).join('\n'),
    Object.keys(V).length ? `🧠 <b>¿Quién predice mejor?</b>\n` + Object.entries(V).map(([k, v]) => `${N[k] || k}: ${Math.abs(v.mercado - v.modelo) < 0.005 ? 'empate' : v.modelo < v.mercado ? '<b>la mesa</b>' : 'el mercado'} (${v.n} partidos)`).join('\n') : '',
    E?.n ? `⏱️ <b>Apostar pronto</b>: cuota del aviso ${pcs(E.vsClose)} frente al cierre (${E.nClose} apuestas)` : '',
    process.env.PAGES_URL ? `🔗 ${process.env.PAGES_URL}#pronosticos/aciertos` : ''].filter(Boolean).join('\n\n');
}
// ---------- Estado de las fuentes (pestaña «Fuentes» y avisos) ----------
// [id, nombre, qué aporta, cada cuánto se consulta, horas máximas sin responder, días máximos de antigüedad de los datos]
export const SOURCES = [
  ['fd', 'football-data.co.uk', 'Resultados, estadísticas y cuotas (Bet365, Bwin, William Hill y media del mercado) de más de 20 ligas de fútbol', 'Cada hora · publican 2 veces por semana', 96, 5],
  ['understat', 'Understat', 'Goles esperados (xG) de las 5 grandes ligas', 'Cada hora', 72],
  ['clubelo', 'ClubElo', 'Fuerza de los clubes europeos para Champions, Europa League y Conference', 'Cada hora · ratings diarios', 48, 3],
  ['fdorg', 'football-data.org', 'Horas exactas y resultados recientes de las grandes ligas', 'Cada hora', 24],
  ['espn_futbol', 'ESPN fútbol', 'Estadísticas de partido, calendario y resultados de competiciones UEFA', 'Cada hora', 24],
  ['bajas', 'Bajas', 'Lesionados y sancionados (Fantasy Premier y webs de bajas)', 'Cada hora', 48],
  ['arbitros', 'Árbitros', 'Árbitro de cada partido, para las tarjetas', 'Cada hora', 72],
  ['nba', 'NBA (ESPN)', 'Resultados y calendario de la NBA', 'Cada hora', 48, 3],
  ['basket_eu', 'Baloncesto europeo', 'Resultados y calendario de Euroliga, EuroCup y ACB', 'Cada hora', 72, 10],
  ['espn_tenis', 'ESPN tenis', 'Resultados de tenis y partidos de las próximas 48 h', 'Cada hora', 24, 3],
  ['tennisdata', 'tennis-data.co.uk', 'Historial de tenis con cuotas de partidos pasados (rating de mercado del Elo)', 'Cada hora · publican cada semana', 240, 21],
  ['oddsapi', 'The Odds API', 'Cuotas de las casas y precio justo de Pinnacle (fútbol, NBA, tenis)', '2 veces al día · cupo gratuito de 500 al mes', 36, 2],
  ['oddspapi', 'OddsPapi', 'Cuotas de tenis de torneos que The Odds API no cubre', 'Solo si hay partidos de tenis candidatos · 250 consultas al mes', 72],
  ['noticias', 'Noticias y redes', 'Titulares de cada equipo (solo informativo)', 'Cada hora', 168],
  ['fotos', 'Fotos de tenistas', 'Fotos de Wikipedia (solo estética)', 'Cada hora', 168],
  ['escudos', 'Escudos', 'Escudos de los equipos (solo estética)', 'Cada hora', 168]];
// Estado: «ok», «warn» (fallo puntual), «down» (lleva más del máximo sin responder), «stale» (responde, pero los datos son viejos), «pending».
export function sourceStatus(st = {}, probe = {}, now = NOW) {
  return SOURCES.map(([id, name, what, freq, maxH, dataD]) => {
    const s = st[id] || {}, pr = probe[id] || {}, okAge = s.ok ? (now - Date.parse(s.ok)) / 36e5 : Infinity, dAge = pr.date ? (now - Date.parse(pr.date)) / 864e5 : null;
    const status = !s.try ? 'pending' : okAge > maxH ? 'down' : dataD && dAge != null && dAge > dataD ? 'stale' : s.err && Date.parse(s.try) > Date.parse(s.ok || 0) ? 'warn' : 'ok';
    return { id, name, what, freq, maxH, status, lastOk: s.ok || null, lastTry: s.try || null, err: s.err || null, dataDate: pr.date || null, note: pr.note || null };
  });
}
// Aviso por Telegram al caer o desfasarse una fuente, y al volver; uno por cambio (no repite cada hora)
export function sourceAlerts(list, seen) {
  const bad = [], back = [];
  for (const x of list) {
    const isBad = x.status === 'down' || x.status === 'stale';
    if (isBad && seen[x.id] !== x.status) { bad.push(x); seen[x.id] = x.status; }
    else if (!isBad && x.status !== 'pending' && seen[x.id]) { back.push(x); delete seen[x.id]; }
  }
  return { bad, back };
}
export function valueAlerts(all, sent, now = NOW) {   // apuestas de hoy y mañana aún no avisadas; los avisos se guardan 45 días (cuota del aviso)
  for (const [k, v] of Object.entries(sent)) if (now - Date.parse(v.t) > 45 * 864e5) delete sent[k];
  return [0, 1].flatMap(k => dailyPicks(all, slateDay(now + k * 864e5))?.value || []).filter(e => Date.parse(e.kickoff) > now && !sent[`${e.id}|${e.pick.code}`]);
}
export function keepBest(m, old) {
  if (!m.best && old?.best && esBook(old.best.book) && old.pick?.code === m.pick.code) m.best = old.best;
  if (!m.fair && old?.fair) m.fair = old.fair;
  if (!m.cons && old?.cons) m.cons = old.cons;
  if (!m.bf && old?.bf) m.bf = old.bf;
  return m;
}
// Betfair Exchange: busca el partido (fecha ±3 h, nombres parecidos; en tenis y baloncesto el orden puede venir al revés) y da sus cuotas justas
export function findBf(m, events) {
  const near = e => Math.abs(Date.parse(e.kickoff) - Date.parse(m.kickoff)) <= 3 * 3600e3;
  const e = (events || []).find(e => near(e) && sameTeam(m.home, e.home) && sameTeam(m.away, e.away));
  if (e) return e.fair;
  const r = m.sport !== 'futbol' && (events || []).find(e => near(e) && sameTeam(m.home, e.away) && sameTeam(m.away, e.home));
  return r ? { ...r.fair, H: r.fair.A, A: r.fair.H } : null;
}
export function attachBest(matches, odds) {
  let n = 0;
  for (const m of matches) {
    const near = e => Math.abs(Date.parse(e.kickoff) - Date.parse(m.kickoff)) <= 3 * 3600e3;
    let e = (odds?.best || []).find(e => near(e) && sameTeam(m.home, e.home) && sameTeam(m.away, e.away)), swap = false;
    if (!e && m.sport === 'tenis') { e = (odds?.best || []).find(e => near(e) && sameTeam(m.home, e.away) && sameTeam(m.away, e.home)); swap = !!e; }   // en tenis el orden de los jugadores varía
    if (e && swap) { const f = { ...e, H: e.A, A: e.H }; if (e.fair) f.fair = { H: e.fair.A, A: e.fair.H }; if (e.cons) f.cons = { H: e.cons.A, A: e.cons.H }; e = f; }
    const b = e && e[m.pick.code];
    if (b) { m.best = { odds: b[0], book: b[1], ...(e.fair?.[m.pick.code] ? { fair: e.fair[m.pick.code] } : {}) }; n++; }
    if (e?.fair) m.fair = e.fair;   // cuotas justas de Pinnacle de todos los resultados (para el registro de apuestas)
    if (e?.cons) m.cons = e.cons;   // mediana sin margen de todas las casas
  }
  return n;
}
const bestTxt = m => m.best ? ` · mejor cuota ${String(m.best.odds).replace('.', ',')} (${html(m.best.book)})` : '';

// TELEGRAM_CHAT_ID admite varios destinos separados por comas (tu chat privado y el grupo, por ejemplo)
const chatIds = () => String(process.env.TELEGRAM_CHAT_ID || '').split(',').map(s => s.trim()).filter(Boolean);
export async function telegram(text, chats = chatIds()) {
  const token = process.env.TELEGRAM_TOKEN;
  if (!token || !chats.length) return false;
  const chunks = []; let cur = '';
  const add = part => { if ((cur + part).length > 3800 && cur) { chunks.push(cur); cur = ''; } cur += part + '\n\n'; };
  for (const sec of Array.isArray(text) ? text : text.split('\n\n')) {
    if (sec.length <= 3800) { add(sec); continue; }
    for (const line of sec.replace(/<\/?blockquote[^>]*>/g, '').split('\n')) add(line);   // sección enorme: se parte por líneas (sin desplegable)
  }
  if (cur.trim()) chunks.push(cur);
  let ok = true;
  for (const chat of chats) for (const c of chunks) {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: c, parse_mode: 'HTML', disable_web_page_preview: true }) }).catch(e => ({ ok: false, status: 'red', text: async () => String(e.cause?.code || e.message) }));   // un corte de red no para la actualización
    if (!r.ok) { console.log('AVISO: Telegram respondió', r.status, (await r.text()).slice(0, 200)); ok = false; break; }
  }
  return ok;
}
const html = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const pc = p => Math.round(p * 100) + '%';
// emojis para Telegram (en el móvil se ven las banderas)
const FLAG_EMOJI = { SP1: '🇪🇸', SP2: '🇪🇸', SP3: '🇪🇸', E0: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', E1: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', I1: '🇮🇹', I2: '🇮🇹', D1: '🇩🇪', D2: '🇩🇪', F1: '🇫🇷', F2: '🇫🇷', N1: '🇳🇱', P1: '🇵🇹',
  SC0: '🏴󠁧󠁢󠁳󠁣󠁴󠁿', SC1: '🏴󠁧󠁢󠁳󠁣󠁴󠁿', E2: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', E3: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', EC: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', SC2: '🏴󠁧󠁢󠁳󠁣󠁴󠁿', SC3: '🏴󠁧󠁢󠁳󠁣󠁴󠁿', B1: '🇧🇪', T1: '🇹🇷', G1: '🇬🇷', UEFA: '🇪🇺', nba: '🇺🇸', euroliga: '🇪🇺', eurocup: '🇪🇺', acb: '🇪🇸', lega: '🇮🇹', bbl: '🇩🇪', lnb: '🇫🇷', gbl: '🇬🇷', bsl: '🇹🇷', atp: '🎾', wta: '🎾' };
const tag = m => m.sport === 'tenis' ? '🎾' : `${m.sport === 'futbol' ? '⚽' : '🏀'}${FLAG_EMOJI[m.league] || ''}`;
const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Filtros de config.json -> telegram: equipos, competiciones, confianza mínima
export function filterForAlerts(matches, cfg = {}) {
  const teams = (cfg.equipos || []).map(norm), comps = (cfg.competiciones || []).map(norm), min = +cfg.confianza_minima || 0;
  return matches.filter(m => (!teams.length || teams.some(t => norm(m.home).includes(t) || norm(m.away).includes(t)))
    && (!comps.length || comps.some(c => norm(m.league) === c || norm(m.leagueName).includes(c) || norm(m.sport) === c))
    && m.pick.p >= min);
}
export function digest(matches, perf, day, cfg = {}, sel = null) {
  const todays = filterForAlerts(matches.filter(m => slateDay(Date.parse(m.kickoff)) === day && Date.parse(m.kickoff) > NOW), cfg)
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  if (!todays.length) return null;
  const topMin = Math.max(0.6, +cfg.confianza_minima || 0), top = todays.filter(m => m.pick.p >= topMin);
  const filtered = (cfg.equipos || []).length || (cfg.competiciones || []).length || +cfg.confianza_minima > 0;
  const when = m => m.noTime ? '--:--' : madridTime(Date.parse(m.kickoff)) + (madridDate(Date.parse(m.kickoff)) !== day ? ' 🌙' : '');
  const state = m => Date.parse(m.kickoff) > NOW ? '' : m.eval ? (m.eval.pick.hit ? ' · ✅ acertado' : ' · ❌ fallado') : ' · ⏳ ya empezado';
  const odds = x => String(x.toFixed(2)).replace('.', ',');
  const SEP = '━━━━━━━━━━━━━━━━';
  const sportName = m => m.sport === 'futbol' ? '⚽ FÚTBOL' : m.sport === 'tenis' ? '🎾 TENIS' : '🏀 BALONCESTO';
  const head = m => `${tag(m)} ${html(m.leagueName)} · 🕒 ${when(m)}`;
  const pickLine = m => `🎯 <b>${html(m.pick.label)}</b> · ${pc(m.pick.p)} · justa ${odds(1 / m.pick.p)}${m.best && Date.parse(m.kickoff) > NOW ? ` · 💰 ${odds(m.best.odds)} en ${html(m.best.book)}` : ''}${state(m)}`;
  const nFb = todays.filter(m => m.sport === 'futbol').length, nTn = todays.filter(m => m.sport === 'tenis').length, nBk = todays.length - nFb - nTn;
  const date = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.parse(day + 'T12:00:00Z')));
  const S = [];   // secciones: el envío parte el mensaje por secciones, nunca dentro de una
  S.push(`📅 <b>PRONÓSTICOS DE HOY</b>\n<i>${html(date.charAt(0).toUpperCase() + date.slice(1))}</i>\n${[nFb && `⚽ ${nFb}`, nBk && `🏀 ${nBk}`, nTn && `🎾 ${nTn}`].filter(Boolean).join(' · ')} · ${todays.length} ${todays.length === 1 ? 'partido' : 'partidos'}${filtered ? ' (según tus filtros)' : ''}`);
  if (sel && sel.day === day) {
    const b = sel.bet;
    S.push(`${SEP}\n⭐ <b>APUESTA DEL DÍA</b>\n\n${head(b)}\n<b>${html(b.home)} – ${html(b.away)}</b>\n${pickLine(b)}`
      + (b.why?.length ? `\n<blockquote>${b.why.map(w => '• ' + html(w)).join('\n')}</blockquote>` : ''));
    if (sel.picks.length >= 2) {
      const all = sel.picks.reduce((x, e) => x * e.pick.p, 1), N = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
      S.push(`${SEP}\n🧩 <b>SELECCIÓN RECOMENDADA</b>\n<i>Todas juntas: ${pc(all)} · cuota justa ${odds(1 / all)}</i>\n\n`
        + sel.picks.slice().sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff)).map((e, k) => `${N[k] || '▫️'} ${head(e)}\n<b>${html(e.home)} – ${html(e.away)}</b>\n${pickLine(e)}`).join('\n\n'));
    }
  }
  if (sel && sel.day === day) {
    const V = sel.value || [];
    S.push(`${SEP}\n💶 <b>PARA APOSTAR HOY</b> <i>(cuota 1,30–1,60 y la mesa por encima del mercado · en prueba, sin dinero)</i>\n\n`
      + (V.length ? V.slice().sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff)).map(e => `${head(e)}\n<b>${html(e.home)} – ${html(e.away)}</b>\n${pickLine(e)} · mercado ${pc(e.pick.p - valueGap(e))}`).join('\n\n')
        : 'Hoy ninguna cumple la regla. Mejor no apostar que forzarlo.'));
  }
  // «Con cuota» y la combinada segura ya no van a Telegram: «Para apostar hoy» cubre esa idea con mejor criterio (siguen en la web)
  if (!cfg.corto && top.length) S.push(`${SEP}\n🔥 <b>MÁS CONFIANZA</b> <i>(${pc(topMin)} o más)</i>\n\n` + top.slice().sort((a, b) => b.pick.p - a.pick.p).slice(0, 10)
    .map(m => `${tag(m)} <code>${when(m)}</code> ${html(m.home)} – ${html(m.away)}\n    ${pickLine(m)}`).join('\n'));
  if (!cfg.corto && cfg.incluir_todos !== false) {
    S.push(`${SEP}\n📋 <b>TODOS LOS PARTIDOS</b> <i>(toca para desplegar)</i>`);
    const grp = m => m.sport === 'futbol' ? 'futbol' : m.sport === 'tenis' ? 'tenis' : 'basket';
    for (const sp of ['futbol', 'basket', 'tenis']) {
      const list = todays.filter(m => grp(m) === sp).slice(0, 40);
      if (!list.length) continue;
      const lk = m => m.sport === 'tenis' ? m.leagueName : m.league;   // en tenis, cada torneo por separado
      const leagues = [...new Map(list.map(m => [lk(m), m])).values()];
      S.push(`<b>${sportName(list[0])}</b>\n<blockquote expandable>` + leagues.map(L => `${FLAG_EMOJI[L.league] || '🏳️'} <u>${html(L.leagueName)}</u>\n` + list.filter(m => lk(m) === lk(L)).map(m => m.sport === 'futbol'
        ? `<code>${when(m)}</code> ${html(m.home)} – ${html(m.away)}\n      1 ${pc(m.H)} · X ${pc(m.D)} · 2 ${pc(m.A)} · +2,5 ${pc(m.o25)}${m.ref ? `\n      🟨 Árbitro: ${html(m.ref)}` : ''}`
        : m.sport === 'tenis' ? `<code>${when(m)}</code> ${html(m.home)} – ${html(m.away)}\n      ${html(m.pick.label)} ${pc(m.pick.p)}${m.round ? ` · ${html(m.round)}` : ''}`
        : `<code>${when(m)}</code> ${html(m.home)} – ${html(m.away)}\n      ${html(m.pick.label)} ${pc(m.pick.p)} · ${Math.round(m.ph)}-${Math.round(m.pa)}`).join('\n')).join('\n\n') + '</blockquote>');
    }
  }
  const y = perf.recent.filter(r => r.date < day).slice(0, 30), hits = y.filter(r => r.hit).length, sm = perf.daily?.sim?.picks;
  const foot = [y.length ? `📈 <b>Últimos ${y.length} pronósticos:</b> ${hits} ✅ · ${y.length - hits} ❌ (${pc(hits / y.length)})` : '',
    sm?.n ? `🧪 <b>Simulación de la selección:</b> ${sm.hits} de ${sm.n} (${pc(sm.hits / sm.n)}, el modelo esperaba ${pc(sm.pAvg)})${sm.withOdds ? ` · rendimiento ${sm.roi >= 0 ? '+' : ''}${(sm.roi * 100).toFixed(1).replace('.', ',')}% en ${sm.withOdds} con cuota` : ''} · ${perf.daily.sim.ready.ok ? '✅ lista para apostar' : `${Math.min(sm.withOdds, SIM_N)}/${SIM_N} para fiarse`}` : '', process.env.PAGES_URL ? `🔗 ${process.env.PAGES_URL}` : ''].filter(Boolean);
  if (foot.length) S.push(`${SEP}\n${foot.join('\n')}`);
  return S;   // lista de secciones
}

// ---------- Más mensajes del bot: resultados de la noche, avisos de valor, resumen semanal y comandos ----------
const odds2 = x => x.toFixed(2).replace('.', ',');
const dayLong = day => { const t = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.parse(day + 'T12:00:00Z'))); return t.charAt(0).toUpperCase() + t.slice(1); };
const mark = e => !e ? '⏳' : e.eval ? (e.eval.pick.hit ? '✅' : '❌') : '⏳';
const score = e => e?.result ? ` <i>(${e.result.hg ?? e.result.hp}-${e.result.ag ?? e.result.ap})</i>` : '';
const rateTxt = (h, n) => n ? `${h} de ${n} (${pc(h / n)})` : 'sin datos';
export const valueEdge = e => { if (!e.best?.odds) return -1; return e.best.odds / Math.max(1 / e.pick.p, e.fair?.[e.pick.code] || 0) - 1; };

// Resultados de la jornada (por la noche): apuesta del día, selección, combinadas y todos los pronósticos
export function nightResults(hist, day) {
  const all = Object.values(hist), sel = dailyPicks(all, day);
  if (!sel) return null;
  const d = all.filter(e => slateDay(Date.parse(e.kickoff)) === day), done = d.filter(e => e.eval), byId = Object.fromEntries(all.map(e => [e.id, e]));
  const line = e => `${mark(e)} ${tag(e)} ${html(e.home)} – ${html(e.away)}${score(e)}\n      ${html(e.pick.label)} · ${pc(e.pick.p)}`;
  const S = [`🌙 <b>RESULTADOS DE HOY</b>\n<i>${html(dayLong(day))}</i>`];
  S.push(`━━━━━━━━━━━━━━━━\n⭐ <b>APUESTA DEL DÍA</b>\n${line(sel.bet)}`);
  if (sel.picks.length >= 2) { const ok = sel.picks.filter(e => e.eval?.pick.hit).length, fin = sel.picks.filter(e => e.eval).length;
    S.push(`━━━━━━━━━━━━━━━━\n🧩 <b>SELECCIÓN</b> · ${ok} de ${fin} acertados${fin < sel.picks.length ? ` · ${sel.picks.length - fin} ⏳ pendientes` : ''}\n` + sel.picks.map(line).join('\n')); }
  const cLine = (t, c) => { if (!c) return null; const L = c.ids.map(id => byId[id]); const st = L.some(e => e?.eval && !e.eval.pick.hit) ? '❌ fallada' : L.every(e => e?.eval?.pick.hit) ? '✅ acertada' : '⏳ en juego';
    return `${t}: <b>${st}</b> · acertarla era un ${pc(c.p)}${c.odds ? ` · cuota ${odds2(c.odds)}` : ''}`; };
  const cs = [cLine('🛡️ Segura', sel.combos.safe)].filter(Boolean);
  if (cs.length) S.push(`━━━━━━━━━━━━━━━━\n🎰 <b>COMBINADAS</b>\n${cs.join('\n')}`);
  const rk = betStreak(hist, day);
  if (rk.hit && rk.n >= 3) S.push(`🔥 <b>¡La apuesta del día lleva ${rk.n} aciertos seguidos!</b>`);   // las malas rachas solo en el resumen semanal
  const h = done.filter(e => e.eval.pick.hit).length;
  S.push(`━━━━━━━━━━━━━━━━\n📊 <b>Todos los pronósticos del día:</b> ${rateTxt(h, done.length)}${d.length > done.length ? ` · ${d.length - done.length} ⏳ por jugar (cuentan mañana)` : ''}`);
  return S;
}


export function marketReport(agg, min = 50, top = 3) {
  const SP = { futbol: '⚽ Fútbol', baloncesto: '🏀 Baloncesto', tenis: '🎾 Tenis' }, pp = x => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1).replace('.', ',')}`;
  const line = x => `• ${html(x.l)}: <b>${Math.round(100 * x.hits / x.n)}%</b> (esperaba ${Math.round(100 * x.exp / x.n)}%, ${pp((x.hits - x.exp) / x.n)} pts · ${x.n})`;
  const S = Object.entries(agg || {}).map(([sp, L]) => {
    const ok = L.filter(x => x.n >= min).map(x => ({ ...x, d: (x.hits - x.exp) / x.n })).sort((a, b) => b.d - a.d);
    if (ok.length < 2) return null;
    return `${SP[sp] || sp}\n📈 <i>Mejor de lo esperado</i>\n${ok.slice(0, top).filter(x => x.d > 0).map(line).join('\n') || '• ninguno'}\n📉 <i>Peor de lo esperado</i>\n${ok.slice(-top).reverse().filter(x => x.d < 0).map(line).join('\n') || '• ninguno'}`;
  }).filter(Boolean);
  return S.length ? [`🔬 <b>INFORME DE MERCADOS</b>\n<i>Todos los pronósticos guardados, estén o no en la selección: acierto real frente a lo que esperaba el modelo</i>`, ...S.map(s => `━━━━━━━━━━━━━━━━\n${s}`)] : null;
}
// Comparador de reglas para la apuesta del día: misma vara (cuota real antes del partido) y dos mitades del periodo.
// Una regla «cumple» con 200 pronósticos con cuota y beneficio en las dos mitades. No cambia nada solo: avisa.
export const RULE_N = 200;
const RULES = [['Más probable (65% o más)', e => e.pick.p >= SEL_MIN], ['Con cuota (55–69%)', e => e.pick.p >= ODDS_PMIN && e.pick.p <= ODDS_PMAX],
  ['Con valor (2% o más sobre la justa y Pinnacle)', e => valueEdge(e) >= 0.02], ['Fútbol 65% o más', e => e.sport === 'futbol' && e.pick.p >= SEL_MIN],
  ['Tenis 65% o más', e => e.sport === 'tenis' && e.pick.p >= SEL_MIN], ['Baloncesto 65% o más', e => !['futbol', 'tenis'].includes(e.sport) && e.pick.p >= SEL_MIN],
  ['Fútbol con cuota (55–69%)', e => e.sport === 'futbol' && e.pick.p >= ODDS_PMIN && e.pick.p <= ODDS_PMAX], ['Tenis con cuota (55–69%)', e => e.sport === 'tenis' && e.pick.p >= ODDS_PMIN && e.pick.p <= ODDS_PMAX],
  ['Baloncesto con cuota (55–69%)', e => !['futbol', 'tenis'].includes(e.sport) && e.pick.p >= ODDS_PMIN && e.pick.p <= ODDS_PMAX],
  ['Modelo 3 puntos por encima del mercado', e => { const q = mkt(e); return q > 1 && e.pick.p - 1 / q >= 0.03; }],
  ['Valor frente a la media de casas (2% o más)', e => e.cons?.[e.pick.code] > 1 && e.best.odds / Math.max(1 / e.pick.p, e.cons[e.pick.code]) - 1 >= 0.02],
  ['Cuota 1,50 o más y 60% o más', e => e.best.odds >= 1.5 && e.pick.p >= 0.6],
  ['Fútbol: goles y ambos marcan', e => e.sport === 'futbol' && ['O', 'U', 'BY', 'BN'].includes(e.pick.code)],
  ['Fútbol: ligas de segunda fila', e => e.sport === 'futbol' && SECOND_TIER.includes(e.league)],
  ['Para apostar hoy (1,30–1,60 y margen sobre el mercado)', isValueBet]];
export function compareRules(done) {
  const W = done.filter(e => e.best?.odds > 1 && e.eval?.pick), roi = L => L.length ? L.reduce((s, e) => s + (e.eval.pick.hit ? e.best.odds - 1 : -1), 0) / L.length : null;
  return RULES.map(([name, f]) => {
    const L = W.filter(f), h = Math.floor(L.length / 2), r1 = roi(L.slice(0, h)), r2 = roi(L.slice(h));
    return { name, n: L.length, hits: L.filter(e => e.eval.pick.hit).length, roi: roi(L), r1, r2, ok: L.length >= RULE_N && r1 > 0 && r2 > 0 };
  });
}
export function weeklySummary(hist, perf, now = NOW) {
  const all = Object.values(hist), today = slateDay(now), days = [];
  for (let k = 7; k >= 1; k--) days.push(slateDay(now - k * 864e5));
  let bet = [0, 0], pk = [0, 0], pSum = 0, prof = 0, nOdds = 0;
  const byId = Object.fromEntries(all.map(e => [e.id, e]));
  for (const day of days) {
    const sel = dailyPicks(all, day); if (!sel) continue;
    if (sel.bet.eval) { bet[1]++; bet[0] += sel.bet.eval.pick.hit; }
    for (const e of sel.picks) if (e.eval) { pk[1]++; pk[0] += e.eval.pick.hit; pSum += e.pick.p; if (e.best?.odds > 1) { nOdds++; prof += e.eval.pick.hit ? e.best.odds - 1 : -1; } }
  }
  if (!pk[1] && !bet[1]) return null;
  const sm = perf?.daily?.sim, f = d => new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' }).format(new Date(Date.parse(d + 'T12:00:00Z')));
  return [`📅 <b>RESUMEN SEMANAL</b>\n<i>${f(days[0])} – ${f(days[6])}</i>`,
    `━━━━━━━━━━━━━━━━\n⭐ Apuesta del día: <b>${rateTxt(...bet)}</b>\n🧩 Selección: <b>${rateTxt(...pk)}</b>${pk[1] ? ` · el modelo esperaba ${pc(pSum / pk[1])}` : ''}`
      + (nOdds ? `\n💰 Rendimiento a la mejor cuota: <b>${prof >= 0 ? '+' : ''}${(prof / nOdds * 100).toFixed(1).replace('.', ',')}%</b> en ${nOdds} pronósticos` : ''),
    (() => { const rk = betStreak(hist, days[6]); return rk.n >= 2 ? `${rk.hit ? '🔥' : '🧊'} Racha de la apuesta del día: ${rk.n} ${rk.hit ? 'aciertos' : 'fallos'} seguidos` : ''; })(),
    (() => { const C = read(path.join(STATE, 'calib.json'), {}).sports || {}; const a = Object.entries(C).filter(([, v]) => v.c !== 1);
      return a.length ? `🔧 Reajuste del modelo: ${a.map(([k, v]) => `${k} ×${String(v.c).replace('.', ',')}`).join(' · ')}` : ''; })(),
    sm ? `━━━━━━━━━━━━━━━━\n🧪 Simulación total: ${sm.ready.ok ? '✅ lista para apostar' : `${Math.min(sm.picks.withOdds, sm.ready.need)} de ${sm.ready.need} pronósticos con cuota para fiarse`}` : ''].filter(Boolean);
}

// ---------- Reajuste semanal: calibración por deporte con los pronósticos ya jugados ----------
// Solo deportes de ganador (baloncesto y tenis), con 300 o más pronósticos de los últimos 120 días. Se ajusta un factor c
// (p' = sigmoide(c·logit p)) con el 75% más antiguo y solo se aplica si mejora el log-loss del 25% más reciente en 0,002 o más.
export const CALIB_MIN = 300, CALIB_GAIN = 0.002;
const lg = p => Math.log(p / (1 - p)), sg = x => 1 / (1 + Math.exp(-x));
const llOf = (P, c) => P.reduce((s, x) => { const q = Math.min(Math.max(sg(c * lg(x.p)), 1e-6), 1 - 1e-6); return s - Math.log(x.hit ? q : 1 - q); }, 0) / P.length;
export function fitCalib(hist, now = NOW) {
  const out = {}, groups = {};
  for (const e of Object.values(hist)) {
    if (!e.eval || e.sport === 'futbol' || now - Date.parse(e.kickoff) > 120 * 864e5) continue;
    (groups[e.sport === 'tenis' ? 'tenis' : 'baloncesto'] ||= []).push({ t: Date.parse(e.kickoff), p: Math.min(Math.max(e.pwRaw != null ? Math.max(e.pwRaw, 1 - e.pwRaw) : e.pick.p, 0.501), 0.999), hit: !!e.eval.pick.hit });
  }
  for (const [g, P] of Object.entries(groups)) {
    if (P.length < CALIB_MIN) { out[g] = { c: 1, n: P.length, note: `faltan ${CALIB_MIN - P.length} pronósticos` }; continue; }
    P.sort((a, b) => a.t - b.t); const cut = Math.floor(P.length * 0.75), tr = P.slice(0, cut), te = P.slice(cut);
    let best = 1; for (let c = 0.6; c <= 1.4001; c += 0.02) if (llOf(tr, c) < llOf(tr, best)) best = +c.toFixed(2);
    const gain = llOf(te, 1) - llOf(te, best);
    out[g] = gain >= CALIB_GAIN ? { c: best, n: P.length, gain: +gain.toFixed(4) } : { c: 1, n: P.length, note: 'sin mejora suficiente' };
  }
  return out;
}
// Mezcla con el mercado: p' = sigmoide(w·logit modelo + (1−w)·logit mercado), por deporte. Mercado = cuota justa de Pinnacle o, si no la hay,
// la mediana sin margen de todas las casas.
// w se ajusta con el 75% más antiguo (últimos 120 días) y solo se usa si mejora el log-loss del 25% más reciente en 0,002 o más.
export const BLEND_MIN = 80;
const mkt = e => e.fair?.[e.pick?.code] || e.bf?.[e.pick?.code] || e.cons?.[e.pick?.code];   // Pinnacle, Betfair o la mediana de las casas
const SPORT_G = e => e.sport === 'futbol' ? 'futbol' : e.sport === 'tenis' ? 'tenis' : 'baloncesto';
// ¿Quién predice mejor? Misma selección del mismo partido: error (log-loss) de la probabilidad publicada contra la del mercado sin margen,
// y qué pasa cuando la mesa ve 5 puntos o más que el mercado (si acierta más de lo que decía el mercado, la mesa tenía razón)
export function marketVs(done) {
  const G = {}, cl = x => Math.min(Math.max(x, 1e-6), 1 - 1e-6);
  for (const e of done) {
    const f = mkt(e); if (!(f > 1) || !e.eval?.pick) continue;
    const p = cl(e.pick.p), q = cl(1 / f), hit = !!e.eval.pick.hit, g = G[SPORT_G(e)] ||= { n: 0, hits: 0, p: 0, q: 0, llM: 0, llQ: 0, d: { n: 0, hits: 0, p: 0, q: 0 } };
    g.n++; g.hits += hit; g.p += p; g.q += q; g.llM -= Math.log(hit ? p : 1 - p); g.llQ -= Math.log(hit ? q : 1 - q);
    if (p - q >= 0.05) { g.d.n++; g.d.hits += hit; g.d.p += p; g.d.q += q; }
  }
  const r4 = x => +x.toFixed(4);
  return Object.fromEntries(Object.entries(G).map(([k, g]) => [k, { n: g.n, hits: r4(g.hits / g.n), pAvg: r4(g.p / g.n), qAvg: r4(g.q / g.n), modelo: r4(g.llM / g.n), mercado: r4(g.llQ / g.n),
    dis: g.d.n ? { n: g.d.n, hits: r4(g.d.hits / g.d.n), pAvg: r4(g.d.p / g.d.n), qAvg: r4(g.d.q / g.d.n) } : null }]));
}
const blendP = (p, q, w) => sg(w * lg(Math.min(Math.max(p, 1e-6), 1 - 1e-6)) + (1 - w) * lg(Math.min(Math.max(q, 1e-6), 1 - 1e-6)));
const llBlend = (P, w) => P.reduce((s, x) => { const r = Math.min(Math.max(blendP(x.p, x.q, w), 1e-6), 1 - 1e-6); return s - Math.log(x.hit ? r : 1 - r); }, 0) / P.length;
export function fitBlend(hist, now = NOW) {
  const out = {}, groups = {};
  for (const e of Object.values(hist)) {
    const f = mkt(e);
    if (!e.eval?.pick || !(f > 1) || now - Date.parse(e.kickoff) > 120 * 864e5) continue;
    (groups[SPORT_G(e)] ||= []).push({ t: Date.parse(e.kickoff), p: e.pickRaw ?? e.pick.p, q: 1 / f, hit: !!e.eval.pick.hit });
  }
  for (const [g, P] of Object.entries(groups)) {
    const ll = { modelo: +llBlend(P, 1).toFixed(4), mercado: +llBlend(P, 0).toFixed(4) };
    if (P.length < BLEND_MIN) { out[g] = { w: 1, n: P.length, ...ll, note: `faltan ${BLEND_MIN - P.length} pronósticos con cuota de Pinnacle` }; continue; }
    P.sort((a, b) => a.t - b.t); const cut = Math.floor(P.length * 0.75), tr = P.slice(0, cut), te = P.slice(cut);
    let best = 1; for (let w = 0; w <= 1.0001; w += 0.1) if (llBlend(tr, w) < llBlend(tr, best)) best = +w.toFixed(1);
    const gain = llBlend(te, 1) - llBlend(te, best);
    out[g] = gain >= CALIB_GAIN ? { w: best, n: P.length, ...ll, mezcla: +llBlend(P, best).toFixed(4), gain: +gain.toFixed(4) } : { w: 1, n: P.length, ...ll, note: 'sin mejora suficiente' };
  }
  return out;
}
let BLEND_NOW = {};   // pesos de la calibración vigente (para entradas antiguas sin blendW)
export function applyBlend(matches, blend = {}) {
  BLEND_NOW = blend;
  let n = 0;
  for (const m of matches) {
    const w = blend[SPORT_G(m)]?.w, f = mkt(m);
    if (w == null || w === 1 || !(f > 1)) continue;
    m.pickRaw = m.pick.p; m.blendW = w;   // probabilidad del modelo sin mezclar (el siguiente ajuste se calcula sobre ella) y peso usado
    m.pick = { ...m.pick, p: blendP(m.pick.p, 1 / f, w) }; n++;
  }
  return n;
}
// Corrección por liga o torneo: desplazamiento b en logit (p' = sigmoide(logit p + b)) del pronóstico principal, con penalización que lo
// acerca a 0 cuando la liga tiene pocos partidos (LG_PRIOR partidos «neutros»). Se ajusta con el 75% más antiguo de los últimos 180 días
// y solo se activa si en el 25% más reciente mejora el log-loss del conjunto en 0,002 o más.
export const LG_PRIOR = 200, LG_MIN = 20;
const lgKey = e => e.sport === 'tenis' ? `tenis|${e.leagueName.replace(/ · .*/, '')}` : `${e.sport}|${e.league}`;
const fitOffsets = P => {
  const by = {}; for (const x of P) (by[x.k] ||= []).push(x);
  const out = {};
  for (const [k, L] of Object.entries(by)) {
    if (L.length < LG_MIN) continue;
    let best = 0, bl = Infinity;
    for (let b = -1; b <= 1.0001; b += 0.02) { const v = L.reduce((t, x) => t - Math.log(x.hit ? sg(lg(x.p) + b) : 1 - sg(lg(x.p) + b)), 0) + LG_PRIOR * b * b / 2 * 0.25; if (v < bl) { bl = v; best = +b.toFixed(2); } }
    if (best) out[k] = { b: best, n: L.length };
  }
  return out;
};
const llOff = (P, off) => P.reduce((t, x) => { const q = Math.min(Math.max(sg(lg(x.p) + (off[x.k]?.b || 0)), 1e-6), 1 - 1e-6); return t - Math.log(x.hit ? q : 1 - q); }, 0) / P.length;
export function fitLeague(hist, now = NOW) {
  const P = [];
  for (const e of Object.values(hist)) if (e.eval?.pick && now - Date.parse(e.kickoff) <= 180 * 864e5)
    P.push({ t: Date.parse(e.kickoff), k: lgKey(e), p: Math.min(Math.max(e.pickLg ?? e.pick.p, 0.01), 0.99), hit: !!e.eval.pick.hit });
  if (P.length < 200) return { on: false, n: P.length, note: 'pocos datos' };
  P.sort((a, b) => a.t - b.t); const cut = Math.floor(P.length * 0.75), tr = P.slice(0, cut), te = P.slice(cut);
  const gain = llOff(te, {}) - llOff(te, fitOffsets(tr));
  return gain >= CALIB_GAIN ? { on: true, n: P.length, gain: +gain.toFixed(4), off: fitOffsets(P) } : { on: false, n: P.length, gain: +gain.toFixed(4), note: 'sin mejora suficiente' };
}
export function applyLeague(matches, L) {
  if (!L?.on) return 0; let n = 0;
  for (const m of matches) { const b = L.off[lgKey(m)]?.b; if (!b) continue; m.pickLg = m.pick.p; m.pick = { ...m.pick, p: sg(lg(Math.min(Math.max(m.pick.p, 1e-6), 1 - 1e-6)) + b) }; n++; }
  return n;
}
// Segundo modelo (apilado): regresión logística con penalización, entrenada con todo lo guardado, que corrige la probabilidad final
// según deporte, tipo de mercado y lo que dice el mercado. Mismo examen que el resto: 75% más antiguo para entrenar, 25% más reciente
// para comprobar; solo se usa si mejora el log-loss en 0,002 o más.
const ST_RIDGE = 30;
const stFeat = (e, p) => {
  const q = mkt(e), l = lg(Math.min(Math.max(p, 0.01), 0.99)), c = e.pick?.code, ten = +(e.sport === 'tenis'), bk = +(e.sport !== 'futbol' && !ten);
  return [1, l, q ? 1 : 0, q ? lg(Math.min(Math.max(1 / q, 0.01), 0.99)) : 0, ten, bk, +(c === 'D'), +(c === 'A'), +(c === 'O' || c === 'U'), +(c === 'BY' || c === 'BN'), l * ten, l * bk];
};
function logit(X, y, ridge = ST_RIDGE) {   // Newton con penalización L2 (la constante no se penaliza)
  const d = X[0].length; let w = new Array(d).fill(0); w[1] = 1;
  for (let it = 0; it < 25; it++) {
    const g = new Array(d).fill(0), H = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let i = 0; i < X.length; i++) { const x = X[i], p = sg(x.reduce((t, v, j) => t + v * w[j], 0)), r = p - y[i], v = p * (1 - p);
      for (let a = 0; a < d; a++) { g[a] += r * x[a]; for (let b = 0; b < d; b++) H[a][b] += v * x[a] * x[b]; } }
    for (let a = 1; a < d; a++) { g[a] += ridge * (w[a] - (a === 1 ? 1 : 0)); H[a][a] += ridge; }   // se acerca a «dejar la probabilidad como está»
    for (let a = 0; a < d; a++) H[a][a] += 1e-9;
    const A = H.map((row, i) => [...row, g[i]]);   // H·Δ = g (Gauss)
    for (let c = 0; c < d; c++) { let piv = c; for (let r = c + 1; r < d; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r; [A[c], A[piv]] = [A[piv], A[c]];
      for (let r = 0; r < d; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= d; k++) A[r][k] -= f * A[c][k]; } }
    const step = A.map((row, i) => row[d] / row[i]); w = w.map((v, i) => v - step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-7) break;
  }
  return w;
}
const stP = (w, x) => sg(x.reduce((t, v, j) => t + v * w[j], 0));
export function fitStack(hist, now = NOW) {
  const P = [];
  for (const e of Object.values(hist)) if (e.eval?.pick && now - Date.parse(e.kickoff) <= 180 * 864e5)
    P.push({ t: Date.parse(e.kickoff), x: stFeat(e, e.pickSt ?? e.pick.p), p: Math.min(Math.max(e.pickSt ?? e.pick.p, 1e-6), 1 - 1e-6), y: e.eval.pick.hit ? 1 : 0 });
  if (P.length < 300) return { on: false, n: P.length, note: `faltan ${300 - P.length} pronósticos` };
  P.sort((a, b) => a.t - b.t); const cut = Math.floor(P.length * 0.75), tr = P.slice(0, cut), te = P.slice(cut);
  const w = logit(tr.map(r => r.x), tr.map(r => r.y)), ll = f => te.reduce((t, r) => { const q = Math.min(Math.max(f(r), 1e-6), 1 - 1e-6); return t - Math.log(r.y ? q : 1 - q); }, 0) / te.length;
  const base = ll(r => r.p), st = ll(r => stP(w, r.x)), gain = base - st;
  const res = { n: P.length, modelo: +base.toFixed(4), apilado: +st.toFixed(4), gain: +gain.toFixed(4) };
  return gain >= CALIB_GAIN ? { on: true, ...res, w: logit(P.map(r => r.x), P.map(r => r.y)).map(v => +v.toFixed(4)) } : { on: false, ...res, note: 'sin mejora suficiente' };
}
export function applyStack(matches, S) {
  if (!S?.on) return 0; let n = 0;
  for (const m of matches) { m.pickSt = m.pick.p; m.pick = { ...m.pick, p: stP(S.w, stFeat(m, m.pick.p)) }; n++; }
  return n;
}
const FB_MAIN_CAL = [['o25', 'tot>2.5'], ['btts', 'btts>0.5'], ['co95', 'co>9.5'], ['ca45', 'ca>4.5']];
export function applyCalib(matches, calib, mk = {}) {
  for (const m of matches) {
    if (m.sport === 'futbol' && mk.futbol) {   // calibración semanal por mercado: más/menos 2,5, ambos marcan, córners y tarjetas
      let ch = false;
      for (const [f, k] of FB_MAIN_CAL) if (m[f] != null && mk.futbol[k]) { (m.raw ||= {})[f] = m[f]; m[f] = MK.calibrate(m[f], mk.futbol[k]); ch = true; }
      if (ch) m.pick = M.footballPick(m, m.home, m.away);
    }
    const c = calib?.[m.sport === 'tenis' ? 'tenis' : 'baloncesto']?.c;
    if (m.sport === 'futbol' || !c || c === 1 || m.pw == null) continue;
    m.pwRaw = m.pw;   // se guarda el original: el reajuste siguiente se calcula sobre él, no sobre el ya reajustado
    m.pw = sg(c * lg(Math.min(Math.max(m.pw, 1e-6), 1 - 1e-6)));
    m.pick = { ...m.pick, p: Math.max(m.pw, 1 - m.pw) };
  }
}

// ---------- Informe mensual (día 1): qué funciona y qué no ----------
export function monthlyReport(hist, perf, now = NOW) {
  const d = new Date(now), y = d.getUTCMonth() === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear(), mo = (d.getUTCMonth() + 11) % 12;
  const inMonth = e => { const t = new Date(Date.parse(e.kickoff)); return t.getUTCFullYear() === y && t.getUTCMonth() === mo; };
  const ev = Object.values(hist).filter(e => e.eval && inMonth(e));
  if (!ev.length) return null;
  const rate = L => L.length ? `${L.filter(e => e.eval.pick.hit).length} de ${L.length} (${pc(L.filter(e => e.eval.pick.hit).length / L.length)})` : '—';
  const roi = L => { const W = L.filter(e => e.best?.odds > 1); if (W.length < 5) return ''; const pr = W.reduce((s, e) => s + (e.eval.pick.hit ? e.best.odds - 1 : -1), 0); return ` · ${pr >= 0 ? '+' : ''}${(pr / W.length * 100).toFixed(1).replace('.', ',')}% en ${W.length} con cuota`; };
  const by = k => { const G = {}; for (const e of ev) (G[k(e)] ||= []).push(e); return Object.entries(G); };
  const sportN = { futbol: '⚽ Fútbol', tenis: '🎾 Tenis', nba: '🏀 NBA', euroliga: '🏀 Euroliga', eurocup: '🏀 EuroCup', acb: '🏀 ACB' };
  const lgRows = by(e => e.leagueName.replace(/ · .*/, '')).filter(([, L]) => L.length >= 10).map(([n, L]) => [n, L.filter(e => e.eval.pick.hit).length / L.length - L.reduce((s, e) => s + e.pick.p, 0) / L.length, L]).sort((a, b) => b[1] - a[1]);
  const mk = {}; for (const e of ev.filter(e => e.sport === 'futbol')) for (const [k, v] of Object.entries(e.eval)) if (k !== 'pick') { const x = (mk[k] ||= [0, 0]); x[0] += v.hit; x[1]++; }
  const name = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, mo, 15)));
  const S = [`📊 <b>INFORME DE ${html(name.toUpperCase())}</b>\n<i>${ev.length} pronósticos jugados</i>`,
    `━━━━━━━━━━━━━━━━\n<b>Por deporte</b>\n` + by(e => e.sport).map(([k, L]) => `${sportN[k] || k}: ${rate(L)}${roi(L)}`).join('\n')];
  if (lgRows.length >= 2) S.push(`━━━━━━━━━━━━━━━━\n<b>Mejor de lo esperado</b>\n` + lgRows.slice(0, 3).map(([n, x, L]) => `✅ ${html(n)}: ${rate(L)} (${x >= 0 ? '+' : ''}${Math.round(x * 100)} pts)`).join('\n')
    + `\n<b>Peor de lo esperado</b>\n` + lgRows.slice(-3).reverse().map(([n, x, L]) => `⚠️ ${html(n)}: ${rate(L)} (${x >= 0 ? '+' : ''}${Math.round(x * 100)} pts)`).join('\n'));
  if (Object.keys(mk).length) S.push(`━━━━━━━━━━━━━━━━\n<b>Mercados de fútbol</b>\n` + Object.entries(mk).sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1]).map(([k, [h, n]]) => `${h / n < 0.48 && n >= 250 ? '⚠️' : '•'} ${html(k)}: ${h} de ${n} (${pc(h / n)})`).join('\n'));
  const sm = perf?.daily?.sim;
  if (sm) S.push(`━━━━━━━━━━━━━━━━\n🧪 <b>Simulación (acumulado)</b>\nSelección: ${sm.picks.hits} de ${sm.picks.n}${sm.picks.withOdds ? ` · ${sm.picks.roi >= 0 ? '+' : ''}${(sm.picks.roi * 100).toFixed(1).replace('.', ',')}% en ${sm.picks.withOdds} con cuota` : ''}`
    + (sm.mid?.n ? `\nCon cuota: ${sm.mid.hits} de ${sm.mid.n}${sm.mid.withOdds ? ` · ${sm.mid.roi >= 0 ? '+' : ''}${(sm.mid.roi * 100).toFixed(1).replace('.', ',')}% en ${sm.mid.withOdds} con cuota` : ''}` : '')
    + `\n${sm.ready.ok ? '✅ Lista para apostar' : `${Math.min(sm.picks.withOdds, sm.ready.need)} de ${sm.ready.need} pronósticos con cuota para fiarse`}`);
  return S;
}

// ---------- Rachas ----------
// Racha de la apuesta del día hasta la última jornada terminada: { n, hit } (n aciertos o fallos seguidos)
export function betStreak(hist, uptoDay) {
  const all = Object.values(hist), days = [...new Set(all.map(e => slateDay(Date.parse(e.kickoff))))].filter(d => d <= uptoDay).sort().reverse();
  let n = 0, hit = null;
  for (const d of days) { const sel = dailyPicks(all, d); if (!sel?.bet.eval) { if (d === uptoDay) continue; break; }
    const h = !!sel.bet.eval.pick.hit; if (hit === null) hit = h; if (h !== hit) break; n++; }
  return { n, hit };
}

// Comandos que el bot entiende (se contestan en la siguiente ejecución, como mucho en una hora)
export const COMMANDS = [['hoy', 'Pronósticos de hoy: apuesta del día, selección y combinadas'], ['combinada', 'Combinadas de hoy'],
  ['resultados', 'Cómo van los pronósticos de hoy'], ['semana', 'Resumen de los últimos 7 días'], ['ayuda', 'Lista de comandos']];
export const activeCommands = () => COMMANDS;
export const helpText = (cmds = COMMANDS) => '🤖 <b>Comandos de Aldana Bet</b>\n' + cmds.map(([c, d]) => `/${c} · ${d}`).join('\n') + '\n\n<i>Contesto en la siguiente actualización (como mucho en una hora).</i>';
export const welcomeText = (names, cmds = COMMANDS) => `👋 <b>¡Bienvenid${names.length > 1 ? 'os' : 'o/a'}, ${names.map(html).join(', ')}!</b>\n\nEsto es <b>Aldana Bet</b>: pronósticos de fútbol, baloncesto y tenis calculados con datos.\n⭐ Cada mañana a las 8:00: apuesta del día, selección y combinadas.\n🌙 Por la noche: resultados, con aciertos y fallos.\n💎 Avisos cuando aparece una cuota con valor.\n\n${helpText(cmds)}\n\n🔞 +18 · Juega con responsabilidad.`;
export function parseCommands(updates, allowed) {
  const out = [];
  for (const u of updates) { const m = u.message || u.channel_post; if (!m) continue;
    if (allowed.length && !allowed.includes(String(m.chat.id))) continue;   // solo responde en tus chats
    const joined = (m.new_chat_members || []).filter(x => !x.is_bot);
    if (joined.length) { out.push({ chat: String(m.chat.id), cmd: 'bienvenida', names: joined.map(x => x.first_name || x.username || 'nuevo miembro') }); continue; }
    if (!m.text?.startsWith('/')) continue;
    const cmd = m.text.slice(1).split(/[\s@]/)[0].toLowerCase(); if (COMMANDS.some(c => c[0] === cmd) || cmd === 'start') out.push({ chat: String(m.chat.id), cmd }); }
  return out;
}
async function tgApi(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).catch(e => ({ ok: false, status: 'red', text: async () => String(e.cause?.code || e.message) }));
  if (!r.ok) { console.log(`AVISO: Telegram ${method} respondió`, r.status, (await r.text()).slice(0, 200)); return null; }
  return (await r.json()).result;
}

async function main() {
  const F = read(path.join(DATA, 'football.json'));
  const B = { nba: read(path.join(DATA, 'nba.json')), euroliga: read(path.join(DATA, 'euroliga.json')), extra: read(path.join(DATA, 'basket_extra.json')) };
  const fixtures = read(path.join(DATA, 'fixtures.json'), {}), inj = read(path.join(DATA, 'injuries.json'), {}), cfg = read(path.join(ROOT, 'config.json'), {});
  const U = read(path.join(DATA, 'uefa.json'), { results: [] });
  const X = { espn: espnIndex(F, read(path.join(DATA, 'soccer_events.json'), {})), periods: read(path.join(DATA, 'basket_periods.json'), {}) };
  const { matches, skipped } = predictAll(F, B, fixtures, inj.teams || {}, X);
  const Tn = read(path.join(DATA, 'tennis.json'));
  if (Tn) console.log(`tenis: cuotas de OddsPapi añadidas a ${fillTennisOdds(Tn, Object.values(readHistory(path.join(STATE, 'history.json'))))} partidos sin cuotas`);
  const tn = predictTennis(Tn, fixtures.tennis || []); matches.push(...tn);
  if ((fixtures.tennis || []).length) console.log(`tenis: ${tn.length} pronósticos de ${fixtures.tennis.length} partidos próximos (los demás, jugadores con pocos datos)`);
  const calibFile = path.join(STATE, 'calib.json'); let calib = read(calibFile, {});
  applyCalib(matches, calib.sports, calib.markets);
  const ESO = read(path.join(STATE, 'odds_es.json'), {});
  attachBest(matches, read(path.join(DATA, 'odds.json'), {})); spanishBest(matches, ESO); const nBest = matches.filter(m => m.best).length;
  const BF = read(path.join(DATA, 'betfair.json'), {}).events || [];
  for (const m of matches) { const f = findBf(m, BF); if (f) m.bf = f; }
  if (skipped.length) console.log(`AVISO: ${skipped.length} partidos sin datos suficientes (equipo nuevo o nombre distinto):`, skipped.slice(0, 10).join(', '));
  // historial: se guarda el último pronóstico antes del inicio
  const histFile = path.join(STATE, 'history.json'), hist = readHistory(histFile);
  for (const m of matches) if (Date.parse(m.kickoff) > NOW) {
    // la pasada de cuotas de la tarde puede no traer este partido (cupo gastado): se conserva la mejor cuota ya vista si el pronóstico no ha cambiado
    keepBest(m, hist[m.id]); applyBlend([m], calib.blend); applyLeague([m], calib.league); applyStack([m], calib.stack); hist[m.id] = { ...m, savedAt: new Date(NOW).toISOString() };   // la mezcla con Pinnacle, tras recuperar la cuota justa ya vista
    if (Date.parse(m.kickoff) - NOW > 6 * 3600e3) delete hist[m.id].mx;   // los cientos de mercados solo se guardan en las últimas 6 h antes del partido (vale el último cálculo): el historial pesa mucho menos
  }
  // partidos futuros que ya no están en el calendario (aplazados, o nombres corregidos): fuera, para que no los elija la apuesta del día
  const live = new Set(matches.map(m => m.id));
  for (const [id, e] of Object.entries(hist)) if (Date.parse(e.kickoff) > NOW + 3600e3 && !live.has(id)) delete hist[id];
  let evaluated = 0;
  for (const [id, e] of Object.entries(hist)) {
    if (e.eval) continue;
    const age = NOW - Date.parse(e.kickoff);
    if (age < 3 * 3600e3) continue;
    const res = findResult(e, F, B, U, Tn, X);
    if (res) { e.result = res; e.eval = evaluate(e); if (e.mx) appendMarkets(e); delete e.mx; evaluated++; }
    else if (age > 14 * 864e5) delete hist[id];   // aplazado, europeo sin resultado o nunca publicado
  }
  for (const [id, e] of Object.entries(hist)) if (NOW - Date.parse(e.kickoff) > 400 * 864e5) delete hist[id];
  const CL = read(path.join(STATE, 'closing.json'), {});   // football-data publica las cuotas de cierre unos días después
  const BFC = Object.values(read(path.join(STATE, 'betfair_close.json'), {}));   // última lectura de Betfair antes del inicio
  for (const e of Object.values(hist)) {
    if (!e.eval || NOW - Date.parse(e.kickoff) >= 30 * 864e5 || e.closeSrc === 'fd' || (e.close && !e.closeSrc)) continue;
    const c = closingFor(e, CL);   // football-data (Pinnacle de cierre) manda; Betfair cubre mientras tanto y los deportes que football-data no tiene
    if (c) { e.close = c; e.closeSrc = 'fd'; continue; }
    const b = !e.close && findBf(e, BFC); if (b) { e.close = b; e.closeSrc = 'bf'; }
  }
  spanishBest(Object.values(hist), ESO);
  const perf = performance(hist);
  perf.daily.early = earlyOdds(hist, read(path.join(STATE, 'state.json'), {}).valueSent);
  writeHistory(histFile, hist);
  // reajuste semanal (lunes): se recalcula la calibración y se aplica desde la siguiente ejecución
  const wkKey = madridDate(NOW - ((new Date(NOW).getUTCDay() + 6) % 7) * 864e5);
  if (calib.week !== wkKey) { calib = { week: wkKey, sports: fitCalib(hist), markets: MK.fitMarketCalib(readMarkets()), blend: fitBlend(hist), league: fitLeague(hist), stack: fitStack(hist) }; write(calibFile, calib); console.log('calibración semanal:', JSON.stringify(calib.sports), JSON.stringify(calib.blend), Object.fromEntries(Object.entries(calib.markets).map(([k, v]) => [k, Object.keys(v).length]))); }
  write(path.join(DATA, 'performance.json'), perf);
  write(path.join(DATA, 'historial.json'), { updated: new Date(NOW).toISOString(), ...historyRows(hist) });
  write(path.join(DATA, 'mercados.json'), { updated: new Date(NOW).toISOString(), sports: MK.aggregate(readMarkets()), calib: calib.markets || {} });
  const sel = dailyFor(Object.values(hist));
  const withHit = e => e.eval ? { ...e, hit: e.eval.pick.hit } : e;
  const byIdAll = Object.fromEntries(Object.values(hist).map(e => [e.id, e]));
  const comboOut = c => c && { ...c, legs: c.ids.map(id => withHit(byIdAll[id])) };
  const daily = sel && { day: sel.day, bet: withHit(sel.bet), picks: sel.picks.map(withHit), mid: (sel.mid || []).map(withHit), value: sel.value.map(e => ({ ...withHit(e), gap: valueGap(e) })), combos: { safe: comboOut(sel.combos.safe) } };
  const lite = m => m && (({ mx, ...rest }) => rest)(m);   // los cientos de mercados de medición no hacen falta en la web
  const dl = daily && { ...daily, bet: lite(daily.bet), picks: daily.picks.map(lite), mid: daily.mid.map(lite), value: daily.value.map(lite), combos: { safe: daily.combos.safe && { ...daily.combos.safe, legs: daily.combos.safe.legs.map(lite) } } };
  write(path.join(DATA, 'predictions.json'), { generated: new Date(NOW).toISOString(), daily: dl, matches: matches.filter(m => Date.parse(m.kickoff) > NOW - 3 * 3600e3).map(lite) });
  console.log(`pronósticos: ${matches.length} partidos · con mejor cuota: ${nBest} · evaluados ahora: ${evaluated} · historial: ${Object.keys(hist).length}`);
  // resumen diario por Telegram, a partir de la hora configurada (8:00 por defecto, hora de Madrid)
  const tg = cfg.telegram || {}, stFile = path.join(STATE, 'state.json'), st = read(stFile, {}), day = madridDate(NOW);
  const hour = +new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hour12: false }).format(new Date(NOW));
  if (tg.activo !== false && hour >= (+tg.hora || 8) && st.lastDigest !== day) {
    const t = digest(matches, perf, slateDay(NOW), { ...tg, corto: true }, sel);
    if (t && await telegram(t)) { st.lastDigest = day; write(stFile, st); console.log('resumen enviado a Telegram'); }
  }
  // Aviso en cuanto aparece una apuesta nueva (hoy o mañana): las cuotas tempranas están peor ajustadas que las del cierre
  const fresh = valueAlerts(Object.values(hist), st.valueSent ||= {});
  if (tg.activo !== false && fresh.length && hour >= 8 && hour <= 23) {
    const odd = x => x.toFixed(2).replace('.', ',');
    const t = `💶 <b>NUEVA APUESTA PARA HOY O MAÑANA</b>\n<i>Regla en prueba, sin dinero: cuota 1,30–1,60 y la mesa por encima del mercado</i>\n\n` + fresh.map(e =>
      `${tag(e)} ${html(e.leagueName)} · 🕒 ${new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(e.kickoff))}\n<b>${html(e.home)} – ${html(e.away)}</b>\n🎯 <b>${html(e.pick.label)}</b> · mesa ${pc(e.pick.p)} · mercado ${pc(e.pick.p - valueGap(e))} · 💰 ${odd(e.best.odds)} en ${html(e.best.book)}${e.best.src === 'fd' ? ' <i>(cuota de football-data, se publica martes y viernes: compruébala en la casa antes de apostar)</i>' : ''}`).join('\n\n');
    if (await telegram(t)) { for (const e of fresh) st.valueSent[`${e.id}|${e.pick.code}`] = { t: new Date(NOW).toISOString(), odds: e.best.odds }; write(stFile, st); console.log(`aviso de ${fresh.length} apuesta(s) nueva(s)`); }
  }
  // Estado de las fuentes: respuesta de cada una (data.py, odds.py) + antigüedad de sus datos
  const dayIso = d => d == null ? null : new Date(d * 864e5).toISOString().slice(0, 10) + 'T12:00:00Z', maxD = a => a?.length ? Math.max(...a) : null;
  const Od = read(path.join(DATA, 'odds.json'), {}), Ce = read(path.join(DATA, 'clubelo.json'), {}), Nb = read(path.join(DATA, 'nba.json'), {}), El = read(path.join(DATA, 'euroliga.json'), {});
  let tnOdds = null; if (Tn?.date) for (let k = Tn.date.length - 1; k >= 0; k--) if (Tn.bW?.[k] > 1 || Tn.mW?.[k] > 1) { tnOdds = Tn.date[k]; break; }
  const probe = { fd: { date: dayIso(maxD(F?.date)), note: 'último resultado' }, clubelo: { date: Ce.date ? Ce.date + 'T12:00:00Z' : null, note: Ce.own ? `ratings propios desde la foto del ${Ce.base}` : 'fecha de los ratings' },
    nba: { date: dayIso(maxD(Nb.date)), note: 'último resultado' }, basket_eu: { date: dayIso(maxD(El.date)), note: 'último resultado de Euroliga' },
    espn_tenis: { date: dayIso(maxD(Tn?.date)), note: 'último resultado' }, tennisdata: { date: dayIso(tnOdds), note: 'último partido con cuotas' },
    oddsapi: { date: Od.updated || null, note: Od.credits_left != null ? `${Math.round(Od.credits_left)} créditos restantes este mes` : null } };
  const SRCS = sourceStatus(read(path.join(STATE, 'sources_state.json'), {}), probe);
  write(path.join(DATA, 'sources.json'), { updated: new Date(NOW).toISOString(), sources: SRCS });
  const { bad, back } = sourceAlerts(SRCS, st.srcSeen ||= {});
  if (tg.activo !== false && (bad.length || back.length)) {
    const when = x => x.lastOk ? new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(x.lastOk)) : 'nunca en el registro';
    const t = [bad.length && `⚠️ <b>FUENTES CON PROBLEMAS</b>\n<i>El modelo sigue, pero con datos menos frescos</i>\n\n` + bad.map(x => `• <b>${html(x.name)}</b> · ${x.status === 'down' ? `sin responder desde ${when(x)}` : `datos de hace ${Math.round((NOW - Date.parse(x.dataDate)) / 864e5)} días`}\n   <i>${html(x.what)}</i>`).join('\n'),
      back.length && `✅ <b>VUELVEN A FUNCIONAR</b>\n` + back.map(x => `• ${html(x.name)}`).join('\n')].filter(Boolean).join('\n\n');
    if (await telegram(t)) console.log(`aviso de fuentes: ${bad.length} con problemas, ${back.length} recuperadas`); else { for (const x of bad) delete st.srcSeen[x.id]; }
  }
  write(stFile, st);
  if (tg.activo === false || !process.env.TELEGRAM_TOKEN) return;
  const slate = slateDay(NOW), save = () => write(stFile, st);
  delete st.porra; delete st.lastPorra; delete st.alerted;   // restos de la porra y de los avisos de valor (ya no existen)
  // resultados de la noche (a partir de las 23:00)
  if (tg.resultados !== false && hour >= 23 && st.lastNight !== slate) {
    const t = nightResults(hist, slate);
    if (t && await telegram(t)) console.log('resultados de la noche enviados');
    st.lastNight = slate; save();
  }
  // comparador de reglas: aviso la primera vez que una cumple
  for (const r of perf.daily?.rules || []) if (r.ok && !(st.rulesOk || []).includes(r.name)) {
    if (await telegram([`🧪 <b>REGLA CANDIDATA</b>\n«${html(r.name)}» cumple: ${r.n} pronósticos con cuota real, rendimiento ${(r.roi * 100).toFixed(1).replace('.', ',')}% (primera mitad ${(r.r1 * 100).toFixed(1).replace('.', ',')}%, segunda ${(r.r2 * 100).toFixed(1).replace('.', ',')}%). La apuesta del día no cambia sola: revísalo en «Aciertos».`]))
      { st.rulesOk = [...(st.rulesOk || []), r.name]; save(); }
  }
  // resumen semanal (lunes desde las 9:00)
  const wk = madridDate(NOW - ((new Date(NOW).getUTCDay() + 6) % 7) * 864e5);
  if (tg.semanal !== false && new Date(NOW).getUTCDay() === 1 && hour >= 9 && st.lastWeekly !== wk) {
    const t = weeklySummary(hist, perf, NOW);
    if (t && await telegram(t)) console.log('resumen semanal enviado');
    const mr = Math.floor(Date.parse(wk) / (7 * 864e5)) % 2 === 0 && marketReport(MK.aggregate(readMarkets()));   // cada dos semanas: con poco volumen los extremos cambian por azar
    if (mr && await telegram(mr)) console.log('informe de mercados enviado');
    st.lastWeekly = wk; save();
  }
  // recordatorio de la apuesta del día (entre 30 y 90 minutos antes; el proceso va por horas)
  if (tg.recordatorio !== false && sel && sel.day === slate && !sel.bet.noTime && st.reminded !== sel.bet.id) {
    const b = sel.bet, mins = (Date.parse(b.kickoff) - NOW) / 60e3;
    if (mins > 25 && mins <= 95) {
      const t = [`⏰ <b>En ${Math.round(mins)} minutos empieza la apuesta del día</b>`,
        `${tag(b)} ${html(b.leagueName)} · 🕒 ${madridTime(Date.parse(b.kickoff))}\n<b>${html(b.home)} – ${html(b.away)}</b>\n🎯 <b>${html(b.pick.label)}</b> · ${pc(b.pick.p)} · justa ${odds2(1 / b.pick.p)}${b.best ? `\n💰 Mejor cuota ${odds2(b.best.odds)} en ${html(b.best.book)}` : ''}`,
        `<i>Si tu casa paga menos de ${odds2(1 / b.pick.p)}, no compensa.</i>`];
      if (await telegram(t)) { st.reminded = b.id; save(); console.log('recordatorio de la apuesta del día enviado'); }
    }
  }
  // informe mensual (día 1 desde las 9:00)
  const mKey = madridDate(NOW).slice(0, 7);
  if (tg.mensual !== false && madridDate(NOW).endsWith('-01') && hour >= 9 && st.lastMonthly !== mKey) {
    const t = monthlyReport(hist, perf), r = monthlyReview(perf);   // informe de mercados + revisión de la cartera de prueba (una sola marca)
    if (t && await telegram(t)) console.log('informe mensual enviado');
    if (r && await telegram(r)) console.log('revisión mensual enviada');
    st.lastMonthly = mKey; save();
  }
  // comandos (/hoy, /combinada, ...): se leen los mensajes nuevos y se contesta en el mismo chat
  const cmds = activeCommands();
  if (tg.comandos !== false) {
    const cmdKey = cmds.map(c => c[0]).join();   // se vuelve a registrar el menú si cambia la lista
    if (st.cmdsSet !== cmdKey) { if (await tgApi('setMyCommands', { commands: cmds.map(([command, description]) => ({ command, description })) })) st.cmdsSet = cmdKey; }
    const ups = await tgApi('getUpdates', { offset: (st.tgOffset || 0) + 1, timeout: 0, allowed_updates: ['message', 'channel_post'] }) || [];
    if (ups.length) st.tgOffset = ups[ups.length - 1].update_id;
    // mensaje fijo con los comandos en cada grupo (se vuelve a fijar si cambia la lista)
    const key = cmds.map(c => c[0]).join();
    st.pinned = st.pinned || {};
    for (const chat of chatIds().filter(c => c.startsWith('-'))) {
      let p = st.pinned[chat];
      if (!p || p.key !== key) {   // se envía una sola vez (y otra si cambia la lista de comandos)
        const msg = await tgApi('sendMessage', { chat_id: chat, text: helpText(cmds).replace(/\n\n<i>.*<\/i>$/, '\n\n📌 <i>Escribe un comando en el grupo y te contesto en la siguiente actualización (como mucho en una hora).</i>'), parse_mode: 'HTML' });
        if (!msg) continue;
        if (p?.id) { await tgApi('unpinChatMessage', { chat_id: chat, message_id: p.id }); await tgApi('deleteMessage', { chat_id: chat, message_id: p.id }); }   // quita el fijo anterior
        p = st.pinned[chat] = { key, id: msg.message_id, ok: false };
      }
      if (!p.ok) {   // si el bot aún no puede fijar, lo reintenta cada hora sin volver a enviar el mensaje
        p.ok = !!(await tgApi('pinChatMessage', { chat_id: chat, message_id: p.id, disable_notification: true }));
        console.log(p.ok ? `mensaje de comandos fijado en ${chat}` : 'AVISO: no se pudo fijar el mensaje de comandos (haz al bot administrador con permiso para fijar mensajes)');
      }
    }
    const answered = new Set();
    for (const { chat, cmd, names } of tg.comandos === false ? [] : parseCommands(ups, chatIds())) {
      if (cmd !== 'bienvenida' && cmd !== 'start' && !cmds.some(c => c[0] === cmd)) continue;   // comandos que ya no existen (p. ej. /porra, /valor)
      const k = chat + (cmd === 'start' ? 'ayuda' : cmd);
      if (cmd !== 'bienvenida' && answered.has(k)) continue;   // el mismo comando varias veces en la misma hora: una sola respuesta
      answered.add(k);
      if (cmd === 'bienvenida') { await telegram([welcomeText(names, cmds)], [chat]); continue; }
      const full = digest(matches, perf, slate, { ...tg, incluir_todos: false, equipos: [], competiciones: [], confianza_minima: 0 }, sel) || ['Hoy no quedan partidos por jugar.'];
      const ans = cmd === 'hoy' ? full : cmd === 'combinada' ? (full.filter(x => x.includes('COMBINADAS')).length ? full.filter(x => x.includes('COMBINADAS')) : ['Hoy no hay combinadas.'])
        : cmd === 'resultados' ? (nightResults(hist, slate) || ['Aún no hay pronósticos de hoy.']) : cmd === 'semana' ? (weeklySummary(hist, perf, NOW) || ['Aún no hay datos de la última semana.'])
        : [helpText(cmds)];
      await telegram(ans, [chat]);
    }
    if (ups.length) console.log(`comandos de Telegram: ${ups.length} mensajes leídos`);
    save();
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
