# État du projet : source de vérité

Ce fichier dit ce qui est fait et ce qui reste à faire, pour Anthony comme pour Claude.

**Règles**
1. Avant de dire « c'est fait » ou « il te reste à faire X », Claude lance `node --env-file=.env coach/etat.mjs`, puis lit ce fichier. La mémoire de Claude et les résumés de conversation ne comptent pas comme preuve.
2. Chaque ligne du registre a une date et une source : une entrée du journal, un constat automatique ou un message d'Anthony.
3. Quand une démarche est faite ou une décision prise, Claude met la ligne à jour dans le même commit que le travail.
4. Si ce fichier contredit la mémoire ou le journal, c'est la vérification la plus récente qui l'emporte. On corrige l'autre source tout de suite.

## Vérifié automatiquement

<!-- AUTO:début -->
_Vérifié automatiquement le 31/12/2026 21:33:59 par `coach/etat.mjs`._

| | Point | Constat |
|---|---|---|
| ✅ | Secrets dans .env | les 8 sont présents |
| ✅ | Clé Riot (.env) | acceptée par Riot |
| ✅ | Service en ligne (Worker) | répond ; secrets posés : Riot oui, Supabase oui |
| ✅ | Testeurs inscrits | 1 actif(s), 0 parti(s) |
| ⚠️ | Cycles d'objectif terminés | 0 terminé(s) ; en cours : 1 ; proposés pas encore commencés : 2 |
| ⚠️ | Clé Riot du Worker (preuve par l'usage) | dernière partie récupérée chez Riot : 26/12 00:23 |
| ✅ | Dernière partie évaluée pour un objectif | 26/12 00:23 |
| ✅ | Code publié | tout est sur main |
<!-- AUTO:fin -->

## Accès et comptes

| Statut | Point | Depuis | Source |
|---|---|---|---|
| ✅ Fait | Clé Riot **personnelle**, app 897844 « MINDIFF Coach - private test » : sans expiration, 100 requêtes / 2 min, autorisée pour un petit groupe privé ; description mise à jour le 04/11 puis le 05/11 par Claude (8 000 parties de référence, 50 parties par testeur, vérification chaque heure), puis le 20/12 (environ 20 900 parties, collectes du 27/10 au 20/12 refaites à chaque patch), vérifiée après chaque enregistrement | 26/10 | JOURNAL 26/10 |
| ✅ Fait | Clé Riot rangée dans `.env` et dans les secrets du Worker | 26/10 et 29/10 | JOURNAL 26/10 et 29/10 |
| ⏳ En attente de Riot | Clé de **production**, app 895430 : « Pending Review », aucun message de Riot. Description remplacée le 03/11 par Claude, à la demande d’Anthony (texte de `coach/riot-mise-a-jour-2026-11-03.md`), vérifiée après enregistrement. Seulement pour l’ouverture au public | 03/11 | portail Riot |
| ✅ Fait | Projet Supabase (gratuit, Irlande), migrations appliquées, « Confirm email » désactivé | 26/10 au 29/10 | JOURNAL |
| ✅ Fait | Déploiement automatique du Worker à chaque publication (jeton Cloudflare dans GitHub) | 01/11 | JOURNAL 01/11 et 03/11 |
| ❌ Bloqué | Facturation Google (génération d'images, de vidéos et de musique par IA) : décision d'Anthony, payant | — | mémoire DA 28/10 |

Les testeurs n'ont **pas** besoin de clé Riot. Ils ont besoin du **code d'invitation** (`PILOT_CODE` dans `.env`). La clé Riot ne se partage avec personne.

## Décisions

| Décision | Date | Source |
|---|---|---|
| Tout ce que voient les testeurs vient de la clé personnelle ; plus aucune donnée de la clé de développement dans le produit. On déclare à Riot ce qui tourne réellement | 03/11 | message d’Anthony |
| Garder pour l’instant les anciennes parties de la clé de développement dans le cache local (non utilisées) | 03/11 | message d’Anthony |
| Fait le 04/11 : repères par rang, fiches champions, builds, repères Diamant+ et par champion recalculés avec la clé personnelle (2 300 parties) et mis en ligne ; anciens repères de la clé de développement retirés de Supabase (sauvegarde locale) | 04/11 | JOURNAL 04/11 |
| Fait le 05/11 : collecte Diamant+ (8 000 parties au total), tout recalculé ; 121 couples champion + poste avec leurs propres repères | 05/11 | JOURNAL 05/11 |
| Fait le 05/11 : mention légale Riot en bas de chaque page du site, avec le lien vers la confidentialité (vérifiée sur ordinateur et à 390 px de large, pas cachée par la barre du bas) | 05/11 | JOURNAL 05/11 |
| Fait le 06/11 : « Veille du coach » réparée (en panne depuis le 04/11, faute de frappe dans `coach/ddragon.mjs` révélée par le patch 16.22) ; relance du 06/11 réussie | 06/11 | JOURNAL 06/11, run GitHub 42224104221 |
| Fait le 05/11 : tour du site public (13 pages, LoL et Valorant) : aucune erreur, aucune image cassée, aucun texte « undefined » ; mention légale en ligne. Restent 2 points de finition (voir « Ce qui attend Anthony ») | 05/11 | tour du site par Claude |
| Fait le 23/11 : collecte Diamant+ 26.23 terminée (15 000 parties en cache), builds et fiches champions sur le patch 16.23, repères recalculés et envoyés. Règle : patch le plus récent avec au moins 3 000 parties. À refaire à chaque patch | 23/11 | JOURNAL 23/11 |
| Fait le 10/11 : 13 conseils de joueurs professionnels ajoutés (jungle et mid), 940 exploitables sur 1 315 ; brouillons `docs/RGPD.md` et `docs/TEST-PRIVE.md` | 10/11 | JOURNAL 10/11 |
| Fait le 10/11 : documentation de référence (`docs/`, 6 fichiers) remise à jour, elle datait du 01/11. Données privées hors du Worker : fait le 01/11, revérifié le 10/11 (bucket privé, fichiers du 05/11) | 10/11 | JOURNAL 10/11 |
| Fait le 10/11 : série de contrôle des conseils sur texte : 927 conseils exploitables sur 1 302 (+56), règles v1.4 (kit relu sur la version actuelle). Restent 330 provisoires, dont 296 attendent une réécoute de l'extrait vidéo par Gemini (6 par passage de la veille) | 10/11 | JOURNAL 10/11 |
| Fait le 08/11 et le 10/11 : tour complet du site public (français et anglais), 4 bugs corrigés ; puis l'ancienne adresse des stratégies LoL renvoyée au nouveau coach. Pas vérifié : affichage sur téléphone, espace testeur connecté | 10/11 | JOURNAL 08/11 et 10/11 |
| Fait le 20/12 : batterie de simulation `coach/simulate.mjs` (800 joueurs inventés, 12 cycles). Défaut corrigé : après un échec ou une alerte, un Top ou un ADC ne recevait plus jamais d'objectif ; la mise de côté dure maintenant 10 parties au poste. | 20/12 | JOURNAL 20/12 (soir) |
| Fait le 20/12 : séance avec ChatGPT (brief + 839 conseils). 9 conseils corrigés et 1 retiré après relecture des sources ; sous un objectif, conseils classés par qualité et jamais remontrés tant qu'il en reste de nouveaux (simulation : 2 conseils déjà vus 33 % → 2 %). Pas vérifié : l'affichage dans l'espace connecté. Propositions design, produit et Riot de ChatGPT : à décider avec Anthony | 20/12 | JOURNAL 20/12 (nuit) |
| Fait le 31/12 : « wards adverses détruites » ne montre plus que des conseils sur la destruction de wards (3 dans la base au lieu de 68 sur la pose) ; ambition « champion » et « Apprendre sur 10 parties » réunies (choisir l'un lance l'autre) ; bouton « ? » rangé dans la barre du haut (il recouvrait « Tout voir ») ; page de confidentialité complétée (ambition, apprentissage) ; veille : vérifications d'une même vidéo groupées en une demande Gemini, passage toutes les 3 h au lieu de 6 h ; 2 conseils sourcés sur le farm entre 15 et 25 min. Vu en mode démo, pas avec un vrai compte | 31/12 | JOURNAL 31/12 |
| Fait le 01/01 : « Supprimer mon compte » accessible à toute personne connectée (avant : seulement une fois un Riot ID relié) et navigateur vidé à la suppression ; phrase fausse corrigée sous la saisie du Riot ID ; accord Cloudflare : rien à signer ; contrôle des secrets (aucun dans le dépôt ni son historique) et de la base (un inconnu ne lit rien) | 01/01 | JOURNAL 01/01 |
| Fait le 20/12 : collecte Diamant+ 26.24 terminée (18 500 parties en cache), builds, fiches champions et repères sur le patch 16.24, envoyés au service. Texte de la clé personnelle mis à jour sur le portail Riot et relu après enregistrement | 20/12 | JOURNAL 20/12 (fin) |

## Ce qui attend Anthony

| Point | Depuis | Source |
|---|---|---|
| Inviter les testeurs : 1 seul compte est inscrit au test privé (3 comptes joueurs reliés). Leur donner le code d'invitation | 03/11 | constat automatique |
| Faire démarrer les testeurs : « Je commence » sur l'objectif proposé, puis 5 ranked (2 objectifs proposés pas commencés, 1 en cours sans partie évaluée depuis le 28/10) | 03/11 | constat automatique |
| Documents RGPD : registre des traitements et durée de conservation | 03/11 | JOURNAL 03/11 |
| Décision sur le tuteur | 03/11 | JOURNAL 03/11 |
| Site, avant la relecture de Riot : tuile Valorant « Bientôt » : la garder ou la cacher. (Tier list Ranked : mise à jour le 07/11 sur le patch 26.22 à la demande d'Anthony, voir JOURNAL 07/11 ; à refaire à chaque patch) | 05/11 | tour du site par Claude le 05/11 |
| Avant d'inviter les testeurs : faire le tour de l'espace connecté sur ton téléphone (format téléphone vu par Claude le 01/01 en mode démo seulement) et relire `docs/TEST-PRIVE.md` (message d'invitation, guide) | 10/11 | JOURNAL 10/11 et 01/01 |
| Clé de production (app 895430) : toujours « Pending Review ». Ticket envoyé au support développeurs de Riot le 22/12 (demande n° 142250184) : attendre la réponse et la lire sur « My Tickets » | 22/12 | `coach/riot-ticket-relecture-2026-12-20.md`, JOURNAL 22/12 |
| Site : esport arrêté au Play-In des Worlds (19/10). À la reprise de la saison (janvier), décider comment remettre le calendrier. La tier list Ranked est à jour au 20/12 (patch 26.24) ; à refaire à chaque patch | 20/12 | JOURNAL 20/12 |
| Essayer « Supprimer mon compte » avec un compte jetable (jamais vérifié sur un vrai compte). Décider : date de fin du test, adresse de contact | 23/11 | `docs/RGPD.md` § 5, JOURNAL 23/11 et 01/01 |
| Clé de production : choisir comment Riot pourra essayer le coach (code de démonstration envoyé par message sur le portail, ou vidéo du parcours) | 05/11 | règles Riot lues le 05/11 (developer.riotgames.com/docs/lol) |

## Ce qui attend Claude

| Point | Depuis | Source |
|---|---|---|
| ~~Top et ADC : seulement des objectifs de farm.~~ **Décidé le 06/11 par Anthony : on garde le farm pour Top et ADC** (control ward écartée : peu de lien avec la victoire). Rouvrir seulement avec les retours des testeurs. Diagnostic du 06/11 : les autres objectifs (morts avant 14 min, premier objet, or qui dort, wards détruites) sont suspendus ou trop peu stables d'une partie à l'autre ; série Top/ADC clé personnelle faite le 06/11 (80 joueurs) : meilleur candidat « au moins une control ward avant 20 min ». **Attend l'accord d'Anthony** pour l'ouvrir à Top et ADC | 03/11 | JOURNAL 06/11 |
| Filtrer les articles de paris dans les actus (proposé, sans réponse d'Anthony). Vérifié le 05/11 : aucun article de paris, seulement l'équipe « Betclic Apogee » | 03/11 | conversation |
| Clé de production : après la décision d’Anthony, préparer l’accès de Riot, ajouter le lien du site à la description de l’app 895430 et la recoller | 05/11 | règles Riot lues le 05/11 |
| À chaque nouveau patch : relancer la collecte Diamant+ (`coach/timelines.mjs`, environ 4 h) puis la chaîne de recalcul, et mettre à jour le texte Riot si le total change | 10/11 | JOURNAL 10/11 (soir) |
| ✅ Fait le 20/12 : coach en tête de l'accueil, symbole et animations du coach (fluidité à voir sur un vrai téléphone) ; plan de pub écrit dans docs/PLAN-PUB.md, rien de produit | 20/12 | JOURNAL 20/12 (le coach en tête) |
| ✅ Fait le 20/12 : ambition du joueur, mode Découverte, suivi après chaque partie (pas encore vu avec un vrai compte connecté) | 20/12 | JOURNAL 20/12 (ambition) |
| Farm entre 15 et 25 min : 2 conseils ajoutés le 31/12, mais aucune source solide sur le farm des camps par un ADC ni sur « ne pas perdre de farm en groupant ». Chercher une source de coach récente | 31/12 | JOURNAL 31/12 |
| Après les premiers cycles terminés : bilan chiffré « le coach aide-t-il à progresser ? » (critère de Riot : aider les joueurs de façon mesurable) | 05/11 | developer.riotgames.com/docs/portal |
