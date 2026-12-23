// netlify/functions/crm-mail-final.js
// Le mail de fin de prestation, declenche a la main depuis la fiche client :
// la galerie, le code faire-part, la demande d'avis, et la facture de solde
// en piece jointe.
//
// POST (protege par CRM_KEY) : { clientId, galerie, texte } -> envoie le mail
//      sansFacture : la galerie seule (pack deja regle, facture deja partie)
//
// Le destinataire n'est jamais fourni par l'appelant : on le lit dans la
// fiche a partir de son identifiant. Meme avec la cle, cette fonction ne
// peut donc ecrire qu'a quelqu'un qui est deja client de Matt, et jamais
// servir a envoyer un message a une adresse quelconque.
//
// Elle ne modifie pas les donnees du CRM : c'est le CRM qui note l'envoi sur
// la fiche. Un seul ecrivain sur le blob, pas de course entre les deux.
import { galerieStore, lireGalerie, enregistrer as enregistrerGalerie, normaliserJeton, poserCode, blocCodeMail } from "../mbs-galeries.mjs";
import { crmStore, loadData } from "../mbs-lib.mjs";
import { sendMail } from "../mbs-mail.mjs";
import { invoiceStore, nextInvoiceNumber, makeFinalInvoicePdf, saveInvoice, libelleSeance } from "../mbs-invoice.mjs";
import { cleCRM, statutRefus, MESSAGE_TROP_CRM } from "../mbs-garde.mjs";
import { marqueDe } from "../marques.mjs";
import { prixOrigine, lignesAjustement } from "../mbs-liens.mjs";

const FAIRE_PART_URL = "https://www.monfairepart.com/faire-part-naissance.html";
const AVIS_MBS_DEFAUT = "https://g.page/r/CTGWLnQvUCwtEBM/review";
const HEURE_SOIREE = 18;   // a partir de 18h a Paris, on souhaite une bonne soiree

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-CRM-Key"
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" }
});

/* Le controle de la cle vit dans mbs-garde.mjs : il refuse tout si CRM_KEY
   manque, et bloque une adresse apres trop d'essais rates. Renvoie la
   reponse de refus, ou null si la cle est bonne. */
const refusCle = async (request) => {
  const etat = await cleCRM(request);
  if (etat === "ok") return null;
  return json(etat === "bloque"
    ? { ok: false, error: "trop", message: MESSAGE_TROP_CRM }
    : { ok: false, error: "unauthorized" }, statutRefus(etat));
};

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/* Un lien de galerie arrive colle a la main : on refuse tout ce qui n'est pas
   une adresse http(s). Sans ca, un "javascript:" ou un "data:" partirait tel
   quel dans un email au nom de Matt. */
function lienValide(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  let u;
  try { u = new URL(s); } catch (e) { return ""; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  return u.href;
}

const prenomDe = (nom) => String(nom || "").trim().split(/\s+/)[0] || "";
const montant = (v) => { const n = parseFloat(String(v == null ? 0 : v).replace(/\s/g, "").replace(",", ".")); return isNaN(n) ? 0 : n; };

/* Journee ou soiree : l'heure de Paris, pas celle du serveur, qui tourne en
   UTC. Sans ca, tout ce qui part apres 20h en ete souhaiterait une bonne
   journee. */
function momentDuJour() {
  const h = Number(new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris", hour: "2-digit", hour12: false
  }).format(new Date()));
  return h >= HEURE_SOIREE ? "soirée" : "journée";
}

const bouton = (href, texte, fond) =>
  '<p style="margin:24px 0"><a href="' + esc(href) + '" style="background:' + fond +
  ';color:#FFFFFF;padding:14px 28px;border-radius:999px;text-decoration:none;display:inline-block;font-weight:bold">' +
  esc(texte) + "</a></p>";

/* ---------------------------------------------------------------
   Le texte est ecrit par Matt dans le CRM, et modifiable a chaque envoi.
   Ici on ne fait que le mettre en forme.

   Tout ce qu'il tape est echappe : seuls les trois reperes entre crochets
   produisent du HTML. Rien de ce qui est saisi ne peut donc devenir une
   balise, un lien ou un script dans la boite du client.
   --------------------------------------------------------------- */
