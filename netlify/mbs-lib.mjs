// netlify/mbs-lib.mjs
// Bibliotheque partagee pour la reservation Mybabyshoot (brand "mybabyshoot").
// Additif au CRM : on lit et ecrit le meme store Netlify Blobs "studio-crm"
// (cle "data"), mais on ne touche qu'aux enregistrements brand "mybabyshoot".
import { getStore } from "@netlify/blobs";

export const STORE_NAME = "studio-crm";
export const DATA_KEY   = "data";
export const BRAND      = "mybabyshoot";
export const PLACE      = "Studio, 16 chemin du Buisset, 69350 La Mulatière";

// Ouverture : lundi (1) au samedi (6). Le dimanche (0) a ses propres regles : DIMANCHES_DECEMBRE, puis DIMANCHES.
export const OPEN_DAYS = [1, 2, 3, 4, 5, 6];
// Creneaux fixes proposes chaque jour ouvre.
export const SLOTS = ["10:30", "14:30", "18:00"];
/* Le dimanche, pas de matin (Matt, 25/12/2026 : « uniquement le creneau de 14h30 et 18h »). SLOTS reste la liste de tous
   les creneaux possibles : une seance deja posee un dimanche a 10 h 30 garde sa place.
   A garder identique a MBS_SLOTS_DIMANCHE dans index.html (CRM). Le site, lui, recoit ses heures d'ici. */
export const SLOTS_DIMANCHE = ["14:30", "18:00"];
export function creneauxDuJour(date){ return weekdayOf(date) === 0 ? SLOTS_DIMANCHE : SLOTS; }
// Delai minimum avant une seance : on ne propose pas les dates trop proches.
export const MIN_LEAD_DAYS = 1;
// Horizon de reservation : on propose les creneaux jusqu'a X jours en avant.
// Une annee complete de reservation. A 90 jours, plus rien n'etait
// reservable au-dela de trois mois : les clientes qui s'y prennent tot,
// typiquement en debut de grossesse, ne trouvaient aucune date.
export const HORIZON_DAYS = 365;
/* Duree du verrou pose sur le CRENEAU pendant le paiement. Au dela, il se
   relibere et quelqu'un d'autre peut le prendre.

   3 minutes, choisi par Matt : passe ce delai, celle qui n'a pas paye a
   sans doute abandonne, et garder la case fermee plus longtemps fait
   perdre des reservations.

   Contrepartie assumee : une carte avec validation par la banque, ou un
   dossier Klarna, depasse facilement 3 minutes. Si le creneau est repris
   entre-temps et que la premiere paie quand meme, les deux sont
   encaissees. mbs-webhook detecte ce cas, marque la seance "CRÉNEAU EN
   DOUBLE" et pose une tache en priorite haute le jour meme. */
export const LOCK_TTL_MS = 3 * 60 * 1000;

/* La reservation du CODE d'un bon cadeau, elle, reste longue. Elle ne
   bloque rien pour personne d'autre que la porteuse du code, et la
   raccourcir laisserait deux personnes utiliser le meme bon : au webhook,
   consumeCoupon avale l'erreur du second passage sans rien dire. */
export const COUPON_TTL_MS = 20 * 60 * 1000;

// Acompte selon le total compose : 190 euros des 590 euros, sinon 90.
/* Avec la grille 2027 (voir GRILLE_2027), le seuil passe a 580 : c'est le prix du pack Confort + Confort, dont
   l'acompte reste ainsi de 190 euros. Matt la Photo (mlp-resa) ne passe pas de grille et garde 590. */
export function acompteFor(total, grille = ""){
  return Number(total) >= (grille === "2027" ? GRILLE_2027.seuilAcompte : 590) ? 190 : 90;
}

/* ---------------------------------------------------------------
   TARIFS DES SEANCES

   C'est ici la reference. Le navigateur affiche un prix, il ne le
   decide pas : le serveur recalcule toujours a partir de la formule
   choisie. Sans ca, n'importe qui pouvait annoncer le montant de son
   choix au moment de payer.

   A garder identique a GAMMES dans "1 - Site Mybabyshoot/js/app.js".
   Si les deux divergent, la reservation est refusee avec un message
   demandant de recharger la page, plutot que de facturer autre chose
   que ce que la cliente a vu.
   --------------------------------------------------------------- */
import { prixTirages, PRODUITS_EN_VENTE } from "./mbs-panier.mjs";

export const PRIX_PHOTO_SUPP = 15;
export const PRIX_ALBUM = 190; /* 190 EUR depuis le 18/12/2026 (Matt) ; app.js doit dire pareil */
/* Le coffret en bois (18/12/2026, Matt) : 150 EUR, 15 photos imprimees en
   13 x 18 comprises (choisies dans la galerie, 1,90 EUR la photo en plus),
   envoi offert. Le meme prix dans PRIX.coffret (js/app.js du site) et dans
   COFFRET (mbs-panier.mjs, pour la galerie). */
