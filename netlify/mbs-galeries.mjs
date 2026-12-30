// netlify/mbs-galeries.mjs
/* LA GALERIE LEGERE.

   Matt quitte Pelli.io. Il ne voulait pas d'une vraie galerie maison (voir
   la memoire "galerie privee ecartee" : le SAV des telechargements), mais
   d'une "fausse galerie" :
     - une page aux couleurs de Mybabyshoot ou la cliente REGARDE ses photos,
       en apercus legers ;
     - un bouton "tout telecharger" qui mene a un WeTransfer ou un
       SwissTransfer : la pleine qualite ne passe jamais par ici ;
     - des coeurs pour choisir les photos a retoucher, au-dela de la formule
       elles se paient au tarif du comptoir ;
     - des tirages, payes tout de suite ;
     - la selection qui remonte dans le CRM, avec les numeros des photos.

   CE QUI EST STOCKE : pour chaque photo, une vignette (~25 Ko) et un apercu
   (~110 Ko), fabriques dans le navigateur de Matt au moment de preparer la
   galerie. Jamais l'original. Le tout est efface six mois apres la
   creation (mbs-galeries-nettoyage).

   POURQUOI SI LEGER : chez Netlify, la bande passante coute 20 credits par
   Go, et l'offre gratuite plafonne a 300 credits par mois, sans rachat
   possible. Les images sont servies avec un cache navigateur d'une semaine :
   une cliente qui revient ne les retelecharge pas.

   CE QUI N'EST PAS STOCKE ICI : la commande payee. Une commande passee depuis
   la galerie DEVIENT un lien de paiement (mbs-liens), et suit le meme chemin
   jusqu'au bout : webhook, facture, ligne de recette, rappel des tirages. */
import { getStore } from "@netlify/blobs";
import { makeCode } from "./mbs-coupons.mjs";
import { MARQUES_GALERIE } from "./marques.mjs";
import { nomFinition, inclusPropre, TAILLES } from "./mbs-panier.mjs";
import { TARIFS } from "./mbs-lib.mjs";

/* "mbs-galeries-clientes", et non "mbs-galeries" : le store "mbs-galerie"
   existe deja, il garde l'ordre des photos de la galerie PUBLIQUE du site.
   Deux noms a une lettre pres, c'est une confusion assuree. */
export const GALERIE_STORE = "mbs-galeries-clientes";
export const galerieStore = () => getStore({ name: GALERIE_STORE, consistency: "strong" });

/* Les retouches comprises dans chaque formule. 0 = sans limite (Prestige :
   les coeurs sont facultatifs, ils guident Matt sans rien declencher).
   DOIT rester egal aux "retouchees" de GAMMES.simple dans js/app.js du
   site : un test compare les deux. */
export const QUOTA = { essentielle: 5, confort: 15, prestige: 0, mini: 5 };
export const NOM_FORMULE = { essentielle: "Essentielle", confort: "Confort", prestige: "Prestige", mini: "Mini-shoot" };
/* "mini" : le Mini-shoot, 5 retouchees SANS les photos brutes. Depuis le
   30/11/2026 c'est la premiere formule du site (elle remplace l'Essentielle,
   gardee ici pour les seances deja vendues, qui ont droit aux brutes) :
   Matt ne met pas de lien de telechargement, et la page de la cliente
   n'en annonce pas (sansBrutes, dans vuePublique). */
/* "libre" : pas de formule, Matt fixe le nombre de retouches a chaque
   galerie (Matt la Photo, 24/10/2026 : shootings et collabs au cas par cas). */
export const FORMULE_LIBRE = "libre";

/* LA GALERIE A DEUX SEANCES (23/10/2026). Une cliente qui vient pour sa
   grossesse puis pour la naissance a UNE galerie, et UN total de retouches
   a repartir entre les deux comme elle veut. Formule "duo", une formule par
   seance dans g.formules. Deux facons de choisir, voulues par Matt :
     - tout d'un coup, quand les deux seances sont en ligne ;
     - en deux fois : elle valide ses photos de grossesse, et quand Matt
       ajoute la naissance (action "ajouter-seance"), elle choisit avec ce
       qui lui reste. Le premier choix est alors range dans g.passees, avec
       ses retouches. */
export const SEANCES_DUO = ["grossesse", "naissance"];
export const NOM_SEANCE = { grossesse: "Grossesse", naissance: "Naissance", bebe: "Bébé" };
/* Le total de retouches se regle a la main (Matt offre des photos) :
   au-dela, c'est une faute de frappe. */
export const QUOTA_MAX = 300;
export function quotaSaisi(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= QUOTA_MAX ? n : NaN;
}
/* Ce que comprennent les formules, sans geste de Matt. Une seance Prestige
   (retouches sans limite) rend le total sans limite : Matt peut toujours
   fixer un nombre. */
export function quotaDesFormules(formule, formules) {
  if (formule !== "duo") return QUOTA[formule] || 0;
  const a = QUOTA[formules.grossesse], b = QUOTA[formules.naissance];
  return (!a || !b) ? 0 : a + b;
}
export function nomFormuleDe(g) {
  if (g.formule === FORMULE_LIBRE) return "";
  if (g.formule === "duo" && g.formules) {
    const a = NOM_FORMULE[g.formules.grossesse] || "", b = NOM_FORMULE[g.formules.naissance] || "";
    return a === b ? a + " (grossesse et naissance)" : "Grossesse " + a + ", naissance " + b;
  }
  return NOM_FORMULE[g.formule] || "";
}
/* Les retouches comprises deja prises par les choix precedents, et ce qui
   reste pour le choix en cours. Sans limite (quota 0) : rien ne s'use. */
export const comprisesDe = (g, t) => t.comprises != null ? t.comprises
  : (g.quota ? Math.min((t.coeurs || []).length, g.quota) : 0);
export function quotaRestant(g) {
  if (!g.quota) return 0;
  return Math.max(0, g.quota - (g.passees || []).reduce((a, t) => a + comprisesDe(g, t), 0));
}
/* Les photos deja choisies (et retouchees, ou en cours) : on ne les
   rechoisit pas. */
export const dejaChoisies = (g) => new Set([...(g.passees || []).flatMap(t => t.coeurs || []), ...((g.passees || []).length ? (cadeauxVus(g) || {}).photos || [] : [])]);
/* Les seances d'une liste de photos, dans l'ordre grossesse puis naissance. */
export function seancesDe(g, ids) {
  const s = new Set(g.photos.filter(p => ids.includes(p.id)).map(p => p.s).filter(Boolean));
  return SEANCES_DUO.filter(k => s.has(k));
}

/* Six mois depuis le 05/11/2026 (trois avant) : Matt trouvait trois mois
   trop court pour ses clientes. */
