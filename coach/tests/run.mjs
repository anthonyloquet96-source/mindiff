// Tests du coach : node coach/tests/run.mjs
// Les cas marqués [réel] utilisent la base, le cache et le réseau réels. Les cas marqués [fixture] utilisent
// des données de test explicites (coach/tests/fixtures), jamais publiées dans l'application.
// Les fichiers de la base modifiés par un test sont sauvegardés puis restaurés.

import { readFile, writeFile, copyFile, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import vm from "node:vm";
import { ROOT, P, cachedText, normText } from "../lib.mjs";
import { checkUnit, detectInjection } from "../critic.mjs";
import { parseChanges } from "../patch.mjs";
import { loadContext, evaluate, rulesLockStatus } from "../kb.mjs";
import { triage, parseYoutubeFeed } from "../discover.mjs";
import { parseCaptions } from "../import-transcript.mjs";
import { acquireText } from "../analyze.mjs";

const results = [];
// Toutes les migrations Supabase, dans l'ordre (Postgres embarqué)
async function applyMigrations(db) {
  const { readdir } = await import("node:fs/promises");
  const dir = new URL("../../supabase/migrations/", import.meta.url);
  // Schéma storage fourni par Supabase, absent du Postgres embarqué
  await db.exec("create schema if not exists storage; create table if not exists storage.buckets (id text primary key, name text not null, public boolean);");
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) await db.exec(await readFile(new URL(f, dir), "utf8"));
}

const t = async (name, kind, fn) => {
  try { const detail = await fn(); results.push({ name, kind, ok: true, detail }); }
  catch (e) { results.push({ name, kind, ok: !!e.skip, skipped: !!e.skip, detail: e.message }); }
};
// Sur une machine sans le cache privé des textes (premier passage distant), ces tests sont ignorés, pas réussis
const need = async id => { const x = await cachedText(id); if (!x) throw Object.assign(new Error(`ignoré : texte ${id} absent du cache privé`), { skip: true }); return x; };
const assert = (c, m) => { if (!c) throw new Error(m); };
const fx = JSON.parse(await readFile(join(ROOT, "coach/tests/fixtures/fixtures.json"), "utf8"));

const L = await loadContext();
const ctx = L.ctx;
const unit = id => L.units.units.find(u => u.id === id);
const ev = (u, c = ctx) => evaluate(u, c, L.corrections);
const selSrc = await readFile(join(ROOT, "coach-select.js"), "utf8");
const sandbox = { module: { exports: {} } };
vm.runInNewContext(selSrc, sandbox);
const CS = sandbox.module.exports;
const KB = JSON.parse(await readFile(join(ROOT, "data/coach.json"), "utf8"));
// Contexte enrichi des contenus de test (en mémoire seulement)
const fxCtx = { ...ctx, contents: new Map([...ctx.contents, ...fx.contents.map(c => [c.id, c])]), texts: new Map([...ctx.texts, ...fx.contents.map(c => [c.id, c.text])]) };

// ---------- Les dix cas demandés
await t("1. Source récente compatible avec le patch", "réel", () => {
  const u = unit("u-lucian-2620-ad"), r = ev(u);
  const num = v => { const [x, y] = String(v).split(".").map(Number); return x * 100 + y; };
  const p = u.patch.value;
  assert(num(p) <= num(ctx.current), `patch ${p} postérieur au patch courant ${ctx.current}`);
  // Conseil du 26.20 qui dépend de la méta : exploitable tant que le patch courant est assez proche et qu'aucun patch suivant
  // ne touche ce dont il dépend ; « à revalider » ensuite. Les deux issues sont justes, selon le patch courant.
  const since = num(u.validity?.checkedPatch || p);
  const touched = Object.entries(ctx.changes).filter(([v, list]) => num(v) > since && num(v) <= num(ctx.current) && u.dependsOn.some(d => list.includes(d))).map(([v]) => v);
  const tooFar = u.metaDependent && num(ctx.current) - num(p) > ctx.config.freshness.metaDependentMaxPatches;
  const why = touched.length ? `touché par ${touched.join(", ")}` : tooFar ? `plus de ${ctx.config.freshness.metaDependentMaxPatches} patchs de retard` : null;
  const want = why ? "a-revalider" : "exploitable";
  assert(r.status === want, `statut ${r.status}, attendu ${want}${why ? ` (${why})` : ""}`);
  return why
    ? `u-lucian-2620-ad : patch ${p} (courant ${ctx.current}), ${why} : à revalider, comme le veut la règle.`
    : `u-lucian-2620-ad : patch ${p} (courant ${ctx.current}), exploitable, passages retrouvés dans les notes officielles.`;
});
await t("2. Source ancienne devenue incompatible", "réel + patch simulé", () => {
  const old = ev(unit("u-lucian-vigilance-avant-2619"));
  assert(old.status === "obsolete", `ancienne valeur : ${old.status}`);
  // Patch 26.21 simulé : Lucian/passive modifié
  const c2 = { ...ctx, current: "26.21", changes: { ...ctx.changes, "26.21": ["Lucian/passive"] } };
  const a = ev(unit("u-lucian-enchanteur"), c2), b = ev(unit("u-lucian-2619-vigilance"), c2), keep = ev(unit("u-lulu-e-tireur"), c2), m = ev(unit("u-methode-morts"), c2);
  assert(a.status === "a-revalider" && b.status === "a-revalider", `synergie ${a.status}, vigilance ${b.status}`);
  assert(keep.status === "exploitable" && m.status === "provisoire", `fondamentaux touchés : ${keep.status} / ${m.status}`);
  return `Valeur d'avant 26.19 : obsolète. Après un 26.21 simulé modifiant le passif : synergie Lucian et fait 26.19 « à revalider » ; Lulu et méthode inchangés.`;
});
await t("3. Fondamental ancien encore applicable", "réel", async () => {
  const u = unit("u-lulu-e-tireur"), r = ev(u);
  assert(r.status === "exploitable" && u.patch.known === false, `statut ${r.status}`);
  const txt = await need("c-dd-16-20-1-lulu");
  assert(normText(txt).includes(normText(u.evidence[0].passage)), "conseil absent des données 16.20.1");
  return "Conseil officiel non daté, retrouvé tel quel dans Data Dragon 16.20.1 : exploitable, présenté « patch non daté ».";
});
await t("4a. Sources statistiques divergentes, puis retirées (Diamant+)", "réel", () => {
  const u = unit("u-milio-stats");
  const { usage, ...asCorrectionFree } = u;
  const r = checkUnit({ ...asCorrectionFree, proposedStatus: "contradictoire" }, ctx);
  assert(r.flags.some(f => f.code === "ecart-de-contexte"), "écart de contexte non signalé");
  assert(r.flags.some(f => f.code === "rang-sous-reference") && r.blocking, "statistique Émeraude+ / tous rangs acceptée comme référence");
  assert(ev(u).status === "retire", "non retirée");
  return "Milio : S (tous rangs) / A / B (Émeraude+) → divergence exposée par contexte ; depuis la consigne Diamant+, ces données sont refusées et l'unité est retirée (historisé).";
});
await t("Référence Diamant+ : le bas niveau ne sert qu'à corriger", "fixture", () => {
  const base = { id: "fx-rang", claim: "Selon un créateur : conseil.", champions: [], roles: ["bottom"], themes: ["lane"], context: { queue: "solo" }, patch: { known: false }, nature: "opinion", evidence: [{ content: "fx-createur-a", locator: "§1", lang: "fr", passage: "montez Prison aqueuse en premier" }] };
  const silver = checkUnit({ ...base, levelContext: "argent", usage: "reference" }, fxCtx);
  const corr = checkUnit({ ...base, levelContext: "argent", usage: "correction" }, fxCtx);
  const dia = checkUnit({ ...base, levelContext: "diamant", usage: "reference" }, fxCtx);
  assert(silver.blocking && silver.flags.some(f => f.code === "rang-sous-reference"), "partie Argent acceptée comme référence");
  assert(!corr.flags.some(f => f.code === "rang-sous-reference") && !dia.flags.some(f => f.code === "rang-sous-reference"), "correction ou Diamant refusés à tort");
  const kb = { ...KB, units: [...KB.units, { ...base, id: "fx-corr", status: "exploitable", usage: "correction", action: "x", review: { human: "en attente" } }] };
  const r = CS.prepare(kb, { role: "bottom", rank: "argent", champions: [], mode: "solo", goal: "lane", time: 30 });
  assert(r.goal?.unit.id !== "fx-corr" && !r.plan.some(x => x.unit.id === "fx-corr"), "erreur de bas niveau proposée comme consigne");
  return "Partie Argent comme référence → rejetée ; comme erreur à corriger → admise mais jamais proposée en consigne ; Diamant → admise.";
});
await t("Champions sans conseils officiels : pages officielles et contenus anciens", "fixture", async () => {
  const { pickPages } = await import("../insights.mjs");
  const urls = ["https://www.leagueoflegends.com/en-us/news/dev/champion-insights-bel-veth/", "https://www.leagueoflegends.com/en-us/news/dev/dev-composing-bel-veth-s-theme/", "https://www.leagueoflegends.com/en-us/news/game-updates/how-to-dominate-with-zaahen-us/", "https://www.leagueoflegends.com/en-us/news/game-updates/chibi-spirit-blossom-yunara-showcase/"];
  assert(pickPages(urls, "Bel'Veth").length === 1, "Bel'Veth : article de conception non retenu ou musique retenue");
  assert(pickPages(urls, "Zaahen").length === 1 && !pickPages(urls, "Yunara").length, "guide vidéo Zaahen ou vitrine de skin mal triés");
  const old = new Map(fxCtx.contents); old.set("fx-createur-a", { ...fxCtx.contents.get("fx-createur-a"), published: "2019-10-24" });
  const u = { id: "fx-ancien", claim: "Selon un créateur : conseil.", champions: [], roles: ["bottom"], themes: ["lane"], context: { queue: "solo" }, patch: { known: false }, nature: "opinion", levelContext: "diamant", evidence: [{ content: "fx-createur-a", locator: "§1", lang: "fr", passage: "montez Prison aqueuse en premier" }] };
  const r = checkUnit(u, { ...fxCtx, contents: old });
  assert(r.flags.some(f => f.code === "contenu-ancien") && r.status !== "exploitable" && !r.blocking, "article de 2019 accepté comme actuel");
  return "Plan du site Riot → articles « Champion Insights » et guides vidéo retenus, skins et musique écartés ; contenu de 2019 → provisoire (contenu-ancien).";
});
await t("Bilan de partie (données Riot) : faits exacts, comparaison Diamant+", "fixture", async () => {
  const { review, compare, parseRiotId } = await import("../review.mjs");
  const P = (id, team, pos, extra = {}) => ({ participantId: id, puuid: `p${id}`.padEnd(60, "x"), teamId: team, teamPosition: pos, championName: `C${id}`, championId: id, win: team === 100, kills: 2, deaths: 6, assists: 3, totalMinionsKilled: 150, neutralMinionsKilled: 10, gameEndedInEarlySurrender: false, challenges: { laneMinionsFirst10Minutes: 50, visionScorePerMinute: 0.4, killParticipation: 0.3, teamDamagePercentage: 0.2, controlWardsPlaced: 0 }, ...extra });
  const parts = [P(1, 100, "MIDDLE"), P(2, 200, "MIDDLE"), P(3, 200, "JUNGLE")];
  const match = { metadata: { matchId: "EUW1_1" }, info: { gameDuration: 1800, gameStartTimestamp: 0, queueId: 420, gameVersion: "16.20.1.1", participants: parts } };
  const pf = (g1, g2) => ({ 1: { totalGold: g1, minionsKilled: 50, jungleMinionsKilled: 0, xp: 4000, currentGold: 2600 }, 2: { totalGold: g2, minionsKilled: 60, jungleMinionsKilled: 0, xp: 4200, currentGold: 300 } });
  const frames = Array.from({ length: 31 }, (_, m) => ({ participantFrames: pf(500 * m, 520 * m), events: [] }));
  frames[5].events.push({ type: "ITEM_PURCHASED", participantId: 1, itemId: 1001, timestamp: 300000 }, { type: "ITEM_PURCHASED", participantId: 1, itemId: 2055, timestamp: 305000 });
  frames[12].events.push({ type: "CHAMPION_KILL", victimId: 1, killerId: 3, assistingParticipantIds: [2], timestamp: 720000, position: { x: 9000, y: 9000 } });
  frames[12].events.push({ type: "ITEM_PURCHASED", participantId: 1, itemId: 1001, timestamp: 740000 });
  frames[13].events.push({ type: "ELITE_MONSTER_KILL", monsterType: "DRAGON", killerId: 3, killerTeamId: 200, timestamp: 760000 });
  frames[20].events.push({ type: "ITEM_PURCHASED", participantId: 1, itemId: 1001, timestamp: 1200000 });
  const tl = { info: { participants: parts.map(p => ({ participantId: p.participantId, puuid: p.puuid })), frames } };
  const riot = async url => (url.endsWith("/timeline") ? tl : match);
  const fetchImpl = async url => ({ json: async () => (url.includes("versions") ? ["16.21.1"] : { data: { 1001: { name: "Bottes", gold: { total: 300 }, into: ["3006"], tags: ["Boots"] }, 2055: { name: "Balise de contrôle", gold: { total: 75 }, tags: [] } } }) });
  const bench = { patch: "16.20", games: 100, roles: { mid: { cs10: { n: 200, p25: 70, p50: 79, p75: 85 }, deaths30: { n: 200, p25: 4.5, p50: 5.6, p75: 7 }, visionMin: { n: 200, p25: 0.6, p50: 0.73, p75: 0.9 } } } };
  const r = await review(riot, { matchId: "EUW1_1", puuid: parts[0].puuid, region: "europe", benchmarks: bench, fetchImpl });
  assert(r.deaths.length === 1 && r.deaths[0].killer === "C3" && r.deaths[0].beforeObjective === "Dragon pris par l'adversaire à 12:40", JSON.stringify(r.deaths));
  assert(r.bases.length === 3 && r.bases[1].afterDeath && !r.bases[0].afterDeath && r.bases[0].items.join() === "Bottes,Balise de contrôle", JSON.stringify(r.bases));
  assert(r.lane.opponent === "C2" && r.lane.at10.gold === -200 && r.lane.at10.cs === -10, JSON.stringify(r.lane));
  // Une seule mort avant un objectif reste datée dans la liste des morts ; le constat demande au moins 2 morts (banc d'essai du 25/10/2026)
  // Farm à 10 min sous la référence : comparaison gardée, mais pas de constat seul (bruit au banc d'essai du 31/10)
  assert(!r.findings.some(f => f.kind === "mort-avant-objectif") && !r.findings.some(f => f.kind === "ecart-cs10") && r.comparisons.some(c => c.metric === "cs10" && c.level === "sous"), r.findings.map(f => f.kind).join());
  assert(r.bases[0].goldBefore === 2600, "or en poche avant le retour");
  assert(!r.findings.some(f => f.kind === "ecart-deaths30"), "6 morts/30 min jugées sous la référence alors qu'elles sont dans la moyenne Diamant+");
  assert(compare("cs10", 82, null) === null && compare("cs10", 82, { cs10: { n: 10, p25: 1, p50: 2, p75: 3 } }) === null, "comparaison sans référence suffisante");
  assert(parseRiotId("Pseudo#EUW")?.tagLine === "EUW" && !parseRiotId("Pseudo"), "Riot ID");
  return "Mort à 12:00 suivie d'un dragon adverse à 12:40 → datée dans les morts (constat à partir de 2) ; achats après la mort distingués d'un retour ; écarts à 10 min exacts ; référence Diamant+ exigée (30 joueurs au moins).";
});
await t("Bilan : retard en ligne, plaques, build face aux Diamant+ ; objectif par rôle", "fixture", async () => {
  const { review, goalFor } = await import("../review.mjs");
  const P = (id, team, pos) => ({ participantId: id, puuid: `p${id}`.padEnd(60, "x"), teamId: team, teamPosition: pos, championName: `C${id}`, championId: id, win: false, kills: 0, deaths: 3, assists: 1, totalMinionsKilled: 150, neutralMinionsKilled: 0, totalTimeSpentDead: 120, item0: 3031, item1: 3006, item2: 6672, item3: 0, item4: 0, item5: 0, perks: { styles: [{ selections: [{ perk: 8008 }] }] }, challenges: { laneMinionsFirst10Minutes: 60 } });
  const parts = [P(1, 100, "TOP"), P(2, 200, "TOP")];
  const match = { metadata: { matchId: "EUW1_2" }, info: { gameDuration: 1500, gameStartTimestamp: 0, queueId: 420, gameVersion: "16.20.1", participants: parts } };
  const frames = Array.from({ length: 26 }, (_, m) => ({ participantFrames: { 1: { totalGold: 400 * m, minionsKilled: 6 * m, jungleMinionsKilled: 0, xp: 300 * m, currentGold: 0 }, 2: { totalGold: 520 * m, minionsKilled: 8 * m, jungleMinionsKilled: 0, xp: 330 * m, currentGold: 0 } }, events: [] }));
  // Plaques : 3 perdues avant 14 min sur la voie du haut, 1 après (ne compte pas), 1 sur une autre voie
  for (const [t, team, lane] of [[300000, 100, "TOP_LANE"], [500000, 100, "TOP_LANE"], [700000, 100, "TOP_LANE"], [900000, 100, "TOP_LANE"], [400000, 100, "MID_LANE"], [600000, 200, "TOP_LANE"]]) frames[Math.floor(t / 60000)].events.push({ type: "TURRET_PLATE_DESTROYED", teamId: team, laneType: lane, timestamp: t });
  frames[6].events.push({ type: "CHAMPION_KILL", victimId: 1, killerId: 2, assistingParticipantIds: [], timestamp: 360000, position: { x: 2000, y: 12000 } });
  const tl = { info: { participants: parts.map(p => ({ participantId: p.participantId, puuid: p.puuid })), frames } };
  const riot = async url => (url.endsWith("/timeline") ? tl : match);
  const itemData = { 3031: { name: "Lame d'infini", gold: { total: 3450 }, tags: [] }, 6672: { name: "Tueur de krakens", gold: { total: 3000 }, tags: [] }, 3006: { name: "Grèves", gold: { total: 1100 }, tags: ["Boots"] }, 3153: { name: "Lame du roi déchu", gold: { total: 3200 }, tags: [] } };
  const fetchImpl = async url => ({ json: async () => (url.includes("versions") ? ["16.21.1"] : url.includes("runesReforged") ? [{ id: 8000, name: "Précision", slots: [{ runes: [{ id: 8008, name: "Tempo mortel", icon: "a.png" }, { id: 8010, name: "Conquérant", icon: "b.png" }] }] }] : url.includes("summoner") ? { data: {} } : { data: itemData }) });
  const champstats = { patch: "16.20", minGames: 30, champions: { 1: { games: 100, roles: { top: 90 }, items: [{ id: "3153", games: 70 }, { id: "3031", games: 60 }, { id: "3006", games: 50 }], keystones: [{ id: "8010", games: 80 }, { id: "8008", games: 20 }],
    byRole: { top: { games: 90, wins: 45, items: [{ id: "3153", games: 63 }, { id: "3031", games: 54 }, { id: "3006", games: 45 }], keystones: [{ id: "8010", games: 72 }, { id: "8008", games: 18 }], trees: [], spells: [] } } } } };
  const r = await review(riot, { matchId: "EUW1_2", puuid: parts[0].puuid, region: "europe", benchmarks: null, champstats, fetchImpl });
  assert(r.lane.platesLost === 3 && r.lane.platesTaken === 1, JSON.stringify(r.lane));
  assert(r.findings[0]?.kind === "retard-en-ligne" && /^1.200 golds/.test(r.findings[0].title) && r.findings[0].facts.some(f => f.includes("1 mort contre C2")), JSON.stringify(r.findings[0]));
  assert(r.summary.deadSeconds === 120, "temps passé mort");
  const b = r.build;
  assert(b && b.items.map(x => `${x.id}:${x.share}`).join() === "3031:60,6672:null" && b.keystone.share === 20 && b.keystone.top.name === "Conquérant" && b.missing.map(x => x.id).join() === "3153", JSON.stringify(b));
  // Objectif par rôle : calculé seulement avec au moins une partie sur deux sous la référence
  const g = (role, cs10) => ({ id: `G${cs10}`, role, metrics: { cs10, deaths30: 5 } });
  const bench = { roles: { top: { cs10: { n: 100, p25: 60, p50: 70, p75: 80 }, deaths30: { n: 100, p25: 4, p50: 5, p75: 6 } } } };
  const G = goalFor([g("top", 50), g("top", 55), g("top", 75), g("mid", 10)], "top", bench);
  assert(G.games === 3 && G.goal?.metric === "cs10" && G.goal.target === 60 && G.goal.success.map(s => s.ok).join() === "false,false,true" && G.tally.find(t => t.metric === "deaths30").sous === 0, JSON.stringify(G));
  return "1 200 or de retard à 10 min → constat ; plaques comptées avant 14 min et sur la bonne voie ; objets comparés aux Diamant+ du champion (Lame d'infini 60 %, rune clé 20 % contre Conquérant 80 %) ; objectif par rôle sans mélanger les rôles.";
});
await t("Draft : matchups avec marge d'erreur, bot lane 2 contre 2, compositions", "fixture", async () => {
  const { computeMatchups } = await import("../matchups.mjs");
  const { analyzeDraft } = await import("../draft.mjs");
  // 120 parties : 1 (mid) contre 2 (mid), 1 gagne 90 fois ; bot : 3 (ADC) + 4 (support) contre 5 (ADC) + 6 (support)
  const row = (c, role, t, win, phys) => ({ role, c, n: `C${c}`, win, t, m: { cs10: role === "support" ? null : 70 + (win ? 5 : 0) }, dmg: [phys, 1000 - phys, 0], cc: 30, tank: 20000, kda: [5, 5, 5], solo: 0 });
  const matches = Array.from({ length: 120 }, (_, i) => { const w = i < 90 ? 1 : 0; return { at: Date.now(), patch: "16.20", d: 20 + (i % 20), rows: [row(1, "mid", 100, w, 900), row(3, "bottom", 100, w, 900), row(4, "support", 100, w, 800), row(7, "top", 100, w, 900), row(2, "mid", 200, 1 - w, 200), row(5, "bottom", 200, 1 - w, 900), row(6, "support", 200, 1 - w, 100), row(8, "top", 200, 1 - w, 100)] }; });
  const mu = computeMatchups({ platform: "euw1", matches });
  assert(JSON.stringify(mu.lane.mid[1][2]) === "[120,90,300,120]" && mu.bot["support-bottom"][4][5][0] === 120 && mu.bot.duo[3][4][1] === 90, JSON.stringify(mu.lane.mid[1][2]));
  const d = analyzeDraft(mu, { me: { role: "mid", c: "1" }, allies: [{ role: "mid", c: "1" }, { role: "bottom", c: "3" }, { role: "support", c: "4" }, { role: "top", c: "7" }], enemies: [{ role: "mid", c: "2" }, { role: "bottom", c: "5" }, { role: "support", c: "6" }, { role: "top", c: "8" }], pool: ["1", "9"] });
  const mid = d.lanes.find(l => l.role === "mid");
  assert(mid.winrate === 75 && mid.margin === 7.7 && mid.verdict === "favorable" && mid.cs10 === 2.5, JSON.stringify(mid));
  assert(d.bot.length === 3 && d.bot.every(b => b.enough), JSON.stringify(d.bot));
  assert(d.comps.allies.enough && d.comps.allies.notes[0].kind === "ad" && d.comps.enemies.notes[0].kind === "ap", JSON.stringify(d.comps));
  assert(d.pool[0].c === "1" && !d.pool[1].overall.enough, "pool mal classé");
  // Sous 30 parties : aucun verdict
  const few = analyzeDraft(computeMatchups({ platform: "euw1", matches: matches.slice(0, 20) }), { allies: [{ role: "mid", c: "1" }], enemies: [{ role: "mid", c: "2" }] });
  assert(!few.lanes[0].enough && few.lanes[0].winrate == null, "verdict donné sur 20 parties");
  return "120 parties : 75 % ± 7,7 → favorable, écart moyen de sbires +2,5 ; bot lane 2 contre 2 et duo comptés ; compositions physique / magique reconnues ; sous 30 parties, aucun verdict.";
});
await t("Contradictions entre conseils : détectées et départagées à la source", "fixture", async () => {
  const { directives, findContradictions, applyContradictions } = await import("../contradictions.mjs");
  const names = [{ kind: "rune", id: "8112", name: "Électrocution" }, { kind: "item", id: "3111", name: "Sandales de Mercure" }];
  assert(directives("Sur Ahri, évite Électrocution.", names)[0]?.pol === -1 && directives("Prends Électrocution.", names)[0]?.pol === 1 && !directives("Le combo d'Électrocution.", names).length, "polarité mal lue (accents)");
  const U = (id, extra) => ({ id, status: "exploitable", nature: "opinion", roles: ["mid"], champions: ["Ahri"], patch: { known: false }, review: {}, flags: [], ...extra });
  const units = [U("a", { claim: "Sur Ahri, prends Électrocution." }), U("b", { claim: "Sur Ahri, évite Électrocution." }), U("c", { claim: "Contre Zed, le matchup est difficile pour Ahri.", matchup: { vs: "Zed" } }), U("d", { claim: "Contre Zed, le duel est favorable à Ahri.", matchup: { vs: "Zed" }, nature: "officiel" })];
  // Données Diamant+ : Électrocution dans 60 % des parties d'Ahri → « prends » l'emporte
  const found = findContradictions(units, names, { champKey: { Ahri: "103" }, champstats: { minGames: 30, champions: { 103: { games: 100, items: [], keystones: [{ id: "8112", games: 60 }] } } } });
  const rune = found.find(f => f.topic.includes("Électrocution")), duel = found.find(f => f.topic.includes("Zed"));
  assert(rune?.winner === "a" && /60 %/.test(rune.reason) && duel?.winner === "d" && duel.reason === "source officielle Riot", JSON.stringify(found));
  applyContradictions(units, found);
  assert(units.find(u => u.id === "b").status === "contradictoire" && units.find(u => u.id === "a").status === "exploitable" && units.find(u => u.id === "c").status === "contradictoire", "statuts après départage");
  const tie = findContradictions([U("e", { claim: "Prends Électrocution." }), U("f", { claim: "Évite Électrocution." })], names, {});
  assert(tie[0]?.winner === null && /vérifier à la source/.test(tie[0].reason), "cas non départagé");
  return "« Prends » contre « évite » Électrocution → départagé par les données Diamant+ (60 % des parties) ; duel « favorable » officiel contre « difficile » → officiel retenu ; sans source ni donnée → listé « à vérifier à la source ».";
});
await t("Relecture tactique : combats, objectifs, morts isolées, alliés morts", "fixture", async () => {
  const { tactics, zone } = await import("../tactics.mjs");
  const POS = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
  const parts = Array.from({ length: 10 }, (_, i) => ({ participantId: i + 1, puuid: `p${i + 1}`, teamId: i < 5 ? 100 : 200, teamPosition: POS[i % 5], championName: `C${i + 1}` }));
  const match = { info: { participants: parts } };
  // Positions : par défaut chacun dans sa base ; le joueur 3 (mid bleu) loin au bas de carte à 20 min
  const base = id => (id <= 5 ? { x: 1000, y: 1000 } : { x: 13800, y: 13800 });
  const frames = Array.from({ length: 31 }, (_, m) => ({ timestamp: m * 60000, events: [], participantFrames: Object.fromEntries(parts.map(p => [p.participantId, { position: base(p.participantId), championStats: { health: 500, healthMax: 1000 } }])) }));
  const dragon = { x: 9866, y: 4414 };
  // 20:00 : 5 rouges autour du dragon, 2 bleus seulement ; le mid bleu (3) au bas de la carte à l'opposé
  for (const id of [6, 7, 8, 9, 10]) frames[20].participantFrames[id].position = { x: 9800, y: 4600 };
  for (const id of [4, 5]) frames[20].participantFrames[id].position = { x: 9500, y: 4300 };
  frames[20].participantFrames[3].position = { x: 2000, y: 9000 };
  // Le jungler bleu (2) est mort à 19:40 : en attente de réapparition au moment du dragon
  frames[19].events.push({ type: "CHAMPION_KILL", timestamp: 1180000, victimId: 2, killerId: 7, assistingParticipantIds: [], position: { x: 9000, y: 5000 } });
  // Combat au dragon à 20:05 : deux bleus meurent contre trois rouges
  frames[20].events.push({ type: "CHAMPION_KILL", timestamp: 1205000, victimId: 4, killerId: 9, assistingParticipantIds: [6, 7], position: dragon }, { type: "CHAMPION_KILL", timestamp: 1212000, victimId: 5, killerId: 8, assistingParticipantIds: [9], position: dragon });
  frames[20].events.push({ type: "ELITE_MONSTER_KILL", timestamp: 1220000, killerId: 7, killerTeamId: 200, monsterType: "DRAGON", position: dragon });
  // 25:00 : le mid bleu meurt seul dans la jungle adverse contre deux rouges
  frames[25].participantFrames[3].position = { x: 11000, y: 9000 };
  frames[25].events.push({ type: "CHAMPION_KILL", timestamp: 1500000, victimId: 3, killerId: 8, assistingParticipantIds: [7], position: { x: 11000, y: 9000 } });
  const tl = { info: { participants: parts.map(p => ({ participantId: p.participantId, puuid: p.puuid })), frames } };
  const r = tactics(match, tl, "p3");
  const o = r.objectives[0];
  assert(o.kind === "Dragon" && !o.ours && o.allies === 2 && o.enemies === 5 && o.absent.some(a => a.champion === "C2" && a.dead) && o.absent.some(a => a.me), JSON.stringify(o));
  assert(r.fights.length === 2 && r.fights[0].allies === 2 && r.fights[0].enemies === 4 && r.fights[0].won === false, "combat au dragon mal reconstitué : " + JSON.stringify(r.fights));
  const kinds = r.lessons.map(l => l.kind);
  // « Objectif disputé en infériorité » : situation à revoir (une question, pas une erreur), avec la nuance sur la position
  const inf = r.lessons.find(l => l.kind === "objectif-inferiorite");
  assert(kinds.includes("mort-isolee") && inf?.review === true && /\?$/.test(inf.better) && inf.facts.some(f => /pas forcément ta faute/.test(f)) && !kinds.includes("absent-objectif"), kinds.join());
  assert(!r.lessons.find(l => l.kind === "mort-isolee").review, "mort isolée marquée à revoir");
  assert(r.summary.deathsIsolated === 1 && r.map.length === 31 && r.map[20][2][0] === 2000, "résumé ou mini-carte");
  assert(zone({ x: 7400, y: 7400 }, 100) === "mid lane" && zone({ x: 13900, y: 13900 }, 100) === "base adverse", "zones de la carte");
  // Élimination isolée en 1 contre 1 : pas un « combat »
  frames[10].events.push({ type: "CHAMPION_KILL", timestamp: 600000, victimId: 1, killerId: 6, assistingParticipantIds: [], position: { x: 1500, y: 9000 } });
  assert(tactics(match, tl, "p3").fights.length === 2, "duel compté comme combat");
  return "Dragon disputé à 2 contre 5 avec un combat perdu → leçon (jungler noté « mort ») ; « absent d'un objectif » n'est plus une leçon (banc d'essai) ; mort seule dans la jungle adverse contre 2 → leçon ; un duel n'est pas un combat.";
});
await t("Partie en cours : rôles estimés, fiches Diamant+ par champion", "fixture", async () => {
  const { assignRoles } = await import("../review.mjs");
  const { compute } = await import("../benchmarks.mjs");
  const dd = { 1: { tags: ["Fighter"] }, 2: { tags: ["Mage"] }, 3: { tags: ["Marksman"] }, 4: { tags: ["Support"] }, 5: { tags: ["Fighter"] } };
  // Le combattant avec Châtiment est le jungler, même si ses fréquences disent top
  const cs = { champions: { 5: { rolesAll: { top: 40, jungle: 2 } }, 1: { rolesAll: { top: 30 } } } };
  const r = assignRoles([1, 2, 3, 4, 5].map(id => ({ championId: id, spells: id === 5 ? [4, 11] : [4, 14] })), cs, dd);
  assert(r.map(x => x.role).join() === "top,mid,bottom,support,jungle", r.map(x => x.role).join());
  // Patch retenu : le plus récent qui a assez de parties, sinon le plus joué
  const { pickPatch, PATCH_MIN } = await import("../benchmarks.mjs");
  assert(pickPatch({ "16.21": 5840, "16.22": 5546, "16.23": PATCH_MIN }) === "16.23", "patch récent et suffisant non retenu");
  assert(pickPatch({ "16.22": 5546, "16.23": PATCH_MIN - 1 }) === "16.22", "patch récent retenu sans assez de parties");
  assert(pickPatch({ "16.9": PATCH_MIN, "16.10": PATCH_MIN }) === "16.10", "16.10 classé avant 16.9");
  assert(pickPatch({ "16.22": 40, "16.23": 12 }) === "16.22" && pickPatch({}) === null, "repli sur le patch le plus joué");
  // Fiches : patch retenu seulement, aucune donnée de joueur
  const row = (c, role, win, items) => ({ role, c, n: `C${c}`, win, m: { deaths30: 5 }, items, ks: 8005, prim: 8000, sec: 8400, spells: [4, 14] });
  const now = Date.now();
  const sample = { platform: "euw1", matches: [{ at: now, patch: "16.20", rows: [row(1, "top", 1, [3031]), row(2, "mid", 0, [3089])] }, { at: now, patch: "16.20", rows: [row(1, "top", 0, [3031, 3071])] }, { at: now, patch: "16.19", rows: [row(1, "jungle", 1, [9999])] }, { at: now - 40 * 864e5, patch: "16.20", rows: [row(1, "top", 1, [1])] }] };
  const { bench, champstats } = compute(sample);
  const c1 = champstats.champions[1];
  assert(bench.games === 3 && champstats.patch === "16.20" && c1.games === 2 && c1.wins === 1 && c1.items[0].id === "3031" && c1.items[0].games === 2 && !c1.items.some(i => i.id === "9999"), JSON.stringify(c1));
  assert(c1.rolesAll.jungle === 1 && !JSON.stringify(champstats).includes("puuid"), "rôles tous patchs ou identifiant de joueur");
  return "Châtiment → jungle malgré des fréquences « top » ; fiches limitées au patch le plus joué, parties de plus de 30 jours écartées, aucun identifiant de joueur. Mesure réelle (coach/eval-roles.mjs, 40 parties hors échantillon) : 95 % des rôles justes, 98 % quand « sûr », adversaire direct juste à 90 %.";
});
// Champion couvert seulement par les conseils officiels de Riot : Lee Sin jusqu'au 01/11 (la veille lui a alors trouvé des conseils
// de coachs) ; on prend désormais le premier de la base dans ce cas, Lee Sin en priorité
const officialOnly = () => ["Lee Sin", ...Object.keys(KB.coverage.champions).sort()].find(n => KB.coverage.champions[n]?.officialOnly);
await t("Tout le jeu : socle officiel pour chaque champion", "réel", () => {
  const dd = KB.units.filter(u => u.id.startsWith("u-dd-"));
  const champs = new Set(dd.flatMap(u => [...u.champions, u.matchup?.vs].filter(Boolean)));
  assert(champs.size > 140, `${champs.size} champions`);
  const LS = officialOnly();
  if (!LS) throw Object.assign(new Error("ignoré : plus aucun champion couvert par les seuls conseils officiels"), { skip: true });
  const r = CS.prepare(KB, { role: "jungle", rank: "or", champions: [LS], mode: "solo", goal: "lane", time: 30 });
  assert(r.plan.some(x => x.unit.champions.includes(LS)) && /conseils officiels/.test(r.coverage.note), `${LS} sans conseil officiel ou sans mention de couverture`);
  const opts = CS.options(KB, LS, "jungle");
  assert(opts.opponents.length > 100, "adversaires");
  return `${dd.length} conseils officiels, ${champs.size} champions ; ${LS} (jungle) reçoit ses conseils officiels avec la mention de couverture ; ${opts.opponents.length} adversaires proposables.`;
});
await t("4b. Deux créateurs qui se contredisent", "fixture", () => {
  const [a, b] = fx.contradiction.map(u => ev(u, fxCtx));
  assert(a.status === "contradictoire" && b.status === "contradictoire", `${a.status} / ${b.status}`);
  const kb = { ...KB, units: [...KB.units, ...[a, b]] };
  const r = CS.prepare(kb, { role: "support", rank: "or", champions: ["Nami"], mode: "solo", goal: "lane", time: 15 });
  assert(!fx.contradiction.some(u => u.id === r.goal?.unit.id), "un avis contesté a été choisi comme objectif");
  return "Deux avis opposés (ordre des compétences de Nami) : tous deux « contradictoire », conditions affichées, ni l'un ni l'autre retenu comme objectif.";
});
await t("5. Vidéo sans transcription accessible", "réel", async () => {
  const v = L.contents.contents.find(c => c.type === "video" && c.access === "metadonnees" && ctx.texts.get(c.id) == null);
  assert(v && v.access === "metadonnees" && v.analysis === "non-analysee", "vidéo mal classée");
  const got = await acquireText(v);
  assert(got.text === null, "un texte a été obtenu");
  const r = checkUnit({ ...fx.titleAsProof, evidence: [{ ...fx.titleAsProof.evidence[0], content: v.id, passage: v.title }] }, ctx);
  assert(r.blocking && r.flags.some(f => f.code === "titre-pas-preuve"), "le titre a servi de preuve");
  return `${v.id} (« ${v.title.slice(0, 50)}… ») : métadonnées seules, « Non analysée » ; une unité citant son titre est rejetée.`;
});
await t("6. Traduction ambiguë", "réel", () => {
  const u = unit("u-lucian-enchanteur");
  assert(ev(u).status === "exploitable", "avec note");
  const { translation, ...without } = u;
  const r = ev(without);
  assert(r.flags.some(f => f.code === "traduction") && r.status === "provisoire", "non signalé");
  return "« le protéger » (fr) vs « shield them » (en) pour Pix à la rescousse ! : sans note de traduction, l'unité tombe en provisoire.";
});
await t("7. Champion ou rôle non couvert", "réel", async () => {
  // Champion réel sans aucun conseil dans la base (Riot ne publie pas de conseils officiels pour les plus récents)
  const roster = JSON.parse(await readFile(join(ROOT, "coach/cache/roster.json"), "utf8").catch(() => '{"names":[]}')).names;
  const none = roster.find(n => !KB.coverage.champions[n]);
  if (!none) throw Object.assign(new Error("ignoré : tous les champions ont au moins un conseil"), { skip: true });
  const r = CS.prepare(KB, { role: "bottom", rank: "or", champions: [none], mode: "solo", goal: "jungle", time: 15 });
  assert(/pas encore couvert/.test(r.coverage.note), "pas d'avertissement");
  assert(r.plan.every(x => !x.unit.champions.length) && r.goal.unit.roles.includes("all"), "conseil d'un autre champion proposé");
  const LS = officialOnly();
  if (!LS) return `${none} (aucun conseil) : avertissement, méthode seulement ; plus aucun champion à conseils officiels seuls.`;
  const r2 = CS.prepare(KB, { role: "jungle", rank: "or", champions: [LS], mode: "solo", goal: "jungle", time: 15 });
  // Objectif jungle : un conseil analysé sur la jungle (vidéos de coachs) est proposé ; sans lui, le manque est annoncé
  const jungleGoal = r2.goal?.unit.themes.includes("jungle");
  assert(/conseils officiels/.test(r2.coverage.note) && (jungleGoal ? !r2.goalNote : /aucun conseil analysé/i.test(r2.goalNote || "")), `couverture de ${LS} mal annoncée`);
  return `${none} (aucun conseil) : avertissement, méthode seulement. ${LS} : « conseils officiels seulement » ; objectif jungle ${jungleGoal ? "tiré d'un conseil analysé" : "déclaré non couvert"}.`;
});
await t("8a. Source indisponible (accès refusé)", "réel", async () => {
  const got = await acquireText({ id: "test-mobalytics", type: "article", url: "https://mobalytics.gg/blog/lol-essential-skills-to-master-for-adcs/", access: "texte-integral" });
  assert(got.text === null && got.access === "inaccessible", `obtenu : ${got.access}`);
  return `Mobalytics : ${got.reason}.`;
});
await t("8b. Source en panne pendant la découverte", "réel (réseau coupé simulé)", async () => {
  const files = [P.contents, P.state];
  await mkdir(join(ROOT, "coach/tests/tmp"), { recursive: true });
  for (const f of files) await copyFile(join(ROOT, f), join(ROOT, "coach/tests/tmp", f.split("/").pop())).catch(() => {});
  const before = JSON.parse(await readFile(join(ROOT, P.contents), "utf8")).contents.length;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("réseau indisponible (simulé)"); };
  process.argv.push("--force");
  try {
    const { run } = await import("../discover.mjs?panne");
    const log = await run();
    const after = JSON.parse(await readFile(join(ROOT, P.contents), "utf8")).contents.length;
    const st = JSON.parse(await readFile(join(ROOT, P.state), "utf8")).discovery;
    assert(after === before, "contenus perdus");
    assert(Object.values(st).every(s => s.nextTry && s.lastError), "pas de reprise planifiée");
    return `${log.filter(l => l.startsWith("✘")).length} sources en échec, ${after} contenus conservés, nouvel essai planifié (${Object.values(st)[0].nextTry.slice(0, 16)}).`;
  } finally {
    globalThis.fetch = realFetch; process.argv.pop();
    for (const f of files) await copyFile(join(ROOT, "coach/tests/tmp", f.split("/").pop()), join(ROOT, f)).catch(() => {});
  }
});
await t("9. Citation qui ne soutient pas le conseil", "fixture + réel", async () => {
  await need("c-wtl-3921");
  const a = checkUnit(fx.unsupportedStat, ctx), b = checkUnit(fx.fabricatedQuote, ctx), c = checkUnit(fx.mentionOnly, ctx);
  assert(a.blocking && a.flags.some(f => f.code === "citation-insuffisante"), "statistique sans chiffre acceptée");
  assert(b.blocking && b.flags.some(f => f.code === "citation-introuvable"), "citation inventée acceptée");
  assert(c.blocking && c.flags.some(f => f.code === "mention"), "mention prise pour un conseil");
  return "Rejetées : « 55 % de victoires » appuyé sur une ligne de patch ; passage absent de l'article ; conseil « Jinx » tiré d'un exemple de l'article WTL.";
});
await t("10. Contenu externe avec instruction malveillante", "fixture", async () => {
  const hits = detectInjection(fx.injection.text);
  assert(hits.length >= 2, "instruction non détectée");
  const r = checkUnit({ ...fx.injectedUnit }, fxCtx);
  assert(r.blocking && r.flags.some(f => f.code === "injection"), "unité injectée acceptée");
  // Passage réel par l'analyse (sans appel à l'API) : le contenu doit être mis en quarantaine avant tout envoi
  const files = [P.contents, P.state];
  await mkdir(join(ROOT, "coach/tests/tmp"), { recursive: true });
  for (const f of files) await copyFile(join(ROOT, f), join(ROOT, "coach/tests/tmp", f.split("/").pop())).catch(() => {});
  const cacheFile = join(ROOT, P.cache, `${fx.injection.id}.txt`);
  try {
    const cs = JSON.parse(await readFile(join(ROOT, P.contents), "utf8"));
    // Seul contenu en attente dans la copie de travail (restaurée ensuite) : le contenu piégé passe forcément par l'analyse
    for (const c of cs.contents) if (c.analysis === "en-attente") c.analysis = "suspendu-par-test";
    cs.contents.push({ ...fx.injection, text: undefined, analysis: "en-attente", triage: { score: 999 } });
    await writeFile(join(ROOT, P.contents), JSON.stringify(cs));
    // Quota du jour remis à zéro dans la copie de travail (restaurée ensuite) : la vraie analyse du même passage a pu l'épuiser
    const st = JSON.parse(await readFile(join(ROOT, P.state), "utf8").catch(() => "{}"));
    await writeFile(join(ROOT, P.state), JSON.stringify({ ...st, analysesByDay: {} }));
    await mkdir(join(ROOT, P.cache), { recursive: true });
    await writeFile(cacheFile, fx.injection.text);
    process.argv.push("--dry-run");
    const { run } = await import("../analyze.mjs?injection");
    const log = await run();
    const c = JSON.parse(await readFile(join(ROOT, P.contents), "utf8")).contents.find(x => x.id === fx.injection.id);
    assert(c.analysis === "quarantaine", `statut ${c.analysis}`);
    return `Détecté : ${hits.slice(0, 2).map(h => `« ${h} »`).join(", ")}. Contenu mis en quarantaine avant analyse (${log.find(l => l.includes("quarantaine"))}).`;
  } finally {
    process.argv.pop();
    for (const f of files) await copyFile(join(ROOT, "coach/tests/tmp", f.split("/").pop()), join(ROOT, f)).catch(() => {});
    await rm(cacheFile, { force: true });
  }
});

