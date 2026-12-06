// Frontière de mot partagée par les expressions de compréhension (understand, v4, actions, truth, commercial).
//
// Pourquoi pas \b : en JavaScript, \b ne connaît que [A-Za-z0-9_] ; « déjà » ou « reçu » y seraient coupés au milieu.
// Pourquoi pas \p{L}\p{N} : c'était la version V5/V6, exacte mais très coûteuse à compiler pour V8 avec les drapeaux « iu »
// (≈ 20 ms par expression, ≈ 2 s au premier message traité par une instance neuve du worker, au-delà du budget CPU
// de la fonction : « CPU Time exceeded », réponse interrompue puis reprise 5 min plus tard).
//
// Classe explicite : chiffres, latin (accents, ligatures, latin étendu et vietnamien), grec, cyrillique, arabe.
// Seulement des lettres et des chiffres (pas les signes diacritiques combinants ni les symboles de ces blocs) :
// pour ces écritures, le résultat est identique à \p{L}\p{N}.
// Plages générées à partir de \p{L}\p{N} sur ces blocs (vérifiées caractère par caractère dans wordboundary_test.ts).
const LATIN = String.raw`0-9A-Za-zª²³µ¹º¼-¾À-ÖØ-öø-ɏḀ-ỿ`;
const GREEK = String.raw`Ͱ-ʹͶͷͺ-ͽͿΆΈ-ΊΌΎ-ΡΣ-ϵϷ-Ͽ`;
const CYRILLIC = String.raw`Ѐ-ҁҊ-ԯ`;
const ARABIC = String.raw`ؠ-ي٠-٩ٮٯٱ-ۓەۥۦۮ-ۼۿ`;
export const WORD_CHARS = LATIN + GREEK + CYRILLIC + ARABIC;

/** Début ou fin de mot : remplace \b dans les expressions compilées avec le drapeau « u ». */
export const UB = `(?:(?<![${WORD_CHARS}])(?=[${WORD_CHARS}])|(?<=[${WORD_CHARS}])(?![${WORD_CHARS}]))`;

/** Recompile une expression écrite avec \b en remplaçant chaque \b par la frontière de mot ci-dessus. */
export function withWordBoundary(r: RegExp, flags = "iu"): RegExp {
  return new RegExp(r.source.replaceAll(String.raw`\b`, UB), flags);
}
