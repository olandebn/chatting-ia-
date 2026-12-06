// Nouveau message du contact pendant un envoi : aucune réponse redondante, aucun message perdu, aucun renvoi.
// Simulation en mémoire (aucune base, aucun Telegram) qui enchaîne les fonctions réelles dans l'ordre de processReply :
// suspension → intervention du propriétaire → envoi en cours (deferWhileSending) → frontière (outboundBoundary) → lot.
// Elle prouve la logique de décision ; le comportement réel en production reste à observer.
// deno test --allow-read functions/worker/defer_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { DEFER_WHILE_SENDING_MS, deferWhileSending, outboundBoundary, reconcileStale, STALE_SENDING_MS, type UncertainSend } from "./send_state.ts";

type Role = "contact" | "ai" | "owner";
type Reply = { id: number; status: string; due: number; createdAt: number; claimedAt: number | null };
type Action = { replyId: number; status: "reserved" | "executed" | "unconfirmed"; text: string; at: number; tg: number | null };
type Outcome = "ok" | "timeout" | "crash";

class Chat {
  messages: { role: Role; text: string; at: number }[] = [];
  replies: Reply[] = [];
  actions: Action[] = [];
  telegramDeliveries: string[] = []; // ce que Telegram a réellement remis (ok + timeout arrivé)
  suspended = false;
  private nextId = 1;

  /** Message du contact puis schedule_reply (même règle que la fonction SQL). */
  contact(text: string, at: number) {
    this.messages.push({ role: "contact", text, at });
    if (this.suspended) return null;
    const open = this.replies.find((r) => r.status === "scheduled" || r.status === "generating");
    if (open) { if (open.status === "scheduled") open.due = Math.max(open.due, at + 5000); return open.status === "scheduled" ? open.id : null; }
    const r: Reply = { id: this.nextId++, status: "scheduled", due: at + 5000, createdAt: at, claimedAt: null };
    this.replies.push(r);
    return r.id;
  }
  owner(text: string, at: number) {
    this.messages.push({ role: "owner", text, at });
    for (const r of this.replies) if (r.status === "scheduled" || r.status === "generating") r.status = "cancelled";
  }
  /** claim_due_replies : atomique, la plus ancienne échéance d'abord. */
  claim(now: number): Reply | null {
    const r = this.replies.filter((x) => x.status === "scheduled" && x.due <= now).sort((a, b) => a.due - b.due)[0];
    if (!r) return null;
    r.status = "generating"; r.claimedAt = now;
    return r;
  }
  uncertain(): UncertainSend | null {
    const r = this.replies.filter((x) => x.status === "unconfirmed").sort((a, b) => (b.claimedAt ?? 0) - (a.claimedAt ?? 0))[0];
    if (!r) return null;
    const act = this.actions.filter((a) => a.replyId === r.id).at(-1);
    return { at: new Date(act?.at ?? r.claimedAt!).toISOString(), text: act?.text ?? null, verifiedByOwner: false };
  }
  /** Étapes de processReply, dans le même ordre que core.ts. Retourne le résultat et le lot traité. */
  process(r: Reply, now: number, telegram: Outcome = "ok"): { result: string; batch: string[]; seenAi: string[] } {
    if (this.suspended) { r.status = "cancelled"; return { result: "suspended", batch: [], seenAi: [] }; }
    if (this.messages.some((m) => m.role === "owner" && m.at > r.createdAt)) { r.status = "cancelled"; return { result: "cancelled", batch: [], seenAi: [] }; }
    const deferTo = deferWhileSending(r.id, this.replies.filter((x) => x.status === "sending"), now);
    if (deferTo) { r.status = "scheduled"; r.due = Date.parse(deferTo); return { result: "deferred", batch: [], seenAi: [] }; }
    const lastOut = this.messages.filter((m) => m.role !== "contact").at(-1);
    const b = outboundBoundary(lastOut ? new Date(lastOut.at).toISOString() : null, this.uncertain());
    const batch = this.messages.filter((m) => m.role === "contact" && (!b.at || m.at > Date.parse(b.at))).map((m) => m.text);
    const seenAi = [...this.messages.filter((m) => m.role === "ai").map((m) => m.text), ...(b.virtualAi ? [b.virtualAi.text] : [])];
    if (!batch.length) { r.status = "skipped"; return { result: "skipped", batch, seenAi }; }
    const text = `Réponse à : ${batch.join(" + ")}`;
    r.status = "sending"; r.claimedAt = now;
    const act: Action = { replyId: r.id, status: "reserved", text, at: now, tg: null };
    this.actions.push(act);
    if (telegram === "crash") return { result: "crashed", batch, seenAi }; // worker arrêté pendant l'appel : reste « sending »
    this.telegramDeliveries.push(text);
    if (telegram === "timeout") { act.status = "unconfirmed"; r.status = "unconfirmed"; return { result: "unconfirmed", batch, seenAi }; }
    act.status = "executed"; act.tg = 1000 + r.id;
    // Daté du dernier contrôle des nouveaux messages (avant l'appel Telegram), comme recordOut dans core.ts.
    this.messages.push({ role: "ai", text, at: now });
    r.status = "sent";
    return { result: "sent", batch, seenAi };
  }
  /** reconcileStaleSends : « sending » abandonné depuis plus de 2 min. */
  reconcile(now: number) {
    for (const r of this.replies.filter((x) => x.status === "sending" && now - (x.claimedAt ?? 0) > STALE_SENDING_MS)) {
      const res = reconcileStale({ replyId: r.id, actions: this.actions.filter((a) => a.replyId === r.id).map((a) => ({ status: a.status, telegram_message_id: a.tg })) });
      r.status = res.to;
    }
  }
  /** Envois lancés (intentions enregistrées) : jamais deux pour la même réponse. */
  sendsPerReply() {
    const m = new Map<number, number>();
    for (const a of this.actions) m.set(a.replyId, (m.get(a.replyId) ?? 0) + 1);
    return [...m.values()];
  }
}

