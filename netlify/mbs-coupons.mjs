// netlify/mbs-coupons.mjs
// Codes de reduction a usage unique pour les reservations Mybabyshoot.
// Chaque code vaut -100 euros sur le TOTAL de la seance (l'acompte est
// ensuite recalcule sur le total remise deduite). Un code utilise ne peut
// plus jamais servir.
//
// Stockage (store Blobs "mbs-coupons") :
//   c-<CODE>    -> { code, batchId, amount, expiresAt, usedAt, sessionId, reservedUntil, disabled }
//   batch-<ID>  -> { id, nom, amount, expiresAt, createdAt, disabled, codes:[], used:[] }
//   batches     -> [ { id, nom, count, amount, expiresAt, createdAt, disabled } ]
import { getStore } from "@netlify/blobs";

export const COUPON_STORE  = "mbs-coupons";
export const COUPON_AMOUNT = 100;   // remise fixe en euros
export const MIN_TOTAL     = 190;   // total plancher apres remise (acompte + reste)

export function couponStore() {
  return getStore({ name: COUPON_STORE, consistency: "strong" });
}

// Alphabet sans caracteres ambigus (pas de O/0, I/1, L)
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function makeCode(len = 8) {
  const arr = new Uint32Array(len);
  globalThis.crypto.getRandomValues(arr);
  let s = "";
  for (let i = 0; i < len; i++) s += ALPHABET[arr[i] % ALPHABET.length];
  return s;
}

// "mbs 1a2b-3c4d " -> "MBS1A2B3C4D" : on ignore tirets, espaces et la casse
export function normalizeCode(raw) {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
}

// "ABCD1234" -> "ABCD-1234" (uniquement pour l'affichage)
export function prettyCode(code) {
  return String(code || "").replace(/(.{4})(?=.)/g, "$1-");
}

/* Verifie un code. Retourne { ok, reason, code, coupon }. */
export async function checkCoupon(store, rawCode, now = Date.now()) {
  const code = normalizeCode(rawCode);
  if (!code) return { ok: false, reason: "vide" };
  let c = null;
  try { c = await store.get("c-" + code, { type: "json" }); } catch (e) {}
  if (!c)                                    return { ok: false, reason: "inconnu" };
  if (c.disabled)                            return { ok: false, reason: "desactive" };
  if (c.usedAt)                              return { ok: false, reason: "deja_utilise" };
  if (c.expiresAt && now > c.expiresAt)      return { ok: false, reason: "expire" };
  if (c.reservedUntil && now < c.reservedUntil) return { ok: false, reason: "en_cours" };
  return { ok: true, code, coupon: c };
}

/* Message clair pour le visiteur. */
export function reasonLabel(reason) {
  switch (reason) {
    case "vide":         return "Entrez un code.";
    case "inconnu":      return "Ce code n'existe pas.";
    case "desactive":    return "Ce code n'est plus valable.";
    case "deja_utilise": return "Ce code a déjà été utilisé.";
    case "expire":       return "Ce code a expiré.";
    case "en_cours":     return "Ce code est en cours d'utilisation. Réessayez dans quelques minutes.";
    default:             return "Ce code n'est pas valable.";
  }
}

/* Remise reellement applicable sur un total.
   Code promo classique : jamais en dessous du plancher (il reste toujours a payer).
   Bon cadeau : la personne a deja paye, le bon peut couvrir la totalite. */
export function discountFor(total, amount = COUPON_AMOUNT, kind = "promo") {
  if (kind === "cadeau") return Math.max(0, Math.min(amount, total));
  return Math.max(0, Math.min(amount, total - MIN_TOTAL));
}

/* ---------- Liens de reservation a prix convenu ----------
   Matt fait parfois un geste : il fixe lui-meme le montant final et
   l'acompte, puis envoie un lien (reserver.html?c=CODE). Le prix est lu
   dans le code, cote serveur, JAMAIS dans le navigateur ni dans l'adresse :
   un lien qui porterait son prix se modifierait en deux secondes.
   Dix caracteres : le code circule par SMS, il ne se dicte pas, et il doit
   rester impossible a deviner. Usage unique, comme tous les codes.
   amount: 0 : si quelqu'un le tape comme code promo sur la page normale,
   il ne vaut rien (mbs-coupon et mbs-checkout le reconnaissent a part). */
