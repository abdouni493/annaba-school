import type { Database } from "@/lib/store/data";
import { money, positiveMoney, formatDA } from "@/lib/utils";
import { DAYS } from "@/lib/types";
import type {
  AttendanceRecord,
  CaseReduction,
  CoursLevel,
  Day,
  DayTime,
  Enrollment,
  GroupSeance,
  IndependentSession,
  Payment,
  ScheduleSession,
  School,
  SchoolClass,
  SoloSeance,
  SoloSeanceAttendee,
  Student,
  StudentCharge,
  Subscription,
  SubscriptionDiscount,
  TeacherPayment,
  UnpaidTeacherSession,
} from "@/lib/types";

/** French weekday labels — shared by every screen that prints a timing. */
export const DAY_LABELS_FR: Record<Day, string> = {
  saturday: "Samedi",
  sunday: "Dimanche",
  monday: "Lundi",
  tuesday: "Mardi",
  wednesday: "Mercredi",
  thursday: "Jeudi",
  friday: "Vendredi",
};

/** "Samedi, Lundi" — always in the school's week order, never the click order. */
export function formatDays(days: Day[] = []): string {
  return DAYS.filter((d) => days.includes(d))
    .map((d) => DAY_LABELS_FR[d])
    .join(", ");
}

// ---- Horaires jour par jour ------------------------------------------------
/**
 * The hours an emploi du temps runs on a GIVEN day.
 *
 * An emploi may run at different hours depending on the day — Samedi 08:00 and
 * Mardi 14:00 on the same module. `dayTimes` holds those overrides and
 * `startTime`/`endTime` remain the default, so a timing that keeps the same
 * hours all week stores nothing extra.
 */
export function sessionTimesOn(session: ScheduleSession, day?: Day): DayTime {
  const override = day ? session.dayTimes?.[day] : undefined;
  return {
    startTime: override?.startTime || session.startTime,
    endTime: override?.endTime || session.endTime,
  };
}

/** "08:00 – 10:00" for one day, or every distinct pair when no day is given. */
export function sessionTimeLabel(session: ScheduleSession, day?: Day): string {
  if (day) {
    const { startTime, endTime } = sessionTimesOn(session, day);
    return `${startTime} – ${endTime}`;
  }
  const seen = new Set<string>();
  for (const d of session.days ?? []) {
    const { startTime, endTime } = sessionTimesOn(session, d);
    seen.add(`${startTime} – ${endTime}`);
  }
  if (seen.size === 0) return `${session.startTime} – ${session.endTime}`;
  return [...seen].join(" · ");
}

/**
 * The salle ONE day of an emploi du temps runs in.
 *
 * An emploi may occupy a different room depending on the day — Samedi in Salle
 * A, Mardi in Salle B, still one emploi. `daySalles` holds those overrides and
 * `salleId` remains the default, so a timing that keeps the same room all week
 * stores nothing extra.
 */
export function sessionSalleOn(session: ScheduleSession, day?: Day): string {
  const override = day ? session.daySalles?.[day] : undefined;
  return override || session.salleId || "";
}

/** Every salle an emploi occupies over its week, without duplicates. */
export function sessionSalleIds(session: ScheduleSession): string[] {
  if (session.isOpen && session.salleIds?.length) return [...new Set(session.salleIds)];
  const ids = (session.days ?? []).map((d) => sessionSalleOn(session, d)).filter(Boolean);
  const out = ids.length > 0 ? ids : [session.salleId].filter(Boolean);
  return [...new Set(out)];
}

/** Does the emploi keep the same salle every day it runs? */
export function hasUniformSalles(session: ScheduleSession): boolean {
  return sessionSalleIds(session).length <= 1;
}

/** Does the emploi keep the same hours every day it runs? */
export function hasUniformTimes(session: ScheduleSession): boolean {
  const seen = new Set<string>();
  for (const d of session.days ?? []) {
    const { startTime, endTime } = sessionTimesOn(session, d);
    seen.add(`${startTime}-${endTime}`);
  }
  return seen.size <= 1;
}

/** "08:30" -> 510. Anything unparsable sorts first, at 0. */
export function minutesOf(time: string): number {
  const [h, m] = (time || "").split(":");
  return (Number(h) || 0) * 60 + (Number(m) || 0);
}

/** Do two half-open [start, end) ranges overlap? Touching ends do NOT clash:
 *  a room frees at 10:00 and the next cours may start at 10:00. */
export function timesOverlap(a: DayTime, b: DayTime): boolean {
  return minutesOf(a.startTime) < minutesOf(b.endTime) && minutesOf(b.startTime) < minutesOf(a.endTime);
}

/**
 * The days on which two emplois du temps collide in time — used to tell the
 * desk which salle is already taken before it picks one.
 *
 * `salleId` narrows the check to ONE room: an emploi that runs Samedi in Salle A
 * and Mardi in Salle B only blocks Salle A on the Samedi. Without it every
 * shared day that overlaps in time is returned, whatever room each holds.
 */
export function clashingDays(
  a: { days: Day[]; startTime: string; endTime: string; dayTimes?: Partial<Record<Day, DayTime>> },
  b: ScheduleSession,
  salleId?: string,
): Day[] {
  const shared = (a.days ?? []).filter((d) => (b.days ?? []).includes(d));
  return shared.filter((d) => {
    // Une séance libre occupe toutes ses salles tous ses jours : elle n'a pas
    // de salle « du jour » à comparer.
    if (salleId && !(b.isOpen && b.salleIds?.length)) {
      if (sessionSalleOn(b, d) !== salleId) return false;
    }
    return timesOverlap(sessionTimesOn(a as ScheduleSession, d), sessionTimesOn(b, d));
  });
}

export const teacherName = (db: Database, id: string) => {
  const t = db.teachers.find((x) => x.id === id);
  return t ? `${t.firstName} ${t.lastName}` : "—";
};
export const moduleName = (db: Database, id: string) =>
  db.modules.find((m) => m.id === id)?.name ?? "—";
export const groupName = (db: Database, id: string) =>
  db.groups.find((g) => g.id === id)?.name ?? "—";
export const salleName = (db: Database, id: string) =>
  db.salles.find((s) => s.id === id)?.name ?? "—";
/** Optional kindergarten category name. */
export const categoryName = (db: Database, id?: string) =>
  id ? db.classCategories.find((c) => c.id === id)?.name ?? "" : "";

export const studentName = (s: Student) => `${s.firstName} ${s.lastName}`;

/** The four school levels, ordered youngest → oldest, with their French labels.
 *  In the enrollment screens the user picks one of these before a year. */
export const COURS_LEVELS: { value: CoursLevel; label: string }[] = [
  { value: "maternelle", label: "Maternelle" },
  { value: "primaire", label: "Primaire" },
  { value: "moyen", label: "Moyen" },
  { value: "lycee", label: "Secondaire (Lycée)" },
];

export function coursLevelLabel(level?: CoursLevel): string {
  return COURS_LEVELS.find((l) => l.value === level)?.label ?? "";
}

export function classLabel(db: Database, cls: SchoolClass): string {
  if (cls.type === "formation") return `${cls.name} (${cls.formationLevel})`;
  const cat = categoryName(db, cls.categoryId);
  return [cls.name, cat].filter(Boolean).join(" · ");
}

export function classOf(db: Database, id: string): SchoolClass | undefined {
  return db.classes.find((c) => c.id === id);
}

/** Identity of a "cours": one class + one module + one teacher, taught to
 *  several groups. Every group of a cours shares ONE tariff, and a student
 *  enrolled in any of them may attend any other (rattrapage). A séance libre
 *  timing is a product on its own, so it never merges with anything. */
export function courseKeyOf(session: ScheduleSession): string {
  if (session.isOpen) return `open-${session.id}`;
  // Un créneau dont la classe, le module ou l'enseignant manque encore n'est le
  // frère de personne : sans cette garde, tous les emplois incomplets
  // partageaient la clé vide « || » et se voyaient imposer le même tarif.
  if (!session.classId || !session.moduleId || !session.teacherId) {
    return `solo-${session.id}`;
  }
  return `${session.classId}|${session.moduleId}|${session.teacherId}`;
}

/** Every timing of the same cours (i.e. all its groups), week-order sorted. */
export function siblingSessions(db: Database, session: ScheduleSession): ScheduleSession[] {
  const key = courseKeyOf(session);
  return db.sessions.filter((s) => courseKeyOf(s) === key && !isArchivedSession(s));
}

/**
 * UN EMPLOI DU TEMPS SUPPRIMÉ N'EST PAS EFFACÉ, IL EST ARCHIVÉ.
 *
 * Sa ligne reste en base avec son tarif, si bien que tout ce qui s'y rattache —
 * présences pointées, soldes, paiements des élèves, parts dues à l'enseignant —
 * garde un nom sur les écrans d'historique au lieu de se réduire à un tiret.
 *
 * Ces deux fonctions tracent la frontière : les écrans qui servent à TRAVAILLER
 * (grille, feuille de présence, catalogue d'inscription, tarifs) ne lisent que
 * les emplois vivants ; les écrans qui RELISENT le passé lisent tout.
 */
export function isArchivedSession(session?: ScheduleSession): boolean {
  return !!session?.archivedAt;
}

/** Les emplois du temps encore vivants — ce que proposent les écrans de travail. */
export function activeSessions(db: Database): ScheduleSession[] {
  return db.sessions.filter((s) => !s.archivedAt);
}

/** Le tarif d'un emploi supprimé est archivé avec lui : il ne s'inscrit plus. */
export function activeSubscriptions(db: Database): Subscription[] {
  const dead = new Set(db.sessions.filter((s) => s.archivedAt).map((s) => s.id));
  return db.subscriptions.filter((sub) => !sub.archivedAt && !dead.has(sub.sessionId));
}

/** Cet abonnement appartient-il à un emploi du temps supprimé ? */
export function isArchivedSub(db: Database, subscriptionId?: string): boolean {
  if (!subscriptionId) return false;
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return false;
  if (sub.archivedAt) return true;
  return isArchivedSession(db.sessions.find((s) => s.id === sub.sessionId));
}

// ---- Un emploi du temps, PLUSIEURS GROUPES --------------------------------
/**
 * Les groupes d'un emploi du temps.
 *
 * Un même créneau peut réunir plusieurs groupes — deux demi-groupes qui suivent
 * le même cours à la même heure dans la même salle. `groupIds` porte la liste
 * complète, `groupId` reste le PREMIER pour tout ce qui n'a besoin que d'un
 * groupe (le scan, les vieux écrans, la base). Lire toujours par ici, pour que
 * le repli tienne en un seul endroit.
 */
export function sessionGroupIds(session?: ScheduleSession): string[] {
  if (!session) return [];
  // Un emploi multi-niveaux range ses groupes CLASSE PAR CLASSE : l'union de
  // ces listes est la vraie composition du créneau, `groupIds` n'en étant que
  // le reflet à plat. On lit donc les deux, dans cet ordre.
  const perClass = Object.values(session.classGroups ?? {}).flat().filter(Boolean);
  const list = [...perClass, ...(session.groupIds?.filter(Boolean) ?? [])];
  if (list.length > 0) return [...new Set(list)];
  return session.groupId ? [session.groupId] : [];
}

// ---- Un emploi du temps, PLUSIEURS NIVEAUX --------------------------------
/**
 * Les classes (niveaux) d'un emploi du temps.
 *
 * Un créneau peut réunir la 4e moyenne et la 3e secondaire — deux niveaux qui
 * partagent la même heure, la même salle et le même enseignant, chacun avec
 * ses propres groupes. `classGroups` porte l'association complète, `classIds`
 * la liste à plat, et `classId` la PREMIÈRE classe (la colonne historique que
 * le scan et la base lisent). Lire toujours par ici.
 */
export function sessionClassIds(session?: ScheduleSession): string[] {
  if (!session) return [];
  const keys = Object.keys(session.classGroups ?? {});
  const list = [...keys, ...(session.classIds?.filter(Boolean) ?? [])];
  if (list.length > 0) return [...new Set(list.filter(Boolean))];
  return session.classId ? [session.classId] : [];
}

/** Cet emploi du temps couvre-t-il plusieurs niveaux ? */
export function isMultiLevelSession(session?: ScheduleSession): boolean {
  return sessionClassIds(session).length > 1;
}

/** « 4AM · 3AS » — les niveaux d'un emploi, lisibles d'un coup. */
export function sessionClassesLabel(db: Database, session?: ScheduleSession): string {
  const ids = sessionClassIds(session);
  if (ids.length === 0) return "—";
  return ids
    .map((id) => db.classes.find((c) => c.id === id)?.name ?? "—")
    .join(" · ");
}

/** Cet emploi du temps réunit-il cette classe ? */
export function sessionHasClass(session: ScheduleSession, classId: string): boolean {
  return sessionClassIds(session).includes(classId);
}

/**
 * Les groupes qu'UNE classe amène sur cet emploi du temps.
 *
 * Sur un emploi à un seul niveau, ce sont simplement tous ses groupes : la
 * question ne se pose pas. Sur un emploi multi-niveaux, chaque classe a les
 * siens, et c'est précisément ce que `classGroups` conserve.
 */
export function sessionGroupsOfClass(session: ScheduleSession, classId: string): string[] {
  const mapped = session.classGroups?.[classId];
  if (mapped && mapped.length > 0) return [...new Set(mapped.filter(Boolean))];
  return sessionClassIds(session).length > 1 ? [] : sessionGroupIds(session);
}

/** « Groupe A · Groupe B » — les groupes d'un emploi, lisibles d'un coup. */
export function sessionGroupsLabel(db: Database, session?: ScheduleSession): string {
  const ids = sessionGroupIds(session);
  if (ids.length === 0) return "—";
  return ids.map((id) => groupName(db, id)).join(" · ");
}

/**
 * LE NOM D'UN EMPLOI DU TEMPS — celui sous lequel le guichet le connaît.
 *
 * Un emploi du temps n'existe QUE par ses jours : l'écran des emplois du temps
 * le dit en toutes lettres, « classe, module, groupe, salle et enseignant
 * peuvent être remplis plus tard ». Un créneau n'a donc parfois qu'un nom tapé
 * à la main, et c'est ce nom-là qu'il faut lire — sans quoi on affichait
 * « — · — », deux tirets à la place de l'intitulé, sur toutes les fiches qui
 * en dépendent.
 *
 * L'ordre : le nom écrit, puis le module et les groupes, puis les niveaux —
 * et jamais un assemblage de tirets. Renvoie "" quand rien n'est connu, à
 * charge de l'appelant de dire ce qu'il veut à la place.
 */
export function sessionName(db: Database, session?: ScheduleSession): string {
  if (!session) return "";
  const written = session.title?.trim();
  // Un nom tapé à la main gagne toujours, séance libre ou pas.
  if (written) return session.isOpen ? `Séance libre — ${written}` : written;

  const parts: string[] = [];
  const mod = session.moduleId ? moduleName(db, session.moduleId) : "";
  if (mod && mod !== "—") parts.push(mod);
  // Un emploi peut réunir plusieurs groupes : on les nomme tous, en laissant
  // de côté ceux qui ne répondent plus.
  const groups = sessionGroupIds(session)
    .map((id) => groupName(db, id))
    .filter((n) => n && n !== "—");
  parts.push(...groups);
  if (parts.length > 0) {
    const label = parts.join(" · ");
    return session.isOpen ? `Séance libre — ${label}` : label;
  }

  // Ni nom, ni module, ni groupe : le niveau dit encore de quoi il s'agit.
  const classes = sessionClassesLabel(db, session);
  if (classes && classes !== "—") return classes;
  return session.isOpen ? "Séance libre" : "";
}

/** Cet emploi du temps réunit-il ce groupe ? */
export function sessionHasGroup(session: ScheduleSession, groupId: string): boolean {
  return sessionGroupIds(session).includes(groupId);
}

// ---- Frais d'inscription : qui les doit ? ---------------------------------
/**
 * CET EMPLOI DU TEMPS EST-IL SOUMIS AUX FRAIS D'INSCRIPTION ?
 *
 * L'école décide qui les paie depuis l'écran des abonnements : tout le monde,
 * les élèves de certains NIVEAUX (« tout le secondaire »), de certaines CLASSES,
 * ou seulement ceux inscrits sur certains EMPLOIS DU TEMPS. Un élève qui ne
 * coche que des emplois hors périmètre ne les doit tout simplement pas, et
 * l'écran d'inscription cesse alors de les réclamer.
 */
export function registrationFeeAppliesToSub(
  db: Database,
  school: School | undefined,
  subscriptionId: string,
): boolean {
  const scope = school?.registrationFeeScope ?? "all";
  if (scope === "all") return true;
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return false;
  if (scope === "sessions") {
    return (school?.registrationFeeSessionIds ?? []).includes(sub.sessionId);
  }
  const session = db.sessions.find((s) => s.id === sub.sessionId);
  if (!session) return false;
  const classIds = session.isOpen && session.classIds?.length
    ? session.classIds
    : [session.classId];
  if (scope === "classes") {
    const wanted = school?.registrationFeeClassIds ?? [];
    return classIds.some((id) => wanted.includes(id));
  }
  // scope === "levels"
  const wanted = school?.registrationFeeLevels ?? [];
  return classIds.some((id) => {
    const cls = db.classes.find((c) => c.id === id);
    if (!cls) return false;
    return wanted.includes(cls.type === "formation" ? "formation" : cls.coursLevel ?? "");
  });
}

/** Les emplois du temps, parmi ceux cochés, qui déclenchent les frais. */
export function registrationFeeSubIds(
  db: Database,
  school: School | undefined,
  subIds: string[],
): string[] {
  return subIds.filter((id) => registrationFeeAppliesToSub(db, school, id));
}

/** Ce qu'un élève doit de frais d'inscription pour les emplois qu'il coche.
 *  0 dès qu'aucun d'eux n'est dans le périmètre choisi par l'école. */
export function registrationFeeFor(
  db: Database,
  school: School | undefined,
  subIds: string[],
): number {
  const fee = positiveMoney(school?.registrationFee ?? 0);
  if (fee <= 0 || subIds.length === 0) return 0;
  return registrationFeeSubIds(db, school, subIds).length > 0 ? fee : 0;
}

/** Comment se lit le périmètre choisi, en une ligne. */
export function registrationFeeScopeLabel(db: Database, school?: School): string {
  const scope = school?.registrationFeeScope ?? "all";
  if (scope === "all") return "Tous les élèves";
  if (scope === "levels") {
    const list = school?.registrationFeeLevels ?? [];
    if (list.length === 0) return "Aucun niveau sélectionné";
    return list
      .map((l) => (l === "formation" ? "Formation" : coursLevelLabel(l as CoursLevel) || l))
      .join(", ");
  }
  if (scope === "classes") {
    const list = school?.registrationFeeClassIds ?? [];
    if (list.length === 0) return "Aucune classe sélectionnée";
    return list
      .map((id) => db.classes.find((c) => c.id === id)?.name ?? "—")
      .join(", ");
  }
  const list = school?.registrationFeeSessionIds ?? [];
  if (list.length === 0) return "Aucun emploi du temps sélectionné";
  return list
    .map((id) => {
      const session = db.sessions.find((x) => x.id === id);
      return session ? session.title || moduleName(db, session.moduleId) : "—";
    })
    .join(", ");
}

/**
 * LE NOM D'UN EMPLOI DU TEMPS — celui que la réception a tapé, sinon son module.
 *
 * L'écran de création propose « Nom de l'emploi du temps (optionnel) » et
 * promet que « ce nom apparaît partout où l'emploi du temps est listé ». Il
 * n'apparaissait pourtant que sur la grille : la paie de l'enseignant, la fiche
 * de paie imprimée et l'historique des règlements retombaient tous sur le nom
 * du module, si bien qu'un enseignant qui donne le même module à trois groupes
 * lisait trois fois la même ligne.
 *
 * Tout ce qui NOMME un emploi du temps passe désormais par ici — un seul
 * endroit, une seule règle : le titre saisi d'abord, le module ensuite, et un
 * libellé neutre en dernier recours pour qu'aucun écran n'affiche un vide.
 */