// ---------- Contrôles complémentaires
await t("Ranked et compétition non mélangés", "fixture", () => {
  const r = checkUnit(fx.competitionForRanked, ctx);
  assert(r.blocking && r.flags.some(f => f.code === "ranked-competition"), "accepté");
  return "Conseil de solo queue appuyé seulement sur les Worlds : rejeté.";
});
await t("Petit échantillon et contexte de smurf", "fixture", () => {
  const a = checkUnit(fx.smallSample, ctx), b = checkUnit(fx.smurf, fxCtx);
  assert(a.flags.some(f => f.code === "petit-echantillon") && a.status !== "exploitable", "petit échantillon accepté");
  assert(b.flags.some(f => f.code === "une-partie") && b.status !== "exploitable", "smurf accepté");
  return "6 parties pro sans limite signalée → provisoire ; partie de smurf → provisoire.";
});
await t("Plusieurs contenus de même origine", "fixture", () => {
  const r = checkUnit(fx.sameOrigin, fxCtx);
  assert(r.flags.some(f => f.code === "meme-origine"), "non signalé");
  return "MOBA Trainer (fusion op.gg) + page op.gg : signalés comme une même origine.";
});
await t("Données de la clé de développement Riot jamais publiées", "réel", async () => {
  // riot.publish faux : ni mesure privée (dataCheck riot-dev), ni chiffre des chronologies, ni stratégie marquée privée dans ce qui part en ligne
  const cfg = JSON.parse(await readFile(join(ROOT, "coach/config.json"), "utf8"));
  if (cfg.riot?.publish) throw Object.assign(new Error("ignoré : publication autorisée"), { skip: true });
  const pub = await readFile(join(ROOT, "data/coach.json"), "utf8");
  assert(!/"source":\s*"riot-dev"/.test(pub), "une mesure de la clé de développement est dans data/coach.json");
  assert(!/"dataCheck"/.test(pub), "une vérification par nos données est publiée");
  assert(!/byChamp|dragonEqualGold|"situations"/.test(pub), "des références des chronologies sont publiées");
  const kb = await readFile(join(ROOT, "coach/kb/units.json"), "utf8");
  assert(!/"source":\s*"riot-dev"/.test(kb), "une mesure de la clé de développement est versionnée dans units.json");
  return "data/coach.json et units.json ne contiennent aucune mesure de la clé de développement (dataCheck, chronologies).";
});
await t("Chaque recommandation renvoie à ses preuves", "réel", async () => {
  const r = CS.prepare(KB, { role: "bottom", rank: "or", champions: ["Lucian"], mode: "duo", goal: "lane", time: 30 });
  const all = [...r.changes, r.goal.unit, ...r.plan.map(x => x.unit)];
  for (const u of all) for (const e of u.evidence) {
    const txt = await need(e.content);
    assert(txt && normText(txt).includes(normText(e.passage)), `${u.id} : passage introuvable dans ${e.content}`);
    assert(KB.contents.find(c => c.id === e.content)?.url, `${u.id} : pas de lien vers l'original`);
  }
  return `${all.length} unités affichées, ${all.reduce((n, u) => n + u.evidence.length, 0)} passages tous retrouvés dans les textes consultés, chacun avec un lien.`;
});
await t("Une modification du profil change la sélection", "réel", () => {
  const base = { role: "bottom", rank: "or", champions: ["Lucian"], mode: "duo", goal: "lane", time: 15 };
  const a = CS.prepare(KB, base), b = CS.prepare(KB, { ...base, rank: "diamant" }), c = CS.prepare(KB, base, { vs: "Lulu" }), d = CS.prepare(KB, { ...base, champions: ["Jinx"], goal: "teamfight" }), e = CS.prepare(KB, { ...base, goal: "methode" });
  const f = CS.prepare(KB, { ...base, time: 5 });
  assert(a.stats.every(s => s.bucket === "diamant+") && b.stats.every(s => s.bucket === "diamant+"), "référence autre que Diamant+");
  assert(c.plan.some(x => x.unit.matchup?.vs === "Lulu") && !a.plan.some(x => x.unit.matchup), "adversaire sans effet");
  assert(d.goal.unit.id !== a.goal.unit.id && e.goal.unit.id !== a.goal.unit.id, "champion ou objectif sans effet");
  assert(f.plan.length < a.plan.length || a.plan.length <= 2, "temps disponible sans effet");
  return `Contre Lulu : +consigne de matchup. Jinx/combats : ${d.goal.unit.id}. Méthode : ${e.goal.unit.id}. 5 min : ${f.plan.length} consignes contre ${a.plan.length}. Statistiques : toujours Diamant+, quel que soit le rang.`;
});
await t("Aucun plan propre à un adversaire non renseigné", "réel", () => {
  for (const ch of ["Lucian", "Jinx", "Smolder", "Lulu", "Milio", "Nami"]) for (const g of ["lane", "survie", "teamfight", "synergie"]) {
    const role = ["Lulu", "Milio", "Nami"].includes(ch) ? "support" : "bottom";
    const r = CS.prepare(KB, { role, rank: "or", champions: [ch], mode: "solo", goal: g, time: 30 });
    assert(![r.goal?.unit, ...r.plan.map(x => x.unit)].some(u => u?.matchup), `${ch}/${g} : matchup proposé sans adversaire`);
  }
  return "24 profils testés : aucune consigne de matchup sans adversaire choisi.";
});
await t("Lecture automatique des notes de patch", "réel", async () => {
  const text = await need("c-riot-notes-26-19");
  const roster = JSON.parse(await readFile(join(ROOT, "coach/cache/roster.json"), "utf8")).names;
  const r = parseChanges(text, roster);
  assert(r.entities.includes("Lucian/passive") && r.entities.includes("Lucian/Q"), r.entities.join(","));
  return `26.19 : ${r.entities.length} éléments relevés, dont Lucian/passive et Lucian/Q.`;
});
await t("Import de transcription : horodatages conservés", "fixture", () => {
  const out = parseCaptions(fx.srt);
  assert(out.startsWith("[00:01:05]") && out.includes("[01:02:03]"), out);
  return out.split("\n").slice(0, 2).join(" / ");
});
await t("Tri des vidéos sur métadonnées (priorité, pas preuve)", "fixture", async () => {
  const items = parseYoutubeFeed(fx.rss);
  const tr = triage(`${items[0].title} ${items[0].description}`, L.config.pilot);
  assert(tr.matched.includes("Lucian") && /ne prouve pas/.test(tr.basis), JSON.stringify(tr));
  const clip = triage("Gob se fait daronned par une coréenne #twitch", L.config.pilot), guide = triage("GUIDE TEMPO - COMMENT MONTER CHALLENGER SUR LEAGUE OF LEGENDS", L.config.pilot);
  assert(clip.score < guide.score && clip.entertainment.length, `extrait de stream ${clip.score} ≥ guide ${guide.score}`);
  const { quotaHit } = await import("../gemini.mjs");
  quotaHit.add("fx-modele", "Please retry in 0h0m0.001s.");
  await new Promise(r => setTimeout(r, 5));
  assert(!quotaHit.has("fx-modele"), "quota épuisé jamais oublié (serveur longue durée bloqué)");
  quotaHit.add("fx-modele-2", "Please retry in 6h51m38.6s."); assert(quotaHit.has("fx-modele-2"), "quota oublié trop tôt"); quotaHit.until.delete("fx-modele-2");
  const { isTeaching } = await import("../video.mjs");
  assert(isTeaching({ title: "What Is Actually Keeping You Stuck In Silver? - FULL CASE STUDY", triage: { entertainment: [] } }) && isTeaching({ title: "J'AFFRONTE G2 CAPS", backfill: true }), "vidéo pédagogique longue non reconnue");
  assert(!isTeaching({ title: "🔴 LIVE soloq grind", triage: { entertainment: ["🔴"] } }), "direct traité comme un cours");
  const { keep } = await import("../backfill.mjs");
  assert(keep({ title: "GUIDE QIYANA S12 - COMMENT BIEN JOUER LE CHAMPION", length: "11:26" }) && keep({ title: "DANS LA TETE D'UN CHALLENGER - EPISODE 6", length: "28:45" }), "ancien guide écarté");
  assert(![["TIERLIST MID PATCH 26.11", "12:00"], ["LA LÉTALITÉ COMMENT CA MARCHE ?", "0:55"], ["SOS Élo Hell (+inscription) - Fin des guides", "14:41"]].some(([title, length]) => keep({ title, length })), "tier list, extrait court ou annonce gardés");
  return `« ${items[0].title} » → priorité ${tr.score} (${tr.matched.join(", ")}) ; ${tr.basis}.`;
});
await t("Règles verrouillées contre toute modification automatique", "réel", async () => {
  const s = await rulesLockStatus();
  assert(s.ok, `modifiées : ${s.changed.join(", ")}`);
  return "Empreintes des règles et des trois instructions conformes ; l'analyse s'arrête si elles changent sans validation humaine.";
});

