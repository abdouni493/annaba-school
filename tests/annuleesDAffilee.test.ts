import { describe, it, expect, beforeEach } from "vitest";
import { useData } from "@/lib/store/data";
import { buildSeed } from "@/tests/fixtures/seed";
import { currentCycleCode, cycleSlotGrid, enrollmentCycles, soldFor } from "@/lib/helpers";
import { teacherEmplois } from "@/lib/teacherMonths";

/**
 * DEUX SÉANCES ANNULÉES D'AFFILÉE.
 *
 * Une annulée prend la case qui suit les séances tenues avant elle. Deux
 * annulées de suite tombaient sur la MÊME case : la seconde était bien écrite
 * mais n'apparaissait nulle part sur la feuille — la réception croyait qu'on
 * l'empêchait d'annuler la seconde séance.
 */
const SUB = "sub-1";
const SES = "ses-1";
const A = "stu-1";
const DAY_KEYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function board() {
  const db = buildSeed();
  const sub = db.subscriptions.find((s) => s.id === SUB)!;
  sub.monthlySeances = 4;
  sub.monthlyPrice = 4000;
  sub.pricePerSession = 1000;
  db.attendance = db.attendance.filter((a) => a.sessionId !== SES);
  db.payments = db.payments.filter((p) => p.subscriptionId !== SUB);
  db.enrollments = db.enrollments.filter((e) => e.subscriptionId !== SUB);
  db.unpaidTeacher = db.unpaidTeacher.filter((u) => u.sessionId !== SES);
  db.freePeriods = [];
  const opened = new Date();
  opened.setDate(opened.getDate() - 400);
  const openedIso = opened.toLocaleDateString("fr-CA");
  db.students = db.students.map((st) =>
    st.id === A
      ? {
          ...st,
          isFree: false,
          studentCase: "normal" as const,
          subscriptionIds: [SUB],
          subscriptionDates: { [SUB]: { subscribedAt: openedIso, startDate: openedIso } },
        }
      : { ...st, subscriptionIds: st.subscriptionIds.filter((id) => id !== SUB) },
  );
  useData.setState(db);
}

function seanceDays(count: number): string[] {
  const session = useData.getState().sessions.find((s) => s.id === SES)!;
  const out: string[] = [];
  const d = new Date();
  d.setDate(d.getDate() - 90);
  while (out.length < count) {
    if (session.days.includes(DAY_KEYS[d.getDay()] as never)) out.push(d.toLocaleDateString("fr-CA"));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

const mark = (date: string, status: "present" | "cancelled") =>
  useData.getState().setPresence({ studentId: A, sessionId: SES, date, status });

describe("séances annulées d'affilée", () => {
  beforeEach(board);

  it("deux annulées de suite s'affichent chacune dans sa case", async () => {
    const days = seanceDays(4);
    await mark(days[0], "present");
    expect((await mark(days[1], "cancelled")).ok).toBe(true);
    expect((await mark(days[2], "cancelled")).ok).toBe(true);

    const grid = cycleSlotGrid(useData.getState(), A, SUB, "M1");
    expect(grid.map((r) => r?.status ?? null)).toEqual(["present", "cancelled", "cancelled", null]);
    // Rien n'est débité pour les annulées.
    expect(soldFor(useData.getState(), A, SUB)).toBe(-1000);
  });

  it("une séance tenue après les annulées garde sa place", async () => {
    const days = seanceDays(4);
    await mark(days[0], "cancelled");
    await mark(days[1], "cancelled");
    await mark(days[2], "present");

    const grid = cycleSlotGrid(useData.getState(), A, SUB, "M1");
    // Chaque annulée occupe la case de son jour : l'ordre reste celui du calendrier.
    expect(grid.map((r) => r?.status ?? null)).toEqual(["cancelled", "cancelled", "present", null]);
  });

  it("annuler les séances restantes clôt le mois, et la séance suivante ouvre le M2", async () => {
    const days = seanceDays(5);
    await useData.getState().addSold({ studentId: A, subscriptionId: SUB, amount: 4000, monthCode: "M1" });
    await mark(days[0], "present");
    await mark(days[1], "present");
    await mark(days[2], "cancelled");
    await mark(days[3], "cancelled");

    const db = useData.getState();
    expect(currentCycleCode(db, A, SUB)).toBe("M2");
    const m1 = enrollmentCycles(db, A, SUB)[0];
    expect(m1.complete).toBe(true);
    // Les deux séances annulées ne coûtent rien : 2 000 DA passent au M2.
    expect(m1.carriedOut).toBe(2000);

    const session = db.sessions.find((s) => s.id === SES)!;
    const emploi = teacherEmplois(db, session.teacherId).find((e) => e.sessionId === SES)!;
    expect(emploi.months[0].held).toBe(4);
    expect(emploi.months[0].state).toBe("done");

    await mark(days[4], "present");
    const grid2 = cycleSlotGrid(useData.getState(), A, SUB, "M2");
    expect(grid2[0]?.status).toBe("present");
  });
});
