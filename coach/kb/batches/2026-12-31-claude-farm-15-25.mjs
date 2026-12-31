// Analyse par Claude Code (session du 31/12/2026) : farm entre 15 et 25 min (objectif « farm après la phase de lane »), demandé par Anthony.
// Recherche du 31/12 : aucune source solide ne traite précisément ce créneau pour Top et ADC. Deux pages de games.gg (guides ADC et Top)
// renvoient HTTP 403 : écartées, aucun contournement. Mobalytics : 403, écarté. Dignitas 2016 (Sunnzye) : trop ancien, non repris.
// Passages copiés tels quels depuis le texte réellement consulté (coach/cache/text, non republié), robots.txt vérifié.
const u = (content, n, x) => ({
  id: `u-cl-${content.replace(/^c-/, "")}-${n}`,
  patch: { known: false }, metaDependent: false, conditions: [], limits: [], mentions: [], champions: [],
  nature: "opinion", levelContext: "non-precise", usage: "reference",
  context: { queue: "solo", rank: "non précisé", region: "non précisé" },
  ...x,
  evidence: x.evidence.map(([locator, passage]) => ({ content, locator, lang: "en", passage })),
});
const M = "c-metabot-how-to-farm-minions", D = "c-dignitas-top-lead-combo";

export const sources = [
  { id: "metabot-guides", name: "metabot.gg — guides", author: "MetaBot.GG", url: "https://metabot.gg/en/league/guides", langs: ["en"], kind: "media", format: "article", roles: ["all"], champions: [],
    expertise: [{ claim: "Site de statistiques et de guides LoL ; guides signés par un rédacteur", evidence: "https://metabot.gg/en/league/guides/how-to-farm-minions", how: "vérifié le 2026-12-31 (HTTP 200, titre conforme) ; niveau de l'auteur non vérifié" }],
    access: { mode: "texte-integral", detail: "Article public, lecture autorisée (robots.txt). Ajout ciblé, pas de suivi automatique.", discovery: { type: "aucune" } },
    credibility: { level: "faible", why: "Média de statistiques, rédacteur sans niveau de jeu déclaré : principes à confirmer." },
    lastChecked: "2026-12-31", active: true, addedBy: "Claude Code 31/12/2026" },
];

export const contents = [
  { id: M, sourceId: "metabot-guides", url: "https://metabot.gg/en/league/guides/how-to-farm-minions", title: "How to Farm Minions in League of Legends", author: "Dakota Chinnick (MetaBot.GG)", published: "2026-07-24",
    learn: "Last hit, états de vague, repères de CS ; après la chute des tours, ramasser les vagues des lanes de côté entre les objectifs, sans rater un objectif pour un sbire." },
  { id: D, sourceId: "dignitas-articles", url: "https://dignitas.gg/articles/how-to-secure-victories-and-push-your-lead-through-top-lane", title: "How to Secure Victories and Push Your Lead Through Top Lane", author: "combo (Dignitas)", published: "2020-08-20",
    learn: "Top en avance : Héraut, camps adverses après avoir poussé, roams, split push. Seuls les camps après une vague poussée sont repris (le reste dépend des objectifs de 2020)." },
];

export const units = [
  u(M, 1, { roles: ["top", "mid", "bottom"], published: "2026-07-24", themes: ["vagues", "macro"],
    claim: "Selon MetaBot.GG : en milieu de partie, quand les tours tombent et que les lanes s'ouvrent, continue de ramasser les vagues des lanes de côté entre deux objectifs. Un objet qui nettoie une vague en quelques secondes (Tiamat, Hydre vorace, Shiv de Statikk) t'aide à farmer puis à rejoindre l'action suivante.",
    evidence: [["Farming Priorities by Game Phase — 14–25 min", "As turrets fall and lanes open up, keep collecting side-lane waves between objectives."], ["Farming Priorities by Game Phase — 14–25 min", "Pick up AoE waveclear items such as Tiamat , Ravenous Hydra , or Statikk Shiv so you can clear a wave in seconds and rotate to the next play."]],
    use: { when: "Milieu de partie, après la chute des premières tours, quand aucun objectif n'est à prendre tout de suite.", why: "Les sbires de fin de partie rapportent bien plus que ceux du début : une vague laissée, c'est de l'or perdu.", who: "Laners, surtout Top et ADC.", how: ["Regarde quelle lane de côté a une vague qui arrive.", "Va la prendre si aucun objectif n'arrive tout de suite.", "Une fois la vague nettoyée, reviens vers la prochaine action de ton équipe."],
      notWhen: "Quand ton équipe dispute un gros objectif ou un combat qu'elle peut gagner : laisse la vague et rejoins-la." } }),
  u(D, 1, { roles: ["top"], published: "2020-08-20", themes: ["vagues", "jungle"], levelContext: "non-precise",
    claim: "Selon combo (Dignitas) : en milieu de partie en Top, quand la tour 1 adverse est tombée et que tu as poussé ta vague jusqu'à la tour 2, ne reste pas devant sans pression : farme plutôt les camps adverses de ton côté de la carte, surtout depuis la face rouge.",
    evidence: [["Taking Enemy Jungle Camps", "Say you have taken the tier 1 turret and have pushed in the wave to the tier 2 turret."], ["Taking Enemy Jungle Camps", "Take the enemy jungle camps. Especially if you are on the red side, you can quickly take camps and leave without much threat"]],
    use: { when: "Milieu de partie en Top, ta vague est poussée jusqu'à la tour 2 adverse et ton adversaire est sous sa tour.", why: "Rester poussé t'expose aux ganks sans rien rapporter ; les camps te donnent de l'or en attendant la vague suivante.", who: "Tops en avance.", how: ["Pousse ta vague jusqu'à la tour adverse.", "Entre dans la jungle adverse de ton côté si le jungler adverse s'est montré ailleurs.", "Prends les camps, puis repars avant que le mid ou le jungler adverses arrivent."],
      notWhen: "Depuis la face bleue, la sortie est plus difficile : l'auteur conseille de ne prendre que les Krugs, ou de ne pas y aller si tu ne sais pas où est le jungler adverse." } }),
];
