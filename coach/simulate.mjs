// Batterie de simulation du parcours « objectif » (20/12/2026). Aucun appel réseau, aucune donnée de joueur réel :
// des joueurs inventés (graine fixe) traversent N cycles avec le vrai moteur (coach/goals.mjs) et la vraie fonction
// qui choisit les conseils affichés sous l'objectif (c2V1Tips, extraite de coach2.js), sur la base publiée (data/coach.json).
// But : trouver les plantages, les impasses (plus d'objectif), et mesurer la répétition (mêmes objectifs, mêmes conseils).
// Les profils décrivent la façon dont le joueur réagit ; ils ne disent rien de l'effet réel du coach.
// --ambitions 1 : chaque joueur a une ambition (rang, point, champion, libre) et en change tous les 3 cycles.
// Usage : node coach/simulate.mjs [--ambitions 1] [--joueurs 20] [--cycles 12] [--base data/coach.json] [--json sortie.json]

import { readFile, writeFile } from "node:fs/promises";
import vm from "node:vm";
import { CATALOG } from "./metrics.mjs";
import { proposeFor, transition, evaluateGoal, POINTS } from "./goals.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const PER = +arg("joueurs", 20), CYCLES = +arg("cycles", 12), BASE = arg("base", "data/coach.json"), OUT = arg("json", null), AMB = !!+arg("ambitions", 0);
const AMBITIONS = [{ type: "libre" }, { type: "rang", tier: "PLATINUM" }, ...Object.keys(POINTS).map(point => ({ type: "point", point })), { type: "champion", champion: "Ahri" }, { type: "champion", champion: "Zed" }];
const ROLES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
// Écart typique d'une partie à l'autre et niveau de repli pour les mesures sans seuil pédagogique (ordres de grandeur, inventés)
const SD = { cs_at_10: 8, cs_at_15: 12, cs_per_min: 0.8, farm_15_25: 1, gold_at_10: 400, xp_at_10: 350, gold_diff_at_15: 900, xp_diff_at_15: 700, early_deaths: 1.2, kill_participation: 0.12,
  vision_per_min: 0.2, wards_per_min: 0.12, ward_kills_20: 1.2, control_wards_20: 1, first_item_min: 1.2, gold_idle_share: 0.05, dead_share: 0.05, vision_per_ward: 0.5, damage_per_gold: 0.3, damage_per_min: 150, objective_participation: 0.15 };
const FALLBACK = { gold_at_10: 3300, xp_at_10: 4200, gold_diff_at_15: 0, xp_diff_at_15: 0, wards_per_min: 0.4, dead_share: 0.14, vision_per_ward: 1.6, damage_per_gold: 1.4, damage_per_min: 600, objective_participation: 0.5, farm_15_25: 5 };
// Profils : écart de départ sous le seuil (en écarts typiques), gain par cycle sur la mesure travaillée, et particularités
const PROFILES = {
  "progresse": { gap: 1.5, gain: 0.6 },
  "progresse lentement": { gap: 1.5, gain: 0.2 },
  "stagne": { gap: 1.5, gain: 0 },
  "irrégulier": { gap: 1.2, gain: 0.2, noise: 2 },
  "déjà fort": { gap: -0.3, gain: 0.2 },
  "très en retard": { gap: 3, gain: 0.4 },
  "lâche le reste": { gap: 1.5, gain: 0.6, neglect: 0.9 },
  "change de poste": { gap: 1.5, gain: 0.4, offRole: 0.35 },
};

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

async function loadTips() {
  const src = await readFile(new URL("../coach2.js", import.meta.url), "utf8");
  const from = src.indexOf("const C2_V1_LATE"), to = src.indexOf("// Résultat d'un cycle de 5 parties");
  const fn = src.match(/\/\/ >>> conseils-objectif[\s\S]*?\/\/ <<< conseils-objectif/)?.[0];
  if (from < 0 || to < 0 || !fn) throw new Error("c2V1Tips introuvable dans coach2.js");
  const COACH = JSON.parse(await readFile(BASE, "utf8"));
  const ctx = vm.createContext({});
  vm.runInContext(`const COACH = ${JSON.stringify({ units: COACH.units })};\n${src.slice(from, to)}\n${fn}\nthis.tips = c2V1Tips; this.table = C2_V1_TIPS;`, ctx);
  return { tips: ctx.tips, table: ctx.table, generatedAt: COACH.generatedAt, units: COACH.units.length };
}

