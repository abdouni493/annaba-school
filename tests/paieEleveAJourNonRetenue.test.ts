import { describe, it, expect, beforeEach } from "vitest";
import { useData } from "@/lib/store/data";
import { buildSeed } from "@/tests/fixtures/seed";
import { teacherEmplois } from "@/lib/teacherMonths";
import { buildPayBoard } from "@/lib/teacherPayBoard";
import { soldFor } from "@/lib/helpers";
import { money } from "@/lib/utils";

/**
 * UN ÉLÈVE À JOUR NE RETIENT PLUS LA PART DE SON ENSEIGNANT.
 *
 * LE SYMPTÔME (cas « اسلام خويدمية »). Le guichet affiche l'élève comme ayant
 * réglé son emploi du temps — plus aucune dette sur sa fiche — et pourtant
 * l'écran de paie de l'enseignant ne porte pas sa part : ni dans le total du
 * mois, ni sur la fiche de paie imprimée, où sa ligne reste « Non réglé sur
 * ce bon ». La part est RETENUE pour un élève qui ne doit rien.
 *
 * LES DEUX CAUSES, qui mènent au même écran.
 *
 *  1. LE MOIS DU VERSEMENT N'EST PAS LE MOIS DE LA SÉANCE. La bourse qui
 *     couvre les séances ne se remplissait que du crédit posé SUR CE MOIS-LÀ,
 *     alors que le mois d'un versement est une case choisie au guichet et le
 *     mois d'une séance celui du calendrier du groupe. Dès que les deux
 *     divergeaient — règlement d'avance, règlement en retard, ou simplement
 *     posté sur le mois suivant — la bourse était vide au moment de couvrir la
 *     séance, et le drapeau « à court » se levait pour ne plus jamais
 *     retomber : TOUTES les séances suivantes restaient retenues.
 *
 *  2. SOLDER UNE DETTE NE CRÉDITAIT RIEN. « Règlement de dette » ramène le
 *     reste d'un vieux versement à zéro et écrit un reçu à part, sans emploi du
 *     temps ni mois. La ligne d'origine restait donc à « 0 DA versé » : la
 *     famille ne devait plus rien, et la part de l'enseignant restait retenue.
 *
 * LA RÈGLE MAINTENANT. La bourse porte TOUT ce que l'élève a versé sur cet
 * emploi du temps et les séances la vident dans l'ordre ; et un versement
 * crédite ce que sa ligne a cessé de réclamer. L'écran de paie dit donc
 * exactement ce que le solde du guichet dit — ils ne peuvent plus se
 * contredire, quel que soit le mois sur lequel le versement a été posé.
 */
const SES = "ses-1";
const SUB = "sub-1";
const STU = "stu-1";
const TEA = "tea-1";
const DAY_KEYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function board() {
  const db = buildSeed();
  db.attendance = [];
  db.payments = [];
  db.unpaidTeacher = [];
  db.freePeriods = [];
  db.teacherPayments = [];
  db.independent = [];
  db.studentCharges = [];
  const opened = new Date();
  opened.setDate(opened.getDate() - 400);
  const openedIso = opened.toLocaleDateString("fr-CA");
  db.teachers = db.teachers.map((t) =>
    t.id === TEA ? { ...t, paymentType: "per_group" as const, percentage: 0 } : t,
  );
  db.students = db.students.map((st) =>
    st.id === STU
      ? {
          ...st,
          isFree: false,
          studentCase: "normal" as const,
          registrationDue: 0,
          subscriptionIds: st.subscriptionIds.includes(SUB)
            ? st.subscriptionIds
            : [...st.subscriptionIds, SUB],
          subscriptionDates: {
            ...st.subscriptionDates,
            [SUB]: { subscribedAt: openedIso, startDate: openedIso },
          },
        }
      : { ...st, subscriptionIds: st.subscriptionIds.filter((id) => id !== SUB) },
  );
  db.enrollments = db.enrollments.map((e) =>
    e.studentId === STU && e.subscriptionId === SUB ? { ...e, balance: 0, consumedSeances: 0 } : e,
  );
  useData.setState(db);
}

/** Pointe `count` présences sur les jours ouvrés de l'emploi, en remontant. */
async function attend(count: number, back: number) {
  const session = useData.getState().sessions.find((s) => s.id === SES)!;
  const d = new Date();
  d.setDate(d.getDate() - back);
  let done = 0;
  while (done < count) {
    if (session.days.includes(DAY_KEYS[d.getDay()] as never)) {
      await useData.getState().setPresence({
        studentId: STU,
        sessionId: SES,
        date: d.toLocaleDateString("fr-CA"),
        status: "present",
      });
      done += 1;
    }
    d.setDate(d.getDate() + 1);
  }
}

