# Ticket au support Riot : où en est la relecture de l'app 895430 ? (brouillon du 20/12/2026)

**Envoyé le 22/12/2026** (demande n° 142250184, Anthony connecté ; date écrite : « since at least October 26, 2026 »). Brouillon d'origine : **à envoyer par Anthony**, connecté à son compte : https://support-developer.riotgames.com → « Create a Ticket » (ou « Submit a request »). Claude ne l'envoie pas.

## Pourquoi
- Portail lu le 20/12 : App 895430 « MINDIFF » toujours « Pending Review », onglet Messages vide.
- La demande est en attente depuis octobre 2026 (date exacte du dépôt à vérifier par Anthony sur le portail avant l'envoi).
- Les règles de Riot demandent un produit que Riot peut essayer. Le coach est fermé (test privé sur invitation) : Riot ne peut pas le voir sans un accès. Le ticket propose donc un accès de démonstration ou une vidéo, au choix de Riot.

## À décider par Anthony avant l'envoi
- Vérifier la date de dépôt et la remplacer dans le texte (`[date]`).
- La phrase sur le test privé dit la vérité du 20/12 : le test est ouvert mais n'a pas encore de cycle terminé. Si des testeurs ont été invités entre-temps, mettre les chiffres à jour (`node --env-file=.env coach/etat.mjs`).

## Objet
```
Production key application 895430 (MINDIFF) - review status
```

## Message
```
Hello,

Our production key application, App ID 895430 (MINDIFF, https://anthonyloquet96-source.github.io/mindiff/), has been in "Pending Review" since [date]. The Messages tab of the application is empty, so I would like to check that nothing is missing on our side.

MINDIFF is a free French-language League of Legends companion: esports, patch and meta information, and a post-game coach that gives the player one measurable goal at a time (for example CS at 10 minutes) and evaluates it on their next 5 ranked games.

The coach is currently in a closed, invitation-only test under our approved personal key (App ID 897844), so it is not visible on the public site without an account. The test is open but still at an early stage: it has not produced completed goal cycles yet.

Two questions:
1. Is there anything you need from us to move the review forward?
2. Would you prefer a demo account for the closed coach, or a short video of the full coaching flow? I can provide either.

Thank you for your time.

Anthony
```