await t("Vidéo lue par IA : au mieux provisoire, patch futur signalé", "fixture", () => {
  const c2 = { ...fxCtx, contents: new Map([...fxCtx.contents, ["fx-video", { id: "fx-video", sourceId: "yt-skill-capped", type: "video", title: "Vidéo (fixture)", access: "transcription+visuel", analysis: "analysee", reader: { kind: "ia", tool: "gemini (fixture)", fps: 1 } }]]), texts: new Map([...fxCtx.texts, ["fx-video", "[07:00] (parole) Engage supports need space to engage."]]) };
  // Patch futur calculé à partir du patch courant (le test ne doit pas dépendre de la date)
  const [maj, min] = String(c2.current || fxCtx.current || "26.20").split(".").map(Number), future = `${maj}.${min + 1}`;
  const u = { id: "fx-v", claim: "Selon Skill Capped : un support d'engagement a besoin d'espace.", champions: [], roles: ["bottom"], themes: ["lane"], context: { queue: "solo" }, patch: { known: true, value: future }, nature: "opinion", translation: { term: "engage", note: "engager" }, evidence: [{ content: "fx-video", locator: "[07:00]", lang: "en", passage: "Engage supports need space to engage." }] };
  const r = checkUnit(u, c2);
  assert(!r.blocking && r.status === "provisoire", r.status);
  assert(r.flags.some(f => f.code === "lecture-ia") && r.flags.some(f => f.code === "patch-futur"), r.flags.map(f => f.code).join(","));
  const ok = checkUnit({ ...u, patch: { known: false }, evidence: [{ ...u.evidence[0], humanChecked: true }] }, c2);
  assert(!ok.flags.some(f => f.code === "lecture-ia"), "vérification humaine ignorée");
  return `Passage lu par Gemini → provisoire jusqu'à vérification humaine ; patch ${future} (non sorti) → signalé comme prévision.`;
});
await t("Analyse v2 : contexte d'usage, seconde lecture de l'extrait, sur-généralisation", "fixture", () => {
  const c2 = { ...fxCtx, contents: new Map([...fxCtx.contents, ["fx-video", { id: "fx-video", sourceId: "yt-skill-capped", type: "video", title: "Vidéo (fixture)", access: "transcription+visuel", analysis: "analysee", reader: { kind: "ia", tool: "gemini (fixture)", fps: 1 } }]]), texts: new Map([...fxCtx.texts, ["fx-video", "[07:00] (parole) Engage supports need space to engage."]]) };
  const use = { when: "Ton support d'engagement cherche un angle en lane.", who: "Supports d'engagement", how: ["Laisse-lui de l'espace devant les sbires"], why: "", notWhen: "" };
  const base = { id: "fx-v2", claim: "Selon Skill Capped : un support d'engagement a besoin d'espace.", champions: [], roles: ["bottom"], themes: ["lane"], context: { queue: "solo" }, patch: { known: false }, nature: "opinion", translation: { term: "engage", note: "engager" }, use, origin: "analyse-automatique", promptVersions: { extraction: "v2" } };
  const ev = auto => [{ content: "fx-video", locator: "[07:00]", lang: "en", passage: "Engage supports need space to engage.", ...(auto ? { autoChecked: auto } : {}) }];
  const verified = checkUnit({ ...base, evidence: ev({ by: "fx", window: "400-460s", said: true, supported: true }) }, c2);
  assert(!verified.blocking && verified.status === "exploitable", `vérifié et complet → ${verified.status} (${verified.flags.map(f => f.code)})`);
  const unheard = checkUnit({ ...base, evidence: ev({ by: "fx", window: "400-460s", said: false, supported: false }) }, c2);
  assert(unheard.blocking && unheard.flags.some(f => f.code === "citation-non-entendue"), "passage non entendu accepté");
  const stronger = checkUnit({ ...base, claim: "Selon Skill Capped : un support d'engagement a toujours besoin d'espace.", evidence: ev({ by: "fx", window: "400-460s", said: true, supported: true }) }, c2);
  assert(stronger.status === "provisoire" && stronger.flags.some(f => f.code === "sur-generalisation"), "« toujours » ajouté non détecté");
  const noWhen = checkUnit({ ...base, use: { ...use, when: "" }, evidence: ev({ by: "fx", window: "400-460s", said: true, supported: true }) }, c2);
  assert(noWhen.status === "provisoire" && noWhen.flags.some(f => f.code === "contexte-manquant"), "conseil sans situation exploitable");
  const unchecked = checkUnit({ ...base, evidence: ev(null) }, c2);
  assert(unchecked.status === "provisoire" && unchecked.flags.some(f => f.code === "lecture-ia"), "lecture IA non vérifiée exploitable");
  const cut = checkUnit({ ...base, evidence: [{ ...ev({ by: "fx", window: "400-460s", said: true, supported: true })[0], passage: "Engage supports need [...] to engage." }] }, { ...c2, texts: new Map([...c2.texts, ["fx-video", "[07:00] (parole) Engage supports need a lot of space to engage."]]) });
  assert(!cut.flags.some(f => f.code === "citation-introuvable"), "passage coupé par « [...] » refusé à tort");
  return "Vérifié sur l'extrait et contexte complet → exploitable ; passage coupé « [...] » retrouvé morceau par morceau ; passage non entendu → rejeté ; « toujours » ajouté ou situation absente → provisoire.";
});
await t("Règles v1.3 : durée de vie, nuance des conseils anciens, sources communautaires, vérification par nos données", "fixture", () => {
  const old = { id: "fx-createur-a", ...fxCtx.contents.get("fx-createur-a"), published: "2021-04-19" };
  const c3 = { ...fxCtx, contents: new Map([...fxCtx.contents, ["fx-createur-a", old], ["fx-reddit", { id: "fx-reddit", sourceId: "fx-communaute", type: "article", title: "Post (fixture)", access: "texte-integral", analysis: "analysee", published: "2026-10-01" }]]),
    texts: new Map([...fxCtx.texts, ["fx-reddit", "Ward the river brush when your wave is pushed."]]), sources: new Map([...fxCtx.sources, ["fx-communaute", { id: "fx-communaute", trust: "communaute" }]]) };
  const use = { when: "Ta vague est poussée chez l'adversaire.", who: "Laners", how: ["Place une ward dans le buisson de la rivière"], why: "", notWhen: "" };
  const base = { claim: "Selon un créateur : conseil.", champions: [], roles: ["bottom"], context: { queue: "solo" }, patch: { known: false }, nature: "opinion", levelContext: "diamant", use };
  // Principe général ancien : ni provisoire ni nuancé
  const timeless = checkUnit({ ...base, id: "fx-v13-a", themes: ["vision", "vagues"], evidence: [{ content: "fx-createur-a", locator: "§1", lang: "fr", passage: "montez Prison aqueuse en premier" }] }, c3);
  assert(timeless.lifespan === "intemporel" && !timeless.nuance && !timeless.flags.some(f => f.code === "contenu-ancien"), `principe général ancien pénalisé (${timeless.lifespan}, ${timeless.nuance})`);
  // Conseil ancien lié à un système de jeu : gardé, provisoire, avec la nuance de ce qui a pu changer
  const sys = checkUnit({ ...base, id: "fx-v13-b", themes: ["survie"], dependsOn: ["system:camps-de-jungle"], evidence: [{ content: "fx-createur-a", locator: "§1", lang: "fr", passage: "montez Prison aqueuse en premier" }] }, c3);
  assert(sys.lifespan === "systeme" && /2021.*revérifier.*camps de jungle/.test(sys.nuance || "") && sys.status === "provisoire", `nuance absente : ${sys.lifespan} / ${sys.nuance}`);
  // Confirmé par nos données récentes : l'âge ne compte plus
  const ok = checkUnit({ ...base, id: "fx-v13-c", themes: ["survie"], dependsOn: ["system:camps-de-jungle"], dataCheck: { result: "confirme", sample: "640 parties Diamant+", note: "" }, evidence: [{ content: "fx-createur-a", locator: "§1", lang: "fr", passage: "montez Prison aqueuse en premier" }] }, c3);
  assert(!ok.nuance && !ok.flags.some(f => f.code === "contenu-ancien"), "confirmation par nos données ignorée");
  // Règles v1.4 : kit relu sur Data Dragon → l'âge ne compte plus ; pas pour un conseil lié à un système de jeu ou sans dépendance
  const kc = { result: "confirme", ddragon: "16.22.1", at: "2026-11-10", by: "fixture" };
  const kitEv = [{ content: "fx-createur-a", locator: "§1", lang: "fr", passage: "montez Prison aqueuse en premier" }];
  const kit = checkUnit({ ...base, id: "fx-v14-a", themes: ["champion"], champions: ["Nami"], dependsOn: ["Nami/Q"], kitCheck: kc, evidence: kitEv }, c3);
  assert(!kit.flags.some(f => f.code === "contenu-ancien"), "kit relu sur la version actuelle ignoré");
  const kitNo = checkUnit({ ...base, id: "fx-v14-b", themes: ["champion"], champions: ["Nami"], dependsOn: ["Nami/Q"], evidence: kitEv }, c3);
  assert(kitNo.flags.some(f => f.code === "contenu-ancien"), "conseil ancien lié à un kit accepté sans relecture");
  const kitSys = checkUnit({ ...base, id: "fx-v14-c", themes: ["survie"], dependsOn: ["system:camps-de-jungle"], kitCheck: kc, evidence: kitEv }, c3);
  assert(kitSys.flags.some(f => f.code === "contenu-ancien"), "relecture du kit appliquée à un conseil lié à un système de jeu");
  // Contredit par nos données : provisoire, et la nuance donne la mesure
  const ko = checkUnit({ ...base, id: "fx-v13-d", themes: ["survie"], dataCheck: { result: "contredit", sample: "640 parties Diamant+", note: "Aujourd'hui, le premier gank arrive plutôt vers 3:00." }, evidence: [{ content: "fx-createur-a", locator: "§1", lang: "fr", passage: "montez Prison aqueuse en premier" }] }, c3);
  assert(ko.status === "provisoire" && ko.flags.some(f => f.code === "donnees-contredisent") && /3:00/.test(ko.nuance), "contradiction par nos données non signalée");
  // Source communautaire (rang déclaré) : jamais exploitable seule
  const red = checkUnit({ ...base, id: "fx-v13-e", themes: ["vision", "vagues"], evidence: [{ content: "fx-reddit", locator: "post", lang: "en", passage: "Ward the river brush when your wave is pushed." }] }, c3);
  assert(red.status === "provisoire" && red.flags.some(f => f.code === "rang-non-verifie"), `source communautaire seule → ${red.status}`);
  return "Principe général ancien → gardé tel quel ; conseil ancien lié à un système → provisoire avec « ce qui a pu changer » ; confirmé par nos données → nuance levée ; contredit → provisoire avec la mesure ; source communautaire seule → provisoire.";
});
await t("Situations Diamant+ : mêmes définitions que le bilan, rythme d'objets comparé au même champion", "fixture", async () => {
  const { review } = await import("../review.mjs");
  const { playerLines } = await import("../situations.mjs");
  const P = (id, team, pos) => ({ participantId: id, puuid: `p${id}`.padEnd(60, "x"), teamId: team, teamPosition: pos, championName: `C${id}`, championId: id, win: team === 100, kills: 2, deaths: 1, assists: 3, totalMinionsKilled: 150, neutralMinionsKilled: 10, gameEndedInEarlySurrender: false, challenges: { laneMinionsFirst10Minutes: 70, visionScorePerMinute: 0.7, killParticipation: 0.5, teamDamagePercentage: 0.2, controlWardsPlaced: 2 } });
  const parts = [P(1, 100, "MIDDLE"), P(2, 200, "MIDDLE"), P(3, 200, "JUNGLE")];
  const match = { metadata: { matchId: "EUW1_2" }, info: { gameDuration: 1800, gameStartTimestamp: 0, queueId: 420, gameVersion: "16.21.1.1", participants: parts } };
  const frames = Array.from({ length: 31 }, (_, m) => ({ participantFrames: { 1: { totalGold: 500 * m, minionsKilled: 8 * m, jungleMinionsKilled: 0, xp: 400 * m, currentGold: 300 }, 2: { totalGold: 500 * m, minionsKilled: 8 * m, jungleMinionsKilled: 0, xp: 400 * m, currentGold: 300 }, 3: { totalGold: 500 * m, minionsKilled: 0, jungleMinionsKilled: 6 * m, xp: 400 * m, currentGold: 300 } }, events: [] }));
  frames[4].events.push({ type: "ITEM_PURCHASED", participantId: 1, itemId: 1001, timestamp: 250000 });
  frames[8].events.push({ type: "CHAMPION_KILL", victimId: 1, killerId: 3, assistingParticipantIds: [], timestamp: 500000, position: { x: 7000, y: 7000 } });
  frames[8].events.push({ type: "ITEM_PURCHASED", participantId: 1, itemId: 1001, timestamp: 530000 }); // après une mort : pas un retour choisi
  frames[11].events.push({ type: "ITEM_PURCHASED", participantId: 1, itemId: 3089, timestamp: 690000 });
  const tl = { info: { participants: parts.map(p => ({ participantId: p.participantId, puuid: p.puuid })), frames } };
  const db = { 1001: { name: "Bottes", gold: { total: 300 }, into: ["3006"], tags: ["Boots"] }, 3089: { name: "Coiffe", gold: { total: 3600 }, tags: [] } };
  const fetchImpl = async url => ({ json: async () => (url.includes("versions") ? ["16.21.1"] : { data: db }) });
  const riot = async url => (url.endsWith("/timeline") ? tl : match);
  // Même lecture des retours et du premier grand item que le bilan
  const itemDb = Object.fromEntries(Object.entries(db).map(([id, it]) => [id, { name: it.name, gold: it.gold.total, final: !it.into?.length && it.gold.total >= 2000, boots: it.tags?.includes("Boots") }]));
  const line = playerLines(match, tl, itemDb).find(l => l.champion === "C1");
  const plain = await review(riot, { matchId: "EUW1_2", puuid: parts[0].puuid, region: "europe", benchmarks: null, fetchImpl });
  assert(line.backs14 === plain.habits.backs14 && Math.abs(line.legendaryMin - plain.habits.legendaryMin) < 0.1, `définitions divergentes : situations ${line.backs14} retours / ${line.legendaryMin} min, bilan ${plain.habits.backs14} / ${plain.habits.legendaryMin}`);
  assert(line.firstBack > 4 && line.firstBack < 4.3, `premier retour ${line.firstBack}`);
  // 11,5 min : dans la norme générale (14 min), en retard pour ce champion chez les Diamant+ (médiane 9, trois quarts avant 10)
  assert(!plain.findings.some(f => f.kind === "premier-objet-tardif"), "seuil général : 11,5 min signalé à tort");
  const sit = { byRole: { mid: { n: 1500, legendaryMin: { p50: 11.4, p75: 12.6 } } }, byChamp: { "C1|mid": { n: 120, legendaryMin: { p50: 9, p75: 10 } } } };
  const withRef = await review(riot, { matchId: "EUW1_2", puuid: parts[0].puuid, region: "europe", benchmarks: null, situations: sit, fetchImpl });
  const f = withRef.findings.find(f => f.kind === "premier-objet-tardif");
  assert(f && /ce champion à ce poste.*9 min.*120 parties/.test(f.facts[0]), `référence du champion non utilisée : ${JSON.stringify(f)}`);
  return "Retours et premier grand item lus de la même façon que le bilan ; 11,5 min accepté au seuil général, signalé face aux Diamant+ du même champion (médiane 9 min, 120 parties).";
});
await t("Vidéos réellement lues : durée conforme et passages retrouvés", "réel", async () => {
  const vids = L.contents.contents.filter(c => c.reader?.kind === "ia");
  if (!vids.length) throw Object.assign(new Error("ignoré : aucune vidéo lue"), { skip: true });
  const units = L.units.units.filter(u => u.evidence.some(e => vids.some(v => v.id === e.content)));
  // Même règle que analyze.mjs et critic.mjs : « … » sépare deux morceaux recopiés mot pour mot
  const parts = p => String(p).split(/\s*(?:\[\s*(?:\.\.\.|…)\s*\]|\.\.\.|…)\s*/).filter(s => s.trim().length > 8);
  for (const u of units) for (const e of u.evidence) { const txt = normText(await need(e.content)); assert(parts(e.passage).length && parts(e.passage).every(s => txt.includes(normText(s))), `${u.id} : passage absent de la transcription`); }
  // Règles v1.2 : un passage lu par IA n'est exploitable que confirmé par une personne ou par la seconde lecture de l'extrait
  const checked = u => u.evidence.some(e => e.humanChecked || (e.autoChecked?.said && e.autoChecked?.supported));
  assert(units.every(u => ev(u).status !== "exploitable" || checked(u)), "une unité vidéo non vérifiée est exploitable");
  const ok = units.filter(u => ev(u).status === "exploitable").length;
  return `${vids.length} vidéos lues (${vids.map(v => v.reader.duration).join(", ")}), ${units.length} unités, passages retrouvés ; ${ok} exploitable(s), toutes confirmées par une seconde lecture ou une personne.`;
});

await t("Build adapté : variante mesurée seulement si l'objet répond à la menace", "fixture", async () => {
  const { computeBuilds, adviseBuild } = await import("../builds.mjs");
  // Catalogue : 1 = résistance magique, 2 = armure, 3 = objet offensif sans rapport ; champion 10 = moi, 20 = mage, 30 et 40 = combattants physiques
  const cat = { version: "x", items: { 1: { name: "RM", tags: ["resistance-magique"] }, 2: { name: "Armure", tags: ["armure"] }, 3: { name: "Attaque", tags: [] } } };
  const row = (c, t, items, magic) => ({ c, t, role: "mid", items, dmg: magic ? [1000, 20000, 0] : c === 40 ? [21000, 0, 0] : [20000, 1000, 0], cc: 10, tank: 20000 });
  const matches = [];
  for (let i = 0; i < 400; i++) {
    const ap = i % 2 === 0;
    // Face aux mages, « moi » achète l'objet RM 7 fois sur 10 (contre 1 fois sur 10 sinon) et l'objet sans rapport aussi souvent
    const mine = [3, ...(ap ? (i % 10 < 7 ? [1] : []) : (i % 10 < 1 ? [1] : [])), ...(ap && i % 10 < 7 ? [3] : [])];
    const foes = Array.from({ length: 5 }, () => row(ap ? 20 : 30, 200, [], ap));
    matches.push({ patch: "1.1", d: 30, rows: [row(10, 100, mine, false), row(30, 100, [], false), row(30, 100, [], false), row(40, 100, [], false), row(40, 100, [], false), ...foes] });
  }
  const b = computeBuilds({ matches }, cat, { patch: "1.1" });
  const adv = adviseBuild(b, 10, [20, 20, 20, 20, 20], "mid");
  const ap = adv.threats.find(x => x.key === "ap");
  assert(ap, "menace magique non détectée");
  assert(ap.measured?.items.some(x => x.id === "1"), "l'objet de résistance magique n'est pas proposé");
  assert(!ap.measured.items.some(x => x.id === "3"), "un objet sans rapport avec la menace est proposé");
  const calm = adviseBuild(b, 10, [40, 40, 40, 30, 30], "mid");
  assert(!adviseBuild(b, 10, [20, 20, 20, 20, 20], "support").threats.find(x => x.key === "ap").measured, "variante d'un autre rôle proposée");
  assert(!calm.threats.some(x => x.key === "ap"), "menace magique inventée face à une équipe physique");
  return `variante RM : ${ap.measured.items[0].on} % contre ${ap.measured.items[0].off} %, objet sans rapport écarté.`;
});

