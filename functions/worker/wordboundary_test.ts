// Frontière de mot : même comportement que l'ancienne version \p{L}\p{N}, compilation beaucoup moins coûteuse,
// et garde-fou contre sa réintroduction (cause des « CPU Time exceeded » du worker V5/V6). Données synthétiques.
// deno test --allow-read functions/worker/wordboundary_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { UB, withWordBoundary, WORD_CHARS } from "./wordboundary.ts";
import { normalizeFr } from "./understand.ts";

const OLD_UB = String.raw`(?:(?<![\p{L}\p{N}])(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}])(?![\p{L}\p{N}]))`;
const oldRe = (r: RegExp, flags = "iu") => new RegExp(r.source.replaceAll(String.raw`\b`, OLD_UB), flags);

const PATTERNS = [/\bphoto\b/, /\breçu\b/, /\bdéjà\b/, /\bça\b/, /\bfotos?\b|\btofs?\b/, /\bj'ai\b/, /\b1[0-7] ?ans\b/, /\bœuvre\b/, /\bфото\b/, /\bصورة\b/];
const SAMPLES = [
  "photo", "une photo stp", "photographie", "téléphoto", "photo!", "(photo)", "photo😘", "😘photo", "12photo", "photo12", "photo_",
  "déjà reçu", "apreçu", "reçue", "çà et là", "ça va", "j'ai reçu", "jai", "œuvre", "chef-d'œuvre", "j'ai 16 ans", "j'ai 16ans", "116 ans",
  "Привет фото", "фотография", "фото!", "ارسل صورة", "صورةً", "Γεια φωτο", "naïve", "Ñandú foto", "Đà Nẵng photo", "fotos tofs", "TOFS",
];

Deno.test("frontière de mot : résultat identique à l'ancienne version \\p{L}\\p{N} (latin, accents, cyrillique, arabe, chiffres, emojis)", () => {
  for (const p of PATTERNS) for (const s of SAMPLES) {
    assertEquals(withWordBoundary(p).test(s), oldRe(p).test(s), `${p.source} sur « ${s} »`);
    assertEquals(s.replace(withWordBoundary(p, "giu"), "#"), s.replace(oldRe(p, "giu"), "#"), `remplacement ${p.source} sur « ${s} »`);
  }
});

Deno.test("classe de caractères : identique à \\p{L}\\p{N} pour chaque caractère latin, grec, cyrillique, arabe et vietnamien", () => {
  const mine = new RegExp(`^[${WORD_CHARS}]$`, "u"), ref = /^[\p{L}\p{N}]$/u;
  const diffs: string[] = [];
  // Blocs couverts : latin (+ étendu, vietnamien), grec, cyrillique (+ supplément), arabe.
  for (const [a, b] of [[0x0000, 0x024F], [0x0370, 0x052F], [0x0600, 0x06FF], [0x1E00, 0x1EFF]]) {
    for (let cp = a; cp <= b; cp++) {
      const ch = String.fromCodePoint(cp);
      if (mine.test(ch) !== ref.test(ch)) diffs.push(cp.toString(16));
    }
  }
  assertEquals(diffs, []);
});

Deno.test("frontière de mot : les mots accentués ne sont jamais coupés (contrairement à \\b)", () => {
  assert(withWordBoundary(/\breçu\b/).test("j'ai bien reçu"));
  assert(!withWordBoundary(/\bpho\b/).test("photo"));
  assert(!withWordBoundary(/\bdéj\b/).test("déjà"));
  assert(/\bd\b/.test("déjà"), "rappel : avec \\b natif, « é » compte comme une fin de mot");
});

Deno.test("normalizeFr : formes SMS toujours comprises", () => {
  assertEquals(normalizeFr("tu peu menvoyé une foto stp"), "tu peux m'envoyer une photo s'il te plaît");
  assertEquals(normalizeFr("c koi ton prix"), "c'est quoi ton prix");
  assertEquals(normalizeFr("RANVOI"), "renvoie");
});

Deno.test("coût de compilation : la nouvelle frontière est au moins 3 fois moins chère que \\p{L}\\p{N}", () => {
  // Sources uniques (suffixe aléatoire) : V8 met en cache les expressions déjà compilées.
  const salt = () => Math.random().toString(36).slice(2, 8);
  const bench = (ub: string) => {
    const s = performance.now();
    for (let i = 0; i < 6; i++) {
      const src = String.raw`\bfotos?\b|\bphotau?s?\b|\bphots?\b|\bfoto\b|\btofs?\b|\bx${salt()}\b`;
      new RegExp(src.replaceAll(String.raw`\b`, ub), "giu").test(" une foto stp ");
    }
    return performance.now() - s;
  };
  bench(UB); // échauffement
  const fresh = bench(UB), old = bench(OLD_UB);
  assert(fresh * 3 < old, `nouvelle ${fresh.toFixed(1)} ms, ancienne ${old.toFixed(1)} ms`);
});

Deno.test("garde-fou : aucune frontière \\p{L}\\p{N} réintroduite dans le code du worker", async () => {
  const dir = new URL(".", import.meta.url);
  for await (const e of Deno.readDir(dir)) {
    if (!e.isFile || !e.name.endsWith(".ts") || e.name.endsWith("_test.ts")) continue;
    const src = await Deno.readTextFile(new URL(e.name, dir));
    assert(!src.includes(String.raw`(?<![\p{L}\p{N}])`), `${e.name} : utiliser UB de wordboundary.ts`);
  }
});
