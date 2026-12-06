// Réservations IA : abandon, expiration, idempotence et concurrence. Base simulée en mémoire, aucun réseau.
// deno test functions/worker/reservation_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { RESERVATION_TTL_MS, reserveCall, settleReservation, type UsageStore } from "./reservation.ts";

type Row = { id: number; user_id: string; outcome: string; category: string | null; created: number };

/** ai_usage en mémoire, avec la sémantique utile de Postgres : ids croissants uniques, mises à jour conditionnelles atomiques.
 *  Chaque opération cède la main un temps pseudo-aléatoire (graine fixe) pour entrelacer les appels simultanés. */
class MemStore implements UsageStore {
  rows: Row[] = [];
  private nextId = 1;
  private seed: number;
  failInsert = false;
  failCount = false;
  constructor(public clock: { now: number }, seed = 7) { this.seed = seed; }
  private async tick() {
    this.seed = (this.seed * 1103515245 + 12345) % 2147483648;
    await new Promise((r) => setTimeout(r, this.seed % 3));
  }
  add(user_id: string, outcome: string, created: number, n = 1) {
    for (let i = 0; i < n; i++) this.rows.push({ id: this.nextId++, user_id, outcome, category: null, created });
  }
  async sweepExpired(userId: string, cutoff: string) {
    await this.tick();
    const c = Date.parse(cutoff);
    let n = 0;
    for (const r of this.rows) if (r.user_id === userId && r.outcome === "reserved" && r.created < c) { r.outcome = "released"; r.category = "expired"; n++; }
    return n;
  }
  async insertReserved(row: { user_id: string }) {
    await this.tick();
    if (this.failInsert) return null;
    const id = this.nextId++;
    this.rows.push({ id, user_id: row.user_id, outcome: "reserved", category: null, created: this.clock.now });
    return id;
  }
  async countForCap(userId: string, dayStart: string, liveSince: string, upTo?: number) {
    await this.tick();
    if (this.failCount) return null;
    const d = Date.parse(dayStart), l = Date.parse(liveSince);
    return this.rows.filter((r) => r.user_id === userId && r.created >= d && (upTo === undefined || r.id <= upTo) &&
      (r.outcome === "ok" || (r.outcome === "reserved" && r.created >= l))).length;
  }
  async settleIfReserved(id: number, outcome: "released" | "refused", category: string) {
    await this.tick();
    const r = this.rows.find((x) => x.id === id);
    if (r && r.outcome === "reserved") { r.outcome = outcome; r.category = category; }
  }
  /** logUsage : la réservation devient la ligne de l'appel, quel que soit son état (le coût a réellement été engagé). */
  async logOk(id: number) { await this.tick(); const r = this.rows.find((x) => x.id === id)!; r.outcome = "ok"; r.category = null; }
  by(outcome: string, category?: string) { return this.rows.filter((r) => r.outcome === outcome && (category === undefined || r.category === category)).length; }
  /** Appels comptés au plafond à l'instant `now` : ok + réservations vivantes. */
  capLoad(now: number) { return this.rows.filter((r) => r.outcome === "ok" || (r.outcome === "reserved" && r.created >= now - RESERVATION_TTL_MS)).length; }
}

const U = "user-a";
const NOON = Date.UTC(2026, 11, 6, 12);
const MAX = 1500;
const reserve = (s: MemStore, clock: { now: number }, chatId = 1) =>
  reserveCall(s, { userId: U, chatId, replyId: chatId, provider: "notrack", maxCalls: MAX, now: clock.now });

Deno.test("concurrence : 1 495 appels + 20 simultanés → exactement 5 acceptés, plafond 1 500 tenu", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  s.add(U, "ok", NOON - 3600_000, 1495);
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => reserve(s, clock, i)));
  assertEquals(res.filter((r) => r.ok).length, 5);
  assertEquals(s.by("refused", "daily_cap"), 15);
  assertEquals(s.capLoad(clock.now), MAX);
});

Deno.test("réservations abandonnées (> 10 min) : ne bloquent plus le plafond et sont libérées une seule fois", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  s.add(U, "ok", NOON - 3600_000, 1490);
  s.add(U, "reserved", NOON - RESERVATION_TTL_MS - 60_000, 10); // workers interrompus il y a 11 min
  const res = await Promise.all(Array.from({ length: 12 }, (_, i) => reserve(s, clock, i)));
  assertEquals(res.filter((r) => r.ok).length, 10, "les 10 places des réservations mortes sont rendues");
  assertEquals(s.by("released", "expired"), 10, "chaque réservation morte libérée exactement une fois malgré 12 balayages simultanés");
  assertEquals(s.capLoad(clock.now), MAX);
});

Deno.test("réservation récente (appel en cours) : toujours comptée, jamais libérée par le balayage", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  s.add(U, "ok", NOON - 3600_000, 1499);
  s.add(U, "reserved", NOON - 2 * 60_000); // appel lancé il y a 2 min
  const r = await reserve(s, clock);
  assert(!r.ok, "1 499 + 1 en cours = plafond atteint");
  assertEquals(s.by("reserved"), 1);
  assertEquals(s.by("released", "expired"), 0);
});