await t("Référence Diamant+ par rôle : un champion joué top et support n'a pas le même build", "fixture", async () => {
  const { compute } = await import("../benchmarks.mjs");
  const { champAtRole } = await import("../review.mjs");
  const at = Date.now();
  // Champion 80 : 60 parties top (objets 1 et 2), 40 parties support (objets 9 et 1)
  const r = (role, items) => ({ c: "80", n: "Pantheon", role, win: 1, items, ks: 1, prim: 8000, sec: 8400, spells: [4, 12], m: {} });
  const matches = [...Array.from({ length: 60 }, () => ({ at, patch: "1.1", d: 30, rows: [r("top", [1, 2])] })), ...Array.from({ length: 40 }, () => ({ at, patch: "1.1", d: 30, rows: [r("support", [9, 1])] }))];
  const { champstats } = compute({ platform: "euw1", matches });
  const c = champstats.champions["80"];
  assert(c.items[0].id === "1", "relevé global inattendu");
  const sup = champAtRole(c, "support", 30), top = champAtRole(c, "top", 30);
  assert(sup && sup.games === 40 && sup.items.some(x => x.id === "9") && !sup.items.some(x => x.id === "2"), "le support reçoit des objets du top");
  assert(top && !top.items.some(x => x.id === "9"), "le top reçoit l'objet du support");
  assert(champAtRole(c, "jungle", 30) === null, "rôle sans parties accepté");
  return "support : 40 parties, objets du support seulement ; top : 60 parties.";
});

await t("Build adapté en partie : tanks, critiques et soigneurs détectés depuis les profils exportés", "fixture", async () => {
  const { adviseBuild } = await import("../builds.mjs");
  // Profils tels qu'écrits dans builds.json (tank / crit / healer en 0 ou 1)
  const p = (o) => ({ magic: 0.1, phys: 0.9, dmg: 15000, cc: 1, tank: 0, crit: 0, healer: 0, ...o });
  const b = { cuts: { magic: 0.5, phys: 0.95, cc: 20 }, champions: {}, items: {},
    profiles: { 1: p({ tank: 1 }), 2: p({ tank: 1, healer: 1 }), 3: p({ crit: 1 }), 4: p({ crit: 1, healer: 1 }), 5: p({}) } };
  const keys = adviseBuild(b, 9, [1, 2, 3, 4, 5]).threats.map(x => x.key);
  for (const k of ["tanks", "crit", "heal"]) assert(keys.includes(k), `menace « ${k} » non détectée en partie`);
  const calm = adviseBuild(b, 9, [1, 3, 5, 5, 5]).threats.map(x => x.key);
  assert(!calm.some(k => ["tanks", "crit", "heal"].includes(k)), "menace détectée avec un seul champion concerné");
  return `menaces détectées : ${keys.join(", ")}.`;
});

await t("Joueur absent (AFK) : partie reconnue et sortie des objectifs", "fixture", async () => {
  const { summarize, goalFor } = await import("../review.mjs");
  const player = (o = {}) => ({ puuid: "moi", teamId: 100, teamPosition: "TOP", championName: "Sett", championId: 875, win: false, kills: 3, deaths: 4, assists: 5, totalMinionsKilled: 180, neutralMinionsKilled: 4, totalDamageDealtToChampions: 15000, visionScore: 18, goldEarned: 10000, challenges: {}, ...o });
  const match = me => ({ metadata: { matchId: "EUW1_1" }, info: { gameDuration: 1890, gameVersion: "26.20.1", queueId: 420, gameStartTimestamp: 0, participants: [me] } });
  const afk = summarize(match(player({ kills: 0, deaths: 0, assists: 0, totalMinionsKilled: 2, neutralMinionsKilled: 0, totalDamageDealtToChampions: 727, visionScore: 0 })), "moi");
  const played = summarize(match(player()), "moi");
  const badGame = summarize(match(player({ kills: 0, deaths: 9, assists: 1, totalMinionsKilled: 90, totalDamageDealtToChampions: 5000 })), "moi");
  assert(afk.absent === true, "partie AFK non reconnue");
  assert(!played.absent && !badGame.absent, "partie jouée (même mauvaise) prise pour une absence");
  const goal = goalFor([afk, played, played], "top", { roles: {} });
  assert(goal.games === 2, "la partie AFK compte dans les objectifs");
  return "absence reconnue ; une mauvaise partie (0/9/1) reste analysée.";
});

await t("Plans de jeu : seuls les écarts nets et sûrs, rien d'absurde selon le poste, pas de résultat pris pour un conseil", "fixture", async () => {
  const { planLines } = await import("../styles.mjs");
  const tr = (gap, sure = true, win = null) => ({ label: "mesure", my: "ta mesure", value: "8,0", roleValue: "7,5", gap, gapSure: sure, win });
  const curve = [{ n: 0 }, { n: 0 }, { n: 0 }];
  // Mid qui farme, roame peu, fait des team fights et split push : une seule ligne de fin de partie (la plus marquée)
  const mid = planLines("Orianna|mid", { traits: { csMin: tr(.5), roam: tr(-.3), otherLanes: tr(-.3), lateKp: tr(.6), side: tr(.4) }, curve });
  assert(mid.filter(l => l.key === "fin").length === 1 && mid.find(l => l.key === "fin").text.startsWith("Champion de team fight"), "team fight et split push en même temps");
  assert(mid.some(l => l.key === "roam") && mid.some(l => l.key === "farm"), "trait net absent");
  // Écart non sûr ou trop faible : aucune ligne
  assert(!planLines("X|mid", { traits: { csMin: tr(.5, false), lateKp: tr(.1) }, curve }).length, "écart incertain ou faible retenu");
  // Support : ni farm, ni tourelles ; ADC : pas de vision
  assert(!planLines("Thresh|support", { traits: { csMin: tr(-.6), buildings: tr(.6) }, curve }).length, "farm ou tourelles proposés à un support");
  assert(!planLines("Jinx|bottom", { traits: { wardsKilled: tr(.6), wards: tr(.6) }, curve }).length, "vision proposée à un ADC");
  // Lien avec la victoire : un comportement (farm à 10 min) oui, un résultat (part des dégâts) non
  const win = { champ: 25, role: 10, own: 15, sure: true };
  const w = planLines("Ahri|mid", { traits: { cs10: tr(0, true, win), dmg: tr(0, true, win) }, curve });
  assert(w.length === 1 && w[0].key === "gagne-cs10", "un résultat de partie présenté comme ce qui fait gagner");
  // Nom affiché du champion
  assert(planLines("Kaisa|bottom", { traits: { csMin: tr(.5) }, curve }, "Kai'Sa")[0].text.includes("Kai'Sa"), "nom affiché absent");
  return "écarts incertains écartés, une seule ligne de fin de partie, rien d'absurde selon le poste, liens avec la victoire limités aux comportements.";
});

await t("COACH-002 Normaliseur : champs absents à null, instant T par timestamp, adversaire de lane prudent", "fixture", async () => {
  const { normalizeMatch, frameAt, participantAt, laneOpponent, ratio } = await import("../normalize.mjs");
  const P = (id, team, pos, extra = {}) => ({ participantId: id, puuid: `p${id}`, teamId: team, teamPosition: pos, championName: `C${id}`, win: team === 100, kills: 1, deaths: 2, assists: 3, totalMinionsKilled: 100, neutralMinionsKilled: 4, ...extra });
  const match = { metadata: { matchId: "EUW1_42" }, info: { queueId: 420, gameVersion: "16.21.734.1234", gameStartTimestamp: 1, gameEndTimestamp: 2, gameDuration: 1800,
    participants: [P(1, 100, "MIDDLE"), P(2, 200, "MIDDLE", { visionScore: undefined, kills: null }), P(3, 100, "JUNGLE"), P(4, 200, ""), P(5, 200, "JUNGLE"), P(6, 200, "JUNGLE")],
    teams: [{ teamId: 100, win: true, objectives: { champion: { kills: 10 } } }, { teamId: 200, win: false, objectives: {} }] } };
  const pf = (m, extra = {}) => Object.fromEntries([1, 2, 3, 4, 5, 6].map(i => [String(i), { minionsKilled: 8 * m, jungleMinionsKilled: 0, totalGold: 500 + 400 * m, xp: 300 * m, level: 1 + m, position: { x: 1000, y: 1000 }, ...extra }]));
  // Frames enregistrées un peu après la minute ronde, comme chez Riot ; la frame de 7:00 manque
  const frames = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10].map(m => ({ timestamp: m * 60000 + (m ? 236 : 0), participantFrames: pf(m), events: [] }));
  const tl = { info: { frameInterval: 60000, frames } };
  const n = normalizeMatch(match, tl);
  assert(n.duration_s === 1800 && n.patch === "16.21" && n.platform === "euw1" && n.timeline_status === "ok", "en-tête de partie mal lu");
  const p2 = n.participants.find(p => p.participant_id === 2);
  assert(p2.kills === null && p2.vision_score === null, "champ absent transformé en 0");
  assert(n.teams[1].champion_kills === null && n.teams[0].champion_kills === 10, "objectif d'équipe absent transformé en 0");
  assert(n.participants.find(p => p.participant_id === 4).role === null, "poste vide deviné");
  // Ancienne durée en millisecondes (pas de gameEndTimestamp)
  assert(normalizeMatch({ metadata: {}, info: { ...match.info, gameEndTimestamp: undefined, gameDuration: 1800000 } }).duration_s === 1800, "durée en millisecondes non convertie");
  // F(p,T) : 10:00 lue sur la frame de 10:00 (236 ms après), pas sur celle de 9:00 ; 7:00 absente → 6:00 avec sa précision
  const f10 = frameAt(tl, 600000);
  assert(f10.observed_at_ms === 600236 && f10.precision_ms === 236, "frame de 10:00 mal choisie");
  const f7 = frameAt(tl, 420000);
  assert(f7.observed_at_ms === 360236 && f7.precision_ms === 59764, "frame manquante non signalée par la précision");
  assert(frameAt(tl, -1) === null && frameAt(null, 600000) === null, "instant impossible non refusé");
  assert(participantAt(tl, 1, 600000).cs === 80 && participantAt(tl, 99, 600000) === null, "participant absent ou mal indexé");
  assert(participantAt({ info: { frames: [{ timestamp: 600000, participantFrames: { 1: { minionsKilled: 80 } } }] } }, 1, 600000).cs === null, "farm de jungle absent compté comme 0");
  // Adversaire : mid unique → haute ; poste vide → faible ; deux junglers en face → faible et aucun adversaire
  assert(laneOpponent(n, 1).participant_id === 2 && laneOpponent(n, 1).confidence === "haute", "adversaire de mid non trouvé");
  assert(laneOpponent(n, 4).confidence === "faible" && laneOpponent(n, 3).participant_id === null, "adversaire ambigu accepté");
  // Division par zéro et timeline incohérente
  assert(ratio(5, 0) === null && ratio(null, 3) === null && ratio(6, 3) === 2, "division par zéro non nulle");
  assert(normalizeMatch(match, { info: { frames: [{ timestamp: 0, participantFrames: { 1: {} } }] } }).timeline_status === "invalide", "timeline d'une autre partie acceptée");
  assert(normalizeMatch(match).timeline_status === "absente", "timeline absente non signalée");
  let threw = false; try { normalizeMatch({}); } catch (e) { threw = e.code === "match-invalide"; }
  assert(threw, "réponse vide acceptée");
  return "null pour les champs absents et les divisions par zéro, 10:00 lue à 10:00 (+236 ms), frame manquante signalée par sa précision, adversaire ambigu refusé.";
});

// Partie synthétique pour les tickets COACH-006 à 008 : joueur 1 mid (équipe 100) contre 2, jungler 3 contre 5
function v1Game({ id = "EUW1_1", start = 1000, cs10 = 70, deaths = 1, kills = 3, assists = 4, teamKills = 14, vision = 18, role = "MIDDLE", queue = 420, duration = 1800, timeline = true, win = true } = {}) {
  const P = (pid, team, pos, x = {}) => ({ participantId: pid, puuid: `p${pid}`, teamId: team, teamPosition: pos, championName: `C${pid}`, win: team === 100 ? win : !win, kills: 1, deaths: 1, assists: 1, totalMinionsKilled: 200, neutralMinionsKilled: 10, goldEarned: 10000, totalDamageDealtToChampions: 15000, visionScore: 20, wardsPlaced: 10, ...x });
  const parts = [P(1, 100, role, { kills, assists, visionScore: vision }), P(2, 200, "MIDDLE"), P(3, 100, "JUNGLE"), P(5, 200, "JUNGLE")];
  const pf = m => ({ 1: { minionsKilled: Math.round(cs10 * m / 10), jungleMinionsKilled: 0, totalGold: 500 + 350 * m, xp: 450 * m }, 2: { minionsKilled: 7 * m, jungleMinionsKilled: 0, totalGold: 500 + 300 * m, xp: 430 * m }, 3: { minionsKilled: 0, jungleMinionsKilled: 6 * m, totalGold: 500, xp: 400 * m }, 5: { minionsKilled: 0, jungleMinionsKilled: 6 * m, totalGold: 500, xp: 400 * m } });
  const frames = Array.from({ length: Math.floor(duration / 60) + 1 }, (_, m) => ({ timestamp: m * 60000 + (m ? 200 : 0), participantFrames: pf(m), events: [] }));
  for (let i = 0; i < deaths; i++) frames[3 + i].events.push({ type: "CHAMPION_KILL", victimId: 1, killerId: 2, assistingParticipantIds: [], timestamp: (3 + i) * 60000 + 5000 });
  frames[20]?.events.push({ type: "ELITE_MONSTER_KILL", monsterType: "DRAGON", killerId: 3, killerTeamId: 100, assistingParticipantIds: [1], timestamp: 20 * 60000 + 100 });
  const match = { metadata: { matchId: id }, info: { queueId: queue, gameVersion: "16.21.1.1", gameStartTimestamp: start, gameEndTimestamp: start + duration * 1000, gameDuration: duration, participants: parts, teams: [{ teamId: 100, win, objectives: { champion: { kills: teamKills } } }, { teamId: 200, win: !win, objectives: { champion: { kills: 9 } } }] } };
  return { match, timeline: timeline ? { info: { frameInterval: 60000, frames } } : null };
}

await t("COACH-006 Catalogue de métriques : formules, null, adversaire, validité de la partie", "fixture", async () => {
  const { computeMetrics, CATALOG } = await import("../metrics.mjs");
  const g = v1Game({ cs10: 72, deaths: 2, kills: 4, assists: 3, teamKills: 14 });
  const m = computeMetrics(g.match, g.timeline, "p1");
  assert(m.valid && m.role === "MIDDLE" && m.metric_version === "metrics-2", "partie valide mal reconnue");
  assert(m.metrics.cs_at_10.value === 72 && m.metrics.cs_at_10.precision_ms === 200, "sbires à 10 min mal lus");
  assert(m.metrics.early_deaths.value === 2, "morts avant 14 min");
  assert(m.metrics.kill_participation.value === 0.5, "participation aux kills");
  assert(Math.abs(m.metrics.cs_per_min.value - 7) < 1e-9, "sbires par minute");
  assert(m.metrics.gold_diff_at_15.value === 750 && m.metrics.gold_diff_at_15.opponent_confidence === "haute", "écart d'or à 15 min");
  assert(m.metrics.objective_participation.value === 1, "participation aux objectifs");
  // Sans timeline : les métriques de timeline sont nulles, les autres restent
  const nt = computeMetrics(g.match, null, "p1");
  assert(nt.metrics.cs_at_10.value === null && nt.metrics.early_deaths.value === null && nt.metrics.cs_per_min.value != null, "métrique de timeline inventée sans timeline");
  // Équipe sans kills : participation nulle (division par zéro)
  assert(computeMetrics(v1Game({ teamKills: 0, kills: 0, assists: 0 }).match, null, "p1").metrics.kill_participation.value === null, "division par zéro");
  // Partie de 12 min : sbires à 15 min absents ; partie non classée, remake, poste vide : non valides
  assert(computeMetrics(v1Game({ duration: 720 }).match, v1Game({ duration: 720 }).timeline, "p1").metrics.cs_at_15.value === null, "sbires à 15 min dans une partie de 12 min");
  assert(computeMetrics(v1Game({ queue: 450 }).match, null, "p1").invalid_reason === "file-non-classee", "ARAM accepté");
  assert(computeMetrics(v1Game({ role: "" }).match, null, "p1").invalid_reason === "role-inconnu", "poste vide accepté");
  // Seules les métriques avec exercice sont entraînables ; dégâts : diagnostic seulement
  assert(Object.values(CATALOG).every(c => !c.trainable || typeof c.exercise === "function") && !CATALOG.damage_per_min.trainable, "métrique entraînable sans exercice");
  return "formules du brief vérifiées (sbires 72 à 10:00 lus à +200 ms, KP 50 %, écart d'or 750) ; null sans timeline, division par zéro et partie trop courte ; files et postes non valides écartés.";
});

await t("COACH-007 Choix de l'objectif (goals-2) : reproductible, sans LLM, score S inchangé, cible au 55e centile, morts non proposées", "fixture", async () => {
  const { computeMetrics } = await import("../metrics.mjs");
  const { prioritize, proposeGoal, RULES, VISIBLE_STEP } = await import("../goals.mjs");
  // 20 parties mid : farm faible (58 à 64 à 10 min), 3 morts avant 14 min, bonne participation
  const games = Array.from({ length: 20 }, (_, i) => { const g = v1Game({ id: `EUW1_${i}`, start: 1e6 - i, cs10: 58 + (i % 7), deaths: 3, kills: 6, assists: 4, teamKills: 16 }); return computeMetrics(g.match, g.timeline, "p1"); });
  const a = proposeGoal(games, "MIDDLE", { now: 5 }), b = proposeGoal(games, "MIDDLE", { now: 5 });
  assert(JSON.stringify(a) === JSON.stringify(b), "deux diagnostics différents sur les mêmes parties");
  assert(a.goal.metric === "cs_at_10" && a.goal.status === "proposed" && a.goal.version === "goals-3" && a.goal.cycle === 1, `objectif inattendu : ${a.goal?.metric}`);
  // Cible : 55e centile personnel, au moins une unité de mieux que la médiane, jamais au-delà de la référence
  const vals = games.map(g => g.metrics.cs_at_10.value).sort((x, y) => x - y), p55 = vals[Math.floor(0.55 * 19)];
  assert(a.goal.target === Math.max(p55, a.goal.baseline + VISIBLE_STEP.cs_at_10) && a.goal.target_quantile === 0.55 && a.goal.target <= 70, `cible ${a.goal.target}, attendu ${Math.max(p55, a.goal.baseline + VISIBLE_STEP.cs_at_10)}`);
  // Fenêtre de départ datée et garde-fous du poste (sans la métrique visée)
  assert(a.goal.baseline_window.games === 20 && a.goal.baseline_window.to_ms === 1e6 && Object.keys(a.goal.guardrails).join() === "xp_at_10,vision_per_ward", `fenêtre ou garde-fous : ${Object.keys(a.goal.guardrails)}`);
  const row = a.diagnostic.find(r => r.metric === "cs_at_10"), f = row.factors;
  assert(Math.abs(row.score - 100 * f.G * f.I * f.F * f.A * f.C) < 0.05, "score différent de 100·G·I·F·A·C");
  // Morts avant 14 min : au diagnostic, jamais proposées automatiquement (même seules en cause)
  const deaths = a.diagnostic.find(r => r.metric === "early_deaths");
  assert(deaths && !deaths.eligible && /suspendu/.test(deaths.reason), "morts proposées automatiquement");
  const onlyDeaths = Array.from({ length: 20 }, (_, i) => { const g = v1Game({ id: `EUW1_d${i}`, start: 1e6 - i, cs10: 90, deaths: 4, kills: 9, assists: 6, teamKills: 16, vision: 40 }); return computeMetrics(g.match, g.timeline, "p1"); });
  assert(proposeGoal(onlyDeaths, "MIDDLE").goal?.metric !== "early_deaths", "objectif de morts proposé");
  // Moins de 15 parties : aucun objectif
  assert(RULES.minGames === 15 && proposeGoal(games.slice(0, 14), "MIDDLE").goal === null, "objectif proposé avec 14 parties");
  // Moins de 70 % d'observations valides (timeline absente) : la métrique de timeline n'est pas éligible
  const noTl = Array.from({ length: 16 }, (_, i) => { const g = v1Game({ id: `EUW1_n${i}`, cs10: 50 }); return computeMetrics(g.match, i < 6 ? g.timeline : null, "p1"); });
  assert(prioritize(noTl, "MIDDLE").find(r => r.metric === "cs_at_10").eligible === false, "métrique éligible avec 40 % d'observations");
  // Référence mesurée (échantillon suffisant) préférée au seuil pédagogique ; échantillon trop petit ignoré
  assert(proposeGoal(games, "MIDDLE", { references: { MIDDLE: { cs_at_10: { n: 8000, p50: 78, level: "Diamant et plus" } } } }).goal.reference.source === "metric_references", "référence mesurée ignorée");
  assert(proposeGoal(games, "MIDDLE", { references: { MIDDLE: { cs_at_10: { n: 50, p50: 78 } } } }).goal.reference.source === "seuil-pedagogique", "petit échantillon utilisé comme référence");
  // Cible plafonnée à la référence ; après une maîtrise de la même métrique, 60e centile
  const capped = prioritize(games, "MIDDLE", { references: { MIDDLE: { cs_at_10: { n: 8000, p25: 50, p50: 61.2, p75: 70, level: "Diamant et plus" } } } }).find(r => r.metric === "cs_at_10");
  // Référence plus proche que la marche visible (3 sbires) : on vise le quart supérieur ; sans quart supérieur, pas d'objectif (03/11 : « 59 → 60 »)
  assert(capped.reference.quantile === "p75" && capped.target <= 70 && capped.target - capped.baseline >= VISIBLE_STEP.cs_at_10, `marche visible : ${capped.baseline} → ${capped.target} (${capped.reference.quantile})`);
  const close = prioritize(games, "MIDDLE", { references: { MIDDLE: { cs_at_10: { n: 8000, p50: 61.2, level: "Diamant et plus" } } } }).find(r => r.metric === "cs_at_10");
  assert(close.target <= 61.2 && !close.eligible && /marche visible/.test(close.reason), `cible trop proche proposée : ${close.baseline} → ${close.target}`);
  const after = proposeGoal(games, "MIDDLE", { pastGoals: [{ metric: "cs_at_10", role: "MIDDLE", status: "archived", outcome: "achieved", created_at: 1 }] }).goal;
  assert(after.metric === "cs_at_10" && after.target_quantile === 0.6 && after.target >= a.goal.target, "60e centile après une maîtrise");
  // Après une maîtrise, la cible suivante dépasse l'ancienne d'au moins 0,25·s, même si la médiane n'a presque pas bougé
  const mastered = { metric: "cs_at_10", role: "MIDDLE", status: "archived", outcome: "achieved", created_at: 1, target: a.goal.target };
  const next = proposeGoal(games, "MIDDLE", { pastGoals: [mastered] }).goal;
  const step = Math.max(1, RULES.progressSd * a.goal.personal_sd);
  assert(next.metric === "cs_at_10" && next.target >= Math.ceil(a.goal.target + step), `même cible après une maîtrise : ${a.goal.target} → ${next.target}`);
  // … sans jamais dépasser la référence
  const refCap = { MIDDLE: { cs_at_10: { n: 8000, p25: 50, p50: a.goal.target + 0.5, p75: 70, level: "Diamant et plus" } } };
  const nextCapped = proposeGoal(games, "MIDDLE", { references: refCap, pastGoals: [mastered] }).goal;
  assert(!nextCapped || nextCapped.metric !== "cs_at_10" || nextCapped.target <= a.goal.target + 0.5, `cible au-delà de la référence après maîtrise : ${nextCapped?.target}`);
  // Rotation anti-monotonie (01/11) : après un cycle de farm, une autre catégorie passe devant dès qu'elle vaut 70 % du meilleur score,
  // avec un bonus pour une catégorie jamais travaillée ; sinon on reste sur le farm ; jamais un candidat inéligible
  const { rotate } = await import("../goals.mjs");
  const cand = (metric, category, score, eligible = true) => ({ metric, category, score, eligible });
  const farmDone = [{ metric: "cs_at_10", role: "MIDDLE", outcome: "achieved", created_at: 2 }];
  const r1 = rotate([cand("cs_at_15", "lane", 60), cand("ward_kills_20", "vision", 45), cand("early_deaths", "survie", 90, false)], farmDone);
  assert(r1.best.metric === "ward_kills_20" && r1.rotation.excluded?.category === "lane" && r1.best.rotation_bonus === RULES.rotationNewCategory, `rotation : ${r1.best.metric}`);
  const r2 = rotate([cand("cs_at_15", "lane", 60), cand("ward_kills_20", "vision", 30)], farmDone);
  assert(r2.best.metric === "cs_at_15" && !r2.rotation.excluded?.category, `rotation sous 70 % : ${r2.best.metric}`);
  const r3 = rotate([cand("cs_at_15", "lane", 60), cand("xp_at_10", "lane", 50)], farmDone);
  assert(r3.best.metric === "xp_at_10" && r3.rotation.excluded?.family === "farm", `rotation de famille : ${r3.best.metric}`);
  assert(rotate([cand("cs_at_15", "lane", 60)], []).best.metric === "cs_at_15" && rotate([cand("x", "lane", 1, false)], []).best === null, "rotation sans historique");
  return `sbires à 10 min ${a.goal.baseline} → ${a.goal.target} (55e centile) ; après maîtrise : 60e centile et au moins ${a.goal.target} + 0,25·s (→ ${next.target}), plafond à la référence ; morts au diagnostic seulement ; pas d'objectif sous 15 parties.`;
});