export function sessionTitleOf(db: Database, session?: ScheduleSession): string {
  if (!session) return "—";
  const typed = session.title?.trim();
  if (typed) return typed;
  const mod = moduleName(db, session.moduleId)?.trim();
  if (mod) return session.isOpen ? `Séance libre — ${mod}` : mod;
  return session.isOpen ? "Séance libre" : "Emploi du temps";
}

/** Le nom de l'emploi du temps d'un tarif — la même règle, depuis l'abonnement. */
export function subscriptionTitleOf(db: Database, subscriptionId?: string): string {
  const sub = db.subscriptions.find((x) => x.id === subscriptionId);
  return sessionTitleOf(db, db.sessions.find((s) => s.id === sub?.sessionId));
}

/** Full session label. `withGroup=false` drops the group (used by the
 *  Subscriptions listing where one label covers multiple groups). */
export function sessionLabel(
  db: Database,
  session: ScheduleSession,
  opts: { withGroup?: boolean } = {},
): string {
  const classIds = sessionClassIds(session);
  const cls = classOf(db, session.classId);
  const parts = [
    // Un emploi multi-niveaux porte TOUS ses niveaux dans son intitulé, sinon
    // « 4AM » désignerait aussi le créneau partagé avec la 3AS.
    classIds.length > 1
      ? classIds.map((id) => db.classes.find((c) => c.id === id)?.name ?? "—").join(" + ")
      : cls
        ? classLabel(db, cls)
        : "",
    moduleName(db, session.moduleId),
    // Un emploi du temps peut réunir PLUSIEURS groupes : l'intitulé les porte
    // tous, sinon deux demi-groupes du même créneau se lisent à l'identique.
    opts.withGroup === false ? "" : sessionGroupsLabel(db, session),
    salleName(db, session.salleId),
    teacherName(db, session.teacherId),
  ].filter(Boolean);
  return parts.join(" · ");
}

export function subscriptionPrice(db: Database, sub: Subscription): number {
  return seancePriceOf(sub);
}

// ---- Monthly formula ----
/** The cours can also be sold by the month (a pack of séances at a fixed price). */
export function hasMonthlyPlan(sub?: Subscription): boolean {
  return !!sub && (sub.monthlySeances ?? 0) > 0;
}

/** What one month costs: the price the school set, or the séances it contains. */
export function monthlyPriceOf(sub?: Subscription): number {
  if (!sub) return 0;
  const computed = (sub.monthlySeances ?? 0) * (sub.pricePerSession ?? 0);
  return positiveMoney(sub.monthlyPrice ?? computed);
}

/** Price of the séances of a month bought one by one — the reference the
 *  monthly price is compared against (a pack is often cheaper). */
export function monthlySeancesValue(sub?: Subscription): number {
  if (!sub) return 0;
  return positiveMoney((sub.monthlySeances ?? 0) * (sub.pricePerSession ?? 0));
}

/**
 * LE TARIF D'UN EMPLOI DU TEMPS EST-IL COHÉRENT AVEC SON MOIS ?
 *
 * Le prix d'une séance et le pack mensuel décrivent la même chose. Un tarif
 * enregistré avant que les deux ne soient tenus ensemble peut encore les
 * contredire — le mois dit 6 000 DA sur 6 séances, la colonne dit 1 000 DA la
 * séance — et la feuille de présence facture alors autre chose que ce que
 * l'écran du mois affiche. La réponse sert à signaler le décalage, jamais à
 * choisir : `seancePriceOf` fait foi partout.
 */
export function tariffIsCoherent(sub?: Subscription): boolean {
  if (!sub) return true;
  const n = sub.monthlySeances ?? 0;
  if (n <= 0) return true;
  return Math.abs(seancePriceOf(sub) - positiveMoney(sub.pricePerSession ?? 0)) < 0.01;
}

// ---- School / teacher split of a month ------------------------------------
/** What the school keeps from one month. Defaults to the whole month price when
 *  no split has been set. Never exceeds the month price. */
export function schoolMonthShareOf(sub?: Subscription): number {
  if (!sub) return 0;
  const total = monthlyPriceOf(sub);
  if (sub.schoolMonthShare == null) return total;
  return Math.min(positiveMoney(sub.schoolMonthShare), total);
}

/** The teacher's share of one month = month price − school share. */
export function teacherMonthShareOf(sub?: Subscription): number {
  if (!sub) return 0;
  return positiveMoney(monthlyPriceOf(sub) - schoolMonthShareOf(sub));
}

/**
 * The teacher's pay for ONE séance of this subscription. Uses the stored value
 * when present, otherwise teacherMonthShare / monthlySeances. This is what a
 * teacher settlement multiplies by the number of séances actually attended.
 *
 * LA DIVISION GARDE SES DÉCIMALES : 1 500 DA de part enseignant sur 3 séances
 * font 500 DA, mais 1 000 DA sur 3 séances font 333,33 DA — pas 333. Arrondir à
 * l'entier ici faisait perdre (ou gagner) à l'enseignant quelques dinars par
 * séance, et l'écart devenait visible au bout d'un mois de présences.
 */
export function teacherPerSeanceOf(sub?: Subscription): number {
  if (!sub) return 0;
  if (sub.teacherPerSeance != null) return positiveMoney(sub.teacherPerSeance);
  const n = sub.monthlySeances ?? 0;
  return n > 0 ? positiveMoney(teacherMonthShareOf(sub) / n) : 0;
}

/** Le prix d'UNE séance déduit du pack mensuel : prix du mois ÷ séances du
 *  mois, décimales comprises. C'est le tarif que l'emploi du temps affiche. */
export function seancePriceOf(sub?: Subscription): number {
  if (!sub) return 0;
  const n = sub.monthlySeances ?? 0;
  if (n > 0) return positiveMoney(monthlyPriceOf(sub) / n);
  return positiveMoney(sub.pricePerSession ?? 0);
}

// ---- Per-module reductions ----
/**
 * Price actually charged once the student's reduction on that module is
 * applied. Mirrors the `public.discounted_price()` SQL function 1:1 — the scan,
 * the manual présence and the weekly-absence billing all use the SQL one, so
 * this must stay in sync or the UI would advertise a price the server doesn't
 * charge. Never returns a negative price.
 */
export function netPriceFor(basePrice: number, discount?: SubscriptionDiscount): number {
  const price = positiveMoney(basePrice || 0);
  if (!discount || discount.value <= 0) return price;
  const cut =
    discount.type === "percent"
      ? money((price * Math.min(Math.max(discount.value, 0), 100)) / 100)
      : positiveMoney(discount.value);
  return positiveMoney(price - cut);
}

/** Human label for a reduction, e.g. "-20%" or "-500 DA". Empty when none. */
export function discountLabel(discount?: SubscriptionDiscount): string {
  if (!discount || discount.value <= 0) return "";
  return discount.type === "percent" ? `-${discount.value}%` : `-${formatDA(discount.value)}`;
}

/**
 * What ONE séance of a subscription costs the SCHOOL side of the split:
 * `part école du mois ÷ séances du mois`. With a month at 2000 DA over 4
 * séances of which the school keeps 800, that is 200 DA — not 500.
 *
 * Falls back on the ordinary séance price when the emploi carries no monthly
 * split at all (there is then nothing to take the school's part out of).
 */
export function schoolPerSeanceOf(sub?: Subscription): number {
  if (!sub) return 0;
  const n = sub.monthlySeances ?? 0;
  if (n <= 0) return positiveMoney(sub.pricePerSession ?? 0);
  return positiveMoney(schoolMonthShareOf(sub) / n);
}

/**
 * The teacher's pay for ONE séance, WITHOUT the student's case applied — the
 * complement of `schoolPerSeanceOf` on the same split. Falls back to 0 when the
 * emploi carries no monthly split (the school then keeps everything).
 */
export function teacherSeanceShareOf(sub?: Subscription): number {
  if (!sub) return 0;
  const n = sub.monthlySeances ?? 0;
  if (n <= 0) return 0;
  return teacherPerSeanceOf(sub);
}

// ---- Cas spécial : la gratuité, emploi du temps par emploi du temps --------
/**
 * L'élève est-il un « cas spécial (gratuit) » ?
 *
 * Répond de son CAS, pas de ce qu'il paie : un cas spécial peut très bien
 * régler l'un de ses emplois du temps (voir `isFreeSub`).
 */
export function studentIsFreeCase(student?: Student): boolean {
  return !!student && (student.isFree || student.studentCase === "special");
}

/**
 * CET emploi du temps est-il offert à CET élève ?
 *
 * La gratuité se coche module par module sur la fiche : les emplois listés dans
 * `freeSubscriptionIds` ne coûtent rien — ni à l'élève, ni en part école, ni en
 * part enseignant — et les autres sont facturés au tarif ordinaire.
 *
 * Une fiche SANS liste est entièrement offerte : c'est ainsi que le cas se
 * lisait avant d'être détaillé, et les élèves déjà en base gardent donc
 * exactement le comportement qu'ils avaient.
 */
export function isFreeSub(student: Student | undefined, subscriptionId?: string): boolean {
  if (!studentIsFreeCase(student)) return false;
  const list = student!.freeSubscriptionIds;
  if (!list) return true;
  // Sans emploi du temps sous les yeux, la question devient « est-il offert
  // quelque part ? » — la seule réponse qui ait un sens hors contexte.
  if (!subscriptionId) return list.length > 0;
  return list.includes(subscriptionId);
}

/** Toute sa scolarité est-elle offerte ? (aucun emploi du temps facturé) */
export function studentFullyFree(student: Student | undefined, subIds?: string[]): boolean {
  if (!studentIsFreeCase(student)) return false;
  const list = student!.freeSubscriptionIds;
  if (!list) return true;
  const followed = subIds ?? student!.subscriptionIds ?? [];
  return followed.length > 0 && followed.every((id) => list.includes(id));
}

/** Les emplois du temps qu'un « cas spécial » paie malgré tout. */
export function paidSubIdsOf(student: Student | undefined): string[] {
  if (!studentIsFreeCase(student)) return student?.subscriptionIds ?? [];
  const list = student!.freeSubscriptionIds;
  if (!list) return [];
  return (student!.subscriptionIds ?? []).filter((id) => !list.includes(id));
}

// ---- « Réduction » : la remise se coche EMPLOI DU TEMPS PAR EMPLOI DU TEMPS
/**
 * LA REMISE QUI S'APPLIQUE À CET EMPLOI DU TEMPS — ou aucune.
 *
 * La réduction se règle emploi par emploi, exactement comme la gratuité et
 * « école seulement ». À chaque emploi coché, la réception répond « réduction
 * sur celui-ci ? » : l'emploi qui n'est pas dans `subscriptionReductions` se
 * calcule NORMALEMENT — tarif entier pour la famille, part entière pour
 * l'enseignant — et celui qui y est porte SA remise, avec sa part école et sa
 * part enseignant.
 *
 * Une fiche SANS table (`subscriptionReductions` absent) est une fiche d'avant :
 * c'est alors la remise générale `caseReduction` qui vaut sur tous ses emplois,
 * ce qui est très exactement le sens qu'elle avait. Une table PRÉSENTE fait
 * foi, même vide : vide veut dire « aucun emploi réduit ».
 */
/**
 * Une remise « en % » au-delà de 100 % n'a pas de sens : c'est un montant en DA
 * saisi sous le mauvais type (ex. « école 200 / enseignant 500 »), qui rendait
 * la séance gratuite et ne débitait plus rien du solde. On la lit comme un
 * montant fixe du mois — ce que la réception voulait dire.
 */
export function normalizeCaseReduction<T extends CaseReduction | undefined>(red: T): T {
  if (!red || red.type !== "percent") return red;
  if ((red.schoolValue || 0) > 100 || (red.teacherValue || 0) > 100) {
    return { ...red, type: "amount" } as T;
  }
  return red;
}

export function reductionForSub(
  student: Student | undefined,
  subscriptionId?: string,
): CaseReduction | undefined {
  if (!student || student.studentCase !== "reduction") return undefined;
  const perSub = student.subscriptionReductions;
  if (perSub) {
    // Sans emploi du temps sous les yeux, aucune remise ne peut être nommée :
    // la réduction n'existe plus que RATTACHÉE à un emploi.
    if (!subscriptionId) return undefined;
    const red = perSub[subscriptionId];
    return red && (red.schoolValue > 0 || red.teacherValue > 0) ? normalizeCaseReduction(red) : undefined;
  }
  // Fiche d'avant : la remise générale valait partout.
  const general = student.caseReduction;
  return general && (general.schoolValue > 0 || general.teacherValue > 0)
    ? normalizeCaseReduction(general)
    : undefined;
}

/** CET emploi du temps porte-t-il une réduction pour CET élève ? */
export function hasReductionOnSub(student: Student | undefined, subscriptionId?: string): boolean {
  return !!reductionForSub(student, subscriptionId);
}

/** Les emplois du temps de l'élève sur lesquels une réduction est ACTIVE. */
export function reducedSubIdsOf(student: Student | undefined): string[] {
  if (!student || student.studentCase !== "reduction") return [];
  const followed = student.subscriptionIds ?? [];
  const perSub = student.subscriptionReductions;
  if (!perSub) return student.caseReduction ? followed : [];
  return followed.filter((id) => hasReductionOnSub(student, id));
}

/** Human label for a « cas réduction » on ONE emploi, e.g. « -50% / -10% ». */
export function caseReductionLabel(reduction?: CaseReduction): string {
  if (!reduction) return "";
  // Un montant fixe est celui du MOIS (voir `caseReductionCut`) : le badge le
  // dit, pour qu'on ne le relise jamais comme une remise sur chaque séance.
  const unit = reduction.type === "percent" ? "%" : " DA/mois";
  const school = Math.max(0, reduction.schoolValue || 0);
  const teacher = Math.max(0, reduction.teacherValue || 0);
  if (school <= 0 && teacher <= 0) return "";
  return `école -${school}${unit} · enseignant -${teacher}${unit}`;
}

/**
 * « FILS D'ENSEIGNANT » : LA REMISE (en %) QUE L'ÉCOLE ACCORDE SUR SA PART.
 *
 * Il ne paie que la part de l'école — l'enseignant n'est pas payé pour lui —
 * et la réception peut encore réduire cette part d'un pourcentage. La valeur
 * vit dans `caseReduction.schoolValue` (colonne jsonb déjà en base).
 */
export function teacherChildReductionPct(student: Student | undefined): number {
  if (!student || student.studentCase !== "teacher_child") return 0;
  const red = student.caseReduction;
  if (!red || red.type !== "percent") return 0;
  return Math.min(100, Math.max(0, red.schoolValue || 0));
}

/**
 * What ONE side of the split grants on ONE SÉANCE of a « cas réduction », SUR
 * CET EMPLOI DU TEMPS.
 *
 * The two values of the reduction are independent: the school knocks
 * `schoolValue` off ITS part, the teacher knocks `teacherValue` off HIS.
 *
 *  - un POURCENTAGE s'applique à la part de ce côté-là, séance par séance ;
 *  - un MONTANT FIXE est celui du MOIS. La réception pense « 500 DA de moins
 *    sur le mois » : c'est le mois que la famille paie et le mois que l'école
 *    règle à l'enseignant. Le montant se répartit donc sur les séances du mois
 *    de cet emploi du temps (`cycleSizeOf`). Il était retiré tel quel de
 *    CHAQUE séance : 500 DA de remise sur une part enseignant de 350 DA la
 *    séance effaçaient toute la part — l'écran de paie affichait 0 DA pour
 *    l'élève, et la famille ne payait plus rien non plus.
 *
 * Jamais sous zéro, jamais plus que la part elle-même. Un emploi du temps SANS
 * réduction ne retire rien du tout : il se calcule comme celui de n'importe
 * quel élève ordinaire.
 */
export function caseReductionCut(
  student: Student | undefined,
  side: "school" | "teacher",
  part: number,
  sub?: Subscription,
): number {
  const base = positiveMoney(part || 0);
  if (base <= 0) return 0;
  // La remise du fils d'enseignant ne vaut que sur ses emplois « école seule » :
  // sur un emploi payé école + enseignant, il paie le tarif ordinaire.
  const childPct =
    side === "school" && isSchoolOnlySub(student, sub?.id) ? teacherChildReductionPct(student) : 0;
  if (childPct > 0) return Math.min(base, money((base * childPct) / 100));
  const red = reductionForSub(student, sub?.id);
  if (!red) return 0;
  const value = Math.max(0, side === "school" ? red.schoolValue || 0 : red.teacherValue || 0);
  if (value <= 0) return 0;
  const cut =
    red.type === "percent"
      ? money((base * Math.min(value, 100)) / 100)
      : money(value / cycleSizeOf(sub));
  return Math.min(base, cut);
}

/**
 * What the SCHOOL actually keeps on one séance of this student: its part of the
 * split, minus the school's half of the « cas réduction » DE CET EMPLOI DU
 * TEMPS (aucune sur un emploi non réduit).
 */
export function studentSchoolPerSeance(student: Student | undefined, sub?: Subscription): number {
  // Un emploi du temps offert ne rapporte rien à l'école non plus.
  if (isFreeSub(student, sub?.id)) return 0;
  const part = schoolPerSeanceOf(sub);
  return positiveMoney(part - caseReductionCut(student, "school", part, sub));
}

// ---- « École seule » : l'option se coche EMPLOI DU TEMPS PAR EMPLOI DU TEMPS
/**
 * CET emploi du temps est-il « payé à l'école seulement » pour CET élève ?
 *
 * Le cas « École seulement » se règle exactement comme la gratuité : emploi par
 * emploi. Sur un emploi ACTIVÉ, la famille ne verse que la part de l'école,
 * l'enseignant n'est pas payé pour cet élève — et l'élève ne figure même pas
 * sur l'écran de paie de cet enseignant pour cet emploi-là. Sur un emploi NON
 * activé, tout se calcule normalement : l'école ET l'enseignant sont réglés, et
 * l'élève apparaît sur la feuille de paie comme n'importe quel autre.
 *
 * ABSENT (`schoolOnlySubscriptionIds` non renseigné) = les fiches d'avant, qui
 * ne connaissaient que la liste d'enseignants non payés : on retombe alors sur
 * `unpaidTeacherIds`, pour que rien ne change de sens en base.
 */
export function isSchoolOnlySub(
  student: Student | undefined,
  subscriptionId?: string,
  teacherId?: string,
): boolean {
  if (!student) return false;
  const list = student.schoolOnlySubscriptionIds;
  // Fils d'enseignant : la réception choisit, emploi par emploi, « école seule »
  // ou « école + enseignant ». Sans liste (fiches d'avant) : école seule partout.
  if (student.studentCase === "teacher_child") {
    if (!list) return true;
    if (!subscriptionId) return list.length > 0;
    return list.includes(subscriptionId);
  }
  if (student.studentCase !== "school_only") return false;
  if (list) {
    if (!subscriptionId) return list.length > 0;
    return list.includes(subscriptionId);
  }
  // Fiches anciennes : c'est la liste des enseignants qui décidait.
  if (!teacherId) return true;
  return (student.unpaidTeacherIds ?? []).includes(teacherId);
}

/** Les emplois du temps sur lesquels l'option « école seule » est ACTIVE. */
export function schoolOnlySubIdsOf(student: Student | undefined): string[] {
  if (student?.studentCase === "teacher_child")
    return student.schoolOnlySubscriptionIds ?? student.subscriptionIds ?? [];
  if (!student || student.studentCase !== "school_only") return [];
  return student.schoolOnlySubscriptionIds ?? student.subscriptionIds ?? [];
}

/**
 * What the TEACHER actually earns on one séance of this student: his part of
 * the split, minus his own half of the « cas réduction » DE CET EMPLOI DU TEMPS
 * — rien du tout sur un emploi que la réception n'a pas réduit. A « cas
 * spécial » and an « école seule » élève (SUR LES EMPLOIS OÙ L'OPTION EST
 * ACTIVE) earn him nothing — the same rule `teacherDueFor` writes on every
 * présence.
 */