export const PRIX_COFFRET = 150;
/* LE MINI-SHOOT REMPLACE L'ESSENTIELLE (demande de Matt, 30/11/2026).
   Matt : « j'ai un manque a gagner, le fait d'offrir toutes les photos
   brutes sur absolument toutes les formules ». La premiere formule ne
   comprend donc plus les photos brutes : 5 photos retouchees, c'est tout.
   Les brutes sont offertes a partir de la Confort. Meme prix (290), meme
   seance, meme duree : seul le contenu change, et le NOM, pour que Matt
   sache d'un coup d'oeil qui a droit aux brutes.
   - "minishoot" : la formule vendue aujourd'hui, SANS les brutes.
   - "essentielle" : l'ancienne, AVEC les brutes. Elle n'est plus vendue mais
     reste acceptee : des bons cadeaux, des liens a prix convenu et des
     pages encore ouvertes la portent, et ce qui a ete promis reste du.
   Rien a voir avec le "mini" de OFFRE_MINI (97 euros, 45 minutes, les
   dimanches de decembre), retire le 13/11/2026 et jamais vendu. */
export const TARIFS = {
  simple: { minishoot: 290, essentielle: 290, confort: 390, prestige: 490 },
  /* Les trois anciens packs a formule unique. Ils ne sont plus vendus, mais
     des bons cadeaux les portent encore : une reservation qui en presente un
     doit continuer de passer. */
  duo:    { essentiel: 590, confort: 690, prestige: 890 }
};

/* LA GRILLE 2027 (demande de Matt, 25/12/2026) : elle prend le relais TOUTE SEULE le 26 decembre 2026 a 0 h, heure
   de Paris, au moment ou s'arrete l'offre de Noel (REMISE_NOEL). Avant cette date, TARIFS ; apres, celle-ci.
   - grossesse et bebe : 190, 290, 390 ; naissance : 250, 350, 450. « Ce n'est pas le meme temps, ce n'est pas les
     memes efforts » : une naissance est plus chere, et rien ne doit laisser croire le contraire ;
   - le pack : la somme des deux seances, moins 60 euros (a la place des 12,5 %) ;
   - les ecarts entre formules restent de 100 euros : les passages en formule superieure (mbs-galeries) ne changent pas.
   `grille` voyage dans les metadonnees Stripe et dans les liens a prix convenu : une facture se refait avec la grille
   du jour de la commande. Vide = l'ancienne (TARIFS).
   A garder identique a GRILLE_2027 dans js/app.js (site) et dans l'index.html du CRM. */
export const GRILLE_2027 = {
  depuis: "2026-12-26",
  autres:    { minishoot: 190, essentielle: 190, confort: 290, prestige: 390 },
  naissance: { minishoot: 250, essentielle: 250, confort: 350, prestige: 450 },
  remisePack: 60,
  seuilAcompte: 580
};
export function grilleDuJour(jour = todayISOParis()){ return jour >= GRILLE_2027.depuis ? "2027" : ""; }
/* Le prix d'une seance seule, selon son type. undefined si la formule n'existe pas. */
export function tarifSeance(gamme, type, grille = grilleDuJour()){
  const g = String(gamme || "");
  if (grille !== "2027") return TARIFS.simple[g];
  return (type === "naissance" ? GRILLE_2027.naissance : GRILLE_2027.autres)[g];
}
/* Le prix d'un bon cadeau : `offre` vient de GIFT_OFFRES (mbs-coupons). Les anciens packs a formule unique et le
   mini-shoot de Noel gardent leur prix a eux. */
export function prixBon(offre, seance, { noel = false, grille = grilleDuJour() } = {}){
  const p = /^duo-(minishoot|essentielle|confort|prestige)-(minishoot|essentielle|confort|prestige)$/.exec(offre.id);
  if (p) return prixPaireDuo(p[1], p[2], { noel, grille }).prix;
  const t = offre.duo ? undefined : tarifSeance(offre.id, seance, grille);
  return t ? t - (noel ? REMISE_NOEL.montant : 0) : offre.prix;
}

/* Le pack deux seances : une formule par seance, et la remise sur le total.
   L'arrondi descend a la dizaine inferieure, pour ne pas afficher 663 euros
   et pour que la cliente paie toujours un peu moins que les 15 % promis. */
export const REMISE_DUO = 0.125;
/* Les formules ACCEPTEES (l'ancienne Essentielle comprise, voir TARIFS). */
export const GAMMES_DUO = ["minishoot", "essentielle", "confort", "prestige"];
/* Le nom de chaque formule, tel qu'il s'ecrit dans la fiche, sur la facture
   et dans les mails. Un seul endroit : mbs-webhook et mbs-invoice le lisent. */
export const NOM_GAMME = { minishoot: "Mini-shoot", essentielle: "Essentielle", confort: "Confort", prestige: "Prestige" };
/* Les photos brutes sont-elles comprises ? Tout sauf le Mini-shoot. */
export const brutesComprises = (g) => !!NOM_GAMME[String(g || "")] && g !== "minishoot";
/* Ce que la fiche du CRM doit dire en clair, avant que Matt prepare la
   galerie : ce que la formule comprend, et surtout ce qu'elle ne comprend pas. */