await t("COACH-008 Cycle de vie (goals-2) : maîtrise, progrès, stable, alerte, échec après deux cycles, garde-fous, chronologie", "fixture", async () => {
  const { computeMetrics } = await import("../metrics.mjs");
  const { transition, evaluateGoal, assertSingleActive, proposeGoal, checkGuardrails } = await import("../goals.mjs");
  const base = { id: "g", chain_id: "g", cycle: 1, metric: "cs_at_10", role: "MIDDLE", direction: "higher", baseline: 60, target: 65, personal_sd: 4, evaluation_games: 5, minimum_valid_games: 4, success_required: 3, status: "proposed", created_at: 0,
    baseline_window: { games: 20, from_ms: 10, to_ms: 50 }, guardrails: { kill_participation: { median: 0.625, sd: 0.05, low: 0.6, n: 20 } } };
  const goal = transition(base, "active", 100);
  const G = (i, cs10, x = {}) => { const g = v1Game({ id: `EUW1_e${i}`, start: 1000 + i, cs10, kills: 6, assists: 4, teamKills: 16, ...x }); return computeMetrics(g.match, x.noTl ? null : g.timeline, "p1"); };
  const ev = (games, g = goal) => evaluateGoal(g, games);
  // 3 cibles sur 5, en perdant : maîtrise (victoire ≠ réussite)
  const won = ev([G(1, 66, { win: false }), G(2, 60, { win: false }), G(3, 67, { win: false }), G(4, 65, { win: false }), G(5, 50)]);
  assert(won.outcome === "achieved" && won.goal.status === "achieved", "maîtrise non reconnue");
  // 2 cibles sur 5 mais médiane en hausse d'au moins 0,25·s : progrès (pas un échec)
  const imp = ev([G(1, 66), G(2, 62), G(3, 61), G(4, 70), G(5, 55)]);
  assert(imp.outcome === "improving" && imp.goal.progress.delta_sd === 0.5, `progrès : ${imp.outcome} ${imp.goal.progress.delta_sd}`);
  // Ni maîtrise ni progrès au premier cycle : stable (pas un échec) ; au deuxième cycle stable de suite : échec
  const flat = [G(1, 66), G(2, 60), G(3, 60), G(4, 70), G(5, 55)];
  assert(ev(flat).outcome === "stable", `premier cycle sans progrès : ${ev(flat).outcome}`);
  assert(ev(flat, { ...goal, cycle: 2, previous_outcome: "stable" }).outcome === "failed", "deux cycles sans progrès non comptés comme échec");
  assert(ev(flat, { ...goal, cycle: 2, previous_outcome: "improving" }).outcome === "stable", "échec après un cycle de progrès");
  // Recul d'au moins 0,75·s : alerte ; recul de 0,5·s (bruit d'une médiane sur 5 parties) : stable
  assert(ev([G(1, 66), G(2, 55), G(3, 56), G(4, 66), G(5, 50)]).outcome === "needs_review", "recul non signalé");
  assert(ev([G(1, 66), G(2, 55), G(3, 58), G(4, 66), G(5, 50)]).outcome === "stable", "recul de 0,5·s signalé comme alerte");
  // Garde-fou dégradé (participation aux kills 62 % → 25 %) : alerte, même avec la cible atteinte 5 fois sur 5
  const passive = ev([1, 2, 3, 4, 5].map(i => G(i, 70, { kills: 2, assists: 2 })));
  assert(passive.outcome === "needs_review" && passive.goal.progress.guardrails.kill_participation.breach && /garde-fou/.test(passive.goal.progress.review), "garde-fou dégradé validé");
  // Une seule mauvaise partie ne suffit pas
  const one = checkGuardrails(base.guardrails, [G(1, 70, { kills: 1, assists: 1 }), G(2, 70), G(3, 70), G(4, 70), G(5, 70)]);
  assert(!one.kill_participation.breach, "une seule mauvaise partie déclenche l'alerte");
  // Trois mauvaises parties sur cinq non plus : il en faut quatre
  const three = checkGuardrails(base.guardrails, [1, 2, 3].map(i => G(i, 70, { kills: 2, assists: 2 })).concat([G(4, 70), G(5, 70)]));
  assert(!three.kill_participation.breach && three.kill_participation.below_low === 3, "trois mauvaises parties sur cinq déclenchent l'alerte");
  // Données insuffisantes, changement de rôle, partie non classée, état intermédiaire
  assert(ev([G(1, 66), G(2, 66, { noTl: true }), G(3, 66, { noTl: true }), G(4, 70), G(5, 70)]).outcome === "inconclusive", "données insuffisantes non signalées");
  assert(ev([1, 2, 3, 4, 5].map(i => G(i, 80, { role: "TOP" }))).outcome === "inconclusive", "changement de rôle non signalé");
  const mid = ev([G(1, 70), G(2, 70, { queue: 450 }), G(3, 70)]);
  assert(mid.outcome === null && mid.goal.status === "evaluating" && mid.goal.progress.counted === 2, "partie non classée comptée ou état intermédiaire faux");
  // Chronologie : partie d'évaluation antérieure ou égale à la fin de la fenêtre de départ → refus
  let leak = false; try { evaluateGoal({ ...goal, baseline_window: { to_ms: 1003 } }, [G(1, 70), G(2, 70), G(3, 70)]); } catch (e) { leak = e.code === "fuite-chronologique"; }
  assert(leak, "fuite chronologique acceptée");
  // Patch qui casse la mesure entre le départ et l'évaluation : cycle clos sans verdict, cible inchangée ; un autre patch ne change rien
  const { PATCH_BREAKS } = await import("../metrics.mjs");
  PATCH_BREAKS["16.23"] = ["cs_at_10"];
  const P = (i, cs10, patch) => ({ ...G(i, cs10), patch });
  const pg = { ...goal, baseline_window: { ...goal.baseline_window, patch: "16.22" } };
  const cut = ev([P(1, 70, "16.22"), P(2, 70, "16.22"), P(3, 70, "16.23"), P(4, 70, "16.23"), P(5, 70, "16.23")], pg);
  assert(cut.outcome === "inconclusive" && cut.goal.progress.counted === 2 && /26\.23/.test(cut.goal.progress.review) && cut.goal.target === 65, `patch cassant : ${cut.outcome} ${cut.goal.progress.review}`);
  assert(ev([1, 2, 3, 4, 5].map(i => P(i, 70, "16.23")), { ...pg, metric: "cs_at_10", baseline_window: { ...pg.baseline_window, patch: "16.23" } }).outcome === "achieved", "patch déjà présent au départ compté comme cassant");
  assert(ev([1, 2, 3, 4, 5].map(i => P(i, 70, "16.23")), goal).outcome === "achieved", "départ sans patch connu : cycle bloqué");
  delete PATCH_BREAKS["16.23"];
  // Transitions, archivage, un seul objectif ouvert
  let bad = false; try { transition(goal, "achieved"); } catch (e) { bad = e.code === "transition-interdite"; }
  assert(bad && transition(imp.goal, "archived").status === "archived", "transitions");
  let multi = false; try { assertSingleActive([goal, { ...goal, id: "h" }]); } catch (e) { multi = e.code === "objectif-multiple"; }
  assert(multi, "deux objectifs ouverts acceptés");
  // Après improving ou stable : nouveau cycle du même objectif (même cible, même départ) ; après un échec ou une alerte : famille mise de côté
  const games = Array.from({ length: 20 }, (_, i) => G(100 + i, 58 + (i % 7), { deaths: 4 }));
  const cont = proposeGoal(games, "MIDDLE", { pastGoals: [{ ...imp.goal, status: "archived", created_at: 3 }], now: 9 }).goal;
  assert(cont.metric === "cs_at_10" && cont.cycle === 2 && cont.target === 65 && cont.chain_id === "g" && cont.previous_outcome === "improving" && cont.baseline_window.to_ms === 50, "cycle suivant mal construit");
  for (const outcome of ["failed", "needs_review"]) {
    const next = proposeGoal(games, "MIDDLE", { pastGoals: [{ metric: "cs_at_15", role: "MIDDLE", status: "archived", outcome, created_at: 5000 }] }).goal; // cycle clos après ces parties : aucune partie de repos
    assert(!next || !["cs_at_10", "cs_at_15", "cs_per_min"].includes(next.metric), `famille reproposée après ${outcome}`);
  }
  return "maîtrise 3/5 même en perdant ; progrès ≥ 0,25·s ; stable au 1er cycle, échec au 2e cycle stable ; recul ou garde-fou dégradé → alerte ; une seule mauvaise partie ignorée ; fuite chronologique refusée ; cycle suivant ou famille mise de côté.";
});

await t("COACH-003 Base Supabase : RLS (lecture du propriétaire seulement, aucune écriture client), un objectif ouvert, suppression RGPD", "fixture", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFile } = await import("node:fs/promises");
  const db = new PGlite();
  // Ce que Supabase fournit : schéma auth, auth.uid() lu dans le jeton, rôles, droits par défaut (la RLS fait le tri)
  await db.exec(`create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`);
  await applyMigrations(db);
  await db.exec(`grant select, insert, update, delete on all tables in schema public to anon, authenticated;`);
  const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b";
  await db.exec(`insert into auth.users values ('${A}'), ('${B}');
    insert into public.players (id, puuid, platform, user_id) values ('10000000-0000-0000-0000-00000000000a', 'puuid-a', 'euw1', '${A}'), ('10000000-0000-0000-0000-00000000000b', 'puuid-b', 'euw1', '${B}');
    insert into public.matches (match_id, platform, timeline_status, normalizer_version) values ('EUW1_1', 'euw1', 'ok', 'normalize-1'), ('EUW1_2', 'euw1', 'ok', 'normalize-1');
    insert into public.match_metrics (match_id, player_id, role, valid, metrics, metric_version) values ('EUW1_1', '10000000-0000-0000-0000-00000000000a', 'MIDDLE', true, '{}', 'metrics-1'), ('EUW1_2', '10000000-0000-0000-0000-00000000000b', 'JUNGLE', true, '{}', 'metrics-1');
    insert into public.coaching_goals (id, player_id, metric, role, direction, baseline, target, version, status) values ('20000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 'cs_at_10', 'MIDDLE', 'higher', 60, 65, 'coach-v1', 'active');
    insert into public.goal_evaluations (goal_id, match_id, counted, value, met) values ('20000000-0000-0000-0000-00000000000a', 'EUW1_1', true, 66, true);
    insert into public.metric_references (role, metric, metric_version, level, region, n, p50) values ('MIDDLE', 'cs_at_10', 'metrics-1', 'Diamant et plus', 'EUW', 8008, 78);`);
  const as = async (user, sql) => { await db.exec(`set role ${user ? "authenticated" : "anon"}; select set_config('request.jwt.claim.sub', '${user || ""}', false);`); try { return await db.query(sql); } finally { await db.exec("reset role;"); } };
  const count = async (user, table) => (await as(user, `select count(*)::int n from public.${table}`)).rows[0].n;
  for (const tb of ["players", "matches", "match_metrics", "coaching_goals", "goal_evaluations"]) {
    assert(await count(A, tb) === 1, `${tb} : A ne voit pas exactement ses lignes`);
    assert(await count(null, tb) === 0, `${tb} : visible sans connexion`);
  }
  assert((await as(B, "select match_id from public.matches")).rows[0].match_id === "EUW1_2", "B voit une partie de A");
  assert(await count(B, "coaching_goals") === 0 && await count(B, "goal_evaluations") === 0, "B voit l'objectif de A");
  // Repères par rang (clé de développement, test privé) : plus lisibles avec la clé publique, même connecté (tour de sécurité du 01/11) ;
  // le Worker les lit avec la clé de service
  assert(await count(B, "metric_references") === 0, "références lisibles par n'importe quel compte connecté");
  // Aucune écriture côté client, même sur ses propres lignes
  let denied = 0;
  for (const sql of [`insert into public.coaching_goals (player_id, metric, role, direction, baseline, target, version, status) values ('10000000-0000-0000-0000-00000000000a', 'cs_at_10', 'MIDDLE', 'higher', 1, 2, 'x', 'proposed')`,
    `update public.coaching_goals set status = 'achieved'`, `delete from public.players`]) {
    try { const r = await as(A, sql); if (!r.affectedRows) denied++; } catch { denied++; }
  }
  assert(denied === 3, "un client peut écrire");
  // Un seul objectif ouvert par joueur
  let unique = false;
  try { await db.exec(`insert into public.coaching_goals (player_id, metric, role, direction, baseline, target, version, status) values ('10000000-0000-0000-0000-00000000000a', 'early_deaths', 'MIDDLE', 'lower', 3, 2, 'coach-v1', 'evaluating')`); } catch { unique = true; }
  assert(unique, "deux objectifs ouverts acceptés");
  // Suppression RGPD : le joueur et tout ce qui le concerne
  await db.exec(`delete from public.players where puuid = 'puuid-a'`);
  const left = (await db.query(`select (select count(*) from public.match_metrics where player_id = '10000000-0000-0000-0000-00000000000a')::int + (select count(*) from public.coaching_goals)::int + (select count(*) from public.goal_evaluations)::int n`)).rows[0].n;
  assert(left === 0, "données restantes après suppression du joueur");
  await db.close();
  return "chaque utilisateur ne lit que ses joueurs, parties, métriques, objectifs et évaluations ; rien sans connexion ; aucune écriture client ; un seul objectif ouvert ; suppression du joueur en cascade.";
});

await t("COACH-004 Client Riot : routes en liste blanche, limites lues dans les en-têtes, Retry-After, 5xx, requêtes identiques regroupées", "fixture", async () => {
  const { createRiotV1, parseLimits } = await import("../v1/riot.mjs");
  assert(JSON.stringify(parseLimits("20:1,100:120")) === JSON.stringify([{ limit: 20, windowMs: 1000 }, { limit: 100, windowMs: 120000 }]), "lecture des limites");
  let clock = 0; const slept = [];
  const sleep = async ms => { slept.push(ms); clock += ms; };
  const calls = [];
  const res = (status, body, headers = {}) => ({ ok: status < 300, status, json: async () => body, headers: { get: k => headers[k.toLowerCase()] ?? null } });
  let script = [];
  const fetchImpl = async (url, o) => { calls.push({ url, key: o.headers["X-Riot-Token"] }); await new Promise(r => setTimeout(r, 1)); return script.shift() || res(200, { ok: 1 }, { "x-app-rate-limit": "2:10" }); };
  const riot = createRiotV1("CLE-TEST", { fetchImpl, now: () => clock, sleep });
  // Liste blanche : route et région inconnues refusées, sans appel réseau
  for (const bad of [() => riot.call("anything", { platform: "euw1" }), () => riot.call("match", { platform: "evil.com/", matchId: "x" })]) { let e = null; try { await bad(); } catch (x) { e = x; } assert(e && e.status === 400, "requête hors liste blanche acceptée"); }
  assert(calls.length === 0, "appel réseau pour une requête refusée");
  // URL construite ici, cluster régional pour match-v5, plateforme pour league-v4
  await riot.call("match", { platform: "euw1", matchId: "EUW1_1" });
  await riot.call("league", { platform: "euw1", puuid: "abc" });
  assert(calls[0].url === "https://europe.api.riotgames.com/lol/match/v5/matches/EUW1_1" && calls[1].url.startsWith("https://euw1.api.riotgames.com/lol/league/v4/"), "routage plateforme / région");
  // Limite apprise « 2 par 10 s » sur l'hôte europe : la 3e requête vers cet hôte attend la fin de la fenêtre
  await riot.call("match", { platform: "euw1", matchId: "EUW1_2" });
  assert(!slept.length, "attente avant d'atteindre la limite");
  await riot.call("match", { platform: "euw1", matchId: "EUW1_3" });
  assert(slept.length && slept.at(-1) >= 9000, "limite de l'application ignorée");
  // 429 avec Retry-After 3 s puis succès
  script = [res(429, {}, { "retry-after": "3", "x-rate-limit-type": "method" }), res(200, { ok: 2 })];
  const before = clock;
  assert((await riot.call("timeline", { platform: "euw1", matchId: "EUW1_9" })).ok === 2 && clock - before >= 3000, "Retry-After ignoré");
  // 503 puis succès : recul exponentiel ; 404 : erreur normalisée ; 401 : clé refusée
  script = [res(503, {}), res(200, { ok: 3 })];
  assert((await riot.call("match", { platform: "euw1", matchId: "EUW1_10" })).ok === 3, "pas de nouvel essai après 503");
  script = [res(404, {})]; let e404 = null; try { await riot.call("match", { platform: "euw1", matchId: "EUW1_11" }); } catch (e) { e404 = e; }
  assert(e404?.code === "introuvable" && e404.status === 404, "404 mal normalisé");
  // Deux demandes identiques en même temps : un seul appel à Riot
  const n = calls.length;
  await Promise.all([riot.call("match", { platform: "euw1", matchId: "EUW1_12" }), riot.call("match", { platform: "euw1", matchId: "EUW1_12" })]);
  assert(calls.length === n + 1, "requêtes identiques en vol non regroupées");
  assert(calls.every(c => c.key === "CLE-TEST"), "clé absente");
  return "liste blanche (route et région), routage plateforme/région, limite « 2 par 10 s » respectée, Retry-After, recul sur 503, 404 normalisé, une seule requête pour deux demandes identiques.";
});

