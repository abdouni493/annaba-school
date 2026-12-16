# Écran des enseignants — ouverture rapide

> Portée : l'écran « Enseignants » mettait plusieurs secondes à s'ouvrir et
> gelait le navigateur pendant ce temps. Correction **côté application
> uniquement** : aucun changement de base de données, aucun SQL à exécuter, et
> **les montants affichés sont exactement les mêmes** qu'avant.

## Le problème

Chaque carte d'enseignant affiche le résumé de sa paie (mois clos à régler,
présences dues, part retenue, montant payable). Pour l'obtenir, l'écran lançait
le calcul **complet** de la paie de **tous** les enseignants, d'un seul bloc,
pendant l'affichage. Sur une grande école, cela gelait l'onglet plusieurs
secondes à chaque ouverture, et de nouveau à chaque présence pointée.

Le profilage de ce calcul a montré quatre causes :

- `dayKeyOf` (le jour local d'un horodatage) passait par `toLocaleDateString`,
  très lent, appelé des centaines de milliers de fois. C'était à lui seul
  environ **la moitié** du temps de calcul.
- Des recherches `db.X.find(...)` sur des tables entières (élèves,
  abonnements, présences, parts d'enseignant) étaient répétées pour chaque
  présence. Le calcul devenait quadratique.
- La dette de chaque élève était recalculée pour chaque mois de chaque emploi
  du temps où il figure.
- La fenêtre « Mois & emplois du temps », même **fermée**, recalculait la paie
  de l'enseignant sélectionné à chaque modification des données.

## Les corrections

1. **`lib/helpers.ts`**
   - `dayKeyOf` formate le jour lui-même et garde chaque réponse en mémoire.
   - Index par identifiant, attachés aux tableaux du magasin et jetés dès
     qu'il les remplace : `rowById`, `subscriptionOfSession`,
     `studentsOfSubscription`, `attendanceOfSession`, `teacherDuesOfSession`.
     Ces index donnent **la même réponse** que le `find` qu'ils remplacent, la
     première ligne qui correspond.
   - `groupSeancePosition` utilise un rang indexé et une recherche
     dichotomique.
2. **`lib/teacherMonths.ts`**
   - Un `PayrollMemo` garde la dette de chaque élève pour un calcul. Il est
     lié à **une** base : présenté avec une autre, il est ignoré.
   - Les présences d'un élève sont rangées par jour, au lieu d'être relues
     pour chaque part.
3. **`lib/teacherPayrollSummary.ts`** (nouveau) : les chiffres des cartes se
   calculent **en arrière-plan**.
   - Le calcul avance enseignant par enseignant, par courtes tranches : il
     rend la main au navigateur dès qu'une tranche dépasse 12 ms.
   - Les cartes s'affichent aussitôt, et les chiffres arrivent dans l'ordre de
     la grille.
   - Ils restent en mémoire tant que les données ne changent pas, donc revenir
     sur l'écran est instantané.
   - Pendant un recalcul, les anciens chiffres restent affichés, avec la
     mention « Mise à jour des chiffres de paie… ».
   - Ils sont liés au compte connecté : après un changement de compte, rien
     du compte précédent ne s'affiche.
4. **`components/pages/TeachersPage.tsx`**
   - Les acomptes, dépenses, absences et règlements sont lus en une passe pour
     toute la grille, au lieu de plusieurs passes par carte.
   - Les parts détaillées ne sont calculées que si la fiche ou le rapport est
     ouvert.
5. **`components/teachers/TeacherMonthsModal.tsx`** : la paie n'est calculée
   que fenêtre **ouverte**.
6. **`lib/utils.ts`** : `formatDA` et `formatAmount` réutilisent leurs
   formateurs `Intl.NumberFormat` au lieu d'en créer un par montant. Le
   résultat est identique.

## Mesures

Les mesures portent sur une école synthétique (aucune donnée réelle) :

- 30 enseignants ;
- 120 emplois du temps ;
- 2 400 élèves ;
- 7 200 versements ;
- 76 800 présences ;
- 76 800 parts d'enseignant.

Le navigateur est Chromium, sur un build de production servi en local. Tous
les appels à Supabase sont interceptés : aucune écriture n'est faite, et
aucune n'a été tentée.

Il y a deux échantillons par version, donnés tous les deux. Ce ne sont pas
des mesures de production : l'ordre de grandeur compte, pas la milliseconde.

| Scénario | Avant | Après |
|---|---:|---:|
| 1ʳᵉ visite : cartes visibles | 6,3 et 11,3 s | 4,2 et 4,8 s (attente du téléchargement) |
| 1ʳᵉ visite : tous les chiffres affichés | 16,3 et 22,8 s | 7,8 et 8,7 s |
| 1ʳᵉ visite : plus long gel de l'onglet | 6,5 et 7,6 s | 65 et 68 ms |
| 1ʳᵉ visite : temps de gel cumulé | 9,0 et 11,6 s | 0,12 et 0,30 s |
| Rechargement (copie locale) : cartes visibles | 8,8 et 19,3 s | 0,68 et 0,77 s |
| Rechargement : tous les chiffres affichés | 8,9 et 19,4 s | 1,7 et 1,9 s |
| Rechargement : plus long gel de l'onglet | 8,3 et 18,5 s | 0,16 et 0,22 s |

Le calcul de la paie de tous les enseignants, dans Node, sans l'écran (après :
avec la mémoire de la dette partagée entre les cartes, comme le fait l'écran) :

| École synthétique | Avant | Après |
|---|---:|---:|
| 20 enseignants, 1 200 élèves, 28 800 présences | 1 618 ms | 132 ms |
| 30 enseignants, 2 400 élèves, 76 800 présences | 6 480 ms | 323 ms |

## Vérification

- **Même résultat qu'avant.** La sortie complète du moteur de paie a été
  comparée avant et après chaque modification, sur les données de test et sur
  la grande école synthétique. La comparaison couvre :
  - `teacherEmplois`, `teacherDueRows`, `unpaidStudents` et `unlockedArrears`
    pour chaque enseignant ;
  - `studentDebtSummary`, `studentHasDebt`, `soldFor` et `enrollmentCycles`
    pour chaque élève.

  Elle est **identique**.
- **Nouveaux tests.**
  - `tests/payrollIndexes.test.ts` vérifie que `dayKeyOf` donne le même jour
    dans cinq fuseaux horaires, et que les index rendent la même réponse que
    `find`. Il vérifie aussi que la mémoire partagée de la dette ne change pas
    la paie.
  - `tests/teachersPageBackgroundPayroll.test.tsx` vérifie que les chiffres
    des cartes sont exactement ceux du calcul complet, qu'un changement de
    données les recalcule et qu'un changement de compte les isole.
- **Tests existants.** `tsc --noEmit` passe. La suite complète passe, à trois
  tests près, qui échouaient déjà avant ces changements avec le même message
  (`teacherMonths`, `teacherPayCases` et `teacherPayroll`, sur les enfants
  d'enseignant et la fermeture d'un mois). Ils ne sont pas touchés ici.