export const SURMESURE_VALIDITE_JOURS = 60;
export async function createSurMesureCoupon(store, { seance, gamme, gammes, total, acompte, plein, beneficiaire, jumeaux = false, grille = "", now = Date.now() }) {
  let code = "";
  for (let i = 0; i < 8; i++) {
    const essai = makeCode(10);
    const deja = await store.get("c-" + essai, { type: "json" }).catch(() => null);
    if (!deja) { code = essai; break; }
  }
  if (!code) return null;
  const coupon = {
    code, kind: "surmesure", amount: 0,
    seance, gamme: gamme || "", gammes: gammes || null,
    total, acompte, plein, beneficiaire: beneficiaire || "",
    /* des jumeaux, deja comptes dans le prix convenu (25/12/2026) : la page ne pose plus la question */
    jumeaux: !!jumeaux,
    /* la grille de prix du jour (GRILLE_2027, mbs-lib) : la facture se refait avec elle */
    grille: String(grille || ""),
    expiresAt: now + SURMESURE_VALIDITE_JOURS * 86400000, createdAt: now,
    usedAt: 0, sessionId: "", reservedUntil: 0, disabled: false
  };
  await store.setJSON("c-" + code, coupon);
  try {
    const idx = (await store.get("surmesures", { type: "json" })) || [];
    idx.unshift({ code, seance, gamme: coupon.gamme, gammes: coupon.gammes, total, acompte, plein,
                  beneficiaire: coupon.beneficiaire, createdAt: now, expiresAt: coupon.expiresAt });
    await store.setJSON("surmesures", idx.slice(0, 500));
  } catch (e) {}
  return coupon;
}

/* ---------- Codes de reservation ----------
   Pour la SECONDE seance d'un pack grossesse + naissance, deja reglee.
   Meme stockage et meme cycle de vie que les bons cadeaux (code unique,
   usage unique, reservation pendant le paiement, consommation a la
   confirmation), mais sans montant : il n'y a rien a prelever, et rien a
   compter en recette.

   Validite plus courte qu'un bon cadeau : la seance naissance se place
   dans les semaines qui suivent, pas dans dix-huit mois. */
export const RESA_VALIDITE_MOIS = 12;

export async function createResaCoupon(store, { beneficiaire, seance, formule, note, now = Date.now() }) {
  /* Six caracteres comme les bons cadeaux : Matt les dicte au telephone. */
  let code = "";
  for (let i = 0; i < 8; i++) {
    const essai = makeCode(6);
    const deja = await store.get("c-" + essai, { type: "json" }).catch(() => null);
    if (!deja) { code = essai; break; }
  }
  if (!code) return null;

  const exp = new Date(now);
  exp.setMonth(exp.getMonth() + RESA_VALIDITE_MOIS);
  const coupon = {
    code, kind: "reservation", amount: 0,
    formule: formule || "", seance: seance || "naissance",
    beneficiaire: beneficiaire || "", note: note || "",
    expiresAt: exp.getTime(), createdAt: now,
    usedAt: 0, sessionId: "", reservedUntil: 0, disabled: false
  };
  await store.setJSON("c-" + code, coupon);

  try {
    const idx = (await store.get("resas", { type: "json" })) || [];
    idx.unshift({ code, seance: coupon.seance, formule: coupon.formule,
                  beneficiaire: coupon.beneficiaire, note: coupon.note,
                  createdAt: now, expiresAt: coupon.expiresAt });
    await store.setJSON("resas", idx.slice(0, 500));
  } catch (e) {}

  return coupon;
}

/* ---------- Bons cadeaux ----------
   Meme stockage que les codes promo, avec kind:"cadeau" et le montant reellement
   paye par l'acheteur. Index dedie "gifts" pour le suivi cote CRM. */
export const GIFT_VALIDITE_MOIS = 18;

/* Les offres achetables en bon cadeau : exactement les formules du site,
   puisque l'acheteur choisit sa formule dans le configurateur avant de
   cliquer sur "Offrir un bon cadeau". Le prix vient TOUJOURS d'ici, jamais
   du navigateur. Doit rester identique a OFFRES_CADEAU de js/bon.js.
   LES PRIX ECRITS ICI SONT CEUX D'AVANT LE 27/12/2026. Le prix reellement
   demande est calcule par prixBon (mbs-lib.mjs) : il depend du jour et du
   type de seance (une naissance est plus chere depuis la grille 2027). */