export function studentTeacherPerSeance(
  student: Student | undefined,
  sub?: Subscription,
  teacherId?: string,
): number {
  if (!sub) return 0;
  if (isFreeSub(student, sub.id)) return 0;
  if (isSchoolOnlySub(student, sub.id, teacherId)) return 0;
  const part = teacherSeanceShareOf(sub);
  return positiveMoney(part - caseReductionCut(student, "teacher", part, sub));
}

/**
 * The LIST price of one séance for one student — before his per-module remise.
 *
 * Everybody pays the emploi's séance price, with TWO exceptions:
 *  - an « école seule » élève pays only what the school keeps, because the
 *    teacher is deliberately not paid for him: charging him the full price
 *    would collect a teacher's share nobody is ever going to hand over;
 *  - a « cas réduction » élève pays, SUR LES EMPLOIS DU TEMPS QUE LA RÉCEPTION
 *    A RÉDUITS, the price MINUS the two halves of that emploi's reduction — the
 *    school grants its part, the teacher grants his, and the family only ever
 *    hands over what is left. `teacherDueFor` takes the very same teacher half
 *    off the part enseignant, so the two sides always add back up to what was
 *    actually paid. Sur ses AUTRES emplois du temps, il paie le tarif entier
 *    comme n'importe qui.
 */
export function studentListPrice(
  student: Student | undefined,
  sub: Subscription | undefined,
  fallback = 0,
): number {
  /**
   * LE PRIX D'UNE SÉANCE SE DÉDUIT DU MOIS, jamais d'une colonne parallèle.
   *
   * `pricePerSession` et le pack mensuel décrivaient tous deux le même tarif,
   * et rien ne les tenait ensemble : un mois passé de 4 000 à 6 000 DA laissait
   * la colonne à 1 000 DA la séance, si bien que la feuille de présence
   * facturait encore l'ancien prix pendant que l'écran du mois affichait le
   * nouveau. `seancePriceOf` fait le partage à partir du mois — c'est lui qui
   * fait foi — et retombe sur la colonne seule quand l'emploi n'a pas de pack
   * (une séance libre, par exemple).
   */
  const base = sub ? seancePriceOf(sub) : positiveMoney(fallback);
  if (!student || !sub) return base;
  // Emploi du temps offert : la séance ne coûte rien à la famille.
  if (isFreeSub(student, sub.id)) return 0;
  // « École seule » ACTIVÉE sur cet emploi : la famille ne verse que la part de
  // l'école. Sur un emploi non activé, elle paie le tarif entier comme tout le
  // monde et l'enseignant touche sa part.
  if (isSchoolOnlySub(student, sub.id)) {
    const schoolPart = schoolPerSeanceOf(sub);
    // Fils d'enseignant : la part de l'école, moins la remise qu'elle accorde.
    if (schoolPart > 0) return studentSchoolPerSeance(student, sub);
    return positiveMoney(base - money((base * teacherChildReductionPct(student)) / 100));
  }
  // LA RÉDUCTION SE COCHE EMPLOI PAR EMPLOI : seul un emploi RÉDUIT sort du
  // tarif ordinaire. Sur les autres, la famille paie le prix entier — c'est ce
  // que la réception a répondu en ne cochant pas la réduction pour eux.
  if (hasReductionOnSub(student, sub.id)) {
    // Sans répartition mensuelle, l'emploi ne porte pas de « part enseignant » :
    // `schoolPerSeanceOf` rend alors le prix entier et `teacherSeanceShareOf`
    // rend 0, si bien que seule la moitié « école » de la remise sort d'ici. La
    // moitié « enseignant » est retirée là où elle a un sens dans ce cas-là :
    // sur le pourcentage que `teacherDueFor` lui verse. Elle n'est donc jamais
    // comptée deux fois.
    return positiveMoney(
      studentSchoolPerSeance(student, sub) + studentTeacherPerSeance(student, sub),
    );
  }
  return base;
}

/** What a full month of an emploi costs one student — his séance price × the
 *  séances of the pack, or the pack price when he pays the ordinary tariff. */
export function studentMonthPrice(student: Student | undefined, sub?: Subscription): number {
  if (!sub) return 0;
  if (isFreeSub(student, sub.id)) return 0;
  if (isSchoolOnlySub(student, sub.id)) {
    const pct = teacherChildReductionPct(student);
    return positiveMoney(schoolMonthShareOf(sub) * (1 - pct / 100));
  }
  // Un emploi RÉDUIT se paie séance par séance au tarif réduit ; un emploi que
  // la réception n'a pas réduit garde le prix du mois de l'emploi du temps.
  if (hasReductionOnSub(student, sub.id)) {
    return positiveMoney(studentListPrice(student, sub) * cycleSizeOf(sub));
  }
  return monthlyPriceOf(sub) || positiveMoney((sub.pricePerSession ?? 0) * cycleSizeOf(sub));
}

/**
 * CE QUE LE MOIS D'ENTRÉE COÛTE À UN ÉLÈVE ARRIVÉ EN COURS DE ROUTE.
 *
 * Inscrit à la séance 3 d'un mois de 4, il est EXEMPTÉ des deux séances tenues
 * avant lui : son mois ne lui coûte que les séances qui restent. `lead` est le
 * nombre de séances de ce mois tenues avant son arrivée (voir `cycleLead`) ;
 * à 0, c'est le prix du mois entier.
 */
export function studentMonthPriceFrom(
  student: Student | undefined,
  sub: Subscription | undefined,
  lead: number,
): number {
  const full = studentMonthPrice(student, sub);
  if (!sub || lead <= 0) return full;
  const size = cycleSizeOf(sub);
  const left = Math.max(0, size - Math.min(size, Math.round(lead)));
  return positiveMoney((full * left) / size);
}

/** Net price of one séance for a given student on a given subscription. */
export function studentSeancePrice(student: Student, sub: Subscription): number {
  return netPriceFor(studentListPrice(student, sub), student.subscriptionDiscounts?.[sub.id]);
}

export function subscriptionLabel(db: Database, sub: Subscription): string {
  const session = db.sessions.find((s) => s.id === sub.sessionId);
  return session ? sessionLabel(db, session, { withGroup: false }) : "—";
}

/** Modules a student is enrolled in (via their subscriptions). */
export function studentModules(db: Database, student: Student): string[] {
  return student.subscriptionIds
    .map((sid) => db.subscriptions.find((s) => s.id === sid))
    .filter(Boolean)
    .map((sub) => {
      const session = db.sessions.find((s) => s.id === sub!.sessionId);
      return session ? moduleName(db, session.moduleId) : "";
    })
    .filter(Boolean);
}

export function enrolledCount(db: Database, classId: string): number {
  const sessionIds = db.sessions
    .filter((s) => s.classId === classId)
    .map((s) => s.id);
  const subIds = new Set(
    db.subscriptions.filter((s) => sessionIds.includes(s.sessionId)).map((s) => s.id),
  );
  return db.students.filter((st) =>
    st.subscriptionIds.some((id) => subIds.has(id)),
  ).length;
}

export function sessionEnrolledStudents(db: Database, sessionId: string): Student[] {
  const subIds = db.subscriptions
    .filter((s) => s.sessionId === sessionId)
    .map((s) => s.id);
  return db.students.filter((st) =>
    st.subscriptionIds.some((id) => subIds.includes(id)),
  );
}

// ---- Formation dates ----
export function todayIso(): string {
  return new Date().toLocaleDateString("fr-CA"); // YYYY-MM-DD
}

/** Add N months to a YYYY-MM-DD date, clamped to the last day of the target month. */
export function addMonths(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const target = new Date(y, m - 1 + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d, lastDay));
  return target.toLocaleDateString("fr-CA");
}

/** Add N days to a YYYY-MM-DD date (negative goes back). */
export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d + days).toLocaleDateString("fr-CA");
}

/**
 * Last day a monthly plan started on `startDate` is still valid — inclusive.
 * A month bought on the 16/08 runs to the 15/09: one full month, never a day
 * more, whatever is left unused on it.
 */
export function monthlyExpiry(startDate: string, months = 1): string {
  return addDays(addMonths(startDate, Math.max(1, months)), -1);
}

/** Whole days from today (local) until a YYYY-MM-DD date. Negative = already past. */
export function daysUntil(dateStr: string): number {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const [y, m, d] = dateStr.split("-").map(Number);
  return Math.round((new Date(y, m - 1, d).getTime() - today) / 86400000);
}

