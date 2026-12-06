// États d'envoi Telegram (worker, webhook, API). Aucune dépendance : importable partout sans coût de démarrage.
//
// Cycle d'une réponse :
//   scheduled (en attente) → generating (génération) → sending (en cours d'envoi) → sent | failed | unconfirmed
// - sent         : Telegram a renvoyé un message_id (preuve de livraison).
// - failed       : échec confirmé — Telegram a refusé la demande, rien n'est parti.
// - unconfirmed  : résultat incertain — pas de réponse de Telegram (délai dépassé, coupure réseau, interruption
//                  du worker pendant l'envoi). Le message est peut-être arrivé : jamais de nouvel essai automatique.
//
// L'intention d'envoi est enregistrée AVANT l'appel Telegram (conversation_actions, statut « reserved »,
// operation_id unique, texte exact dans detail.text). C'est elle qui empêche un second envoi après une reprise
// et qui permet la réconciliation (écho Telegram du message envoyé, ou confirmation manuelle du propriétaire).

/** Délai maximal d'attente de Telegram pour un envoi (au-delà : résultat incertain). */
export const TELEGRAM_SEND_TIMEOUT_MS = 15_000;
/** Une réponse restée « sending » plus longtemps a perdu son worker : elle passe en « unconfirmed ». */
export const STALE_SENDING_MS = 2 * 60_000;
/** Fenêtre dans laquelle un écho Telegram peut confirmer un envoi incertain. */
export const ECHO_WINDOW_MS = 60 * 60_000;

export const OPEN_SEND_STATUSES = ["generating", "sending"] as const;

/** Échec d'envoi Telegram. definite = true : rien n'est parti (refus explicite). false : résultat incertain. */
export class TelegramSendError extends Error {
  constructor(message: string, public definite: boolean) { super(message); this.name = "TelegramSendError"; }
}

/** Arrêt volontaire avant tout envoi (IA suspendue, propriétaire intervenu, réponse annulée) : jamais d'envoi ni d'excuse. */
export function abortError(message: string): TelegramSendError & { suspended: true } {
  const e = new TelegramSendError(message, true) as TelegramSendError & { suspended: true };
  e.suspended = true;
  return e;
}
export function isAbort(e: unknown): boolean {
  return !!(e as { suspended?: boolean })?.suspended;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Appel Telegram avec un résultat classé :
 * - réponse ok → résultat ;
 * - refus explicite (ok: false, y compris 429 et 4xx) → échec certain ;
 * - délai dépassé, coupure réseau, 5xx ou réponse illisible côté serveur → résultat incertain.
 */
export async function telegramCall(
  token: string, method: string, body: Record<string, unknown>,
  opts: { timeoutMs?: number; fetchImpl?: FetchLike } = {},
): Promise<any> {
  const f = opts.fetchImpl ?? fetch;
  let r: Response;
  try {
    r = await f(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? TELEGRAM_SEND_TIMEOUT_MS),
    });
  } catch (e) {
    // Pas de réponse : Telegram a peut-être reçu et exécuté la demande.
    throw new TelegramSendError(`Telegram ${method} : pas de réponse (${(e as Error).message})`, false);
  }
  const j = await r.json().catch(() => null) as { ok?: boolean; result?: unknown; description?: string } | null;
  if (!j) throw new TelegramSendError(`Telegram ${method} : réponse illisible (${r.status})`, r.status >= 400 && r.status < 500);
  if (!j.ok) {
    // Une erreur serveur de Telegram ne prouve pas que rien n'est parti.
    throw new TelegramSendError(`Telegram ${method} : ${j.description ?? r.status}`, r.status < 500);
  }
  return j.result;
}

/** Statut final d'une réponse après un échec d'envoi. */
export function statusAfterSendError(e: unknown): "failed" | "unconfirmed" {
  return e instanceof TelegramSendError && e.definite ? "failed" : "unconfirmed";
}

// ---------- Réconciliation ----------

export type StaleSend = { replyId: number; actions: { status: string; telegram_message_id: number | null }[] };
export type Reconciled = { to: "sent"; telegramMessageId: number } | { to: "unconfirmed" };