const T = Date.parse("2026-12-06T03:00:00Z");
const s = (n: number) => T + n * 1000;

Deno.test("fonctions : report de 15 s seulement si une AUTRE réponse est en cours d'envoi", () => {
  assertEquals(deferWhileSending(2, [{ id: 1, status: "sending" }], T), new Date(T + DEFER_WHILE_SENDING_MS).toISOString());
  assertEquals(deferWhileSending(2, [{ id: 2, status: "sending" }], T), null);
  assertEquals(deferWhileSending(2, [{ id: 1, status: "unconfirmed" }, { id: 3, status: "sent" }], T), null);
  assertEquals(deferWhileSending(2, [], T), null);
});

Deno.test("fonctions : frontière — un envoi incertain plus récent que le dernier message sortant borne le lot", () => {
  const u: UncertainSend = { at: new Date(s(10)).toISOString(), text: "coucou", verifiedByOwner: false };
  assertEquals(outboundBoundary(new Date(s(5)).toISOString(), u), { at: u.at, virtualAi: { role: "ai", text: "coucou", at: u.at } });
  // Un message sortant plus récent l'emporte : l'envoi incertain n'a plus d'effet.
  assertEquals(outboundBoundary(new Date(s(20)).toISOString(), u), { at: new Date(s(20)).toISOString(), virtualAi: null });
  // Vérifié « arrivé » : le texte est déjà dans l'historique, pas de copie.
  assertEquals(outboundBoundary(null, { ...u, verifiedByOwner: true }).virtualAi, null);
  assertEquals(outboundBoundary(null, null), { at: null, virtualAi: null });
});

Deno.test("1. deux messages pendant un envoi : réponse B reportée, puis UNE réponse couvrant les deux, sans redite", () => {
  const c = new Chat();
  c.contact("salut", s(0));
  const a = c.claim(s(5))!;
  // A part, mais Telegram ne répond pas encore : on simule l'état « sending » en pause.
  const res = c.process(a, s(5), "crash");
  assertEquals([res.result, a.status], ["crashed", "sending"]);
  c.contact("t'es où ?", s(6));
  c.contact("réponds", s(7));
  assertEquals(c.replies.filter((r) => r.status === "scheduled").length, 1, "un seul B pour les deux messages");
  const b = c.claim(s(12))!;
  assertEquals(c.process(b, s(12)).result, "deferred");
  assertEquals(b.status, "scheduled");
  // Telegram répond finalement (preuve journalisée) : A passe en « sent ».
  const act = c.actions.find((x) => x.replyId === a.id)!;
  act.status = "executed"; act.tg = 99; a.status = "sent";
  c.messages.push({ role: "ai", text: act.text, at: act.at }); // daté du début de l'envoi, pas de la réponse de Telegram
  c.telegramDeliveries.push(act.text);
  const b2 = c.claim(s(28))!;
  assertEquals(b2.id, b.id);
  const out = c.process(b2, s(28));
  assertEquals(out.result, "sent");
  assertEquals(out.batch, ["t'es où ?", "réponds"], "les deux messages, aucun perdu, « salut » non retraité");
  assert(out.seenAi.includes("Réponse à : salut"), "B voit la réponse A");
  assertEquals(c.sendsPerReply(), [1, 1]);
});