export const PRECISION_GAMME = {
  minishoot: "5 photos retouchées, SANS les photos brutes",
  essentielle: "ancienne formule : 5 photos retouchées + les photos brutes"
};
/* 30/12/2026 (Matt : « c'est galère de voir l'offre qu'ils ont choisie ») : la
   formule se range aussi dans un champ de la seance, pas seulement dans ses
   notes. Le CRM l'affiche en etiquette partout (offreDe dans index.html).
   Les cles sont celles des galeries : "mini" est le Mini-shoot d'aujourd'hui,
   "noel" l'ancien mini-shoot special Noel (la gamme "mini" du site). */
const CLE_OFFRE = { minishoot: "mini", essentielle: "essentielle", confort: "confort", prestige: "prestige", mini: "noel" };
export function champsFormule({ type, gamme, duo }) {
  if (type === "duo") {
    const [g, n] = String(duo || "").split("+").map(x => CLE_OFFRE[x]);
    return g && n ? { formules: { grossesse: g, naissance: n } } : {};
  }
  return CLE_OFFRE[gamme] ? { formule: CLE_OFFRE[gamme] } : {};
}
/* Le meme champ, depuis le NOM porte par un bon cadeau ou un code :
   « Confort », « Pack 2 séances . Confort puis Prestige », « Duo Essentiel ». */
export function champsFormuleNom(nom, type) {
  const cles = (String(nom || "").match(/mini-shoot sp[ée]cial no[ëe]l|mini-shoot|essentiel(?:le)?|confort|prestige/gi) || [])
    .map(m => /^mini.*no/i.test(m) ? "noel" : /^mini/i.test(m) ? "mini" : /^ess/i.test(m) ? "essentielle" : m.toLowerCase());
  if (!cles.length) return {};
  return type === "duo" ? { formules: { grossesse: cles[0], naissance: cles[1] || cles[0] } } : { formule: cles[0] };
}
export function prixPaireDuo(grossesse, naissance, { noel = false, grille = grilleDuJour() } = {}){
  const a = tarifSeance(grossesse, "grossesse", grille);
  const b = tarifSeance(naissance, "naissance", grille);
  if (!a || !b) return null;
  const plein = a + b;
  /* Noel 2026 (demande de Matt) : pendant l'offre, le pack passe aux prix de
     Noel, 100 euros de moins sur chaque seance, A LA PLACE de la remise de
     12,5 %. Rien d'autre : les 5 photos imprimees offertes sont retirees
     (Matt, 16/11/2026 : pas de cadeau en plus sur les packs). Meme regle
     dans app.js. */
  if (noel) return { plein, prix: plein - 2 * REMISE_NOEL.montant, remise: 2 * REMISE_NOEL.montant, noel: true };
  if (grille === "2027") return { plein, prix: plein - GRILLE_2027.remisePack, remise: GRILLE_2027.remisePack };
  /* Arrondi au centime avant de descendre a la dizaine : sans lui, un
     produit tombant pile sur une dizaine peut valoir 629,9999999 en
     binaire et faire perdre 10 euros. */
  const prix  = Math.floor(Math.round(plein * (1 - REMISE_DUO)) / 10) * 10;
  return { plein, prix, remise: plein - prix };
}

/* LE MINI-SHOOT DU DIMANCHE (demande de Matt, 02/11/2026) : 97 euros,
   45 minutes, 5 photos retouchees, SANS les photos brutes (choix de Matt).
   Le studio est ferme le dimanche : Matt ouvre les quatre dimanches de
   decembre pour cette offre seulement, et elle ne se prend que ces jours-la.
   Grossesse, naissance (tres court pour un nouveau-ne, le site le dit),
   bebe ou famille. Paye en entier a la reservation. Ouvert avec l'habillage
   de Noel, reservation jusqu'au 26 decembre (la derniere seance est le 27).
   Ne se cumule avec aucun code ni bon. Il s'offre en bon cadeau (achete
   pendant l'offre, valable 18 mois en semaine : choix de Matt).
   Hors de TARIFS.simple pour ne pas entrer dans le pack ni dans les bons.
   A garder identique a OFFRE_MINI et GAMMES.mini dans app.js. */
/* RETIRE PAR MATT LE 13/11/2026 (active: false) : « si on vous prend une offre a 390 euros, vous pouvez bien nous la
   placer un dimanche, vu que vous prenez quelqu'un qui paie beaucoup moins cher ». A la place, les dimanches de
   decembre s'ouvrent a toutes les formules avec un supplement (DIMANCHES_DECEMBRE). Le mini-shoot ne s'affiche plus,
   ne se reserve plus et son bon ne s'achete plus (mbs-availability, mbs-checkout, mbs-gift lisent `active`). Le code
   reste en sommeil : pour le rallumer, active: true ici ET offreMiniActive() dans le js/app.js du site. */
export const OFFRE_MINI = {
  active: false,
  id: "mini", nom: "Mini-shoot spécial Noël", prix: 97, retouches: 5, duree: 45,
  dimanches: ["2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27"],
  creneaux: ["10:00", "11:00", "12:00", "14:00", "15:00", "16:00", "17:00"],
  types: ["grossesse", "naissance", "bebe", "famille"]
};