export const DUREE_MOIS = 6;
/* La fin de vie d'une galerie creee a cette date. */
export function finDeVie(createdAt, mois = DUREE_MOIS) {
  const d = new Date(createdAt);
  d.setMonth(d.getMonth() + mois);
  return d.getTime();
}
export const PHOTOS_MAX_GALERIE = 800;
/* Au-dela, un fichier n'est pas un apercu : on refuse plutot que de
   stocker par erreur une photo en pleine qualite. */
export const POIDS_MAX_VIGNETTE = 90 * 1024;
export const POIDS_MAX_APERCU   = 450 * 1024;
export const IMAGES_PAR_ENVOI   = 10;

const RE_JETON = /^[A-Z0-9]{16}$/;
const RE_PHOTO = /^p\d{3,4}$/;
export const jetonValide = (t) => RE_JETON.test(String(t || ""));
export const idPhotoValide = (id) => RE_PHOTO.test(String(id || ""));
export const normaliserJeton = (t) => String(t || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);

const propre = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);

/* Le lien "tout telecharger", colle a la main par Matt. Seulement du https :
   il est affiche a la cliente, qui clique dessus. */
export function lienValide(v) {
  const s = String(v || "").trim();
  if (!s || s.length > 500) return "";
  try { const u = new URL(s); return u.protocol === "https:" ? u.toString() : ""; }
  catch (e) { return ""; }
}

/* Le numero de la photo, tel que Matt le retrouvera dans Lightroom :
   le nom du fichier sans son extension. */
export function nomDePhoto(fichier) {
  return propre(String(fichier || "").replace(/^.*[\\/]/, "").replace(/\.[a-z0-9]{2,5}$/i, ""), 60) || "photo";
}

const idDe = (i) => "p" + String(i + 1).padStart(3, "0");

export function estExpiree(g, now = Date.now()) {
  return !!(g && g.expiresAt && now > g.expiresAt);
}

/* ---------- creation ----------
   Galerie a deux seances : formule "duo", formules {grossesse, naissance},
   et chaque photo dit sa seance (photos[i].seance). Une seule seance peut
   suffire a la creation : l'autre s'ajoute plus tard (ajouterSeance).
   quota : le total de retouches comprises, s'il differe des formules. */
export async function creerGalerie(store, { clientId, prenom, nom, email, formule, formules, quota, seance,
                                             transfert, transferts, photos, marque, tiragesInclus, produitsInclus, photosPayees, now = Date.now() }) {
  const duo = formule === "duo", libre = formule === FORMULE_LIBRE;
  let fs = null;
  if (duo) {
    fs = { grossesse: String((formules && formules.grossesse) || ""), naissance: String((formules && formules.naissance) || "") };
    if (!(fs.grossesse in QUOTA) || !(fs.naissance in QUOTA)) return { erreur: "formule" };
  } else if (!libre && !(formule in QUOTA)) return { erreur: "formule" };
  const saisi = quotaSaisi(quota);
  if (Number.isNaN(saisi)) return { erreur: "quota" };
  /* Sans formule, c'est Matt qui donne le nombre : rien ne le devine. */
  if (libre && saisi == null) return { erreur: "quota" };
  const base = libre ? 0 : quotaDesFormules(formule, fs);
  const liste = Array.isArray(photos) ? photos.slice(0, PHOTOS_MAX_GALERIE) : [];
  if (!liste.length) return { erreur: "photos" };
  /* En duo, chaque photo appartient a une seance, et on les range grossesse
     d'abord : la galerie les presente dans cet ordre. */
  if (duo) {
    if (liste.some(p => !SEANCES_DUO.includes(String((p && p.seance) || "")))) return { erreur: "seance" };
    liste.sort((a, b) => SEANCES_DUO.indexOf(a.seance) - SEANCES_DUO.indexOf(b.seance));
  }

  let jeton = "";
  for (let i = 0; i < 8; i++) {
    const essai = makeCode(16);
    const deja = await store.get("g-" + essai, { type: "json" }).catch(() => null);
    if (!deja) { jeton = essai; break; }
  }
  if (!jeton) return { erreur: "jeton" };

  const g = {
    jeton, clientId: propre(clientId, 40),
    /* La marque : le site qui sert la page, le nom sur la facture et les mails. */
    marque: MARQUES_GALERIE.includes(marque) ? marque : "mybabyshoot",
    prenom: propre(prenom, 40), nom: propre(nom, 80), email: propre(email, 120),
    formule, quota: saisi == null ? base : saisi, quotaFormule: base,
    /* Les photos en plus deja payees en reservant (30/12/2026) : dans le
       total, mais pas « offertes ». Jamais plus que ce qui depasse la formule. */
    photosPayees: base > 0 && saisi > base ? Math.min(Math.max(parseInt(photosPayees, 10) || 0, 0), saisi - base) : 0,
    seance: duo ? "duo" : (propre(seance, 20) || ""),
    transfert: duo ? "" : lienValide(transfert), retouches: "",
    photos: liste.map((p, i) => duo ? { id: idDe(i), nom: nomDePhoto(p && p.nom), s: p.seance }
                                    : { id: idDe(i), nom: nomDePhoto(p && p.nom) }),
    recues: [],          // les photos dont la vignette ET l'apercu sont arrives
    statut: "preparation",
    coeurs: [], notes: {}, selection: null,
    createdAt: now, expiresAt: finDeVie(now), vueAt: 0, envoyeeAt: 0,
    /* Les tirages deja regles a la reservation (18/12/2026) : elle n'aura
       qu'a choisir leurs photos dans la galerie. */
    tiragesInclus: inclusPropre(tiragesInclus),
    /* Le coffret et l'album deja regles a la reservation (18/12/2026). */
    produitsInclus: produitsPropres(produitsInclus),
    /* Les photos brutes d'une galerie Mini-shoot restent bloquees jusqu'au
       passage a la formule superieure, sauf si Matt les offre. */
    brutesOffertes: false,
  };
  if (duo) {
    g.formules = fs;
    /* Les seances deja la. "prete" : visible de la cliente (a la
       publication). Le lien "tout telecharger" est propre a chaque seance :
       deux SwissTransfer, a des mois d'ecart. */
    const presentes = new Set(liste.map(p => p.seance));
    const liens = (transferts && typeof transferts === "object") ? transferts : {};
    g.seances = SEANCES_DUO.filter(k => presentes.has(k))
      .map(cle => ({ cle, transfert: lienValide(liens[cle]), prete: false, at: 0 }));
    g.passees = [];
  }
  await store.setJSON("g-" + jeton, g);
  await ajouterIndex(store, g);
  return { galerie: g };
}

/* ---------- l'index, pour la liste du CRM ---------- */
async function ajouterIndex(store, g) {
  try {
    const idx = (await store.get("galeries", { type: "json" })) || [];
    idx.unshift(ligneIndex(g));
    await store.setJSON("galeries", idx.slice(0, 500));
  } catch (e) {}
}
/* Les tirages d'une commande : les siens et ceux envoyes a d'autres. */
const tiragesDe = (s) => Object.values(s.tirages || {}).reduce((a, q) =>
    a + Object.values(q || {}).reduce((b, n) => b + (parseInt(n, 10) || 0), 0), 0)
  + (s.envois || []).reduce((a, e) => a + (e.nb || 0), 0);
