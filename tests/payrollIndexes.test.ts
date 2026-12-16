import { describe, expect, it } from "vitest";
import { buildSeed } from "./fixtures/seed";
import { buildBigSchool } from "./fixtures/bigSchool";
import {
  dayKeyOf,
  groupSeanceDays,
  groupSeancePosition,
  rowById,
  studentEnrollmentFor,
  subscriptionOfSession,
} from "@/lib/helpers";
import { payrollMemo, teacherEmplois } from "@/lib/teacherMonths";
import { formatDA, money } from "@/lib/utils";

/**
 * L'ÉCRAN DES ENSEIGNANTS A ÉTÉ ACCÉLÉRÉ SANS CHANGER UN SEUL CHIFFRE.
 *
 * Le calcul de la paie relisait des tables entières pour chaque présence (la
 * table des élèves, celle des abonnements, celle des inscriptions…) et passait
 * chaque date par `toLocaleDateString` : plusieurs secondes de gel à chaque
 * ouverture sur une grande école. Les raccourcis qui l'ont remplacé doivent
 * rendre EXACTEMENT les mêmes réponses que les lectures d'origine — c'est ce
 * que ces tests verrouillent.
 */
describe("raccourcis du calcul de la paie", () => {
  it("dayKeyOf rend le même jour local que toLocaleDateString('fr-CA'), dans tous les fuseaux", () => {
    const original = process.env.TZ;
    try {
      ["UTC", "Africa/Algiers", "America/New_York", "Pacific/Auckland", "Asia/Kolkata"].forEach((tz, z) => {
        process.env.TZ = tz;
        // Toutes les 37 minutes sur deux ans : soirées, minuits, changements
        // d'heure. Une milliseconde propre à chaque fuseau : aucune réponse
        // retenue d'un fuseau ne peut servir à un autre.
        const start = Date.UTC(2025, 0, 1, 0, 0, 0, z);
        for (let t = start; t < start + 2 * 366 * 86400_000; t += 37 * 60_000) {
          const iso = new Date(t).toISOString();
          expect(dayKeyOf(iso)).toBe(new Date(iso).toLocaleDateString("fr-CA"));
        }
        // Dates seules (les parts d'enseignant portent un jour, pas une heure),
        // une année différente par fuseau pour la même raison.
        for (const md of ["03-29", "10-25", "12-31", "01-01"]) {
          const day = `${2026 + z}-${md}`;
          expect(dayKeyOf(day)).toBe(new Date(day).toLocaleDateString("fr-CA"));
        }
      });
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
    // Une valeur illisible garde ses dix premiers caractères, comme avant.
    expect(dayKeyOf("pas une date")).toBe("pas une da");
    expect(dayKeyOf("")).toBe("");
  });

  it("le rang d'un jour dans le calendrier du groupe ne change pas", () => {
    const db = buildBigSchool({ teachers: 2, sessionsPerTeacher: 2, studentsPerSession: 4, seancesHeld: 12 });
    // Des séances annulées et des trous : le calendrier n'est pas régulier.
    db.attendance = db.attendance.map((a, i) => (i % 5 === 0 ? { ...a, status: "cancelled" as const } : a));
    for (const session of db.sessions) {
      const days = groupSeanceDays(db, session.id);
      const naive = (iso: string) => {
        const day = dayKeyOf(iso);
        const at = days.indexOf(day);
        return at >= 0 ? at : days.filter((d) => d < day).length;
      };
      for (let t = Date.UTC(2026, 2, 1); t < Date.UTC(2026, 7, 1); t += 7 * 3600_000) {
        const iso = new Date(t).toISOString();
        expect(groupSeancePosition(db, session.id, iso)).toBe(naive(iso));
      }
    }
    expect(groupSeancePosition(db, "emploi-inconnu", new Date().toISOString())).toBe(0);
  });

  it("les recherches indexées rendent la PREMIÈRE ligne, comme find()", () => {
    const db = buildSeed();
    // Des doublons : find() rend la première ligne, l'index doit faire pareil.
    const dupStudent = { ...db.students[0], firstName: "Doublon" };
    db.students = [...db.students, dupStudent];
    const dupSub = { ...db.subscriptions[0], id: "sub-doublon" };
    db.subscriptions = [...db.subscriptions, dupSub];
    const dupEnrollment = { ...db.enrollments[0], id: "enr-doublon" };
    db.enrollments = [...db.enrollments, dupEnrollment];

    for (const s of db.students) {
      expect(rowById(db.students, s.id)).toBe(db.students.find((x) => x.id === s.id));
    }
    expect(rowById(db.students, "inconnu")).toBeUndefined();
    expect(rowById(db.students, undefined)).toBeUndefined();
    for (const session of [...db.sessions, { id: "emploi-inconnu" }]) {
      expect(subscriptionOfSession(db, session.id)).toBe(
        db.subscriptions.find((x) => x.sessionId === session.id),
      );
    }
    for (const st of db.students) {
      for (const sub of db.subscriptions) {
        expect(studentEnrollmentFor(db, st.id, sub.id)).toBe(
          db.enrollments.find((e) => e.studentId === st.id && e.subscriptionId === sub.id),
        );
      }
    }
  });

  it("partager la mémoire de calcul entre enseignants ne change aucun chiffre", () => {
    for (const db of [
      buildSeed(),
      buildBigSchool({ teachers: 6, sessionsPerTeacher: 2, studentsPerSession: 6, seancesHeld: 20 }),
    ]) {
      const memo = payrollMemo(db);
      for (const t of db.teachers) {
        expect(JSON.stringify(teacherEmplois(db, t.id, memo))).toBe(
          JSON.stringify(teacherEmplois(db, t.id)),
        );
      }
      // Une mémoire présentée avec une AUTRE base est ignorée.
      const other = { ...db, payments: [] };
      for (const t of db.teachers) {
        expect(JSON.stringify(teacherEmplois(other, t.id, memo))).toBe(
          JSON.stringify(teacherEmplois(other, t.id)),
        );
      }
    }
  });

  it("formatDA écrit toujours les montants de la même façon", () => {
    const reference = (amount: number, locale = "fr") => {
      const value = money(amount);
      const digits = Number.isInteger(value) ? 0 : 2;
      const formatted = new Intl.NumberFormat(locale === "ar" ? "ar-DZ" : "fr-DZ", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(Math.abs(value));
      return value < 0 ? `-${formatted} DA` : `${formatted} DA`;
    };
    for (const amount of [0, 1, 999, 4000, 1333.33, -2500, 1234567.5, 0.01]) {
      expect(formatDA(amount)).toBe(reference(amount));
      expect(formatDA(amount, "ar")).toBe(reference(amount, "ar"));
    }
  });
});
