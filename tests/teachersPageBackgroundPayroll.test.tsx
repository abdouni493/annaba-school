// @vitest-environment happy-dom
import React, { act, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { TeachersPage } from "@/components/pages/TeachersPage";
import { useData } from "@/lib/store/data";
import { useSession } from "@/lib/store/session";
import { summarizeTeacherPayroll, useTeacherPayroll } from "@/lib/teacherPayrollSummary";
import { formatDA } from "@/lib/utils";
import { buildBigSchool } from "./fixtures/bigSchool";

/**
 * L'ÉCRAN DES ENSEIGNANTS S'OUVRE SANS ATTENDRE LA PAIE.
 *
 * Les chiffres de chaque carte (mois clos, présences dues, part retenue,
 * payable) sont le calcul complet de la paie, enseignant par enseignant. Faits
 * d'un bloc pendant le rendu, ils gelaient l'écran plusieurs secondes à chaque
 * ouverture sur une grande école. Ce test verrouille le comportement :
 *   • les cartes se peignent tout de suite, les chiffres arrivent ensuite ;
 *   • ce sont EXACTEMENT les chiffres du calcul de la paie ;
 *   • revenir sur l'écran sans que rien n'ait changé les retrouve aussitôt ;
 *   • une donnée qui change les fait recalculer, et l'écran le signale ;
 *   • rien de tout cela n'écrit dans le magasin (donc rien vers Supabase).
 */
it("peint les cartes d'abord, puis les chiffres de paie exacts, gardés entre deux visites", async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const db = buildBigSchool({ teachers: 12, sessionsPerTeacher: 2, studentsPerSession: 6, seancesHeld: 20 });
  useSession.setState({
    user: { id: "admin-1", name: "Admin", username: "admin", email: "a@b.c", role: "admin", entityId: "admin-1" },
    hydrated: true,
  });
  useData.getState().reset();
  useData.setState(db);
  const before = JSON.stringify(useData.getState());

  const host = document.createElement("div");
  document.body.append(host);
  const text = () => host.textContent!.replace(/\s+/g, " ");
  const figuresShown = () => (text().match(/présence\(s\)/g) ?? []).length;
  const settle = async () => {
    for (let i = 0; i < 500 && (figuresShown() < db.teachers.length || /Mise à jour des chiffres/.test(text())); i++) {
      await act(async () => new Promise((r) => setTimeout(r, 5)));
    }
  };
  const expectExactFigures = () => {
    const state = useData.getState();
    for (const t of state.teachers) {
      const pay = summarizeTeacherPayroll(state, t.id);
      expect(text()).toContain(`${t.firstName} ${t.lastName}`);
      expect(text()).toContain(`${pay.closed} mois clos à régler · ${pay.dues} présence(s)`);
      expect(text()).toContain(formatDA(pay.payable).replace(/\s+/g, " "));
    }
  };

  let root = createRoot(host);
  try {
    // 1. Toutes les cartes sont là dès le premier rendu.
    await act(async () => root.render(<TeachersPage />));
    for (const t of db.teachers) expect(text()).toContain(`${t.firstName} ${t.lastName}`);

    // 2. Les chiffres arrivent, et ce sont ceux du calcul de la paie.
    await settle();
    expect(figuresShown()).toBe(db.teachers.length);
    expect(text()).not.toContain("Calcul de la paie…");
    expectExactFigures();

    // 3. Revenir sur l'écran : les chiffres sont là dès le premier rendu.
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<TeachersPage />));
    expect(figuresShown()).toBe(db.teachers.length);
    expect(text()).not.toContain("Mise à jour des chiffres de paie");

    // 4. Une présence de plus : les chiffres sont recalculés.
    const extra = { ...db.attendance[0], id: "att-extra", timestamp: new Date().toISOString() };
    await act(async () => useData.setState({ attendance: [...useData.getState().attendance, extra] }));
    await settle();
    expect(text()).not.toContain("Mise à jour des chiffres de paie");
    expectExactFigures();

    // 5. Rien n'a été écrit dans le magasin, hormis la présence ajoutée par le test.
    const after = useData.getState();
    expect(JSON.stringify({ ...after, attendance: after.attendance.filter((a) => a.id !== "att-extra") })).toBe(before);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}, 120000);

it("dit que les chiffres se recalculent tant qu'ils ne sont pas ceux des données affichées", async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const db = buildBigSchool({ teachers: 5, sessionsPerTeacher: 1, studentsPerSession: 4, seancesHeld: 10 });
  useData.getState().reset();
  useData.setState(db);

  const seen: { updating: boolean; size: number }[] = [];
  function Probe({ account }: { account: string }) {
    const state = useData();
    const ids = useMemo(() => state.teachers.map((t) => t.id), [state.teachers]);
    const { summaries, updating } = useTeacherPayroll(state, ids, account);
    seen.push({ updating, size: summaries.size });
    return null;
  }
  const settled = async () => {
    for (let i = 0; i < 500 && seen.at(-1)?.updating !== false; i++) {
      await act(async () => new Promise((r) => setTimeout(r, 5)));
    }
  };

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Probe account="compte-1" />));
    // Données jamais calculées : le premier rendu le dit.
    expect(seen[0].updating).toBe(true);
    await settled();
    expect(seen.at(-1)).toEqual({ updating: false, size: db.teachers.length });

    // Une donnée change : le PREMIER rendu qui la voit annonce le recalcul.
    seen.length = 0;
    const extra = { ...db.attendance[0], id: "att-probe", timestamp: new Date().toISOString() };
    await act(async () => useData.setState({ attendance: [...useData.getState().attendance, extra] }));
    expect(seen[0].updating).toBe(true);
    // Les anciens chiffres restent affichés pendant ce temps : rien ne clignote.
    expect(seen[0].size).toBe(db.teachers.length);
    await settled();
    expect(seen.at(-1)).toEqual({ updating: false, size: db.teachers.length });

    // Un AUTRE compte sur le même poste ne voit jamais les chiffres calculés
    // pour le précédent, même un instant : les siens sont recalculés.
    seen.length = 0;
    await act(async () => root.render(<Probe account="compte-2" />));
    expect(seen[0]).toEqual({ updating: true, size: 0 });
    await settled();
    expect(seen.at(-1)).toEqual({ updating: false, size: db.teachers.length });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}, 120000);
