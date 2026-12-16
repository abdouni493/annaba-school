"use client";

/**
 * LES CHIFFRES DES CARTES D'ENSEIGNANTS — calculés sans bloquer l'écran.
 *
 * Chaque carte affiche ce que la paie de l'enseignant doit encore : mois clos
 * à régler, présences dues, part retenue, montant payable. C'est le calcul
 * complet de la paie (`teacherEmplois`), enseignant par enseignant : sur une
 * grande école, le faire d'un bloc pendant le rendu gelait l'écran plusieurs
 * secondes à chaque ouverture — et de nouveau à chaque présence pointée.
 *
 * Il se fait donc ICI, hors du rendu :
 *   · la page s'affiche aussitôt, les cartes d'abord ;
 *   · les chiffres se calculent par petites tranches qui rendent la main au
 *     navigateur entre deux enseignants (défilement et saisie restent fluides) ;
 *   · le résultat est GARDÉ tant que les données ne changent pas : revenir sur
 *     l'écran est instantané ;
 *   · quand les données changent, les anciens chiffres restent affichés le
 *     temps que les nouveaux soient prêts — l'écran ne clignote pas ;
 *   · ils appartiennent au compte connecté : après un changement de compte,
 *     rien de ce qui a été calculé pour le précédent ne s'affiche.
 *
 * Le calcul lui-même est exactement celui des écrans de paie : rien n'est
 * approché, seul le moment où il se fait change.
 */

import { useEffect, useSyncExternalStore } from "react";
import type { Database } from "@/lib/store/data";
import { COLLECTION_ORDER } from "@/lib/supabase/tables";
import {
  payrollMemo,
  teacherEmplois,
  unpaidStudents,
  type PayrollMemo,
} from "@/lib/teacherMonths";

/** Ce qu'une carte d'enseignant affiche de sa paie. */
export interface TeacherPayrollSummary {
  /** ce qui peut lui être réglé aujourd'hui */
  payable: number;
  /** la part retenue parce que des élèves n'ont pas payé */
  withheld: number;
  /** mois clos qui lui doivent encore quelque chose */
  closed: number;
  /** ses emplois du temps */
  running: number;
  /** élèves en impayé sur ses emplois */
  debtors: number;
  /** présences encore dues — celles reconstituées comprises */
  dues: number;
}

/** Le résumé d'UN enseignant — le calcul complet de sa paie, ramené à la carte. */
export function summarizeTeacherPayroll(
  db: Database,
  teacherId: string,
  memo: PayrollMemo = payrollMemo(db),
): TeacherPayrollSummary {
  const emplois = teacherEmplois(db, teacherId, memo);
  return {
    payable: emplois.reduce((s, e) => s + e.payable, 0),
    withheld: emplois.reduce((s, e) => s + e.withheld, 0),
    closed: emplois.reduce(
      (s, e) => s + e.months.filter((m) => m.state === "done" && m.payable > 0).length,
      0,
    ),
    running: emplois.length,
    debtors: unpaidStudents(emplois).length,
    dues: emplois.reduce(
      (s, e) => s + e.months.reduce((n, m) => n + m.dues.filter((d) => !d.paid).length, 0),
      0,
    ),
  };
}

// ---------------------------------------------------------------------------
// Le calcul en arrière-plan
// ---------------------------------------------------------------------------

/**
 * Toutes les données de l'école. Les chiffres d'une carte en dépendent de près
 * ou de loin (présences, versements, règlements, emplois du temps…) : ils sont
 * refaits dès que l'UNE d'elles change, et jamais resservis sur des données
 * qui ne sont plus celles affichées. Le magasin remplace un tableau à chaque
 * modification (il ne le modifie jamais en place) : comparer les références
 * suffit.
 */
const DATA_KEYS = ["school", ...COLLECTION_ORDER] as (keyof Database)[];

function dataRefs(db: Database): unknown[] {
  return DATA_KEYS.map((key) => db[key]);
}

