// Catégories « À relancer » / « À lire d'abord » du tableau de bord. Données anonymes, sans réseau.
import { assert, assertEquals } from "jsr:@std/assert@1";
// @ts-ignore module JavaScript du tableau de bord (sans types)
import { relanceCategory, SIGNALS } from "../../pages/relance_logic.js";

const NOW = Date.parse("2026-12-21T18:00:00Z");
const ago = (d: number) => new Date(NOW - d * 864e5).toISOString();
const chat = (o = {}) => ({ contact_status: "ACTIVE", last_message_at: ago(8), ...o });
const info = (o = {}) => ({ signals: new Set<string>(), lastIn: ago(8), lastOut: ago(8), offered: false, paid: false, ...o });
const group = (c = {}, x = {}) => relanceCategory(chat(c), info(x), NOW).group;
const hit = (k: string, t: string) => new RegExp((SIGNALS as Record<string, string>)[k], "i").test(t);

Deno.test("à relancer : silencieux, sans refus, offres reçues en premier", () => {
  assertEquals(relanceCategory(chat(), info(), NOW).priority, 3);
  assertEquals(relanceCategory(chat(), info({ offered: true }), NOW).priority, 1);
  assertEquals(relanceCategory(chat({ contact_status: "INTERESTED" }), info(), NOW).priority, 2);
  assertEquals(group({ ai_suspended: true, ai_suspended_source: "budget" }), "relancer");
});

Deno.test("jamais proposé : refus, arrêt, client, test, aucun message reçu", () => {
  for (const s of ["NOT_PAID", "OFFER_DECLINED", "COMMERCIAL_OPTOUT", "DO_NOT_CONTACT", "CUSTOMER"]) assertEquals(group({ contact_status: s }), null, s);
  for (const c of [{ do_not_contact: true }, { commercial_optout: true }, { ai_stopped: true }, { stars_test: true }, { ai_suspended: true, ai_suspended_source: "auto_refusal" }]) assertEquals(group(c), null);
  assertEquals(group({}, { signals: new Set(["refusal"]) }), null);
  assertEquals(group({}, { signals: new Set(["stop"]) }), null);
  assertEquals(group({}, { paid: true }), null);
  assertEquals(group({}, { lastIn: null }), null);
});

Deno.test("fragile ou possible mineur : à lire d'abord, même avec une offre ou un refus", () => {
  assertEquals(group({ handoff_open: true, handoff_reason: "Situation sensible : distress" }, { offered: true }), "lire");
  assertEquals(group({ contact_status: "NOT_PAID" }, { signals: new Set(["danger"]) }), "lire");
  assertEquals(group({}, { signals: new Set(["minor"]), offered: true }), "lire");
  assertEquals(group({ handoff_open: true, handoff_reason: "Paiement déclaré, non confirmé" }), "lire");
});

Deno.test("le contact sort de la liste dès qu'on lui écrit et n'y revient pas sans réponse", () => {
  assertEquals(group({ last_message_at: ago(0.01) }, { lastOut: ago(0.01) }), null);
  assertEquals(group({ last_message_at: ago(5) }, { lastOut: ago(5), lastIn: ago(12) }), null);
  assertEquals(group({ last_message_at: ago(4) }, { lastOut: ago(5), lastIn: ago(4) }), "relancer");
});

Deno.test("données indisponibles : personne n'est proposé", () => assertEquals(relanceCategory(chat(), null, NOW).group, null));

Deno.test("repérage par mots-clés", () => {
  for (const t of ["je paie pas", "Je payerais pas dsl", "je paierais jamais", "Je vais pas payer", "j'ai pas d'argent"]) assert(hit("refusal", t), t);
  for (const t of ["comment payer ?", "je veux payer", "je paye comment"]) assert(!hit("refusal", t), t);
  assert(hit("minor", "j'ai 16 ans")); assert(!hit("minor", "j'ai 26 ans")); assert(!hit("minor", "a minority"));
  assert(hit("stop", "arrête de m'écrire")); assert(hit("danger", "envie de mourir"));
});