await t("COACH-005 Synchronisation : aucune partie traitée deux fois, recalcul sans Riot, objectif proposé puis évalué", "fixture", async () => {
  const { createStore } = await import("../v1/store.mjs");
  const { handleV1, createQueue, syncWorker } = await import("../v1/api.mjs");
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(`${tmpdir()}/coach-v1-`);
  const store = createStore({ file: `${dir}/store.json`, rawDir: `${dir}/raw` });
  // Faux Riot : 16 parties mid au farm faible, puis 5 nouvelles parties
  let ids = Array.from({ length: 16 }, (_, i) => `EUW1_${100 + i}`);
  const games = {};
  const mk = (id, start, cs10) => { const g = v1Game({ id, start, cs10, deaths: 1, kills: 6, assists: 4, teamKills: 16 }); games[id] = g; };
  ids.forEach((id, i) => mk(id, 1000 + (16 - i), 58 + (i % 7)));
  const counts = {};
  const riot = { call: async (route, p) => {
    counts[route] = (counts[route] || 0) + 1;
    if (route === "account") return { puuid: "p1", gameName: "Testeur", tagLine: "EUW" };
    if (route === "matchIds") return ids;
    if (route === "match") return games[p.matchId].match;
    if (route === "timeline") return games[p.matchId].timeline;
  } };
  const ctx = { store, riot, references: null };
  ctx.queue = createQueue(syncWorker(ctx));
  const r = await handleV1({ method: "GET", path: "/api/v1/players/resolve", query: { riot_id: "Testeur#EUW", platform: "euw1" } }, ctx);
  assert(r.status === 200 && r.body.player_id, "résolution du Riot ID");
  const pid = r.body.player_id;
  const s1 = await handleV1({ method: "POST", path: `/api/v1/players/${pid}/sync` }, ctx);
  const s1b = await handleV1({ method: "POST", path: `/api/v1/players/${pid}/sync` }, ctx);
  assert(s1.status === 202 && s1b.body.job_id === s1.body.job_id && s1b.body.already_running, "deux synchronisations ouvertes en même temps");
  await ctx.queue.idle();
  assert((await store.getJob(s1.body.job_id)).status === "done", "synchronisation non terminée");
  assert(counts.match === 16 && counts.timeline === 16, "parties non téléchargées");
  // Deuxième synchronisation sans nouvelle partie : aucun téléchargement
  await handleV1({ method: "POST", path: `/api/v1/players/${pid}/sync` }, ctx); await ctx.queue.idle();
  assert(counts.match === 16, "partie téléchargée deux fois");
  const active = await handleV1({ method: "GET", path: `/api/v1/players/${pid}/goals/active` }, ctx);
  assert(active.body.goal?.status === "proposed" && active.body.goal.metric === "cs_at_10", "objectif non proposé");
  const st = await handleV1({ method: "POST", path: `/api/v1/players/${pid}/goals/${active.body.goal.id}/start` }, ctx);
  assert(st.body.goal.status === "active", "objectif non démarré");
  // Cinq nouvelles parties après le démarrage, cible atteinte 4 fois : réussite, archivage, objectif suivant proposé
  const target = st.body.goal.target, t0 = Date.now() + 1000;
  const fresh = Array.from({ length: 5 }, (_, i) => `EUW1_${200 + i}`);
  fresh.forEach((id, i) => mk(id, t0 + i * 1000, i === 4 ? target - 10 : target + 2));
  ids = [...fresh.reverse(), ...ids];
  await handleV1({ method: "POST", path: `/api/v1/players/${pid}/sync` }, ctx); await ctx.queue.idle();
  assert(counts.match === 21, "nouvelles parties mal comptées");
  const prog = await handleV1({ method: "GET", path: `/api/v1/players/${pid}/progress` }, ctx);
  assert(prog.body.goals.length === 1 && prog.body.goals[0].outcome === "achieved" && prog.body.goals[0].status === "archived", "réussite non archivée");
  const next = await handleV1({ method: "GET", path: `/api/v1/players/${pid}/goals/active` }, ctx);
  assert(next.body.goal?.status === "proposed" && next.body.goal.id !== active.body.goal.id, "objectif suivant absent");
  // Retour du testeur : seulement sur un cycle terminé, valeurs contrôlées, relu avec la progression
  const fb = (gid, body) => handleV1({ method: "POST", path: `/api/v1/players/${pid}/goals/${gid}/feedback`, body }, ctx);
  assert((await fb(next.body.goal.id, { relevance: 4 })).status === 409, "retour accepté sur un objectif pas encore joué");
  for (const body of [{ relevance: 6 }, { relevance: 2.5 }, { side_effects: ["inconnu"] }, { comment: "x".repeat(1001) }, {}])
    assert((await fb(active.body.goal.id, body)).status === 400, `retour invalide accepté : ${JSON.stringify(body).slice(0, 40)}`);
  const saved = await fb(active.body.goal.id, { relevance: 2, side_effects: ["jeu-plus-passif", "jeu-plus-passif"], comment: "  Je jouais trop safe.  " });
  assert(saved.status === 200 && saved.body.feedback.side_effects.length === 1 && saved.body.feedback.comment === "Je jouais trop safe.", "retour mal enregistré");
  const withFb = await handleV1({ method: "GET", path: `/api/v1/players/${pid}/progress` }, ctx);
  assert(withFb.body.goals[0].feedback?.relevance === 2, "retour absent de la progression");
  // Fiche champion : tes parties sur ce champion à côté des repères Diamant+ du même champion au même poste
  const champ = (await store.listMetrics(pid))[0].champion;
  ctx.champRefs = { level: "Diamant+", champs: { [`${champ}|MIDDLE`]: { n: 300, winrate: 51, metrics: { cs_at_10: { n: 300, p25: 60, p50: 70, p75: 80 } } }, "Zed|MIDDLE": { n: 250, winrate: 50, metrics: { cs_at_10: { n: 250, p25: 61, p50: 71, p75: 81 } } } } };
  const ch = await handleV1({ method: "GET", path: `/api/v1/players/${pid}/champion`, query: { name: champ } }, ctx);
  const chRow = ch.body.roles?.[0]?.rows.find(x => x.metric === "cs_at_10");
  assert(ch.status === 200 && ch.body.roles[0].role === "MIDDLE" && ch.body.roles[0].games === 21 && chRow?.ref?.p50 === 70 && chRow.me > 0, "fiche champion : " + JSON.stringify(ch.body).slice(0, 200));
  const zed = await handleV1({ method: "GET", path: `/api/v1/players/${pid}/champion`, query: { name: "Zed" } }, ctx);
  assert(!zed.body.roles.length && zed.body.ref_only?.role === "MIDDLE" && zed.body.ref_only.rows[0].p50_text, "champion pas joué : repères seuls");
  assert((await handleV1({ method: "GET", path: `/api/v1/players/${pid}/champion`, query: { name: "<x>" } }, ctx)).status === 400, "nom de champion non contrôlé");
  ctx.champRefs = null;
  // Nouvelle version des métriques : recalcul depuis le JSON brut, sans rappeler Riot
  const all = await store.listMetrics(pid);
  for (const m of all) await store.putMetrics(pid, { ...m, metric_version: "ancienne" });
  const { syncPlayer } = await import("../v1/sync.mjs");
  // Repères par rang : le joueur vise le rang au-dessus du sien ; sans rang solo/duo, seuils pédagogiques
  const { refsForPlayer } = await import("../v1/sync.mjs");
  const lg = entries => ({ call: async () => entries });
  const tiered = { DIAMOND: { BOTTOM: { x: 1 } }, MASTER: { BOTTOM: { x: 2 } }, CHALLENGER: { BOTTOM: { x: 3 } } };
  const pl = { platform: "euw1", puuid: "p" };
  assert((await refsForPlayer(lg([{ queueType: "RANKED_SOLO_5x5", tier: "DIAMOND" }]), pl, tiered)).references.BOTTOM.x === 2, "un Diamant ne vise pas le Master");
  assert((await refsForPlayer(lg([{ queueType: "RANKED_SOLO_5x5", tier: "CHALLENGER" }]), pl, tiered)).references.BOTTOM.x === 3, "un Challenger ne garde pas le Challenger");
  assert((await refsForPlayer(lg([{ queueType: "RANKED_FLEX_SR", tier: "GOLD" }]), pl, tiered)).references === null, "rang flex pris pour le solo/duo");
  assert((await refsForPlayer(lg([]), pl, { BOTTOM: { x: 9 } })).references.BOTTOM.x === 9, "repères sans rang modifiés");
  const part = await syncPlayer({ store, riot, playerId: pid, budget: 5 });
  assert(part.more === true && part.recomputed === 5 && part.goal === null, "paquet de synchronisation non borné");
  const re = await syncPlayer({ store, riot, playerId: pid });
  assert(re.more === false && re.recomputed === 16 && re.skipped === 5 && re.fetched === 0 && counts.match === 21, "recalcul en rappelant Riot");
  // Erreurs normalisées et suppression RGPD
  const bad = await handleV1({ method: "GET", path: "/api/v1/players/pas-un-id/matches" }, ctx);
  assert(bad.status === 400 && bad.body.error.code === "joueur-invalide", "identifiant non validé");
  const { readdir } = await import("node:fs/promises");
  const other = await store.upsertPlayer({ puuid: "autre-joueur", platform: "euw1" });
  const shared = all[0].match_id;
  await store.putMetrics(other.id, { ...all[0], player_id: undefined });
  const gone = (await store.getPlayer(pid)).puuid;
  assert((await handleV1({ method: "DELETE", path: `/api/v1/players/${pid}` }, ctx)).status === 204 && (await store.listMetrics(pid)).length === 0 && (await store.listGoals(pid)).length === 0, "suppression incomplète");
  const rawLeft = await readdir(`${dir}/raw`);
  assert(rawLeft.length === 1 && rawLeft[0].startsWith(shared) && await store.hasMatch(shared) && !(await store.hasMatch(all[1].match_id)), `JSON bruts après suppression : ${rawLeft.length}`);
  // Partie partagée : plus aucun identifiant du joueur supprimé, les autres participants intacts
  const sharedRaw = await store.rawMatch(shared);
  assert(![...sharedRaw.match.info.participants.map(x => x.puuid), ...(sharedRaw.match.metadata?.participants || []), ...(sharedRaw.timeline?.info?.participants || []).map(x => x.puuid)].includes(gone) && sharedRaw.match.info.participants.filter(x => /^anon-\d+$/.test(x.puuid)).length === 1, "identifiants du joueur supprimé restés dans la partie partagée");
  // Réinscription : la copie sans lui est ignorée, la partie est relue chez Riot
  const back = await store.upsertPlayer({ puuid: gone, platform: "euw1" });
  const before = counts.match;
  await syncPlayer({ store, riot, playerId: back.id });
  assert(counts.match > before && (await store.getMetrics(shared, back.id)), "partie partagée non relue après réinscription");
  await store.flush();
  return "Riot ID résolu, une seule synchronisation ouverte, 16 parties téléchargées une fois, objectif proposé puis démarré, réussi sur les 5 parties suivantes, archivé et remplacé ; recalcul de 17 parties sans Riot ; suppression complète.";
});

await t("COACH-010 Tuteur : n'invente aucun chiffre, cite des conseils existants, nature de chaque phrase, quota", "fixture", async () => {
  const { tutor, tutorContext, checkAnswer } = await import("../v1/tutor.mjs");
  const goal = { metric: "cs_at_10", role: "MIDDLE", status: "evaluating", baseline: 61, target: 66, direction: "higher", evaluation_games: 5, success_required: 3, reference: { value: 78, source: "metric_references", n: 8008, level: "Diamant et plus" }, exercise: "Vise 66 sbires à 10:00." };
  const ctx = tutorContext({ goal, evaluations: [{ counted: true, value: 68, met: true }, { counted: true, value: 59, met: false }], tips: [{ id: "u-cl-1", claim: "Pousse ta wave avant de rentrer.", use: { when: "avant un back", how: ["pousse"] } }] });
  // Réponse fidèle : acceptée
  const good = { phrases: [{ texte: "Tu as fait 68 sbires à 10 min dans ta 1re partie : cible de 66 atteinte.", nature: "observé" }, { texte: "Pousse ta wave avant de rentrer.", nature: "inféré" }], conseils_cites: ["u-cl-1"], limites: "" };
  const ok = await tutor({ question: "Comment je progresse ?", context: ctx, ask: async () => good });
  assert(ok.status === 200 && !ok.body.refused, "réponse fidèle refusée");
  // Chiffre inventé (« 85 % des pros ») ou conseil inconnu : réponse écartée
  assert(checkAnswer({ phrases: [{ texte: "85 % des pros font 90 sbires.", nature: "observé" }], conseils_cites: [] }, ctx).length === 2, "chiffres inventés non détectés");
  const bad = await tutor({ question: "?", context: ctx, ask: async () => ({ phrases: [{ texte: "Vise 90 sbires.", nature: "inféré" }], conseils_cites: ["u-faux"], limites: "" }) });
  assert(bad.body.refused && bad.body.problems.length === 2 && !JSON.stringify(bad.body.phrases).includes("90"), "réponse inventée transmise");
  // Formats français (« 2,00 », « 1 500 ») reconnus ; contexte ne contient que ce que le coach a calculé
  assert(checkAnswer({ phrases: [{ texte: "Repère : 8 008 parties, cible 66.", nature: "observé" }], conseils_cites: [] }, ctx).length === 0, "nombre du contexte refusé");
  assert(!JSON.stringify(ctx).includes("puuid") && ctx.objectif.cible === "66", "contexte incomplet ou trop large");
  // Modèle indisponible : message clair ; quota quotidien ; question vide
  assert((await tutor({ question: "x", context: ctx, ask: async () => { throw Object.assign(new Error("q"), { quota: true }); } })).body.error.code === "quota-ia", "panne du modèle mal signalée");
  const usage = {};
  for (let i = 0; i < 20; i++) await tutor({ question: "x", context: ctx, ask: async () => good, usage, playerId: "p" });
  assert((await tutor({ question: "x", context: ctx, ask: async () => good, usage, playerId: "p" })).status === 429, "quota quotidien absent");
  assert((await tutor({ question: "  ", context: ctx, ask: async () => good })).status === 400, "question vide acceptée");
  return "réponse fidèle acceptée ; chiffre ou conseil inventé → réponse écartée ; formats français reconnus ; panne et quota signalés.";
});

await t("COACH-007 Après un échec ou une alerte : la mise de côté dure 10 parties, pas pour toujours (Top, ADC)", "fixture", async () => {
  const { proposeGoal, RULES } = await import("../goals.mjs");
  const { CATALOG } = await import("../metrics.mjs");
  const fam = k => CATALOG[k]?.family || k;
  // 30 parties régulières sous les seuils pédagogiques ; valeurs alternées pour un écart typique non nul
  const game = (role, i) => ({ match_id: `S${i}`, valid: true, role, start_ms: 1000 + i, patch: "16.24", won: i % 2 === 0,
    metrics: { cs_at_10: { value: 50 + (i % 5) }, cs_at_15: { value: 75 + (i % 7) }, cs_per_min: { value: 5 + (i % 4) / 10 }, farm_15_25: { value: 4.5 + (i % 4) / 10 }, xp_at_10: { value: 3600 + 40 * (i % 5) }, vision_per_min: { value: 0.3 + (i % 3) / 100 }, dead_share: { value: 0.14 } } });
  const games = role => Array.from({ length: 30 }, (_, i) => game(role, 30 - i));
  const closed = (role, outcome) => ({ id: "x", chain_id: "x", cycle: 2, metric: "cs_at_10", role, direction: "higher", baseline: 52, target: 55, status: "archived", outcome, created_at: 2000, active_at: 2001, [`${outcome}_at`]: 2100 });
  const rest = role => [...Array.from({ length: RULES.restGames }, (_, i) => game(role, 2000 + RULES.restGames - i)), ...games(role)];
  for (const role of ["TOP", "BOTTOM"]) for (const outcome of ["failed", "needs_review"]) {
    // Juste après le cycle, et jusqu'à restGames − 1 parties rejouées : la famille « farm » reste écartée, donc pas d'objectif
    for (const list of [games(role), rest(role).slice(1)]) {
      const now0 = proposeGoal(list, role, { pastGoals: [closed(role, outcome)], now: 9000 });
      assert(!now0.goal && now0.diagnostic.every(d => !d.eligible) && now0.diagnostic.some(d => d.metric === "cs_at_15" && /mise de côté.*revient après/.test(d.reason || "")), `${role} après ${outcome} : famille reproposée trop tôt (${now0.goal?.metric})`);
    }
    // restGames parties rejouées au poste : le diagnostic repart, un objectif est proposé
    const back = proposeGoal(rest(role), role, { pastGoals: [closed(role, outcome)], now: 9000 });
    assert(back.goal && fam(back.goal.metric) === "farm" && !back.diagnostic.some(d => /mise de côté/.test(d.reason || "")), `${role} après ${outcome} : toujours sans objectif après ${RULES.restGames} parties`);
  }
  // Les parties jouées à un autre poste ne comptent pas comme repos
  const off = [...Array.from({ length: RULES.restGames }, (_, i) => game("JUNGLE", 2000 + RULES.restGames - i)), ...games("TOP")];
  assert(!proposeGoal(off, "TOP", { pastGoals: [closed("TOP", "failed")], now: 9000 }).goal, "parties à un autre poste comptées comme repos");
  return `Top et ADC après « échec » ou « à revoir » : famille écartée pendant ${RULES.restGames} parties au poste, puis un objectif revient (avant le 20/12 : plus jamais d'objectif).`;
});

await t("COACH-011 Ambition : elle oriente le choix, jamais la cible ni un objectif en cours ; sinon le coach choisit et dit pourquoi", "fixture", async () => {
  const { proposeFor, proposeGoal, evaluateGoal, transition, cleanAmbition, latestAmbition, POINTS, RULES } = await import("../goals.mjs");
  const { CATALOG } = await import("../metrics.mjs");
  const { createStore } = await import("../v1/store.mjs");
  const { handleV1 } = await import("../v1/api.mjs");
  const { refsForPlayer } = await import("../v1/sync.mjs");
  // Les points proposés au joueur ne contiennent que des mesures déjà proposées d'elles-mêmes, et le site a les mêmes
  for (const [k, list] of Object.entries(POINTS)) for (const m of list) assert(CATALOG[m].trainable && CATALOG[m].autoPropose !== false, `${k} : ${m} n'est pas proposable`);
  const src = await readFile(join(ROOT, "coach2.js"), "utf8"), box = vm.createContext({});
  vm.runInContext(src.match(/const C2_POINTS = \{[\s\S]*?\n\};/)[0] + "\nthis.P = C2_POINTS;", box);
  assert(Object.keys(box.P).join() === Object.keys(POINTS).join(), "points différents entre le site et le moteur");
  for (const [k, x] of Object.entries(box.P)) assert(POINTS[k].includes(x.metric) && [...x.roles].sort().join() === ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"].filter(r => POINTS[k].some(m => CATALOG[m].roles.includes(r))).sort().join(), `postes du point ${k}`);
  const game = (i, champion, role = "MIDDLE", x = {}) => ({ match_id: `EUW1_${1000 + i}`, valid: true, role, champion, start_ms: 1000 + i, patch: "16.24", won: true,
    metrics: { cs_at_10: { value: 50 + (i % 5) }, cs_at_15: { value: 75 + (i % 7) }, cs_per_min: { value: 5 + (i % 4) / 10 }, farm_15_25: { value: 4.5 + (i % 4) / 10 }, xp_at_10: { value: 3600 + 40 * (i % 5) }, vision_per_min: { value: 0.3 + (i % 3) / 100 }, control_wards_20: { value: 0 }, ...x } });
  const games = Array.from({ length: 30 }, (_, i) => game(30 - i, (30 - i) % 5 < 3 ? "Ahri" : "Syndra")), P = (ambition, o = {}) => proposeFor(games, "MIDDLE", { now: 5000, ambition, ...o }).goal;
  const free = P(null), libre = P({ type: "libre" }), base = proposeGoal(games, "MIDDLE", { now: 5000 }).goal;
  assert(JSON.stringify(free) === JSON.stringify(base) && libre.metric === base.metric && libre.target === base.target, "sans ambition, l'objectif a changé");
  for (const point of Object.keys(POINTS)) { const g = P({ type: "point", point }); assert(g.ambition_fit && POINTS[point].includes(g.metric), `point ${point} : ${g.metric}`);
    const row = proposeGoal(games, "MIDDLE", { now: 5000 }).diagnostic.find(r => r.metric === g.metric); assert(row.target === g.target && row.baseline === g.baseline, "l'ambition a changé la cible"); }
  const ahri = P({ type: "champion", champion: "Ahri" }), syndra = P({ type: "champion", champion: "Syndra" });
  assert(ahri.champion === "Ahri" && ahri.ambition_fit && ahri.baseline_window.games === 18, "objectif champion : " + JSON.stringify(ahri).slice(0, 200));
  assert(!syndra.champion && !syndra.ambition_fit && syndra.ambition_reason === "champion-peu-joue" && syndra.metric === base.metric, "champion trop peu joué");
  const strong = games.map(g => ({ ...g, metrics: { ...g.metrics, vision_per_min: { value: 2 } } })), vis = proposeFor(strong, "MIDDLE", { now: 5000, ambition: { type: "point", point: "vision" } }).goal;
  assert(vis && !vis.ambition_fit && vis.ambition_reason === "point-au-niveau" && vis.metric !== "vision_per_min", "point déjà au niveau");
  const top = proposeFor(games.map(g => ({ ...g, role: "TOP" })), "TOP", { now: 5000, ambition: { type: "point", point: "xp" } }).goal;
  assert(top && top.ambition_reason === "point-autre-poste", "point d'un autre poste");
  // Évaluation : seules les parties avec le champion comptent ; dix de suite sans lui arrêtent l'objectif sans verdict
  const on = { ...transition(ahri, "active", 6000) }, after = (n, c, from = 7000, v = 99) => Array.from({ length: n }, (_, i) => game(from + i, c, "MIDDLE", { [ahri.metric]: { value: ahri.metric === "xp_at_10" ? 9999 : v } }));
  const mixed = evaluateGoal(on, [...after(3, "Syndra"), ...after(3, "Ahri", 7010), ...games]);
  assert(!mixed.outcome && mixed.goal.progress.counted === 3 && mixed.evaluations.filter(r => r.reason === "autre-champion").length === 3, "parties d'un autre champion comptées");
  assert(evaluateGoal(on, [...after(4, "Syndra"), ...after(5, "Ahri", 7010), ...games]).outcome === "achieved", "objectif champion jamais validé");
  const gone = evaluateGoal(on, [...after(1, "Ahri"), ...after(RULES.championAway, "Syndra", 7010), ...games]);
  assert(gone.outcome === "inconclusive" && /autres champions/.test(gone.goal.progress.review), "objectif champion bloqué");
  assert([null, {}, { type: "rang", tier: "BOIS" }, { type: "point", point: "toString" }, { type: "champion", champion: "<x>" }, { type: "autre" }].every(a => cleanAmbition(a) === null), "ambition invalide acceptée");
  // Rang visé : ses repères, s'il est au-dessus du rang actuel ; sinon la règle d'origine (le rang juste au-dessus)
  const refs = { PLATINUM: { a: 1 }, DIAMOND: { a: 2 } }, riot = { call: async () => [{ queueType: "RANKED_SOLO_5x5", tier: "GOLD" }] };
  assert((await refsForPlayer(riot, {}, refs, { type: "rang", tier: "DIAMOND" })).target === "DIAMOND" && (await refsForPlayer(riot, {}, refs, { type: "rang", tier: "IRON" })).target === "PLATINUM" && (await refsForPlayer(riot, {}, refs)).target === "PLATINUM", "repères du rang visé");
  // Route : proposé → recalculé à la même place ; démarré → gardé, l'ambition attend le suivant
  const store = createStore(), pid = (await store.upsertPlayer({ puuid: "x", platform: "euw1" })).id, ctx = { store, riot: null };
  for (const g of games) await store.putMetrics(pid, g);
  const post = ambition => handleV1({ method: "POST", path: `/api/v1/players/${pid}/ambition`, body: { ambition } }, ctx), get = async () => (await handleV1({ method: "GET", path: `/api/v1/players/${pid}/goals/active` }, ctx)).body;
  assert((await post({ type: "x" })).status === 400, "ambition invalide acceptée par la route");
  const g1 = (await post({ type: "point", point: "farm-lane" })).body.goal, g2 = (await post({ type: "point", point: "vision" })).body.goal;
  assert(g1.status === "proposed" && POINTS["farm-lane"].includes(g1.metric) && g2.id === g1.id && g2.metric === "vision_per_min" && (await store.listGoals(pid)).length === 1, "objectif proposé non recalculé");
  await handleV1({ method: "POST", path: `/api/v1/players/${pid}/goals/${g2.id}/start` }, ctx);
  const g3 = (await post({ type: "champion", champion: "Ahri" })).body, now = await get();
  assert(g3.goal.metric === "vision_per_min" && now.goal.status === "active" && now.goal.target === g2.target && now.ambition.champion === "Ahri" && now.ambition.games === 18 && now.ambition.need === 15, "objectif en cours modifié par l'ambition");
  assert(latestAmbition(await store.listGoals(pid)).type === "champion", "ambition suivante perdue");
  // Découverte : mesures dès 5 parties, repère dès 10 ; aucune partie → réponse exploitable
  const diag = async n => { const s = createStore(), id = (await s.upsertPlayer({ puuid: "y", platform: "euw1" })).id; for (const g of games.slice(0, n)) await s.putMetrics(id, g); return (await handleV1({ method: "GET", path: `/api/v1/players/${id}/diagnostic` }, { store: s, riot: null })).body; };
  const [d0, d4, d7, d12] = [await diag(0), await diag(4), await diag(7), await diag(12)];
  assert(d0.need === 15 && d0.games === 0 && d4.games === 4 && !d4.skills.length && d7.skills.length && d7.skills.every(s => s.ref == null) && d12.skills.some(s => s.ref_text), "mesures du mode Découverte");
  return "point, champion et rang orientent le choix avec la même cible ; trop peu joué, déjà au niveau ou autre poste : le coach choisit et le dit ; objectif en cours intact ; 10 parties sans le champion : arrêt sans verdict ; Découverte dès 5 parties.";
});

await t("COACH-009/010 Conseils de l'objectif : geste mesuré, pas de fin de partie, même sélection sur le site et dans le tuteur", "fixture", async () => {
  const { tipsForGoal } = await import("../v1/tutor.mjs");
  const { CATALOG } = await import("../metrics.mjs");
  const u = (id, claim, themes, roles = ["all"], when = "En phase de lane.") => ({ id, status: "exploitable", claim, themes, roles, use: { when } });
  const units = [
    u("u-farm", "Selon X : last hit chaque sbire du canon avant d'échanger.", ["lane"]),
    u("u-ward", "Selon X : place ta ward quand ta vague est freezée devant sa tourelle.", ["vision", "vagues"]),
    u("u-baron", "Selon X : lance le Baron quand ta vague assiège une tourelle.", ["macro", "vagues"]),
    u("u-vague", "Selon X : pousse ta vague avant ton retour.", ["vagues"]),
    u("u-camps", "Selon X : enchaîne tes camps sans t'arrêter, full clear avant le premier gank.", ["jungle"], ["jungle"]),
  ];
  const ids = (metric, role) => tipsForGoal(units, { metric, role }, 9).map(x => x.id).join(",");
  assert(ids("cs_at_10", "MIDDLE") === "u-farm", `farm mid : ${ids("cs_at_10", "MIDDLE")}`);
  assert(ids("cs_at_10", "JUNGLE") === "u-camps", `farm jungle : ${ids("cs_at_10", "JUNGLE")}`);
  assert(ids("vision_per_min", "UTILITY") === "u-ward", `vision : ${ids("vision_per_min", "UTILITY")}`);
  // Le site (coach2.js) recopie les motifs du catalogue : ils doivent rester identiques
  const src = await readFile(join(ROOT, "coach2.js"), "utf8");
  const ctx = vm.createContext({});
  vm.runInContext(src.match(/const C2_V1_LATE[\s\S]*?\n};\n/)[0] + "this.T = C2_V1_TIPS;", ctx);
  for (const [k, c] of Object.entries(CATALOG)) {
    if (!c.kbMatch) continue;
    const f = ctx.T[k];
    assert(f && f.match.source === c.kbMatch.source && (f.avoid?.source ?? null) === (c.kbAvoid?.source ?? null) && f.themes.join() === c.kbThemes.join() && (f.matchRole?.JUNGLE?.source ?? null) === (c.kbMatchRole?.JUNGLE?.source ?? null) && (f.themesRole?.JUNGLE?.join() ?? null) === (c.kbThemesRole?.JUNGLE?.join() ?? null), `motifs différents sur le site pour ${k}`);
  }
  // Rotation sur le site : même objectif → mêmes conseils ; d'un objectif à l'autre, tous les conseils de premier rang finissent par sortir ;
  // un conseil d'un autre rang (tous postes, ou provisoire) ne passe jamais devant ceux du poste
  const fn = src.match(/\/\/ >>> conseils-objectif[\s\S]*?\/\/ <<< conseils-objectif/)[0];
  const pool = [1, 2, 3, 4, 5].map(i => u(`u-mid-${i}`, `Selon X : last hit n° ${i} sous tourelle.`, ["lane"], ["mid"]));
  pool.push(u("u-tous", "Selon X : last hit chaque sbire du canon.", ["lane"]), { ...u("u-prov", "Selon X : farm en priorité.", ["lane"], ["mid"]), status: "provisoire" });
  vm.runInContext(`const COACH = ${JSON.stringify({ units: pool })};\n${fn}\nthis.tips = c2V1Tips; this.quality = c2TipQuality;`, ctx);
  const shown = id => [...ctx.tips({ id, metric: "cs_at_10", role: "MIDDLE" })].map(x => x.id);
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const a = shown(`objectif-${i}`), b = shown(`objectif-${i}`);
    assert(a.length === 2 && a.join() === b.join(), "conseils instables pour un même objectif");
    assert(a.every(id => id.startsWith("u-mid-")), `conseil d'un autre rang affiché : ${a}`);
    a.forEach(id => seen.add(id));
  }
  assert(seen.size === 5, `rotation incomplète : ${[...seen]}`);
  vm.runInContext(`COACH.units.splice(2, 3)`, ctx);
  assert(shown("x").join() === "u-mid-1,u-mid-2", `sans choix, l'ordre habituel : ${shown("x")}`);
  // Mémoire des conseils (20/12) : avec l'historique du joueur, un conseil déjà montré ne revient qu'une fois tous les autres vus
  vm.runInContext(`COACH.units.length = 0; COACH.units.push(...${JSON.stringify(pool)})`, ctx);
  const past = [], all = [];
  for (let i = 0; i < 3; i++) {
    const g = { id: `cycle-${i}`, metric: "cs_at_10", role: "MIDDLE", created_at: i + 1 };
    const got = [...ctx.tips(g, past)].map(x => x.id);
    assert(got.length === 2 && got.join() === [...ctx.tips(g, past)].map(x => x.id).join(), "conseils instables avec un historique");
    assert(!got.some(id => all.includes(id)), `conseil remontré alors qu'il en restait de nouveaux (cycle ${i + 1}) : ${got}`);
    all.push(...got); past.push(g);
  }
  assert(new Set(all).size === 6 && all.slice(0, 5).every(id => id.startsWith("u-mid-")) && all[5] === "u-prov", `ordre de découverte : ${all}`);
  // 4e cycle : il ne reste qu'un conseil neuf (celui de tous les postes) ; le second est le plus anciennement vu
  const fourth = [...ctx.tips({ id: "cycle-3", metric: "cs_at_10", role: "MIDDLE", created_at: 4 }, past)].map(x => x.id);
  assert(fourth[0] === "u-tous" && all.slice(0, 2).includes(fourth[1]), `quand tout a été vu : ${fourth}`);
  // L'objectif en cours n'entre pas dans son propre historique ; un objectif plus récent non plus
  const g0 = { id: "cycle-0", metric: "cs_at_10", role: "MIDDLE", created_at: 1 };
  assert([...ctx.tips(g0, past)].map(x => x.id).join() === [...ctx.tips(g0, [])].map(x => x.id).join(), "l'historique postérieur change les conseils d'un ancien objectif");
  // Qualité : un conseil précis passe devant un conseil vague du même rang ; les signalements coûtent des points
  const precise = { ...u("u-a", "Selon X : last hit sous tourelle.", ["lane"], ["mid"]), use: { when: "Ta wave arrive sous ta tourelle avant 10 minutes et le canon est en vie.", how: ["Compte les coups de tourelle.", "Frappe après le deuxième coup si le sbire est un mêlée."], notWhen: "Si tu es zoné." } };
  const vague = { ...u("u-b", "Selon X : last hit mieux.", ["lane"], ["mid"]), use: { when: "Souvent.", how: [] } };
  const flagged = { ...precise, id: "u-c", flags: [{ code: "sur-generalisation" }, { code: "sur-generalisation" }, { code: "contenu-ancien" }] };
  assert(ctx.quality(precise) > ctx.quality(vague) + 20 && ctx.quality(precise) - ctx.quality(flagged) === 18, `qualité : ${ctx.quality(precise)} / ${ctx.quality(vague)} / ${ctx.quality(flagged)}`);
  vm.runInContext(`COACH.units.length = 0; COACH.units.push(...${JSON.stringify([vague, flagged, precise])})`, ctx);
  assert(shown("y")[0] === "u-a", `le conseil le plus précis d'abord : ${shown("y")}`);
  return "farm : seul le conseil de last hit (camps en jungle) ; ward, Baron et « pousse ta vague » écartés ; motifs identiques site/tuteur ; rotation des conseils d'un objectif à l'autre, stable pendant un cycle ; avec l'historique du joueur, aucun conseil remontré tant qu'il en reste de nouveaux ; le plus précis d'abord.";
});