const JETONS = {
  "[bouton galerie]": (ctx) => bouton(ctx.galerie, ctx.libelleGalerie, ctx.couleur) + (ctx.blocCode || ""),
  "[bouton avis]":    (ctx) => ctx.avis ? bouton(ctx.avis, "Laisser un avis", "#6B6B6B") : "",
  "[code faire-part]": (ctx) => ctx.code
    ? '<p style="margin:14px 0"><span style="display:inline-block;border:2px dashed ' + ctx.couleur
      + ';border-radius:10px;padding:11px 22px;font-size:20px;font-weight:bold;letter-spacing:3px;color:#8A4B37">'
      + esc(ctx.code) + "</span></p>" + bouton(FAIRE_PART_URL, "Voir les faire-part", "#8A8078")
    : ""
};

function htmlDepuisTexte(texte, ctx) {
  const blocs = String(texte || "").replace(/\r\n/g, "\n").split(/\n[ \t]*\n/);
  let h = "";
  for (const b of blocs) {
    const t = b.trim();
    if (!t) continue;
    const jeton = JETONS[t.toLowerCase()];
    if (jeton) { h += jeton(ctx); continue; }
    h += "<p>" + esc(t).replace(/\n/g, "<br>") + "</p>";
  }
  return h;
}

/* ---------------------------------------------------------------
   La facture de solde.
   On cherche d'abord celle qui existe deja pour ce client : reemettre un
   numero pour une seance deja facturee creerait un doublon comptable. On
   n'en genere une que s'il n'y en a aucune.
   --------------------------------------------------------------- */
/* Une seance entierement reglee par un bon cadeau n'a pas de facture a
   envoyer a la beneficiaire : c'est l'ACHETEUR qui a paye, et c'est lui qui
   a recu sa facture le jour de l'achat. En emettre une seconde au nom de
   celle qui vient ferait apparaitre deux fois la meme recette, et lui
   presenterait un document a 0 euro qui n'a aucun sens pour elle.

   Le repere est le champ giftCode du paiement. Il n'est pose que par
   mbs-checkout, quand le bon couvre la totalite et qu'il n'y a rien a
   encaisser. Un simple code de reduction laisse toujours quelque chose a
   payer (le total plancher est de 190 euros) : la reservation passe alors
   par Stripe et le webhook, qui ne pose pas ce champ. Le repere ne peut
   donc pas confondre les deux. */
function regleParBonCadeau(client, data) {
  return (data.paiements || []).some(p =>
    p && p.clientId === client.id && p.brand === "mybabyshoot"
    && String(p.giftCode || "").trim());
}

async function factureDeSolde(client, data) {
  const store = invoiceStore();
  const mail = String(client.email || "").toLowerCase();

  let idx = [];
  try { idx = (await store.get("index", { type: "json" })) || []; } catch (e) {}
  const deja = idx.find(e => e.kind === "solde" && String(e.email || "").toLowerCase() === mail);
  if (deja) {
    try {
      const pdf = await store.get("pdf-" + deja.number, { type: "arrayBuffer" });
      if (pdf) return { number: deja.number, pdf: Buffer.from(pdf), nouvelle: false };
    } catch (e) {}
  }

  const marque = client.brand === "matt-la-photo" ? "matt-la-photo" : "mybabyshoot";
  const p = (data.paiements || [])
    .filter(x => x.clientId === client.id && x.brand === marque)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
  if (!p) return null;

  const total = montant(p.total);
  const acompte = montant(p.acompte);
  if (!total) return null;

  const s = (data.seances || [])
    .filter(x => x.clientId === client.id && x.brand === marque && x.type !== "Indispo")
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
  const typeLabel = (s && s.type) || "Séance";
  const seanceDateFr = s && s.date ? String(s.date).split("-").reverse().join("/") : "";

  const m = marqueDe(marque);
  const number = await nextInvoiceNumber(m.serieFactures);
  const dateStr = new Date().toLocaleDateString("fr-FR");
  const pdf = await makeFinalInvoicePdf({
    number, dateStr, client: { name: client.name, email: client.email },
    typeLabel, seanceDateFr, total, acompte, enseigne: m.nom, email: m.email(), tel: m.tel,
    /* Une ristourne accordee en creant un lien de solde, puis le solde
       encaisse au studio : la facture montre le tarif et la remise. */
    lignes: lignesAjustement(prixOrigine(p), total)
  });
  await saveInvoice({
    number, kind: "solde", pdf, client: { name: client.name, email: client.email },
    montant: Math.max(0, total - acompte), dateStr,
    detail: "Solde - " + libelleSeance(typeLabel) + (seanceDateFr ? " du " + seanceDateFr : "")
  });
  return { number, pdf, nouvelle: true };
}