/* Les choix arrives chez Matt et pas encore retouches : le choix en cours
   s'il est valide (et paye), et, dans une galerie a deux seances, un choix
   precedent que Matt n'a pas encore livre. */
export function choixARetoucher(g) {
  const s = g.selection, out = [];
  (g.passees || []).forEach((t, i) => { if (!t.retouches) out.push({ tour: i, t }); });
  if (s && !s.enAttente && !g.retouches) out.push({ tour: "", t: s });
  return out;
}
export function ligneIndex(g) {
  const s = g.selection;
  const aFaire = choixARetoucher(g);
  return {
    jeton: g.jeton, clientId: g.clientId, nom: [g.prenom, g.nom].filter(Boolean).join(" "),
    marque: g.marque || "mybabyshoot",
    formule: g.formule, statut: g.statut, nbPhotos: g.photos.length,
    nbCoeurs: (s ? s.coeurs.length : (g.coeurs || []).length),
    createdAt: g.createdAt, expiresAt: g.expiresAt, vueAt: g.vueAt || 0,
    /* L'onglet "A retoucher" du CRM : depuis quand la selection est arrivee
       chez Matt (payee s'il y avait a payer), et ce qu'il a a faire. Avec
       deux choix en attente, le plus ancien donne la date. */
    aRetoucher: aFaire.length > 0,
    choisieAt: aFaire.length ? Math.min(...aFaire.map(x => x.t.payeAt || x.t.at || 0)) : 0,
    nbARetoucher: aFaire.reduce((a, x) => a + (x.t.coeurs || []).length, 0),
    nbDemandes: aFaire.reduce((a, x) => a + nbNotes(x.t), 0),
    enPlus: aFaire.reduce((a, x) => a + (x.t.enPlus || 0), 0), quota: g.quota || 0,
    nbTirages: aFaire.reduce((a, x) => a + tiragesDe(x.t), 0),
    retouchesAt: g.retouchesAt || 0,
    /* Les tirages commandes apres les retouches (23/12/2026), payes. */
    nbCommandes: (g.commandes || []).filter(c => !c.enAttente).length,
    /* Galerie a deux seances : celles deja en ligne. */
    seances: g.seances ? g.seances.map(x => x.cle) : null,
  };
}
export async function majIndex(store, g) {
  try {
    const idx = (await store.get("galeries", { type: "json" })) || [];
    const i = idx.findIndex(x => x.jeton === g.jeton);
    if (i >= 0) idx[i] = ligneIndex(g); else idx.unshift(ligneIndex(g));
    await store.setJSON("galeries", idx);
  } catch (e) {}
}

export async function lireGalerie(store, jeton) {
  if (!jetonValide(jeton)) return null;
  try { return await store.get("g-" + jeton, { type: "json" }); } catch (e) { return null; }
}
export async function enregistrer(store, g) {
  await store.setJSON("g-" + g.jeton, g);
  await majIndex(store, g);
}

/* ---------- le format des photos ----------
   La galerie compose ses rangees avec le format de chaque photo (p.r =
   largeur / hauteur), que le CRM envoie depuis le 20/10/2026. Une galerie
   preparee avant ne l'a pas : a sa premiere ouverture, on le lit une fois
   dans l'en-tete de chaque miniature (le marqueur SOF du JPEG, sans rien
   decoder), et on le garde. Sans ca, les rangees bougeraient au fil du
   defilement, a mesure que les miniatures arrivent. */
export function formatJpeg(buf) {
  const b = new Uint8Array(buf);
  let i = 2;
  while (i < b.length - 9) {
    if (b[i] !== 0xFF) return null;
    const m = b[i + 1];
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      const h = (b[i + 5] << 8) | b[i + 6], w = (b[i + 7] << 8) | b[i + 8];
      return w && h ? Math.round(w / h * 1000) / 1000 : null;
    }
    if (m === 0xDA || len < 2) return null;
    i += 2 + len;
  }
  return null;
}
export async function completerFormats(store, g) {
  const manquent = g.photos.filter(p => !(p.r > 0) && (g.recues || []).includes(p.id));
  if (!manquent.length) return false;
  for (let i = 0; i < manquent.length; i += 25) {
    await Promise.all(manquent.slice(i, i + 25).map(async p => {
      let r = null;
      try { const buf = await store.get("t-" + g.jeton + "-" + p.id, { type: "arrayBuffer" }); if (buf) r = formatJpeg(buf); } catch (e) {}
      /* Illisible : un format par defaut, pour ne pas relire a chaque visite. */
      p.r = (r > 0.2 && r < 5) ? r : 1.5;
    }));
  }
  return true;
}

/* ---------- LES PHOTOS BRUTES DU MINI-SHOOT (18/12/2026, Matt) ----------
   Matt met toujours le lien de toutes les photos brutes. Pour le Mini-shoot,
   il reste bloque : la cliente le debloque en passant a la Confort (ou
   au-dessus), ou Matt les lui offre (g.brutesOffertes). Les galeries creees
   AVANT ce changement gardent l'ancienne regle : un lien pose = offert. */
const DEBUT_VERROU_BRUTES = 1797604350551;
export const brutesLibres = (g) => g.brutesOffertes != null ? !!g.brutesOffertes : (g.createdAt || 0) < DEBUT_VERROU_BRUTES;
export const brutesBloquees = (g) => g.formule === "mini" && !brutesLibres(g);

/* ---------- PASSER A LA FORMULE SUPERIEURE (18/12/2026, Matt) ----------
   Depuis sa galerie, AVANT d'avoir valide sa selection : Mini-shoot ou
   ancienne Essentielle -> Confort -> Prestige. Elle regle la difference des
   tarifs du site (TARIFS.simple, mbs-lib) ; le webhook applique la nouvelle
   formule (appliquerMontee) : plus de retouches comprises, photos brutes
   debloquees. Les photos offertes par Matt restent offertes. */