/* LES PRIX DE NOEL (demande de Matt, 02/11/2026 ; sans code depuis le meme
   jour) : pendant l'offre, 100 euros de moins sur chaque seance unique
   (grossesse, naissance, bebe, famille) et sur son bon cadeau, appliques
   d'office et affiches prix barre sur le site. Le pack a ses propres prix
   de Noel (prixPaireDuo). Ce qui compte, c'est la date de la COMMANDE :
   reservee ou achetee jusqu'au 25 decembre inclus (Matt a avance la fin d'un jour, le 26/12/2026), la seance peut avoir
   lieu en mars. Le 26, place a la grille 2027.
   La remise demarre quand Matt allume l'habillage de Noel dans son CRM : un
   seul geste lance la deco, l'encadre du site et les prix.
   Un code promo ne s'y ajoute pas (des partenaires distribuent des codes de
   100 euros) ; un bon cadeau reste utilisable, c'est un paiement.
   A garder identique a REMISE_NOEL dans app.js. */
export const REMISE_NOEL = { montant: 100, jusquau: "2026-12-25" };
export async function remiseNoelActive({ jour = todayISOParis(), theme } = {}){
  if (jour > REMISE_NOEL.jusquau) return false;
  if (theme === undefined) {
    try {
      const doc = await getStore({ name: "mbs-theme", consistency: "strong" }).get("actif", { type: "json" });
      theme = doc && doc.theme;
    } catch (e) { theme = ""; }
  }
  return theme === "noel";
}
/* LE DECOR DE NOEL DU STUDIO (demande de Matt, 23/11/2026) : installe du 1er
   au 30 decembre, pour les seances naissance, bebe et famille, avec une
   boite aux lettres pour le Pere Noel (un symbole pour les enfants, aucune
   reponse promise). Le site l'annonce des que l'habillage de Noel est
   allume, et jusqu'au 30 : l'assistant du site doit le savoir pendant la
   meme periode, y compris apres la fin de l'offre a -100 euros.
   A garder identique a DECOR_NOEL dans app.js. */
export const DECOR_NOEL = { du: "2026-12-01", jusquau: "2026-12-30" };
/* L'habillage choisi par Matt ("noel" ou "normal"), "" s'il ne se lit pas. */
export async function themeActif(){
  try {
    const doc = await getStore({ name: "mbs-theme", consistency: "strong" }).get("actif", { type: "json" });
    return (doc && doc.theme) || "";
  } catch (e) { return ""; }
}
export async function decorNoelActif({ jour = todayISOParis(), theme } = {}){
  if (jour > DECOR_NOEL.jusquau) return false;
  if (theme === undefined) theme = await themeActif();
  return theme === "noel";
}
/* Un creneau du mini-shoot : un des quatre dimanches, une des heures, et
   pas avant le delai habituel (la veille au plus tard). */
export function creneauMiniValide(date, time, jour = todayISOParis()){
  return OFFRE_MINI.dimanches.includes(String(date || "")) && OFFRE_MINI.creneaux.includes(String(time || ""))
    && date >= addDaysISO(jour, MIN_LEAD_DAYS);
}
/* LES DIMANCHES DE DECEMBRE POUR LES SEANCES HABITUELLES (demande de Matt,
   13/11/2026) : en decembre seulement, les formules Essentielle, Confort et
   Prestige (et le pack) se reservent aussi le dimanche, aux heures de la
   semaine (10 h 30, 14 h 30, 18 h), avec un SUPPLEMENT DE 50 euros. Pas pour
   le mini-shoot, qui a ses propres creneaux ces memes dimanches.
   Ses choix :
   - la journee se partage, premier arrive premier servi : une seance
     habituelle garde ses 4 heures (« rien que pour vous ») face aux
     mini-shoots, et un mini-shoot bloque la seance habituelle qu'il
     chevauche (chevauchentDimanche) ;
   - les 60 euros se reglent avec le solde, le jour J : l'acompte ne change
     pas (en 3 fois, ils sont dans le total) ;
   - avec un bon cadeau, un code de seconde seance (pack) : le dimanche est
     possible, en reglant les 60 euros en ligne pour confirmer.
   La date de la SEANCE compte (un dimanche de decembre 2026), pas l'habillage
   de Noel. A garder identique a DIMANCHES_DECEMBRE dans app.js.
   SUPPLEMENT RETIRE le 09/12/2026 (Matt) : les dimanches restent ouverts, SANS supplement. A 0, tout le reste
   s'efface de lui-meme (pas de ligne sur la facture, pas de paiement du supplement avec un bon). Pour le remettre :
   le meme chiffre ici, dans app.js et dans reserver.html (site), et les textes du site et du chat. */
export const DIMANCHES_DECEMBRE = {
  dates: ["2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27"],
  supplement: 0,
  fenetre: 240   // minutes : le creneau d'une seance habituelle, face a un mini-shoot
};
/* L'INTERRUPTEUR DES DEUX SUPPLEMENTS (25/12/2026) : jumeaux et dimanches de 2027. Tout est code et essaye, mais Matt a
   d'abord voulu mettre en ligne « juste » le nouveau style des formules. ALLUME le 25/12/2026 (« oui, tu peux deja le
   mettre en place »). A false, rien n'existe pour la cliente : pas de question, pas de dimanche en 2027, pas un mot dans
   le chat. Le meme chiffre dans js/app.js, reserver.html et index.html (CRM) ; et les phrases de legal.html. */
