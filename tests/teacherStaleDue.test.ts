import { describe, it, expect, beforeEach } from "vitest";
import { useData } from "@/lib/store/data";
import { buildSeed } from "@/tests/fixtures/seed";
import { teacherEmplois } from "@/lib/teacherMonths";
import { buildPayBoard } from "@/lib/teacherPayBoard";
import type { Teacher } from "@/lib/types";

/**
 * UNE PART ORPHELINE NE DOIT RIEN À L'ENSEIGNANT.
 *
 * Reproduit le cas signalé sur « زغدود 1ثا M2 » : deux élèves inscrits qui
 * n'ont RIEN payé et ne sont JAMAIS venus (0/4 · 0/0/0) apparaissaient quand
 * même sur la paie avec une part entière à régler. La cause : une ligne
 * `unpaid_teacher` restée en base après qu'un pointage a été supprimé (ou
 * repassé en absence) — plus aucune présence ne l'étaie, mais elle produisait
 * encore une part, et comme le mois n'avait consommé aucune séance il passait
 * pour « couvert », si bien que la part devenait réglable au lieu d'attendre.
 */

const SUB = "sub-1";
const SES = "ses-1";
const TEACHER = "tea-1";
const STU = "stu-1";

function setup() {
  const db = buildSeed();
  const sub = db.subscriptions.find((s) => s.id === SUB)!;
  sub.monthlySeances = 4;
  sub.monthlyPrice = 2000;
  sub.schoolMonthShare = 800;
  sub.teacherPerSeance = 300;
  sub.pricePerSession = 500;

  db.attendance = [];
  db.payments = [];
  db.unpaidTeacher = [];
  db.independent = [];
  db.freePeriods = [];
  db.teacherPayments = [];
  db.teacherExpenses = [];
  db.acomptes = [];
  db.teacherChildDebts = [];
  db.enrollments = db.enrollments.filter((e) => e.subscriptionId !== SUB);

  const opened = new Date();
  opened.setDate(opened.getDate() - 400);
  const openedIso = opened.toLocaleDateString("fr-CA");
  db.students = db.students.map((st) =>
    st.id === STU
      ? {
          ...st,
          isFree: false,
          studentCase: "normal" as const,
          registrationDue: 0,
          subscriptionIds: [SUB],
          subscriptionDates: { [SUB]: { subscribedAt: openedIso, startDate: openedIso } },
        }
      : { ...st, subscriptionIds: st.subscriptionIds.filter((id) => id !== SUB) },
  );

  useData.setState(db);
}

const teacherOf = (): Teacher => useData.getState().teachers.find((t) => t.id === TEACHER)!;
const emploi = () => teacherEmplois(useData.getState(), TEACHER).find((e) => e.sessionId === SES)!;

beforeEach(() => {
  useData.setState(buildSeed());
});

describe("une ligne unpaid_teacher sans présence ne paie pas l'enseignant", () => {
  it("un élève jamais venu et qui n'a rien payé ne rapporte aucune part", () => {
    setup();
    // Une part impayée reste en base, mais AUCUNE présence ne la soutient :
    // le pointage a été supprimé depuis (ou n'a jamais vraiment eu lieu).
    const d = new Date();
    d.setDate(d.getDate() - 30);
    useData.setState({
      unpaidTeacher: [
        {
          id: "utp-orpheline",
          teacherId: TEACHER,
          sessionId: SES,
          studentId: STU,
          amount: 300,
          date: d.toLocaleDateString("fr-CA"),
          paid: false,
        },
      ],
    });

    const e = emploi();
    // L'élève est bien listé (il est inscrit), mais à zéro de part.
    const month = e.months[0];
    expect(month.gross).toBe(0);
    expect(month.open).toBe(0);
    expect(month.payable).toBe(0);
    expect(month.withheld).toBe(0);
    expect(e.payable).toBe(0);

    const board = buildPayBoard(useData.getState(), teacherOf(), e, "M1");
    const row = board.students.find((r) => r.studentId === STU);
    // S'il apparaît, c'est à 0 DA — et il ne débloque aucun total.
    expect(row?.amount ?? 0).toBe(0);
    expect(board.studentsTotal).toBe(0);
    expect(board.studentsPotential).toBe(0);
  });

  it("une part déjà réglée reste dans l'historique même sans présence", () => {
    setup();
    const d = new Date();
    d.setDate(d.getDate() - 30);
    useData.setState({
      unpaidTeacher: [
        {
          id: "utp-reglee",
          teacherId: TEACHER,
          sessionId: SES,
          studentId: STU,
          amount: 300,
          date: d.toLocaleDateString("fr-CA"),
          paid: true,
        },
      ],
    });

    const month = emploi().months[0];
    // Le passé ne se réécrit pas : la part réglée compte toujours au brut.
    expect(month.gross).toBe(300);
    expect(month.settled).toBe(300);
    expect(month.open).toBe(0);
  });
});