const RANG_FORMULE = { mini: 0, essentielle: 0, confort: 1, prestige: 2 };
const CLE_TARIF = { mini: "minishoot", essentielle: "essentielle", confort: "confort", prestige: "prestige" };
export function monteesPossibles(g) {
  if ((g.marque || "mybabyshoot") !== "mybabyshoot" || g.formule === FORMULE_LIBRE) return [];
  if (g.selection && !g.selection.enAttente) return [];
  const l = [];
  const pour = (seance, de) => {
    if (!(de in RANG_FORMULE)) return;
    ["confort", "prestige"].filter(v => RANG_FORMULE[v] > RANG_FORMULE[de]).forEach(vers => {
      const prix = (TARIFS.simple[CLE_TARIF[vers]] || 0) - (TARIFS.simple[CLE_TARIF[de]] || 0);
      if (prix > 0) l.push({ seance, de, vers, nom: NOM_FORMULE[vers], prix, quota: QUOTA[vers], brutes: de === "mini" && !brutesLibres(g) });
    });
  };
  if (g.formule === "duo") (g.seances || []).filter(x => x.prete).forEach(x => pour(x.cle, (g.formules || {})[x.cle]));
  else pour("", g.formule);
  return l;
}
export function appliquerMontee(g, { seance = "", vers }, info = {}) {
  const de = g.formule === "duo" ? (g.formules || {})[seance] : g.formule;
  if (!(de in RANG_FORMULE) || !(vers in RANG_FORMULE) || RANG_FORMULE[vers] <= RANG_FORMULE[de]) return false;
  const offertes = (g.quota && g.quotaFormule > 0) ? Math.max(0, g.quota - g.quotaFormule) : 0;
  if (g.formule === "duo") g.formules = { ...g.formules, [seance]: vers }; else g.formule = vers;
  const base = quotaDesFormules(g.formule, g.formules);
  g.quotaFormule = base;
  g.quota = base === 0 ? 0 : base + offertes;
  g.montees = [...(g.montees || []), { seance, de, vers, at: info.at || Date.now(), montant: info.montant || 0, lien: info.lien || "" }];
  return true;
}

/* Le coffret et l'album deja regles : { coffret: true, album: true }. */
export function produitsPropres(o) {
  const r = {};
  if (o && typeof o === "object") ["coffret", "album"].forEach(k => { if (o[k]) r[k] = true; });
  return r;
}
/* Des photos de la galerie, sans doublon (le coffret et l'album peuvent
   reprendre des photos deja choisies a un premier choix). */