Deno.test("idempotence : balayages répétés et règlements répétés ne changent rien de plus", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  s.add(U, "reserved", NOON - RESERVATION_TTL_MS - 1, 3);
  s.add(U, "reserved", NOON - 1000, 1);
  const cutoff = new Date(NOON - RESERVATION_TTL_MS).toISOString();
  const counts = await Promise.all(Array.from({ length: 5 }, () => s.sweepExpired(U, cutoff)));
  assertEquals(counts.reduce((x, y) => x + y, 0), 3);
  assertEquals(s.by("reserved"), 1);
  const live = s.rows.find((r) => r.outcome === "reserved")!.id;
  await Promise.all([settleReservation(s, live, true), settleReservation(s, live, false), settleReservation(s, live, true)]);
  assertEquals(s.rows.filter((r) => r.id === live && r.outcome === "released").length, 1);
});

Deno.test("fin d'appel : ok conservé, échec → call_failed, rien demandé au fournisseur → no_call", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  const [a, b, c] = await Promise.all([reserve(s, clock, 1), reserve(s, clock, 2), reserve(s, clock, 3)]);
  await s.logOk(a.usageId!);
  await settleReservation(s, a.usageId, false); // finally après succès : ne touche pas la ligne « ok »
  await settleReservation(s, b.usageId, true);
  await settleReservation(s, c.usageId, false); // generateReply a renvoyé null avant l'appel (cas réel du 6 décembre)
  assertEquals(s.rows.map((r) => [r.outcome, r.category]), [["ok", null], ["released", "call_failed"], ["released", "no_call"]]);
  await settleReservation(s, null, true); // sans réservation : aucun effet
});

Deno.test("appel terminé après expiration : le coût réel est quand même compté", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  const r = await reserve(s, clock);
  clock.now += RESERVATION_TTL_MS + 1;
  await reserve(s, clock, 2); // balaie la première
  assertEquals(s.rows[0].category, "expired");
  await s.logOk(r.usageId!);
  assertEquals(s.rows[0].outcome, "ok");
});

Deno.test("refus au plafond : le règlement final ne transforme pas un refus en libération", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  s.add(U, "ok", NOON - 1000, MAX);
  const r = await reserve(s, clock);
  assert(!r.ok && !r.retry && r.usageId === null);
  const refusedId = s.rows.find((x) => x.outcome === "refused")!.id;
  await settleReservation(s, refusedId, true);
  assertEquals(s.by("refused", "daily_cap"), 1);
});

Deno.test("télémétrie en panne : insertion impossible → marge de 10 % ; comptage impossible → réservation libérée et réessai", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  s.add(U, "ok", NOON - 1000, 1000);
  s.failInsert = true;
  assert((await reserve(s, clock)).ok, "1 000 < 1 350 : autorisé");
  s.add(U, "ok", NOON - 1000, 400);
  const late = await reserve(s, clock);
  assert(!late.ok && late.retry, "1 400 ≥ 1 350 : différé");
  s.failInsert = false; s.failCount = true;
  const r = await reserve(s, clock);
  assert(!r.ok && r.retry);
  assertEquals(s.by("released", "count_failed"), 1);
});

Deno.test("journée UTC : les appels de la veille ne comptent pas, ni les réservations d'un autre compte", async () => {
  const clock = { now: NOON }, s = new MemStore(clock);
  s.add(U, "ok", Date.UTC(2026, 11, 5, 23, 59), MAX);
  s.add("user-b", "reserved", NOON - 1000, MAX);
  assert((await reserve(s, clock)).ok);
  assertEquals(s.rows.filter((r) => r.user_id === "user-b" && r.outcome === "reserved").length, MAX, "le balayage ne touche que le compte appelant");
});

Deno.test("charge simulée : vagues simultanées avec succès, échecs, réponses vides et workers tués → plafond jamais dépassé, aucune réservation orpheline", async () => {
  const clock = { now: Date.UTC(2026, 11, 6, 0, 5) }, s = new MemStore(clock, 42);
  let rnd = 99;
  const next = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
  let allowed = 0;
  for (let wave = 0; wave < 90; wave++) {
    const results = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
      const r = await reserve(s, clock, wave * 100 + i);
      if (!r.ok) return r;
      const fate = next();
      if (fate < 0.80) await s.logOk(r.usageId!);                 // appel réussi
      else if (fate < 0.88) await settleReservation(s, r.usageId, true);   // fournisseur en erreur
      else if (fate < 0.95) await settleReservation(s, r.usageId, false);  // rien à répondre
      // sinon : worker tué (dépassement CPU), la réservation reste en l'état
      return r;
    }));
    allowed += results.filter((r) => r.ok).length;
    assert(s.capLoad(clock.now) <= MAX, `vague ${wave} : ${s.capLoad(clock.now)} > ${MAX}`);
    clock.now += 60_000;
  }
  assertEquals(s.by("ok") <= MAX, true);
  assert(allowed > MAX, "les places libérées (échecs, réponses vides, abandons) ont été réutilisées");
  clock.now += RESERVATION_TTL_MS + 1;
  await reserve(s, clock, 999_999);
  assertEquals(s.rows.filter((r) => r.outcome === "reserved" && r.created < clock.now - RESERVATION_TTL_MS).length, 0, "aucune réservation abandonnée après balayage");
});
