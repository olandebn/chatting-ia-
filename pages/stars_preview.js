// Aperçu flouté d'une offre Telegram Stars, fabriqué ici (canvas du navigateur, aucune bibliothèque).
// Chaque photo est réduite à une dizaine de pixels de large puis agrandie et floutée : le détail de l'original est
// détruit, pas seulement caché. Seule cette image est envoyée au serveur, qui la contrôle à nouveau
// (JPEG, 640 px maximum, poids très faible) avant de l'utiliser. L'original n'est jamais montré avant paiement.
import { api } from "../core.js";
import { esc } from "../ui.js";
import { offerCaptionText, previewLayout } from "./stars_manual_logic.js";

async function loadBitmap(url) {
  const r = await fetch(url, { mode: "cors", credentials: "omit" });
  if (!r.ok) throw new Error("Photo illisible");
  return await createImageBitmap(await r.blob());
}

/** Dessine `src` en mode « couvrir » dans un rectangle de w×h pixels. */
function cover(ctx, src, x, y, w, h) {
  const s = Math.max(w / src.width, h / src.height);
  const sw = w / s, sh = h / s;
  ctx.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, x, y, w, h);
}

/** JPEG (base64, sans préfixe) de l'aperçu flouté de ces photos (4 premières pour un pack). */
export async function makeBlurredPreview(urls) {
  const bitmaps = await Promise.all(urls.slice(0, 4).map(loadBitmap));
  const L = previewLayout(urls.length, bitmaps[0].width / bitmaps[0].height);
  const out = document.createElement("canvas"); out.width = L.W; out.height = L.H;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, L.W, L.H);
  L.tiles.forEach((t, i) => {
    const bmp = bitmaps[i % bitmaps.length];
    // 1. Réduction extrême : quelques pixels seulement (irréversible).
    const tiny = document.createElement("canvas");
    tiny.width = L.cell; tiny.height = Math.max(1, Math.round(L.cell * t.h / t.w));
    const tc = tiny.getContext("2d"); tc.imageSmoothingQuality = "high";
    cover(tc, bmp, 0, 0, tiny.width, tiny.height);
    // 2. Agrandissement lissé + flou, légèrement débordant pour éviter des bords clairs.
    ctx.save(); ctx.beginPath(); ctx.rect(t.x, t.y, t.w, t.h); ctx.clip();
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high"; ctx.filter = "blur(14px)";
    ctx.drawImage(tiny, t.x - 24, t.y - 24, t.w + 48, t.h + 48);
    ctx.restore();
  });
  bitmaps.forEach((b) => b.close?.());
  // 3. Voile et cadenas : l'image se lit comme un contenu verrouillé.
  ctx.filter = "none";
  ctx.fillStyle = "rgba(0,0,0,.18)"; ctx.fillRect(0, 0, L.W, L.H);
  const cx = L.W / 2, cy = L.H / 2;
  ctx.fillStyle = "rgba(255,255,255,.88)"; ctx.beginPath(); ctx.arc(cx, cy, 38, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#1f1f2e"; ctx.font = "34px system-ui, 'Apple Color Emoji', 'Segoe UI Emoji', sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("🔒", cx, cy + 2);
  for (const quality of [0.6, 0.45, 0.32]) {
    const b64 = out.toDataURL("image/jpeg", quality).split(",")[1];
    if (b64.length * 0.75 < 22_000) return b64;
  }
  throw new Error("Aperçu trop lourd");
}

/**
 * Aperçu prêt pour ces photos : réutilisé s'il existe, sinon fabriqué puis contrôlé et enregistré par le serveur.
 * Renvoie une URL temporaire de l'aperçu (jamais celle de l'original).
 */
export async function ensureStarsPreview(mediaIds, urlById, { force = false } = {}) {
  const ids = [...new Set(mediaIds.map(Number))];
  if (!force) {
    const st = await api("stars_preview_status", { media_ids: ids });
    if (st.exists) return st.url;
  }
  const urls = ids.map((id) => urlById.get(id)).filter(Boolean);
  if (urls.length !== ids.length) throw new Error("Photo introuvable dans la bibliothèque");
  await api("stars_preview_save", { media_ids: ids, jpeg: await makeBlurredPreview(urls) });
  const st = await api("stars_preview_status", { media_ids: ids });
  if (!st.exists) throw new Error("Aperçu non enregistré");
  return st.url;
}

/** Rendu « ce que verra le contact » dans Telegram : image floutée, légende courte, bouton Débloquer. */
export function telegramPreviewMock(previewUrl, count, price) {
  const caption = offerCaptionText(count, price);
  return `<div class="tgm" aria-label="Aperçu du message Telegram">
    <div class="tgm-bubble">
      ${previewUrl ? `<img class="tgm-img" src="${esc(previewUrl)}" alt="Aperçu flouté">` : `<div class="tgm-noimg">Aperçu indisponible : message sans image</div>`}
      <div class="tgm-cap">${esc(caption).replace("\n", "<br>")}</div>
    </div>
    <div class="tgm-btn">🔓 Débloquer · ${esc(String(price))} ⭐</div>
  </div>`;
}