export function photosPropres(g, ids, max) {
  const ok = new Set(toutesPhotos(g).map(p => p.id));
  return [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(id => ok.has(id)).slice(0, max);
}

/* ---------- APRES LES RETOUCHES (23/12/2026, Matt) ----------
   « J'aimerais que ça continue de proposer des impressions une fois les
   photos retouchées, parce qu'elles sont plus jolies. » Une selection
   validee ne se modifie plus ; les tirages, eux, rouvrent des que Matt a
   envoye des retouches. Chaque commande est A PART (g.commandes), avec son
   papier, son adresse et son paiement : la selection n'est pas touchee.

   g.retouchees : { p004: { r, at } }, les apercus des photos RETOUCHEES
   (images tr- et vr-, meme taille que les autres), deposes par le CRM. La
   pleine qualite reste chez SwissTransfer. */
/* ---------- DES RETOUCHES EN PLUS (25/12/2026, Matt) ----------
   « Il m'arrive des fois d'en mettre 16, 17 au lieu de 15 [...] c'est
   volontaire. » Trois sortes : une photo de la galerie qu'elle n'avait pas
   choisie, une VARIANTE (deux fichiers pour la meme photo : un autre cadrage,
   un autre style), ou une photo qui n'etait pas dans la galerie.
   La premiere a deja son numero. Les deux autres sont dans g.bonus :
   [{ id, nom, de (la photo dont c'est la variante, ou ""), s }], numerotees a
   partir de p5001 (une galerie s'arrete a 800 photos). Elles restent hors de
   g.photos : ni coeur, ni quota, ni compte de photos ne les voient. Leurs
   images sont celles des retouches (tr- et vr-). */
export const BONUS_MAX = 60;
const BONUS_DEPART = 5001;
export const idBonus = (id) => idPhotoValide(id) && parseInt(String(id).slice(1), 10) >= BONUS_DEPART;
/* Toutes ses photos, variantes comprises : pour nommer un tirage. */
export const toutesPhotos = (g) => [...g.photos, ...(g.bonus || [])];
/* La photo en plus de ce nom, creee si elle n'existe pas (la redonner la
   remplace). null : la galerie en a deja trop. */
export function poserBonus(g, { nom, de, s }) {
  const n = nomDePhoto(nom), liste = g.bonus = g.bonus || [];
  const deja = liste.find(b => b.nom.toLowerCase() === n.toLowerCase());
  if (deja) return deja;
  if (liste.length >= BONUS_MAX) return null;
  const origine = g.photos.find(p => p.id === de);
  const num = liste.reduce((m, b) => Math.max(m, parseInt(b.id.slice(1), 10) || 0), BONUS_DEPART - 1) + 1;
  const b = { id: "p" + num, nom: n, de: origine ? origine.id : "" };
  /* Galerie a deux seances : elle se range avec sa photo, sinon avec la
     seance que Matt est en train de livrer. */
  const cles = (g.seances || []).map(x => x.cle);
  const seance = (origine && origine.s) || (cles.includes(s) ? s : cles[cles.length - 1]) || "";
  if (seance) b.s = seance;
  liste.push(b);
  return b;
}
/* Les photos de tous ses choix. */
const deSesChoix = (g) => new Set([...(g.passees || []), ...(g.selection ? [g.selection] : [])].flatMap(t => t.coeurs || []));
/* Retouchees sans qu'elle les ait choisies. En Prestige (sans limite), ou
   quand elle n'a rien choisi, une photo de la galerie retouchee fait partie
   de la formule : seules les variantes et les photos ajoutees comptent. */
export function photosEnCadeau(g) {
  const siennes = deSesChoix(g);
  return Object.keys(g.retouchees || {}).filter(id => !siennes.has(id) && (idBonus(id) || (!!g.quota && siennes.size > 0)));
}
/* Les retouches qu'elle peut voir : rien tant que Matt n'a pas envoye. Dans
   une galerie a deux seances, la suivante reste cachee pendant qu'il la
   depose, meme si la premiere est deja livree. */
export function retoucheesVisibles(g) {
  if (!retouchesPretes(g)) return [];
  const attente = [...(g.passees || []).filter(t => !t.retouches), ...(g.selection && !g.retouches ? [g.selection] : [])];
  const cachees = new Set(attente.flatMap(t => t.coeurs || [])), siennes = deSesChoix(g);
  const dernier = Math.max(g.retouches ? g.retouchesAt || 0 : 0, ...(g.passees || []).filter(t => t.retouches).map(t => t.retouchesAt || 0));
  return Object.keys(g.retouchees || {}).filter(id => !cachees.has(id)
    && (siennes.has(id) || !attente.length || (g.retouchees[id].at || 0) <= dernier));
}
/* Le petit mot de sa galerie : combien en plus, lesquelles sont des
   variantes, et combien sont OFFERTES. Une cliente qui a choisi moins de
   photos que sa formule n'en comprend : les premieres completent la formule. */
export function cadeauxVus(g) {
  const vues = new Set(retoucheesVisibles(g)), photos = photosEnCadeau(g).filter(id => vues.has(id));
  if (!photos.length) return null;
  const de = Object.fromEntries((g.bonus || []).map(b => [b.id, b.de]));
  const manque = g.quota && g.formule !== "duo" ? Math.max(0, g.quota - deSesChoix(g).size) : 0;
  return { photos, variantes: photos.filter(id => de[id]), offertes: g.quota ? Math.max(0, photos.length - manque) : 0 };
}
export const COMMANDES_MAX = 30;
export const retouchesPretes = (g) => !!(g.retouches || (g.passees || []).some(t => t.retouches));
/* Des tirages peuvent se commander a part : son choix est fait, et des
   retouches sont parties. (Tant que son choix est ouvert, les tirages
   passent avec lui, par « valider ».) */
export const tiragesApresOuverts = (g) => !!(g.selection && !g.selection.enAttente) && retouchesPretes(g);
/* Les tirages regles a la reservation qu'elle n'a pas encore utilises :
   ceux d'un choix deja envoye, ou d'une commande passee apres, ne se
   deduisent pas une seconde fois. */
export function inclusRestants(g) {
  const reste = inclusPropre(g.tiragesInclus);
  const s = g.selection;
  [...(g.passees || []), ...(s && !s.enAttente ? [s] : []), ...(g.commandes || []).filter(c => !c.enAttente)].forEach(x => {
    const { totaux } = tiragesParTaille(g, x.tirages, TAILLES);
    Object.entries(totaux).forEach(([cle, n]) => { if (reste[cle]) reste[cle] = Math.max(0, reste[cle] - n); });
  });
  Object.keys(reste).forEach(cle => { if (!reste[cle]) delete reste[cle]; });
  return reste;
}
/* Une commande, mise en forme pour le rappel du CRM. */
export function texteCommande(c) {
  return "Tirages" + (nomFinition(c.finition) ? " (" + nomFinition(c.finition) + ")" : "") + " :\n" + c.tiragesTexte
    + (c.adresseTexte ? "\n\nÀ POSTER À :\n" + c.adresseTexte : "");
}

/* ---------- ce que la cliente voit ----------
   Ni l'email, ni la fiche du CRM : un lien de galerie se transfere a la
   famille, et se lit par-dessus une epaule. */
export function vuePublique(g) {
  const s = g.selection;
  /* Une seance ajoutee apres coup reste cachee tant que Matt n'a pas fini
     d'en deposer les photos. */
  const cachees = new Set((g.seances || []).filter(x => !x.prete).map(x => x.cle));
  const recues = new Set(g.recues || []);
  const retouchees = new Set(retoucheesVisibles(g));
  const enPlus = (g.bonus || []).filter(b => retouchees.has(b.id)).map(b => ({ id: b.id, nom: b.nom, r: g.retouchees[b.id].r || 0, bonus: true, de: b.de, ...(b.s ? { s: b.s } : {}) }));
  /* Les photos offertes par Matt : ce qui depasse les formules, moins celles deja payees. */
  const offertes = (g.quota && g.quotaFormule > 0) ? Math.max(0, g.quota - g.quotaFormule - (g.photosPayees || 0)) : 0;
  return {
    jeton: g.jeton, prenom: g.prenom, marque: g.marque || "mybabyshoot", formule: g.formule, nomFormule: nomFormuleDe(g),
    quota: g.quota, quotaRestant: quotaRestant(g), offertes, seance: g.seance,
    /* Le Mini-shoot ne comprend pas les photos brutes. Depuis le 18/12/2026,
       Matt met toujours le lien : il reste BLOQUE (jamais envoye a la page)
       jusqu'au passage a la formule superieure, ou s'il les offre. */
    transfert: brutesBloquees(g) ? "" : g.transfert, retouches: g.retouches,
    brutesBloquees: brutesBloquees(g) && !!g.transfert,
    sansBrutes: g.formule === "mini" && !brutesLibres(g),
    sansBrutesSeances: (g.formule === "duo" && g.formules) ? SEANCES_DUO.filter(c => g.formules[c] === "mini" && !brutesLibres(g)) : [],
    /* Passer a la formule superieure, depuis la galerie (18/12/2026). */
    montees: monteesPossibles(g),
    /* Le coffret et l'album deja regles a la reservation. */
    produitsInclus: produitsPropres(g.produitsInclus),
    /* Une variante se range juste apres sa photo ; les autres, a la fin. */
    photos: [...g.photos.filter(p => recues.has(p.id) && !(p.s && cachees.has(p.s))).flatMap(p => [p, ...enPlus.filter(b => b.de === p.id)]),
      ...enPlus.filter(b => !b.de)],
    coeurs: g.coeurs || [],
    /* Les demandes de retouche en cours, photo par photo. */
    notes: g.notes || {},
    /* Les tirages deja regles a la reservation (18/12/2026), et pas encore
       utilises dans un choix ou une commande deja envoyes. */
    tiragesInclus: inclusRestants(g),
    /* Apres les retouches (23/12/2026) : les photos retouchees a montrer (n :
       leur version, pour que le navigateur ne garde pas l'ancienne), et ses
       commandes de tirages. Ni adresse, ni code de paiement. */
    retouchees: Object.fromEntries([...retouchees].map(id => [id, { r: g.retouchees[id].r || 0, n: g.retouchees[id].at || 0 }])),
    cadeaux: cadeauxVus(g),
    tiragesApres: tiragesApresOuverts(g),
    /* Son code « Ma galerie » : la page le lui rappelle. */
    code: g.code || "",
    commandes: (g.commandes || []).map(c => ({ tirages: c.tirages || {}, at: c.at, montant: c.montant || 0,
                                               finition: c.finition || "", enAttente: !!c.enAttente, paye: !!c.paye })),
    selection: s ? {
      coeurs: s.coeurs, tirages: s.tirages || {}, notes: s.notes || {}, at: s.at,
      enAttente: !!s.enAttente, paye: !!s.paye, montant: s.montant || 0, finition: s.finition || "",
      produits: s.produits || null,
    } : null,
    /* Galerie a deux seances : les seances en ligne (et leur lien de
       telechargement), et les choix deja faits, avec leurs retouches. */
    duo: g.formule === "duo",
    seances: g.seances ? g.seances.filter(x => x.prete).map(x => ({ cle: x.cle,
      transfert: (g.formules && g.formules[x.cle] === "mini" && !brutesLibres(g)) ? "" : (x.transfert || ""),
      bloque: !!(g.formules && g.formules[x.cle] === "mini" && !brutesLibres(g) && x.transfert), at: x.at || 0 })) : null,
    passees: (g.passees || []).map(t => ({ coeurs: t.coeurs || [], at: t.at, seances: t.seances || [],
                                           retouches: t.retouches || "" })),
    statut: g.statut, expiresAt: g.expiresAt, couverture: g.couverture || "",
    /* Galerie a deux seances : la photo de bienvenue de chaque seance. */
    couvertures: g.couvertures || {},
  };
}

/* ---------- la selection, mise en forme ----------
   Les tirages arrivent photo par photo ({ p004: { "30x45": 2 } }) ; le
   panier du comptoir les veut taille par taille, avec les numeros. On garde
   les deux : le detail pour le CRM, les totaux pour le prix. */
export function tiragesParTaille(g, tirages, tailles) {
  const nom = Object.fromEntries(toutesPhotos(g).map(p => [p.id, p.nom]));
  const totaux = {}, numeros = {}, detail = [];
  const cles = tailles.map(t => t.cle);
  for (const [id, q] of Object.entries(tirages || {})) {
    if (!nom[id] || !q || typeof q !== "object") continue;
    for (const cle of cles) {
      const n = Math.max(0, Math.min(parseInt(q[cle], 10) || 0, 30));
      if (!n) continue;
      totaux[cle] = (totaux[cle] || 0) + n;
      (numeros[cle] = numeros[cle] || []).push(nom[id] + (n > 1 ? " (x" + n + ")" : ""));
      detail.push({ id, nom: nom[id], cle, n });
    }
  }
  const numerosTexte = Object.fromEntries(Object.entries(numeros).map(([k, v]) => [k, v.join(", ")]));
  return { totaux, numeros: numerosTexte, detail };
}

/* ---------- les envois a d'autres personnes ----------
   "Envoyer des tirages a d'autres personnes" : sa mere, ses beaux-parents.
   Chaque envoi a son adresse et ses tirages, photo par photo. Les PRIX
   (tirages, et frais d'envoi par adresse) sont dans mbs-panier.mjs,
   lignesAutresEnvois. Ici on ne fait que nettoyer et verifier. */
export const ENVOIS_MAX = 5;
export function autresEnvois(g, envois, tailles) {
  const out = [], erreurs = [];
  const nomTaille = Object.fromEntries(tailles.map(t => [t.cle, t.nom]));
  (Array.isArray(envois) ? envois.slice(0, ENVOIS_MAX) : []).forEach((e, i) => {
    if (!e || typeof e !== "object") return;
    const a = (e.adresse && typeof e.adresse === "object") ? e.adresse : {};
    const adresse = { nom: propre(a.nom, 80), ligne1: propre(a.ligne1, 120), ligne2: propre(a.ligne2, 120),
                      cp: propre(a.cp, 12), ville: propre(a.ville, 80) };
    const t = tiragesParTaille(g, e.tirages, tailles);
    const nb = t.detail.reduce((s, x) => s + x.n, 0);
    /* Un bloc ouvert puis laisse vide : on l'ignore sans rien dire. */
    if (!nb && !Object.values(adresse).some(Boolean)) return;
    const qui = adresse.nom || "la personne n° " + (i + 1);
    if (!nb) { erreurs.push("Ajoutez au moins un tirage pour " + qui + ", ou retirez cette adresse."); return; }
    if (!adresse.nom || !adresse.ligne1 || !adresse.cp || !adresse.ville) {
      erreurs.push("Indiquez l'adresse complète pour " + qui + " : nom, adresse, code postal et ville."); return;
    }
    const tirages = {};
    t.detail.forEach(x => { (tirages[x.id] = tirages[x.id] || {})[x.cle] = x.n; });
    out.push({
      adresse, tirages, totaux: t.totaux, numeros: t.numeros, nb,
      adresseTexte: [adresse.nom, adresse.ligne1, adresse.ligne2, [adresse.cp, adresse.ville].join(" ")]
        .filter(Boolean).join("\n"),
      tiragesTexte: Object.entries(t.numeros).map(([cle, n]) => (nomTaille[cle] || cle) + " : " + n).join("\n"),
    });
  });
  return { envois: out, erreurs };
}

/* Les demandes de retouche (29/10/2026, demande de Matt) : un petit mot de
   la cliente sur une photo qu'elle a choisie ("effacer le bouton sur le
   front"). Seulement sur ses coeurs, NOTE_MAX caracteres au plus : Matt
   sait ce qu'il doit reprendre sur chaque photo. */
export const NOTE_MAX = 300;
export function notesPropres(g, notes, coeurs) {
  const garde = new Set(coeurs || []), out = {};
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) return out;
  for (const [id, t] of Object.entries(notes)) {
    if (!garde.has(String(id))) continue;
    const texte = String(t == null ? "" : t).replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
    if (texte) out[String(id)] = texte;
  }
  return out;
}
export const nbNotes = (t) => Object.keys((t && t.notes) || {}).length;