async function tariff(seances: number, monthPrice: number, schoolShare: number) {
  return useData.getState().setSubscriptionPrice(SES, money(monthPrice / seances), {
    scope: "session",
    monthlySeances: seances,
    monthlyPrice: monthPrice,
    schoolMonthShare: schoolShare,
    teacherPerSeance: money((monthPrice - schoolShare) / seances),
  });
}

function payBoard(monthCode: string) {
  const db = useData.getState();
  const emploi = teacherEmplois(db, TEA).find((e) => e.sessionId === SES)!;
  const teacher = db.teachers.find((t) => t.id === TEA)!;
  return buildPayBoard(db, teacher, emploi, monthCode);
}

describe("un élève à jour ne retient pas la part de son enseignant", () => {
  beforeEach(board);

  it("le versement posé sur le mois SUIVANT paie quand même ses séances", async () => {
    await tariff(4, 2000, 600); // 1 400 DA pour l'enseignant, 350 la séance
    // Le M1 est tenu, et la réception pose le versement sur M2 — l'élève a
    // réglé, mais pas sur la case que le calendrier du groupe aurait choisie.
    await attend(4, 90);
    await useData
      .getState()
      .addSold({ studentId: STU, subscriptionId: SUB, amount: 2000, monthCode: "M2" });

    // Le guichet est formel : il ne doit rien sur cet emploi du temps.
    expect(soldFor(useData.getState(), STU, SUB)).toBe(0);

    // L'écran de paie doit dire la même chose : rien de retenu, tout payable.
    const b = payBoard("M1");
    const row = b.students.find((r) => r.studentId === STU)!;
    expect(row.seances).toBe(4);
    expect(row.withheld).toBe(false);
    expect(row.amount).toBe(1400);
    expect(b.withheldTotal).toBe(0);
    expect(b.studentsTotal).toBe(1400);
  });

  it("un versement en retard ne laisse pas les séances d'après retenues", async () => {
    await tariff(4, 2000, 600);
    // Deux mois tenus, et rien de versé : tout est retenu, c'est la règle.
    await attend(4, 120);
    await attend(4, 50);
    expect(payBoard("M1").withheldTotal).toBe(1400);
    expect(payBoard("M2").withheldTotal).toBe(1400);

    // La famille règle les deux mois d'un coup, sur le mois courant.
    await useData
      .getState()
      .addSold({ studentId: STU, subscriptionId: SUB, amount: 4000, monthCode: "M2" });
    expect(soldFor(useData.getState(), STU, SUB)).toBe(0);

    // Le M1 se débloque aussi : l'argent paie les séances dans l'ordre.
    expect(payBoard("M1").withheldTotal).toBe(0);
    expect(payBoard("M1").studentsTotal).toBe(1400);
    expect(payBoard("M2").withheldTotal).toBe(0);
    expect(payBoard("M2").studentsTotal).toBe(1400);
  });

  it("ce qu'il n'a pas versé reste retenu, séance par séance", async () => {
    await tariff(4, 2000, 600);
    await attend(4, 90);
    // La moitié du mois seulement : deux séances couvertes, deux en attente.
    await useData
      .getState()
      .addSold({ studentId: STU, subscriptionId: SUB, amount: 1000, monthCode: "M1" });

    // La ligne reste retenue tant que le mois n'est pas couvert en entier :
    // c'est la règle de toujours, et la moitié versée ne la contourne pas.
    const b = payBoard("M1");
    expect(b.studentsTotal).toBe(0);
    expect(b.withheldTotal).toBe(1400);

    // Le complément versé — sur n'importe quel mois — la débloque.
    await useData
      .getState()
      .addSold({ studentId: STU, subscriptionId: SUB, amount: 1000, monthCode: "M2" });
    expect(payBoard("M1").withheldTotal).toBe(0);
    expect(payBoard("M1").studentsTotal).toBe(1400);
  });

  it("« Règlement de dette » crédite l'emploi et débloque la part", async () => {
    await tariff(4, 2000, 600);
    await attend(4, 90);
    // Un achat laissé impayé au guichet : la ligne porte un reste.
    const res = await useData
      .getState()
      .addSold({ studentId: STU, subscriptionId: SUB, amount: 2000, monthCode: "M1" });
    await useData.getState().updateStudentPayment(res.paymentId!, { amount: 0 });
    expect(payBoard("M1").withheldTotal).toBe(1400);

    // La famille revient solder sa dette : le reste tombe à zéro.
    const settled = await useData.getState().payStudentDebt(STU, 2000);
    expect(settled.ok).toBe(true);
    expect(useData.getState().payments.find((p) => p.id === res.paymentId)!.rest).toBe(0);

    // Et la part de l'enseignant suit, au lieu de rester retenue à vie.
    const b = payBoard("M1");
    expect(b.withheldTotal).toBe(0);
    expect(b.studentsTotal).toBe(1400);
  });
});
