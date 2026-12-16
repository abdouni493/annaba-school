// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { StudentsPage } from "@/components/pages/StudentsPage";
import { useData } from "@/lib/store/data";
import { useSession } from "@/lib/store/session";
import { buildSeed } from "./fixtures/seed";

/**
 * La liste d'élèves est peinte PAR LOTS (fenêtrage) : afficher des milliers de
 * cartes d'un coup gelait l'écran (~7 s à l'ouverture, ~2,4 s par frappe sur une
 * école de 5 000 inscrits). Ce test verrouille le comportement :
 *   • seul un lot de cartes est peint au premier rendu ;
 *   • les TOTAUX (puces de filtre) portent sur TOUS les élèves, pas sur le lot ;
 *   • « Afficher plus » agrandit la fenêtre, en LECTURE SEULE (aucune écriture,
 *     aucune suppression dans le magasin — donc rien n'est renvoyé à Supabase).
 */
const WINDOW = 100; // doit refléter STUDENT_WINDOW dans StudentsPage.tsx

it("peint la liste d'élèves par lots sans toucher au magasin ni cacher le total", async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const db = buildSeed();
  const base = db.students[0];
  db.students = Array.from({ length: 250 }, (_, i) => ({
    ...base,
    id: `w-${String(i).padStart(3, "0")}`,
    firstName: `Prenom${i}`,
    lastName: `Nom${String(i).padStart(3, "0")}`,
    registrationNumber: String(1000 + i),
    phone: "",
    phone2: undefined,
    email: "",
    rfid: `WIN-${i}`,
    subscriptionIds: [],
    subscriptionDates: {},
    parentId: undefined,
  }));
  // Pas d'historique rattaché à ces élèves synthétiques : chaque carte est « À jour ».
  db.payments = [];
  db.enrollments = [];
  db.attendance = [];
  db.studentCharges = [];

  // Un compte administrateur : droits complets, donc toutes les cartes se peignent.
  useSession.setState({
    user: { id: "admin-1", name: "Admin", username: "admin", email: "a@b.c", role: "admin", entityId: "admin-1" },
    hydrated: true,
  });
  useData.getState().reset();
  useData.setState(db);
  const before = JSON.stringify(useData.getState());

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const cards = () => host.querySelectorAll("div.group.relative.overflow-hidden.rounded-2xl");
  try {
    await act(async () => root.render(<StudentsPage />));

    // 1. Un seul lot est peint, pas les 120 cartes.
    expect(cards()).toHaveLength(WINDOW);

    // 2. Le TOTAL reste visible (la puce « Tous » compte les 120 élèves).
    expect(host.textContent!.replace(/\s+/g, " ")).toContain("250");

    // 3. « Afficher plus » est proposé tant qu'il reste des élèves hors de la fenêtre.
    const more = host.querySelector('button[aria-label="Afficher plus d\'élèves"]') as HTMLButtonElement;
    expect(more).not.toBeNull();

    // 4. Un clic agrandit la fenêtre d'un lot — toujours sans toucher au magasin.
    await act(async () => more.click());
    expect(cards()).toHaveLength(WINDOW * 2);
    expect(JSON.stringify(useData.getState())).toBe(before);

    // 5. Le rendu de la liste n'écrit ni ne supprime RIEN (sûreté du miroir).
    expect(JSON.stringify(useData.getState())).toBe(before);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