/* Les coeurs gardes : seulement des photos de cette galerie, sans doublon,
   ni une photo deja choisie la fois d'avant (galerie a deux seances). */
export function coeursPropres(g, coeurs) {
  const ids = new Set(g.photos.map(p => p.id)), deja = dejaChoisies(g);
  return [...new Set((Array.isArray(coeurs) ? coeurs : []).map(String))].filter(id => ids.has(id) && !deja.has(id));
}

/* Ce qui depasse la formule, une fois retire ce que les choix precedents
   ont deja pris. Prestige : rien ne depasse. */
export function photosEnPlus(g, nbCoeurs) {
  return g.quota ? Math.max(0, nbCoeurs - quotaRestant(g)) : 0;
}

/* ---------- la seconde seance ----------
   Matt ajoute les photos de la naissance a la galerie de la grossesse.
   Elles restent cachees (prete: false) jusqu'a la publication. */
export function ajouterSeance(g, { seance, transfert, photos }) {
  if (g.formule !== "duo" || !g.seances) return { erreur: "pas_duo" };
  const cle = String(seance || "");
  if (!SEANCES_DUO.includes(cle)) return { erreur: "seance" };
  if (g.seances.some(x => x.cle === cle)) return { erreur: "deja" };
  const liste = Array.isArray(photos) ? photos : [];
  if (!liste.length) return { erreur: "photos" };
  if (g.photos.length + liste.length > PHOTOS_MAX_GALERIE) return { erreur: "trop" };
  const depart = g.photos.length;
  const nouvelles = liste.map((p, i) => ({ id: idDe(depart + i), nom: nomDePhoto(p && p.nom), s: cle }));
  g.photos.push(...nouvelles);
  g.seances.push({ cle, transfert: lienValide(transfert), prete: false, at: 0 });
  g.seances.sort((a, b) => SEANCES_DUO.indexOf(a.cle) - SEANCES_DUO.indexOf(b.cle));
  return { photos: nouvelles };
}
/* La seance ajoutee passe en ligne. Si la cliente avait deja valide son
   choix (et paye s'il le fallait), ce choix est range avec ses retouches :
   elle repart avec ce qui lui reste. Un choix en attente de paiement, lui,
   reste ouvert : elle peut encore le changer, naissance comprise. */
export function nouveauChoix(g) {
  const s = g.selection;
  if (!s || s.enAttente) return false;
  (g.passees = g.passees || []).push({ ...s, comprises: comprisesDe(g, s), seances: seancesDe(g, s.coeurs || []),
    retouches: g.retouches || "", retouchesAt: g.retouchesAt || 0 });
  g.selection = null; g.coeurs = []; g.notes = {}; g.retouches = ""; g.retouchesAt = 0;
  g.statut = "envoyee";
  return true;
}

