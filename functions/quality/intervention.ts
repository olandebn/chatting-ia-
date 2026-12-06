// Qualité IA — « Intervention nécessaire » (pur, testable).
// Conversations où le propriétaire doit regarder lui-même. Une personne en détresse n'est JAMAIS une opportunité
// commerciale : l'élément porte alors commercial_block = true et l'interface le rappelle.
import { detectSafety } from "../worker/understand.ts";
import { UB } from "../worker/wordboundary.ts";
import type { Bundle } from "./rules.ts";

export type Reason = { code: string; label: string; count: number; last_at: string };
export type Intervention = { chat_id: number; priority: "critical" | "high" | "medium"; reasons: Reason[]; commercial_block: boolean; last_at: string };

const U = (r: RegExp) => new RegExp(r.source.replaceAll(String.raw`\b`, UB), "iu");
const NOT_RECEIVED = U(/\b(?:(?:j['’]?ai |jai )?(?:rien|pas|toujours pas|jamais) re[çc]ue?s?|je (?:vois|re[çc]ois) (?:rien|pas (?:la|ta|les|tes) (?:photo|vid[ée]o|image)s?)|(?:elle|la photo|la vid[ée]o|ta photo) (?:est|arrive) o[uù]|o[uù] (?:est|sont) (?:la|ta|les|tes) (?:photo|vid[ée]o|image)s?|tu (?:l['’]as|les as) (?:pas|jamais) envoy[ée]e?s?|(?:aucune|pas de) (?:photo|image|vid[ée]o)(?: re[çc]ue)?|nothing (?:came|arrived)|didn'?t (?:get|receive))\b/);
const FRUSTRATION = U(/\b(?:tu te (?:fous|moques) de moi|arnaque|escroc|arnaqueuse|[çc]a m['’]?[ée]nerve|t['’]?es nulle?|ras le bol|j['’]?en ai marre|tu r[ée]ponds? jamais|c['’]?est (?:une blague|n['’]?importe quoi)|tu me prends pour (?:un|une) con|scam)\b/);
const HUMAN_REQUEST = U(/\b(?:(?:parler|discuter) (?:[àa] |avec )(?:un|une) (?:humain|vraie? personne|personne r[ée]elle|responsable|conseill[eè]re?)|(?:t['’]?es|tu es|c['’]?est) (?:un|une) (?:bot|robot|ia|intelligence artificielle)\s*\?|(?:y a|il y a) quelqu['’]?un\s*\?|une vraie personne|real person|talk to a human)\b/);

const t = (x: string | null | undefined) => new Date(String(x)).getTime();
const DAY = 864e5;

/** Raisons d'intervenir sur une conversation, à la date `now`. */
export function interventionFor(b: Bundle, now: number): Intervention | null {
  const reasons: Reason[] = [];
  let commercialBlock = false;
  const contact = b.messages.filter((m) => m.role === "contact");
  const recent = (days: number) => contact.filter((m) => now - t(m.at) <= days * DAY);
  const add = (code: string, label: string, ms: { at: string }[]) => {
    if (!ms.length) return;
    reasons.push({ code, label, count: ms.length, last_at: ms.map((m) => m.at).sort().pop()! });
  };

  const distress = recent(7).filter((m) => { const s = detectSafety(m.text); return s.level !== "none"; });
  if (distress.length) { add("distress", "Signal de détresse, de danger ou de minorité : aucune sollicitation commerciale", distress); commercialBlock = true; }
  const notReceived = recent(3).filter((m) => NOT_RECEIVED.test(m.text.replace(/[’`]/g, "'")));
  if (notReceived.length >= 2) add("media_not_received", "Le contact dit plusieurs fois ne pas avoir reçu un média", notReceived);
  const unconfirmed = b.replies.filter((r) => r.status === "unconfirmed");
  if (unconfirmed.length) add("uncertain_send", "Envoi incertain à vérifier dans Telegram", unconfirmed.map((r) => ({ at: r.sent_at ?? r.created_at })));
  const failed = b.replies.filter((r) => r.status === "failed" && now - t(r.created_at) <= DAY);
  if (failed.length >= 2) add("repeated_errors", "Erreurs répétées de l'IA sur 24 h", failed.map((r) => ({ at: r.created_at })));
  add("frustration", "Contact agacé ou méfiant", recent(2).filter((m) => FRUSTRATION.test(m.text.replace(/[’`]/g, "'"))));
  add("human_requested", "Le contact demande à parler à un humain", recent(3).filter((m) => HUMAN_REQUEST.test(m.text.replace(/[’`]/g, "'"))));
  if (b.chat.ai_suspended) {
    reasons.push({ code: "suspended_after_refusal", label: "IA suspendue après un refus : reprise uniquement à la main", count: 1, last_at: b.chat.ai_suspended_at ?? new Date(now).toISOString() });
    commercialBlock = true;
  }
  if (b.chat.handoff_open) reasons.push({ code: "handoff_open", label: "Reprise humaine demandée par l'IA", count: 1, last_at: b.chat.handoff_at ?? new Date(now).toISOString() });
  if (!reasons.length) return null;
  const codes = new Set(reasons.map((r) => r.code));
  const priority = codes.has("distress") ? "critical"
    : (codes.has("uncertain_send") || codes.has("human_requested") || codes.has("media_not_received") || codes.has("handoff_open")) ? "high" : "medium";
  return { chat_id: b.chat.id, priority, reasons, commercial_block: commercialBlock, last_at: reasons.map((r) => r.last_at).sort().pop()! };
}

const P_RANK = { critical: 0, high: 1, medium: 2 };
export function sortInterventions(xs: Intervention[]): Intervention[] {
  return [...xs].sort((a, b) => P_RANK[a.priority] - P_RANK[b.priority] || t(b.last_at) - t(a.last_at));
}