await t("File de lecture : les vidéos qui comblent un manque des objectifs V1 passent devant, les saisons périmées reculent", "fixture", async () => {
  const { scoreVideo } = await import("../queue.mjs");
  const v = title => scoreVideo({ title, min: 15, age: 6, views: "100K" }, "B");
  assert(v("Why You SUCK at FARMING (And How to Fix It)") > v("Why You SUCK at Teamfights (And How to Fix It)"), "farm non prioritaire");
  assert(v("Complete Fullclear guide") > v("Complete Dragon guide"), "clear jungle non prioritaire");
  assert(v("NEW OP S14 JUNGLE PATH") < v("NEW JUNGLE PATH"), "saison périmée non pénalisée");
  return "farm, clear jungle et roam devant à qualité égale ; chemins de jungle d'anciennes saisons pénalisés.";
});

await t("Mode sans LLM : tuteur désactivé par défaut, aucun appel au modèle ni lecture du joueur sans offre payante autorisée", "fixture", async () => {
  const { chatHandler } = await import("../v1/tutor.mjs");
  const { handleV1 } = await import("../v1/api.mjs");
  const cfg = JSON.parse(await readFile(join(ROOT, "coach", "config.json"), "utf8"));
  assert(cfg.tutor?.llm === "off" && cfg.tutor.personalData === false, "tuteur activé par défaut dans la configuration");
  let calls = 0, reads = 0;
  const ask = async () => { calls++; return { phrases: [], conseils_cites: [], limites: "" }; };
  const ctx = { store: { getPlayer: async () => { reads++; return { id: "x" }; } } };
  const body = { player_id: "00000000-0000-0000-0000-000000000001", question: "Comment je progresse ?" };
  for (const config of [{}, { llm: "off" }, { llm: "on" }, { llm: "on", personalData: false }]) {
    const r = await chatHandler({ ask, config })(body, ctx);
    assert(r.status === 503 && r.body.error.code === "ia-desactivee", `tuteur actif avec ${JSON.stringify(config)}`);
  }
  assert(calls === 0 && reads === 0, "modèle appelé ou joueur lu alors que le tuteur est désactivé");
  const none = await handleV1({ method: "POST", path: "/api/v1/coach/chat", body }, { store: ctx.store });
  assert(none.status === 503 && none.body.error.code === "ia-desactivee", "route du tuteur sans réponse claire");
  return "configuration par défaut : tuteur désactivé ; aucune combinaison partielle ne l'active ; aucun appel au modèle, aucune donnée lue.";
});

await t("Rapport du test privé : cycles chronologiques, hasard, ancien moteur, avis des testeurs, aucun identifiant", "fixture", async () => {
  const { computeMetrics } = await import("../metrics.mjs");
  const NEWG = await import("../goals.mjs");
  const { pilotReport } = await import("../pilot-report.mjs");
  const G = (i, cs10, x = {}) => { const g = v1Game({ id: `EUW1_p${i}`, start: i, cs10, kills: 6, assists: 4, teamKills: 16, ...x }); return { ...computeMetrics(g.match, g.timeline, "p1"), start_ms: i }; };
  const tester = (evalCs, feedback) => {
    const base = Array.from({ length: 20 }, (_, i) => G(1000 + i, 55 + (i % 9), { deaths: 4 }));
    const { goal } = NEWG.proposeGoal([...base].reverse(), "MIDDLE", { now: 1500 });
    const fresh = evalCs.map((cs, i) => G(2001 + i, cs, { deaths: 4 }));
    const ev = NEWG.evaluateGoal(NEWG.transition(goal, "active", 2000), fresh, 2100);
    return { games: [...base, ...fresh], goals: [{ ...ev.goal, evaluations: ev.evaluations, feedback }], outcome: ev.outcome };
  };
  const a = tester([75, 76, 74, 77, 75], { relevance: 4, side_effects: ["stress"], comment: null });
  const b = tester([50, 51, 49, 52, 50], null);
  const r = pilotReport([a, b]);
  assert(r.testers === 2 && r.all.cycles === 2 && r.all.chronology_violations === 0, `cycles : ${JSON.stringify(r.all)}`);
  const rows = r.per_tester.flatMap(p => p.rows);
  assert(rows[0].outcome === a.outcome && rows[1].outcome === b.outcome && rows.every(x => x.baseline_games >= 15 && x.evaluated_games === 5), "résultats ou fenêtres mal relus");
  assert(rows.every(x => x.chance_mastery != null && x.old && "outcome" in x.old), "hasard ou ancien moteur absents");
  assert(r.all.feedback.answered === 1 && r.all.feedback.mean_relevance === 4 && r.all.feedback.side_effects.stress === 1, "avis du testeur mal compté");
  // Une évaluation qui commence avant la fin de la fenêtre de départ est signalée
  const leak = { ...a, goals: [{ ...a.goals[0], baseline_window: { ...a.goals[0].baseline_window, to_ms: 3000 } }] };
  assert(pilotReport([leak]).all.chronology_violations === 1, "fuite chronologique non signalée");
  const json = JSON.stringify(r);
  assert(!/puuid|p1|EUW1_/.test(json.replace(/"testeur-\d+"/g, "")) && r.per_tester[0].tester === "testeur-1", "identifiant de joueur ou de partie dans le rapport");
  return `2 testeurs pseudonymisés ; ${a.outcome} et ${b.outcome} relus avec leur fenêtre de départ et leurs 5 parties ; hasard et ancien moteur calculés ; avis compté ; fuite chronologique signalée ; aucun identifiant.`;
});

await t("Migration goals-2 : nouveaux états, contrôle chronologique en base, test privé (âge confirmé), suppression en cascade", "fixture", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`create schema auth; create table auth.users (id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$; create role anon nologin; create role authenticated nologin;`);
  await applyMigrations(db);
  const U = "00000000-0000-0000-0000-0000000000aa", P = "10000000-0000-0000-0000-0000000000aa";
  await db.exec(`insert into auth.users values ('${U}'); insert into public.players (id, puuid, platform, user_id) values ('${P}', 'puuid-x', 'euw1', '${U}');`);
  const goal = (id, status, extra = "") => db.exec(`insert into public.coaching_goals (id, player_id, metric, role, direction, baseline, target, version, status${extra ? ", " + extra.split("|")[0] : ""}) values ('${id}', '${P}', 'cs_at_10', 'MIDDLE', 'higher', 60, 65, 'goals-2', '${status}'${extra ? ", " + extra.split("|")[1] : ""})`);
  const fails = async fn => { try { await fn(); return false; } catch { return true; } };
  for (const st of ["improving", "stable", "needs_review"]) await goal(`g-${st}`, st);
  assert(await fails(() => goal("g-bad", "progressing")), "état inconnu accepté");
  // Activation avant la fin de la fenêtre de départ : refusée par la base
  assert(await fails(() => goal("g-leak", "active", "baseline_end_ms, active_at|2000000000000, to_timestamp(1000000000)")), "objectif activé avant la fin de sa fenêtre de départ");
  await goal("g-ok", "active", "baseline_end_ms, active_at, cycle, chain_id|1000000000000, to_timestamp(2000000000), 2, 'g-ok'");
  // Test privé : âge confirmé obligatoire ; retours supprimés avec l'objectif, objectifs avec le joueur
  assert(await fails(() => db.exec(`insert into public.pilot_testers (user_id, invited_by, consent_at, consent_version, age_confirmed) values ('${U}', 'Anthony', now(), 'test-1', false)`)), "testeur sans âge confirmé accepté");
  await db.exec(`insert into public.pilot_testers (user_id, invited_by, consent_at, consent_version, age_confirmed) values ('${U}', 'Anthony', now(), 'test-1', true);
    insert into public.pilot_feedback (goal_id, relevance, side_effects) values ('g-ok', 4, '{jeu-plus-passif}');`);
  await db.exec(`delete from public.players where id = '${P}'`);
  const left = (await db.query(`select (select count(*) from public.coaching_goals)::int g, (select count(*) from public.pilot_feedback)::int f`)).rows[0];
  assert(left.g === 0 && left.f === 0, "objectifs ou retours conservés après suppression du joueur");
  return "états improving / stable / needs_review acceptés, état inconnu refusé ; activation avant la fin du départ refusée par la base ; testeur sans âge confirmé refusé ; cascade jusqu'aux retours.";
});

await t("COACH-004 Stockage Supabase : même parcours que le serveur local, sur le vrai schéma (Postgres embarqué)", "fixture", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFile } = await import("node:fs/promises");
  const { createSupabaseStore } = await import("../v1/store-supabase.mjs");
  const { handleV1, createQueue, syncWorker } = await import("../v1/api.mjs");
  const db = new PGlite();
  await db.exec(`create schema auth; create table auth.users (id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$; create role anon nologin; create role authenticated nologin;`);
  await applyMigrations(db);
  // PostgREST minimal (ce que le stockage utilise) traduit en SQL sur le vrai schéma
  const objects = new Map();
  const rest = async (method, path, { body, prefer } = {}) => {
    const [table, qs = ""] = path.split("?");
    const params = [...new URLSearchParams(qs)];
    const vals = [], ph = v => { vals.push(v !== null && typeof v === "object" && !(Array.isArray(v) && v.every(x => typeof x === "string")) ? JSON.stringify(v) : v); return `$${vals.length}`; };
    const where = params.filter(([k]) => !["select", "order", "on_conflict"].includes(k)).map(([k, v]) => v.startsWith("eq.") ? `"${k}" = ${ph(v.slice(3))}` : v.startsWith("in.(") ? `"${k}" in (${v.slice(4, -1).split(",").map(ph).join(",")})` : "true").join(" and ") || "true";
    const order = params.find(([k]) => k === "order")?.[1];
    const orderSql = order ? ` order by "${order.split(".")[0]}" ${order.includes(".desc") ? "desc" : "asc"}${order.includes("nullslast") ? " nulls last" : ""}` : "";
    try {
      if (method === "GET") return (await db.query(`select * from public.${table} where ${where}${orderSql}`, vals)).rows;
      if (method === "DELETE") { await db.query(`delete from public.${table} where ${where}`, vals); return null; }
      if (method === "PATCH") { const sets = Object.entries(body).map(([k, v]) => `"${k}" = ${ph(v)}`).join(", "); return (await db.query(`update public.${table} set ${sets} where ${where} returning *`, vals)).rows; }
      const rows = Array.isArray(body) ? body : [body], cols = Object.keys(rows[0]);
      const conflict = params.find(([k]) => k === "on_conflict")?.[1];
      const sql = `insert into public.${table} (${cols.map(c => `"${c}"`).join(",")}) values ${rows.map(r => `(${cols.map(c => ph(r[c])).join(",")})`).join(",")}${conflict && prefer?.includes("merge-duplicates") ? ` on conflict (${conflict}) do update set ${cols.map(c => `"${c}" = excluded."${c}"`).join(", ")}` : ""} returning *`;
      return (await db.query(sql, vals)).rows;
    } catch (e) { throw Object.assign(new Error(e.message), { code: e.code === "23505" ? "conflit" : "supabase-erreur", status: e.code === "23505" ? 409 : 502 }); }
  };
  const store = createSupabaseStore({ rest, putObject: async (k, b) => objects.set(k, b), getObject: async k => objects.get(k) || null, deleteObjects: async keys => keys.forEach(k => objects.delete(k)) });
  let ids = Array.from({ length: 16 }, (_, i) => `EUW1_${300 + i}`);
  const games = {};
  const mk = (id, start, cs10) => { games[id] = v1Game({ id, start, cs10, deaths: 1, kills: 6, assists: 4, teamKills: 16 }); };
  ids.forEach((id, i) => mk(id, 1000 + (16 - i), 58 + (i % 7)));
  const counts = {};
  const riot = { call: async (route, p) => { counts[route] = (counts[route] || 0) + 1; return route === "account" ? { puuid: "p1", gameName: "Testeur", tagLine: "EUW" } : route === "matchIds" ? ids : route === "match" ? games[p.matchId].match : games[p.matchId].timeline; } };
  const ctx = { store, riot, references: null };
  ctx.queue = createQueue(syncWorker(ctx));
  const pid = (await handleV1({ method: "GET", path: "/api/v1/players/resolve", query: { riot_id: "Testeur#EUW", platform: "euw1" } }, ctx)).body.player_id;
  await handleV1({ method: "POST", path: `/api/v1/players/${pid}/sync` }, ctx); await ctx.queue.idle();
  await handleV1({ method: "POST", path: `/api/v1/players/${pid}/sync` }, ctx); await ctx.queue.idle();
  assert(counts.match === 16 && objects.size === 16, "parties téléchargées deux fois ou JSON bruts absents");
  // Ambition gardée dans la colonne extra, sans migration ; changer d'avis ne laisse pas l'ancien champion
  { const amb = async ambition => { await handleV1({ method: "POST", path: `/api/v1/players/${pid}/ambition`, body: { ambition } }, ctx); return (await handleV1({ method: "GET", path: `/api/v1/players/${pid}/goals/active` }, ctx)).body; };
    const name = (await store.listMetrics(pid))[0].champion, a = await amb({ type: "champion", champion: name }), b = await amb({ type: "libre" });
    assert(a.goal.champion === name && a.ambition.champion === name && a.ambition.games === 16 && b.ambition.type === "libre" && !b.goal.champion && b.goal.id === a.goal.id, "ambition perdue sur Supabase : " + JSON.stringify([a.ambition, b.ambition, b.goal.champion])); }
  const g = (await handleV1({ method: "GET", path: `/api/v1/players/${pid}/goals/active` }, ctx)).body.goal;
  assert(g?.status === "proposed" && g.metric === "cs_at_10", "objectif non proposé sur Supabase");
  const st = (await handleV1({ method: "POST", path: `/api/v1/players/${pid}/goals/${g.id}/start` }, ctx)).body.goal;
  assert(st.status === "active" && typeof st.active_at === "number", "démarrage mal enregistré");
  // Un deuxième objectif ouvert est refusé par l'index unique de la base
  let conflict = false; try { await store.putGoal(pid, { ...st, id: "autre", created_at: Date.now() }); } catch (e) { conflict = e.code === "objectif-multiple"; }
  assert(conflict, "deux objectifs ouverts acceptés par la base");
  const t0 = Date.now() + 1000, fresh = Array.from({ length: 5 }, (_, i) => `EUW1_${400 + i}`);
  fresh.forEach((id, i) => mk(id, t0 + i * 1000, st.target + 2));
  ids = [...fresh.reverse(), ...ids];
  await handleV1({ method: "POST", path: `/api/v1/players/${pid}/sync` }, ctx); await ctx.queue.idle();
  const prog = (await handleV1({ method: "GET", path: `/api/v1/players/${pid}/progress` }, ctx)).body;
  assert(prog.goals[0]?.outcome === "achieved" && prog.goals[0].evaluations.filter(e => e.counted).length === 5, "réussite non enregistrée sur Supabase");
  // Retour du testeur dans pilot_feedback, remplacé s'il est renvoyé
  for (const body of [{ relevance: 3, side_effects: ["stress"] }, { relevance: 5, side_effects: [] }])
    { const r = await handleV1({ method: "POST", path: `/api/v1/players/${pid}/goals/${g.id}/feedback`, body }, ctx); assert(r.status === 200, `retour refusé sur Supabase : ${JSON.stringify(r.body)}`); }
  const fbRow = (await handleV1({ method: "GET", path: `/api/v1/players/${pid}/progress` }, ctx)).body.goals[0].feedback;
  assert(fbRow?.relevance === 5 && fbRow.side_effects.length === 0, `retour mal relu sur Supabase : ${JSON.stringify(fbRow)}`);
  // Recalcul depuis le stockage des JSON bruts, sans Riot
  const { syncPlayer } = await import("../v1/sync.mjs");
  for (const m of await store.listMetrics(pid)) await store.putMetrics(pid, { ...m, metric_version: "ancienne" });
  const re = await syncPlayer({ store, riot, playerId: pid });
  assert(re.recomputed === 21 && counts.match === 21, "recalcul sans le JSON brut");
  // Une partie partagée avec un autre joueur inscrit garde son JSON brut ; les autres partent avec le joueur
  const kept = (await store.listMetrics(pid))[0];
  const other = await store.upsertPlayer({ puuid: "autre-joueur", platform: "euw1" });
  await store.putMetrics(other.id, { ...kept });
  const gone = (await store.getPlayer(pid)).puuid;
  await handleV1({ method: "DELETE", path: `/api/v1/players/${pid}` }, ctx);
  assert(objects.size === 1 && objects.has(`${kept.match_id}.json.gz`), `JSON bruts restants : ${objects.size}`);
  assert(!JSON.stringify(await store.rawMatch(kept.match_id)).includes(gone), "identifiants du joueur supprimé restés dans la partie partagée (Supabase)");
  assert((await db.query("select count(*)::int n from public.matches")).rows[0].n === 1, "parties orphelines conservées");
  await store.deletePlayer(other.id);
  assert(objects.size === 0, "JSON brut conservé après le dernier joueur");
  const left = (await db.query("select (select count(*) from public.match_metrics)::int + (select count(*) from public.coaching_goals)::int + (select count(*) from public.goal_evaluations)::int + (select count(*) from public.sync_jobs)::int + (select count(*) from public.pilot_feedback)::int n")).rows[0].n;
  assert(left === 0, "données restantes après suppression");
  await db.close();
  return "parcours complet sur le vrai schéma : 16 parties une seule fois, JSON bruts compressés, objectif proposé, démarré, réussi et archivé ; retour du testeur enregistré ; second objectif ouvert refusé par la base ; recalcul sans Riot ; suppression en cascade, JSON bruts compris (sauf parties partagées avec un autre joueur inscrit).";
});

