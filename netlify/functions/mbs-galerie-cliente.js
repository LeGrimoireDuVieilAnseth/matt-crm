// netlify/functions/mbs-galerie-cliente.js
// La galerie, cote cliente : la page galerie.html du site.
//
// A ne pas confondre avec mbs-galerie.js, qui garde l'ordre des photos de la
// galerie PUBLIQUE du site.
//
// PUBLIC, mais il faut CONNAITRE le jeton (16 caracteres tires au hasard).
// Ne renvoie jamais l'email ni la fiche du CRM : un lien de galerie se
// transfere a la famille.
//
//   GET  ?g=JETON                 : la galerie (photos, formule, selection)
//   GET  ?g=JETON&t=p001          : la vignette d'une photo
//   GET  ?g=JETON&v=p001          : l'apercu d'une photo
//   POST ?g=JETON {action:"coeurs", coeurs, notes}     : garde les coeurs en cours
//                                                       (et les demandes de retouche)
//   POST ?g=JETON {action:"valider", coeurs, notes, tirages, adresse, paiement}
//
// LE PRIX EST CALCULE ICI, PAS RECU DU NAVIGATEUR : la page n'envoie que des
// identifiants de photos et des quantites. Une commande a payer devient un
// lien de paiement, et suit le chemin de tous les liens jusqu'a la facture.
import Stripe from "stripe";
import { galerieStore, lireGalerie, enregistrer, vuePublique, estExpiree, normaliserJeton, completerFormats,
         idPhotoValide, coeursPropres, notesPropres, photosEnPlus, tiragesParTaille, texteSelection, autresEnvois,
         quotaRestant, nomFormuleDe, PHOTOS_MAX_GALERIE, monteesPossibles, photosPropres, produitsPropres } from "../mbs-galeries.mjs";
import { calculerPanier, lignesAutresEnvois, grillePublique, TAILLES, PHOTOS_MAX, TIRAGES_MAX, finitionPropre, inclusPropre,
         lignesProduits, COFFRET, ALBUM_GALERIE, PRODUITS_EN_VENTE } from "../mbs-panier.mjs";
import { lienStore, creerLien, memoriserPanier, LIEN_MIN, LIEN_MAX, LIEN_SEUIL_3X } from "../mbs-liens.mjs";
import { ouvrirSessionPanier } from "../mbs-paiement-panier.mjs";
import { porteFermee, noterEchec, LIMITE_CODES } from "../mbs-garde.mjs";
import { crmStore, loadData, uid } from "../mbs-lib.mjs";
import { notifyAll } from "../push-lib.mjs";
import { marqueDe } from "../marques.mjs";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" }
});

const MESSAGE_TROP = "Trop d'essais avec des liens inconnus. Réessayez dans une heure, ou appelez le 06 47 76 54 17.";
/* La page Matt la Photo passe par /galerie-cliente : pas de telephone. */
const MESSAGE_TROP_MLP = "Trop d'essais avec des liens inconnus. Réessayez dans une heure, ou écrivez-moi à mattlaphototiktok@gmail.com.";

