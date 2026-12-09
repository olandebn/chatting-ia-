// Photo gratuite dont le fichier a disparu du stockage (incident du 8 déc.) : plus jamais proposée, sans rien modifier.
// deno test --allow-read functions/worker/media_availability_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { availableMedia, missingIds, offerDeliverable } from "./media_availability.ts";

Deno.test("fichier manquant : le média sort du catalogue proposé, les autres restent", () => {
  const items = [{ id: 1, ref: "u/a.jpg" }, { id: 4, ref: "u/b.jpg" }];
  assertEquals(availableMedia(items, new Set([1])).map((i) => i.id), [4]);
  assertEquals(availableMedia(items, new Set()).length, 2);
});

Deno.test("lecture du stockage impossible : comportement inchangé (aucun média retiré à tort)", () => {
  assertEquals(missingIds(null, { message: "function does not exist" }), null);
  assertEquals(availableMedia([{ id: 1 }], null).length, 1);
});

Deno.test("format de la réponse RPC (nombres ou objets) correctement lu", () => {
  assertEquals([...missingIds([1, 7], null)!], [1, 7]);
  assertEquals([...missingIds([{ media_storage_missing: 3 }], null)!], [3]);
});

Deno.test("offre Stars dont un fichier manque : non présentée (la livraison échouerait après paiement)", () => {
  assertEquals(offerDeliverable({ media: [{ id: 2 }, { id: 7 }] }, new Set([7])), false);
  assertEquals(offerDeliverable({ media: [{ id: 2 }] }, new Set([7])), true);
  assertEquals(offerDeliverable({ media: [{ id: 2 }] }, null), true);
});

Deno.test("câblage : le worker filtre photos gratuites et offres Stars ; la migration ne touche à aucune donnée", () => {
  const core = Deno.readTextFileSync(new URL("./core.ts", import.meta.url));
  assert(/availableMedia\(\(items \?\? \[\]\)/.test(core), "catalogue gratuit non filtré");
  assert(/offerDeliverable\(/.test(core), "offres Stars non filtrées");
  const sql = Deno.readTextFileSync(new URL("../../supabase/migrations/20261219090000_media_storage_missing.sql", import.meta.url));
  assert(!/\b(update|delete|insert|drop table|truncate)\b/i.test(sql.replace(/--.*$/gm, "")), "la migration modifie des données");
  assert(/revoke all on function public\.media_storage_missing\(uuid\) from public, anon, authenticated/i.test(sql));
  assert(/security definer set search_path = ''/i.test(sql));
});