export const GIFT_OFFRES = [
  /* Le Mini-shoot (30/11/2026) : la premiere formule, SANS les photos brutes.
     Il remplace l'Essentielle, qui reste valide ("ancien") pour les bons deja
     vendus : ceux-la gardent leur nom et leurs photos brutes. Voir TARIFS
     dans mbs-lib.mjs. */
  { id: "minishoot",     nom: "Mini-shoot",    prix: 290, duo: false },
  { id: "confort",       nom: "Confort",       prix: 390, duo: false },
  { id: "prestige",      nom: "Prestige",      prix: 490, duo: false },
  { id: "essentielle",   nom: "Essentielle",   prix: 290, duo: false, ancien: true },
  /* Le mini-shoot special Noel (02/11/2026) : il ne s'achete que pendant
     l'offre (mbs-gift le verifie), mais le bon vaut 18 mois, en semaine sur
     les creneaux habituels (choix de Matt). Retire le 13/11/2026 ; "ancien"
     depuis le 30/11/2026, pour que la liste du CRM ne montre pas deux
     « Mini-shoot » a Matt. */
  { id: "mini",          nom: "Mini-shoot spécial Noël", prix: 97, duo: false, noel: true, ancien: true },
  /* Les trois anciens packs a formule unique. Plus vendus, mais des bons
     les portent encore : "ancien" les garde valides et hors affichage. */
  { id: "duo-essentiel", nom: "Duo Essentiel", prix: 590, duo: true, ancien: true },
  { id: "duo-confort",   nom: "Duo Confort",   prix: 690, duo: true, ancien: true },
  { id: "duo-prestige",  nom: "Duo Prestige",  prix: 890, duo: true, ancien: true }
];

/* Les neuf paires du pack 2 seances : une formule par seance, la grossesse
   d'abord. Engendrees plutot qu'ecrites a la main, pour que la regle de
   prix (-15 %, arrondi a la dizaine inferieure) ne figure qu'une fois.
   La liste reste FERMEE : seuls ces identifiants sont acceptes. */
/* 30/11/2026 : les paires vendues passent par le Mini-shoot ; celles qui
   portent l'ancienne Essentielle restent valides ("ancien"), pour les bons
   deja vendus et les pages encore ouvertes. Un pack ne melange jamais les
   deux : ces paires-la n'ont jamais existe. */
["minishoot", "essentielle", "confort", "prestige"].forEach(function (a) {
  ["minishoot", "essentielle", "confort", "prestige"].forEach(function (b) {
    const melange = [a, b].includes("minishoot") && [a, b].includes("essentielle");
    if (melange) return;
    const px = (id) => GIFT_OFFRES.find((o) => o.id === id).prix;
    const nm = (id) => GIFT_OFFRES.find((o) => o.id === id).nom;
    const plein = px(a) + px(b);
    GIFT_OFFRES.push({
      id: "duo-" + a + "-" + b, duo: true,
      nom: "Pack 2 séances . " + (a === b ? nm(a) : nm(a) + " puis " + nm(b)),
      prix: Math.floor(Math.round(plein * 0.875) / 10) * 10,
      ...([a, b].includes("essentielle") ? { ancien: true } : {})
    });
  });
});


export function offreCadeau(id) {
  return GIFT_OFFRES.find(o => o.id === String(id || "")) || null;
}

/* Un bon cadeau s'affiche tel quel : 6 caracteres, sans prefixe ni tiret.
   (Les bons de la toute premiere version commencaient par CADEAU : ils
   restent valables, on les affiche simplement sans decoupage.) */
export function prettyGift(code) {
  return String(code || "");
}

/* Habillages proposes a l'achat. Doit rester identique a STYLES dans
   js/bon.js du site : un style inconnu retomberait sur le premier, et
   l'acheteuse recevrait un bon qui ne ressemble pas a son choix. */