export default async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const url = new URL(request.url);
  const jeton = normaliserJeton(url.searchParams.get("g"));
  const store = galerieStore();

  /* ---------- les images ----------
     Une seule lecture : l'image elle-meme. Pas de lecture de la galerie ni
     du compteur d'essais, pour que 400 vignettes ne coutent pas 1 200
     operations. Une galerie expiree a de toute facon ete effacee. Cache
     navigateur d'une semaine, prive : une cliente qui revient ne
     retelecharge rien, et aucun cache partage ne garde ses photos. */
  const t = url.searchParams.get("t"), v = url.searchParams.get("v");
  if (request.method === "GET" && (t || v)) {
    const id = t || v;
    if (jeton.length !== 16 || !idPhotoValide(id)) return new Response("", { status: 404, headers: cors });
    let buf = null;
    try { buf = await store.get((t ? "t-" : "v-") + jeton + "-" + id, { type: "arrayBuffer" }); } catch (e) {}
    if (!buf) return new Response("", { status: 404, headers: cors });
    return new Response(buf, { headers: { ...cors, "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=604800, immutable" } });
  }

  /* ---------- la galerie ---------- */
  if (await porteFermee("galerie", request, LIMITE_CODES))
    return json({ ok: false, erreur: "trop", message: url.pathname.startsWith("/galerie-cliente") ? MESSAGE_TROP_MLP : MESSAGE_TROP }, 429);
  const g = await lireGalerie(store, jeton);
  if (!g) {
    await noterEchec("galerie", request, LIMITE_CODES);
    return json({ ok: false, erreur: "introuvable" }, 404);
  }
  if (estExpiree(g)) return json({ ok: false, erreur: "expiree" }, 410);
  /* Matt est encore en train de deposer les photos. */
  if (g.statut === "preparation") return json({ ok: false, erreur: "preparation" }, 409);

  if (request.method === "GET") {
    /* La premiere ouverture : Matt sait ainsi que le lien a ete vu. Sauf
       son propre apercu depuis le CRM (&apercu=1), qui ne doit pas faire
       croire que la cliente est passee. */
    let change = false;
    if (!g.vueAt && url.searchParams.get("apercu") !== "1") { g.vueAt = Date.now(); change = true; }
    /* Une galerie preparee avant le 20/10/2026 : ses formats, lus une fois. */
    try { if (await completerFormats(store, g)) change = true; } catch (e) {}
    if (change) { try { await enregistrer(store, g); } catch (e) {} }
    return json({ ok: true, galerie: vuePublique(g), grille: grillePublique() });
  }
  if (request.method !== "POST") return json({ ok: false, erreur: "methode" }, 405);

  let corps = {};
  try { corps = await request.json(); } catch (e) {}

  /* Une selection validee, et payee s'il y avait a payer, ne se modifie
     plus en ligne : Matt a peut-etre deja commence les retouches. Une
     selection en attente de paiement, elle, peut encore changer. */
  const verrouillee = g.selection && !g.selection.enAttente;
  /* Ce qui reste compris : tout le total, sauf dans une galerie a deux
     seances ou un premier choix en a deja pris une part. */
  const restant = quotaRestant(g);
  const plafond = restant + PHOTOS_MAX;

  /* ---------- les coeurs en cours ----------
     Gardes cote serveur au fil du choix : la cliente retrouve sa selection
     sur son telephone comme sur son ordinateur, et la famille voit les
     memes coeurs. */
  if (corps.action === "coeurs") {
    if (verrouillee) return json({ ok: false, erreur: "validee" }, 409);
    g.coeurs = coeursPropres(g, corps.coeurs).slice(0, g.quota ? plafond : PHOTOS_MAX_GALERIE);
    /* Une page d'avant (sans demandes) ne doit pas effacer celles deja ecrites. */
    g.notes = notesPropres(g, corps.notes !== undefined ? corps.notes : g.notes, g.coeurs);
    await enregistrer(store, g);
    return json({ ok: true, coeurs: g.coeurs });
  }

  /* ---------- passer a la formule superieure (18/12/2026, Matt) ----------
     Avant d'avoir valide sa selection. Elle regle la difference ; c'est le
     webhook qui applique la formule, une fois le paiement confirme. */
  if (corps.action === "monter") {
    if (verrouillee) return json({ ok: false, erreur: "validee", messages: ["Votre sélection est déjà envoyée. Pour changer de formule, appelez-moi au 06 47 76 54 17."] }, 409);
    const m = monteesPossibles(g).find(x => x.vers === String(corps.vers || "") && x.seance === String(corps.seance || ""));
    if (!m) return json({ ok: false, erreur: "montee", messages: ["Cette formule n'est pas proposée pour votre galerie."] }, 400);
    const secretM = marqueDe(g.marque).stripeSecret();
    if (!secretM) return json({ ok: false, erreur: "stripe", messages: ["Le paiement en ligne n'est pas encore disponible. Appelez-moi au 06 47 76 54 17."] }, 503);
    const lstoreM = lienStore();
    const nomSeance = m.seance ? (m.seance === "grossesse" ? " (séance grossesse)" : " (séance naissance)") : "";
    const libelleM = "Passage à la formule " + m.nom + nomSeance;
    /* Un lien a une seule « marche » : la montee, a son prix. */
    const lienM = await creerLien(lstoreM, { clientId: g.clientId, prenom: g.prenom, nom: g.nom, email: g.email,
      montant: m.prix, libelle: libelleM, extras: {}, now: Date.now() });
    if (!lienM) return json({ ok: false, erreur: "lien" }, 500);
    lienM.galerie = g.jeton; lienM.marque = g.marque || "mybabyshoot";
    lienM.montee = { seance: m.seance, vers: m.vers, de: m.de };
    await lstoreM.setJSON("l-" + lienM.code, lienM);
    const panierM = { lignes: [{ cle: "formule", libelle: libelleM,
      detail: (m.quota ? m.quota + " photos retouchées comprises" : "toutes les plus belles photos retouchées") + (m.brutes ? ", et toutes les photos brutes" : ""),
      quantite: 1, montant: m.prix }], total: m.prix, adresse: null, erreurs: [] };
    const troisFoisM = String(corps.paiement || "") === "3x" && m.prix >= LIEN_SEUIL_3X;
    try {
      const site = marqueDe(g.marque).site();
      const session = await ouvrirSessionPanier(new Stripe(secretM), { lien: lienM, panier: panierM, troisFois: troisFoisM, site,
        retourOk: site + "/galerie.html?g=" + g.jeton + "&montee=1", retourAnnule: site + "/galerie.html?g=" + g.jeton });
      await memoriserPanier(lstoreM, lienM, session.id, panierM);
      return json({ ok: true, url: session.url });
    } catch (e) {
      return json({ ok: false, erreur: "stripe", message: String((e && e.message) || e) }, 502);
    }
  }

  if (corps.action !== "valider") return json({ ok: false, erreur: "action" }, 400);
  if (verrouillee) return json({ ok: false, erreur: "validee" }, 409);

  const coeurs = coeursPropres(g, corps.coeurs);
  const enPlus = photosEnPlus(g, coeurs.length);
  if (g.quota && enPlus > PHOTOS_MAX) {
    return json({ ok: false, erreur: "trop_de_photos", messages: ["Vous pouvez choisir jusqu'à "
      + plafond + " photos : " + restant + " comprises dans votre formule, et " + PHOTOS_MAX + " en plus."] }, 400);
  }
  const tir = tiragesParTaille(g, corps.tirages, TAILLES);
  const aSonPapier = Object.keys(tir.totaux).length > 0;
  /* Les tirages envoyes a d'autres personnes, chacun a son adresse. */
  const autres = autresEnvois(g, corps.envois, TAILLES);
  if (autres.erreurs.length) return json({ ok: false, erreur: "incomplet", messages: autres.erreurs }, 400);
  const aDuPapier = aSonPapier || autres.envois.length > 0;
  /* Le panier ramene chaque taille a TIRAGES_MAX sans rien dire : 40 tirages
     demandes en 20 x 30 en auraient fait payer 30. On refuse plutot. Le
     plafond vaut pour la commande entiere, tous envois confondus. */
  const parTaille = { ...tir.totaux };
  autres.envois.forEach(e => Object.entries(e.totaux).forEach(([k, n]) => { parTaille[k] = (parTaille[k] || 0) + n; }));
  const tropDe = TAILLES.filter(t => (parTaille[t.cle] || 0) > TIRAGES_MAX);
  if (tropDe.length) {
    return json({ ok: false, erreur: "trop_de_tirages", messages: tropDe.map(t =>
      "Au plus " + TIRAGES_MAX + " tirages en " + t.nom + " par commande. Pour davantage, " + (marqueDe(g.marque).tel ? "appelez Matteo au 06 47 76 54 17" : marqueDe(g.marque).contact) + ".") }, 400);
  }
  /* LE COFFRET EN BOIS ET L'ALBUM (18/12/2026). Pris maintenant (achat), ou
     deja regles a la reservation (g.produitsInclus) : elle choisit leurs
     photos ici. Coffret : 15 photos 13 x 18 comprises, 1,90 EUR la photo en
     plus. Album : entre 25 et 50 photos. Envoi offert pour les deux. */
  const inclusP = produitsPropres(g.produitsInclus);
  /* Pas encore en vente (PRODUITS_EN_VENTE, mbs-panier) : seul un produit
     deja regle a la reservation garde le choix de ses photos. */
  const veut = (PRODUITS_EN_VENTE && corps.produits && typeof corps.produits === "object") ? corps.produits : {};
  const produits = {};
  if (veut.coffret || inclusP.coffret) {
    const ph = photosPropres(g, corps.photosCoffret, COFFRET.photos + COFFRET.enPlusMax);
    if (veut.coffret && !inclusP.coffret && !ph.length)
      return json({ ok: false, erreur: "incomplet", messages: ["Choisissez les photos de votre coffret en bois."] }, 400);
    produits.coffret = { photos: ph, inclus: !!inclusP.coffret, achat: !inclusP.coffret };
  }
  if (veut.album || inclusP.album) {
    const ph = photosPropres(g, corps.photosAlbum, ALBUM_GALERIE.photosMax + 1);
    if ((ph.length || !inclusP.album) && (ph.length < ALBUM_GALERIE.photosMin || ph.length > ALBUM_GALERIE.photosMax))
      return json({ ok: false, erreur: "incomplet", messages: ["Choisissez entre " + ALBUM_GALERIE.photosMin + " et " + ALBUM_GALERIE.photosMax
        + " photos pour votre album (vous en avez choisi " + ph.length + ")."] }, 400);
    produits.album = { photos: ph, inclus: !!inclusP.album, achat: !inclusP.album };
  }
  const aProduit = !!(produits.coffret || produits.album);

  if (!coeurs.length && !aDuPapier && !aProduit && g.quota) {
    return json({ ok: false, erreur: "vide", messages: ["Choisissez vos photos avant de valider."] }, 400);
  }

  /* Le papier des tirages (18/12/2026) : satine ou brillant, pour toute la
     commande. Une page d'avant ne l'envoie pas : la commande passe quand
     meme, sans papier precise (Matt le demandera). */
  const finition = aDuPapier ? finitionPropre(corps.finition) : "";

  /* Les tirages DEJA REGLES a la reservation (18/12/2026) : ils sont
     deduits, taille par taille, de ce qu'elle commande ; seul le reste se
     paie. Leur envoi aussi a deja ete paye : pas de second port. */
  const inclus = inclusPropre(g.tiragesInclus);
  const aInclus = Object.keys(inclus).length > 0;
  const payants = {}, compris = {};
  let nbCompris = 0;
  Object.entries(tir.totaux).forEach(([cle, n]) => {
    const c = Math.min(n, inclus[cle] || 0);
    compris[cle] = c; nbCompris += c;
    if (n - c > 0) payants[cle] = n - c;
  });
  const aPayer = Object.keys(payants).length > 0;
  /* Les numeros, pour Matt et la facture : toutes les photos de la taille,
     avec la part deja reglee. */
  const numeros = {};
  Object.entries(tir.numeros).forEach(([cle, t]) => {
    numeros[cle] = t + (compris[cle] ? " (dont " + compris[cle] + " déjà réglé" + (compris[cle] > 1 ? "s" : "") + ")" : "");
  });
  /* Ce qui reste regle mais sans photo : Matt devra le lui demander. */
  const sansPhoto = TAILLES.filter(t => (inclus[t.cle] || 0) > (compris[t.cle] || 0))
    .map(t => { const n = inclus[t.cle] - (compris[t.cle] || 0); return n + " tirage" + (n > 1 ? "s" : "") + " " + t.nom + " déjà réglé" + (n > 1 ? "s" : ""); });

  /* Le panier du comptoir, recalcule ici. Les photos comprises dans la
     formule n'y entrent pas : elles sont deja payees. */
  const panierSien = calculerPanier({
    formules: [],
    extras: { photos: enPlus > 0, tirages: aPayer },
    choix: { photos: enPlus, tirages: payants, numeros, adresse: corps.adresse, finition, sansEnvoi: aInclus || aProduit }
  });
  if (panierSien.erreurs.length) return json({ ok: false, erreur: "incomplet", messages: panierSien.erreurs }, 400);
  /* Seulement des tirages deja regles : rien a payer, mais l'adresse reste
     indispensable pour les poster. */
  let adresseSienne = panierSien.adresse;
  if ((aSonPapier || aProduit) && !adresseSienne) {
    const a = (corps.adresse && typeof corps.adresse === "object") ? corps.adresse : {};
    const p = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
    adresseSienne = { nom: p(a.nom, 80), ligne1: p(a.ligne1, 120), ligne2: p(a.ligne2, 120), cp: p(a.cp, 12), ville: p(a.ville, 80) };
    const manque = [];
    if (!adresseSienne.nom) manque.push("Indiquez le nom inscrit sur la boîte aux lettres.");
    if (!adresseSienne.ligne1) manque.push("Indiquez l'adresse postale.");
    if (!adresseSienne.cp || !adresseSienne.ville) manque.push("Indiquez le code postal et la ville.");
    if (manque.length) return json({ ok: false, erreur: "incomplet", messages: manque }, 400);
  }
  /* Les autres envois s'ajoutent en lignes du meme panier : un seul
     paiement, une seule facture, un seul rappel. */
  const nomP = Object.fromEntries(g.photos.map(p => [p.id, p.nom]));
  const lignesP = lignesProduits({
    coffret: produits.coffret ? { ...produits.coffret, photos: produits.coffret.photos.length, numeros: produits.coffret.photos.map(id => nomP[id]).join(", ") } : null,
    album: produits.album ? { ...produits.album, photos: produits.album.photos.length, numeros: produits.album.photos.map(id => nomP[id]).join(", ") } : null });
  const lignesAutres = [...lignesP, ...lignesAutresEnvois(autres.envois, finition)];
  /* L'adresse suit le paiement meme quand seuls des tirages deja regles
     partent : le rappel de Matt la reprend (« À POSTER À »). */
  const panier = { ...panierSien, adresse: adresseSienne || panierSien.adresse, lignes: [...panierSien.lignes, ...lignesAutres],
                   total: Math.round((panierSien.total + lignesAutres.reduce((s, l) => s + l.montant, 0)) * 100) / 100 };
  if (panier.total > LIEN_MAX)
    return json({ ok: false, erreur: "trop_haut", messages: ["Ce total dépasse ce qui peut être réglé en ligne. " + (marqueDe(g.marque).tel ? "Appelez Matteo au 06 47 76 54 17." : "Écrivez-moi à mattlaphototiktok@gmail.com.")] }, 400);

  const now = Date.now();
  const tiragesTexte = Object.entries(numeros)
    .map(([cle, n]) => ((TAILLES.find(x => x.cle === cle) || {}).nom || cle) + " : " + n).join("\n");
  const adr = adresseSienne;
  const adresseTexte = adr
    ? [adr.nom, adr.ligne1, adr.ligne2, [adr.cp, adr.ville].filter(Boolean).join(" ")].filter(Boolean).join("\n")
    : "";

  /* Une selection en attente de paiement, puis modifiee : le lien d'avant
     ne doit plus etre payable, sinon deux commandes pourraient aboutir. */
  const lstore = lienStore();
  if (g.selection && g.selection.enAttente && g.selection.lienCode) {
    try {
      const ancien = await lstore.get("l-" + g.selection.lienCode, { type: "json" });
      if (ancien && ancien.statut !== "paye") { ancien.statut = "annule"; await lstore.setJSON("l-" + ancien.code, ancien); }
    } catch (e) {}
  }

  const notes = notesPropres(g, corps.notes !== undefined ? corps.notes : g.notes, coeurs);
  g.coeurs = coeurs; g.notes = notes;
  g.selection = {
    coeurs, notes, tirages: corps.tirages && typeof corps.tirages === "object" ? corps.tirages : {},
    tiragesTexte, adresse: adr, adresseTexte, finition,
    /* Les tirages deja regles a la reservation, et ceux encore sans photo. */
    dejaRegles: nbCompris, inclusSansPhoto: sansPhoto.join(", "),
    produits: aProduit ? produits : null,
    envois: autres.envois.map(e => ({ adresse: e.adresse, adresseTexte: e.adresseTexte,
                                      tirages: e.tirages, tiragesTexte: e.tiragesTexte, nb: e.nb })),
    enPlus, comprises: g.quota ? Math.min(coeurs.length, restant) : 0, montant: panier.total, at: now,
    enAttente: panier.total > 0, paye: false, lienCode: "",
  };

  /* ---------- rien a payer : la selection part tout de suite ---------- */
  if (panier.total <= 0) {
    g.statut = "choisie";
    await enregistrer(store, g);
    await prevenirMatt(g, now);
    return json({ ok: true, valide: true, galerie: vuePublique(g) });
  }

  /* Le plancher des liens (10 EUR) protege Matt d'une faute de frappe ; ici
     le total est calcule par le serveur : une photo de coffret en plus
     (1,90 EUR) doit pouvoir se payer. Stripe accepte des 0,50 EUR. */
  if (panier.total < 1)
    return json({ ok: false, erreur: "trop_bas", messages: ["Le paiement en ligne commence à 1 €. Appelez-moi au 06 47 76 54 17."] }, 400);

  /* Le compte Stripe de la marque (Matt la Photo a le sien), sans repli. */
  const secret = marqueDe(g.marque).stripeSecret();
  if (!secret) return json({ ok: false, erreur: "stripe", messages: ["Le paiement en ligne n'est pas encore disponible. " + (marqueDe(g.marque).tel ? "Appelez-moi au 06 47 76 54 17" : "Écrivez-moi à mattlaphototiktok@gmail.com") + ", je vous envoie un lien."] }, 503);

  /* ---------- a payer : la commande devient un lien de paiement ----------
     Le webhook le traitera comme tous les liens (facture, recette, rappel
     des tirages) et reconnaitra la galerie grace au champ "galerie". */
  const lien = await creerLien(lstore, {
    clientId: g.clientId, prenom: g.prenom, nom: g.nom, email: g.email,
    /* tirages : aussi pour le coffret et l'album (un lien doit proposer
       quelque chose, sinon il n'est pas cree). */
    montant: 0, libelle: "Galerie", extras: { photos: enPlus > 0, tirages: aDuPapier || aProduit }, now
  });
  if (!lien) return json({ ok: false, erreur: "lien" }, 500);
  lien.galerie = g.jeton;
  /* La marque suit la galerie jusqu'a la facture et au mail de reglement. */
  lien.marque = g.marque || "mybabyshoot";
  await lstore.setJSON("l-" + lien.code, lien);

  g.selection.lienCode = lien.code;
  g.statut = "attente_paiement";
  await enregistrer(store, g);

  const troisFois = String(corps.paiement || "") === "3x" && panier.total >= LIEN_SEUIL_3X;
  try {
    const site = marqueDe(g.marque).site();
    const session = await ouvrirSessionPanier(new Stripe(secret), {
      lien, panier, troisFois, site,
      retourOk: site + "/galerie.html?g=" + g.jeton + "&ok=1",
      retourAnnule: site + "/galerie.html?g=" + g.jeton
    });
    await memoriserPanier(lstore, lien, session.id, panier);
    return json({ ok: true, url: session.url });
  } catch (e) {
    return json({ ok: false, erreur: "stripe", message: String((e && e.message) || e) }, 502);
  }
};

