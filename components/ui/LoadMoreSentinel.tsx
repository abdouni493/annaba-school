"use client";

import { useEffect, useRef } from "react";

/**
 * Infinite scroll: when this element nears the viewport, `onVisible` is called
 * to paint the next batch. A manual button stays as a fallback.
 */
export function LoadMoreSentinel({
  shown,
  total,
  label,
  onVisible,
}: {
  shown: number;
  total: number;
  label: string;
  onVisible: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onVisible);
  useEffect(() => {
    cb.current = onVisible;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) cb.current();
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [shown]);

  if (shown >= total) return null;
  return (
    <div ref={ref} className="mt-5 flex flex-col items-center gap-2">
      <p className="text-xs text-muted">
        {shown} sur {total} {label} affichés
      </p>
      <button
        type="button"
        aria-label={`Afficher plus d'${label}`}
        onClick={onVisible}
        className="rounded-xl border border-line bg-surface px-4 py-2 text-sm font-semibold text-ink transition-colors hover:bg-primary-50"
      >
        Afficher plus
      </button>
    </div>
  );
}