export function formatDateFr(dateStr?: string): string {
  if (!dateStr) return "—";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

// ---- Emploi-du-temps months: M1, M2 … counted in SÉANCES, not in calendar --
/**
 * Months are NOT calendar months and they no longer start in September.
 *
 * Every emploi du temps counts its OWN months, and every student walks them at
 * his own pace:
 *  - the month M1 of an emploi opens on the student's FIRST présence on it,
 *  - it closes on the séance that completes the pack (`monthlySeances`),
 *  - the very next présence opens M2, and so on.
 *
 * So an emploi created in August whose pack is 4 séances, first attended in
 * September, has its M1 running from that first présence to the 4th one —
 * whatever the calendar says.
 */
export interface SchoolMonth {
  code: string;
  /** 0-based position of the month (M1 -> 0) */
  index: number;
  label: string;
  short: string;
}

/** Séances a month contains when the emploi has no monthly pack defined. */
export const DEFAULT_CYCLE_SIZE = 4;
/** How many months the month pickers offer. */
export const MONTH_CYCLE_COUNT = 12;

export function monthCycleAt(index: number): SchoolMonth {
  const i = Math.max(0, Math.round(index));
  return { code: `M${i + 1}`, index: i, label: `Mois ${i + 1}`, short: `M${i + 1}` };
}

export const SCHOOL_MONTHS: SchoolMonth[] = Array.from({ length: MONTH_CYCLE_COUNT }, (_, i) =>
  monthCycleAt(i),
);

/** "M3" -> its descriptor. Accepts any Mn, even beyond the picker's list. */
export function schoolMonthByCode(code: string): SchoolMonth | null {
  const m = /^M(\d+)$/.exec(code || "");
  return m ? monthCycleAt(Number(m[1]) - 1) : null;
}

/** Ordering index of a month code (M1 = 0, M2 = 1 …); -1 when unparsable. */
export function monthOrder(code: string): number {
  return schoolMonthByCode(code)?.index ?? -1;
}

/** "M3 · Mois 3" — the human label of a month code. */
export function monthCodeLabel(code: string): string {
  const m = schoolMonthByCode(code);
  return m ? `${m.code} · ${m.label}` : code;
}

/** Months from M1 up to (and including) the given code. */
export function schoolMonthsUpTo(code: string): SchoolMonth[] {
  const idx = monthOrder(code);
  return idx < 0 ? SCHOOL_MONTHS.slice() : SCHOOL_MONTHS.slice(0, idx + 1);
}

/** Séances one month of this emploi du temps contains. */
export function cycleSizeOf(sub?: Subscription): number {
  const n = Math.round(sub?.monthlySeances ?? 0);
  return n > 0 ? n : DEFAULT_CYCLE_SIZE;
}

/**
 * Does this attendance row move the student's month forward? Only a cancelled
 * séance — one that did not happen at all — costs nothing and stands still;
 * an absence burns its séance like a présence, the place having been held.
 */
export function consumesSeance(a: AttendanceRecord): boolean {
  return a.status !== "cancelled" && !a.noCharge;
}

/**
 * CE QU'UNE SÉANCE DÉJÀ POINTÉE COÛTE VRAIMENT À L'ÉLÈVE.
 *
 * La ligne de présence porte le prix qui lui a été débité le jour du pointage
 * (`amountDeducted`). C'est cette valeur-là qui fait foi — sauf dans un cas :
 * une séance BILLABLE enregistrée à 0 DA alors que RIEN ne l'offrait.
 *
 * Cela arrive pour de vrai : le créneau a été pointé avant que son tarif ne
 * soit saisi (l'abonnement valait encore 0 DA), ou la ligne a été corrigée à la
 * main depuis l'historique sans que son montant suive. Le mois affichait alors
 * « 3 séances · consommé 3 000 DA » là où trois séances à 1 500 DA en valent
 * 4 500 : deux chiffres qui se contredisent sur la même ligne.
 *
 * Une séance n'est gratuite que si quelque chose l'a OFFERTE, et la ligne le
 * dit toujours elle-même :
 *   · `cancelled` / `noCharge` — la séance n'a pas eu lieu ;
 *   · `freePeriodId`          — une période portes ouvertes la couvrait ;
 *   · `preStart` / `waivedAmount` — elle s'est tenue avant son inscription ;
 *   · emploi du temps offert  — « cas spécial », coché sur cet emploi.
 * Hors de ces cas, une présence coûte le tarif de l'élève, et c'est ce tarif
 * qui est repris ici quand la ligne n'en porte aucun.
 *
 * Une ABSENCE à 0 DA n'est jamais reprise. Elle se facture désormais au tarif
 * plein le jour où elle est saisie ; celles restées à 0 datent des règles
 * précédentes, et les reprendre ferait payer rétroactivement des absences que
 * l'école avait alors choisi de ne pas facturer.
 */
export function seanceChargeOf(
  db: Database,
  record: AttendanceRecord,
  student?: Student,
  sub?: Subscription,
): number {
  if (record.status === "cancelled" || record.noCharge) return 0;
  const charged = positiveMoney(record.amountDeducted || 0);
  if (charged > 0) return charged;
  // Séance délibérément offerte : elle vaut bien zéro.
  if (record.freePeriodId || record.preStart || (record.waivedAmount ?? 0) > 0) return 0;
  if (record.status !== "present" && record.status !== "late") return 0;

  const stu = student ?? rowById(db.students, record.studentId);
  const tariff = sub ?? subscriptionOfSession(db, record.sessionId);
  if (!tariff || isFreeSub(stu, tariff.id)) return 0;
  const discount =
    studentEnrollmentFor(db, record.studentId, tariff.id)?.discount ??
    stu?.subscriptionDiscounts?.[tariff.id];
  return netPriceFor(studentListPrice(stu, tariff), discount);
}

// ---- Ce qu'une séance rapporte à l'ENSEIGNANT -----------------------------
/**
 * LE TARIF D'UNE SÉANCE POUR L'ENSEIGNANT — un seul calcul, partout.
 *
 * Deux chiffres décrivaient la même chose et pouvaient diverger : celui que les
 * écrans de paie AFFICHENT (« part / séance »), déduit du mois de l'emploi du
 * temps — prix du mois − part école, divisé par les séances — et celui que le
 * pointage ÉCRIVAIT, qui ne lisait que la colonne `teacherPerSeance`. Un emploi
 * dont la part école était saisie APRÈS coup portait donc un tarif affiché de
 * 350 DA la séance et des séances enregistrées à 0 : la paie annonçait 1 400 DA
 * le mois et n'en réglait que 1 050.
 *
 * Il n'y a plus qu'une réponse, et c'est celle-ci. L'ordre est celui de la
 * fiche : le TARIF DE L'EMPLOI DU TEMPS d'abord — c'est ce que l'école a saisi
 * en le créant — et, à défaut, le contrat au pourcentage de l'enseignant.
 * Le cas de l'élève a toujours le dernier mot (offert, « école seule »,
 * réduction), exactement comme sa fiche le promet.
 */
export function teacherSeanceRate(
  db: Database,
  session: ScheduleSession | undefined,
  sub: Subscription | undefined,
  student?: Student,
  /** ce que la séance a coûté à l'élève — ne sert qu'au contrat au pourcentage */
  base = 0,
): number {
  if (student) {
    if (isFreeSub(student, sub?.id)) return 0;
    // « École seule » : l'option se coche emploi par emploi. Sur un emploi
    // ACTIVÉ l'enseignant ne touche rien pour cet élève.
    if (isSchoolOnlySub(student, sub?.id, session?.teacherId)) return 0;
  }
  // L'emploi du temps porte un tarif : il fait foi. C'est très exactement le
  // chiffre que la colonne « part / séance » des écrans de paie affiche.
  const rate = teacherSeanceShareOf(sub);
  if (rate > 0) {
    return student ? studentTeacherPerSeance(student, sub, session?.teacherId) : rate;
  }
  // Sinon, le pourcentage inscrit sur sa fiche — « mensuel » et « par groupe »
  // ne touchent rien d'un pourcentage de ce que l'élève a payé.
  const teacher = rowById(db.teachers, session?.teacherId);
  if (!teacher || teacher.paymentType !== "percentage") return 0;
  const gross = positiveMoney((positiveMoney(base) * (teacher.percentage ?? 0)) / 100);
  return positiveMoney(gross - caseReductionCut(student, "teacher", gross, sub));
}

/**
 * CE QU'UNE SÉANCE DÉJÀ POINTÉE RAPPORTE À L'ENSEIGNANT — le pendant exact de
 * `seanceChargeOf`, qui dit ce que la même séance coûte à l'élève.
 *
 * La part est relue au tarif D'AUJOURD'HUI de l'emploi du temps, parce que
 * c'est le seul chiffre que l'école ait jamais saisi : la ligne `unpaid_teacher`
 * écrite le jour du pointage n'en est qu'une copie, et elle peut manquer (la
 * séance a été pointée avant que l'emploi n'ait une part enseignant) ou avoir
 * vieilli. Une séance ANNULÉE ou « sans frais » ne rapporte rien, et une
 * période portes ouvertes qui ne paie pas les enseignants non plus.
 */
export function teacherSeanceDueOf(
  db: Database,
  record: AttendanceRecord,
  student?: Student,
  sub?: Subscription,
  session?: ScheduleSession,
): number {
  if (!consumesSeance(record)) return 0;
  const ses = session ?? rowById(db.sessions, record.sessionId);
  if (!ses?.teacherId) return 0;
  // Portes ouvertes : l'école a pu décider que la séance ne paie personne.
  if (record.freePeriodId) {
    const period = rowById(db.freePeriods, record.freePeriodId);
    if (period && !period.payTeachers) return 0;
  }
  const stu = student ?? rowById(db.students, record.studentId);
  const tariff = sub ?? subscriptionOfSession(db, record.sessionId);
  // La base du contrat au pourcentage : ce que la séance a coûté, ou ce
  // qu'elle aurait coûté si l'école ne l'avait pas offerte — il l'a enseignée.
  const base =
    seanceChargeOf(db, record, stu, tariff) || positiveMoney(record.waivedAmount ?? 0);
  return teacherSeanceRate(db, ses, tariff, stu, base);
}

/**
 * CETTE PART D'ENSEIGNANT N'A PLUS LIEU D'ÊTRE.
 *
 * Une part est écrite le jour du pointage, au cas que l'élève avait CE jour-là.
 * Que la réception coche ensuite cet emploi du temps OFFERT à l'élève (« cas
 * spécial ») — ou « école seulement » —, et la part ne correspond plus à rien :
 * l'enseignant n'est pas payé pour cet élève sur cet emploi-là, et cela vaut
 * pour TOUTES ses séances encore ouvertes, qu'elles aient été pointées avant ou
 * après la bascule. Sans cette règle, l'écran de paie affichait l'élève
 * « gratuit » avec, à côté, la part entière de ses anciennes séances — et la
 * réglait comme pour un élève ordinaire.
 *
 * Une part déjà RÉGLÉE n'est jamais concernée : l'argent a été versé, et le
 * passé ne se réécrit pas.
 */
export function teacherDueIsVoid(db: Database, due: UnpaidTeacherSession): boolean {
  if (due.paid) return false;
  const student = rowById(db.students, due.studentId);
  if (!student) return false;
  const sub = subscriptionOfSession(db, due.sessionId);
  if (!sub) return false;
  return isFreeSub(student, sub.id) || isSchoolOnlySub(student, sub.id, due.teacherId);
}

/**
 * L'IDENTIFIANT D'UNE PART QUE PERSONNE N'A ENCORE ÉCRITE.
 *
 * Une séance pointée avant que l'emploi du temps n'ait une part enseignant n'a
 * laissé AUCUNE ligne `unpaid_teacher` — et rien n'en créait jamais. Les écrans
 * de paie la reconstituent donc à la lecture, sous cet identifiant : il est
 * déterministe (même séance, même identifiant), si bien que le jour où le
 * règlement l'écrit vraiment en base, la ligne prend cet identifiant-là et la
 * reconstitution s'arrête d'elle-même. Jamais de doublon, jamais de part
 * fantôme.
 */
const VIRTUAL_DUE_PREFIX = "utpv";

export function virtualTeacherDueId(
  sessionId: string,
  studentId: string,
  dateKey: string,
): string {
  return [VIRTUAL_DUE_PREFIX, sessionId, studentId, dateKey].join("|");
}

export function parseVirtualTeacherDueId(
  id: string,
): { sessionId: string; studentId: string; dateKey: string } | undefined {
  const parts = id.split("|");
  if (parts.length !== 4 || parts[0] !== VIRTUAL_DUE_PREFIX) return undefined;
  return { sessionId: parts[1], studentId: parts[2], dateKey: parts[3] };
}

/**
 * L'ÉCART entre ce que les présences ont RÉELLEMENT débité du solde et ce
 * qu'elles auraient dû débiter (voir `seanceChargeOf`).
 *
 * Positif = des séances ont été suivies sans jamais être facturées. Le solde
 * stocké sur l'inscription est donc trop haut d'autant, et `soldFor` le corrige
 * pour que « consommé » et « Solde de l'emploi » ne se contredisent plus.
 * Vaut 0 sur une inscription saine — rien ne bouge alors nulle part.
 */
export function unbilledSeanceTotal(
  db: Database,
  studentId: string,
  subscriptionId: string,
): number {
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return 0;
  const rows = attendanceOf(db, studentId, sub.sessionId);
  if (rows.length === 0) return 0;
  const student = db.students.find((s) => s.id === studentId);
  let gap = 0;
  for (const rec of rows) {
    gap += seanceChargeOf(db, rec, student, sub) - positiveMoney(rec.amountDeducted || 0);
  }
  return money(gap);
}

/**
 * LES PRÉSENCES D'UN ÉLÈVE SUR UN CRÉNEAU, retrouvées sans relire la table.
 *
 * `soldFor` est appelé partout — une fois par élève et par emploi du temps sur
 * les listes, donc des milliers de fois sur un écran chargé. Balayer toute la
 * table des présences à chaque appel se paie cher : elles sont donc indexées
 * une seule fois par tableau, et l'index est jeté dès que le magasin réécrit ce
 * tableau (toute mutation le remplace, jamais ne le modifie en place).
 */
const attendanceIndex = new WeakMap<AttendanceRecord[], Map<string, AttendanceRecord[]>>();

function attendanceOf(
  db: Database,
  studentId: string,
  sessionId: string,
): AttendanceRecord[] {
  let index = attendanceIndex.get(db.attendance);
  if (!index) {
    index = new Map<string, AttendanceRecord[]>();
    for (const rec of db.attendance) {
      const key = `${rec.studentId}|${rec.sessionId}`;
      const list = index.get(key);
      if (list) list.push(rec);
      else index.set(key, [rec]);
    }
    attendanceIndex.set(db.attendance, index);
  }
  return index.get(`${studentId}|${sessionId}`) ?? [];
}

/**
 * LES VERSEMENTS D'UN ÉLÈVE SUR UN EMPLOI DU TEMPS, indexés comme les
 * présences : `soldFor` les relit une fois par élève et par emploi sur les
 * listes, et balayer toute la table des paiements à chaque appel se paie aussi
 * cher que de balayer celle des présences.
 */
const paymentIndex = new WeakMap<Payment[], Map<string, Payment[]>>();

// Arrays in useData are immutable. Keep student lookups tied to that exact
// array, rather than rescanning the school's ledger for every card/filter.
const studentRowsIndex = new WeakMap<object, Map<string, { studentId: string }[]>>();
function rowsForStudent<T extends { studentId: string }>(rows: T[], studentId: string): T[] {
  let index = studentRowsIndex.get(rows);
  if (!index) {
    index = new Map();
    for (const row of rows) {
      const list = index.get(row.studentId);
      if (list) list.push(row);
      else index.set(row.studentId, [row]);
    }
    studentRowsIndex.set(rows, index);
  }
  return (index.get(studentId) ?? []) as T[];
}

/**
 * LES LIGNES D'UNE TABLE RETROUVÉES PAR LEUR IDENTIFIANT, sans la relire.
 *
 * Même réponse que `rows.find((r) => r.id === id)` — la PREMIÈRE ligne qui
 * porte cet identifiant —, mais l'écran de paie pose la question pour chaque
 * présence de chaque élève : balayer la table des élèves à chaque fois rendait
 * le calcul quadratique. L'index suit la règle des autres : il est attaché au
 * tableau, et jeté dès que le magasin le remplace.
 */
const idIndex = new WeakMap<object, Map<string, unknown>>();
export function rowById<T extends { id: string }>(
  rows: T[],
  id: string | undefined,
): T | undefined {
  if (id === undefined) return undefined;
  let index = idIndex.get(rows) as Map<string, T> | undefined;
  if (!index) {
    index = new Map();
    for (const row of rows) if (!index.has(row.id)) index.set(row.id, row);
    idIndex.set(rows, index);
  }
  return index.get(id);
}

/** L'abonnement d'un emploi du temps — la même réponse que
 *  `db.subscriptions.find((x) => x.sessionId === sessionId)`, indexée. */
const subBySessionIndex = new WeakMap<Subscription[], Map<string, Subscription>>();
export function subscriptionOfSession(
  db: Database,
  sessionId: string | undefined,
): Subscription | undefined {
  if (sessionId === undefined) return undefined;
  let index = subBySessionIndex.get(db.subscriptions);
  if (!index) {
    index = new Map();
    for (const sub of db.subscriptions) if (!index.has(sub.sessionId)) index.set(sub.sessionId, sub);
    subBySessionIndex.set(db.subscriptions, index);
  }
  return index.get(sessionId);
}

/** Les élèves inscrits sur un abonnement, dans l'ordre de la table. */
const studentsBySubIndex = new WeakMap<Student[], Map<string, Student[]>>();
export function studentsOfSubscription(db: Database, subscriptionId: string): Student[] {
  let index = studentsBySubIndex.get(db.students);
  if (!index) {
    index = new Map();
    for (const st of db.students) {
      for (const id of new Set(st.subscriptionIds)) {
        const list = index.get(id);
        if (list) list.push(st);
        else index.set(id, [st]);
      }
    }
    studentsBySubIndex.set(db.students, index);
  }
  return index.get(subscriptionId) ?? [];
}

/** Toutes les présences d'un emploi du temps, dans l'ordre de la table. */
const attendanceBySessionIndex = new WeakMap<AttendanceRecord[], Map<string, AttendanceRecord[]>>();
export function attendanceOfSession(db: Database, sessionId: string): AttendanceRecord[] {
  let index = attendanceBySessionIndex.get(db.attendance);
  if (!index) {
    index = new Map();
    for (const rec of db.attendance) {
      const list = index.get(rec.sessionId);
      if (list) list.push(rec);
      else index.set(rec.sessionId, [rec]);
    }
    attendanceBySessionIndex.set(db.attendance, index);
  }
  return index.get(sessionId) ?? [];
}

/** Toutes les parts d'enseignant écrites sur un emploi du temps, dans l'ordre
 *  de la table. */
const unpaidBySessionIndex = new WeakMap<UnpaidTeacherSession[], Map<string, UnpaidTeacherSession[]>>();
export function teacherDuesOfSession(db: Database, sessionId: string): UnpaidTeacherSession[] {
  let index = unpaidBySessionIndex.get(db.unpaidTeacher);
  if (!index) {
    index = new Map();
    for (const u of db.unpaidTeacher) {
      const list = index.get(u.sessionId);
      if (list) list.push(u);
      else index.set(u.sessionId, [u]);
    }
    unpaidBySessionIndex.set(db.unpaidTeacher, index);
  }
  return index.get(sessionId) ?? [];
}

/**
 * CE QU'UN VERSEMENT A VRAIMENT CRÉDITÉ SUR L'EMPLOI DU TEMPS.
 *
 * Un achat porte deux chiffres : `amountPaid`, ce que la famille a tendu AU
 * GUICHET CE JOUR-LÀ, et `rest`, ce qu'elle devait encore. L'invariant de la
 * ligne est `amountPaid + rest = netTotal`.
 *
 * Mais une dette ne se solde JAMAIS en réécrivant `amountPaid` : tous les
 * chemins qui l'éteignent (« Règlement de dette », « Règlement dette M3 »,
 * l'avance de la caisse de l'école, la conversion d'un tarif) se contentent de
 * ramener `rest` à zéro et d'écrire un reçu à part — un reçu SANS emploi du
 * temps ni mois, puisqu'il solde la fiche entière.
 *
 * La ligne d'origine restait donc à « 0 DA versé » alors que la famille ne
 * devait plus rien : l'élève s'affichait à jour au guichet, et la part de son
 * enseignant restait RETENUE pour l'éternité — introuvable sur l'écran de paie
 * comme sur la fiche imprimée. C'est le cas d'« اسلام خويدمية ».
 *
 * Un versement crédite donc ce que la ligne a cessé de réclamer : le plus grand
 * de ce qui a été tendu et de ce que le prix net ne doit plus. Lire le crédit
 * ici, et nulle part ailleurs, fait que le même oubli ne peut plus revenir : le
 * jour où un nouveau chemin solde une dette, le crédit suit tout seul.
 */
export function paymentCredit(pay: Payment): number {
  const handed = positiveMoney(pay.amountPaid || 0);
  const covered = positiveMoney(positiveMoney(pay.netTotal || 0) - positiveMoney(pay.rest || 0));
  return Math.max(handed, covered);
}

function paymentsOf(db: Database, studentId: string, subscriptionId: string): Payment[] {
  let index = paymentIndex.get(db.payments);
  if (!index) {
    index = new Map<string, Payment[]>();
    for (const pay of db.payments) {
      if (!pay.subscriptionId) continue;
      const key = `${pay.studentId}|${pay.subscriptionId}`;
      const list = index.get(key);
      if (list) list.push(pay);
      else index.set(key, [pay]);
    }
    paymentIndex.set(db.payments, index);
  }
  return index.get(`${studentId}|${subscriptionId}`) ?? [];
}

/** Every attendance row of ONE student on ONE emploi, oldest first. */
export function sessionAttendance(
  db: Database,
  studentId: string,
  sessionId: string,
): AttendanceRecord[] {
  return [...attendanceOf(db, studentId, sessionId)]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * UNE SÉANCE PAR JOUR : les lignes d'un élève sur un emploi du temps, au plus
 * UNE par journée, de la plus ancienne à la plus récente.
 *
 * Un emploi du temps ne tient qu'une séance par jour, et le pointage le sait :
 * il réécrit la ligne du jour au lieu d'en ajouter une. Mais rien en base
 * n'interdit deux lignes le même jour — deux postes de la réception qui
 * pointent en même temps, un badge passé pendant qu'on clique sur la feuille.
 * La feuille n'en montrait qu'une (une case par séance), alors que le compteur
 * du mois et le solde les comptaient toutes : un mois de 4 séances affichait
 * « 5/4 » et l'élève payait la même séance deux fois.
 *
 * La ligne qui fait foi est celle que la case de la feuille affiche : celle qui
 * consomme la séance l'emporte sur une annulée, et à égalité la première
 * écrite. Mois, compteur et solde se lisent tous sur cette liste.
 */
const seanceRowsCache = new WeakMap<AttendanceRecord[], AttendanceRecord[]>();
export function seanceRows(
  db: Database,
  studentId: string,
  sessionId: string,
): AttendanceRecord[] {
  const rows = attendanceOf(db, studentId, sessionId);
  const cached = seanceRowsCache.get(rows);
  if (cached) return cached;
  const byDay = new Map<string, AttendanceRecord>();
  const ordered = [...rows].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
  );
  for (const rec of ordered) {
    const day = dayKeyOf(rec.timestamp);
    const kept = byDay.get(day);
    if (!kept || (consumesSeance(rec) && !consumesSeance(kept))) byDay.set(day, rec);
  }
  const out = ordered.filter((rec) => byDay.get(dayKeyOf(rec.timestamp)) === rec);
  if (rows.length > 0) seanceRowsCache.set(rows, out);
  return out;
}

/** …limited to the rows that actually burn a séance (they set the pace). */
export function cycleRecords(
  db: Database,
  studentId: string,
  sessionId: string,
): AttendanceRecord[] {
  return seanceRows(db, studentId, sessionId).filter(consumesSeance);
}

/**
 * LE CALENDRIER DU GROUPE : les jours où l'emploi du temps a réellement tenu
 * une séance, du plus ancien au plus récent — un jour par séance.
 *
 * C'est LUI qui découpe les mois, pour tous les élèves à la fois : la séance
 * n° 21 d'un emploi de 20 séances est la séance 1 du M2, quel que soit le
 * nombre de lignes qu'un élève a sur son compte. Le découpage se faisait
 * élève par élève (sa 21ᵉ ligne = son M2) : un élève qu'on avait oublié de
 * pointer une fois, ou qui portait une séance annulée, restait un cran en
 * arrière, et la feuille du M1 s'ouvrait sur une colonne S21 que l'emploi du
 * temps n'avait jamais prévue.
 *
 * Une ligne d'un élève venu en remplacement ne fait pas une séance du groupe.
 *
 * UNE SÉANCE ANNULÉE POUR LE GROUPE, ELLE, OCCUPE SA CASE DU MOIS.
 *
 * La feuille de présence l'affiche déjà en S3, S4… : la réception qui annule
 * les séances restantes d'un mois clôt ce mois. Le calendrier les ignorait, et
 * le mois restait « 2/4 · En cours » pour toujours — la séance suivante
 * retombait même dans ce mois-là. Elle ne coûte toujours rien à l'élève ni ne
 * rapporte rien à l'enseignant (le solde non consommé passe au mois suivant) :
 * elle fait simplement avancer le mois.
 */
const seanceDayIndex = new WeakMap<AttendanceRecord[], Map<string, string[]>>();
export function groupSeanceDays(db: Database, sessionId: string): string[] {
  let bySession = seanceDayIndex.get(db.attendance);
  if (!bySession) {
    const sets = new Map<string, Set<string>>();
    for (const rec of db.attendance) {
      if (rec.substituteGroup) continue;
      if (!consumesSeance(rec) && rec.status !== "cancelled") continue;
      const set = sets.get(rec.sessionId);
      if (set) set.add(dayKeyOf(rec.timestamp));
      else sets.set(rec.sessionId, new Set([dayKeyOf(rec.timestamp)]));
    }
    bySession = new Map([...sets].map(([id, set]) => [id, [...set].sort()]));
    seanceDayIndex.set(db.attendance, bySession);
  }
  return bySession.get(sessionId) ?? [];
}

/** Le rang (0 = première séance) de la séance du groupe tenue ce jour-là. Un
 *  jour sans séance du groupe se range juste après celles qui le précèdent. */
const seanceDayRank = new WeakMap<string[], Map<string, number>>();
export function groupSeancePosition(db: Database, sessionId: string, iso: string): number {
  const days = groupSeanceDays(db, sessionId);
  if (days.length === 0) return 0;
  const day = dayKeyOf(iso);
  // Le rang de chaque jour est indexé une fois par calendrier : la paie pose
  // cette question pour chaque présence, et `indexOf` la rendait quadratique.
  let rank = seanceDayRank.get(days);
  if (!rank) {
    rank = new Map(days.map((d, i) => [d, i]));
    seanceDayRank.set(days, rank);
  }
  const at = rank.get(day);
  if (at !== undefined) return at;
  // Jour sans séance du groupe : le nombre de jours qui le précèdent (le
  // calendrier est trié, une recherche dichotomique suffit).
  let lo = 0;
  let hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid] < day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Le mois (0 = M1) de l'emploi du temps auquel appartient une ligne. */
export function recordMonthIndex(db: Database, rec: AttendanceRecord, size: number): number {
  return Math.floor(groupSeancePosition(db, rec.sessionId, rec.timestamp) / Math.max(1, size));
}

/** Le groupe a-t-il tenu TOUTES les séances du mois `index` ? */
export function groupMonthDone(db: Database, sessionId: string, index: number, size: number): boolean {
  return groupSeanceDays(db, sessionId).length >= (index + 1) * size;
}

/** One month of one student on one emploi du temps. */
export interface MonthCycle {
  code: string;
  index: number;
  /** séances the month contains */
  size: number;
  /**
   * Séances of that month the student was NOT part of — he was registered
   * after they had been held. 0 on an ordinary month, `startSlot` on the month
   * he arrived on, and the whole `size` on a month that ran before him.
   * A séance of those he was pointed on all the same is HIS, and is not
   * counted here. What he can still attend is therefore `size - lead`, and
   * `done` never goes past it.
   */
  lead: number;
  /** the billable rows of that month, in order — one per séance (see `seanceRows`) */
  records: AttendanceRecord[];
  /** how many of the `size` séances are already used — séances, not rows */
  done: number;
  /** the month is over: its last séance has been recorded */
  complete: boolean;
  /** money the séances of that month took off the solde */
  consumed: number;
  /** money credited to that month */
  credited: number;
  /** reste positif du mois précédent, reporté sur celui-ci */
  carriedIn: number;
  /** reste positif de ce mois, reporté sur le suivant (le mois finit alors à 0) */
  carriedOut: number;
  /** carriedIn + credited − consumed − carriedOut. NEGATIVE = the student owes that much on that month. */
  balance: number;
  /** day the month opened (first billable séance) */
  startDate?: string;
  /** day it closed (only once complete) */
  endDate?: string;
}

/** LOCAL YYYY-MM-DD of a stored timestamp — the store writes ISO/UTC, and an
 *  evening séance would land on the wrong day if the string were just sliced. */
const dayKeyCache = new Map<string, string>();
export function dayKeyOf(iso: string): string {
  // Appelée des centaines de milliers de fois par les écrans de paie, sur les
  // mêmes horodatages : chaque réponse est retenue (le fuseau du poste ne
  // change pas en cours de session). `toLocaleDateString` passe par Intl et
  // coûtait à lui seul la moitié du calcul de la paie.
  const hit = dayKeyCache.get(iso);
  if (hit !== undefined) return hit;
  const d = new Date(iso);
  let key: string;
  if (Number.isNaN(d.getTime())) key = (iso || "").slice(0, 10);
  else {
    const y = d.getFullYear();
    key =
      y >= 1000 && y <= 9999
        ? `${y}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
        : d.toLocaleDateString("fr-CA");
  }
  if (dayKeyCache.size >= 250_000) dayKeyCache.clear();
  dayKeyCache.set(iso, key);
  return key;
}

const dayOfIso = dayKeyOf;

/**
 * Where ONE student's history starts on ONE emploi du temps.
 *
 * A child registered while the group is on its 2nd month, 3rd séance, does not
 * start the emploi at M1 · séance 1: the séances held before him were never
 * his. `subscriptionDates` carries that arrival point, and every month
 * calculation offsets his séances by it.
 */
export interface EnrollmentStart {
  /** 0-based month he came in on (M2 -> 1) */
  monthIndex: number;
  /** 0-based séance of that month he came in on (séance 3 -> 2) */
  slotIndex: number;
  /** séances of the emploi that ran before him: monthIndex × size + slotIndex */
  offset: number;
}

/** The arrival point of a student on an emploi — M1 · séance 1 when unmarked. */
export function enrollmentStart(
  db: Database,
  studentId: string,
  subscriptionId: string,
): EnrollmentStart {
  const size = cycleSizeOf(rowById(db.subscriptions, subscriptionId));
  const dates = rowById(db.students, studentId)?.subscriptionDates?.[subscriptionId];
  const month = Math.max(0, monthOrder(dates?.joinMonthCode || "M1"));
  const slot = Math.max(0, Math.round(dates?.joinSlotIndex ?? 0));
  // A slot spilling past the pack simply belongs to the month after it.
  const offset = month * size + slot;
  return { monthIndex: Math.floor(offset / size), slotIndex: offset % size, offset };
}

/**
 * The whole month history of ONE student on ONE emploi du temps: the séances
 * chunked `size` by `size`, with the money credited to each month.
 *
 * The chunking starts at his arrival point, not at séance 1: a student who came
 * in on M2 · séance 3 has his very first présence recorded there, and the two
 * séances that opened M2 are marked as never his (`lead`).
 */
export function enrollmentCycles(
  db: Database,
  studentId: string,
  subscriptionId: string,
): MonthCycle[] {
  const sub = rowById(db.subscriptions, subscriptionId);
  const size = cycleSizeOf(sub);
  const records = sub ? cycleRecords(db, studentId, sub.sessionId) : [];
  const start = enrollmentStart(db, studentId, subscriptionId);
  const student = rowById(db.students, studentId);

  // Money is attributed to the month reception credited it to.
  const credits: Record<string, number> = {};
  for (const p of paymentsOf(db, studentId, subscriptionId)) {
    const code = p.monthCode || "M1";
    credits[code] = (credits[code] ?? 0) + paymentCredit(p);
  }

  // Chaque ligne tombe dans le mois DU GROUPE où sa séance a été tenue (voir
  // `groupSeanceDays`) — jamais dans « sa n-ième ligne ».
  const posOfRec = new Map(
    records.map((a) => [a.id, sub ? groupSeancePosition(db, sub.sessionId, a.timestamp) : 0]),
  );
  const monthOfRec = new Map(
    records.map((a) => [a.id, Math.floor((posOfRec.get(a.id) ?? 0) / Math.max(1, size))]),
  );
  const fromRecords = records.reduce((mx, a) => Math.max(mx, (monthOfRec.get(a.id) ?? 0) + 1), 0);
  const fromCredits = Object.keys(credits).reduce((mx, c) => Math.max(mx, monthOrder(c) + 1), 0);
  let count = Math.max(1, start.monthIndex + 1, fromRecords, fromCredits);

  // LE RESTE SUIT L'ÉLÈVE. Ce qu'un mois n'a pas consommé (arrivé en cours de
  // mois, absences offertes…) passe au mois suivant, de mois en mois, au lieu
  // de rester bloqué sur un mois clos. Une dette, elle, reste sur son mois.
  const out: MonthCycle[] = [];
  let carry = 0;
  for (let i = 0; i < count; i++) {
    const slice = records.filter((a) => monthOfRec.get(a.id) === i);
    /**
     * LES CASES DU MOIS QU'IL OCCUPE — une par séance du groupe, jamais plus.
     *
     * Le compteur de la ligne se lit « séances suivies / séances qui sont les
     * siennes ». Il comptait ses LIGNES, alors que la feuille montre des CASES :
     * deux lignes sur la même séance faisaient « 5/4 » sur un mois de 4.
     */
    const slots = new Set(slice.map((a) => (posOfRec.get(a.id) ?? 0) - i * size));
    // What the month holds for HIM: the whole pack, minus the séances that ran
    // before he arrived (all of them on a month he was not there for)…
    const entryLead = i < start.monthIndex ? size : i === start.monthIndex ? start.slotIndex : 0;
    // …SAUF celles où il a quand même été pointé. Venu avant la date retenue
    // pour son inscription (pointé après coup, réinscrit, ou le calendrier du
    // groupe a bougé depuis), la séance est bel et bien la sienne : sa case est
    // pleine sur la feuille et elle est facturée. La laisser dans les séances
    // « d'avant lui » affichait « 4/3 » — plus de séances suivies que de
    // séances à suivre.
    let pointedBefore = 0;
    for (const s of slots) if (s < entryLead) pointedBefore++;
    const lead = entryLead - pointedBefore;
    const done = slots.size;
    const code = `M${i + 1}`;
    const consumed = money(
      slice.reduce((t, a) => t + seanceChargeOf(db, a, student, sub), 0),
    );
    const credited = credits[code] ?? 0;
    const carriedIn = carry;
    // Le mois se ferme quand LE GROUPE a tenu ses séances, même si l'élève
    // n'a pas été pointé sur chacune.
    const complete =
      size - lead > 0 &&
      (done >= size - lead || (!!sub && groupMonthDone(db, sub.sessionId, i, size)));
    const left = money(carriedIn + credited - consumed);
    // Le mois clos (ou déjà suivi d'un autre) passe son reste au suivant.
    const passes = left > 0 && (complete || i < count - 1);
    if (passes && i === count - 1) count++;
    carry = passes ? left : 0;
    out.push({
      code,
      index: i,
      size,
      lead,
      records: slice,
      done,
      complete,
      consumed,
      credited,
      carriedIn,
      carriedOut: carry,
      balance: passes ? 0 : left,
      startDate: slice[0] ? dayOfIso(slice[0].timestamp) : undefined,
      endDate: complete
        ? slice.length
          ? dayOfIso(slice[slice.length - 1].timestamp)
          : sub && groupSeanceDays(db, sub.sessionId)[(i + 1) * size - 1]
        : undefined,
    });
  }
  return out;
}

/** The month a student is CURRENTLY on for one emploi (0-based index). A month
 *  whose last séance has just been recorded is closed: the next one is open.
 *  A student registered mid-course starts on the month he came in on, even
 *  before his first présence. */
export function currentCycleIndex(db: Database, studentId: string, subscriptionId: string): number {
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return 0;
  const size = cycleSizeOf(sub);
  const start = enrollmentStart(db, studentId, subscriptionId).monthIndex;
  const records = cycleRecords(db, studentId, sub.sessionId);
  if (records.length === 0) return start;
  const last = records.reduce((mx, a) => Math.max(mx, recordMonthIndex(db, a, size)), 0);
  // Le groupe a tenu toutes les séances de ce mois : TOUT le groupe passe à
  // la séance 1 du mois suivant, pointé ou non sur chacune.
  return Math.max(start, groupMonthDone(db, sub.sessionId, last, size) ? last + 1 : last);
}

export function currentCycleCode(db: Database, studentId: string, subscriptionId: string): string {
  return `M${currentCycleIndex(db, studentId, subscriptionId) + 1}`;
}

/** The month `code` of one student on one emploi — synthesised (empty) when he
 *  has not reached it yet, so every screen can still render a row for it. */
export function cycleOf(
  db: Database,
  studentId: string,
  subscriptionId: string,
  code: string,
): MonthCycle {
  const idx = Math.max(0, monthOrder(code));
  const all = enrollmentCycles(db, studentId, subscriptionId);
  if (all[idx]) return all[idx];
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  return {
    code: `M${idx + 1}`,
    index: idx,
    size: cycleSizeOf(sub),
    lead: 0,
    records: [],
    done: 0,
    complete: false,
    consumed: 0,
    credited: 0,
    carriedIn: 0,
    carriedOut: 0,
    balance: 0,
  };
}

/** The month code an attendance row falls in, for its own emploi du temps. */
export function monthCodeOfAttendance(db: Database, record: AttendanceRecord): string | null {
  const sub = db.subscriptions.find((s) => s.sessionId === record.sessionId);
  if (!sub) return null;
  if (!consumesSeance(record)) return null;
  return `M${recordMonthIndex(db, record, cycleSizeOf(sub)) + 1}`;
}

/** Current month of a whole GROUP: the month most of its students are on, so
 *  the présence sheet opens where the work actually is. `exceptStudentId` is
 *  left out of the vote — the one being registered must not decide where the
 *  group stands. */
export function sessionCurrentMonthCode(
  db: Database,
  sessionId: string,
  exceptStudentId?: string,
): string {
  const sub = db.subscriptions.find((s) => s.sessionId === sessionId);
  if (!sub) return "M1";
  const students = sessionEnrolledStudents(db, sessionId).filter(
    (s) => s.id !== exceptStudentId,
  );
  if (students.length === 0) return "M1";
  const tally = new Map<number, number>();
  for (const stu of students) {
    const i = currentCycleIndex(db, stu.id, sub.id);
    tally.set(i, (tally.get(i) ?? 0) + 1);
  }
  let best = 0;
  let bestCount = -1;
  for (const [i, n] of tally) {
    if (n > bestCount || (n === bestCount && i < best)) {
      best = i;
      bestCount = n;
    }
  }
  return `M${best + 1}`;
}

/** Neutral fallback for the few screens that group loose money by month. */
export function currentMonthCode(): string {
  return "M1";
}

// ---- Solde (money left on ONE emploi du temps) ------------------------------
/** What is left on an inscription. Negative = the student owes that much. */
export function enrollmentBalance(enrollment?: Enrollment): number {
  return money(enrollment?.balance ?? 0);
}

export function studentEnrollmentFor(
  db: Database,
  studentId: string,
  subscriptionId: string,
): Enrollment | undefined {
  // Même réponse que `find` sur toute la table : les lignes de l'élève sont
  // gardées dans l'ordre de la table, la première qui convient l'emporte.
  return rowsForStudent(db.enrollments, studentId).find((e) => e.subscriptionId === subscriptionId);
}

/**
 * SOLDE D'UN ÉLÈVE SUR UN EMPLOI DU TEMPS : CE QU'IL Y A VERSÉ, MOINS CE QUE
 * SES SÉANCES Y ONT COÛTÉ. Rien d'autre.
 *
 * Il se LIT dans le même grand livre que les mois — les versements de cet
 * emploi d'un côté, `seanceChargeOf` de chaque présence de l'autre — au lieu
 * d'être recopié depuis le compteur `enrollments.balance`. Ce compteur reste
 * tenu à jour (c'est lui que la base stocke et que les anciens écrans lisent),
 * mais il ne décide plus de rien : une écriture qui l'avait manqué — une
 * séance badgée avant que l'inscription n'ait sa ligne, une ligne d'inscription
 * écrite deux fois, un encaissement tombé sur l'une et les présences sur
 * l'autre — le faisait dériver, et la feuille de présence affichait alors
 * « Versé 2 000 DA · consommé 2 000 DA · mois clos ✅ » ET « Solde de l'emploi :
 * 2 000 DA dus » sur la même ligne, en réclamant à l'élève un argent qu'il
 * avait déjà donné.
 *
 * Le grand livre, lui, ne peut pas se contredire : la somme des « reste » de
 * tous les mois EST le solde de l'emploi, par construction.
 */
export function soldFor(db: Database, studentId: string, subscriptionId: string): number {
  const sub = rowById(db.subscriptions, subscriptionId);
  // Un tarif introuvable (emploi effacé d'une vieille base) : il ne reste que
  // le compteur pour dire ce que l'élève avait dessus.
  if (!sub) return money(enrollmentBalance(studentEnrollmentFor(db, studentId, subscriptionId)));
  const student = rowById(db.students, studentId);
  let consumed = 0;
  // Une séance par jour : une ligne en double ne se paie pas deux fois (voir
  // `seanceRows`), exactement comme le mois ne la compte qu'une fois.
  for (const rec of seanceRows(db, studentId, sub.sessionId)) {
    consumed += seanceChargeOf(db, rec, student, sub);
  }
  let credited = 0;
  for (const pay of paymentsOf(db, studentId, subscriptionId)) {
    credited += paymentCredit(pay);
  }
  return money(credited - consumed);
}

/**
 * L'ÉCART entre le compteur `enrollments.balance` et ce grand livre.
 *
 * Il vaut zéro sur une inscription saine. Ailleurs, c'est exactement ce que le
 * script de réparation SQL réécrit dans la colonne
 * (`supabase/update-2026-09-23-seance-du-jour-et-date-d-inscription.sql`) : de
 * quoi mesurer la dérive depuis l'application avant de la corriger en base.
 */
export function soldDriftOf(db: Database, studentId: string, subscriptionId: string): number {
  const stored = enrollmentBalance(studentEnrollmentFor(db, studentId, subscriptionId));
  return money(stored - soldFor(db, studentId, subscriptionId));
}

export type SoldStatus = "ok" | "low" | "empty" | "debt";
/** How a solde reads on the cards: healthy, about to run out, empty, in debt. */
export function soldStatus(balance: number, unitPrice: number): SoldStatus {
  if (balance < 0) return "debt";
  if (balance === 0) return "empty";
  if (unitPrice > 0 && balance < unitPrice * 2) return "low";
  return "ok";
}

/**
 * Everything a student owes across his emplois du temps (soldes in the red).
 *
 * Emploi par emploi, et par le MÊME grand livre que `soldFor` : le total
 * annoncé sur sa fiche est donc exactement la somme des soldes que ses emplois
 * affichent, sans qu'un compteur qui a dérivé puisse en inventer un de plus.
 * Les emplois QUITTÉS comptent aussi — partir d'un groupe n'efface pas ce qu'on
 * y devait.
 */
export function studentSoldDebt(db: Database, studentId: string): number {
  const student = rowById(db.students, studentId);
  if (!student) return 0;
  return studentSubscriptionHistory(db, student).reduce(
    (t, subId) => t + Math.max(0, -soldFor(db, studentId, subId)),
    0,
  );
}

export const EXPIRY_WARNING_DAYS = 7;
export type FormationExpiryStatus = "active" | "expiring" | "expired";
export function formationExpiryStatus(expiryDate: string): FormationExpiryStatus {
  const days = daysUntil(expiryDate);
  if (days < 0) return "expired";
  if (days <= EXPIRY_WARNING_DAYS) return "expiring";
  return "active";
}

// ---- Séances: inscriptions, remaining, debt, payments ----------------------
/** The inscription ran out of TIME (monthly plan or formation over). */
export function isEnrollmentExpired(enrollment: Enrollment): boolean {
  return !!enrollment.expiryDate && daysUntil(enrollment.expiryDate) < 0;
}

/**
 * Séances still usable on one inscription. Never negative — and always 0 once
 * the inscription expired: a month that is over takes its unused séances with
 * it, exactly like the scanner, which refuses the card past the expiry date.
 */
export function remainingSeances(enrollment: Enrollment): number {
  if (isEnrollmentExpired(enrollment)) return 0;
  return Math.max(0, enrollment.paidSeances - enrollment.consumedSeances);
}

/** Séances the student paid for but lost when the inscription expired. */
export function lostSeances(enrollment: Enrollment): number {
  if (!isEnrollmentExpired(enrollment)) return 0;
  return Math.max(0, enrollment.paidSeances - enrollment.consumedSeances);
}

/** Raw difference — negative when attendance ran past what was paid for. */
export function seanceBalance(enrollment: Enrollment): number {
  return enrollment.paidSeances - enrollment.consumedSeances;
}

export function studentEnrollments(db: Database, studentId: string): Enrollment[] {
  return [...rowsForStudent(db.enrollments, studentId)];
}

/** Total séances left across every inscription of a student. */
export function totalRemainingSeances(db: Database, studentId: string): number {
  return studentEnrollments(db, studentId).reduce((s, e) => s + remainingSeances(e), 0);
}

/** Séances the student actually attended. A manually recorded absence is a row
 *  of the attendance table too, so only present/late count as a presence. */
export function attendedSeances(db: Database, studentId: string): number {
  return db.attendance.filter((a) => a.studentId === studentId && a.status !== "absent").length;
}

export function studentPayments(db: Database, studentId: string): Payment[] {
  return [...rowsForStudent(db.payments, studentId)]
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * What the student still owes, all emplois du temps together: every solde in
 * the red, plus whatever an old purchase left unpaid.
 */
export function studentDebt(db: Database, studentId: string): number {
  const rests = rowsForStudent(db.payments, studentId)
    .reduce((s, p) => s + p.rest, 0);
  return Math.max(0, rests + studentSoldDebt(db, studentId));
}

/** Total debt of the school's students. */
export function totalStudentDebt(db: Database): number {
  return db.students.reduce((s, st) => s + studentDebt(db, st.id), 0);
}

// ---- Debt split by month (each emploi counts its own M1, M2 …) --------------
/** Payments that still carry an unpaid remainder. */
export function studentUnpaidPayments(db: Database, studentId: string): Payment[] {
  return rowsForStudent(db.payments, studentId).filter((p) => p.rest > 0);
}

/**
 * Every emploi du temps a student has EVER been on — the ones he follows today
 * plus the ones he has been taken off. A désinscription only removes him from
 * the roster: his présences, ses paiements et son solde restent, so every
 * history screen reads this list rather than `subscriptionIds`.
 */
export function studentSubscriptionHistory(db: Database, student: Student): string[] {
  const ids = new Set(student.subscriptionIds);
  for (const id of Object.keys(student.subscriptionDates ?? {})) ids.add(id);
  for (const e of rowsForStudent(db.enrollments, student.id)) ids.add(e.subscriptionId);
  return [...ids].filter((id) => !!rowById(db.subscriptions, id));
}

/** The emplois he has LEFT — those in his history he no longer follows. */
export function studentPastSubscriptions(db: Database, student: Student): string[] {
  return studentSubscriptionHistory(db, student).filter(
    (id) => !student.subscriptionIds.includes(id),
  );
}

/** The day a student was taken off an emploi du temps, when he was. */
export function unsubscribedAtOf(
  db: Database,
  studentId: string,
  subscriptionId: string,
): string | undefined {
  const student = db.students.find((s) => s.id === studentId);
  if (!student || student.subscriptionIds.includes(subscriptionId)) return undefined;
  return student.subscriptionDates?.[subscriptionId]?.unsubscribedAt;
}

/** One emploi du temps a student is behind on, for ONE of its months. */
export interface SoldDebtRow {
  subscriptionId: string;
  sessionId: string;
  label: string;
  code: string;
  debt: number;
}

/**
 * Every month, of every emploi, the student is in the red on. Because months
 * are per-emploi, "M2" here means "the 2nd month OF THAT emploi" — two rows
 * with the same code may well cover totally different dates.
 */
export function studentSoldDebtRows(db: Database, studentId: string): SoldDebtRow[] {
  const student = rowById(db.students, studentId);
  if (!student) return [];
  const out: SoldDebtRow[] = [];
  // The emplois he LEFT are included: leaving a group never cancels what is
  // still owed on it, and the fiche must keep showing that money.
  for (const subId of studentSubscriptionHistory(db, student)) {
    const sub = rowById(db.subscriptions, subId);
    if (!sub) continue;
    for (const cycle of enrollmentCycles(db, studentId, subId)) {
      if (cycle.balance >= 0) continue;
      out.push({
        subscriptionId: subId,
        sessionId: sub.sessionId,
        label: subscriptionLabel(db, sub),
        code: cycle.code,
        debt: -cycle.balance,
      });
    }
  }
  return out;
}

/** Ce que l'encaissement propose à la réception, sur UN mois d'UN emploi. */
export interface MonthProposal {
  /** prix d'une séance pour cet élève, son cas et sa remise appliqués */
  unit: number;
  /** les séances de ce mois qui sont les SIENNES : le pack, moins celles
   *  tenues avant son inscription — elles ne furent jamais à lui */
  mine: number;
  /** ce qu'il a déjà versé sur ce mois */
  credited: number;
  /** le reste du mois précédent, reporté sur celui-ci : il paie aussi ce mois */
  carried: number;
  /** séances que ce versement (report compris) couvre déjà */
  covered: number;
  /** séances qu'il doit encore, comptées DEPUIS SA PREMIÈRE du mois */
  billable: number;
  /** ce que ces séances coûtent — le montant proposé */
  total: number;
  /** la séance où il en est de son pointage : une information affichée, jamais
   *  la base du calcul */
  current: number;
}

/**
 * CE QU'IL RESTE À PAYER SUR UN MOIS — COMPTÉ DEPUIS SA PREMIÈRE SÉANCE.
 *
 * L'erreur qu'il faut éviter tient en une phrase : VENIR À UNE SÉANCE NE LA
 * PAIE PAS. Un élève qui entre dans le mois à la séance 1 et qui a déjà été
 * pointé une fois en est à sa deuxième — et il doit toujours les quatre, la
 * première comprise. Partir de son dernier pointage pour proposer un montant
 * laissait donc les séances déjà tenues impayées, et le mois se terminait avec
 * un trou que personne ne voyait passer.
 *
 * Le calcul part de sa PREMIÈRE séance du mois : son mois entier — les séances
 * tenues avant son inscription en moins, puisqu'elles ne furent jamais les
 * siennes — moins ce qu'il a déjà versé dessus.
 */
export function monthProposal(
  db: Database,
  studentId: string,
  subscriptionId: string,
  code: string,
): MonthProposal {
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  const student = db.students.find((s) => s.id === studentId);
  const cycle = cycleOf(db, studentId, subscriptionId, code);

  // Son tarif à LUI : un « école seule » ne paie que la part de l'école, et une
  // remise s'applique avant tout calcul.
  const enrollment = db.enrollments.find(
    (e) => e.studentId === studentId && e.subscriptionId === subscriptionId,
  );
  const unit = netPriceFor(
    studentListPrice(student, sub),
    enrollment?.discount ?? student?.subscriptionDiscounts?.[subscriptionId],
  );

  const mine = Math.max(0, cycle.size - cycle.lead);
  const credited = positiveMoney(cycle.credited);
  // Le reste d'un mois clos a déjà payé une partie de celui-ci : le guichet ne
  // le réclame pas une seconde fois.
  const carried = positiveMoney(cycle.carriedIn);
  const funds = money(credited + carried);
  const total = positiveMoney(mine * unit - funds);
  const covered = unit > 0 ? Math.min(mine, Math.floor(funds / unit + 1e-9)) : 0;

  return {
    unit,
    mine,
    credited,
    carried,
    covered,
    billable: Math.max(0, mine - covered),
    total,
    current: Math.min(cycle.done + 1, Math.max(mine, 1)),
  };
}

// ---- Frais portés au compte d'un élève -------------------------------------
/**
 * CE QU'UN FRAIS DOIT ENCORE : son montant, moins ce qui a déjà été versé
 * dessus. Jamais un nombre négatif — trop-perçu ou pas, un frais réglé ne doit
 * plus rien.
 */
export function chargeRemaining(charge: StudentCharge): number {
  return positiveMoney(charge.amount - (charge.paidAmount ?? 0));
}

/** TOUS les frais d'un élève, du plus récent au plus ancien. */
export function studentChargesOf(db: Database, studentId: string): StudentCharge[] {
  return [...rowsForStudent(db.studentCharges, studentId)]
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/** Ceux qui doivent ENCORE quelque chose — ceux qui alertent. */
export function studentOpenCharges(db: Database, studentId: string): StudentCharge[] {
  return studentChargesOf(db, studentId).filter((c) => chargeRemaining(c) > 0);
}

/**
 * CE QUE L'ÉLÈVE DOIT SUR SES FRAIS, tous frais confondus.
 *
 * À ne pas confondre avec `studentDebt`, qui est sa SCOLARITÉ : c'est elle, et
 * elle seule, qui retient la part d'un enseignant. Un livre impayé alerte le
 * guichet mais ne prive personne de sa paie.
 */
export function studentChargeDebt(db: Database, studentId: string): number {
  return money(studentOpenCharges(db, studentId).reduce((t, c) => t + chargeRemaining(c), 0));
}

/** Les frais que l'école s'est avancée à elle-même et qui restent à récupérer. */
export function studentAdvanceDebt(db: Database, studentId: string): number {
  return money(
    studentOpenCharges(db, studentId)
      .filter((c) => c.origin === "school_advance")
      .reduce((t, c) => t + chargeRemaining(c), 0),
  );
}

/** Les versements qui ont réglé un frais donné, du plus récent au plus ancien. */
export function chargePayments(db: Database, chargeId: string): Payment[] {
  return db.payments
    .filter((p) => p.chargeId === chargeId)
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Ce que TOUTE l'école attend encore sur les frais de ses élèves. */
export function totalStudentChargeDebt(db: Database): number {
  return money(db.students.reduce((t, st) => t + studentChargeDebt(db, st.id), 0));
}

/**
 * TOUT CE QU'UN ÉLÈVE DOIT, scolarité ET frais réunis — le seul nombre à
 * afficher quand on veut dire « il doit de l'argent ». Les deux dettes vivent
 * séparément parce qu'elles n'ont pas les mêmes conséquences, mais au guichet
 * la famille n'en voit qu'une.
 */
export function studentTotalDue(db: Database, studentId: string): number {
  return money(studentDebt(db, studentId) + studentChargeDebt(db, studentId));
}

/** Une dette qu'un élève n'a pas payée : l'école l'a avancée de sa caisse. */
export interface SchoolAdvanceRow {
  paymentId: string;
  studentId: string;
  studentName: string;
  registrationNumber: string;
  phone: string;
  /** l'emploi du temps avancé, quand le versement en désigne un */
  label: string;
  monthCode: string;
  amount: number;
  date: string;
  /** ce que l'élève doit ENCORE, l'avance faite */
  stillOwed: number;
  /**
   * LE FRAIS QUI PORTE LE REMBOURSEMENT. L'avance n'est pas un souvenir : c'est
   * une dette de la famille envers l'école, encaissable au guichet comme
   * n'importe quel frais. `remaining` est ce qu'il en reste à récupérer.
   */
  chargeId?: string;
  remaining: number;
}

/**
 * CE QUE L'ÉCOLE A AVANCÉ DE SA PROPRE CAISSE, ÉLÈVE PAR ÉLÈVE.
 *
 * Quand une famille n'a pas payé, la part que ses séances rapportent à
 * l'enseignant est retenue. L'école peut refuser de le faire attendre et régler
 * à la place de la famille : le versement entre au crédit de l'élève, une
 * sortie du même montant le finance, et la part se débloque.
 *
 * Cet argent-là, l'école l'a sorti sans l'encaisser. C'est une alerte, et elle
 * appartient à l'ÉLÈVE — pas à la fiche de paie de son enseignant, qui est
 * soldée depuis longtemps. L'écran des étudiants la porte donc, du plus récent
 * au plus ancien, tant que personne ne l'a remboursée.
 */
export function schoolAdvancedRows(db: Database): SchoolAdvanceRow[] {
  return db.payments
    .filter((p) => p.paidFrom === "school_cash" && p.amountPaid > 0)
    .map((p) => {
      const student = db.students.find((s) => s.id === p.studentId);
      const sub = db.subscriptions.find((s) => s.id === p.subscriptionId);
      // Le frais né de cette avance, quand il existe : c'est lui qui dit ce
      // qu'il reste à récupérer. Une avance d'avant cette mécanique n'en a pas
      // — elle est alors entièrement à recouvrer, comme l'écran l'affichait.
      const charge = db.studentCharges.find(
        (c) => c.origin === "school_advance" && c.sourcePaymentId === p.id,
      );
      return {
        paymentId: p.id,
        studentId: p.studentId,
        studentName: student ? studentName(student) : "Élève supprimé",
        registrationNumber: student ? registrationNumberOf(db, student) : "—",
        phone: student?.phone ?? "",
        label: sub ? subscriptionLabel(db, sub) : (p.description ?? "Dette de l'élève"),
        monthCode: p.monthCode || "M1",
        amount: positiveMoney(p.amountPaid),
        date: p.date,
        stillOwed: student ? studentDebtSummary(db, p.studentId).total : 0,
        chargeId: charge?.id,
        remaining: charge ? chargeRemaining(charge) : positiveMoney(p.amountPaid),
      } satisfies SchoolAdvanceRow;
    })
    // Une avance remboursée n'alerte plus : elle a quitté la liste des choses
    // à réclamer le jour où la famille l'a rendue.
    .filter((r) => r.remaining > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.studentName.localeCompare(b.studentName));
}

/**
 * TOUT ce qu'un élève doit, dans le détail que l'écran de règlement demande :
 * les mois dans le rouge emploi par emploi, les restes laissés par d'anciens
 * paiements, et les frais d'inscription jamais réglés.
 *
 * C'est exactement l'ensemble que `studentHasDebt` regarde pour retenir la part
 * de l'enseignant : couvrir ce total, et rien de moins, débloque sa paie.
 */
export interface StudentDebtSummary {
  /** les mois dans le rouge, emploi par emploi */
  soldRows: SoldDebtRow[];
  /** ce que ces mois totalisent */
  soldDebt: number;
  /** ce que d'anciens paiements ont laissé impayé */
  rests: number;
  /** les frais d'inscription encore dus */
  registrationDue: number;
  total: number;
}

export function studentDebtSummary(db: Database, studentId: string): StudentDebtSummary {
  const soldRows = studentSoldDebtRows(db, studentId);
  const soldDebt = soldRows.reduce((s, r) => s + r.debt, 0);
  const rests = studentUnpaidPayments(db, studentId).reduce((s, p) => s + p.rest, 0);
  const registrationDue = positiveMoney(rowById(db.students, studentId)?.registrationDue ?? 0);
  return {
    soldRows,
    soldDebt,
    rests,
    registrationDue,
    total: soldDebt + rests + registrationDue,
  };
}

/**
 * CE QU'UN ÉLÈVE DOIT **SUR UN EMPLOI DU TEMPS** — et rien d'autre.
 *
 * `studentDebtSummary` répond « tout ce qu'il doit, partout ». C'est la bonne
 * réponse sur sa fiche, et la mauvaise sur la feuille de présence d'un groupe :
 * l'alerte du haut annonçait un élève « en dette » parce qu'il devait sur un
 * AUTRE cours, et réclamait au comptoir une somme que cet écran-là ne pouvait
 * même pas encaisser.
 *
 * Le partage se fait donc EMPLOI PAR EMPLOI :
 *
 *   · un MOIS dans le rouge appartient à l'emploi du temps qui l'a ouvert ;
 *   · un RESTE d'ancien paiement appartient à l'emploi qu'il a crédité ;
 *   · un FRAIS avancé par l'école pour débloquer un mois appartient à l'emploi
 *     de ce mois-là.
 *
 * Ce qui ne nomme AUCUN emploi du temps — un livre, une tenue, des frais
 * d'inscription, une ligne d'avant la colonne — n'appartient à aucun et reste
 * donc réclamable partout : la famille est au comptoir, et cet argent-là lui
 * sera réclamé de toute façon. Seul ce qui appartient à un AUTRE emploi sort
 * du compte, et c'est `other` qui le porte, à part, pour être signalé sans
 * jamais être additionné.
 */
export interface EmploiDebt {
  /** ses mois dans le rouge SUR cet emploi du temps */
  soldRows: SoldDebtRow[];
  /** scolarité due ici : ces mois, les restes qui y sont portés, l'inscription */
  school: number;
  /** ce que d'anciens paiements de cet emploi ont laissé impayé */
  rests: number;
  /** les frais d'inscription encore dus — ils ne relèvent d'aucun emploi */
  registrationDue: number;
  /** frais encore ouverts qui relèvent de cet emploi du temps, ou d'aucun */
  charges: number;
  /** ceux d'entre eux que l'école a avancés de sa caisse */
  advances: number;
  /** scolarité + frais : le seul nombre à afficher pour dire « il doit » */
  total: number;
  /** ce qu'il doit sur les AUTRES emplois du temps — signalé, jamais compté */
  other: number;
  /** ces autres mois, un par un — ce que le bouton « autres emplois » ouvre */
  otherRows: SoldDebtRow[];
}

export function studentEmploiDebt(
  db: Database,
  studentId: string,
  subscriptionId: string,
): EmploiDebt {
  const all = studentSoldDebtRows(db, studentId);
  const soldRows = all.filter((r) => r.subscriptionId === subscriptionId);
  const otherRows = all.filter((r) => r.subscriptionId !== subscriptionId);

  const unpaid = studentUnpaidPayments(db, studentId);
  const mineRest = (subId?: string) => !subId || subId === subscriptionId;
  const rests = money(
    unpaid.filter((p) => mineRest(p.subscriptionId)).reduce((s, p) => s + p.rest, 0),
  );
  const registrationDue = positiveMoney(rowById(db.students, studentId)?.registrationDue ?? 0);

  const openCharges = studentOpenCharges(db, studentId);
  const mine = openCharges.filter((c) => mineRest(c.subscriptionId));
  const charges = money(mine.reduce((t, c) => t + chargeRemaining(c), 0));
  const advances = money(
    mine.filter((c) => c.origin === "school_advance").reduce((t, c) => t + chargeRemaining(c), 0),
  );

  const school = money(soldRows.reduce((s, r) => s + r.debt, 0) + rests + registrationDue);
  const other = money(
    otherRows.reduce((s, r) => s + r.debt, 0) +
      unpaid.filter((p) => !mineRest(p.subscriptionId)).reduce((s, p) => s + p.rest, 0) +
      openCharges
        .filter((c) => !mineRest(c.subscriptionId))
        .reduce((t, c) => t + chargeRemaining(c), 0),
  );

  return {
    soldRows,
    school,
    rests,
    registrationDue,
    charges,
    advances,
    total: money(school + charges),
    other,
    otherRows,
  };
}

/**
 * D'OÙ vient l'argent versé sur UN mois d'UN emploi du temps.
 *
 * Un « fils d'enseignant » peut payer lui-même AVANT que son père ne soit
 * réglé : ces versements-là sont de la famille, et ils ne doivent plus être
 * retenus une seconde fois sur le salaire. Ceux qui sortent du salaire portent
 * `paidFrom: "teacher_salary"`, ceux que l'école a couverts `"school_cash"`.
 */
export interface CycleCredits {
  /** versé par la famille, au guichet */
  family: number;
  /** retenu sur le salaire d'un enseignant père */
  salary: number;
  /** crédité d'avance et PORTÉ sur le salaire du père — la retenue attend sa
   *  prochaine paie (`TeacherChildDebt`) */
  charged: number;
  /** couvert par la caisse de l'école */
  school: number;
  total: number;
}

export function cycleCredits(
  db: Database,
  studentId: string,
  subscriptionId: string,
  code: string,
): CycleCredits {
  const out: CycleCredits = { family: 0, salary: 0, charged: 0, school: 0, total: 0 };
  for (const p of db.payments) {
    if (p.studentId !== studentId || p.subscriptionId !== subscriptionId) continue;
    if ((p.monthCode || "M1") !== code) continue;
    const amount = positiveMoney(p.amountPaid || 0);
    if (amount <= 0) continue;
    if (p.paidFrom === "teacher_salary") out.salary += amount;
    else if (p.paidFrom === "teacher_debt") out.charged += amount;
    else if (p.paidFrom === "school_cash") out.school += amount;
    else out.family += amount;
    out.total += amount;
  }
  return out;
}

/** A student's outstanding debt grouped by month code, emplois merged. */
export function studentDebtByMonth(db: Database, studentId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of studentUnpaidPayments(db, studentId)) {
    const code = p.monthCode || "M1";
    out[code] = (out[code] ?? 0) + p.rest;
  }
  for (const row of studentSoldDebtRows(db, studentId)) {
    out[row.code] = (out[row.code] ?? 0) + row.debt;
  }
  return out;
}

export function studentMonthDebt(db: Database, studentId: string, code: string): number {
  return studentDebtByMonth(db, studentId)[code] ?? 0;
}

/** Debt carried from months earlier than the given one (the "arriérés"). */
export function studentPreviousMonthsDebt(db: Database, studentId: string, currentCode: string): number {
  const cur = monthOrder(currentCode);
  return Object.entries(studentDebtByMonth(db, studentId))
    .filter(([code]) => monthOrder(code) >= 0 && monthOrder(code) < cur)
    .reduce((s, [, amt]) => s + amt, 0);
}

/** Debt a student carries on OTHER emplois than the one being looked at. */
export function studentOtherSoldDebt(
  db: Database,
  studentId: string,
  exceptSubscriptionId: string,
): number {
  return studentSoldDebtRows(db, studentId)
    .filter((r) => r.subscriptionId !== exceptSubscriptionId)
    .reduce((s, r) => s + r.debt, 0);
}

/** Séances a student attended in ONE emploi during ONE of its months. */
export function presentSeancesInMonth(
  db: Database,
  studentId: string,
  sessionId: string,
  code: string,
): number {
  const sub = db.subscriptions.find((s) => s.sessionId === sessionId);
  if (!sub) return 0;
  return cycleOf(db, studentId, sub.id, code).records.filter((a) => a.status !== "absent").length;
}

export type EnrollmentExpiryStatus = "active" | "soon" | "expired";
/** Expiry state of one inscription — `active` when it never expires. */
export function enrollmentExpiryStatus(enrollment: Enrollment): EnrollmentExpiryStatus {
  if (!enrollment.expiryDate) return "active";
  const days = daysUntil(enrollment.expiryDate);
  if (days < 0) return "expired";
  if (days <= EXPIRY_WARNING_DAYS) return "soon";
  return "active";
}

/** The subscription (and thus the séance price) behind an inscription. */
export function enrollmentSubscription(db: Database, enrollment: Enrollment): Subscription | undefined {
  return db.subscriptions.find((s) => s.id === enrollment.subscriptionId);
}

/** Net price of one séance on this inscription, reduction applied. */
export function enrollmentUnitPrice(db: Database, enrollment: Enrollment): number {
  const sub = enrollmentSubscription(db, enrollment);
  return netPriceFor(seancePriceOf(sub), enrollment.discount);
}

/** L'emploi du temps sur lequel porte une inscription, sous son nom. */
export function enrollmentLabel(db: Database, enrollment: Enrollment): string {
  return sessionName(db, enrollmentSession(db, enrollment)) || "—";
}

/** L'emploi du temps (le créneau) d'une inscription. */
export function enrollmentSession(
  db: Database,
  enrollment: Enrollment,
): ScheduleSession | undefined {
  const sub = enrollmentSubscription(db, enrollment);
  return sub ? db.sessions.find((s) => s.id === sub.sessionId) : undefined;
}

/**
 * LE NOM D'UN VERSEMENT — celui que la liste des anciens paiements affiche et
 * celui que le reçu imprime, pour qu'on ne lise jamais deux noms différents
 * du même papier :
 *  - un règlement de frais porte le nom du frais (« Livre de maths ») ;
 *  - un achat de séances porte le nom de l'emploi du temps qu'il crédite, lu
 *    sur l'inscription, et à défaut sur l'emploi lui-même quand l'inscription
 *    a été supprimée depuis ;
 *  - sinon, ce que la saisie a écrit ce jour-là.
 */
export function paymentName(db: Database, payment: Payment): string {
  if (payment.chargeId) {
    const charge = db.studentCharges.find((c) => c.id === payment.chargeId);
    if (charge?.name) return charge.name;
  }
  const label = sessionName(db, paymentSession(db, payment));
  if (label) return label;

  const written = payment.description?.trim();
  if (written) return written;
  return payment.type === "debt_payment" ? "Règlement de dette" : "Versement";
}

/**
 * L'EMPLOI DU TEMPS SUR LEQUEL PORTE UN VERSEMENT, quand il en désigne un.
 *
 * On le cherche par l'inscription d'abord, puis sur le versement lui-même —
 * l'emploi y est écrit, ce qui le retrouve encore quand l'inscription a été
 * supprimée depuis. Un règlement de frais n'en désigne un que si le frais
 * lui-même en désigne un (une avance de l'école, par exemple).
 */
export function paymentSession(db: Database, payment: Payment): ScheduleSession | undefined {
  const enrollment = payment.enrollmentId
    ? db.enrollments.find((e) => e.id === payment.enrollmentId)
    : undefined;
  const viaEnrollment = enrollment ? enrollmentSession(db, enrollment) : undefined;
  if (viaEnrollment) return viaEnrollment;

  const subId =
    payment.subscriptionId ??
    (payment.chargeId
      ? db.studentCharges.find((c) => c.id === payment.chargeId)?.subscriptionId
      : undefined);
  const sub = subId ? db.subscriptions.find((s) => s.id === subId) : undefined;
  return sub ? db.sessions.find((s) => s.id === sub.sessionId) : undefined;
}

// ---- Teacher dues ----
export function teacherUnpaidSessions(db: Database, teacherId: string) {
  return db.unpaidTeacher.filter((u) => u.teacherId === teacherId && !u.paid);
}
export function teacherUnpaidTotal(db: Database, teacherId: string): number {
  return teacherUnpaidSessions(db, teacherId).reduce((s, u) => s + u.amount, 0);
}

/** A student is "en dette" as soon as any payment left a remainder, or a
 *  registration fee is still owed. Teachers are never paid for such a student's
 *  séances until the debt is cleared. */
export function studentHasDebt(db: Database, studentId: string): boolean {
  if (studentDebt(db, studentId) > 0) return true;
  return (rowById(db.students, studentId)?.registrationDue ?? 0) > 0;
}

/** Teacher dues that are actually payable now — the student behind them has NO
 *  outstanding debt. */
export function teacherPayableSessions(db: Database, teacherId: string) {
  return teacherUnpaidSessions(db, teacherId).filter((u) => !studentHasDebt(db, u.studentId));
}

/** Teacher dues WITHHELD because the student still owes money. They stay unpaid
 *  and reappear on the next settlement once the debt is cleared. */
export function teacherWithheldSessions(db: Database, teacherId: string) {
  return teacherUnpaidSessions(db, teacherId).filter((u) => studentHasDebt(db, u.studentId));
}

export function teacherPayableTotal(db: Database, teacherId: string): number {
  return teacherPayableSessions(db, teacherId).reduce((s, u) => s + u.amount, 0);
}
export function teacherWithheldTotal(db: Database, teacherId: string): number {
  return teacherWithheldSessions(db, teacherId).reduce((s, u) => s + u.amount, 0);
}

// ---- Money ----
/** What a subscription actually brought in: the séance purchases made on it.
 *  Attendance no longer moves money, so it is not counted here. */
export function subscriptionRevenue(db: Database, sub: Subscription): number {
  const enrollmentIds = new Set(
    db.enrollments.filter((e) => e.subscriptionId === sub.id).map((e) => e.id),
  );
  return db.payments
    .filter(
      (p) =>
        p.type === "subscription_payment" && p.enrollmentId && enrollmentIds.has(p.enrollmentId),
    )
    .reduce((s, p) => s + p.netTotal, 0);
}

export function cashBalance(db: Database, from?: Date, to?: Date): number {
  return db.cash
    .filter((c) => {
      const d = new Date(c.date);
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    })
    .reduce((s, c) => s + c.amount, 0);
}

/** Everything the school is still owed by its students (a positive number). */
export function totalDebt(db: Database): number {
  return totalStudentDebt(db);
}

export function totalRevenue(db: Database): number {
  return db.cash
    .filter((c) => c.type === "student_payment")
    .reduce((s, c) => s + c.amount, 0);
}

export function totalExpenses(db: Database): number {
  return db.expenses.reduce((s, e) => s + e.amount, 0);
}

// ---- Student registration numbers ------------------------------------------
/** "00001" — the number printed on the card and searched from every roster. */
export function formatRegistrationNumber(n: number): string {
  return String(Math.max(1, Math.round(n))).padStart(5, "0");
}

/** The number the NEXT student created will carry. Numbering starts at 00001. */
export function nextRegistrationNumber(db: Database): string {
  const max = db.students.reduce((top, s) => {
    const n = Number.parseInt(s.registrationNumber ?? "", 10);
    return Number.isFinite(n) && n > top ? n : top;
  }, 0);
  return formatRegistrationNumber(max + 1);
}

/** The number to show for a student — falls back on his rank in the list so a
 *  seeded student without one still reads as a number. */
export function registrationNumberOf(db: Database, student: Student): string {
  if (student.registrationNumber) return student.registrationNumber;
  const idx = db.students.findIndex((s) => s.id === student.id);
  return formatRegistrationNumber(idx + 1);
}

/** "000001" — the sequential number printed on a payment receipt (reçu de
 *  paiement). Counts every `Payment` row ever written, oldest first. */
export function receiptNumberOf(db: Database, paymentId?: string): string {
  const idx = paymentId ? db.payments.findIndex((p) => p.id === paymentId) : -1;
  const n = idx >= 0 ? idx + 1 : db.payments.length + 1;
  return String(Math.max(1, n)).padStart(6, "0");
}

/** "2024/2025" — the school year a date falls in; the year turns over in
 *  September, when the new "rentrée" starts. */
export function schoolYearLabel(dateIso?: string): string {
  const d = dateIso ? new Date(dateIso) : new Date();
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  return m >= 9 ? `${y}/${y + 1}` : `${y - 1}/${y}`;
}

/** The class/level(s) a student currently studies in, joined from his
 *  subscriptions — "Terminale (Sciences)" style; "-" when he has none. */
export function studentLevelLabel(db: Database, student: Student): string {
  const labels = new Set<string>();
  for (const subId of student.subscriptionIds) {
    const sub = db.subscriptions.find((s) => s.id === subId);
    const sess = sub ? db.sessions.find((se) => se.id === sub.sessionId) : undefined;
    const cls = sess ? db.classes.find((c) => c.id === sess.classId) : undefined;
    if (cls) labels.add(classLabel(db, cls));
  }
  return [...labels].join(" · ") || "-";
}

/**
 * EST-IL UN ÉLÈVE DE MATERNELLE ? — vrai dès que l'un des emplois du temps
 * qu'il suit relève d'une classe de niveau « maternelle ». C'est ce niveau, et
 * lui seul, qui ouvre l'encaissement de plusieurs emplois du temps sur un seul
 * reçu : à la maternelle, une famille règle souvent tous ses créneaux d'un coup.
 */
export function studentIsMaternelle(db: Database, student: Student): boolean {
  return student.subscriptionIds.some((subId) => {
    const sub = db.subscriptions.find((s) => s.id === subId);
    const sess = sub ? db.sessions.find((se) => se.id === sub.sessionId) : undefined;
    const cls = sess ? db.classes.find((c) => c.id === sess.classId) : undefined;
    return cls?.type !== "formation" && cls?.coursLevel === "maternelle";
  });
}

/** One search box for the rosters: full name, phone, or registration number
 *  (typing "12" finds 00012). */
export function studentMatches(db: Database, student: Student, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const num = registrationNumberOf(db, student);
  return (
    `${student.firstName} ${student.lastName}`.toLowerCase().includes(q) ||
    `${student.lastName} ${student.firstName}`.toLowerCase().includes(q) ||
    (student.phone ?? "").includes(q) ||
    // Le second numéro se cherche comme le premier : une famille qui appelle
    // depuis l'autre ligne doit se retrouver du premier coup.
    (student.phone2 ?? "").includes(q) ||
    num.includes(q) ||
    num.replace(/^0+/, "").includes(q.replace(/^0+/, ""))
  );
}

// ---- Student billing case labels -------------------------------------------
/** Short label of a student's billing case, shown next to his solde. */
export function studentCaseLabel(student: Student): string {
  switch (student.studentCase) {
    case "special": {
      // La gratuité se coche emploi par emploi : une fiche partiellement
      // offerte doit se lire comme telle, sinon la paie se lit à l'envers.
      const free = student.freeSubscriptionIds;
      if (free && !studentFullyFree(student)) {
        return free.length > 0
          ? `Cas spécial · ${free.length} emploi(s) offert(s)`
          : "Cas spécial · aucun emploi offert";
      }
      return "Cas spécial · gratuit";
    }
    case "teacher_child": {
      const pct = teacherChildReductionPct(student);
      const only = student.schoolOnlySubscriptionIds;
      const followed = student.subscriptionIds ?? [];
      if (only && followed.some((id) => !only.includes(id))) {
        const n = followed.filter((id) => only.includes(id)).length;
        return n > 0
          ? `Fils d'enseignant · ${n} emploi(s) école seule${pct > 0 ? ` -${pct}%` : ""}`
          : "Fils d'enseignant · école + enseignant";
      }
      return pct > 0 ? `Fils d'enseignant · école seule -${pct}%` : "Fils d'enseignant · école seule";
    }
    case "reduction": {
      // La réduction se coche emploi par emploi : une fiche partiellement
      // réduite doit se lire comme telle, sinon la paie se lit à l'envers.
      const perSub = student.subscriptionReductions;
      if (perSub) {
        const followed = student.subscriptionIds ?? [];
        const active = followed.filter((id) => hasReductionOnSub(student, id)).length;
        if (active < followed.length) {
          return active > 0 ? `Réduction · ${active} emploi(s)` : "Réduction · aucun emploi";
        }
      }
      return "Réduction";
    }
    case "school_only": {
      // L'option se coche emploi par emploi : une fiche partiellement activée
      // doit se lire comme telle, sinon la paie se lit à l'envers.
      const only = student.schoolOnlySubscriptionIds;
      if (only) {
        const followed = student.subscriptionIds ?? [];
        const active = followed.filter((id) => only.includes(id)).length;
        if (active < followed.length) {
          return active > 0
            ? `École seule · ${active} emploi(s)`
            : "École seule · aucun emploi";
        }
      }
      return "École seule";
    }
    default:
      return "";
  }
}

