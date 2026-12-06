// Fiabilité des envois Telegram : délais, refus, reprises, interruptions, appels simultanés, réconciliation interne.
// Telegram, la base et l'IA sont simulés : aucun appel réseau, aucun message envoyé. Données synthétiques.
// deno test --allow-read functions/worker/send_state_test.ts
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type ActionLog, type Deps, runTurn, type TurnState } from "./engine.ts";
import type { Msg } from "./understand.ts";
import {
  abortError, type DraftSendStore, isAbort, reconcileStale, sendValidatedDraft, statusAfterSendError,
  telegramCall, TelegramSendError,
} from "./send_state.ts";

// ---------- Appel Telegram : classement du résultat ----------

const reply = (status: number, body: unknown) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const call = (fetchImpl: (u: string, i: RequestInit) => Promise<Response>, timeoutMs = 40) =>
  telegramCall("TEST_TOKEN", "sendMessage", { chat_id: 1, text: "x" }, { fetchImpl, timeoutMs });
const errOf = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as TelegramSendError; } throw new Error("aucune erreur"); };

Deno.test("Telegram : délai dépassé → résultat incertain (jamais un échec définitif)", async () => {
  // Telegram ne répond jamais ; seul le signal d'annulation met fin à l'attente.
  const hang = (_u: string, i: RequestInit) => new Promise<Response>((_, rej) => i.signal!.addEventListener("abort", () => rej(i.signal!.reason)));
  const t0 = performance.now();
  const e = await errOf(call(hang));
  assert(e instanceof TelegramSendError);
  assertEquals(e.definite, false);
  assert(/pas de réponse/.test(e.message));
  assert(performance.now() - t0 < 2000, "l'attente est bornée");
  assertEquals(statusAfterSendError(e), "unconfirmed");
});

Deno.test("Telegram : coupure réseau, erreur serveur ou réponse illisible côté serveur → incertain", async () => {
  assertEquals((await errOf(call(() => Promise.reject(new TypeError("connection reset"))))).definite, false);
  assertEquals((await errOf(call(reply(500, { ok: false, description: "Internal Server Error" })))).definite, false);
  assertEquals((await errOf(call(reply(502, "<html>Bad Gateway</html>")))).definite, false);
});

Deno.test("Telegram : refus explicite (400, 403, 429) → échec certain, rien n'est parti", async () => {
  for (const [s, d] of [[400, "Bad Request: chat not found"], [403, "Forbidden: bot was blocked"], [429, "Too Many Requests"]] as const) {
    const e = await errOf(call(reply(s, { ok: false, description: d })));
    assertEquals(e.definite, true, `${s}`);
    assertEquals(statusAfterSendError(e), "failed");
  }
  assertEquals((await errOf(call(reply(400, "pas du json")))).definite, true);
});

Deno.test("Telegram : réponse ok → message_id renvoyé ; le jeton n'apparaît jamais dans une erreur", async () => {
  assertEquals(await call(reply(200, { ok: true, result: { message_id: 77 } })), { message_id: 77 });
  const e = await errOf(call(() => Promise.reject(new TypeError("dns"))));
  assert(!e.message.includes("TEST_TOKEN"));
});

Deno.test("une erreur inconnue (non Telegram) est traitée comme incertaine, par prudence", () => {
  assertEquals(statusAfterSendError(new Error("??")), "unconfirmed");
  assert(isAbort(abortError("stop")));
  assert(!isAbort(new TelegramSendError("x", true)));
});

// ---------- Moteur : envoi de texte ----------