function sameRefs(a: readonly unknown[] | null, b: readonly unknown[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Ce que l'écran lit : les chiffres connus, et les données qu'ils décrivent. */
export interface TeacherPayrollSnapshot {
  summaries: ReadonlyMap<string, TeacherPayrollSummary>;
  /** les données dont TOUS ces chiffres sont issus — null tant qu'un calcul court */
  refs: readonly unknown[] | null;
  /** le compte pour lequel ils ont été calculés */
  account: string | null;
}

interface Job {
  account: string | null;
  refs: unknown[];
  db: Database;
  memo: PayrollMemo;
  queue: string[];
  results: Map<string, TeacherPayrollSummary>;
  lastPublish: number;
}

/** Une tranche de calcul ne garde pas la main plus longtemps que cela. */
const SLICE_MS = 12;
/** Pendant un long calcul, les chiffres déjà prêts s'affichent à ce rythme. */
const PUBLISH_EVERY_MS = 250;

/**
 * Rendre la main au navigateur entre deux tranches, sans attendre : un
 * `setTimeout(0)` répété est ralenti à 4 ms par les navigateurs, ce qui
 * allongeait inutilement le calcul. Un message posté sur un `MessageChannel`
 * passe dès que le navigateur a traité ce qui attendait (affichage, clics,
 * frappe) — c'est ce que fait l'ordonnanceur de React.
 */
let channel: MessageChannel | null = null;
/** Une tranche est déjà programmée — il n'y en a jamais deux à la fois. */
let tickPending = false;

/** Programme la prochaine tranche du calcul en cours. */
function wake(): void {
  if (tickPending || !job || job.queue.length === 0 || listeners.size === 0) return;
  tickPending = true;
  if (typeof MessageChannel === "undefined") {
    setTimeout(step, 0);
    return;
  }
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = step;
  }
  channel.port2.postMessage(null);
}

const EMPTY: TeacherPayrollSnapshot = { summaries: new Map(), refs: null, account: null };
let snapshot: TeacherPayrollSnapshot = EMPTY;
let job: Job | null = null;
const listeners = new Set<() => void>();

function publish(next: TeacherPayrollSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function step(): void {
  tickPending = false;
  const current = job;
  // Personne ne regarde plus l'écran : le calcul attend qu'on y revienne.
  if (!current || current.queue.length === 0 || listeners.size === 0) return;
  const started = performance.now();
  while (current.queue.length > 0 && performance.now() - started < SLICE_MS) {
    const teacherId = current.queue.shift()!;
    try {
      current.results.set(teacherId, summarizeTeacherPayroll(current.db, teacherId, current.memo));
    } catch (err) {
      // Une donnée incohérente sur UN enseignant ne prive pas les autres de
      // leurs chiffres : sa carte dira que sa paie n'a pas pu être lue.
      console.error("[paie] résumé impossible pour l'enseignant", teacherId, err);
    }
  }
  if (current.queue.length === 0) {
    // Tout est prêt : les chiffres de ces données remplacent d'un coup les
    // précédents, et la mémoire du calcul est rendue.
    current.memo = payrollMemo(current.db);
    publish({ summaries: new Map(current.results), refs: current.refs, account: current.account });
    return;
  }
  if (performance.now() - current.lastPublish >= PUBLISH_EVERY_MS) {
    // Les cartes déjà calculées s'affichent sans attendre les autres ; celles
    // qui ne le sont pas encore gardent leurs chiffres précédents — s'ils
    // sont bien ceux de ce compte.
    current.lastPublish = performance.now();
    const previous = snapshot.account === current.account ? snapshot.summaries : [];
    publish({
      summaries: new Map([...previous, ...current.results]),
      refs: null,
      account: current.account,
    });
  }
  wake();
}

/** Lance (ou laisse courir) le calcul des chiffres pour ces données. */
function schedule(db: Database, teacherIds: readonly string[], account: string | null): void {
  const refs = dataRefs(db);
  if (job && job.account === account && sameRefs(job.refs, refs)) {
    wake();
    return;
  }
  // Données nouvelles : le calcul en cours (s'il y en a un) est abandonné, et
  // la tranche déjà programmée travaillera pour celui-ci.
  const sameAccount = snapshot.account === account;
  job = {
    account,
    refs,
    db,
    memo: payrollMemo(db),
    queue: [...teacherIds],
    results: new Map(),
    // Rien d'affiché encore : la première tranche s'affiche aussitôt.
    lastPublish: sameAccount && snapshot.summaries.size > 0 ? performance.now() : -Infinity,
  };
  if (teacherIds.length === 0) {
    // Aucun enseignant : il n'y a rien à calculer, les chiffres sont à jour.
    publish({ summaries: new Map(), refs, account });
    return;
  }
  wake();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  wake();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => snapshot;
const getServerSnapshot = () => EMPTY;

/**
 * Les chiffres de paie des cartes, pour les enseignants donnés (dans l'ordre où
 * ils doivent être calculés : ceux du haut de la grille d'abord), calculés pour
 * le compte `account` (le compte connecté).
 *
 * `updating` dit que les chiffres affichés ne sont pas (tous) encore ceux des
 * données actuelles : un calcul est en cours.
 */
export function useTeacherPayroll(
  db: Database,
  teacherIds: readonly string[],
  account: string | null,
): { summaries: ReadonlyMap<string, TeacherPayrollSummary>; updating: boolean } {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  // Après chaque rendu : si les données ont changé, un nouveau calcul part.
  // Comparer les références est immédiat — rien ne se recalcule pour rien.
  useEffect(() => {
    schedule(db, teacherIds, account);
  });
  const mine = current.account === account;
  return {
    summaries: mine ? current.summaries : EMPTY.summaries,
    updating: !mine || !sameRefs(current.refs, dataRefs(db)),
  };
}