function makePlayer(role, profile, seed) {
  const r = rng(seed), P = PROFILES[profile], mean = {};
  for (const [k, c] of Object.entries(CATALOG)) {
    if (!c.roles.includes(role)) continue;
    const ref = c.pedagogical?.[role] ?? FALLBACK[k] ?? 0, dir = c.direction === "lower" ? -1 : 1;
    mean[k] = ref - dir * (P.gap + 0.5 * gauss(r)) * SD[k];
  }
  let n = 0;
  const game = (ms, playRole = role) => {
    const metrics = {};
    for (const [k, c] of Object.entries(CATALOG)) {
      if (!c.roles.includes(playRole) || mean[k] == null) continue;
      let v = mean[k] + gauss(r) * SD[k] * (P.noise || 1);
      const dec = c.percent ? 2 : c.decimals ?? 0;
      v = Math.round(v * 10 ** dec) / 10 ** dec;
      if (c.percent) v = Math.min(1, Math.max(0, v)); else if (!/diff/.test(k)) v = Math.max(0, v);
      metrics[k] = { value: v };
    }
    return { match_id: `SIM_${seed}_${++n}`, valid: true, role: playRole, champion: n % 5 < 3 ? "Ahri" : "Syndra", start_ms: ms, patch: "16.24", won: r() < 0.5, metrics };
  };
  return { role, profile, seed, r, P, mean, game };
}

function runPlayer(pl, T) {
  const H = 3600e3, other = ROLES[(ROLES.indexOf(pl.role) + 1) % 5];
  let now = 1e12 + pl.seed * 7919, games = [];
  for (let i = 0; i < 30; i++) games.unshift(pl.game(now - (30 - i) * H));
  const past = [], log = [];
  let waits = 0, pauses = 0;
  for (let cy = 1; cy <= CYCLES && pauses < CYCLES; cy++) {
    now += 24 * H;
    const ambition = AMB ? AMBITIONS[(pl.seed + Math.floor((cy - 1) / 3)) % AMBITIONS.length] : null;
    const { goal } = proposeFor(games, pl.role, { pastGoals: past, now, ambition });
    // Pas d'objectif : le joueur rejoue 10 parties et le coach réessaie ; deux essais vides de suite = impasse durable
    if (!goal) {
      if (++waits >= 2) { log.push({ cycle: cy, none: true, after: past.at(-1)?.outcome || "premier diagnostic" }); break; }
      for (let i = 0; i < 10; i++) games.unshift(pl.game(now + (i + 1) * H));
      now += 11 * H; pauses++; cy--; continue;
    }
    waits = 0;
    const c = CATALOG[goal.metric], dir = c.direction === "lower" ? -1 : 1;
    const active = { ...transition(goal, "active", now + 1), active_at: now + 1 };
    // Le joueur travaille l'objectif : sa moyenne bouge sur la mesure visée (et, pour « lâche le reste », recule ailleurs)
    pl.mean[goal.metric] += dir * pl.P.gain * SD[goal.metric];
    if (pl.P.neglect) for (const k of Object.keys(pl.mean)) if (k !== goal.metric && CATALOG[k].family !== c.family) pl.mean[k] -= (CATALOG[k].direction === "lower" ? -1 : 1) * pl.P.neglect * SD[k] * 0.5;
    let ev = null, t = now + H, guard = 0;
    while (guard++ < 40) {
      games.unshift(pl.game(t, pl.P.offRole && pl.r() < pl.P.offRole ? other : pl.role)); t += H;
      ev = evaluateGoal(ev?.goal?.status === "evaluating" ? ev.goal : active, games, t);
      if (ev.outcome) break;
    }
    now = t;
    const shown = T.tips(goal, past).map(u => u.id);
    log.push({ cycle: cy, metric: goal.metric, target: goal.target, baseline: goal.baseline, ref: goal.reference?.value, goalCycle: goal.cycle, ambition, fit: goal.ambition_fit, why: goal.ambition_reason, champion: goal.champion || null, counted: ev?.goal?.progress?.counted, outcome: ev?.outcome || "sans-verdict", tips: shown });
    past.push({ ...ev.goal, created_at: goal.created_at, outcome: ev.outcome });
    if (!ev.outcome) break;
  }
  log.pauses = pauses;
  return log;
}