export const SUPPLEMENTS_EN_LIGNE = true;
/* TOUS LES DIMANCHES (demande de Matt, 25/12/2026 : « j'aimerais continuer d'ouvrir les dimanches ») : a partir de
   janvier 2027, le studio ouvre chaque dimanche, aux heures de la semaine, avec un supplement de 50 euros. Les
   dimanches de decembre 2026 restent SANS supplement, comme annonce sur le site. Un dimanche que Matt veut garder
   pour lui se bloque dans l'Agenda du CRM, comme n'importe quel jour. Le supplement se regle comme en decembre :
   avec le solde, le jour J (l'acompte ne change pas) ; avec un bon cadeau ou un code, en ligne pour confirmer.
   A garder identique a DIMANCHES dans js/app.js et dans reserver.html (site). */
export const DIMANCHES = { depuis: SUPPLEMENTS_EN_LIGNE ? "2027-01-01" : "9999-01-01", supplement: 50 };
export function dimancheDecembre(date){ return DIMANCHES_DECEMBRE.dates.includes(String(date || "")); }
export function dimancheOuvert(date){
  const d = String(date || "");
  return dimancheDecembre(d) || (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= DIMANCHES.depuis && weekdayOf(d) === 0);
}
/* Le supplement d'une seance selon sa date : 0 en decembre 2026, 50 euros les dimanches suivants, rien les autres
   jours, rien pour le mini-shoot. */
export function supplementDimanche(date, section){
  if (section === "mini" || !dimancheOuvert(date)) return 0;
  return dimancheDecembre(date) ? DIMANCHES_DECEMBRE.supplement : DIMANCHES.supplement;
}

/* LES JUMEAUX (demande de Matt, 25/12/2026 : « des fois, on me le precise pas, mais c'est des jumeaux et c'est
   double travail ») : 100 euros de plus pour une seance naissance ou bebe, et pour un pack (sa seance naissance).
   Pas pour une grossesse seule : le travail est le meme. La question est posee au moment de reserver.
   Meme reglement que le dimanche : avec le solde, le jour J ; avec un bon cadeau, en ligne pour confirmer.
   Un code de seconde seance (pack deja regle) ne le demande pas : il a ete compte, ou non, a la reservation du
   pack. A garder identique a JUMEAUX dans js/app.js et dans reserver.html (site). */
export const JUMEAUX = { supplement: 100, types: SUPPLEMENTS_EN_LIGNE ? ["naissance", "bebe", "duo"] : [] };
export function jumeauxPossible(type, section){ return section !== "mini" && JUMEAUX.types.includes(String(type || "")); }
export function supplementJumeaux(type, section, jumeaux){ return jumeaux === true && jumeauxPossible(type, section) ? JUMEAUX.supplement : 0; }

/* Les supplements d'une reservation, relus dans les metadonnees Stripe (md.dimanche, md.jumeaux) : une ligne chacun,
   pour la facture, la fiche et les mails. */
export function lignesSupplements(md = {}){
  const L = [], d = Number(md.dimanche) || 0, j = Number(md.jumeaux) || 0;
  if (d > 0) L.push({ libelle: "Supplément dimanche", montant: d });
  if (j > 0) L.push({ libelle: "Supplément jumeaux", montant: j });
  return L;
}
/* « Supplément dimanche », « Supplément jumeaux » ou « Suppléments dimanche et jumeaux » */
export function nomSupplements(md = {}){
  const L = lignesSupplements(md);
  return L.length > 1 ? "Suppléments dimanche et jumeaux" : L.length ? L[0].libelle : "Supplément";
}

/* Le chevauchement tient compte des durees : une seance du mini-shoot dure
   45 minutes, une seance habituelle deux heures (DUREE_SEANCE_MIN). Les
   creneaux du dimanche sont espaces d'une heure : deux mini-shoots qui se
   suivent ne se genent pas. */
export function dureeDe(s){ return Number(s && s.duree) || DUREE_SEANCE_MIN; }
/* Les dimanches de decembre, deux reservations se genent-elles ? Chacune :
   { debut (minutes, null = toute la journee), duree, habituelle (une seance
   aux heures du site, sans duree propre) }. Face a un mini-shoot, une seance
   habituelle garde ses 4 heures ; entre deux seances habituelles, la regle
   de la semaine suffit (sinon 18 h serait pris des que 14 h 30 l'est). */
export function chevauchentDimanche(a, b){
  if (a.debut === null || b.debut === null) return true;
  const la = a.habituelle && !b.habituelle ? DIMANCHES_DECEMBRE.fenetre : a.duree;
  const lb = b.habituelle && !a.habituelle ? DIMANCHES_DECEMBRE.fenetre : b.duree;
  return a.debut < b.debut + lb && b.debut < a.debut + la;
}
const resaDeSeance = s => ({ debut: minutesDe(s.time), duree: dureeDe(s), habituelle: !Number(s.duree) && SLOTS.includes(String(s.time || "")) });
const resaDeVerrou = l => SLOTS.includes(String(l.time || ""))
  ? { debut: minutesDe(l.time), duree: DUREE_SEANCE_MIN, habituelle: true }
  : { debut: minutesDe(l.time), duree: OFFRE_MINI.duree, habituelle: false };
