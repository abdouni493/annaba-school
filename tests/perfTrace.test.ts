import { describe, it, expect } from "vitest";
import { classify, perfTraceEnabled, markRoute, markRouteUsable, initPerfTrace } from "@/lib/perf/trace";

/**
 * Le traceur de performance doit être INOFFENSIF : éteint par défaut (aucun
 * coût) et SANS jamais enregistrer de donnée sensible. `classify` ne retient que
 * la catégorie et le NOM de table/RPC — jamais la chaîne de requête, qui porte
 * les valeurs de filtre (matricule, téléphone, identifiants…).
 */
describe("traceur de performance", () => {
  it("est désactivé par défaut et ne fait rien quand il est éteint", () => {
    expect(perfTraceEnabled()).toBe(false);
    // No-op : ne doit pas lever même sans initialisation / sans navigateur.
    expect(() => { initPerfTrace(); markRoute("/students"); markRouteUsable("/students"); }).not.toThrow();
    expect(perfTraceEnabled()).toBe(false);
  });

  it("ne retient que la table/RPC, jamais les valeurs de filtre de la query", () => {
    const secret = "0555123456";
    const rest = classify(`https://proj.supabase.co/rest/v1/students?or=(phone.ilike.*${secret}*)&select=*`);
    expect(rest).toEqual({ category: "rest", name: "students" });
    expect(JSON.stringify(rest)).not.toContain(secret);

    const att = classify("https://proj.supabase.co/rest/v1/attendance_records?session_id=eq.abc&occurred_at=gte.2026-01-01");
    expect(att).toEqual({ category: "rest", name: "attendance_records" });
    expect(JSON.stringify(att)).not.toContain("abc");

    const rpc = classify("https://proj.supabase.co/rest/v1/rpc/admin_exists");
    expect(rpc.category).toBe("rest");
    expect(rpc.name).toBe("rpc/admin_exists");

    // Les rafraîchissements de jeton sont comptés à part, sans exposer le jeton.
    expect(classify("https://proj.supabase.co/auth/v1/token?grant_type=refresh_token").category).toBe("auth-token");
    expect(classify("https://proj.supabase.co/realtime/v1/websocket?token=xxx").category).toBe("realtime");
  });
});
