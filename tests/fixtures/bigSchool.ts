/**
 * A LARGE, synthetic school used to measure the teachers screen.
 * Deterministic: same parameters, same database.
 */
import { buildSeed } from "./seed";
import type { Database } from "@/lib/store/data";
import type { AttendanceRecord, Payment, Enrollment, UnpaidTeacherSession } from "@/lib/types";

export interface BigSchoolSize {
  teachers: number;
  sessionsPerTeacher: number;
  studentsPerSession: number;
  /** séances held per session (attendance rows per student) */
  seancesHeld: number;
}

export function buildBigSchool(size: BigSchoolSize): Database {
  const db = buildSeed();
  const baseTeacher = db.teachers[0];
  const baseSession = db.sessions[0];
  const baseSub = db.subscriptions[0];
  const baseStudent = db.students[0];
  db.teachers = [];
  db.sessions = [];
  db.subscriptions = [];
  db.students = [];
  db.enrollments = [];
  db.payments = [];
  db.attendance = [];
  db.unpaidTeacher = [];
  db.teacherPayments = [];
  db.studentCharges = [];
  db.teacherChildDebts = [];
  const enrollments: Enrollment[] = [];
  const payments: Payment[] = [];
  const attendance: AttendanceRecord[] = [];
  const unpaid: UnpaidTeacherSession[] = [];
  const day0 = Date.UTC(2026, 3, 1);
  let stuN = 0;
  for (let t = 0; t < size.teachers; t++) {
    const tid = `tea-${t}`;
    db.teachers.push({
      ...baseTeacher,
      id: tid,
      firstName: `Prof${t}`,
      lastName: `Nom${t}`,
      paymentType: "per_group",
      isPassager: t % 7 === 6,
      createdAt: new Date(day0 + t * 3600_000).toISOString(),
    });
    for (let s = 0; s < size.sessionsPerTeacher; s++) {
      const sid = `ses-${t}-${s}`;
      const subId = `sub-${t}-${s}`;
      db.sessions.push({ ...baseSession, id: sid, teacherId: tid });
      db.subscriptions.push({ ...baseSub, id: subId, sessionId: sid });
      for (let k = 0; k < size.studentsPerSession; k++) {
        const stid = `stu-${stuN++}`;
        const start = new Date(day0).toISOString().slice(0, 10);
        db.students.push({
          ...baseStudent,
          id: stid,
          firstName: `Eleve${stuN}`,
          lastName: `Fam${stuN}`,
          registrationNumber: String(stuN).padStart(5, "0"),
          rfid: `R-${stuN}`,
          parentId: undefined,
          subscriptionIds: [subId],
          subscriptionDates: { [subId]: { subscribedAt: start, startDate: start } },
        });
        enrollments.push({
          id: `enr-${stid}`,
          studentId: stid,
          subscriptionId: subId,
          paidSeances: 0,
          consumedSeances: size.seancesHeld,
          startDate: start,
          createdAt: new Date(day0).toISOString(),
        });
        for (let m = 0; m * 8 < size.seancesHeld; m++) {
          // every 4th student skips a month: debts, withheld shares
          if ((k + m) % 4 === 3) continue;
          payments.push({
            id: `pay-${stid}-${m}`,
            studentId: stid,
            enrollmentId: `enr-${stid}`,
            subscriptionId: subId,
            monthCode: `M${m + 1}`,
            seancesPurchased: 8,
            unitPrice: 600,
            grossTotal: 4800,
            netTotal: 4800,
            amountPaid: 4800,
            rest: 0,
            type: "subscription_payment",
            date: new Date(day0 + m * 28 * 86400_000).toISOString(),
          });
        }
        for (let n = 0; n < size.seancesHeld; n++) {
          const ts = new Date(day0 + n * 3.5 * 86400_000 + 8 * 3600_000).toISOString();
          const id = `att-${stid}-${n}`;
          attendance.push({
            id,
            studentId: stid,
            sessionId: sid,
            timestamp: ts,
            amountDeducted: 600,
            status: n % 9 === 4 ? "absent" : "present",
          });
          unpaid.push({
            id: `ut-${stid}-${n}`,
            teacherId: tid,
            sessionId: sid,
            studentId: stid,
            amount: 250,
            date: ts.slice(0, 10),
            paid: n < 8,
          });
        }
      }
    }
  }
  db.enrollments = enrollments;
  db.payments = payments;
  db.attendance = attendance;
  db.unpaidTeacher = unpaid;
  return db;
}