/**
 * LE CAS DE L'ÉLÈVE, LU SUR UN EMPLOI DU TEMPS PRÉCIS.
 *
 * Les trois cas détaillés — gratuité, « école seulement », réduction — se
 * cochent emploi par emploi. Sur un écran qui ne parle QUE d'un emploi (la
 * feuille de présence, la paie d'un enseignant, la fiche d'un groupe), le
 * libellé général mentirait : un élève « Réduction » dont la remise n'est PAS
 * active ici paie le tarif entier et rapporte sa part entière à l'enseignant.
 * Ce libellé-ci ne dit donc que ce qui vaut POUR CET EMPLOI DU TEMPS.
 */
export function studentCaseLabelFor(student: Student, subscriptionId?: string): string {
  if (subscriptionId && student.studentCase === "teacher_child") {
    if (!isSchoolOnlySub(student, subscriptionId)) return "Fils d'enseignant · école + enseignant";
    const pct = teacherChildReductionPct(student);
    return pct > 0 ? `Fils d'enseignant · école seule -${pct}%` : "Fils d'enseignant · école seule";
  }
  if (subscriptionId && student.studentCase === "reduction") {
    const red = reductionForSub(student, subscriptionId);
    // Réduction NON active ici : il est un élève comme les autres sur cet
    // emploi du temps, et le badge doit se taire plutôt que promettre une
    // remise que ni la caisse ni la paie n'appliqueront.
    return red ? `Réduction · ${caseReductionLabel(red)}` : "";
  }
  return studentCaseLabel(student);
}