export const STYLES_BON = [
  "creme", "blanc", "blanc-lin", "ivoire", "sable", "rose-poudre", "terracotta",
  "vert-sauge", "vert-anglais", "kaki", "kaki-clair", "bleu-canard", "bleu-orage",
  "bleu-nuit", "sombre",
  /* Les habillages de Noel (02/11/2026), proposes pendant l'offre. */
  "noel-rouge", "noel-sapin", "pain-epices", "noel-neige",
  /* Les bons de Noel illustres (30/11/2026). A mettre en ligne AVANT le
     site : un style inconnu d'ici retombe sur "creme". */
  "noel-rennes", "noel-cheminee", "noel-biscuits", "noel-doudou", "noel-cigogne",
  /* Les bons avec les photos de Matt (01/12/2026) : quatorze cases, dont le
     contenu depend de la seance du bon (BONS_PHOTO dans js/bon.js). */
  "photo-1", "photo-2", "photo-3", "photo-4", "photo-5", "photo-6", "photo-7",
  "photo-8", "photo-9", "photo-10", "photo-11", "photo-12", "photo-13", "photo-14"
];
export function styleValide(id) {
  const s = String(id || "").trim();
  return STYLES_BON.includes(s) ? s : STYLES_BON[0];
}

export async function createGiftCoupon(store, { amount, formule, seance, style, acheteur, beneficiaire, message, sessionId, now = Date.now() }) {
  // 6 caracteres, sans prefixe ni tiret (choix de Matt : plus simple a recopier).
  // Les codes promo font 8 caracteres : aucune confusion possible entre les deux.
  // On retente si le code tire existe deja (probabilite infime, cout nul).
  let code = "";
  for (let i = 0; i < 8; i++) {
    const essai = makeCode(6);
    const deja = await store.get("c-" + essai, { type: "json" }).catch(() => null);
    if (!deja) { code = essai; break; }
  }
  if (!code) return null;

  const exp = new Date(now);
  exp.setMonth(exp.getMonth() + GIFT_VALIDITE_MOIS);
  const coupon = {
    code, kind: "cadeau", amount: Number(amount) || 0,
    formule: formule || "", seance: seance || "grossesse",
    style: styleValide(style),
    batchId: "", expiresAt: exp.getTime(), createdAt: now,
    usedAt: 0, sessionId: "", reservedUntil: 0, disabled: false,
    acheteur: acheteur || {}, beneficiaire: beneficiaire || "", message: message || "",
    achatSession: sessionId || ""
  };
  await store.setJSON("c-" + code, coupon);

  // permet a la page de retour de retrouver le code juste apres le paiement
  if (sessionId) { try { await store.setJSON("sess-" + sessionId, { code }); } catch (e) {} }

  try {
    const idx = (await store.get("gifts", { type: "json" })) || [];
    idx.unshift({
      code, amount: coupon.amount, formule: coupon.formule, seance: coupon.seance,
      createdAt: now, expiresAt: coupon.expiresAt,
      acheteur: (acheteur && acheteur.nom) || "", email: (acheteur && acheteur.email) || "",
      beneficiaire: coupon.beneficiaire
    });
    await store.setJSON("gifts", idx.slice(0, 500));
  } catch (e) {}

  return coupon;
}

export function frDateShort(ms) {
  const d = new Date(ms);
  return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0") + "/" + d.getFullYear();
}

/* Pose une reservation temporaire (le temps du paiement). */
export async function reserveCoupon(store, code, untilMs) {
  const c = await store.get("c-" + code, { type: "json" });
  if (!c || c.usedAt) return false;
  c.reservedUntil = untilMs;
  await store.setJSON("c-" + code, c);
  return true;
}

/* Libere une reservation (paiement abandonne ou erreur Stripe). */
export async function releaseCoupon(store, code) {
  try {
    const c = await store.get("c-" + code, { type: "json" });
    if (!c || c.usedAt) return;
    c.reservedUntil = 0;
    await store.setJSON("c-" + code, c);
  } catch (e) {}
}

/* Consomme definitivement le code (paiement confirme). */
export async function consumeCoupon(store, code, sessionId, now = Date.now()) {
  const c = await store.get("c-" + code, { type: "json" });
  if (!c || c.usedAt) return false;
  c.usedAt = now;
  c.sessionId = sessionId || "";
  c.reservedUntil = 0;
  await store.setJSON("c-" + code, c);
  // on note aussi l'usage dans le lot, pour le suivi cote CRM
  if (c.batchId) {
    try {
      const b = await store.get("batch-" + c.batchId, { type: "json" });
      if (b) {
        b.used = b.used || [];
        if (!b.used.includes(code)) b.used.push(code);
        await store.setJSON("batch-" + c.batchId, b);
      }
    } catch (e) {}
  }
  return true;
}