/* La seance qui occupe deja cette place un dimanche de decembre (ou null).
   `mini` : la place demandee est celle d'un mini-shoot (45 min) ; sinon une seance habituelle. */
export function quiOccupeDimanche(data, date, time, mini){
  const demande = mini ? { debut: minutesDe(time), duree: OFFRE_MINI.duree, habituelle: false }
                       : { debut: minutesDe(time), duree: DUREE_SEANCE_MIN, habituelle: true };
  return (data.seances || []).find(s => s.brand === BRAND && s.date === date && s.status !== "Annulee" && s.type !== "Indispo"
    && chevauchentDimanche(demande, resaDeSeance(s))) || null;
}
/* Un paiement en cours (verrou) qui chevauche cette place, le meme dimanche. */
function verrouDimanche(data, date, time, mini, now){
  const demande = mini ? { debut: minutesDe(time), duree: OFFRE_MINI.duree, habituelle: false }
                       : { debut: minutesDe(time), duree: DUREE_SEANCE_MIN, habituelle: true };
  return (data.mbsLocks || []).some(l => l.brand !== "matt-la-photo" && l.date === date && Number(l.expiresAt) > now
    && chevauchentDimanche(demande, resaDeVerrou(l)));
}
/* Un blocage de Matt (Indispo) ce dimanche-la : toute la journee, ou une heure du CRM (10 h 30, 14 h 30, 18 h) qui
   ferme aussi les mini-shoots qu'elle chevauche. */
function bloqueDimanche(data, date, time, mini){
  const demande = mini ? { debut: minutesDe(time), duree: OFFRE_MINI.duree, habituelle: false }
                       : { debut: minutesDe(time), duree: DUREE_SEANCE_MIN, habituelle: true };
  return (data.seances || []).some(s => s.brand === BRAND && s.type === "Indispo" && s.status !== "Annulee"
    && (s.dateEnd ? (date >= s.date && date <= s.dateEnd) : date === s.date)
    && (!s.time || (plageBlocage(s)
      ? blocageCouvre(s, time, demande.habituelle ? DUREE_CRENEAU_PLAGE : demande.duree)   // une plage : toute place qui la chevauche (21/12/2026)
      : chevauchentDimanche(demande, { debut: minutesDe(s.time), duree: DUREE_SEANCE_MIN, habituelle: SLOTS.includes(String(s.time)) }))));
}
export function miniOccupe(data, date, time){ return !!quiOccupeDimanche(data, date, time, true); }
export function miniLibre(data, date, time, now = Date.now()){
  return creneauMiniValide(date, time) && !miniOccupe(data, date, time)
    && !verrouDimanche(data, date, time, true, now) && !bloqueDimanche(data, date, time, true)
    && !mariageConfirme(data, date);
}
/* Une seance habituelle un dimanche de decembre : libre si rien ne la chevauche (seance, mini-shoot, paiement en cours). */
export function dimancheLibre(data, date, time, now = Date.now()){
  return dimancheDecembre(date) && creneauxDuJour(date).includes(String(time || "")) && !quiOccupeDimanche(data, date, time, false)
    && !verrouDimanche(data, date, time, false, now) && !bloqueDimanche(data, date, time, false)
    && !mariageConfirme(data, date);
}
export function computeMiniAvailability(data, now = Date.now()){
  return OFFRE_MINI.dimanches.map(date => ({
    date, slots: OFFRE_MINI.creneaux.filter(t => miniLibre(data, date, t, now))
  })).filter(d => d.slots.length);
}

/* Renvoie le prix de la formule, hors frais de deplacement et hors
   remise, ou null si la formule est inconnue. */
export function prixSeance({ section, type, gamme, gammes, photos, album, coffret, tirages, noel = false, grille = grilleDuJour() } = {}){
  let base;
  if (section === "mini") {
    base = gamme === OFFRE_MINI.id ? OFFRE_MINI.prix : null;
  } else if (section === "duo") {
    /* Le pack actuel envoie une formule par seance. L'ancien, a formule
       unique, reste accepte pour les bons cadeaux deja vendus. */
    const paire = gammes ? prixPaireDuo(gammes.grossesse, gammes.naissance, { noel, grille }) : null;
    base = paire ? paire.prix : TARIFS.duo[String(gamme || "")];
  } else {
    base = tarifSeance(gamme, type, grille);
  }
  if (!base) return null;
  const n = Math.min(Math.max(parseInt(photos, 10) || 0, 0), 50);
  /* Les tirages commandes des la reservation : leur prix et l'envoi
     viennent de mbs-panier.mjs, comme au comptoir. */
  if (coffret && (!PRIX_COFFRET || !PRODUITS_EN_VENTE)) return null;   // cache : pas en vente
  return base + n * PRIX_PHOTO_SUPP + (album ? PRIX_ALBUM : 0) + (coffret ? PRIX_COFFRET : 0) + prixTirages(tirages).total;
}

// Libelle francais du type de seance (pour l'agenda et les emails).
/* Les types de seance vendus. Liste fermee : ce qui n'y est pas est
   refuse a la reservation plutot que d'arriver mal etiquete dans le CRM,
   sur la facture et dans le mail de la cliente. */
