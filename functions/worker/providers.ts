// Relais IA V4 — appel du fournisseur IA avec secours contrôlé (pur, injectable, testable).
// - Le secours n'est utilisé que pour une panne du fournisseur principal (crédit, clé, délai, erreur serveur),
//   jamais pour contourner un refus de contenu ni une simple limite de débit.
// - Un seul essai de secours par réponse, et un plafond quotidien (backupAllowed) : pas d'explosion des coûts.
// - La génération a lieu AVANT tout envoi : un échec ou un secours ne peut pas produire de doublon côté contact.
import { type AiFailure, classifyAiError } from "./v4.ts";

export type Provider = { name: string; call: () => Promise<string | null> };
export class ProviderUnavailable extends Error {
  // skipped : aucun appel n'a été fait (disjoncteur ouvert ou budget atteint) ; until : prochaine tentative utile.
  constructor(public category: AiFailure, public detail: string, public tried: string[], public skipped: "circuit" | "budget" | "telemetry" | null = null, public until: string | null = null) {
    super(detail);
    this.name = "ProviderUnavailable";
  }
}
export const FALLBACK_ON: AiFailure[] = ["no_credit", "auth", "timeout", "provider_error"];

export async function generateWithFallback(
  primary: Provider,
  backup: Provider | null,
  opts: { backupAllowed: () => Promise<boolean>; onFailure?: (provider: string, category: AiFailure, message: string) => unknown },
): Promise<{ text: string | null; provider: string; usedFallback: boolean }> {
  try {
    return { text: await primary.call(), provider: primary.name, usedFallback: false };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    const cat = classifyAiError(msg);
    await opts.onFailure?.(primary.name, cat, msg);
    if (!backup || backup.name === primary.name || !FALLBACK_ON.includes(cat) || !(await opts.backupAllowed())) {
      throw new ProviderUnavailable(cat, msg, [primary.name]);
    }
    try {
      return { text: await backup.call(), provider: backup.name, usedFallback: true };
    } catch (e2) {
      const msg2 = String((e2 as Error)?.message ?? e2);
      const cat2 = classifyAiError(msg2);
      await opts.onFailure?.(backup.name, cat2, msg2);
      // La catégorie retenue est celle du principal (c'est elle qui déclenche l'alerte de panne).
      throw new ProviderUnavailable(cat, `${msg} | secours ${backup.name} : ${msg2}`, [primary.name, backup.name]);
    }
  }
}