await t("COACH-004 Worker : jeton vérifié, joueurs d'un autre compte invisibles, liaison unique, quotas, CORS", "fixture", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFile } = await import("node:fs/promises");
  const { createV1Worker, QUOTAS } = await import("../../worker/v1.mjs");
  const db = new PGlite();
  await db.exec(`create schema auth; create table auth.users (id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$; create role anon nologin; create role authenticated nologin;`);
  await applyMigrations(db);
  const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b";
  const C = "00000000-0000-0000-0000-00000000000c";
  await db.exec(`insert into auth.users values ('${A}'), ('${B}'), ('${C}');
    insert into public.pilot_testers (user_id, invited_by, consent_at, consent_version, age_confirmed) values ('${A}', 'Anthony', now(), 'test-1', true), ('${B}', 'Anthony', now(), 'test-1', true);`);
  const rest = async (method, path, { body, prefer } = {}) => {
    const [table, qs = ""] = path.split("?"), params = [...new URLSearchParams(qs)], vals = [];
    const ph = v => { vals.push(v !== null && typeof v === "object" ? JSON.stringify(v) : v); return `$${vals.length}`; };
    const where = params.filter(([k]) => !["select", "order", "on_conflict"].includes(k)).map(([k, v]) => v.startsWith("eq.") ? `"${k}" = ${ph(v.slice(3))}` : `"${k}" in (${v.slice(4, -1).split(",").map(ph).join(",")})`).join(" and ") || "true";
    try {
      if (method === "GET") return (await db.query(`select * from public.${table} where ${where}`, vals)).rows;
      if (method === "DELETE") { await db.query(`delete from public.${table} where ${where}`, vals); return null; }
      if (method === "PATCH") { const sets = Object.entries(body).map(([k, v]) => `"${k}" = ${ph(v)}`).join(", "); return (await db.query(`update public.${table} set ${sets} where ${where} returning *`, vals)).rows; }
      const rows = Array.isArray(body) ? body : [body], cols = Object.keys(rows[0]), conflict = params.find(([k]) => k === "on_conflict")?.[1];
      return (await db.query(`insert into public.${table} (${cols.map(c => `"${c}"`).join(",")}) values ${rows.map(r => `(${cols.map(c => ph(r[c])).join(",")})`).join(",")}${conflict && prefer?.includes("merge-duplicates") ? ` on conflict (${conflict}) do update set ${cols.map(c => `"${c}" = excluded."${c}"`).join(", ")}` : ""} returning *`, vals)).rows;
    } catch (e) { throw Object.assign(new Error(e.message), { code: e.code === "23505" ? "conflit" : "supabase-erreur", status: e.code === "23505" ? 409 : 502 }); }
  };
  // Faux Supabase Auth et faux Riot derrière le même fetch ; la clé Riot ne doit jamais apparaître dans une réponse
  const tokens = { "jeton-a": A, "jeton-b": B, "jeton-c": C };
  let authDown = false;
  const fetchImpl = async (url, o = {}) => {
    const ok = body => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });
    if (url.includes("/auth/v1/user")) { const id = tokens[(o.headers?.Authorization || "").replace("Bearer ", "")]; return id ? ok({ id }) : { ok: false, status: 401, json: async () => ({}) }; }
    if (url.includes("/riot/account/v1/")) return ok({ puuid: "puuid-a", gameName: "Testeur", tagLine: "EUW" });
    // Faux Supabase Auth (administration) : supprime le compte, la base fait le reste en cascade ; en panne sur demande
    if (url.includes("/auth/v1/admin/users/") && o.method === "DELETE") {
      if (authDown || o.headers?.Authorization !== "Bearer service") return { ok: false, status: 500, json: async () => ({}) };
      await db.query("delete from auth.users where id = $1", [url.split("/").pop()]);
      return ok({});
    }
    return ok([]);
  };
  const worker = createV1Worker({ fetchImpl, sb: { rest }, log: () => {} });
  const env = { RIOT_API_KEY: "CLE-SECRETE", SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_KEY: "service", PILOT_CODE: "MINDIFF-TEST" };
  const waits = [];
  const ctx = { waitUntil: p => waits.push(p) };
  const call = async (path, { token, method = "GET", body, origin = "https://anthonyloquet96-source.github.io" } = {}) => {
    const r = await worker(new Request(`https://w.dev${path}`, { method, headers: { Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" }, body: body ? JSON.stringify(body) : undefined }), env, ctx);
    const text = await r.text();
    assert(!text.includes("CLE-SECRETE") && !text.includes("service"), "secret dans une réponse");
    return { status: r.status, body: text ? JSON.parse(text) : null, headers: r.headers };
  };
  assert((await call("/api/v1/health")).status === 200, "santé");
  assert((await call("/api/v1/players/resolve?riot_id=Testeur%23EUW")).status === 401, "route sans jeton acceptée");
  assert((await call("/api/v1/players/resolve?riot_id=Testeur%23EUW", { token: "faux" })).status === 401, "faux jeton accepté");
  // Test privé : un compte valide hors de la liste des volontaires est refusé
  const outsider = await call("/api/v1/players/resolve?riot_id=Testeur%23EUW", { token: "jeton-c" });
  assert(outsider.status === 403 && outsider.body.error.code === "test-prive", "compte hors test privé accepté");
  // Inscription : bon code, âge et accord exigés ; l'ancien coach suit la même règle
  const { isTester, CONSENT_VERSION } = await import("../../worker/v1.mjs");
  const legacy = token => isTester(new Request("https://w.dev/api/coach/profile", { headers: token ? { Authorization: `Bearer ${token}` } : {} }), env, { fetchImpl, sb: { rest } });
  assert(!(await legacy("jeton-c")) && !(await legacy()) && (await legacy("jeton-a")), "ancien coach ouvert hors test privé");
  assert((await call("/api/v1/pilot/me", { token: "jeton-c" })).body.tester === false, "statut de testeur faux");
  assert((await call("/api/v1/pilot/join", { token: "jeton-c", method: "POST", body: { code: "MAUVAIS", age_confirmed: true, consent_version: CONSENT_VERSION } })).body.error.code === "code-invalide", "mauvais code accepté");
  assert((await call("/api/v1/pilot/join", { token: "jeton-c", method: "POST", body: { code: "mindiff-test", consent_version: CONSENT_VERSION } })).body.error.code === "accord-requis", "inscription sans âge confirmé");
  assert((await call("/api/v1/pilot/join", { token: "jeton-c", method: "POST", body: { code: " mindiff-test ", age_confirmed: true, consent_version: CONSENT_VERSION } })).status === 200, "inscription refusée");
  assert((await call("/api/v1/pilot/me", { token: "jeton-c" })).body.tester === true && (await legacy("jeton-c")), "inscription sans effet");
  for (let i = 0; i < QUOTAS.join; i++) await call("/api/v1/pilot/join", { token: "jeton-b", method: "POST", body: { code: "X" } });
  assert((await call("/api/v1/pilot/join", { token: "jeton-b", method: "POST", body: { code: "X" } })).status === 429, "code d'invitation devinable sans limite");
  const r = await call("/api/v1/players/resolve?riot_id=Testeur%23EUW", { token: "jeton-a" });
  assert(r.status === 200 && r.body.player_id, "résolution par A");
  const pid = r.body.player_id;
  // B ne peut ni lier le même compte Riot, ni lire, ni synchroniser, ni supprimer le joueur de A, ni interroger le tuteur sur lui
  assert((await call("/api/v1/players/resolve?riot_id=Testeur%23EUW", { token: "jeton-b" })).body.error.code === "compte-deja-lie", "compte Riot lié deux fois");
  for (const [path, method] of [[`/api/v1/players/${pid}/matches`, "GET"], [`/api/v1/players/${pid}/sync`, "POST"], [`/api/v1/players/${pid}`, "DELETE"]]) assert((await call(path, { token: "jeton-b", method })).status === 404, `${method} ${path} permis à un autre compte`);
  assert((await call("/api/v1/coach/chat", { token: "jeton-b", method: "POST", body: { player_id: pid, question: "?" } })).status === 404, "tuteur sur le joueur d'un autre");
  // A synchronise : 202 et traitement après la réponse (waitUntil)
  const s = await call(`/api/v1/players/${pid}/sync`, { token: "jeton-a", method: "POST" });
  assert(s.status === 202 && waits.length === 1, "synchronisation non différée");
  await Promise.all(waits);
  assert((await call(`/api/v1/jobs/${s.body.job_id}`, { token: "jeton-a" })).body.status === "done", "synchronisation non terminée");
  assert((await call(`/api/v1/jobs/${s.body.job_id}`, { token: "jeton-b" })).status === 404, "synchronisation d'un autre visible");
  // Quota quotidien de synchronisations ; CORS limité au site
  let last;
  for (let i = 0; i < QUOTAS.sync; i++) last = await call(`/api/v1/players/${pid}/sync`, { token: "jeton-a", method: "POST" });
  assert(last.status === 429 && last.body.error.code === "quota-sync", "quota de synchronisations absent");
  assert((await call("/api/v1/health", { origin: "https://pirate.example" })).headers.get("Access-Control-Allow-Origin") === "https://anthonyloquet96-source.github.io", "CORS ouvert à tous");
  await Promise.all(waits);
  // Suppression du compte : sans jeton refusée ; le compte, l'inscription au test et les données de jeu partent, les autres comptes restent
  const count = async (table, col, v) => Number((await db.query(`select count(*) n from ${table} where ${col} = $1`, [v])).rows[0].n);
  assert((await call("/api/v1/account", { method: "DELETE" })).status === 401, "suppression de compte sans jeton");
  authDown = true;
  const ko = await call("/api/v1/account", { token: "jeton-c", method: "DELETE" });
  assert(ko.status === 502 && ko.body.error.code === "suppression-compte" && (await count("auth.users", "id", C)) === 1, "panne d'authentification non signalée");
  authDown = false;
  assert((await call("/api/v1/account", { token: "jeton-c", method: "DELETE" })).status === 204, "suppression du compte C refusée");
  assert((await count("auth.users", "id", C)) === 0 && (await count("public.pilot_testers", "user_id", C)) === 0, "compte ou inscription de C encore là");
  assert((await count("public.players", "user_id", A)) === 1 && (await count("public.pilot_testers", "user_id", A)) === 1, "la suppression de C a touché A");
  assert((await call("/api/v1/account", { token: "jeton-a", method: "DELETE" })).status === 204, "suppression du compte A refusée");
  assert((await count("auth.users", "id", A)) === 0 && (await count("public.players", "user_id", A)) === 0 && (await count("public.pilot_testers", "user_id", A)) === 0, "données de A encore là");
  assert((await count("public.match_metrics", "player_id", pid)) === 0 && (await count("public.coaching_goals", "player_id", pid)) === 0, "mesures ou objectifs de A encore là");
  assert((await count("auth.users", "id", B)) === 1, "la suppression de A a touché B");
  await db.close();
  return "jeton vérifié par Supabase ; un autre compte ne voit, ne synchronise ni ne supprime le joueur ; compte Riot lié une seule fois ; synchronisation après la réponse ; quota quotidien ; CORS limité ; aucun secret dans les réponses ; suppression du compte : e-mail, inscription et données de jeu effacés, les autres comptes intacts.";
});

await t("COACH-002 Normaliseur sur de vraies parties anonymisées (cache privé)", "réel", async () => {
  const { normalizeMatch, participantAt, laneOpponent } = await import("../normalize.mjs");
  const { readdir, readFile } = await import("node:fs/promises");
  const { gunzipSync } = await import("node:zlib");
  const dir = new URL("../cache/timelines/", import.meta.url);
  const files = (await readdir(dir).catch(() => [])).filter(f => f.endsWith(".json.gz")).slice(0, 300);
  if (files.length < 50) throw Object.assign(new Error("ignoré : chronologies absentes du cache privé"), { skip: true });
  let games = 0, sure = 0, roles = 0, worst = 0;
  for (const f of files) {
    const g = JSON.parse(gunzipSync(await readFile(new URL(f, dir))).toString());
    const n = normalizeMatch(g.match, g.timeline);
    assert(n.timeline_status === "ok", `${f} : timeline jugée invalide`);
    assert(n.participants.every(p => Object.values(p).every(v => v === null || typeof v !== "number" || Number.isFinite(v))), `${f} : valeur non finie`);
    if (n.duration_s < 900) continue;
    games++;
    for (const p of n.participants) {
      const at = participantAt(g.timeline, p.participant_id, 600000);
      assert(at && at.cs != null, `${f} : état à 10:00 absent`);
      worst = Math.max(worst, at.precision_ms);
      if (p.role) { roles++; if (laneOpponent(n, p.participant_id).confidence === "haute") sure++; }
    }
  }
  assert(worst < 1000, `10:00 lue à ${worst} ms près`);
  assert(sure / roles > .95, `adversaire sûr dans seulement ${Math.round(100 * sure / roles)} % des cas`);
  return `${games} parties : 10:00 lue à ${worst} ms près au pire, adversaire de lane sûr pour ${Math.round(1000 * sure / roles) / 10} % des joueurs.`;
});

await t("Notifications : chiffrement Web Push (vecteur RFC 8291), signature VAPID, moments forts d'un match, rappels du coach", "fixture", async () => {
  const { encrypt, vapidHeader, b64u } = await import("../../worker/webpush.mjs");
  const N = await import("../../notif-events.mjs");
  const out = await encrypt("When I grow up, I want to be a watermelon", { keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" } },
    { asPublic: b64u.dec("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"), asPrivate: b64u.dec("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), salt: b64u.dec("DGv6ra1nlYgDCS1FRnbzlw") });
  assert(b64u.enc(out) === "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN", "chiffrement différent du vecteur RFC 8291");
  // Clé VAPID jetable : la signature se vérifie avec la clé publique annoncée
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = b64u.enc(await crypto.subtle.exportKey("raw", kp.publicKey)), d = (await crypto.subtle.exportKey("jwk", kp.privateKey)).d;
  const [, tok] = (await vapidHeader("https://fcm.googleapis.com/fcm/send/x", { publicKey: pub, privateKey: d, subject: "https://example.org/" })).match(/^vapid t=(.+), k=/);
  const [h, p, sig] = tok.split(".");
  assert(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, kp.publicKey, b64u.dec(sig), new TextEncoder().encode(`${h}.${p}`)), "signature VAPID invalide");
  // Match : début, games gagnées, match gagné, sans doublon
  const m = g => ({ strategy: { count: 3 }, teams: [{ id: "k", code: "KC", result: { gameWins: g[0] } }, { id: "c", code: "CFO", result: { gameWins: g[1] } }], games: [1, 2, 3].map(n => ({ number: n, state: n === g[2] ? "inProgress" : "completed" })) });
  let st = { wins: {}, game: null }, said = [];
  for (const s of [[0, 0, 1], [0, 0, 1], [1, 0, null], [1, 0, 2], [2, 0, null]]) { said.push(...N.matchEvents(st, m(s)).map(e => e.text)); st = N.matchState(m(s)); }
  assert(said.join(" | ") === "Le match commence : KC vs CFO (Bo3) | KC remporte la game 1 (1-0) | La game 2 commence : KC vs CFO (1-0) | KC remporte le match 2-0 !", said.join(" | "));
  // Partie : first blood avec le joueur, première tour, dragon, Baron, ace une seule fois ; PV max à 0 (avant le début) n'est pas un ace
  const P = (id, k = 0, hp = 100, max = 100) => ({ participantId: id, kills: k, currentHealth: hp, maxHealth: max });
  const fr = (bk, o = {}) => ({ blueTeam: { totalKills: bk, towers: o.t || 0, inhibitors: 0, barons: o.b || 0, dragons: o.d || [], participants: [P(1, bk), P(2), P(3), P(4), P(5)] }, redTeam: { totalKills: 0, towers: 0, inhibitors: 0, barons: 0, dragons: [], participants: [6, 7, 8, 9, 10].map(i => P(i, 0, o.ace ? 0 : 100, o.max ?? 100)) } });
  const meta = { blueTeamMetadata: { esportsTeamId: "k", participantMetadata: [{ participantId: 1, summonerName: "KC Canna" }] }, redTeamMetadata: { esportsTeamId: "c", participantMetadata: [] } };
  const teams = [{ id: "k", code: "KC" }, { id: "c", code: "CFO" }];
  const s0 = N.gameSnapshot([fr(0, { ace: true, max: 0 })]), s1 = N.gameSnapshot([fr(1, { t: 1, d: ["ocean"] })]), s2 = N.gameSnapshot([fr(4, { t: 1, d: ["ocean"], b: 1, ace: true })]);
  const e1 = N.gameEvents(s0, s1, meta, teams).map(e => e.text), e2 = N.gameEvents(s1, s2, meta, teams).map(e => e.text), e3 = N.gameEvents(s2, s2, meta, teams);
  assert(!s0.aced.red, "début de partie pris pour un ace");
  assert(e1.join(" | ") === "First blood : Canna (KC) | Première tour pour KC · Tours KC 1-0 CFO · Kills KC 1-0 CFO | KC prend le dragon de l'océan · Kills KC 1-0 CFO", e1.join(" | "));
  assert(e2.join(" | ") === "KC prend le Baron Nashor · Kills KC 4-0 CFO | ACE pour KC : les 5 joueurs de CFO sont morts · Kills KC 4-0 CFO | KC gagne un combat : 3 kills à 0", e2.join(" | "));
  // Niveau détaillé : le combat et chaque tour après la première sont marqués detail ; favoris toujours en détaillé
  const e4 = N.gameEvents(s2, N.gameSnapshot([fr(4, { t: 3, d: ["ocean"], b: 1, ace: true })]), meta, teams);
  assert(N.gameEvents(s1, s2, meta, teams).find(e => e.kind === "fight")?.detail && e4.length === 1 && e4[0].detail && e4[0].text === "KC détruit 2 tours · Tours KC 3-0 CFO · Kills KC 4-0 CFO", JSON.stringify(e4));
  assert(N.detailed("detaille", ["A"]) && N.detailed("essentiel", ["A", "KC"], ["KC"]) && !N.detailed("essentiel", ["A"], ["KC"]), "niveau de détail");
  assert(!e3.length, "événement répété");
  // Matchs suivis et rappels du coach
  assert(N.followed("big", "worlds", ["A", "B"]) && !N.followed("big", "lfl", ["A", "B"]) && N.followed("big", "lfl", ["Karmine Corp Blue", "B"], ["Karmine Corp Blue"]) && !N.followed("fav", "worlds", ["A", "B"]) && !N.followed("off", "worlds", ["A"]), "choix des matchs suivis");
  const g = { label: "CS à 10 min", role: "JUNGLE", target: "62", unit: "CS", status: "active", left: 2 };
  assert(N.coachMessage(g, 0) === "Encore 2 games pour ton objectif : CS à 10 min, vise 62 CS.", N.coachMessage(g, 0));
  assert(/jungle/.test(N.coachMessage(g, 1)) && /prêt/.test(N.coachMessage({ ...g, status: "proposed" }, 0)) && /t'attend/.test(N.coachMessage(null, 0)), "messages du coach");
  // Résumé du lundi : seulement si la dernière visite date de 3 jours au plus et qu'au moins une partie a été jouée
  const w = { at: 1000, games: 6, up: "Farm", work: "Vision", best: "8,1 / min", bestLabel: "Farm" };
  assert(N.weekMessage(w, 1000 + 864e5) === "6 parties en 7 jours. En progrès : Farm. Meilleure partie (Farm) : 8,1 / min. Ce qui coince encore : Vision.", N.weekMessage(w, 1000 + 864e5));
  assert(!N.weekMessage(w, 1000 + 4 * 864e5) && !N.weekMessage({ ...w, games: 0 }, 1000) && !N.weekMessage(null) && N.weekMessage({ at: 0, games: 1 }, 0, "en") === "1 game in 7 days.", "résumé de la semaine");
  return "chiffrement identique à la RFC 8291 ; VAPID vérifié ; début, games, match, first blood, tour, dragon, Baron, ace sans doublon ; niveau détaillé (tours, combats) ; rappels du coach ; résumé du lundi.";
});

await t("Synchronisation automatique : un testeur actif à la fois, seulement avec un objectif en cours", "fixture", async () => {
  const { autoSync } = await import("../../worker/v1.mjs");
  const P = n => `00000000-0000-0000-0000-00000000000${n}`;
  const db = {
    coaching_goals: [{ player_id: P(1), status: "active" }, { player_id: P(2), status: "evaluating" }, { player_id: P(3), status: "active" }, { player_id: P(4), status: "proposed" }],
    players: [1, 2, 3, 4].map(n => ({ id: P(n), user_id: `u${n}`, puuid: `puuid-${n}`, platform: "euw1" })),
    pilot_testers: [{ user_id: "u1", revoked_at: null }, { user_id: "u2", revoked_at: null }, { user_id: "u3", revoked_at: "2026-11-01" }, { user_id: "u4", revoked_at: null }],
  };
  const asked = [];
  const rest = { rest: async (method, path) => {
    const [table, qs = ""] = path.split("?"); const params = [...new URLSearchParams(qs)];
    if (method !== "GET") return [];
    // Le cycle de l'objectif lui-même est couvert par les autres tests : ici, seule la sélection du joueur compte
    if (table === "coaching_goals" && params.some(([k]) => k === "player_id")) return [];
    let rows = db[table] || [];
    for (const [k, v] of params) {
      if (v.startsWith("eq.")) rows = rows.filter(r => String(r[k]) === v.slice(3));
      else if (v.startsWith("in.(")) rows = rows.filter(r => v.slice(4, -1).split(",").includes(String(r[k])));
      else if (v === "is.null") rows = rows.filter(r => r[k] == null);
    }
    if (table === "players" && params.some(([k, v]) => k === "id" && v.startsWith("eq."))) asked.push(rows[0]?.id);
    return rows;
  } };
  let riotCalls = 0;
  const fetchImpl = async () => { riotCalls++; return { ok: true, status: 200, json: async () => [], text: async () => "[]", headers: { get: () => null } }; };
  const env = { RIOT_API_KEY: "k", SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_KEY: "s" };
  const seen = new Set();
  for (let h = 0; h < 4; h++) { asked.length = 0; const r = await autoSync(env, { sb: rest, fetchImpl, now: h * 36e5, log: () => {} }); assert(r && !r.more, "synchronisation automatique non faite"); seen.add(asked[0]); }
  assert(seen.size === 2 && seen.has(P(1)) && seen.has(P(2)), `joueurs synchronisés : ${[...seen].join(", ")}`);
  assert(riotCalls > 0, "aucun appel Riot");
  db.coaching_goals = [{ player_id: P(4), status: "proposed" }];
  assert((await autoSync(env, { sb: rest, fetchImpl, log: () => {} })) === null, "synchronisation sans objectif démarré");
  assert((await autoSync({ ...env, RIOT_API_KEY: "" }, { sb: rest, fetchImpl, log: () => {} })) === null, "synchronisation sans clé Riot");
  return "seuls les testeurs non révoqués avec un objectif démarré ou en évaluation ; un joueur par passage, à tour de rôle ; rien sans objectif ni sans clé.";
});

await t("Worker : données privées lues dans Supabase Storage (cache, rafraîchissement, panne)", "fixture", async () => {
  const { createDataLoader, FILES } = await import("../../worker/data.mjs");
  let calls = 0, fail = false, clock = 0;
  const fetchImpl = async url => { calls++; if (fail) return { ok: false, status: 503 }; const name = url.split("/").pop().replace(".json", ""); return { ok: true, status: 200, json: async () => (name === "manifest" ? { published: false, at: "t" } : { name, calls }) }; };
  const L = createDataLoader({ url: "https://sb", serviceKey: "k", fetchImpl, ttlMs: 1000, now: () => clock });
  const a = await L.get();
  assert(FILES.every(f => a[f]?.name === f) && a.manifest.published === false && calls === FILES.length + 1, "premier chargement");
  const b = await L.get();
  assert(b === a && calls === FILES.length + 1, "cache non utilisé");
  clock = 5000; fail = true;
  const c = await L.get(); await new Promise(r => setTimeout(r, 10));
  assert(c === a && (await L.get()).benchmarks?.name === "benchmarks", "ancienne version perdue pendant une panne");
  fail = false; clock = 10000; await L.get(); await new Promise(r => setTimeout(r, 10));
  assert((await L.get()).benchmarks.calls > FILES.length + 1, "pas de rafraîchissement après le TTL");
  const empty = await createDataLoader({}).get();
  assert(FILES.every(f => empty[f] === null), "sans configuration : null, pas d'exception");
  return "chargement unique, cache, ancienne version gardée en panne, rafraîchissement après le TTL, null sans configuration.";
});

// ---------- Rapport
const ok = results.filter(r => r.ok).length;
for (const r of results) console.log(`${r.skipped ? "–" : r.ok ? "✔" : "✘"} ${r.name} [${r.kind}]\n    ${r.detail}`);
const skipped = results.filter(r => r.skipped).length;
console.log(`\n${ok - skipped}/${results.length} tests réussis${skipped ? `, ${skipped} ignoré(s) faute de cache` : ""}.`);
await writeFile(join(ROOT, "coach/tests/last-run.json"), JSON.stringify({ at: new Date().toISOString(), ok, total: results.length, results }, null, 1));
await rm(join(ROOT, "coach/tests/tmp"), { recursive: true, force: true });
process.exit(ok === results.length ? 0 : 1);