/** Tone the case badge takes on the présence sheet. */
export function studentCaseTone(student: Student): "success" | "warning" | "primary" | "neutral" {
  switch (student.studentCase) {
    case "special":
      return "success";
    case "teacher_child":
      return "primary";
    case "reduction":
      return "warning";
    case "school_only":
      return "warning";
    default:
      return "neutral";
  }
}

// ---- Séance slots of one month ---------------------------------------------
/**
 * The séances the présence sheet prints as columns for ONE student, ONE emploi
 * and ONE of its months: the billable rows of that month plus the annulées that
 * happened inside its window, in the order they were recorded. The sheet then
 * pads to `cycleSizeOf(sub)` so an untouched month still shows its N columns.
 */
export function cycleSlots(
  db: Database,
  studentId: string,
  subscriptionId: string,
  code: string,
): AttendanceRecord[] {
  return cycleSlotGrid(db, studentId, subscriptionId, code).filter(
    (a): a is AttendanceRecord => !!a,
  );
}

/**
 * LES COLONNES D'UN MOIS, CASE PAR CASE : `size` cases exactement — la case n
 * est la n-ième séance que LE GROUPE a tenue ce mois-là, et elle porte la
 * ligne de cet élève ce jour-là (ou rien s'il n'a pas été pointé).
 *
 * Un mois de 20 séances a donc 20 colonnes, jamais 21 : une séance annulée
 * n'est pas une séance du groupe et ne pousse rien d'un cran.
 */