/**
 * Réponse restée « sending » (worker interrompu) : envoyée si notre journal a la preuve Telegram (message_id),
 * sinon résultat incertain. Jamais « failed » : on ne sait pas si le message est parti.
 */
export function reconcileStale(s: StaleSend): Reconciled {
  const proof = s.actions.find((a) => a.status === "executed" && a.telegram_message_id);
  return proof ? { to: "sent", telegramMessageId: Number(proof.telegram_message_id) } : { to: "unconfirmed" };
}

const norm = (t: string) => t.replace(/\r\n/g, "\n").trim();

export type PendingSend = { operationId: string; replyId: number | null; text: string; at: string };

/**
 * Écho Telegram d'un message envoyé par le bot (business_message avec sender_business_bot) : retrouve l'envoi
 * incertain correspondant — même texte exact, intention enregistrée avant l'écho, dans la fenêtre autorisée.
 * Plusieurs candidats identiques : le plus ancien (un seul est confirmé par écho).
 */
export function matchEcho(pending: PendingSend[], echoText: string, echoAt: Date): PendingSend | null {
  const t = norm(echoText);
  if (!t) return null;
  const ok = pending
    .filter((p) => norm(p.text) === t)
    .filter((p) => { const at = new Date(p.at).getTime(); return at <= echoAt.getTime() + 5_000 && echoAt.getTime() - at <= ECHO_WINDOW_MS; })
    .sort((a, b) => a.at.localeCompare(b.at));
  return ok[0] ?? null;
}

// ---------- Brouillon validé par le propriétaire (bouton Telegram ou tableau de bord) ----------

export interface DraftSendStore {
  /** draft → sending, atomique. false : déjà pris par un autre clic ou une autre requête. */
  claimDraft(replyId: number): Promise<boolean>;
  /** Intention d'envoi (texte exact) enregistrée avant l'appel Telegram. */
  recordIntent(operationId: string, text: string): Promise<void>;
  settleIntent(operationId: string, status: "executed" | "failed" | "unconfirmed", telegramMessageId: number | null, error: string | null): Promise<void>;
  /** Statut final de la réponse, seulement si elle est encore « sending ». */
  setReply(replyId: number, status: "draft" | "unconfirmed", error: string): Promise<void>;
}
export type DraftSendResult =
  | { ok: true; messageId: number }
  | { ok: false; status: "busy" | "failed" | "unconfirmed"; error: string };

/**
 * Envoi d'un brouillon validé. Un double clic ou deux requêtes simultanées n'envoient qu'une fois (réservation atomique).
 * Refus de Telegram : le brouillon redevient « draft » (on peut réessayer, rien n'est parti).
 * Pas de réponse : « unconfirmed », jamais réessayé automatiquement.
 */
export async function sendValidatedDraft(
  store: DraftSendStore, replyId: number, text: string, send: () => Promise<{ message_id: number }>, now = Date.now(),
): Promise<DraftSendResult> {
  if (!(await store.claimDraft(replyId))) return { ok: false, status: "busy", error: "Ce brouillon est déjà en cours d'envoi ou a déjà été traité" };
  const op = `${replyId}:SEND_TEXT:validated:${now}`;
  try {
    await store.recordIntent(op, text);
  } catch (e) {
    await store.setReply(replyId, "draft", "Intention d'envoi non enregistrée : " + String((e as Error).message).slice(0, 200));
    return { ok: false, status: "failed", error: "Envoi impossible pour le moment (rien n'est parti)" };
  }
  try {
    const res = await send();
    await store.settleIntent(op, "executed", res.message_id, null);
    return { ok: true, messageId: res.message_id };
  } catch (e) {
    const status = statusAfterSendError(e);
    const msg = String((e as Error)?.message ?? e).slice(0, 300);
    await store.settleIntent(op, status, null, msg);
    if (status === "failed") {
      await store.setReply(replyId, "draft", `Envoi refusé par Telegram : ${msg}`);
      return { ok: false, status, error: msg };
    }
    await store.setReply(replyId, "unconfirmed", `Envoi non confirmé : vérifier la conversation (aucun nouvel essai). ${msg}`.slice(0, 300));
    return { ok: false, status, error: "Telegram n'a pas répondu : le message est peut-être arrivé. Vérifie la conversation avant de renvoyer." };
  }
}
