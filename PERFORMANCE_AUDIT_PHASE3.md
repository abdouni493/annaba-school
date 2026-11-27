# Audit de performance — Phase 3 (parcours réel mesuré)

> Portée : rendre le démarrage et l'exploration des écrans rapides et fiables,
> **sans** toucher aux données métier, aux droits (RLS / matrice d'accès), aux
> calculs financiers, ni aux comportements fonctionnels. Mesuré au navigateur
> réel (Playwright) avec des fixtures **synthétiques** (aucune donnée client,
> aucun appel à la production).

## 1. Base de référence (avant toute modification)

Sur le `main` publié (`HEAD == origin/main`), à l'identique de la production :

| Contrôle | Résultat de départ |
|---|---|
| `next build` (webpack) | ✅ vert (TypeScript OK, 30 pages) |
| `npm test` (vitest) | **3 échecs préexistants**, 628 réussites |
| `npm run lint` | 90 erreurs / 52 avertissements (règles React 19 strictes ; le build ne s'en sert pas) |

**Les 3 échecs sont PRÉEXISTANTS** (présents sur `main`, pas introduits ici), tous
dans le même domaine « enfants de l'enseignant scolarisés sur son salaire » :

- `tests/teacherMonths.test.ts › le mois se ferme dès que son pack de séances a été tenu`
- `tests/teacherPayCases.test.ts › listent ce qu'ils ont étudié, mois en cours et arriérés séparés`
- `tests/teacherPayroll.test.ts › sa dette est listée emploi par emploi`

Ils touchent des **calculs financiers** : ils ne sont PAS « corrigés » dans une
passe de performance (risque de changer un résultat métier). Ils sont signalés,
et la Phase 3 n'en ajoute aucun : après modifications, **toujours exactement ces
3 échecs**, 631 réussites (les 3 nouveaux tests passent).

## 2. Mesure du parcours réel (Playwright, fixtures synthétiques)

Harnais existant `scripts/performance/` (transport 100 % intercepté, aucune
latence réseau simulée → mesure surtout le **CPU client** : requêtes, octets,
rendu). Entrée mesurée : `/students` (l'espace de travail complet, le plus lourd).

### Découverte : le coût dominant est le CPU de RENDU, pas le volume de données

| Scénario | clic→utilisable | recherche / frappe | CPU fil principal |
|---|---|---|---|
| 500 élèves, 10 000 lignes d'historique (**18 Mo**) | ~1,8 s | ~0,8 s | ~1,8 s |
| **5 000 élèves**, 1 000 lignes (**5,3 Mo**) | **~7,3 s** | **~2,4 s** | **~7,7 s** |

→ **18 Mo de données = 1,8 s ; 5 000 élèves = 7,3 s.** Le goulot n'est pas le
réseau ni la taille des données, mais le **rendu de milliers de cartes d'élèves**
(l'écran `Étudiants` peignait TOUTE la liste filtrée, et re-rendait tout à chaque
frappe de recherche).

### Hypothèses de l'audit **écartées par la mesure / le code**

- **Canaux temps réel par table** : le code **n'ouvre AUCUN canal temps réel**
  (`supabase.channel(...)` absent). Le rafraîchissement est une relecture ciblée.
- **Tempête de rafraîchissements de jeton** : client unique, `autoRefreshToken`,
  `onAuthStateChange` est un no-op sur le refresh (ne relit le profil qu'au
  changement de compte). Mesure : **0 requête d'arrière-plan** après 4 min d'onglet
  masqué puis réaffiché. Pas de tempête côté client.
- Ces deux points restent à confirmer **côté instance** (voir §6) : la durée
  d'expiration du JWT et la taille de compute sont des réglages Dashboard.

## 3. Correctif livré (mesuré, sûr) — fenêtrage de la liste d'élèves

`components/pages/StudentsPage.tsx` peint désormais la liste **par lots** (48
cartes), avec un bouton « Afficher plus ». C'est **exactement le motif déjà
employé — et testé — pour la Caisse** (`CashPage` : `visibleLimit`/`journalLimit`
+ `tests/cashHistoryRendering.test.tsx`). La seule grande liste qui ne l'avait pas
encore l'a maintenant.

**Rien n'est caché ni changé fonctionnellement** : la recherche, les filtres et
les totaux (puces « Tous / En dette / Solde faible / … ») portent toujours sur
**TOUS** les élèves ; seul le NOMBRE de cartes peintes est borné.

### Avant / après (mêmes fixtures, mêmes conditions, 2 répétitions)

| Scénario | clic→utilisable | recherche / frappe | CPU fil principal |
|---|---|---|---|
| 500 élèves / 1 k | 1233 → **921 ms** | 691 → **519 ms** | 1,64 → **0,69 s** |
| 500 élèves / 10 k (18 Mo) | 1809 → **1525 ms** | 780 → **521 ms** | 1,82 → **0,92 s** |
| **5 000 élèves** | **7318 → 975 ms** (−87 %) | **2512 → 525 ms** (−79 %) | **7,71 → 0,88 s** (−89 %) |

Rechargement « à chaud » (cache local) : ~450 ms (1 k) ; retour après 4 min : 0
requête d'arrière-plan.

## 4. Instrumentation durable (désactivée par défaut, sans donnée sensible)

`lib/perf/trace.ts` complète `getLastLoadDiagnostics()` :

- temps **clic sidebar → premier rendu** par écran ;
- fréquence des **rafraîchissements `/auth/v1/token`** ;
- requêtes **premier plan vs arrière-plan**, nombre et octets, par table/RPC ;
- requêtes simultanées, canaux temps réel.

**Confidentialité** : n'enregistre que méthode, hôte, **chemin** (nom de table /
RPC), taille et horodatages. **Jamais** de jeton, de valeur de filtre, de contenu
de ligne — la chaîne de requête est systématiquement retirée (test :
`tests/perfTrace.test.ts`). **Zéro coût tant qu'il n'est pas activé.**

Activation : `localStorage.setItem("altech-perf","1")` puis recharger, ou `?perf=1`.
Lecture : `window.__altechPerf()` dans la console.

## 5. Fichiers SQL (aucune modification de données)

- **`supabase/diagnostics/performance_read_only.sql`** — strictement lecture seule,
  **bloc par bloc** (l'éditeur SQL expire sur une instance chargée), `pg_catalog`
  plutôt qu'`information_schema`. Ajoute les contrôles d'**infrastructure** qui
  manquaient : taille de base (`pg_database_size`), **connexions vs
  `max_connections`**, requêtes longues, réglages (`statement_timeout`,
  `work_mem`…), publications temps réel, `pg_trgm`, plus tailles/index/bloat/RLS
  et `EXPLAIN` (sans `ANALYZE`).
- **`supabase/optimizations/performance_indexes.sql`** — uniquement des index
  **non destructifs, idempotents, gardés par vérification d'existence**
  table+colonnes. Ajoute l'index manquant pour le rafraîchissement « en direct »
  des présences : `idx_attendance_session_occurred (session_id, occurred_at)`
  (le filtre `session_id = X AND occurred_at ∈ [jour]` n'était couvert par aucun
  index existant). `CREATE INDEX CONCURRENTLY` (à lancer **séparément**, hors
  transaction) + variante non concurrente gardée (bloc `DO`) + `EXPLAIN` de
  validation + rollback `DROP INDEX CONCURRENTLY`.

> **Un index n'altère AUCUNE donnée** mais ajoute un objet et consomme CPU/disque
> pendant sa construction, et **ne réduit PAS** le volume JSON téléchargé (seuls
> la sélection de colonnes, la pagination et les agrégats serveur le font).

Les index déjà fournis (`supabase/migrations/2026-11-07_performance_indexes.sql`,
`supabase/phase2/03_targeted_indexes.sql`) restent à appliquer ; ce fichier ne les
redouble pas.

### Étapes exactes (à faire manuellement, hors heures de pointe, après sauvegarde)

1. SQL Editor → coller `performance_read_only.sql`, lancer **chaque bloc
   séparément**, conserver les sorties (surtout A1/A2 : taille et connexions).
2. Si la recherche « contient » du répertoire est lente et `pg_trgm` est
   disponible (bloc C1), envisager l'index trigram **commenté** du fichier.
3. Appliquer les migrations d'index existantes, puis
   `performance_indexes.sql` : lancer le `CREATE INDEX CONCURRENTLY` **seul**.
4. Vérifier avec l'`EXPLAIN` fourni (attendu : *Index Scan*, pas *Seq Scan*) et
   `select … from pg_index where not indisvalid` (attendu : 0).

## 6. Infrastructure Supabase (à vérifier côté instance — non accessible ici)

La leçon de l'app sœur (instance « nano » tombée à ~30 Mo par **saturation
CPU/connexions**, pas par le volume) tient : **les index seuls ne règlent pas une
saturation CPU/connexions.** Depuis le code, deux causes classiques sont
**écartées** (pas de canaux temps réel ; pas de tempête de jeton côté client). À
confirmer dans le Dashboard, en lecture seule :

- **Connexions** (bloc A2) : `count(*) pg_stat_activity` vs `max_connections`.
- **Compute** : Settings → Compute (taille « nano » ?).
- **Expiration JWT** : Authentication → Sessions. Une durée courte fait marteler
  `/auth/v1/token` (mesurable avec l'instrumentation du §4, compteur « jetons
  rafraîchis »).
- Recommandation, **avec preuves** : d'abord réduire la charge applicative (fait :
  rendu borné), puis augmenter la compute **si** A2/A4 montrent une vraie
  saturation.

## 7. Ce qui n'a **pas** été changé (et pourquoi)

- **Le chargement intégral de la base** (`readWholeDatabase`) reste tel quel.
  C'est le coût dominant à gros historique (18 Mo / 75 requêtes à 10 k lignes),
  mais le découpler proprement (lecture serveur paginée / agrégats par écran) est
  un **gros chantier à risque** : le miroir d'écriture suppose des collections
  COMPLÈTES (une ligne absente = suppression), et les tables d'historique
  alimentent des **figures financières** sur de nombreux écrans (Caisse, alertes
  du tableau de bord, fiches élève). Le faire sans base de validation réelle
  risquerait de fausses totales partielles — ce que la consigne interdit.
  **Recommandation** : prochaine phase dédiée, écran par écran, avec garde
  « données en cours de chargement » honnête (jamais un « 0 DA » affiché comme un
  total exact), validée sur préversion.
- Les helpers financiers (`soldFor`, `currentCycleIndex`, `studentDebt`…) ne sont
  pas refactorés (ils balaient des données de groupe inter-élèves : trop risqué).

## 8. Tests ajoutés

- `tests/studentsListWindowing.test.tsx` — la liste est bornée (48 cartes), le
  total reste affiché (120), « Afficher plus » agrandit la fenêtre, et le rendu
  **n'écrit ni ne supprime rien** dans le magasin (sûreté du miroir).
- `tests/perfTrace.test.ts` — le traceur est éteint par défaut et **ne fuit jamais**
  une valeur de filtre (rédaction de la query).

## 9. Vérifications

`next build` ✅ · `tsc --noEmit` ✅ · `lint` inchangé (90/52, = base) ·
`vitest` : 631 réussites, **toujours les 3 mêmes échecs préexistants**.
Mesures Playwright avant/après ci-dessus (reproductibles :
`node scripts/performance/browser.mjs <fixture> 3000 <variant> <out>`).

**Aucune donnée métier modifiée. Aucune opération sur la production. Les fichiers
SQL ne sont PAS exécutés automatiquement.**