export function cycleSlotGrid(
  db: Database,
  studentId: string,
  subscriptionId: string,
  code: string,
): (AttendanceRecord | undefined)[] {
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return [];
  const size = cycleSizeOf(sub);
  const grid: (AttendanceRecord | undefined)[] = Array.from({ length: size }, () => undefined);
  const idx = Math.max(0, monthOrder(code));
  // A month that ran before he was registered holds nothing of his.
  if (idx < enrollmentStart(db, studentId, subscriptionId).monthIndex) return grid;
  const days = groupSeanceDays(db, sub.sessionId);
  const from = idx * size;
  const to = (idx + 1) * size;

  // Deux lignes le même jour : celle qui compte l'emporte sur l'annulée.
  const byDay = new Map<string, AttendanceRecord>();
  for (const rec of sessionAttendance(db, studentId, sub.sessionId)) {
    const day = dayKeyOf(rec.timestamp);
    const kept = byDay.get(day);
    if (!kept || (consumesSeance(rec) && !consumesSeance(kept))) byDay.set(day, rec);
  }
  const ordered = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));

  // 1) Les séances TENUES par le groupe occupent leur propre case.
  const loose: [string, AttendanceRecord][] = [];
  for (const [day, rec] of ordered) {
    const held = days.indexOf(day);
    if (held < 0) {
      loose.push([day, rec]);
      continue;
    }
    if (held >= from && held < to) grid[held - from] = rec;
  }

  // 2) UNE LIGNE N'EST JAMAIS ESCAMOTÉE DE LA FEUILLE.
  //
  // Le jour d'une séance ANNULÉE (ou d'un rattrapage hors calendrier) n'est
  // pas une séance du groupe : elle prend la place qui suit les séances tenues
  // avant elle. Plusieurs annulées D'AFFILÉE tombaient toutes sur cette même
  // case : seule la première s'affichait et la seconde semblait refusée. Chaque
  // ligne prend désormais la PREMIÈRE case libre à partir de là.
  for (const [day, rec] of loose) {
    let at = days.filter((d) => d < day).length;
    if (at < from) continue;
    while (at < to && grid[at - from]) at += 1;
    if (at < to) grid[at - from] = rec;
  }
  return grid;
}

/**
 * Columns of that month a student was not there for — they are printed blank
 * and never count as "pas encore pointé": the séances simply are not his.
 */
export function cycleLead(
  db: Database,
  studentId: string,
  subscriptionId: string,
  code: string,
): number {
  const idx = Math.max(0, monthOrder(code));
  const { monthIndex, slotIndex } = enrollmentStart(db, studentId, subscriptionId);
  if (idx < monthIndex) return cycleSizeOf(db.subscriptions.find((s) => s.id === subscriptionId));
  return idx === monthIndex ? slotIndex : 0;
}

/** Is the student part of that month of the emploi? A child registered on M2
 *  never appears on M1 — he was not there. */
export function enrolledInMonth(
  db: Database,
  studentId: string,
  subscriptionId: string,
  code: string,
): boolean {
  return (
    Math.max(0, monthOrder(code)) >= enrollmentStart(db, studentId, subscriptionId).monthIndex
  );
}

/** How many séance columns a month of this emploi shows. */
export function slotCountFor(db: Database, subscriptionId: string): number {
  // Toujours le nombre de séances que l'emploi du temps prévoit par mois.
  return cycleSizeOf(db.subscriptions.find((s) => s.id === subscriptionId));
}

/** The days a GROUP actually held a séance during one of its months, oldest
 *  first — the séances the sheet numbers S1, S2, S3 … */
export function sessionMonthDays(
  db: Database,
  subscriptionId: string,
  code: string,
): string[] {
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return [];
  const size = cycleSizeOf(sub);
  const idx = Math.max(0, monthOrder(code));
  return groupSeanceDays(db, sub.sessionId).slice(idx * size, (idx + 1) * size);
}

/**
 * TOUTES LES SÉANCES QU'UN EMPLOI DU TEMPS A TENUES, du premier jour au
 * dernier — un seul jour par séance, du plus ancien au plus récent.
 *
 * C'est la RÈGLE de l'emploi du temps : la séance n° 1 est sa première
 * journée, la n° 5 sa cinquième, et un pack de 4 les découpe en M1, M2 … Le
 * découpage ne dépend donc plus de « là où en est la majorité du groupe », qui
 * bascule au mois suivant dès que la séance du jour est pointée : deux
 * réceptions qui inscrivent le même élève avant et après le pointage écrivaient
 * deux points d'entrée différents, et l'élève inscrit APRÈS se retrouvait sur
 * le mois suivant — sa séance du jour n'existait nulle part.
 *
 * Une séance ANNULÉE n'a pas eu lieu : elle ne compte pas, exactement comme
 * elle ne compte pas dans les mois.
 */
export function sessionSeanceDays(
  db: Database,
  subscriptionId: string,
  /** l'élève qu'on inscrit : son propre historique ne décide pas où il entre */
  exceptStudentId?: string,
): string[] {
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return [];
  const days = new Set<string>();
  for (const rec of db.attendance) {
    if (rec.sessionId !== sub.sessionId) continue;
    if (rec.studentId === exceptStudentId) continue;
    if (!consumesSeance(rec)) continue;
    days.add(dayKeyOf(rec.timestamp));
  }
  return [...days].sort();
}

/**
 * OÙ UN ÉLÈVE INSCRIT LE `date` ENTRE SUR UN EMPLOI DU TEMPS.
 *
 * On ne regarde pas ce que le groupe a consommé, on regarde LE CALENDRIER DE
 * L'EMPLOI : la séance tenue ce jour-là est la n-ième de l'emploi depuis son
 * ouverture, et c'est celle-là que le nouvel élève prend. Un pack de 4 séances
 * la range alors en M(n/4) · séance (n%4).
 *
 *  - la séance du jour a déjà été pointée pour le groupe -> il la REJOINT
 *    (avant, le mois du groupe avait déjà basculé et l'élève était poussé au
 *    mois suivant : la séance du jour lui était refusée) ;
 *  - rien n'a encore été pointé ce jour-là -> il prend la séance suivante,
 *    c'est-à-dire précisément celle d'aujourd'hui ;
 *  - une date PASSÉE -> il se range entre les séances de ce jour-là, si bien
 *    qu'une inscription rétroactive suit les présences déjà écrites.
 */
export function joinPointFor(
  db: Database,
  subscriptionId: string,
  date: string,
  /** the student being registered — his own (empty) history must not count */
  exceptStudentId?: string,
): { monthCode: string; slotIndex: number } {
  const sub = db.subscriptions.find((s) => s.id === subscriptionId);
  if (!sub) return { monthCode: "M1", slotIndex: 0 };
  const size = cycleSizeOf(sub);

  /**
   * LÀ OÙ EN EST LE GROUPE : le nombre de séances que l'emploi du temps a
   * réellement tenues — chaque JOUR où le groupe a été pointé compte pour une
   * séance, quel que soit le nombre d'élèves pointés ce jour-là.
   *
   * Le point d'entrée se lisait sur un VOTE des élèves du groupe (la séance où
   * chacun en était). Or la réception ne pointe souvent que les présents : un
   * élève absent non pointé, ou inscrit en retard avant que les points
   * d'entrée n'existent, paraissait EN RETARD sur le groupe — et l'égalité
   * tranchant pour la séance la plus ancienne, le nouvel élève entrait à la
   * séance 1 ou 2 alors que le groupe était à la 3 : ses séances d'avant
   * s'ouvraient sur sa ligne comme s'il les devait.
   *
   * Seules les lignes d'un élève venu EN REMPLACEMENT d'un autre groupe sont
   * écartées : sa visite n'est pas une séance de ce groupe-ci, et elle ne doit
   * pas pousser le nouvel élève à la séance suivante.
   */
  const daySet = new Set<string>();
  for (const rec of db.attendance) {
    if (rec.sessionId !== sub.sessionId) continue;
    if (rec.studentId === exceptStudentId) continue;
    if (rec.substituteGroup || !consumesSeance(rec)) continue;
    daySet.add(dayKeyOf(rec.timestamp));
  }
  const days = [...daySet].sort();
  const held = days.indexOf(date);
  // Déjà pointée ce jour-là : il prend CETTE séance. Sinon il se range juste
  // après les séances qui la précèdent — la prochaine, ou celle du jour.
  const offset = held >= 0 ? held : days.filter((d) => d < date).length;
  return { monthCode: `M${Math.floor(offset / size) + 1}`, slotIndex: offset % size };
}

/**
 * LE MOIS AUQUEL APPARTIENT LA SÉANCE D'UN JOUR DONNÉ.
 *
 * La feuille de présence s'ouvre là-dessus — et non plus sur « le mois que vit
 * la majorité du groupe ». Les deux disaient la même chose tant que la séance
 * du jour n'était pas pointée ; une fois pointée, le vote basculait au mois
 * suivant et la feuille du jour changeait de mois sous les doigts de la
 * réception : la colonne qu'elle venait de cocher disparaissait, et un élève
 * inscrit à cet instant n'avait plus de case du tout.
 */