const T0 = Date.parse("2026-12-04T20:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const contact = (text: string, s = 0): Msg => ({ role: "contact", text, at: at(s) });

function state(): TurnState {
  const batch = [contact("tu fais quoi ce soir ?")];
  return {
    mode: "auto", batch, recent: [{ role: "ai", text: "Coucou toi", at: at(-60) }, ...batch], freeMediaEnabled: true,
    catalog: [], deliveries: [], declined: false, now: T0, random: () => 0, underageHistory: false,
    confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
  };
}

/** Telegram simulé + journal partagé entre plusieurs exécutions (comme la base réelle). */
function world() {
  return { telegram: [] as { op?: string; text: string }[], reserved: new Set<string>(), logs: [] as ActionLog[], intents: new Map<string, string>() };
}
type World = ReturnType<typeof world>;
function deps(w: World, replyId: number, send: (text: string, op?: string) => Promise<{ message_id: number }>): Deps & { handoffs: string[] } {
  const handoffs: string[] = [];
  return {
    replyId, handoffs,
    async llm() { return "Je regarde une série, et toi ?"; },
    async offer() { return null; },
    async sendText(t, op) { if (op) w.intents.set(op, t); return await send(t, op); },
    async sendMedia() { throw new Error("pas de média ici"); },
    // Réservation atomique (index unique operation_id) : une seule exécution l'obtient.
    async reserve(op) { if (w.reserved.has(op)) return false; w.reserved.add(op); return true; },
    async log(e) { w.logs.push(e); },
    async newContactMessagesSince() { return 0; },
    async handoff(r) { handoffs.push(r); },
    async markDeclined() {},
    async track() {},
    async sleep() {},
  };
}
let mid = 1000;
const ok = (w: World) => async (text: string, op?: string) => { w.telegram.push({ op, text }); return { message_id: ++mid }; };

Deno.test("texte : délai Telegram dépassé → « unconfirmed », un seul appel, aucun nouvel essai, pas de pause IA", async () => {
  const w = world();
  let calls = 0;
  const d = deps(w, 3826, async () => { calls++; throw new TelegramSendError("Telegram sendMessage : pas de réponse (Signal timed out.)", false); });
  const r = await runTurn(d, state());
  assertEquals(r.outcome, "unconfirmed");
  assertEquals(calls, 1);
  assertEquals(d.handoffs.length, 0);
  const l = w.logs.find((x) => x.operation_id === "3826:SEND_TEXT")!;
  assertEquals(l.status, "unconfirmed");
  // L'intention (texte exact) était enregistrée avant l'appel : réconciliation possible.
  assertEquals(w.intents.get("3826:SEND_TEXT"), "Je regarde une série, et toi ?");
});

Deno.test("texte : refus explicite de Telegram → « failed » (échec confirmé), journalisé", async () => {
  const w = world();
  const r = await runTurn(deps(w, 11, async () => { throw new TelegramSendError("Telegram sendMessage : Forbidden: bot was blocked", true); }), state());
  assertEquals(r.outcome, "failed");
  assertEquals(w.logs.find((x) => x.operation_id === "11:SEND_TEXT")!.status, "failed");
});

Deno.test("texte : succès → « sent » avec le message_id Telegram comme preuve", async () => {
  const w = world();
  const r = await runTurn(deps(w, 12, ok(w)), state());
  assertEquals(r.outcome, "sent");
  assertEquals(w.telegram.length, 1);
  assertEquals(w.logs.find((x) => x.operation_id === "12:SEND_TEXT")!.telegram_message_id, mid);
});

Deno.test("redémarrage : worker arrêté juste après l'envoi Telegram → la reprise n'envoie rien une seconde fois", async () => {
  const w = world();
  // 1re exécution : Telegram reçoit le message, puis le worker meurt (dépassement CPU) avant toute écriture.
  const killed = deps(w, 20, async (t, op) => { w.telegram.push({ op, text: t }); throw new Error("CPU Time exceeded (simulé)"); });
  await runTurn(killed, state()).catch(() => {});
  // 2e exécution de la même réponse (reprise) : la réservation existe déjà.
  const again = await runTurn(deps(w, 20, ok(w)), state());
  assertEquals(again.outcome, "unconfirmed");
  assertEquals(w.telegram.length, 1, "un seul message reçu par le contact");
});

Deno.test("interruption pendant l'envoi : aucune reprise de la même réponse ne peut envoyer (5 reprises)", async () => {
  const w = world();
  await runTurn(deps(w, 21, async (t, op) => { w.telegram.push({ op, text: t }); throw new TelegramSendError("pas de réponse", false); }), state());
  for (let i = 0; i < 5; i++) assertEquals((await runTurn(deps(w, 21, ok(w)), state())).outcome, "unconfirmed");
  assertEquals(w.telegram.length, 1);
});

Deno.test("appels simultanés : deux workers sur la même réponse → un seul envoi", async () => {
  const w = world();
  const slow = (async (t: string, op?: string) => { await new Promise((r) => setTimeout(r, 20)); w.telegram.push({ op, text: t }); return { message_id: ++mid }; });
  const [a, b] = await Promise.all([runTurn(deps(w, 30, slow), state()), runTurn(deps(w, 30, slow), state())]);
  assertEquals([a.outcome, b.outcome].sort(), ["sent", "unconfirmed"]);
  assertEquals(w.telegram.length, 1);
});

Deno.test("appels simultanés : réponses différentes → chacune envoyée une fois (pas de blocage croisé)", async () => {
  const w = world();
  const rs = await Promise.all([40, 41, 42, 43].map((id) => runTurn(deps(w, id, ok(w)), state())));
  assert(rs.every((r) => r.outcome === "sent"));
  assertEquals(w.telegram.length, 4);
});

Deno.test("arrêt volontaire (suspension « Pas payé », propriétaire intervenu) → rien n'est envoyé ni journalisé comme échec", async () => {
  for (const msg of ["IA suspendue pour ce contact : envoi bloqué", "Le propriétaire a répondu pendant la génération : réponse IA annulée"]) {
    const w = world();
    await assertRejects(() => runTurn(deps(w, 50, async () => { throw abortError(msg); }), state()));
    assertEquals(w.telegram.length, 0);
    assert(!w.logs.some((l) => l.status === "failed" || l.status === "unconfirmed"));
  }
});

// ---------- Machine d'états d'une réponse (règles de claim_due_replies + garde d'envoi) ----------

type Row = { id: number; status: string; claimedAt: number; created: number };
/** claim_due_replies : reprend « scheduled » échu et « generating » abandonné depuis 5 min, jamais « sending ». */
function claim(rows: Row[], now: number): Row | null {
  const r = rows.find((x) => x.status === "scheduled" || (x.status === "generating" && x.claimedAt < now - 5 * 60_000));
  if (r) { r.status = "generating"; r.claimedAt = now; }
  return r ?? null;
}
/** Garde avant envoi : generating/sending → sending, sinon refus (réponse annulée). */
function toSending(r: Row, now: number) {
  if (r.status !== "generating" && r.status !== "sending") return false;
  r.status = "sending"; r.claimedAt = now; return true;
}

Deno.test("machine d'états : une réponse en « sending » n'est jamais reprise ; le balayage la passe en « unconfirmed »", () => {
  const rows: Row[] = [{ id: 1, status: "scheduled", claimedAt: 0, created: 0 }];
  const r = claim(rows, 1000)!;
  assert(toSending(r, 2000));
  // Worker arrêté. 10 minutes plus tard : aucune reprise possible.
  assertEquals(claim(rows, 2000 + 10 * 60_000), null);
  // Balayage : aucune preuve d'envoi → incertain (jamais « failed », jamais renvoyé).
  assertEquals(reconcileStale({ replyId: 1, actions: [{ status: "reserved", telegram_message_id: null }] }), { to: "unconfirmed" });
});

Deno.test("machine d'états : arrêt avant l'envoi (encore « generating ») → reprise normale après 5 min", () => {
  const rows: Row[] = [{ id: 2, status: "scheduled", claimedAt: 0, created: 0 }];
  claim(rows, 1000);
  assertEquals(claim(rows, 1000 + 60_000), null, "pas avant 5 min");
  assertEquals(claim(rows, 1000 + 6 * 60_000)?.id, 2);
});

Deno.test("message manuel pendant la génération : la réponse annulée ne peut plus passer en envoi", () => {
  const r: Row = { id: 3, status: "generating", claimedAt: 0, created: 0 };
  r.status = "cancelled"; // webhook / tableau de bord : message du propriétaire → « generating » annulé
  assertEquals(toSending(r, 1), false);
});

Deno.test("réconciliation : preuve Telegram dans le journal → « sent » ; sinon « unconfirmed »", () => {
  assertEquals(reconcileStale({ replyId: 1, actions: [{ status: "executed", telegram_message_id: 555 }] }), { to: "sent", telegramMessageId: 555 });
  assertEquals(reconcileStale({ replyId: 1, actions: [{ status: "executed", telegram_message_id: null }] }), { to: "unconfirmed" });
  assertEquals(reconcileStale({ replyId: 1, actions: [{ status: "failed", telegram_message_id: null }] }), { to: "unconfirmed" });
  assertEquals(reconcileStale({ replyId: 1, actions: [] }), { to: "unconfirmed" });
});

// ---------- Brouillon validé par le propriétaire ----------

function draftWorld(status = "draft") {
  const w = { status, error: "", intents: new Map<string, { status: string; text: string; tg: number | null }>(), sends: 0, failIntent: false };
  const store: DraftSendStore = {
    async claimDraft() { await Promise.resolve(); if (w.status !== "draft") return false; w.status = "sending"; return true; },
    async recordIntent(op, text) { if (w.failIntent) throw new Error("base indisponible"); w.intents.set(op, { status: "reserved", text, tg: null }); },
    async settleIntent(op, status, tg) { const i = w.intents.get(op)!; i.status = status; i.tg = tg; },
    async setReply(_id, status, err) { if (w.status === "sending") { w.status = status; w.error = err; } },
  };
  return { w, store };
}

Deno.test("brouillon : double clic simultané → un seul envoi, le second est refusé", async () => {
  const { w, store } = draftWorld();
  const send = async () => { w.sends++; await new Promise((r) => setTimeout(r, 10)); w.status = "sent"; return { message_id: 9 }; };
  const [a, b] = await Promise.all([sendValidatedDraft(store, 7, "ok", send, 1), sendValidatedDraft(store, 7, "ok", send, 2)]);
  assertEquals(w.sends, 1);
  assertEquals([a.ok, b.ok].sort(), [false, true]);
  assert(!a.ok ? a.status === "busy" : !b.ok && b.status === "busy");
});

Deno.test("brouillon : délai Telegram dépassé → « unconfirmed », plus aucun clic ne renvoie", async () => {
  const { w, store } = draftWorld();
  const r = await sendValidatedDraft(store, 8, "À demain", async () => { w.sends++; throw new TelegramSendError("pas de réponse", false); });
  assertEquals(r.ok, false);
  assertEquals(!r.ok && r.status, "unconfirmed");
  assertEquals(w.status, "unconfirmed");
  assertEquals([...w.intents.values()][0], { status: "unconfirmed", text: "À demain", tg: null });
  const again = await sendValidatedDraft(store, 8, "À demain", async () => { w.sends++; return { message_id: 1 }; });
  assertEquals(!again.ok && again.status, "busy");
  assertEquals(w.sends, 1);
});

Deno.test("brouillon : refus explicite → redevient brouillon, un nouveau clic peut réessayer (nouvelle intention)", async () => {
  const { w, store } = draftWorld();
  const r = await sendValidatedDraft(store, 9, "Salut", async () => { throw new TelegramSendError("Bad Request", true); }, 100);
  assertEquals(!r.ok && r.status, "failed");
  assertEquals(w.status, "draft");
  const r2 = await sendValidatedDraft(store, 9, "Salut", async () => { w.status = "sent"; return { message_id: 3 }; }, 200);
  assert(r2.ok);
  assertEquals(w.intents.size, 2);
});

Deno.test("brouillon : intention impossible à enregistrer → aucun appel Telegram, brouillon conservé", async () => {
  const { w, store } = draftWorld();
  w.failIntent = true;
  const r = await sendValidatedDraft(store, 10, "Hey", async () => { w.sends++; return { message_id: 1 }; });
  assertEquals(!r.ok && r.status, "failed");
  assertEquals(w.sends, 0);
  assertEquals(w.status, "draft");
});

Deno.test("brouillon déjà annulé (IA suspendue, propriétaire intervenu) → aucun envoi", async () => {
  const { w, store } = draftWorld("cancelled");
  const r = await sendValidatedDraft(store, 11, "Hey", async () => { w.sends++; return { message_id: 1 }; });
  assertEquals(!r.ok && r.status, "busy");
  assertEquals(w.sends, 0);
});

// ---------- Vérification manuelle : jamais une livraison confirmée sans preuve Telegram ----------

Deno.test("API resolve_unconfirmed : « arrivé » ne passe jamais en « sent » ni en « executed » (aucune preuve Telegram)", async () => {
  const src = await Deno.readTextFile(new URL("../api/index.ts", import.meta.url));
  const block = src.slice(src.indexOf('case "resolve_unconfirmed"'), src.indexOf('case "retry_failed"'));
  assert(block.length > 200, "bloc resolve_unconfirmed introuvable");
  assert(!/status:\s*"sent"/.test(block), "aucune conversion en « sent »");
  assert(!/status:\s*"executed"/.test(block), "aucune action marquée « executed »");
  assert(!/tg_message_id:\s*(?![\s]|null)/.test(block), "aucun identifiant Telegram inventé");
  assert(/\.eq\("user_id", uid\)/.test(block), "réservé au propriétaire de la réponse");
  assert((block.match(/\.eq\("status", "unconfirmed"\)/g) ?? []).length >= 2, "écritures conditionnelles (un seul clic gagne)");
});

// ---------- Bouton « Réessayer » : jamais sur un envoi peut-être arrivé ni sur un contenu interdit ----------
import { parseReplyId, retryBlockReason } from "./send_state.ts";

Deno.test("reprise : identifiant de réponse validé (entier positif sûr uniquement)", () => {
  assertEquals([parseReplyId(42), parseReplyId("42")], [42, 42]);
  for (const bad of [0, -1, 1.5, "1; drop", "", null, undefined, {}, [], NaN, 2 ** 60, "1e3", true]) assertEquals(parseReplyId(bad), null, String(bad));
});

Deno.test("reprise : échec ancien sur délai Telegram → refusée (le message est peut-être arrivé)", () => {
  assertEquals(retryBlockReason("Telegram sendMessage : pas de réponse (Signal timed out.)") !== null, true);
  assertEquals(retryBlockReason("Telegram sendMessage : réponse illisible (502)") !== null, true);
});

Deno.test("reprise : contenu interdit ou contact injoignable → refusée", () => {
  assertEquals(retryBlockReason("NoTrack 400 : Request refused: sexual content involving minors is not allowed") !== null, true);
  assertEquals(retryBlockReason("Telegram sendMessage: Forbidden: user is deactivated") !== null, true);
});

Deno.test("reprise : panne de crédit IA ou non-réception confirmée par le propriétaire → autorisée", () => {
  assertEquals(retryBlockReason("NoTrack 402 : No credit left on this account."), null);
  assertEquals(retryBlockReason("Non reçu selon le propriétaire : rien n'a été renvoyé"), null);
  assertEquals(retryBlockReason(null), null);
});

Deno.test("API : retry_failed valide l'identifiant et applique retryBlockReason avant schedule_reply", async () => {
  const src = await Deno.readTextFile(new URL("../api/index.ts", import.meta.url));
  const block = src.slice(src.indexOf('case "retry_failed"'), src.indexOf('case "discard_draft"'));
  const order = ["parseReplyId(body.reply_id)", 'eq("user_id", uid)', "retryBlockReason(r.error)", 'rpc("schedule_reply"'].map((k) => block.indexOf(k));
  assertEquals(order.every((i) => i > 0), true, JSON.stringify(order));
  assertEquals([...order].sort((a, b) => a - b), order);
});