/* ---------- des photos en plus ----------
   Matt a envoye une galerie en oubliant des photos (01/12/2026) : il les
   ajoute sans la refaire, sur le meme lien. Contrairement a une seance
   ajoutee, ces photos arrivent AVEC leurs images (ajouterPhotos est appele
   une fois les deux images de chacune rangees) : elles sont visibles
   aussitot, et aucune photo sans image ne peut rester dans la galerie.
   - Une photo dont le nom est deja la (dans sa seance) n'est pas reprise :
     Matt peut redonner tout le dossier.
   - Chacune se range a sa place dans l'ordre des noms, celui de l'export
     Lightroom, au sein de sa seance. Son numero (p012...) suit le dernier.
   - La photo de bienvenue ne doit pas changer toute seule parce qu'une photo
     en paysage s'est glissee devant : si Matt ne l'avait pas choisie, on
     fige celle que la cliente voyait (meme regle que galerie.html :
     la premiere en paysage, sinon la premiere). */
const ordreDesNoms = (a, b) => String(a).localeCompare(String(b), "fr", { numeric: true, sensitivity: "base" });
/* Le plus grand numero de photo deja donne. */
export const dernierNumero = (g) => g.photos.reduce((m, p) => Math.max(m, parseInt(String(p.id).slice(1), 10) || 0), 0);
/* La seance a laquelle on ajoute : "" pour une galerie a une seule seance. */
export function seanceDAjout(g, seance) {
  if (!(g.formule === "duo" && g.seances)) return { cle: "" };
  const cle = String(seance || "");
  return g.seances.some(x => x.cle === cle) ? { cle } : { erreur: "seance" };
}
/* photos : [{ id, nom, r }], leurs images deja rangees sous cet id. */
export function ajouterPhotos(g, { seance, photos }) {
  const s = seanceDAjout(g, seance);
  if (s.erreur) return s;
  const cle = s.cle, duBloc = (p) => !cle || p.s === cle;
  const noms = new Set(g.photos.filter(duBloc).map(p => p.nom)), ids = new Set(g.photos.map(p => p.id));
  const liste = (Array.isArray(photos) ? photos : [])
    .filter(p => p && idPhotoValide(p.id) && !ids.has(p.id) && p.nom && !noms.has(p.nom))
    .sort((a, b) => ordreDesNoms(a.nom, b.nom));
  if (g.photos.length + liste.length > PHOTOS_MAX_GALERIE) return { erreur: "trop" };
  if (!liste.length) return { photos: [] };
  const recues = new Set(g.recues || []);
  /* la photo de bienvenue que la cliente voyait jusque-la */
  const enLigne = g.statut !== "preparation" && !(cle && (g.seances || []).some(x => x.cle === cle && !x.prete));
  const visibles = g.photos.filter(p => recues.has(p.id) && duBloc(p));
  const choisie = cle ? ((g.couvertures || {})[cle] || g.couverture) : g.couverture;
  if (enLigne && visibles.length && !visibles.some(p => p.id === choisie)) {
    const auto = visibles.find(p => Number(p.r) > 1.2) || visibles[0];
    if (cle) g.couvertures = { ...(g.couvertures || {}), [cle]: auto.id }; else g.couverture = auto.id;
  }
  const ajoutees = [];
  for (const p of liste) {
    if (noms.has(p.nom) || ids.has(p.id)) continue;      // deux fois le meme nom dans le lot
    const nouvelle = { id: p.id, nom: p.nom };
    const r = Number(p.r);
    if (r > 0.2 && r < 5) nouvelle.r = Math.round(r * 1000) / 1000;
    if (cle) nouvelle.s = cle;
    /* devant la premiere photo de sa seance dont le nom vient apres le sien ;
       sinon apres la derniere de sa seance */
    let i = g.photos.findIndex(x => duBloc(x) && ordreDesNoms(x.nom, p.nom) > 0);
    if (i < 0) {
      let dernier = -1;
      g.photos.forEach((x, k) => { if (duBloc(x)) dernier = k; });
      i = dernier >= 0 ? dernier + 1 : (cle === SEANCES_DUO[0] ? 0 : g.photos.length);
    }
    g.photos.splice(i, 0, nouvelle);
    noms.add(p.nom); ids.add(p.id); recues.add(p.id); ajoutees.push(nouvelle);
  }
  g.recues = g.photos.map(p => p.id).filter(id => recues.has(id));
  return { photos: ajoutees };
}

/* ---------- LE CODE « MA GALERIE » (23/12/2026, Matt) ----------
   « Un code qui soit généré au moment où je lui envoie sa galerie [...]
   uniquement pour la galerie, ça donne pas accès au bon cadeau. Dès qu'elle
   clique sur Ma galerie, elle a juste à rentrer son code et elle atterrit sur
   sa galerie, exactement comme si elle avait cliqué sur le lien. »
   Six caracteres sans ambiguite (ni O ni 0, ni I ni 1), COLLES : pas de
   tiret (Matt : « est-ce que c'est un espace ou le tiret du 6 ? »). Ranges dans le
   magasin des GALERIES : les bons cadeaux et les codes de reservation sont
   ailleurs, un code n'ouvre jamais l'autre. Il s'efface avec la galerie. */