/* Une selection sans rien a payer : le webhook n'interviendra jamais, c'est
   donc ici que Matt est prevenu. Un rappel plutot qu'une simple
   notification : une notification se rate, un rappel reste jusqu'a ce
   qu'il le coche. */
async function prevenirMatt(g, now) {
  const nom = [g.prenom, g.nom].filter(Boolean).join(" ") || "Une cliente";
  try {
    const store = crmStore();
    const data = await loadData(store);
    data.taches = data.taches || [];
    data.taches.push({
      id: uid(), done: false,
      title: "Galerie : sélection de " + nom,
      dueDate: new Date(now).toISOString().slice(0, 10),
      priority: "Haute", clientId: g.clientId || "",
      notes: texteSelection(g) + "\n\nLes miniatures et les numéros : CRM > Galeries.",
      galerie: g.jeton
    });
    data.t = now;
    await store.setJSON("data", data);
  } catch (e) {}
  try {
    const s = g.selection, n = s.coeurs.length;
    await notifyAll("Sélection reçue · " + nom,
      n + " photo" + (n > 1 ? "s" : "") + " choisie" + (n > 1 ? "s" : "")
      + (g.quota ? " (" + s.comprises + " comprise" + (s.comprises > 1 ? "s" : "") + (s.enPlus ? ", " + s.enPlus + " en plus" : "")
                   + (nomFormuleDe(g) ? ", " + nomFormuleDe(g) : "") + ")" : "") + ".", "/");
  } catch (e) {}
}

/* Deux adresses, la meme fonction : la neutre sert la page de Matt la
   Photo, qui ne doit rien laisser voir de Mybabyshoot (24/10/2026). */
export const config = { path: ["/.netlify/functions/mbs-galerie-cliente", "/galerie-cliente"] };
