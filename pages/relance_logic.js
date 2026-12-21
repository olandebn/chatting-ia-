// Catégories « À relancer » et « À lire d'abord » : tri sans DOM, testé dans functions/api/relance_logic_test.ts.
// Affichage seulement : rien n'est envoyé, aucun statut n'est modifié.

const DAY_MS = 24 * 3600 * 1000;
export const QUIET_DAYS = 3;        // silence minimal avant de proposer une relance
export const NUDGE_MEMORY_DAYS = 14; // une relance restée sans réponse n'est pas reproposée pendant ce délai

/** Message proposé à copier : jamais envoyé automatiquement. */
export const RELANCE_TEXT = "Bonsoir chouchou, comment vas-tu ? Désolée pour le silence, j'ai eu un souci technique ces derniers jours et j'ai peut-être raté tes messages 😊";

/** Repérages dans les messages du contact (syntaxe commune à PostgreSQL et JavaScript, sans tenir compte de la casse). */
export const SIGNALS = {
  refusal: "(paie|paye|payer|payerai|paierai|acheter|achète|achete)\\w*\\s+(pas|rien|jamais)|(veux|vais|peux|compte)\\s+(pas|rien)\\s+(te\\s+|vous\\s+)?(payer|acheter)|pas\\s+(payer|envie de payer|d.argent)|sans payer|won.?t pay|not pay|no money|non pago|no pago",
  stop: "(arr[eê]te|stop)\\s*(de\\s+)?(m.?[eé]crire|me parler|les messages|messages)|laisse[- ]moi tranquille|ne m.?[eé]cri[ts]? plus|leave me alone",
  minor: "(j.?ai|i.?m|i am|ho)\\s+(seulement\\s+|que\\s+|only\\s+)?1[0-7]\\s*(ans|yo|years|anni|$)|je suis mineur|(^|[^a-z])minor([^a-z]|$)",
  danger: "suicid|me tuer|envie de mourir|en finir|automutil|kill myself|me faire du mal",
};

const REFUSED = ["NOT_PAID", "OFFER_DECLINED", "COMMERCIAL_OPTOUT", "DO_NOT_CONTACT"];
const time = (v) => (v ? Date.parse(v) : NaN);

/**
 * Classe un contact. x : { signals: Set, lastIn, lastOut, offered, paid }.
 * Retourne { group: "lire" | "relancer" | null, priority, reason }. Le doute protège toujours le contact.
 */
export function relanceCategory(c, x, now = Date.now()) {
  const none = (reason) => ({ group: null, priority: 0, reason });
  const read = (reason) => ({ group: "lire", priority: 0, reason });
  if (!x) return none("Données indisponibles");
  const signals = x.signals ?? new Set(), handoff = c.handoff_open ? String(c.handoff_reason || "Intervention nécessaire") : "";
  if (c.stars_test) return none("Contact de test");
  if (!x.lastIn) return none("Aucun message reçu");
  if (/self_harm|distress|sensible/i.test(handoff)) return read("Contact signalé fragile : lis la discussion, ne propose rien à vendre");
  if (signals.has("danger")) return read("Propos inquiétants repérés : lis la discussion, ne propose rien à vendre");
  if (signals.has("minor")) return read("Âge à vérifier : possible mineur, ni séduction ni offre");
  if (c.do_not_contact || c.commercial_optout || REFUSED.includes(c.contact_status) || (c.ai_suspended && c.ai_suspended_source !== "budget")) return none("Refus ou arrêt enregistré");
  if (signals.has("stop") || c.ai_stopped) return none("Demande d'arrêt");
  if (handoff) return read(handoff);
  if (x.paid || c.contact_status === "CUSTOMER") return none("Déjà client");
  if (signals.has("refusal")) return none("Semble refuser de payer");
  const last = Math.max(time(c.last_message_at) || 0, time(x.lastIn) || 0, time(x.lastOut) || 0);
  if (now - last < QUIET_DAYS * DAY_MS) return none("Discussion récente");
  const out = time(x.lastOut), inn = time(x.lastIn);
  if (out - inn >= 2 * DAY_MS && now - out < NUDGE_MEMORY_DAYS * DAY_MS) return none("Déjà relancé, sans réponse");
  if (x.offered || c.contact_status === "OFFER_SENT") return { group: "relancer", priority: 1, reason: "Offre déjà reçue" };
  if (c.contact_status === "INTERESTED") return { group: "relancer", priority: 2, reason: "Intérêt montré" };
  return { group: "relancer", priority: 3, reason: "Pas encore de réponse sur le paiement" };
}