export const CODE_LONGUEUR = 6;
export const codePropre = (brut) => String(brut || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
/* Le code d'une galerie, cree s'il n'existe pas encore. Rend true si la
   galerie a change (a enregistrer par l'appelant). */
export async function poserCode(store, g) {
  if (g.code) return false;
  for (let i = 0; i < 12; i++) {
    const c = makeCode(CODE_LONGUEUR);
    let pris = true;
    try { pris = !!(await store.get("c-" + c, { type: "json" })); } catch (e) { pris = true; }
    if (pris) continue;
    await store.setJSON("c-" + c, { jeton: g.jeton });
    g.code = c;
    return true;
  }
  return false;
}
export async function galerieDuCode(store, brut) {
  const c = codePropre(brut);
  if (c.length !== CODE_LONGUEUR) return null;
  try {
    const x = await store.get("c-" + c, { type: "json" });
    const g = x ? await lireGalerie(store, x.jeton) : null;
    return g && g.code === c ? g : null;
  } catch (e) { return null; }
}
/* Le bloc du mail, juste sous le bouton de la galerie. */
export function blocCodeMail(g, site, couleur, tu) {
  if (!g || !g.code) return "";
  const nom = site.replace(/^https?:\/\/(www\.)?/, "");
  return '<div style="border:1px solid #E6D8C3;border-radius:14px;background:#FBF6EE;padding:18px 20px;margin:0 0 26px">'
    + '<p style="margin:0 0 8px;font-size:15px;line-height:1.5;color:#322619"><b>' + (tu ? "Ton" : "Votre") + ' code, pour y revenir plus tard</b></p>'
    + '<p style="margin:0 0 12px"><span style="display:inline-block;background:#FFFFFF;border:2px dashed ' + couleur + ';border-radius:10px;padding:10px 20px;font-size:24px;font-weight:bold;letter-spacing:4px;color:#322619">'
    + g.code + '</span></p>'
    + '<p style="margin:0;font-size:14px;line-height:1.6;color:#6B6B6B">'
    + (tu ? "Aujourd'hui, tu n'en as pas besoin : le bouton ci-dessus ouvre directement ta galerie." : "Aujourd'hui, vous n'en avez pas besoin : le bouton ci-dessus ouvre directement votre galerie.") + '<br>'
    + 'Plus tard, inutile de rechercher ce mail : ' + (tu ? "va" : "allez") + ' sur <a href="' + site + '/ma-galerie" style="color:' + couleur + '">' + nom + '</a>, ' + (tu ? "touche" : "touchez")
    + ' <b>«&nbsp;Ma&nbsp;galerie&nbsp;»</b> et ' + (tu ? "tape" : "tapez") + ' ces 6 caractères à la suite, sans espace.</p></div>';
}

/* ---------- suppression ---------- */
/* Par paquets de 25 en parallele : une galerie de 400 photos, c'est 800
   images a effacer, et le menage planifie n'a que quelques dizaines de
   secondes. L'une apres l'autre, une seule galerie aurait pu ne pas finir. */
export async function supprimerGalerie(store, g) {
  const cles = [];
  for (const p of g.photos) cles.push("t-" + g.jeton + "-" + p.id, "v-" + g.jeton + "-" + p.id);
  for (const id of Object.keys(g.retouchees || {})) cles.push("tr-" + g.jeton + "-" + id, "vr-" + g.jeton + "-" + id);
  for (let i = 0; i < cles.length; i += 25) {
    await Promise.all(cles.slice(i, i + 25).map(k => store.delete(k).catch(() => {})));
  }
  if (g.code) { try { await store.delete("c-" + g.code); } catch (e) {} }
  try { await store.delete("g-" + g.jeton); } catch (e) {}
  try {
    const idx = (await store.get("galeries", { type: "json" })) || [];
    await store.setJSON("galeries", idx.filter(x => x.jeton !== g.jeton));
  } catch (e) {}
}

/* Le texte de la selection, pour la tache du CRM et la notification.
   photosSeules : le rappel d'une commande payee donne deja les tirages et
   l'adresse (lignes du lien de paiement) ; on ne les repete pas. */
export function texteSelection(g, { photosSeules = false } = {}) {
  const s = g.selection; if (!s) return "";
  const nom = Object.fromEntries(toutesPhotos(g).map(p => [p.id, p.nom]));
  const lignes = [];
  const n = s.coeurs.length, pl = n > 1 ? "s" : "";
  /* Ce qui est compris : sur ce qui restait, si un premier choix a deja
     pris sa part (galerie a deux seances). */
  const comprises = comprisesDe(g, s), avant = (g.passees || []).length;
  const nf = nomFormuleDe(g);
  const detail = !g.quota ? (nf ? "formule " + nf + ", " : "") + "sans limite"
    : comprises + " comprise" + (comprises > 1 ? "s" : "") + (s.enPlus ? ", " + s.enPlus + " en plus" : "")
      + (avant ? " ; " + quotaRestant(g) + " restaient sur les " + g.quota : " ; " + g.quota + " au total")
      + (nf ? ", formule " + nf : "");
  lignes.push(n + " photo" + pl + " choisie" + pl + " (" + detail + ") :");
  /* Les numeros, seance par seance : Matt retouche dans deux dossiers. */
  if (n && g.formule === "duo") {
    const parSeance = SEANCES_DUO.map(k => [k, s.coeurs.filter(id => (g.photos.find(p => p.id === id) || {}).s === k)]);
    parSeance.forEach(([k, ids]) => { if (ids.length) lignes.push(NOM_SEANCE[k] + " (" + ids.length + ") : " + ids.map(id => nom[id] || id).join(", ")); });
  } else if (n) lignes.push(s.coeurs.map(id => nom[id] || id).join(", "));
  /* Ses demandes de retouche, photo par photo, dans l'ordre de ses coeurs. */
  const avecNote = s.coeurs.filter(id => s.notes && s.notes[id]);
  if (avecNote.length) lignes.push("", "Ses demandes de retouche :", ...avecNote.map(id => (nom[id] || id) + " : " + s.notes[id]));
  if (!photosSeules) {
    if (s.tiragesTexte) lignes.push("", "Tirages" + (nomFinition(s.finition) ? " (" + nomFinition(s.finition) + ")" : "") + " :", s.tiragesTexte);
    if (s.adresseTexte) lignes.push("", "À poster à :", s.adresseTexte);
  } else if (s.dejaRegles && s.tiragesTexte) {
    /* Une commande payee qui comprend aussi des tirages regles a la
       reservation : le paiement ne liste que ceux en plus. Ici, TOUS les
       tirages a imprimer, avec leurs photos. */
    lignes.push("", "Tous ses tirages, dont " + s.dejaRegles + " déjà réglé" + (s.dejaRegles > 1 ? "s" : "")
      + " à la réservation" + (nomFinition(s.finition) ? " (" + nomFinition(s.finition) + ")" : "") + " :", s.tiragesTexte);
  }
  if (s.inclusSansPhoto) lignes.push("", "ATTENTION : " + s.inclusSansPhoto + " (photo pas encore choisie, à lui demander).");
  /* Le coffret et l'album (18/12/2026) : toujours ici, avec leurs photos
     (le paiement ne porte pas ceux deja regles a la reservation). */
  const pr = s.produits || {};
  if (pr.coffret) lignes.push("", "COFFRET EN BOIS (" + (pr.coffret.inclus ? "réglé à la réservation" : "commandé") + ", "
    + pr.coffret.photos.length + " photo" + (pr.coffret.photos.length > 1 ? "s" : "") + " 13 × 18) :",
    pr.coffret.photos.length ? pr.coffret.photos.map(id => nom[id] || id).join(", ") : "photos pas encore choisies, à lui demander");
  if (pr.album) lignes.push("", "ALBUM PHOTO (" + (pr.album.inclus ? "réglé à la réservation" : "commandé") + ", "
    + pr.album.photos.length + " photo" + (pr.album.photos.length > 1 ? "s" : "") + ") :",
    pr.album.photos.length ? pr.album.photos.map(id => nom[id] || id).join(", ") : "photos pas encore choisies, à lui demander");
  /* Les autres adresses ne figurent nulle part ailleurs : le paiement ne
     garde que celle de la cliente. Elles sont donc toujours ici. */
  (s.envois || []).forEach(e => {
    lignes.push("", "AUSSI À POSTER À :", e.adresseTexte, "Tirages pour cette adresse :", e.tiragesTexte);
  });
  return lignes.join("\n");
}