const T = await loadTips();
const players = [], problems = [];
let seed = 1;
for (const role of ROLES) for (const profile of Object.keys(PROFILES)) for (let i = 0; i < PER; i++) {
  const pl = makePlayer(role, profile, seed++);
  try { players.push({ role, profile, seed: pl.seed, log: runPlayer(pl, T) }); }
  catch (e) { problems.push({ type: "plantage", role, profile, seed: pl.seed, message: e.message }); }
}

// ---------- Mesures
const pct = (a, b) => b ? `${Math.round(100 * a / b)} %` : "—";
const by = (list, f) => { const m = {}; for (const x of list) (m[f(x)] ||= []).push(x); return m; };
const stat = P => {
  const cycles = P.flatMap(p => p.log.filter(l => !l.none));
  let sameTips = 0, seenBefore = 0, withPrev = 0, noTip = 0, oneTip = 0, deadEnd = 0, sameMetricRun = 0, distinctTips = 0, distinctMetrics = 0, stuckTarget = 0;
  for (const p of P) {
    const seen = new Set(), L = p.log.filter(l => !l.none);
    if (p.log.some(l => l.none)) deadEnd++;
    let run = 1, best = 1;
    L.forEach((l, i) => {
      if (!l.tips.length) noTip++; else if (l.tips.length === 1) oneTip++;
      if (i) {
        withPrev++;
        if (l.tips.length && l.tips.join() === L[i - 1].tips.join()) sameTips++;
        if (l.tips.length && l.tips.every(id => seen.has(id))) seenBefore++;
        run = l.metric === L[i - 1].metric ? run + 1 : 1; best = Math.max(best, run);
        if (l.metric === L[i - 1].metric && L[i - 1].outcome === "achieved" && l.target === L[i - 1].target) stuckTarget++;
      }
      l.tips.forEach(id => seen.add(id));
    });
    sameMetricRun += best; distinctTips += seen.size; distinctMetrics += new Set(L.map(l => l.metric)).size;
  }
  const outcomes = by(cycles, l => l.outcome);
  return { joueurs: P.length, cycles: cycles.length, impasses: deadEnd, pauses: P.reduce((n, p) => n + (p.log.pauses || 0), 0), sansConseil: noTip, unSeulConseil: oneTip,
    memesConseilsQuAuCyclePrecedent: pct(sameTips, withPrev), conseilsTousDejaVus: pct(seenBefore, withPrev),
    conseilsDifferentsParJoueur: +(distinctTips / P.length).toFixed(1), objectifsDifferentsParJoueur: +(distinctMetrics / P.length).toFixed(1),
    plusLongueSerieMemeObjectif: +(sameMetricRun / P.length).toFixed(1), cibleIdentiqueApresMaitrise: stuckTarget,
    verdicts: Object.fromEntries(Object.entries(outcomes).map(([k, v]) => [k, pct(v.length, cycles.length)])) };
};
// Deux joueurs différents, même poste, même objectif : voient-ils la même paire de conseils ?
const firsts = by(players.filter(p => p.log[0] && !p.log[0].none), p => `${p.role} ${p.log[0].metric}`);
const pairs = Object.entries(firsts).map(([k, P]) => ({ cas: k, joueurs: P.length, pairesDifferentes: new Set(P.map(p => p.log[0].tips.join())).size }));
// Contrôles de cohérence sur chaque objectif proposé
for (const p of players) for (const l of p.log) {
  if (l.none) continue;
  const dir = CATALOG[l.metric].direction === "lower" ? -1 : 1;
  if (dir * (l.target - l.baseline) <= 0) problems.push({ type: "cible pas meilleure que le départ", ...p, log: undefined, cycle: l.cycle, metric: l.metric, baseline: l.baseline, target: l.target });
  if (l.ref != null && dir * (l.target - l.ref) > 1e-9) problems.push({ type: "cible au-delà de la référence", role: p.role, profile: p.profile, seed: p.seed, cycle: l.cycle, metric: l.metric, target: l.target, ref: l.ref });
  if (l.fit && l.ambition?.type === "point" && !POINTS[l.ambition.point].includes(l.metric)) problems.push({ type: "objectif hors du point choisi", role: p.role, seed: p.seed, cycle: l.cycle, metric: l.metric, ambition: l.ambition });
  if (l.fit && l.ambition?.type === "champion" && l.champion !== l.ambition.champion) problems.push({ type: "objectif hors du champion choisi", role: p.role, seed: p.seed, cycle: l.cycle });
  if (l.champion && l.ambition?.type !== "champion") problems.push({ type: "objectif champion sans l'avoir demandé", role: p.role, seed: p.seed, cycle: l.cycle });
  if (l.outcome === "sans-verdict") problems.push({ type: "cycle sans verdict après 40 parties", role: p.role, profile: p.profile, seed: p.seed, cycle: l.cycle, metric: l.metric });
}
const report = { at: new Date().toISOString(), base: { fichier: BASE, generatedAt: T.generatedAt, conseils: T.units }, reglage: { joueursParCas: PER, cycles: CYCLES },
  global: stat(players), parPoste: Object.fromEntries(Object.entries(by(players, p => p.role)).map(([k, P]) => [k, stat(P)])),
  parProfil: Object.fromEntries(Object.entries(by(players, p => p.profile)).map(([k, P]) => [k, stat(P)])),
  impassesParCause: Object.fromEntries(Object.entries(by(players.filter(p => p.log.some(l => l.none)), p => `${p.role} · après ${p.log.at(-1).after}`)).map(([k, v]) => [k, v.length]).sort()),
  objectifsProposes: Object.fromEntries(Object.entries(by(players.flatMap(p => p.log.filter(l => !l.none).map(l => ({ k: `${p.role} ${l.metric}` }))), x => x.k)).map(([k, v]) => [k, v.length]).sort()),
  memePosteMemeObjectif: pairs, problemes: by(problems, x => x.type) };
