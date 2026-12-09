// Destinations autorisées des liens de provenance : uniquement un profil t.me, phrase pré-remplie facultative.
export function safeTelegramTarget(url: unknown, prefill?: unknown): string | null {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "https:" || u.hostname !== "t.me" || !/^\/[A-Za-z0-9_]{4,64}\/?$/.test(u.pathname)) return null;
    const p = typeof prefill === "string" ? prefill.trim().slice(0, 64) : "";
    const base = `https://t.me${u.pathname.replace(/\/$/, "")}`;
    return p ? `${base}?text=${encodeURIComponent(p)}` : base;
  } catch { return null; }
}