/* "famille" revient le 02/11/2026 : Matt la vend a Noel, et surtout en bon
   cadeau, pour offrir une seance a quelqu'un qui n'attend pas d'enfant. */
export const TYPES_SEANCE = ["grossesse", "naissance", "bebe", "famille", "duo"];
export const typeConnu = (t) => TYPES_SEANCE.includes(String(t || ""));

export function typeLabelFr(type){
  if (type === "duo") return "Grossesse + naissance";
  if (type === "naissance") return "Naissance";
  if (type === "bebe") return "Bébé";
  if (type === "famille") return "Famille";
  return "Grossesse";
}

/* Le nom que la CLIENTE lit (paiement, mails), le meme que sur le site : naissance et bebe ne font plus qu'une seance
   (Matt, 29/12/2026). typeLabelFr, lui, ne change pas : c'est la valeur rangee sur les fiches du CRM. */
export function typeLabelCliente(type){ return type === "naissance" ? "Naissance / bébé" : typeLabelFr(type); }

// --- Dates (robustes au fuseau : le serveur Netlify tourne en UTC) ---

// Date du jour a Paris, au format "AAAA-MM-JJ".
export function todayISOParis(){
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date());
}

// Jour de la semaine (0=dim .. 6=sam) d'une date "AAAA-MM-JJ", sans piege de fuseau.
export function weekdayOf(iso){
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// Ajoute n jours a une date "AAAA-MM-JJ" et renvoie une date "AAAA-MM-JJ".
export function addDaysISO(iso, n){
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export function isValidSlot(date, time){
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return false;
  if (!creneauxDuJour(date).includes(time)) return false;
  /* le dimanche : ceux de decembre 2026, puis tous a partir de janvier 2027 (dimancheOuvert) */
  if (!OPEN_DAYS.includes(weekdayOf(date)) && !dimancheOuvert(date)) return false;
  return true;
}

// --- Store ---

export function crmStore(){
  return getStore({ name: STORE_NAME, consistency: "strong" });
}

export async function loadData(store){
  const data = (await store.get(DATA_KEY, { type: "json", consistency: "strong" })) || {};
  data.clients   = data.clients   || [];
  data.seances   = data.seances   || [];
  data.paiements = data.paiements || [];
  data.taches    = data.taches    || [];
  data.mbsLocks  = data.mbsLocks  || []; // verrous temporaires de reservation Mybabyshoot
  return data;
}

// Retire les verrous expires. Renvoie true si quelque chose a change.
export function pruneLocks(data, now = Date.now()){
  const before = data.mbsLocks.length;
  data.mbsLocks = data.mbsLocks.filter(l => Number(l.expiresAt) > now);
  return data.mbsLocks.length !== before;
}

// Un creneau (date, time) est-il deja pris par une seance confirmee Mybabyshoot ?
// Duree pendant laquelle une seance occupe le studio. Les creneaux du site
// sont espaces d'au moins 3h30, donc une seance posee sur l'un d'eux n'en
// bloquera jamais deux.
export const DUREE_SEANCE_MIN = 120;

export function minutesDe(t){
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Un creneau est-il deja pris par une seance ?
// L'heure d'une seance saisie a la main dans le CRM ne tombe pas forcement
// sur un creneau du site (une reservation reprise d'un ancien agenda, par
// exemple) : on bloque donc tout creneau qui chevauche la seance, et pas
// seulement celui qui a exactement la meme heure. Sans heure, c'est la
// journee entiere qui est prise, comme pour un blocage.
// Les "Indispo" sont laissees a isBlocked, qui gere aussi les periodes.
export function isBooked(data, date, time){
  const debutCreneau = minutesDe(time);
  return data.seances.some(s => {
    if (s.brand !== BRAND || s.date !== date) return false;
    if (s.status === "Annulee" || s.type === "Indispo") return false;
    const debutSeance = minutesDe(s.time);
    if (debutSeance === null) return true;
    if (debutCreneau === null) return false;
    return Math.abs(debutSeance - debutCreneau) < DUREE_SEANCE_MIN;
  });
}

// Un creneau est-il verrouille (paiement en cours) et non expire ?
/* Les verrous d'un shooting Matt la Photo (brand "matt-la-photo") ne
   comptent pas ici : Mybabyshoot garde la priorite sur l'agenda (choix de
   Matt, 24/10/2026, voir mlp-resa.mjs). */
export function isLocked(data, date, time, now = Date.now()){
  return data.mbsLocks.some(l =>
    l.brand !== "matt-la-photo" &&
    l.date === date && l.time === time && Number(l.expiresAt) > now
  );
}

// Un creneau est-il bloque par Matt (indisponibilite : mariage, vacances...) ?
// Un blocage est stocke comme une seance brand "mybabyshoot" de type "Indispo"
// (ainsi il est preserve et synchronise par le CRM comme les autres seances).
//   time vide         -> journee entiere bloquee
//   time renseigne    -> seul ce creneau est bloque
//   dateEnd renseigne -> periode date..dateEnd bloquee (vacances)
//   time + timeEnd    -> une PLAGE (21/12/2026, blocage glisse sur l'agenda) :
//                        tout creneau qui la chevauche est bloque
export function isBlocked(data, date, time){
  return data.seances.some(s =>
    s.brand === BRAND && s.type === "Indispo" && s.status !== "Annulee" &&
    (s.dateEnd ? (date >= s.date && date <= s.dateEnd) : date === s.date) &&
    blocageCouvre(s, time)
  );
}
/* La plage d'un blocage, en minutes ({ debut, fin }), ou null s'il n'en a
   pas (journee entiere, ou ancien blocage d'une seule heure). */
export function plageBlocage(s){
  const debut = minutesDe(s && s.time), fin = minutesDe(s && s.timeEnd);
  return debut !== null && fin !== null && fin > debut ? { debut, fin } : null;
}
/* Ce blocage couvre-t-il la place qui commence a `time` et dure `duree` ?
   Sans heure : la journee entiere. Avec une plage : toute place qui la
   chevauche. Avec une heure seule (format d'avant le 21/12/2026) : cette
   heure-la, exactement comme avant. */
/* Face a une plage bloquee, un creneau du site compte pour la seance la plus
   longue (une naissance : 2 h 30), pour qu'aucune reservation ne deborde sur
   le temps que Matt a bloque. */
export const DUREE_CRENEAU_PLAGE = 150;
export function blocageCouvre(s, time, duree = DUREE_CRENEAU_PLAGE){
  if (!s.time) return true;
  const p = plageBlocage(s);
  if (!p) return s.time === time;
  const t = minutesDe(time);
  return t === null ? true : (t < p.fin && p.debut < t + duree);
}

/* Un mariage dont l'acompte est encaisse bloque la journee entiere de la
   reservation Mybabyshoot. L'inverse n'est pas vrai : une seance grossesse
   deja posee ne bloque pas un mariage, Matt peut la decaler en appelant sa
   cliente, ce qu'il ne pourrait pas faire d'un mariage.

   On ne cree aucun blocage en double : la seance de mariage sert de source
   unique. Si elle change de date ou est annulee, la journee se relibere
   toute seule. */
export function mariageConfirme(data, date){
  const mariages = (data.seances || []).filter(s =>
    s.brand === "maison-lumiere" && s.status !== "Annulee" && s.type !== "Indispo" &&
    (s.dateEnd ? (date >= s.date && date <= s.dateEnd) : s.date === date)
  );
  if (!mariages.length) return false;

  // "acompte recu" au sens du CRM : un paiement existe et n'est plus en attente
  return mariages.some(m => (data.paiements || []).some(p =>
    p.brand === "maison-lumiere" &&
    p.clientId && p.clientId === m.clientId &&
    p.statut && p.statut !== "En attente"
  ));
}

// Un creneau est-il libre a la reservation ?
export function isFree(data, date, time, now = Date.now()){
  /* un dimanche de decembre se partage avec les mini-shoots : sa propre regle. Les autres suivent celle de la semaine. */
  if (dimancheDecembre(date)) return isValidSlot(date, time) && dimancheLibre(data, date, time, now);
  return isValidSlot(date, time) && !isBooked(data, date, time)
    && !isLocked(data, date, time, now) && !isBlocked(data, date, time)
    && !mariageConfirme(data, date);
}

// Calcule les jours et creneaux disponibles a partir des donnees.
export function computeAvailability(data, now = Date.now()){
  const today = todayISOParis();
  const start = addDaysISO(today, MIN_LEAD_DAYS);
  const days = [];
  for (let i = 0; i < HORIZON_DAYS; i++){
    const date = addDaysISO(start, i);
    if (!OPEN_DAYS.includes(weekdayOf(date)) && !dimancheOuvert(date)) continue;
    if (mariageConfirme(data, date)) continue;   // journee prise par un mariage
    const slots = dimancheDecembre(date)
      ? creneauxDuJour(date).filter(t => dimancheLibre(data, date, t, now))
      : creneauxDuJour(date).filter(t => !isBooked(data, date, t) && !isLocked(data, date, t, now) && !isBlocked(data, date, t));
    if (slots.length) days.push({ date, slots });
  }
  return days;
}

/* L'ANCIEN cadeau de Noel du pack : 5 photos imprimees, livrees chez elle.
   RETIRE le 16/11/2026 (Matt : pas de cadeau en plus sur les packs) : plus
   aucun pack ni aucun bon ne le promet. Cette tache ne sert plus qu'a un bon
   deja emis qui le porterait ecrit (« photos imprimees » dans sa formule).
   Rien ne le rappelait autrement, et l'adresse n'est pas demandee a la
   reservation. Partagee par mbs-checkout (bon de pack) et mbs-webhook. */
export function tachePhotosNoel(name, date, clientId, extra = {}){
  return {
    id: uid(), done: false, priority: "Haute", clientId,
    title: "5 photos imprimées offertes à envoyer à " + name,
    dueDate: date,
    notes: "Cadeau de Noël du pack grossesse + naissance : 5 photos imprimées, livrées chez elle."
      + "\n\nÀ demander : les 5 photos choisies (dans sa galerie) et l'adresse d'envoi"
      + " (nom sur la boîte aux lettres).",
    ...extra
  };
}

export function uid(){
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