Deno.test("2. délai Telegram : A « unconfirmed » jamais renvoyée ; B traite seulement les nouveaux messages et voit le texte de A", () => {
  const c = new Chat();
  c.contact("tu fais quoi ce soir ?", s(0));
  const a = c.claim(s(5))!;
  assertEquals(c.process(a, s(5), "timeout").result, "unconfirmed");
  c.contact("allô ?", s(30));
  const b = c.claim(s(40))!;
  const out = c.process(b, s(40));
  assertEquals(out.batch, ["allô ?"], "la question de A n'est pas retraitée (pas de doublon)");
  assert(out.seenAi.includes("Réponse à : tu fais quoi ce soir ?"), "le texte incertain est dans l'historique : pas de redite");
  assertEquals(a.status, "unconfirmed");
  assertEquals(c.sendsPerReply(), [1, 1], "A n'a jamais été renvoyée");
  // Plus tard : aucun cycle ne reprend A.
  assertEquals(c.claim(s(400)), null);
});

Deno.test("2b. délai puis « pas arrivé » selon le propriétaire : les messages de A redeviennent à traiter (rien n'est perdu)", () => {
  const c = new Chat();
  c.contact("tu fais quoi ce soir ?", s(0));
  const a = c.claim(s(5))!;
  c.process(a, s(5), "timeout");
  a.status = "failed"; // resolve_unconfirmed(delivered = false)
  c.contact("allô ?", s(30));
  const out = c.process(c.claim(s(40))!, s(40));
  assertEquals(out.batch, ["tu fais quoi ce soir ?", "allô ?"]);
});

Deno.test("3. intervention manuelle pendant le report : B annulée, aucun envoi", () => {
  const c = new Chat();
  c.contact("salut", s(0));
  const a = c.claim(s(5))!;
  c.process(a, s(5), "crash");
  c.contact("encore là ?", s(6));
  const b = c.claim(s(12))!;
  assertEquals(c.process(b, s(12)).result, "deferred");
  c.owner("je te réponds moi-même", s(14));
  assertEquals(b.status, "cancelled", "le message du propriétaire annule la réponse en file");
  assertEquals(c.claim(s(30)), null);
  assertEquals(c.sendsPerReply(), [1]);
});

Deno.test("4. contact « Pas payé » suspendu pendant le report : B annulée, plus aucune réponse programmée", () => {
  const c = new Chat();
  c.contact("salut", s(0));
  c.process(c.claim(s(5))!, s(5), "crash");
  c.contact("??", s(6));
  const b = c.claim(s(12))!;
  c.process(b, s(12));
  c.suspended = true;
  assertEquals(c.process(c.claim(s(30))!, s(30)).result, "suspended");
  assertEquals(c.contact("hé", s(40)), null, "schedule_reply refuse un contact suspendu");
  assertEquals(c.sendsPerReply(), [1]);
});

Deno.test("5. worker interrompu pendant l'envoi : A rattrapée en « unconfirmed » (pas de preuve), B débloquée, A jamais renvoyée", () => {
  const c = new Chat();
  c.contact("salut", s(0));
  const a = c.claim(s(5))!;
  c.process(a, s(5), "crash");
  c.contact("ça va ?", s(10));
  // Tant que A est « sending », B est reportée de 15 s en 15 s.
  let t = 15, defers = 0;
  for (; t < 300; t += 15) {
    c.reconcile(s(t));
    const b = c.claim(s(t));
    if (!b) continue;
    const out = c.process(b, s(t));
    if (out.result !== "deferred") { assertEquals(out.batch, ["ça va ?"]); break; }
    defers++;
  }
  assertEquals(a.status, "unconfirmed");
  assert(defers >= 1 && t <= 5 + STALE_SENDING_MS / 1000 + 30, `B traitée dès le rattrapage de A (t = ${t} s, ${defers} reports)`);
  assertEquals(c.sendsPerReply(), [1, 1]);
});