export function sessionMonthCodeOn(db: Database, sessionId: string, date: string): string {
  const sub = db.subscriptions.find((s) => s.sessionId === sessionId);
  if (!sub) return "M1";
  const size = cycleSizeOf(sub);
  const days = groupSeanceDays(db, sessionId);
  const at = days.indexOf(date);
  const index = at >= 0 ? at : days.filter((d) => d < date).length;
  return `M${Math.floor(index / size) + 1}`;
}

/** Ce qu'un créneau du jour affiche sur le tableau de bord : « pointés / élèves ». */
export interface DayPointage {
  /** les élèves que la feuille de cette date liste */
  roster: number;
  /** combien d'entre eux ont déjà une ligne ce jour-là — chacun une fois */
  marked: number;
  /** l'emploi du temps a un tarif (sinon, pas de feuille à pointer) */
  priced: boolean;
}

const WEEK_DAYS: Day[] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * « POINTÉS / ÉLÈVES », CRÉNEAU PAR CRÉNEAU — lu comme la feuille qu'il ouvre.
 *
 * Le tableau de bord comptait les LIGNES du jour face à TOUS les inscrits de
 * l'emploi : un élève pointé puis retiré du groupe, une ligne écrite en double
 * par deux postes, et un groupe de 4 élèves affichait « 5/4 ». On compte
 * désormais les élèves que la feuille de cette date liste (inscrits sur le
 * mois de la séance du jour, avec le tarif que la feuille lit), chacun une
 * seule fois : le même compte que ses tuiles « Élèves du groupe » et « À
 * pointer ». Le pointé ne dépasse donc jamais le nombre d'élèves.
 *
 * Une seule passe sur les présences et sur les élèves, quel que soit le
 * nombre de créneaux : l'écran le recalcule à chaque pointage.
 */
export function dayPointageBySession(db: Database, date: string): Map<string, DayPointage> {
  const dow = WEEK_DAYS[new Date(`${date}T12:00:00`).getDay()];
  const pointed = new Set<string>();
  for (const a of db.attendance) {
    if (dayKeyOf(a.timestamp) === date) pointed.add(`${a.studentId}|${a.sessionId}`);
  }
  // Le tarif que la feuille lit : le vivant d'abord, l'archivé à défaut.
  const subOf = new Map<string, Subscription>();
  for (const sub of db.subscriptions) {
    const kept = subOf.get(sub.sessionId);
    if (!kept || (kept.archivedAt && !sub.archivedAt)) subOf.set(sub.sessionId, sub);
  }
  const studentsOf = new Map<string, string[]>();
  for (const st of db.students) {
    for (const id of st.subscriptionIds) {
      const list = studentsOf.get(id);
      if (list) list.push(st.id);
      else studentsOf.set(id, [st.id]);
    }
  }

  const out = new Map<string, DayPointage>();
  for (const s of db.sessions) {
    const sub = subOf.get(s.id);
    // Seuls les créneaux de la journée affichée ont une feuille à compter.
    if (!sub || !s.days.includes(dow)) {
      out.set(s.id, { roster: 0, marked: 0, priced: !!sub });
      continue;
    }
    const monthCode = sessionMonthCodeOn(db, s.id, date);
    let roster = 0;
    let marked = 0;
    for (const studentId of studentsOf.get(sub.id) ?? []) {
      if (!enrolledInMonth(db, studentId, sub.id, monthCode)) continue;
      roster += 1;
      if (pointed.has(`${studentId}|${s.id}`)) marked += 1;
    }
    out.set(s.id, { roster, marked, priced: true });
  }
  return out;
}

/** The row written for ONE student on ONE emploi on ONE day, if any. */
export function attendanceOn(
  db: Database,
  studentId: string,
  sessionId: string,
  date: string,
): AttendanceRecord | undefined {
  return db.attendance.find(
    (a) => a.studentId === studentId && a.sessionId === sessionId && dayKeyOf(a.timestamp) === date,
  );
}


/**
 * CE QU'UNE SÉANCE LIBRE **SOLO** VAUT — pour l'école et pour l'enseignant.
 *
 * Le calcul est le même que pour une séance de groupe, à une différence près :
 * ici les élèves sont NOMMÉS, donc leur nombre n'est pas saisi, il se compte.
 * Une ligne sans nom et sans fiche n'est pas un élève : elle est ignorée, pour
 * qu'un champ resté vide ne facture jamais personne.
 */
export function soloSeanceTotals(seance: {
  attendees?: SoloSeanceAttendee[];
  pricePerStudent: number;
  schoolPerStudent: number;
}): SoloSeanceTotals {
  const attendees = (seance.attendees ?? [])
    .map((a) => ({ studentId: a.studentId || undefined, name: (a.name ?? "").trim() }))
    .filter((a) => a.studentId || a.name);
  const price = positiveMoney(seance.pricePerStudent || 0);
  const school = Math.min(positiveMoney(seance.schoolPerStudent || 0), price);
  const teacherPer = money(price - school);
  const students = attendees.length;
  return {
    attendees,
    students,
    pricePerStudent: price,
    schoolPerStudent: school,
    teacherPerStudent: teacherPer,
    total: money(students * price),
    schoolTotal: money(students * school),
    teacherTotal: money(students * teacherPer),
  };
}

export interface SoloSeanceTotals {
  /** les élèves retenus, nettoyés (les lignes vides sont écartées) */
  attendees: SoloSeanceAttendee[];
  students: number;
  pricePerStudent: number;
  schoolPerStudent: number;
  teacherPerStudent: number;
  total: number;
  schoolTotal: number;
  teacherTotal: number;
}

/**
 * LES SÉANCES LIBRES SOLO DONT L'ENSEIGNANT N'A PAS ENCORE TOUCHÉ SA PART.
 *
 * C'est la source unique de l'alerte — celle du tableau de bord, celle de la
 * carte de l'enseignant et celle du haut de sa fiche disent donc toutes la
 * même chose. Sans `teacherId`, ce sont toutes les séances de l'école.
 */
export function unpaidSoloSeances(db: Database, teacherId?: string): SoloSeance[] {
  return db.soloSeances
    .filter((g) => !g.teacherPaid)
    .filter((g) => (teacherId ? g.teacherId === teacherId : true))
    .filter((g) => soloSeanceTotals(g).teacherTotal > 0)
    .sort((a, b) => `${b.date}${b.createdAt ?? ""}`.localeCompare(`${a.date}${a.createdAt ?? ""}`));
}

/** Ce que l'école doit encore aux enseignants sur les séances libres solo. */
export function unpaidSoloSeanceTotal(db: Database, teacherId?: string): number {
  return money(
    unpaidSoloSeances(db, teacherId).reduce((t, g) => t + soloSeanceTotals(g).teacherTotal, 0),
  );
}

/** Les séances libres solo d'UN élève — celles où sa fiche est nommée. */
export function studentSoloSeances(db: Database, studentId: string): SoloSeance[] {
  return db.soloSeances
    .filter((g) => (g.attendees ?? []).some((a) => a.studentId === studentId))
    .sort((a, b) => `${b.date}`.localeCompare(`${a.date}`));
}

// ---- Séances libres de groupe ----------------------------------------------
/** Everything a "séance libre de groupe" is worth, from the three numbers
 *  reception typed. Never negative: the school's part is capped at the price. */
export interface GroupSeanceTotals {
  students: number;
  pricePerStudent: number;
  schoolPerStudent: number;
  /** what ONE student earns the teacher */
  teacherPerStudent: number;
  /** élèves × prix élève */
  total: number;
  /** élèves × part école */
  schoolTotal: number;
  /** élèves × part enseignant — what the fiche de paie pays */
  teacherTotal: number;
}

export function groupSeanceTotals(seance: {
  studentsCount: number;
  pricePerStudent: number;
  schoolPerStudent: number;
}): GroupSeanceTotals {
  // Le NOMBRE d'élèves est un entier ; les MONTANTS gardent leurs décimales
  // (437,50 DA la séance n'est pas 438 DA).
  const students = Math.max(0, Math.round(seance.studentsCount || 0));
  const price = positiveMoney(seance.pricePerStudent || 0);
  const school = Math.min(positiveMoney(seance.schoolPerStudent || 0), price);
  const teacherPer = money(price - school);
  return {
    students,
    pricePerStudent: price,
    schoolPerStudent: school,
    teacherPerStudent: teacherPer,
    total: money(students * price),
    schoolTotal: money(students * school),
    teacherTotal: money(students * teacherPer),
  };
}

/**
 * CE QU'UNE SÉANCE LIBRE D'UN PASSAGER PARTAGE — l'école et l'enseignant.
 *
 * La réception tape deux nombres : le prix TOTAL que le passager verse, et la
 * part que l'école garde. Le reste appartient à l'enseignant, et c'est cette
 * part-là que la paie du mois lui règle, séance par séance.
 *
 * Une séance enregistrée AVANT ce découpage n'a pas de part d'école écrite :
 * l'école gardait alors tout, donc la part de l'enseignant vaut zéro et aucun
 * ancien total ne change de valeur derrière le dos de personne.
 */
export interface IndependentTotals {
  price: number;
  school: number;
  teacher: number;
  /** la part de l'école n'a jamais été saisie (séance d'avant le découpage) */
  unsplit: boolean;
}

export function independentTotals(ind: {
  price?: number;
  schoolShare?: number;
}): IndependentTotals {
  const price = money(Math.max(0, ind.price ?? 0));
  const unsplit = ind.schoolShare === undefined || ind.schoolShare === null;
  const school = unsplit ? price : money(Math.min(Math.max(0, ind.schoolShare ?? 0), price));
  return { price, school, teacher: money(price - school), unsplit };
}

/**
 * Les séances libres d'un créneau, un jour donné — celles qui s'affichent sur
 * la feuille de présence de CETTE séance-là, et sur aucune autre.
 *
 * Un ÉLÈVE DÉJÀ INSCRIT peut venir suivre une séance de cet emploi du temps
 * sans y être inscrit : il paie sa séance et figure sur cette feuille comme
 * n'importe quel passager. Sa ligne porte alors un `studentId` — c'est la SEULE
 * différence, et elle sert à le nommer, pas à l'écarter.
 */
export function passagersOn(
  db: Database,
  sessionId: string,
  date: string,
): IndependentSession[] {
  return db.independent
    .filter((i) => i.sessionId === sessionId && i.date === date)
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
}

/** Qui a suivi cette séance libre : l'élève inscrit qu'elle nomme, ou le
 *  passager sans fiche — « Passager » quand on n'a même pas retenu son nom. */
export function passagerLabel(db: Database, ind: IndependentSession): string {
  if (ind.studentId) {
    const student = db.students.find((s) => s.id === ind.studentId);
    if (student) return studentName(student);
  }
  return ind.passagerName || "Passager";
}

/**
 * Toutes les séances libres qu'un élève a suivies, n'importe où — le mois
 * suivant, le mois précédent, un autre emploi du temps — sans qu'il y ait été
 * inscrit. Elle reste rattachée à sa fiche pour son historique, même si elle
 * n'entre ni dans son solde ni dans la liste du mois prochain d'aucun groupe.
 */
export function studentPassagerVisits(db: Database, studentId: string): IndependentSession[] {
  return db.independent
    .filter((i) => i.studentId === studentId)
    .sort((a, b) => `${b.date}${b.createdAt ?? ""}`.localeCompare(`${a.date}${a.createdAt ?? ""}`));
}

/** The séances libres de groupe of one teacher, most recent first. */
export function teacherGroupSeances(db: Database, teacherId: string): GroupSeance[] {
  return db.groupSeances
    .filter((g) => g.teacherId === teacherId)
    .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`));
}

/** What the séances libres de groupe have paid a teacher in total. */
export function teacherGroupSeanceTotal(db: Database, teacherId: string): number {
  return teacherGroupSeances(db, teacherId).reduce(
    (s, g) => s + groupSeanceTotals(g).teacherTotal,
    0,
  );
}

/** Readable hours of a séance libre de groupe. */
export function groupSeanceTimeLabel(g: GroupSeance): string {
  return `${g.startTime || "--:--"} → ${g.endTime || "--:--"}`;
}

// ---------------------------------------------------------------------------
// Où en est un élève de ses inscriptions — classe, année, emploi du temps
// ---------------------------------------------------------------------------

/**
 * UNE INSCRIPTION D'ÉLÈVE, LUE EN TOUTES LETTRES.
 *
 * Avant de changer un élève de créneau, la réception a besoin de voir où il en
 * est : dans QUELLE classe, sur QUELLE année, et sur QUEL emploi du temps. La
 * question paraît triviale, mais l'information était éclatée entre trois tables
 * — la classe porte le niveau et l'année, l'emploi porte le module, le groupe,
 * la salle et l'enseignant, l'abonnement porte le prix.
 *
 * Cette ligne les réunit, une fois, pour tous les écrans qui inscrivent.
 */
export interface StudentInscriptionRow {
  subscriptionId: string;
  sessionId: string;
  /** intitulé de l'emploi du temps (son titre, sinon le module) */
  label: string;
  className: string;
  /** « Primaire », « Formation » … */
  levelLabel: string;
  /** l'année ou la section de la classe ("4AP", "Grande section", …) */
  year: string;
  groupName: string;
  salleName: string;
  teacherName: string;
  daysLabel: string;
  timeLabel: string;
  /** prix d'une séance pour CET élève (son cas et sa remise appliqués) */
  unitPrice: number;
  /** son solde sur cet emploi du temps — négatif = ce qu'il doit */
  balance: number;
  /** cet emploi du temps lui est offert */
  offered: boolean;
  /** l'emploi du temps a été supprimé : la ligne n'est plus qu'un souvenir */
  archived: boolean;
  /** le jour où il a été retiré du groupe, s'il l'a été */
  leftOn?: string;
  /** il suit encore cet emploi du temps aujourd'hui */
  current: boolean;
}

/**
 * Les inscriptions d'un élève, celles d'aujourd'hui d'abord.
 *
 * `includePast` ajoute les emplois qu'il a QUITTÉS : sa fiche les garde, datés
 * de la sortie, et un écran qui l'inscrit ailleurs gagne à les montrer — c'est
 * souvent la raison pour laquelle on le déplace.
 */
export function studentInscriptionRows(
  db: Database,
  student: Student,
  opts: { includePast?: boolean } = {},
): StudentInscriptionRow[] {
  const ids = opts.includePast
    ? studentSubscriptionHistory(db, student)
    : student.subscriptionIds;

  return ids
    .flatMap((subId) => {
      const sub = db.subscriptions.find((s) => s.id === subId);
      if (!sub) return [];
      const session = db.sessions.find((s) => s.id === sub.sessionId);
      if (!session) return [];
      const cls = classOf(db, session.classId);
      const current = student.subscriptionIds.includes(subId);
      return [
        {
          subscriptionId: subId,
          sessionId: session.id,
          label: session.title || moduleName(db, session.moduleId) || "Emploi du temps",
          className: cls?.name ?? "—",
          levelLabel:
            cls?.type === "formation"
              ? `Formation ${cls.formationLevel ?? ""}`.trim()
              : coursLevelLabel(cls?.coursLevel),
          year: cls?.type === "formation" ? "" : cls?.year ?? "",
          groupName: groupName(db, session.groupId),
          salleName: salleName(db, session.salleId),
          teacherName: teacherName(db, session.teacherId),
          daysLabel: formatDays(session.days) || "—",
          timeLabel: sessionTimeLabel(session),
          unitPrice: netPriceFor(
            studentListPrice(student, sub),
            db.enrollments.find((e) => e.studentId === student.id && e.subscriptionId === subId)
              ?.discount ?? student.subscriptionDiscounts?.[subId],
          ),
          balance: soldFor(db, student.id, subId),
          offered: isFreeSub(student, subId),
          archived: isArchivedSession(session),
          leftOn: unsubscribedAtOf(db, student.id, subId),
          current,
        } satisfies StudentInscriptionRow,
      ];
    })
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        a.className.localeCompare(b.className) ||
        a.label.localeCompare(b.label),
    );
}

// ---------------------------------------------------------------------------
// Scolarités d'enfants portées sur le salaire de leur père
// ---------------------------------------------------------------------------

/** Ce qui attend d'être retenu sur le prochain règlement d'un enseignant. */
export function teacherChildDebtsOf(db: Database, teacherId: string) {
  return db.teacherChildDebts.filter((d) => d.teacherId === teacherId && !d.paid);
}

/** Son total — ce que sa prochaine paie va lui coûter en scolarités. */
export function teacherChildDebtTotal(db: Database, teacherId: string): number {
  return teacherChildDebtsOf(db, teacherId).reduce((s, d) => s + d.amount, 0);
}

/**
 * L'EMPLOI DU TEMPS QU'UNE SCOLARITÉ PORTÉE A PAYÉ, NOMMÉ.
 *
 * C'est la seule chose qui manquait au père : savoir POUR QUEL COURS de son
 * fils on lui retient de l'argent. Le nom est figé sur la ligne au moment où
 * elle est écrite ; pour les lignes plus anciennes, qui ne le portaient pas
 * encore, il se relit depuis l'emploi du temps crédité — jamais perdu, puisque
 * supprimer un emploi du temps l'archive au lieu de l'effacer.
 *
 * Vide quand la somme ne tient à aucun emploi du temps (des restes, des frais).
 */
export function teacherChildDebtEmploi(
  db: Database,
  debt: { emploi?: string; subscriptionId?: string },
): string | undefined {
  if (debt.emploi?.trim()) return debt.emploi.trim();
  if (!debt.subscriptionId) return undefined;
  const sub = db.subscriptions.find((x) => x.id === debt.subscriptionId);
  if (!sub) return undefined;
  const label = subscriptionLabel(db, sub);
  return label === "—" ? undefined : label;
}

/**
 * UNE SCOLARITÉ D'ENFANT RETENUE SUR UN RÈGLEMENT, prête à s'afficher.
 *
 * Un règlement peut retenir la scolarité d'un enfant de deux façons, et le père
 * doit lire les deux dans la même table :
 *
 *  - `childCharges` : ce que CE règlement a soldé lui-même. Chaque ligne porte
 *    déjà l'emploi du temps et son mois ;
 *  - `childDebts`   : ce que le guichet avait crédité D'AVANCE en le portant
 *    sur ce salaire. Les règlements récents figent l'emploi du temps ; pour les
 *    plus anciens il se relit depuis la ligne d'origine, qui n'est jamais
 *    effacée — seulement marquée réglée.
 */
export interface SettlementChildLine {
  key: string;
  studentId?: string;
  studentName: string;
  registrationNumber?: string;
  /** l'emploi du temps payé — absent quand la somme n'en concerne aucun */
  emploi?: string;
  monthCode?: string;
  amount: number;
  /** `settled` = soldée par ce règlement ; `advanced` = réglée d'avance au guichet */
  origin: "settled" | "advanced";
}

export function settlementChildLines(
  db: Database,
  payment: TeacherPayment,
): SettlementChildLine[] {
  const charges = (payment.childCharges ?? []).flatMap((c) =>
    c.lines.map((l, i) => ({
      key: `ch-${c.studentId}-${l.subscriptionId}-${l.monthCode}-${i}`,
      studentId: c.studentId,
      studentName: c.studentName,
      registrationNumber: c.registrationNumber,
      emploi: l.label,
      monthCode: l.monthCode,
      amount: l.amount,
      origin: "settled" as const,
    })),
  );

  const advanced = (payment.childDebts ?? []).map((d) => {
    const source = db.teacherChildDebts.find((x) => x.id === d.id);
    return {
      key: `cd-${d.id}`,
      studentId: source?.studentId,
      studentName:
        d.studentName ?? source?.label ?? d.label.replace(/^Scolarité — /, ""),
      registrationNumber: undefined,
      emploi: d.emploi ?? (source ? teacherChildDebtEmploi(db, source) : undefined),
      monthCode: d.monthCode ?? source?.monthCode,
      amount: d.amount,
      origin: "advanced" as const,
    };
  });

  return [...charges, ...advanced];
}

/** « Yacine · Mathématiques 1AS · M2 » — la scolarité en une ligne. */
export function settlementChildLabel(line: SettlementChildLine): string {
  return [line.studentName, line.emploi ?? "hors emploi du temps", line.monthCode]
    .filter(Boolean)
    .join(" · ");
}