export default async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const refus = await refusCle(request);
  if (refus) return refus;
  if (request.method !== "POST") return json({ ok: false, error: "method" }, 405);

  let body = {};
  try { body = await request.json(); } catch (e) {}

  const clientId = String(body.clientId || "").trim();
  if (!clientId) return json({ ok: false, error: "client" }, 400);

  /* Deux usages pour la meme fonction.

     factureSeule : la cliente vient de regler le solde au studio, Matt lui
     envoie sa facture tout de suite, sans attendre que la galerie soit
     prete. Pas de lien, pas de texte a relire, un seul geste.

     Sinon : le mail de fin de prestation, avec la galerie et la facture.

     Les deux passent par la MEME recherche de facture, et c'est tout
     l'interet : celle envoyee au studio sera retrouvee et rattachee au mail
     galerie, au lieu qu'un second numero soit emis pour la meme seance. */
  const factureSeule = !!body.factureSeule;
  /* tu : Matt tutoie cette personne (choix du CRM, 23/12/2026). Le texte arrive
     deja dans la bonne forme ; ici, l'objet, le bloc du code et la facture. */
  const tu = body.tu === true, d = (vous, toi) => tu ? toi : vous;
  /* sansFacture : la galerie, sans piece jointe. Matt l'a demande le
     23/10/2026 : un pack grossesse + naissance deja regle en entier, ou une
     facture deja envoyee au studio. Aucune facture n'est cherchee ni emise :
     pas de numero consomme pour rien. */
  const sansFacture = !factureSeule && !!body.sansFacture;
  const galerie = factureSeule ? "" : lienValide(body.galerie);
  const texte = factureSeule ? "" : String(body.texte || "").trim();

  if (!factureSeule) {
    if (!galerie) return json({ ok: false, error: "galerie" }, 400);
    // Le texte vient toujours du CRM : c'est la seule version, celle que Matt
    // a sous les yeux. Pas de repli silencieux ici, qui enverrait autre chose
    // que ce qu'il a relu.
    if (!texte) return json({ ok: false, error: "sans_texte" }, 400);
  }

  let data;
  try { data = await loadData(crmStore()); }
  catch (e) { return json({ ok: false, error: "indisponible" }, 503); }

  const client = (data.clients || []).find(c => c.id === clientId);
  if (!client) return json({ ok: false, error: "introuvable" }, 404);
  if (!client.email) return json({ ok: false, error: "sans_email" }, 400);

  const reglages = data.reglages || {};
  const mariage = client.brand === "maison-lumiere";
  /* Matt la Photo (24/10/2026) : comme Mybabyshoot (galerie + facture de
     solde), avec ses couleurs, sans code faire-part, son lien d'avis. */
  const matt = client.brand === "matt-la-photo";
  if (factureSeule && mariage) {
    return json({ ok: false, error: "marque",
      message: "Les factures ne sont émises que pour Mybabyshoot et Matt la Photo." }, 400);
  }

  // Facture de solde : uniquement Mybabyshoot, la seule marque facturee ici,
  // et uniquement si la seance n'a pas ete reglee par un bon cadeau.
  const parBonCadeau = !mariage && regleParBonCadeau(client, data);

  if (factureSeule && parBonCadeau) {
    return json({ ok: false, error: "bon_cadeau",
      message: "Séance réglée par un bon cadeau : la facture est déjà partie chez l'acheteur." }, 400);
  }

  let facture = null;
  if (!mariage && !parBonCadeau && !sansFacture) {
    try { facture = await factureDeSolde(client, data); } catch (e) { facture = null; }
    if (!facture) return json({ ok: false, error: "sans_facture" }, 400);
  }

  /* La facture seule : un mail court, sans lien ni bouton. Elle part alors
     que la cliente est encore au studio ou vient d'en sortir, le contexte
     est frais, il n'y a rien a expliquer. */
  if (factureSeule) {
    /* Envoyee depuis la fiche APRES la galerie (13/12/2026 : Matt avait
       envoye la galerie seule) : on ne lui annonce pas une galerie qu'elle
       a deja recue. */
    const apresGalerie = !!body.apresGalerie || !!(client.mailFinal && client.mailFinal.date);
    const html =
      "<p>Bonjour " + esc(prenomDe(client.name)) + " !</p>" +
      "<p>Merci pour " + d("votre", "ta") + " confiance et pour ce moment passé ensemble.</p>" +
      "<p>" + d("Vous trouverez votre", "Tu trouveras ta") + " facture en pièce jointe, solde réglé.</p>" +
      (apresGalerie
        ? "<p>J'espère que " + d("vous avez pris plaisir à découvrir vos", "tu as pris plaisir à découvrir tes") + " photos.</p>"
        : "<p>" + d("Vos photos arrivent, je vous", "Tes photos arrivent, je t'") + d(" ", "") + "envoie la galerie dès qu'elle est prête.</p>") +
      "<p>Très belle " + momentDuJour() + d(" à vous", " à toi") + "<br>Matt</p>";
    const parti = await sendMail({
      to: client.email,
      subject: d("Votre", "Ta") + " facture · " + (matt ? "Matt la Photo" : "Mybabyshoot"),
      html, marque: client.brand,
      attachments: [{ filename: "Facture-" + facture.number + ".pdf",
        content: facture.pdf, contentType: "application/pdf" }]
    });
    if (!parti) return json({ ok: false, error: "envoi" }, 502);
    return json({ ok: true, destinataire: client.email,
      facture: facture.number, factureCreee: !!facture.nouvelle });
  }

  /* Le code « Ma galerie » (23/12/2026) : sous le bouton, quand le lien est
     celui d'une galerie Mybabyshoot faite ici. Cree a cet instant s'il
     n'existe pas encore. Un souci de code n'empeche jamais le mail. */
  let blocCode = "";
  if (!mariage && !matt) {
    try {
      const u = new URL(galerie), gs = galerieStore();
      const g = /\/galerie(\.html)?$/.test(u.pathname) ? await lireGalerie(gs, normaliserJeton(u.searchParams.get("g"))) : null;
      if (g && g.clientId === client.id) {
        if (await poserCode(gs, g)) await enregistrerGalerie(gs, g);
        blocCode = blocCodeMail(g, u.origin, "#5E4430", tu);
      }
    } catch (e) { blocCode = ""; }
  }

  const html = htmlDepuisTexte(texte, {
    galerie, blocCode,
    libelleGalerie: mariage ? "Voir mes photos" : "Découvrir ma galerie",
    couleur: mariage ? "#5E4430" : matt ? "#FF7518" : "#C97B63",
    avis: mariage ? lienValide(reglages.avisLumiere)
        : matt ? lienValide(reglages.avisMatt)
        : (lienValide(reglages.avisMybabyshoot) || AVIS_MBS_DEFAUT),
    code: (mariage || matt) ? "" : String(reglages.codeFairePart || "").trim().slice(0, 24)
  });
  const sujet = d("Vos", "Tes") + (mariage ? " photos de mariage sont en ligne" : " photos sont en ligne");

  const envoye = await sendMail({
    to: client.email,
    subject: sujet,
    html, marque: client.brand,
    attachments: facture
      ? [{ filename: "Facture-" + facture.number + ".pdf", content: facture.pdf, contentType: "application/pdf" }]
      : []
  });

  if (!envoye) return json({ ok: false, error: "envoi" }, 502);
  return json({
    ok: true,
    destinataire: client.email,
    facture: facture ? facture.number : "",
    factureCreee: !!(facture && facture.nouvelle),
    bonCadeau: parBonCadeau,  /* pour que le CRM annonce le bon resultat */
    sansFacture
  });
};

export const config = { path: "/.netlify/functions/crm-mail-final" };