Deno.test("5b. worker interrompu APRÈS la réponse de Telegram (preuve journalisée) : A rattrapée en « sent »", () => {
  const c = new Chat();
  c.contact("salut", s(0));
  const a = c.claim(s(5))!;
  c.process(a, s(5), "crash");
  const act = c.actions[0];
  act.status = "executed"; act.tg = 7;
  c.reconcile(s(5) + STALE_SENDING_MS + 1000);
  assertEquals(a.status, "sent");
});

Deno.test("6. réponses concurrentes : deux workers, un seul traitement par réponse, jamais deux réponses ouvertes", () => {
  const c = new Chat();
  c.contact("salut", s(0));
  const w1 = c.claim(s(5));
  const w2 = c.claim(s(5));
  assert(w1 && !w2, "la réservation est atomique");
  c.process(w1!, s(5), "crash");
  // Trois messages pendant l'envoi, deux workers qui se chevauchent.
  c.contact("1", s(6)); c.contact("2", s(7)); c.contact("3", s(8));
  assertEquals(c.replies.filter((r) => ["scheduled", "generating"].includes(r.status)).length, 1);
  const b1 = c.claim(s(14)), b2 = c.claim(s(14));
  assert(b1 && !b2);
  assertEquals(c.process(b1!, s(14)).result, "deferred");
  c.actions[0].status = "executed"; c.actions[0].tg = 5; c.replies[0].status = "sent";
  c.messages.push({ role: "ai", text: c.actions[0].text, at: c.actions[0].at });
  const x1 = c.claim(s(30)), x2 = c.claim(s(30));
  assert(x1 && !x2);
  assertEquals(c.process(x1!, s(30)).batch, ["1", "2", "3"]);
  assertEquals(c.sendsPerReply(), [1, 1]);
});

Deno.test("code du worker : l'ordre des contrôles de processReply est celui de la simulation", async () => {
  const src = await Deno.readTextFile(new URL("./core.ts", import.meta.url));
  const body = src.slice(src.indexOf("export async function processReply"), src.indexOf("const debounce ="));
  const order = ["chat.ai_suspended", "wasTakenOver()", 'eq("status", "sending").neq("id", reply.id)', "deferWhileSending(", "uncertainSend(chat)", "pendingBatch(chat, uncertain)", "loadTurnState(a, chat, mode as \"auto\" | \"validation\", uncertain)"]
    .map((k) => body.indexOf(k));
  assert(order.every((i) => i >= 0), JSON.stringify(order));
  assertEquals([...order].sort((x, y) => x - y), order);
  // Le report remet la réponse en file sans la marquer traitée ni envoyée.
  assert(/update\(\{ status: "scheduled", due_at: deferTo \}\)\.eq\("id", reply\.id\)\.eq\("status", "generating"\)/.test(body));
});

Deno.test("régression : daté de la réponse de Telegram, le message de l'IA « avalerait » les messages arrivés pendant l'envoi", () => {
  const c = new Chat();
  c.contact("salut", s(0));
  const a = c.claim(s(5))!;
  c.process(a, s(5), "crash");
  c.contact("t'es où ?", s(6));
  a.status = "sent";
  c.messages.push({ role: "ai", text: "Réponse à : salut", at: s(9) }); // ancienne datation
  assertEquals(c.process(c.claim(s(20))!, s(20)).result, "skipped", "le message du contact serait perdu");
});

Deno.test("code du worker : le message de l'IA est daté du dernier contrôle des nouveaux messages", async () => {
  const src = await Deno.readTextFile(new URL("./core.ts", import.meta.url));
  assert(src.includes("answeredUpTo = Date.now();"));
  assert(/role: "ai", text, created_at: at \}/.test(src));
});

Deno.test("code de l'API : « arrivé selon le propriétaire » est daté de l'envoi, pas de la vérification", async () => {
  const src = await Deno.readTextFile(new URL("../api/index.ts", import.meta.url));
  const block = src.slice(src.indexOf('case "resolve_unconfirmed"'), src.indexOf('case "retry_failed"'));
  assert(block.includes("created_at: act?.created_at ?? now"));
  assert(block.includes('select("operation_id,detail,created_at")'));
});
