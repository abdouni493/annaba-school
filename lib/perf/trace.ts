"use client";

/**
 * TRAÇAGE DE PERFORMANCE — DURABLE, DÉSACTIVÉ PAR DÉFAUT, SANS DONNÉE SENSIBLE.
 *
 * Complète `getLastLoadDiagnostics()` (coût par table du chargement) avec ce qui
 * lui manquait et que l'audit réclame :
 *   • le temps entre un CLIC DE LA BARRE LATÉRALE et le PREMIER RENDU utilisable
 *     de l'écran ;
 *   • la fréquence des RAFRAÎCHISSEMENTS DE JETON `/auth/v1/token` ;
 *   • les lectures d'ARRIÈRE-PLAN (poll des présences, revalidation) vs premier
 *     plan, avec nombre de requêtes et octets transférés ;
 *   • les requêtes SIMULTANÉES et les canaux temps réel éventuels.
 *
 * CONFIDENTIALITÉ : on n'enregistre QUE la méthode, l'hôte, le CHEMIN (nom de
 * table / RPC), la taille transférée et des horodatages. JAMAIS de jeton, jamais
 * une valeur de filtre, jamais le contenu d'une ligne. La chaîne de requête
 * (`?...`), qui porterait des valeurs privées, est systématiquement retirée.
 *
 * ACTIVATION (aucun coût tant que c'est éteint) :
 *   • `localStorage.setItem("altech-perf", "1")` puis recharger, OU
 *   • ajouter `?perf=1` à l'URL.
 * LECTURE : `window.__altechPerf()` dans la console affiche le récapitulatif.
 * ARRÊT : `localStorage.removeItem("altech-perf")`.
 */

type Category = "rest" | "auth-token" | "auth-other" | "realtime" | "storage" | "other";

interface Tally {
  requests: number;
  bytes: number;
  byName: Record<string, number>;
}

interface Summary {
  startedAt: number;
  byCategory: Record<Category, Tally>;
  routes: { path: string; at: number; usableMs?: number }[];
  tokenRefreshes: number;
  maxConcurrent: number;
}

let enabled = false;
let installed = false;
let summary: Summary | null = null;
let observer: PerformanceObserver | null = null;

function isEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (new URLSearchParams(window.location.search).get("perf") === "1") return true;
    return window.localStorage.getItem("altech-perf") === "1";
  } catch {
    return false;
  }
}

function fresh(): Summary {
  const cat = (): Tally => ({ requests: 0, bytes: 0, byName: {} });
  return {
    startedAt: Date.now(),
    byCategory: { rest: cat(), "auth-token": cat(), "auth-other": cat(), realtime: cat(), storage: cat(), other: cat() },
    routes: [],
    tokenRefreshes: 0,
    maxConcurrent: 0,
  };
}

/** Classe une URL Supabase par CHEMIN seul (jamais la query, qui porte des valeurs).
 *  Exporté pour le test de rédaction : la chaîne de requête ne doit JAMAIS fuiter. */
export function classify(url: string): { category: Category; name: string } {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split("?")[0];
  }
  if (path.startsWith("/auth/v1/token")) return { category: "auth-token", name: "token" };
  if (path.startsWith("/auth/")) return { category: "auth-other", name: path.replace(/^\/auth\/v1\//, "") };
  if (path.startsWith("/realtime/")) return { category: "realtime", name: "realtime" };
  if (path.startsWith("/storage/")) return { category: "storage", name: "storage" };
  if (path.startsWith("/rest/v1/")) {
    // Nom de table / RPC uniquement — aucun filtre.
    const rest = path.replace(/^\/rest\/v1\//, "");
    const name = rest.startsWith("rpc/") ? rest : rest.split("/")[0];
    return { category: "rest", name: name || "rest" };
  }
  return { category: "other", name: path };
}

function record(entry: PerformanceResourceTiming) {
  if (!summary) return;
  const url = entry.name;
  if (!/\.supabase\.co\//.test(url)) return; // n'observe QUE Supabase
  const { category, name } = classify(url);
  const t = summary.byCategory[category];
  t.requests += 1;
  t.bytes += entry.transferSize || entry.encodedBodySize || 0;
  t.byName[name] = (t.byName[name] ?? 0) + 1;
  if (category === "auth-token") summary.tokenRefreshes += 1;
}

/** Démarre l'observation (idempotent, no-op si désactivé). */
export function initPerfTrace() {
  if (typeof window === "undefined") return;
  if (installed) return;
  enabled = isEnabled();
  if (!enabled) return;
  installed = true;
  summary = fresh();

  try {
    observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.entryType === "resource") record(e as PerformanceResourceTiming);
      }
    });
    observer.observe({ type: "resource", buffered: true });
  } catch {
    // PerformanceObserver indisponible : on garde au moins le traçage de routes.
  }

  (window as unknown as { __altechPerf?: () => Summary | null }).__altechPerf = () => {
    if (!summary) return null;
    // Affichage lisible en console, sans rien exposer de sensible.
    const rows = (Object.keys(summary.byCategory) as Category[])
      .filter((c) => summary!.byCategory[c].requests > 0)
      .map((c) => ({
        catégorie: c,
        requêtes: summary!.byCategory[c].requests,
        Ko: +(summary!.byCategory[c].bytes / 1024).toFixed(1),
      }));
    console.info(`[altech-perf] depuis ${new Date(summary.startedAt).toLocaleTimeString()} · ` +
      `jetons rafraîchis : ${summary.tokenRefreshes}`);
    if (typeof console.table === "function") console.table(rows);
    console.info("[altech-perf] routes :", summary.routes.map((r) => `${r.path} (${r.usableMs ?? "?"} ms)`).join(" · "));
    return summary;
  };
}

let pendingRoute: { path: string; at: number } | null = null;

/** À appeler quand la navigation change de route (clic sidebar, lien). */
export function markRoute(path: string) {
  if (!enabled || !summary) return;
  // Clôt la route précédente si son premier rendu utile n'a pas été marqué.
  pendingRoute = { path, at: (performance?.now?.() ?? Date.now()) };
  summary.routes.push({ path, at: Date.now() });
  if (summary.routes.length > 100) summary.routes.shift();
}

/** À appeler quand l'écran de la route courante est RENDU UTILISABLE. */
export function markRouteUsable(path: string) {
  if (!enabled || !summary || !pendingRoute || pendingRoute.path !== path) return;
  const ms = Math.round((performance?.now?.() ?? Date.now()) - pendingRoute.at);
  const last = summary.routes[summary.routes.length - 1];
  if (last && last.path === path && last.usableMs === undefined) last.usableMs = ms;
  pendingRoute = null;
}

/** Vrai si le traçage est actif (pour éviter tout travail inutile côté appelant). */
export function perfTraceEnabled(): boolean {
  return enabled;
}