if (OUT) await writeFile(OUT, JSON.stringify(report, null, 1));
const show = (t, s) => console.log(`${t.padEnd(22)} joueurs ${String(s.joueurs).padStart(4)} · cycles ${String(s.cycles).padStart(5)} · impasses ${String(s.impasses).padStart(3)} · pauses de 10 parties ${String(s.pauses).padStart(4)} · sans conseil ${String(s.sansConseil).padStart(4)} · mêmes conseils qu'au cycle précédent ${s.memesConseilsQuAuCyclePrecedent.padStart(5)} · tous déjà vus ${s.conseilsTousDejaVus.padStart(5)} · conseils différents/joueur ${s.conseilsDifferentsParJoueur} · objectifs différents/joueur ${s.objectifsDifferentsParJoueur} · plus longue série ${s.plusLongueSerieMemeObjectif}`);
console.log(`Base ${T.generatedAt} (${T.units} conseils) · ${players.length} joueurs simulés · ${CYCLES} cycles au plus`);
show("TOUS", report.global);
for (const [k, s] of Object.entries(report.parPoste)) show(k, s);
for (const [k, s] of Object.entries(report.parProfil)) show(k, s);
console.log("Verdicts par profil :"); for (const [k, s] of Object.entries(report.parProfil)) console.log(`  ${k.padEnd(20)} ${JSON.stringify(s.verdicts)}`);
console.log("Objectifs proposés (poste, mesure, nombre de cycles) :", JSON.stringify(report.objectifsProposes));
console.log("Même poste, même premier objectif → paires de conseils différentes :", pairs.map(x => `${x.cas} ${x.pairesDifferentes}/${x.joueurs}`).join(" · "));
console.log("Impasses (poste, dernier verdict avant de ne plus avoir d'objectif) :", JSON.stringify(report.impassesParCause));
if (AMB) {
  const L = players.flatMap(p => p.log.filter(l => !l.none && l.ambition)), G = by(L, l => l.ambition.type === "point" ? l.ambition.point : l.ambition.champion || l.ambition.type);
  console.log("Ambition suivie par l'objectif :", Object.entries(G).map(([k, v]) => `${k} ${pct(v.filter(l => l.fit).length, v.length)}`).join(" · "));
  console.log("Sinon, pourquoi :", JSON.stringify(Object.fromEntries(Object.entries(by(L.filter(l => !l.fit), l => l.why)).map(([k, v]) => [k, v.length]))));
}
console.log("Cible identique après une maîtrise :", report.global.cibleIdentiqueApresMaitrise);
console.log("Problèmes :", Object.keys(report.problemes).length ? Object.entries(report.problemes).map(([k, v]) => `${k} × ${v.length}`).join(" · ") : "aucun");
for (const [k, v] of Object.entries(report.problemes)) console.log(`  ex. ${k} :`, JSON.stringify(v[0]));
