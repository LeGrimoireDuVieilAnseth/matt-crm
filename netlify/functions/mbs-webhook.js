// netlify/functions/mbs-webhook.js
// Webhook Stripe : appele par Stripe quand un paiement d'acompte est confirme.
// Verifie la signature (STRIPE_WEBHOOK_SECRET), puis enregistre la reservation
// confirmee dans le CRM (client + seance + paiement, brand "mybabyshoot"),
// libere le verrou, notifie Matt et envoie l'email de confirmation au client.
import Stripe from "stripe";
import { crmStore, loadData, pruneLocks, uid, typeLabelFr, typeLabelCliente, PLACE, BRAND, dimancheDecembre, quiOccupeDimanche, lignesSupplements, nomSupplements, NOM_GAMME, PRECISION_GAMME, champsFormule } from "../mbs-lib.mjs";
import { confirmerReservationBon } from "../mbs-resa-bon.mjs";
import { marqueDe } from "../marques.mjs";
import { FORMATION, codePourVente, enregistrerVente, afficherCode } from "../mlp-formation.mjs";
import { FORMULES_MLP, BRAND_MLP, RAYON_MLP_KM, retouchesTexte, contenuFormule, seanceMybabyshootSur, shootingQuiChevauche } from "../mlp-resa.mjs";
import { prixPhotos } from "../mbs-panier.mjs";
import { notifyAll } from "../push-lib.mjs";
import { sendMail } from "../mbs-mail.mjs";
import { makeInvoicePdf, makeGiftInvoicePdf, makeFinalInvoicePdf, makeComplementInvoicePdf, nextInvoiceNumber, saveInvoice, lignesSeance } from "../mbs-invoice.mjs";
import { galerieStore, lireGalerie, enregistrer as enregistrerGalerie, texteSelection, appliquerMontee, texteCommande, NOM_FORMULE, QUOTA } from "../mbs-galeries.mjs";
import { lienStore, normaliserCode, majIndex, optionChoisie, titreChoisi,
         panierDeSession, estSolde, etatSolde, enEuros, lignesAjustement } from "../mbs-liens.mjs";
import { resumePanier, TAILLES, nomFinition, inclusPropre } from "../mbs-panier.mjs";
/* "20x30:2,40x60:1" (metadonnee de la reservation) -> { "20x30": 2, "40x60": 1 } */
const tiragesPayesDe = (texte) => inclusPropre(Object.fromEntries(String(texte || "").split(",")
  .map(x => x.split(":")).filter(x => x.length === 2)));
import { couponStore, consumeCoupon, prettyCode, prettyGift, createGiftCoupon, frDateShort } from "../mbs-coupons.mjs";
/* Le courrier du bon cadeau vit dans son propre module : le CRM peut lui
   aussi le renvoyer apres une correction, et deux copies d'un meme modele
   finiraient par diverger. */
import { htmlBonCadeau, SEANCE_TXT } from "../mbs-bon-mail.mjs";

/* Hotes autorises dans les liens envoyes par email. L'origine vient du
   navigateur de l'acheteur : on ne la suit que si elle est dans cette liste,
   pour qu'une requete forgee ne puisse pas glisser son propre lien. */
const SITES_OK = [
  "mybabyshoot.fr",
  "www.mybabyshoot.fr",
  "sparkly-stroopwafel-d583f1.netlify.app"
];

/* Le site qui sert reellement les pages publiques (bon.html notamment).
   Ordre : le site utilise pour l'achat, puis la variable Netlify, puis
   le site en ligne aujourd'hui. A la migration Wix, mybabyshoot.fr prendra
   le relais tout seul puisque l'achat s'y fera. */
function siteClient(md) {
  for (const c of [md && md.site, process.env.MBS_SITE_URL]) {
    if (!c) continue;
    try {
      const u = new URL(String(c));
      if (SITES_OK.includes(u.host)) return u.origin;
    } catch (e) { /* valeur inutilisable, on passe a la suivante */ }
  }
  return "https://sparkly-stroopwafel-d583f1.netlify.app";
}

/* Le detail d une commande part dans un mail : il est ecrit par la cliente
   (numeros de photos, nom sur la boite aux lettres). On echappe, sinon un
   chevron dans une adresse casserait la mise en page du courrier. */
const esc = (v) => String(v == null ? "" : v)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function frDate(iso){
  const p = String(iso).split("-");
  return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0] : iso;
}

async function sendClientEmail(m){
  if (!m.email) return;
  const reste = Math.max(0, Number(m.total) - Number(m.acompte));
  /* Regle en totalite : lui parler d'acompte et d'un solde de zero euro
     lui ferait douter d'avoir paye. */
  const toutRegle = !!m.integral;
  const html =
    "<p>Bonjour " + (m.prenom || "") + " !</p>" +
    "<p>La réservation est bien confirmée. Merci pour votre confiance ! Et à très bientôt.</p>" +
    "<ul>" +
    "<li><b>Séance :</b> " + typeLabelCliente(m.type) + "</li>" +
    "<li><b>Date :</b> " + frDate(m.date) + " à " + m.time + "</li>" +
    "<li><b>Lieu :</b> " + (m.lieu ? m.lieu + " (séance en extérieur)" : PLACE) + "</li>" +
    /* les supplements (dimanche, jumeaux) sont deja dans ces montants : on le dit */
    (m.supplements || []).map(l => "<li><b>" + l.libelle + " :</b> " + l.montant + " €, " + (toutRegle ? "réglé" : "compris dans le solde") + "</li>").join("") +
    (toutRegle
      ? "<li><b>Séance réglée :</b> " + m.total + " €</li>" +
        "<li><b>À régler le jour de la séance :</b> rien, tout est payé</li>"
      : "<li><b>Acompte réglé :</b> " + m.acompte + " €</li>" +
        "<li><b>Solde le jour de la séance :</b> " + reste + " €</li>") +
    "</ul>" +
    (m.invPdf
      ? (toutRegle
          ? "<p>Votre facture, réglée en totalité, est en pièce jointe.</p>"
          : "<p>Votre facture d'acompte est en pièce jointe. Vous recevrez la facture complète après le dernier règlement, en fin de séance.</p>")
      : "") +
    "<p>Si vous avez des questions, appelez-moi ou échangeons sur WhatsApp au 06 47 76 54 17.</p>" +
    "<p>Mybabyshoot · mybabyshoot.fr</p>";
  const attachments = m.invPdf
    ? [{ filename: "Facture-" + (m.invNum || (m.integral ? "seance" : "acompte")) + ".pdf", content: m.invPdf, contentType: "application/pdf" }]
    : [];
  await sendMail({
    to: m.email,
    subject: "Votre réservation est confirmée · Mybabyshoot",
    html, attachments
  });
}

/* Complement regle par lien de paiement : Matt a envoye un lien pour un
   supplement (passage a une formule superieure, tirages en plus). Une fois
   paye, tout se fait ici : le lien s'eteint, la recette entre dans le CRM
   sur la fiche de la cliente, la facture est emise et partie.

   Le montant vient de la SESSION Stripe, pas de la metadonnee : c'est ce
   qui a reellement ete encaisse qui doit etre facture. */
async function traiterLien(session, md, { compte = "mybabyshoot" } = {}) {
  const lstore = lienStore();
  const code = normaliserCode(md.lienCode || "");
  if (!code) return;

  let lien = null;
  try { lien = await lstore.get("l-" + code, { type: "json" }); } catch (e) {}
  /* Stripe peut rejouer un evenement : un lien deja paye ne doit pas
     produire une seconde facture ni une seconde recette. */
  if (!lien || lien.statut === "paye") return;
  /* Un paiement recu sur un compte Stripe ne vaut que pour un lien de CETTE
     marque : le compte Matt la Photo ne regle pas un lien Mybabyshoot, et
     inversement. */
  if ((lien.marque || "mybabyshoot") !== compte) return;

  /* Le solde d'une seance n'est pas un complement : il ne cree pas de
     recette de plus, il termine un paiement qui existe deja. */
  if (estSolde(lien)) return traiterSolde(session, md, lien, lstore, code);

  const now = Date.now();
  const montant = Math.round((session.amount_total || 0) / 100) || Number(md.montant) || 0;
  /* Un lien peut avoir porte deux ou trois marches. Ce qui doit figurer
     sur la facture et dans le CRM, c'est celle qu'elle a prise, pas la
     premiere de la liste. */
  const choix = optionChoisie(lien, md.optionId);
  /* Ce qu'elle a coche, mis de cote au moment d'ouvrir le paiement. C'est
     la seule source fiable du detail : les metadonnees Stripe sont limitees
     a 500 caracteres et ne peuvent pas porter une commande entiere. */
  const panier = panierDeSession(lien, session.id);
  const lignes = (panier && Array.isArray(panier.lignes) && panier.lignes.length) ? panier.lignes : null;
  const adresse = (panier && panier.adresse) ? panier.adresse : null;
  const libelle = lignes ? resumePanier({ lignes }) : titreChoisi(lien, md);
  /* L'adresse, mise en forme une fois pour la facture, le rappel et la fiche. */
  const adresseTexte = adresse
    ? [adresse.nom, adresse.ligne1, adresse.ligne2, [adresse.cp, adresse.ville].filter(Boolean).join(" ")]
        .filter(Boolean).join("\n")
    : "";
  const nom = [md.prenom, md.nom].filter(Boolean).join(" ").trim() || lien.nom || "Cliente";
  const email = (md.email || session.customer_email || lien.email || "").trim();
  const troisFois = String(session.payment_method_types || "").includes("klarna");
  const dateStr = new Date(now).toLocaleDateString("fr-FR");
  /* La marque du lien : Mybabyshoot, sauf une commande de galerie Matt la
     Photo (lien.marque). Elle donne l'enseigne de la facture, la marque de
     la recette dans le CRM et la signature du mail. */
  const marque = marqueDe(lien.marque || BRAND);

  /* Facture : un numero neuf, comme pour toute recette. */
  let invNum = null, invPdf = null;
  try {
    invNum = await nextInvoiceNumber(marque.serieFactures);
    invPdf = await makeComplementInvoicePdf({
      number: invNum, dateStr, client: { name: nom, email },
      libelle, lignes, adresse, montant, troisFois, enseigne: marque.nom, email: marque.email(), tel: marque.tel
    });
    await saveInvoice({
      number: invNum, kind: "complement", pdf: invPdf,
      client: { name: nom, email }, montant, dateStr,
      detail: libelle.slice(0, 300) + " (lien " + code + ")"
    });
  } catch (e) { invNum = null; invPdf = null; }

  /* Une commande passee depuis la galerie : sa selection devient payee. On
     verifie que la selection en attente est bien celle de CE lien : si la
     cliente a change d'avis et rouvert le paiement, seul le dernier lien
     fait foi. */
  /* PASSAGE A LA FORMULE SUPERIEURE depuis la galerie (18/12/2026) : la
     galerie change de formule tout de suite (plus de retouches comprises,
     photos brutes debloquees). Une seule fois par lien. */
  let montee = null;
  if (lien.galerie && lien.montee) {
    try {
      const gs = galerieStore();
      const gm = await lireGalerie(gs, lien.galerie);
      if (gm && !(gm.montees || []).some(x => x.lien === code)) {
        if (appliquerMontee(gm, lien.montee, { at: now, montant, lien: code })) {
          await enregistrerGalerie(gs, gm);
          montee = { nom: NOM_FORMULE[lien.montee.vers] || lien.montee.vers, quota: gm.quota, brutes: lien.montee.de === "mini" };
        }
      }
    } catch (e) { montee = null; }
  }
  /* DES TIRAGES COMMANDES APRES LES RETOUCHES (23/12/2026) : une commande a
     part dans la galerie. Sa selection, deja validee et retouchee, ne
     change pas (elle ne repasse surtout pas « à retoucher »). */
  let cmd = null;
  if (lien.galerie && lien.tiragesApres) {
    try {
      const gs = galerieStore();
      const gc = await lireGalerie(gs, lien.galerie);
      cmd = gc ? (gc.commandes || []).find(c => c.lienCode === code) || null : null;
      if (cmd) { cmd.paye = true; cmd.enAttente = false; cmd.payeAt = now; await enregistrerGalerie(gs, gc); }
    } catch (e) { cmd = null; }
  }
  let gal = null;
  if (lien.galerie && !lien.montee && !lien.tiragesApres) {
    try {
      const gs = galerieStore();
      gal = await lireGalerie(gs, lien.galerie);
      if (gal && gal.selection && gal.selection.lienCode === code) {
        gal.selection.paye = true; gal.selection.enAttente = false; gal.selection.payeAt = now;
        gal.statut = "choisie";
        await enregistrerGalerie(gs, gal);
      } else gal = null;
    } catch (e) { gal = null; }
  }

  /* La recette entre dans le CRM, rattachee a la fiche si on la connait. */
  try {
    const store = crmStore();
    const data = await loadData(store);
    if (!(data.paiements || []).some(p => p.stripeSession === session.id)) {
      data.paiements.push({
        id: uid(), brand: marque.cle, clientId: lien.clientId || "",
        label: libelle.slice(0, 120),
        total: String(montant), acompte: String(montant), statut: "Solde",
        date: new Date(now).toISOString().slice(0, 10), dueDate: "",
        notes: "Complément réglé en ligne par lien de paiement." +
               (troisFois ? " En 3 fois avec Klarna." : "") +
               (invNum ? " Facture " + invNum + "." : "") +
               (lignes ? "\n" + lignes.map(l => "· " + l.libelle
                   + (l.detail ? " (" + l.detail + ")" : "") + " — " + l.montant + " €").join("\n") : "") +
               (adresseTexte ? "\nEnvoi des tirages :\n" + adresseTexte : ""),
        stripeSession: session.id, invoiceNumber: invNum || "", lienCode: code
      });

      /* UN RAPPEL, PAS SEULEMENT UNE NOTIFICATION.
         Derriere ce paiement il y a du travail : sa galerie doit etre
         remise a jour selon ce qu'elle vient de prendre. Une notification
         push se rate (telephone en silencieux, 23 heures, au volant), et
         une ligne de plus dans Paiements ressemble a de l'argent, pas a
         une tache. On pose donc un rappel qui reste jusqu'a ce que Matt
         le coche.
         Echeance aujourd'hui, sinon il ne remonte pas sur l'accueil :
         seuls les rappels dates du jour ou en retard y apparaissent. */
      data.taches = data.taches || [];
      data.taches.push({
        id: uid(), done: false,
        title: gal ? "Galerie : sélection de " + nom : lien.tiragesApres ? "Tirages à envoyer : " + nom : lien.montee ? "Galerie : " + nom + " passe à la formule " + ((montee && montee.nom) || NOM_FORMULE[lien.montee.vers] || "") : libelle + " — " + nom,
        dueDate: new Date(now).toISOString().slice(0, 10),
        priority: "Haute",
        clientId: lien.clientId || "",
        notes: "Réglé " + montant + " € en ligne par lien de paiement"
          + (troisFois ? " (3 fois avec Klarna)" : "") + "."
          + (invNum ? " Facture " + invNum + "." : "")
          + (lignes ? "\n" + lignes.map(l => "· " + l.libelle
              + (l.detail ? " (" + l.detail + ")" : "")).join("\n") : "")
          /* L'adresse dans le rappel : sans elle, Matt encaisserait des
             tirages sans savoir ou les poster. */
          + (adresseTexte ? "\n\nÀ POSTER À :\n" + adresseTexte : "")
          /* La selection entiere : les photos comprises dans la formule ne
             figurent pas dans le panier paye. */
          + (gal ? "\n\nSA SÉLECTION :\n" + texteSelection(gal, { photosSeules: true })
              + "\n\nLes miniatures et les numéros : CRM > Galeries." : "")
          /* Le paiement ne liste que ce qui vient d'etre regle : s'il y a
             aussi des tirages deja payes a la reservation, les voici tous. */
          + (cmd && cmd.dejaRegles ? "\n\nTOUTE LA COMMANDE, tirages déjà réglés compris :\n" + texteCommande({ ...cmd, adresseTexte: "" }) : "")
          + (lien.montee ? "\n\nSa galerie est passée toute seule en formule " + ((montee && montee.nom) || NOM_FORMULE[lien.montee.vers] || "")
              + (montee && montee.quota ? " : elle choisit maintenant " + montee.quota + " photos retouchées" : montee ? " : retouches sans limite" : "")
              + (lien.montee.de === "mini" ? ", et ses photos brutes sont débloquées." : ".")
              + (montee ? "" : " ATTENTION : la galerie n'a pas pu être mise à jour, vérifie-la dans le CRM.") : "")
          + "\n\nÀ faire : " + (lien.montee ? "rien de plus pour l'instant : sa sélection arrivera comme d'habitude." : gal
              ? "retoucher sa sélection" + ((adresseTexte || ((gal.selection || {}).envois || []).length)
                  ? ", préparer et poster les tirages." : ".")
              : lien.tiragesApres
              ? "préparer les tirages de ses photos retouchées, et les poster."
              : adresseTexte
              ? "préparer les tirages, les poster, et mettre sa galerie à jour."
              : "mettre sa galerie à jour selon ce qu'elle vient de prendre."),
        stripeSession: session.id, lienCode: code
      });

      data.t = now;
      await store.setJSON("data", data);
    }
  } catch (e) {}

  lien.statut = "paye"; lien.paidAt = now; lien.sessionId = session.id;
  lien.invoiceNumber = invNum || "";
  /* On garde la marche retenue et le montant reel : la liste du CRM doit
     montrer ce qui a ete encaisse, pas ce qui avait ete propose. */
  lien.choix = { id: (choix && choix.id) || "", titre: libelle, montant };
  lien.libelle = libelle; lien.montant = montant;
  try { await lstore.setJSON("l-" + code, lien); } catch (e) {}
  await majIndex(lstore, code, { statut: "paye", paidAt: now, montant, libelle });

  try {
    /* La notification dit aussi ce qu'il y a a faire : "200 € encaissés" ne
       declenche aucun geste, "sa galerie est à mettre à jour" si. */
    await notifyAll("Complément réglé · " + montant + " €",
      nom + " · " + libelle.slice(0, 120)
      + (lien.montee ? " : sa galerie est passée toute seule à la nouvelle formule."
         : adresseTexte ? " — tirages à poster." : " — sa galerie est à mettre à jour."), "/");
  } catch (e) {}

  if (email) {
    const html =
      "<p>Bonjour " + (md.prenom || lien.prenom || "") + " !</p>" +
      "<p>Votre règlement de <b>" + montant + " €</b> est bien enregistré.</p>" +
      (lignes
        ? "<ul style=\"padding-left:18px;line-height:1.7\">"
          + lignes.map(l => "<li>" + esc(l.libelle)
              + (l.detail ? " <span style=\"color:#888\">(" + esc(l.detail) + ")</span>" : "")
              + " — <b>" + l.montant + " €</b></li>").join("")
          + "</ul>"
        : "<p>" + esc(libelle) + "</p>") +
      (adresseTexte
        ? "<p style=\"font-size:13px;color:#888\">Vos tirages partiront à :<br>"
          + esc(adresseTexte).replace(/\n/g, "<br>") + "</p>"
        : "") +
      (invPdf ? "<p>Votre facture est en pièce jointe.</p>" : "") +
      "<p>Une question ? Répondez à cet email" + (marque.tel ? " ou appelez le " + marque.tel : "") + ".</p>" +
      "<p>À très vite<br>" + esc(marque.signature) + "</p>";
    try {
      await sendMail({
        to: email, subject: "Votre règlement · " + marque.nom, html, marque: marque.cle,
        attachments: invPdf
          ? [{ filename: "Facture-" + (invNum || "complement") + ".pdf", content: invPdf, contentType: "application/pdf" }]
          : []
      });
    } catch (e) {}
  }
}

/* LE SOLDE D'UNE SEANCE, REGLE PAR LIEN (27/11/2026)

   Une cliente avait verse son acompte ; Matt lui a envoye un lien pour
   finir de regler, par carte ou en 3 fois avec Klarna. Quand elle a paye :

   - le paiement d'ORIGINE passe en "Solde" dans le CRM. Pas de ligne de
     recette en plus : le total de la seance est deja compte dans ce
     paiement, une seconde ligne le compterait deux fois et le reste du
     resterait affiche ;
   - la facture de solde part, la meme que celle du studio (kind "solde").
     Le mail galerie la retrouvera par l'adresse de la fiche et la joindra,
     sans emettre un second numero ;
   - majServeur est pose sur le paiement : sans lui, un CRM ouvert sur un
     autre appareil renverrait sa copie et effacerait le changement.

   Deux cas tordus, traites sans perdre d'argent ni de trace : le paiement
   a disparu du CRM, ou Matt l'avait deja note solde (elle a peut-etre paye
   deux fois). On enregistre alors une ligne a part et un rappel a
   verifier, avec une facture de reglement simple. */
async function traiterSolde(session, md, lien, lstore, code) {
  const now = Date.now();
  const montant = Math.round(session.amount_total || 0) / 100 || Number(md.montant) || 0;
  const troisFois = String(session.payment_method_types || "").includes("klarna");
  const dateStr = new Date(now).toLocaleDateString("fr-FR");
  const jour = new Date(now).toISOString().slice(0, 10);
  const marque = marqueDe(BRAND);
  const garde = lien.solde || {};
  const seance = garde.seance || "Séance photo";
  const nom = lien.nom || [md.prenom, md.nom].filter(Boolean).join(" ").trim() || "Cliente";
  /* L'adresse de la fiche d'abord : c'est par elle que le mail galerie
     recherchera cette facture plus tard. */
  const email = (lien.email || md.email || session.customer_email || "").trim();

  const store = crmStore();
  let data = null;
  try { data = await loadData(store); } catch (e) {}
  const p = data ? (data.paiements || []).find(x => x && x.id === lien.paiementId) : null;
  /* L'etat du paiement AVANT ce reglement. */
  const etat = etatSolde(lien, data);
  const normal = !!p && !etat.dejaRegle;
  const complet = normal && (etat.regle + montant) >= etat.total - 0.005;

  let invNum = null, invPdf = null;
  try {
    invNum = await nextInvoiceNumber(marque.serieFactures);
    if (complet) {
      invPdf = await makeFinalInvoicePdf({
        number: invNum, dateStr, client: { name: nom, email },
        typeLabel: garde.type || "Séance",
        seanceDateFr: garde.date ? frDate(garde.date) : "",
        /* "Solde regle" doit etre ce qui vient d'etre encaisse, au centime. */
        total: etat.total, acompte: Math.max(0, etat.total - montant),
        /* Une ristourne accordee a la creation du lien : le tarif, puis la
           remise, pour que la facture dise d'ou vient le total. */
        lignes: lignesAjustement(etat.origine, etat.total),
        enseigne: marque.nom, email: marque.email(), tel: marque.tel
      });
    } else {
      invPdf = await makeComplementInvoicePdf({
        number: invNum, dateStr, client: { name: nom, email },
        libelle: "Règlement · " + seance, lignes: null, adresse: null, montant, troisFois,
        enseigne: marque.nom, email: marque.email(), tel: marque.tel
      });
    }
    await saveInvoice({
      number: invNum, kind: complet ? "solde" : "complement", pdf: invPdf,
      client: { name: nom, email }, montant, dateStr,
      detail: ("Solde - " + seance).slice(0, 300) + " (lien " + code + ")"
    });
  } catch (e) { invNum = null; invPdf = null; }

  try {
    if (data) {
      const dejaNote = (data.paiements || []).some(x => x &&
        (x.stripeSession === session.id || (x.soldeEnLigne && x.soldeEnLigne.session === session.id)));
      if (!dejaNote) {
        const ligne = "Solde de " + enEuros(montant) + " réglé en ligne le " + dateStr
          + " par lien de paiement" + (troisFois ? ", en 3 fois avec Klarna" : "") + "."
          + (invNum ? " Facture " + invNum + "." : "");
        if (normal) {
          if (complet) p.statut = "Solde";
          else {
            /* Le total a ete releve apres l'envoi du lien : elle a regle
               moins que ce qui reste. On ajoute a ce qui est deja verse. */
            p.acompte = String(Math.round((etat.regle + montant) * 100) / 100);
            p.statut = "Acompte recu";
          }
          p.notes = (p.notes ? p.notes + "\n" : "") + ligne;
          p.soldeEnLigne = { montant, le: jour, lienCode: code, troisFois,
                             facture: invNum || "", session: session.id };
          p.majServeur = now;
        } else {
          data.paiements.push({
            id: uid(), brand: marque.cle, clientId: lien.clientId || "",
            label: ("Solde réglé en ligne · " + seance).slice(0, 120),
            total: String(montant), acompte: String(montant), statut: "Solde",
            date: jour, dueDate: "",
            notes: ligne + "\n" + (p
              ? "Le paiement de la séance était déjà noté soldé : à vérifier, elle a peut-être réglé deux fois."
              : "Le paiement de la séance n'a pas été retrouvé dans le CRM : à rapprocher à la main."),
            stripeSession: session.id, invoiceNumber: invNum || "", lienCode: code
          });
          data.taches = data.taches || [];
          data.taches.push({
            id: uid(), done: false, priority: "Haute", clientId: lien.clientId || "",
            title: "Solde réglé en ligne à vérifier : " + nom, dueDate: jour,
            notes: nom + " a réglé " + enEuros(montant) + " par le lien du solde (" + seance + ")."
              + (p ? "\nOr ce paiement était déjà noté soldé dans le CRM : vérifie qu'elle n'a pas payé deux fois, et rembourse sur Stripe si besoin."
                   : "\nLe paiement d'origine est introuvable dans le CRM : une ligne à part a été ajoutée, à rapprocher à la main."),
            stripeSession: session.id, lienCode: code
          });
        }
        data.t = now;
        await store.setJSON("data", data);
      }
    }
  } catch (e) {}

  lien.statut = "paye"; lien.paidAt = now; lien.sessionId = session.id;
  lien.invoiceNumber = invNum || "";
  lien.choix = { id: "", titre: lien.libelle, montant };
  lien.montant = montant;
  try { await lstore.setJSON("l-" + code, lien); } catch (e) {}
  await majIndex(lstore, code, { statut: "paye", paidAt: now, montant });

  try {
    await notifyAll("Solde réglé · " + enEuros(montant),
      nom + " · " + seance + (troisFois ? " · en 3 fois avec Klarna" : "")
      + (normal ? (complet ? " · séance soldée." : ".") : " · à vérifier."), "/");
  } catch (e) {}

  if (email) {
    const aVenir = !!garde.date && garde.date >= jour;
    const html =
      "<p>Bonjour " + esc(lien.prenom || md.prenom || "") + " !</p>" +
      "<p>Votre règlement de <b>" + enEuros(montant) + "</b> est bien enregistré"
        + (troisFois ? ", en 3 fois sans frais avec Klarna" : "") + ".</p>" +
      (complet
        ? "<p>Votre séance est maintenant réglée en totalité"
          + (aVenir ? " : il n'y aura rien à régler le jour de la séance." : ".") + "</p>"
          + "<ul style=\"padding-left:18px;line-height:1.7\">"
          + "<li>" + esc(seance) + " · " + enEuros(etat.origine > etat.total + 0.005 ? etat.origine : etat.total) + "</li>"
          + (etat.origine > etat.total + 0.005
              ? "<li>Remise · - " + enEuros(etat.origine - etat.total) + "</li>" : "")
          + "<li>Déjà réglé avant · " + enEuros(Math.max(0, etat.total - montant)) + "</li>"
          + "<li><b>Solde réglé aujourd'hui · " + enEuros(montant) + "</b></li></ul>"
        : "<p>" + esc(seance) + "</p>") +
      (invPdf ? "<p>Votre facture est en pièce jointe.</p>" : "") +
      "<p>Une question ? Répondez à cet email" + (marque.tel ? " ou appelez le " + marque.tel : "") + ".</p>" +
      "<p>À très vite<br>" + esc(marque.signature) + "</p>";
    try {
      await sendMail({
        to: email, subject: "Votre séance est réglée · " + marque.nom, html, marque: marque.cle,
        attachments: invPdf
          ? [{ filename: "Facture-" + (invNum || "solde") + ".pdf", content: invPdf, contentType: "application/pdf" }]
          : []
      });
    } catch (e) {}
  }
}

/* La formation "Oser" de Matt la Photo, achetee sur son site (compte Stripe
   Matt la Photo). Le code d'acces part par mail, avec la facture ; la
   recette entre dans le CRM. Le code lui-meme peut deja exister : la page
   de remerciement l'a peut-etre cree avant que Stripe nous previenne (voir
   mlp-formation.mjs), c'est alors le meme. */
async function traiterFormation(session) {
  const cd = session.customer_details || {};
  const email = (cd.email || session.customer_email || "").trim();
  const nom = (cd.name || "").trim();
  const montant = Math.round((session.amount_total || 0) / 100);
  const v = await codePourVente({ sessionId: session.id, email, montant });
  /* Stripe peut rejouer l'evenement : une seule facture, un seul mail. */
  if (v.traitee) return;
  const marque = marqueDe("matt-la-photo");
  const code = afficherCode(v.code);
  const now = Date.now();
  const dateStr = new Date(now).toLocaleDateString("fr-FR");
  const lignes = [{ libelle: FORMATION.libelle, detail: "Code d'accès personnel " + code, montant }];

  let invNum = null, invPdf = null;
  try {
    invNum = await nextInvoiceNumber(marque.serieFactures);
    invPdf = await makeComplementInvoicePdf({
      number: invNum, dateStr, client: { name: nom || email, email },
      libelle: FORMATION.libelle, lignes, adresse: null, montant, troisFois: false,
      enseigne: marque.nom, email: marque.email(), tel: marque.tel
    });
    await saveInvoice({ number: invNum, kind: "complement", pdf: invPdf, client: { name: nom || email, email },
      montant, dateStr, detail: FORMATION.libelle + " (code " + code + ")" });
  } catch (e) { invNum = null; invPdf = null; }

  try {
    const store = crmStore();
    const data = await loadData(store);
    if (!(data.paiements || []).some(p => p.stripeSession === session.id)) {
      data.paiements.push({
        id: uid(), brand: marque.cle, clientId: "",
        label: ("Formation « " + FORMATION.nom + " » · " + (nom || email)).slice(0, 120),
        total: String(montant), acompte: String(montant), statut: "Solde",
        date: new Date(now).toISOString().slice(0, 10), dueDate: "",
        notes: "Formation vendue en ligne sur le site Matt la Photo. " + (email ? "Acheteur : " + email + ". " : "")
          + "Code " + code + "." + (invNum ? " Facture " + invNum + "." : ""),
        stripeSession: session.id, invoiceNumber: invNum || ""
      });
      data.t = now;
      await store.setJSON("data", data);
    }
  } catch (e) {}

  v.traitee = now; v.facture = invNum || "";
  try { await enregistrerVente(v); } catch (e) {}

  try { await notifyAll("Formation vendue · " + montant + " €", (nom || email || "Un acheteur") + " · « " + FORMATION.nom + " »", "/"); } catch (e) {}

  if (email) {
    const lien = marque.site() + "/cours.html#code=" + v.code;
    const html =
      "<p>Bonjour" + (nom ? " " + esc(nom.split(" ")[0]) : "") + " !</p>" +
      "<p>Merci pour ton achat de la formation <b>« " + esc(FORMATION.nom) + " »</b>. Voici ton code d'accès personnel :</p>" +
      "<p style=\"font-size:24px;font-weight:bold;letter-spacing:2px;font-family:monospace\">" + esc(code) + "</p>" +
      "<p>Il sert <b>une seule fois</b>, à créer ton compte. Ensuite, tu entres avec ton mail et ton mot de passe.</p>" +
      "<p><a href=\"" + esc(lien) + "\" style=\"display:inline-block;background:#FF7518;color:#fff;padding:12px 20px;"
        + "border-radius:999px;text-decoration:none;font-weight:bold\">Créer mon compte</a></p>" +
      (invPdf ? "<p>Ta facture est en pièce jointe.</p>" : "") +
      "<p>Une question ? Réponds simplement à ce mail.</p>" +
      "<p>À très vite<br>" + esc(marque.signature) + "</p>";
    try {
      /* La formation tutoie, comme Matt dans ses videos. */
      await sendMail({ to: email, subject: "Ton accès à la formation « " + FORMATION.nom + " »", html, marque: marque.cle,
        attachments: invPdf ? [{ filename: "Facture-" + (invNum || "formation") + ".pdf", content: invPdf, contentType: "application/pdf" }] : [] });
    } catch (e) {}
  }
}

/* Un shooting portrait Matt la Photo reserve et paye (compte Stripe Matt la
   Photo, voir mlp-resa.mjs) : meme chemin qu'une reservation Mybabyshoot,
   mais tout au nom de Matt la Photo (fiche, seance et paiement de sa
   marque, facture MLP, son mail). Une seance Mybabyshoot au meme moment ne
   bloque pas le shooting (priorite a Mybabyshoot, choix de Matt) : on le
   signale et on pose un rappel pour decaler. */
async function traiterResaMlp(session, md) {
  const store = crmStore();
  const data = await loadData(store);
  if (data.seances.some(s => s.stripeSession === session.id) || data.paiements.some(p => p.stripeSession === session.id)) return;
  const now = Date.now();
  pruneLocks(data, now);
  const marque = marqueDe("matt-la-photo");
  const f = FORMULES_MLP[md.gamme] || { nom: String(md.gamme || "?"), prix: 0, retouches: null };
  const date = md.date, time = md.time;
  const acompte = Number(md.acompte) || 0, total = Number(md.total) || acompte;
  const photos = parseInt(md.photos, 10) || 0, fraisDepl = Number(md.fraisDepl) || 0;
  const prenom = md.prenom || "", nom = md.nom || "";
  const email = (md.email || session.customer_email || "").trim(), tel = (md.tel || "").trim();
  const name = [prenom, nom].filter(Boolean).join(" ").trim() || "Client Matt la Photo";
  const toutRegle = md.integral === "1";
  const lieu = md.lieuExt || "";

  let client = data.clients.find(c => c.brand === BRAND_MLP &&
    ((email && c.email && c.email.toLowerCase() === email.toLowerCase()) ||
     (tel && c.tel && c.tel.replace(/\s/g, "") === tel.replace(/\s/g, ""))));
  if (!client) {
    client = { id: uid(), brand: BRAND_MLP, name, status: "Confirme", type: "Shooting", tel, email, insta: "",
      source: "Réservation site Matt la Photo", origineWeb: String(md.origine || "Direct"), notes: "", fromSite: true, createdAt: now };
    data.clients.push(client);
  } else {
    client.tel = client.tel || tel; client.email = client.email || email;
    /* Une ancienne cliente archivee qui reserve de nouveau revient dans la liste. */
    if (!["Seance faite", "Livre"].includes(client.status)) client.status = "Confirme";
    /* majServeur : le site a change cette fiche. Studio, ouvert ailleurs, sait
       alors qu'il doit reprendre ce changement au lieu de l'ecraser. */
    client.majServeur = now;
  }

  const nomDe = (s) => (data.clients.find(c => c.id === s.clientId) || {}).name || "une autre cliente";
  /* Un autre shooting sur ce creneau : la page Stripe reste payable 24 h,
     le verrou ne tient que 3 minutes. On garde l'argent et on previent. */
  const autre = data.seances.find(s => s.brand === BRAND_MLP && s.date === date && s.time === time && s.status !== "Annulee" && s.type !== "Indispo");
  const mbs = seanceMybabyshootSur(data, date, time);
  const nomFormule = f.video ? f.nom : "Formule " + f.nom;
  const formuleTxt = nomFormule + " (" + contenuFormule(f) + ")"
    + (photos ? ", " + photos + " photo" + (photos > 1 ? "s" : "") + " retouchée" + (photos > 1 ? "s" : "") + " en plus" : "") + ".";

  data.seances.push({
    id: uid(), clientId: client.id, brand: BRAND_MLP, type: "Shooting portrait",
    date, time, place: lieu, status: "A venir",
    notes: (autre ? "CRÉNEAU EN DOUBLE : " + nomDe(autre) + " a déjà ce créneau. À déplacer. " : "")
      + (mbs ? "EN MÊME TEMPS QU'UNE SÉANCE MYBABYSHOOT (" + nomDe(mbs) + " à " + (mbs.time || "?") + ") : Mybabyshoot est prioritaire, ce shooting est à décaler. " : "")
      /* L'offre video : l'accord, sa date, et le compte a identifier. */
      + (md.video === "1" ? "OFFRE VIDÉO : accord pour être filmé(e) et publié(e) sur TikTok et Instagram donné en réservant, le "
          + new Date(md.consentVideo || now).toLocaleString("fr-FR", { timeZone: "Europe/Paris" }) + "."
          + (md.reseau ? " Compte à identifier : " + md.reseau + "." : " Pas de compte à identifier.") + " " : "")
      + "Réservation en ligne. " + formuleTxt + " Total " + total + " €, "
      + (toutRegle ? "réglé en totalité en 3 fois avec Klarna, rien à encaisser le jour J." : "acompte " + acompte + " € encaissé.")
      + (fraisDepl ? " Lieu : " + lieu + " (frais de déplacement " + fraisDepl + " € compris dans le total)."
        : md.lieuMode === "studio" ? " Lieu : au studio (adresse à lui envoyer avant la séance)."
        : lieu ? " Lieu : " + lieu + ". Déplacement offert dans " + RAYON_MLP_KM + " km autour de Lyon ; au-delà, frais à convenir avec " + (prenom || "la personne") + "." : ""),
    createdAt: now, stripeSession: session.id
  });
  data.paiements.push({
    id: uid(), brand: BRAND_MLP, clientId: client.id,
    label: toutRegle ? "Shooting portrait réglé en ligne" : "Acompte shooting portrait",
    total: String(total), acompte: String(acompte), statut: toutRegle ? "Solde" : "Acompte recu",
    date: new Date(now).toISOString().slice(0, 10), dueDate: date,
    notes: (toutRegle ? "Totalité réglée en ligne en 3 fois avec Klarna, rien à encaisser le jour J. " : "Réglé en ligne via Stripe. ") + formuleTxt
      + (fraisDepl ? " Déplacement " + fraisDepl + " €." : ""),
    stripeSession: session.id
  });
  data.taches = data.taches || [];
  const aujourdhui = new Date(now).toISOString().slice(0, 10);
  if (autre) data.taches.push({ id: uid(), done: false, priority: "Haute", clientId: client.id, dueDate: aujourdhui,
    title: "Shooting en double — " + name + " et " + nomDe(autre),
    notes: "Les deux ont payé pour le " + frDate(date) + " à " + time + ". " + nomDe(autre) + " a réservé en premier : appelez " + name + " pour une autre date.",
    stripeSession: session.id });
  if (mbs) data.taches.push({ id: uid(), done: false, priority: "Haute", clientId: client.id, dueDate: aujourdhui,
    title: "Décaler le shooting de " + name,
    notes: "Shooting Matt la Photo réservé le " + frDate(date) + " à " + time + ", en même temps que la séance Mybabyshoot de "
      + nomDe(mbs) + " (" + (mbs.time || "journée") + "). Mybabyshoot est prioritaire : appelez " + name + " pour décaler.",
    stripeSession: session.id });
  /* Le lieu (25/10/2026) : l'adresse du studio a envoyer, ou l'endroit exact
     a caler en exterieur. Le rappel tombe 2 jours avant (aujourd'hui si
     c'est plus proche). */
  if (md.lieuMode === "studio" || md.lieuMode === "exterieur") {
    const deuxJoursAvant = new Date(Date.parse(date + "T12:00:00Z") - 2 * 86400000).toISOString().slice(0, 10);
    data.taches.push({ id: uid(), done: false, priority: "Normale", clientId: client.id,
      dueDate: deuxJoursAvant > aujourdhui ? deuxJoursAvant : aujourdhui,
      title: (md.lieuMode === "studio" ? "Envoyer l'adresse du studio à " : "Caler le lieu exact du shooting avec ") + name,
      notes: "Shooting du " + frDate(date) + " à " + time + ". " + lieu + "."
        + (md.lieuMode === "exterieur" ? "\nPlus de " + RAYON_MLP_KM + " km autour de Lyon : convenir des frais de déplacement avant le shooting (réglés le jour J)." : ""),
      stripeSession: session.id });
  }
  /* La video a tourner et a publier : le rappel tombe le jour du shooting. */
  if (md.video === "1") data.taches.push({ id: uid(), done: false, priority: "Haute", clientId: client.id, dueDate: date,
    title: "Vidéo à tourner et publier — " + name,
    notes: "Offre Matt la Photo : tourner la vidéo pendant le shooting, puis la publier sur TikTok et Instagram."
      + (md.reseau ? "\nL'identifier : " + md.reseau + "." : "") + "\nAccord donné en réservant (voir la séance).",
    stripeSession: session.id });
  if (md.lockId) data.mbsLocks = data.mbsLocks.filter(l => l.id !== md.lockId);
  data.t = now;
  await store.setJSON("data", data);

  try { await notifyAll("Nouveau shooting · Matt la Photo",
    name + " · " + frDate(date) + " à " + time + " · " + (toutRegle ? "réglé en 3 fois" : "acompte " + acompte + " €")
      + (mbs ? " · EN MÊME TEMPS QU'UNE SÉANCE MYBABYSHOOT" : ""), "/"); } catch (e) {}

  let invNum = null, invPdf = null;
  try {
    const dateStr = new Date(now).toLocaleDateString("fr-FR");
    invNum = await nextInvoiceNumber(marque.serieFactures);
    const lignes = [{ libelle: (f.video ? f.nom + " : shooting + vidéo" : "Formule " + f.nom) + " (" + retouchesTexte(f) + ")", montant: f.prix }];
    if (photos) lignes.push({ libelle: photos + " photo" + (photos > 1 ? "s" : "") + " retouchée" + (photos > 1 ? "s" : "") + " en plus", montant: prixPhotos(photos) });
    if (fraisDepl) lignes.push({ libelle: "Frais de déplacement" + (md.km ? " (" + md.km + " km)" : ""), montant: fraisDepl });
    const commun = { number: invNum, dateStr, client: { name, email }, typeLabel: "Shooting portrait", seanceDateFr: frDate(date),
      lignes, enseigne: marque.nom, email: marque.email(), tel: marque.tel };
    invPdf = toutRegle
      ? await makeFinalInvoicePdf({ ...commun, total, acompte: 0 })
      : await makeInvoicePdf({ ...commun, time, acompte, total, lieu });
    await saveInvoice({ number: invNum, kind: toutRegle ? "solde" : "acompte", pdf: invPdf, client: { name, email },
      montant: toutRegle ? total : acompte, dateStr,
      detail: (toutRegle ? "Shooting réglé " : "Acompte shooting ") + "du " + frDate(date) + " a " + time + " (Matt la Photo)" });
  } catch (e) { invNum = null; invPdf = null; }

  if (email) {
    const reste = Math.max(0, total - acompte);
    const html =
      "<p>Bonjour " + esc(prenom) + " !</p>" +
      "<p>Votre shooting est bien réservé. Merci pour votre confiance, j'ai hâte !</p>" +
      "<ul>" +
      "<li><b>Formule :</b> " + esc(f.nom) + ", " + esc(contenuFormule(f)) + (photos ? " + " + photos + " en plus" : "") + "</li>" +
      "<li><b>Date :</b> " + frDate(date) + " à " + esc(time.replace(":", "h")) + "</li>" +
      (lieu ? "<li><b>Lieu :</b> " + esc(lieu) + "</li>" : "") +
      (toutRegle
        ? "<li><b>Shooting réglé :</b> " + total + " €, en 3 fois avec Klarna</li><li><b>À régler le jour J :</b> rien, tout est payé</li>"
        : "<li><b>Acompte réglé :</b> " + acompte + " €</li><li><b>Solde le jour du shooting :</b> " + reste + " €</li>") +
      "</ul>" +
      (invPdf ? (toutRegle ? "<p>Votre facture est en pièce jointe.</p>"
        : "<p>Votre facture d'acompte est en pièce jointe. La facture complète suivra le dernier règlement.</p>") : "") +
      (md.video === "1"
        ? "<p>Pendant le shooting, je tourne aussi la vidéo que je publierai sur TikTok et Instagram" + (md.reseau ? ", en vous identifiant (" + esc(md.reseau) + ")" : "") + ". Vous m'avez donné votre accord en réservant ; si vous changez d'avis, dites-le-moi simplement.</p>"
        : "") +
      (md.lieuMode === "studio" ? "<p>Je vous envoie l'adresse exacte du studio quelques jours avant la séance.</p>"
        : md.lieuMode === "exterieur" ? "<p>On cale ensemble l'endroit exact avant le jour J. Le déplacement est offert dans un rayon de " + RAYON_MLP_KM
          + " km autour de Lyon ; au-delà, on convient des frais de déplacement avant le shooting.</p>" : "") +
      "<p>Une question d'ici le jour J (tenues, lieu précis) ? Répondez simplement à ce mail.</p>" +
      "<p>À très vite<br>" + esc(marque.signature) + "</p>";
    try {
      await sendMail({ to: email, subject: "Votre shooting est réservé · " + marque.nom, html, marque: marque.cle,
        attachments: invPdf ? [{ filename: "Facture-" + (invNum || "shooting") + ".pdf", content: invPdf, contentType: "application/pdf" }] : [] });
    } catch (e) {}
  }
}

/* Un shooting commence mais jamais paye : on garde le contact (Prospect de la
   marque Matt la Photo), on previent Matt, et on relance avec douceur. */
async function traiterAbandonMlp(session, md) {
  const store = crmStore();
  const data = await loadData(store);
  if ((data.clients || []).some(c => c.abandonSession === session.id)) return;
  const now = Date.now();
  const marque = marqueDe("matt-la-photo");
  const prenom = md.prenom || "", nom = md.nom || "";
  const email = (md.email || session.customer_email || "").trim(), tel = (md.tel || "").trim();
  const qui = [prenom, nom].filter(Boolean).join(" ").trim() || "Prospect";
  const ligne = "Shooting commencé le " + new Date(now).toLocaleDateString("fr-FR") + " (" + frDate(md.date) + " à " + md.time
    + ", " + (md.total || "?") + " €) mais paiement non finalisé.";
  const dup = data.clients.find(c => c.brand === BRAND_MLP &&
    ((email && c.email && c.email.toLowerCase() === email.toLowerCase()) || (tel && c.tel && c.tel.replace(/\s/g, "") === tel.replace(/\s/g, ""))));
  if (dup) { dup.notes = (dup.notes ? dup.notes + "\n" : "") + ligne; dup.abandonSession = session.id; dup.fromSite = true; dup.majServeur = now; }
  else data.clients.push({ id: uid(), brand: BRAND_MLP, name: qui, status: "Prospect", type: "Shooting", tel, email, insta: "",
    source: "Réservation abandonnée, site Matt la Photo", notes: ligne, fromSite: true, abandonSession: session.id, createdAt: now });
  data.t = now;
  await store.setJSON("data", data);
  try { await notifyAll("Shooting non finalisé · Matt la Photo", qui + " · " + frDate(md.date) + (tel ? " · " + tel : ""), "/"); } catch (e) {}
  if (email) {
    const html = "<p>Bonjour " + esc(prenom) + ",</p>"
      + "<p>Vous avez commencé à réserver un <b>shooting portrait</b>, et la réservation n'est pas allée au bout. Aucun souci : le créneau a simplement été libéré.</p>"
      + "<p>Si vous avez toujours envie de faire ce shooting, tout est encore possible :</p>"
      + "<p><a href=\"" + esc(marque.site() + "/shooting.html#reserver") + "\" style=\"display:inline-block;background:#FF7518;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold\">Choisir une nouvelle date</a></p>"
      + "<p>Une question sur le lieu, les tenues ou le déroulé ? Répondez simplement à ce mail.</p>"
      + "<p>À très vite<br>" + esc(marque.signature) + "</p>"
      + "<p style=\"font-size:12px;color:#888\">Vous recevez ce message car une réservation a été commencée avec cette adresse. Si ce n'était pas vous, ignorez simplement ce mail.</p>";
    try { await sendMail({ to: email, subject: "Votre shooting est resté en attente", html, marque: marque.cle }); } catch (e) {}
  }
}

/* Bon cadeau paye : on cree le code, on l'envoie a l'acheteur (bon a imprimer
   ou a transferer), on previent Matt et on trace l'encaissement dans le CRM. */
async function traiterBonCadeau(session, md) {
  const store = crmStore();
  const data  = await loadData(store);
  const now   = Date.now();

  // idempotence : un seul bon par session Stripe
  if ((data.paiements || []).some(p => p.stripeSession === session.id))
    return;

  const montant = Number(md.montant) || Math.round((session.amount_total || 0) / 100);
  const prenom  = md.prenom || "";
  const nom     = md.nom || "";
  const email   = (md.email || session.customer_email || "").trim();
  const tel     = (md.tel || "").trim();
  const name    = [prenom, nom].filter(Boolean).join(" ").trim() || "Acheteur bon cadeau";

  const coupon = await createGiftCoupon(couponStore(), {
    amount: montant,
    formule: md.label || "",
    seance: md.seance || "grossesse",
    style: md.style || "",
    acheteur: { nom: name, email, tel },
    beneficiaire: md.pour || "",
    message: md.mot || "",
    sessionId: session.id, now
  });
  if (!coupon) throw new Error("code_non_cree");

  // Fiche acheteur dans le CRM (c'est un contact, pas encore une seance).
  let client = data.clients.find(c =>
    c.brand === BRAND &&
    ((email && c.email && c.email.toLowerCase() === email.toLowerCase()) ||
     (tel && c.tel && c.tel.replace(/\s/g, "") === tel.replace(/\s/g, "")))
  );
  const ligne = "Bon cadeau " + prettyGift(coupon.code) + " · " + (md.label || "") + " " + SEANCE_TXT[coupon.seance]
    + " · " + montant + " €" + (md.noel ? " (prix de Noël, -" + md.noel + " €)" : "")
    + " acheté le " + new Date(now).toLocaleDateString("fr-FR")
    + (md.pour ? " pour " + md.pour : "") + ". Valable jusqu'au " + frDateShort(coupon.expiresAt) + ".";
  if (!client) {
    client = {
      id: uid(), brand: BRAND, name, status: "Client", type: "Bon cadeau",
      tel, email, insta: "", source: "Bon cadeau", notes: ligne,
      fromSite: true, createdAt: now
    };
    data.clients.push(client);
  } else {
    // deja fiche : on recupere les coordonnees qui manquaient encore.
    /* 10/11/2026 (Matt) : quelqu'un qui achete un bon cadeau n'est plus un
       prospect, c'est une cliente. Une fiche deja plus avancee (seance
       reservee, faite, livree) garde son statut. */
    client.tel   = client.tel   || tel;
    client.email = client.email || email;
    client.notes = (client.notes ? client.notes + "\n" : "") + ligne;
    if (!client.status || ["Prospect", "Devis envoye", "Archive"].includes(client.status)) client.status = "Client";
    /* majServeur : le site a change cette fiche. Studio, ouvert ailleurs, sait
       alors qu'il doit reprendre ce changement au lieu de l'ecraser. */
    client.majServeur = now;
  }

  // Facture du bon (PDF) : meme numerotation continue que les autres factures.
  // Non bloquant : une facture ratee ne doit pas faire perdre la vente.
  let invNum = null, invPdf = null;
  try {
    invNum = await nextInvoiceNumber();
    invPdf = await makeGiftInvoicePdf({
      number: invNum,
      dateStr: new Date(now).toLocaleDateString("fr-FR"),
      client: { name, email },
      formule: md.label || "",
      seanceLabel: SEANCE_TXT[coupon.seance] || "",
      code: prettyGift(coupon.code),
      montant
    });
    await saveInvoice({
      number: invNum, kind: "cadeau", pdf: invPdf,
      client: { name, email }, montant,
      dateStr: new Date(now).toLocaleDateString("fr-FR"),
      detail: "Bon cadeau " + prettyGift(coupon.code) + " · " + (md.label || "")
    });
  } catch (e) { /* non bloquant */ }

  data.paiements.push({
    id: uid(), brand: BRAND, clientId: client.id,
    label: "Bon cadeau " + prettyGift(coupon.code),
    total: String(montant), acompte: String(montant), statut: "Solde",
    date: new Date(now).toISOString().slice(0, 10), dueDate: "",
    notes: "Encaissé en ligne via Stripe. " + ligne + (invNum ? " Facture " + invNum + "." : ""),
    stripeSession: session.id, invoiceNumber: invNum || ""
  });

  data.t = now;
  await store.setJSON("data", data);

  try {
    await notifyAll(
      "Bon cadeau vendu",
      name + " · " + montant + " €" + (md.pour ? " pour " + md.pour : ""),
      "/"
    );
  } catch (e) {}

  if (email) {
    const site = siteClient(md);
    const html = htmlBonCadeau({
      prenom, pour: md.pour || "", mot: md.mot || "", label: md.label || "",
      seance: coupon.seance, code: coupon.code, expiresAt: coupon.expiresAt,
      montant, site, avecFacture: !!invPdf
    });
    await sendMail({
      to: email,
      subject: "Votre bon cadeau Mybabyshoot",
      html,
      attachments: invPdf
        ? [{ filename: "Facture-" + (invNum || "bon-cadeau") + ".pdf", content: invPdf, contentType: "application/pdf" }]
        : []
    });
  }
}

/* Reservation commencee mais jamais payee : on cree un prospect dans le CRM,
   on previent Matt, et on envoie un email doux avec le lien pour reprendre. */
async function traiterAbandon(session, md) {
  const store = crmStore();
  const data  = await loadData(store);
  const now   = Date.now();

  // idempotence : une seule relance par session Stripe
  if ((data.clients || []).some(c => c.abandonSession === session.id)) return;

  /* Un lien a prix convenu : si elle a fini par reserver avec (le code est
     consomme), il n'y a rien a relancer. Sinon la relance la renvoie vers
     SA page, avec ses montants, et non vers les tarifs publics. */
  let lienSurMesure = "";
  if (md.kind === "surmesure" && md.coupon) {
    try {
      const c = await couponStore().get("c-" + md.coupon, { type: "json" });
      if (c && c.usedAt) return;
    } catch (e) {}
    lienSurMesure = siteClient(md) + "/reserver.html?c=" + md.coupon;
  }

  const prenom = md.prenom || "";
  const nom    = md.nom || "";
  const email  = (md.email || session.customer_email || "").trim();
  const tel    = md.tel || "";
  const typeLbl = typeLabelFr(md.type || "grossesse");
  const nomComplet = [prenom, nom].filter(Boolean).join(" ").trim() || "Prospect";
  const ligne = "Réservation commencée le " + new Date(now).toLocaleDateString("fr-FR")
    + " (" + typeLbl + " le " + frDate(md.date) + " à " + md.time + ", " + (md.total || "?") + " €) mais paiement non finalisé."
    + (Number(md.jumeaux) > 0 ? " JUMEAUX." : "")
    + (md.supplementSeul === "1" ? " Séance avec bon cadeau ou code : il ne restait à régler que " + (md.total || "?") + " € (" + nomSupplements(md).toLowerCase() + ")." : "");

  // fiche existante (meme email ou meme telephone) sinon nouveau prospect
  const dup = (data.clients || []).find(c =>
    c.brand === BRAND &&
    ((email && c.email && c.email.toLowerCase() === email.toLowerCase()) ||
     (tel && c.tel && c.tel.replace(/\s/g, "") === tel.replace(/\s/g, ""))));

  if (dup) {
    dup.notes = (dup.notes ? dup.notes + "\n" : "") + ligne;
    dup.abandonSession = session.id;
    dup.fromSite = true;
    dup.majServeur = now;
  } else {
    data.clients.push({
      id: uid(), brand: BRAND, name: nomComplet, status: "Prospect",
      type: typeLbl, tel, email, insta: "",
      source: "Réservation abandonnée", notes: ligne,
      fromSite: true, abandonSession: session.id, createdAt: now
    });
  }
  data.t = now;
  await store.setJSON("data", data);

  try {
    await notifyAll(
      "Réservation non finalisée",
      nomComplet + " · " + typeLbl + " le " + frDate(md.date) + (tel ? " · " + tel : ""),
      "/"
    );
  } catch (e) {}

  // email doux au prospect (uniquement s'il a laisse son email)
  if (email) {
    const site = siteClient(md);
    const html =
      "<p>Bonjour " + (prenom || "") + ",</p>" +
      "<p>Vous avez commencé à réserver une <b>séance " + typeLabelCliente(md.type || "grossesse").toLowerCase() + "</b> au studio, et la réservation n'est pas allée au bout. Aucun souci : votre créneau a simplement été libéré.</p>" +
      "<p>Si vous souhaitez toujours venir, tout est encore possible :</p>" +
      "<p><a href=\"" + (lienSurMesure || site + "/#tarifs") + "\" style=\"background:#5E4430;color:#FAF4EA;padding:12px 22px;border-radius:999px;text-decoration:none;display:inline-block\">Choisir une nouvelle date</a></p>" +
      "<p>Et si vous avez la moindre question (déroulement, tenues, meilleur moment pour la séance), répondez simplement à cet email ou appelez-moi au <b>06 47 76 54 17</b>. Je réponds toujours avec plaisir.</p>" +
      "<p>À très vite,<br>Matteo · Mybabyshoot</p>" +
      "<p style=\"font-size:12px;color:#888\">Vous recevez ce message car une réservation a été commencée avec cette adresse. Si ce n'était pas vous, ignorez simplement cet email.</p>";
    try {
      await sendMail({
        to: email,
        subject: "Votre réservation au studio est restée en attente",
        html
      });
    } catch (e) {}
  }
}

export default async (request) => {
  if (request.method !== "POST") return new Response("method", { status: 405 });

  const secret = process.env.STRIPE_SECRET_KEY;
  const whSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !whSecret) return new Response("not configured", { status: 503 });

  const sig = request.headers.get("stripe-signature") || "";
  const raw = await request.text(); // corps brut indispensable pour la verification

  /* Deux comptes Stripe envoient ici : celui de Mybabyshoot, et celui de
     Matt la Photo (MLP_STRIPE_WEBHOOK_SECRET). Un evenement du compte Matt la
     Photo ne peut etre qu'une commande de SA galerie, ou l'achat de sa
     formation : rien d'autre n'y est traite (ni reservation, ni bon cadeau). */
  let event, compteMatt = false;
  try {
    const stripe = new Stripe(secret);
    event = await stripe.webhooks.constructEventAsync(raw, sig, whSecret);
  } catch (e) {
    const whMatt = process.env.MLP_STRIPE_WEBHOOK_SECRET;
    try {
      if (!whMatt) throw e;
      event = await new Stripe(process.env.MLP_STRIPE_SECRET_KEY || secret).webhooks.constructEventAsync(raw, sig, whMatt);
      compteMatt = true;
    } catch (e2) {
      return new Response("signature invalide", { status: 400 });
    }
  }
  if (compteMatt) {
    const s0 = (event.data && event.data.object) || {}, md0 = s0.metadata || {};
    /* La formation "Oser", vendue sur le site Matt la Photo. */
    if (event.type === "checkout.session.completed" && md0.app === "mlp-formation" && s0.payment_status === "paid") {
      try { await traiterFormation(s0); } catch (e) {}
      return new Response(JSON.stringify({ received: true, formation: true }), { status: 200 });
    }
    /* Un shooting portrait, reserve sur le site Matt la Photo. */
    if (md0.app === "mlp-resa") {
      if (event.type === "checkout.session.expired") {
        try { await traiterAbandonMlp(s0, md0); } catch (e) {}
        return new Response(JSON.stringify({ received: true, abandon: true }), { status: 200 });
      }
      if (event.type === "checkout.session.completed" && s0.payment_status === "paid") {
        try { await traiterResaMlp(s0, md0); } catch (e) {}
        return new Response(JSON.stringify({ received: true, shooting: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ received: true, unpaid: true }), { status: 200 });
    }
    if (event.type !== "checkout.session.completed" || md0.app !== "mbs-lien" || s0.payment_status !== "paid")
      return new Response(JSON.stringify({ received: true, ignored: "matt_la_photo" }), { status: 200 });
    try { await traiterLien(s0, md0, { compte: "matt-la-photo" }); } catch (e) {}
    return new Response(JSON.stringify({ received: true, lien: true }), { status: 200 });
  }

  const estAbandon = event.type === "checkout.session.expired";
  if (event.type !== "checkout.session.completed" && !estAbandon)
    return new Response(JSON.stringify({ received: true, ignored: event.type }), { status: 200 });

  const session = event.data.object;
  const md = session.metadata || {};

  // ---------- Complement regle par lien de paiement ----------
  if (md.app === "mbs-lien") {
    if (estAbandon || session.payment_status !== "paid")
      return new Response(JSON.stringify({ received: true, ignored: "lien_unpaid" }), { status: 200 });
    try { await traiterLien(session, md); } catch (e) {}
    return new Response(JSON.stringify({ received: true, lien: true }), { status: 200 });
  }

  // ---------- Achat d'un bon cadeau ----------
  if (md.app === "mbs-gift") {
    if (estAbandon || session.payment_status !== "paid")
      return new Response(JSON.stringify({ received: true, ignored: "gift_unpaid" }), { status: 200 });
    try { await traiterBonCadeau(session, md); } catch (e) {}
    return new Response(JSON.stringify({ received: true, gift: true }), { status: 200 });
  }

  if (md.app !== "mybabyshoot")
    return new Response(JSON.stringify({ received: true, ignored: "other_app" }), { status: 200 });

  // ---------- Reservation abandonnee : on garde le contact, on relance ----------
  if (estAbandon) {
    try { await traiterAbandon(session, md); } catch (e) {}
    return new Response(JSON.stringify({ received: true, abandon: true }), { status: 200 });
  }
  if (session.payment_status !== "paid")
    return new Response(JSON.stringify({ received: true, unpaid: true }), { status: 200 });

  const store = crmStore();
  const data = await loadData(store);

  // Idempotence : si cette session est deja enregistree, on ne refait rien.
  if (data.seances.some(s => s.stripeSession === session.id) ||
      data.paiements.some(p => p.stripeSession === session.id)) {
    return new Response(JSON.stringify({ received: true, already: true }), { status: 200 });
  }

  const now = Date.now();
  pruneLocks(data, now);

  /* Bon cadeau ou code de seconde seance, avec un supplement (dimanche, jumeaux) : lui seul est passe par Stripe. La
     reservation s'enregistre comme une reservation avec bon (mbs-resa-bon.mjs, la meme que sans
     paiement), avec en plus la ligne de paiement et la facture du supplement. */
  if (md.supplementSeul === "1") {
    const montant = Number(md.total) || 0;
    const nomC = [md.prenom, md.nom].filter(Boolean).join(" ").trim() || "Client Mybabyshoot";
    let facture = null;
    try {
      const numero = await nextInvoiceNumber(), dateStr = new Date(now).toLocaleDateString("fr-FR");
      const pdf = await makeFinalInvoicePdf({ number: numero, dateStr, client: { name: nomC, email: md.email || "" },
        typeLabel: typeLabelFr(md.type), seanceDateFr: frDate(md.date), total: montant, acompte: 0,
        lignes: lignesSupplements(md) });
      await saveInvoice({ number: numero, kind: "solde", pdf, client: { name: nomC, email: md.email || "" }, montant, dateStr,
        detail: nomSupplements(md) + ", séance " + typeLabelFr(md.type) + " du " + frDate(md.date) + " a " + md.time });
      facture = { numero, pdf };
    } catch (e) { /* non bloquant : une facture ratee ne doit pas casser la reservation */ }
    await confirmerReservationBon({ store, lockId: md.lockId, now, md, supplement: { montant, session: session.id, facture } });
    return new Response(JSON.stringify({ received: true, booked: true, supplement: true }), { status: 200 });
  }

  const type    = md.type || "grossesse";
  const date    = md.date, time = md.time;
  const acompte = Number(md.acompte) || 0;
  const total   = Number(md.total) || acompte;
  const prenom  = md.prenom || "";
  const nom     = md.nom || "";
  const email   = (md.email || "").trim();
  const tel     = (md.tel || "").trim();
  const name    = [prenom, nom].filter(Boolean).join(" ").trim() || "Client Mybabyshoot";
  const typeLbl = typeLabelFr(type);

  /* Les tirages papier payes des la reservation, transmis sous forme
     courte dans les metadonnees ("20x30:2,40x60:1"). On les relit avec la
     grille pour retrouver les vrais libelles : les metadonnees ne portent
     que des quantites, jamais des prix ni des noms. */
  const tiragesLignes = String(md.tirages || "").split(",").map(p => {
    const [cle, n] = p.split(":");
    const t = TAILLES.find(x => x.cle === cle);
    const q = parseInt(n, 10) || 0;
    /* Le papier choisi (18/12/2026) suit chaque ligne : « papier satiné ». */
    return (t && q > 0) ? (q + " tirage" + (q > 1 ? "s" : "") + " " + t.nom + (nomFinition(md.finition) ? ", " + nomFinition(md.finition) : "")) : "";
  }).filter(Boolean);

  // Client : regroupement par email OU telephone (comme crm-lead).
  let client = data.clients.find(c =>
    c.brand === BRAND &&
    ((email && c.email && c.email.toLowerCase() === email.toLowerCase()) ||
     (tel && c.tel && c.tel.replace(/\s/g, "") === tel.replace(/\s/g, "")))
  );
  if (!client) {
    client = {
      id: uid(), brand: BRAND, name, status: "Confirme", type: typeLbl,
      tel, email, insta: "", source: "Réservation site Mybabyshoot",
      origineWeb: String(md.origine || "Direct"),
      notes: "", fromSite: true, createdAt: now
    };
    data.clients.push(client);
  } else {
    client.tel = client.tel || tel;
    client.email = client.email || email;
    /* Elle vient de payer : ce n'est plus un prospect a relancer. On ne
       redescend jamais une fiche deja plus avancee. Une ancienne cliente
       archivee qui reserve de nouveau revient dans la liste (10/11/2026). */
    if (!["Seance faite", "Livre"].includes(client.status)) client.status = "Confirme";
    /* majServeur : le site a change cette fiche. Studio, ouvert ailleurs, sait
       alors qu'il doit reprendre ce changement au lieu de l'ecraser. */
    client.majServeur = now;
  }

  // Seance (apparait dans l'agenda du CRM).
  // En exterieur, le lieu est l'adresse du client, pas le studio.
  const fraisDepl = Number(md.fraisDepl) || 0;

  /* Le pack deux seances : "confort+prestige" devient une phrase lisible.
     Sans elle, la fiche n'afficherait qu'un total et Matt ne saurait pas
     combien de photos retoucher, ni pour laquelle des deux seances. */
  const paire = String(md.duo || "").split("+");
  /* Le Mini-shoot (30/11/2026) ne comprend pas les photos brutes : la fiche
     le dit, seance par seance, pour que Matt ne les offre pas par habitude
     (et ne les oublie pas pour une ancienne Essentielle). */
  const precisionsDuo = ["grossesse", "naissance"].map((s, i) => PRECISION_GAMME[paire[i]]
    ? " Séance " + s + " : " + PRECISION_GAMME[paire[i]] + "." : "").join("");
  const duoTexte = (NOM_GAMME[paire[0]] && NOM_GAMME[paire[1]])
    ? "Grossesse en " + NOM_GAMME[paire[0]] + ", naissance en " + NOM_GAMME[paire[1]] + "." + precisionsDuo
    : "";
  /* Une seance simple : sa formule, en clair. La galerie du CRM la relit
     pour savoir combien de retouches sont comprises (devinerGalerie). */
  const formuleTexte = md.gamme === "mini"
    /* Le mini-shoot : la fiche dit tout de suite ce qu'il comprend, et
       surtout ce qu'il ne comprend pas, avant que Matt prepare la galerie. */
    ? "Formule Mini-shoot spécial Noël (45 min, 5 photos retouchées, sans les photos brutes)."
    : (!duoTexte && md.type !== "duo" && NOM_GAMME[md.gamme])
    ? "Formule " + NOM_GAMME[md.gamme] + (PRECISION_GAMME[md.gamme] ? " (" + PRECISION_GAMME[md.gamme] + ")" : "") + "." : "";
  /* Le creneau a-t-il ete pris entre-temps ? Le verrou ne tient que 3
     minutes, la page Stripe reste payable 24 heures : une cliente qui paie
     tard peut tomber sur un creneau deja vendu. On ne refuse pas son
     argent, Stripe l'a pris ; on enregistre et on previent. */
  /* Un dimanche de decembre, seances habituelles et mini-shoots se partagent la journee : on cherche ce qui CHEVAUCHE. */
  const dejaPrise = dimancheDecembre(date) ? quiOccupeDimanche(data, date, time, md.gamme === "mini") : data.seances.find(x =>
    x.brand === BRAND && x.date === date && x.time === time && x.status !== "Annulee");
  const autreNom = dejaPrise
    ? ((data.clients.find(c => c.id === dejaPrise.clientId) || {}).name || "une autre cliente")
    : "";

  /* Paye en entier : en 3 fois (integral), ou d'un coup quand l'acompte
     couvre deja tout (le mini-shoot du dimanche). Rien a reclamer le jour J. */
  const toutRegle = md.integral === "1" || (total > 0 && acompte >= total);
  /* Les photos retouchees en plus prises en reservant (30/12/2026) : comptees
     dans le total et sur la facture, mais la fiche n'en disait rien. */
  const photosPlus = parseInt(md.photos, 10) || 0;
  data.seances.push({
    id: uid(), clientId: client.id, brand: BRAND, type: typeLbl,
    date, time, place: md.lieuExt || PLACE, status: "A venir",
    /* Une seance plus courte que les deux heures habituelles : l'agenda du
       site en tient compte pour les creneaux voisins (miniOccupe). */
    ...(md.gamme === "mini" ? { duree: 45 } : {}),
    ...champsFormule(md),
    ...(photosPlus > 0 ? { photosPlus } : {}),
    notes: (dejaPrise ? "CRÉNEAU EN DOUBLE : " + autreNom + " a déjà ce créneau. À déplacer, l'une ou l'autre. " : "")
      + "Réservation en ligne. " + (duoTexte ? duoTexte + " " : "") + (formuleTexte ? formuleTexte + " " : "")
      + (photosPlus > 0 ? "En plus de la formule : " + photosPlus + " photo" + (photosPlus > 1 ? "s retouchées" : " retouchée") + ", comprise" + (photosPlus > 1 ? "s" : "") + " dans le total. " : "")
      + (md.noel ? "Prix de Noël : -" + md.noel + " € déjà déduits. " : "")
      + (md.noelPack ? "Pack aux prix de Noël (100 € de moins par séance). " : "")
      + (Number(md.jumeaux) > 0 ? "JUMEAUX : supplément de " + md.jumeaux + " € compris dans le total" + (toutRegle ? ", déjà réglé. " : ", à régler avec le solde. ") : "")
      + (Number(md.dimanche) > 0 ? "Séance un dimanche : supplément de " + md.dimanche + " € compris dans le total" + (toutRegle ? ", déjà réglé. " : ", à régler avec le solde. ") : "")
      + "Total séance " + total + " €, "
      + (toutRegle ? "réglée intégralement, rien à encaisser le jour J." : "acompte " + acompte + " € encaissé.")
      + (md.lieuExt ? " SÉANCE EN EXTÉRIEUR à " + md.lieuExt
          + (fraisDepl ? " (frais de déplacement " + fraisDepl + " € compris dans le total)." : " (déplacement offert).") : "")
      + (md.coupon ? (md.kind === "surmesure"
          ? " Prix convenu par lien de réservation : " + md.total + " € au lieu de " + md.totalPlein + " €."
          : " Code promo " + prettyCode(md.coupon) + " (-" + md.remise + " €).") : ""),
    createdAt: now, stripeSession: session.id
  });

  /* Paiement. En integral, tout est encaisse : le CRM ne doit reclamer aucun
     solde le jour J, et la seance part directement en "Solde". */
  data.paiements.push({
    id: uid(), brand: BRAND, clientId: client.id,
    label: toutRegle ? ("Séance réglée en ligne " + typeLbl) : ("Acompte réservation " + typeLbl),
    total: String(total), acompte: String(acompte),
    statut: toutRegle ? "Solde" : "Acompte recu",
    date: new Date(now).toISOString().slice(0, 10), dueDate: date,
    notes: (toutRegle ? "Totalité réglée en ligne via Stripe, rien à encaisser le jour J." : "Réglé en ligne via Stripe.")
      + (md.noel ? " Prix de Noël (-" + md.noel + " €)." : "")
      + lignesSupplements(md).map(l => " " + l.libelle + " " + l.montant + " € compris dans le total.").join("")
      + (md.coupon ? (md.kind === "surmesure"
          ? " Prix convenu par lien de réservation : " + md.total + " € au lieu de " + md.totalPlein + " €, acompte " + md.acompte + " €."
          : " Code promo " + prettyCode(md.coupon) + " : -" + md.remise + " € (total plein " + md.totalPlein + " €).") : "")
      /* L'album et le coffret en bois (18/12/2026) : a preparer pour elle. */
      + (md.album === "1" ? "\nAlbum photo imprimé commandé." : "")
      + (md.coffret === "1" ? "\nCoffret en bois commandé (15 photos 13 × 18, à choisir dans sa galerie)." : "")
      + (tiragesLignes.length
          ? "\nTirages commandés et réglés d'avance :\n"
            + tiragesLignes.map(l => "· " + l).join("\n")
            + "\nElle choisira leurs photos et donnera son adresse dans sa galerie."
          : ""),
    /* Les memes tirages, lisibles par le CRM (18/12/2026) : en preparant
       la galerie, il les met d'office dans « Tirages deja regles ». */
    ...(tiragesLignes.length ? { tiragesPayes: tiragesPayesDe(md.tirages) } : {}),
    /* L'album et le coffret pris en reservant : la galerie les saura regles. */
    ...((md.album === "1" || md.coffret === "1") ? { produitsPayes: { ...(md.album === "1" ? { album: true } : {}), ...(md.coffret === "1" ? { coffret: true } : {}) } } : {}),
    stripeSession: session.id
  });

  /* Deux clientes sur le meme creneau : il faut appeler aujourd'hui, pas
     le jour de la seance. */
  if (dejaPrise) {
    data.taches = data.taches || [];
    data.taches.push({
      id: uid(), done: false,
      title: "Créneau en double — " + name + " et " + autreNom,
      dueDate: new Date(now).toISOString().slice(0, 10),
      priority: "Haute", clientId: client.id,
      notes: "Les deux ont payé pour le " + frDate(date) + " à " + time + "."
        + "\n" + autreNom + " a réservé en premier."
        + "\n\nSa page de paiement était restée ouverte : le créneau s'était libéré"
        + " entre-temps. Appelez " + name + " pour lui proposer une autre date.",
      stripeSession: session.id
    });
  }

  /* Un shooting Matt la Photo deja pose au meme moment : Mybabyshoot est
     prioritaire (choix de Matt, 24/10/2026), c'est le shooting qu'il faut
     decaler. Le rappel le dit le jour meme. */
  const shooting = shootingQuiChevauche(data, date, time);
  if (shooting) {
    const qui = (data.clients.find(c => c.id === shooting.clientId) || {}).name || "le client";
    data.taches = data.taches || [];
    data.taches.push({
      id: uid(), done: false, priority: "Haute", clientId: shooting.clientId || "",
      title: "Décaler le shooting de " + qui,
      dueDate: new Date(now).toISOString().slice(0, 10),
      notes: name + " vient de réserver une séance Mybabyshoot le " + frDate(date) + " à " + time
        + ", en même temps que le shooting Matt la Photo de " + qui + " (" + (shooting.time || "journée") + ")."
        + " Mybabyshoot est prioritaire : appelez " + qui + " pour décaler son shooting.",
      stripeSession: session.id
    });
  }

  /* Le pack ne bloque qu'un creneau : celui de la grossesse. La seance
     naissance se cale a la naissance de bebe, et rien ne le rappelait. */
  if (md.type === "duo") {
    data.taches = data.taches || [];
    data.taches.push({
      id: uid(), done: false,
      title: "Caler la séance naissance — " + name,
      /* Echeance le jour de la seance grossesse : c'est la que Matt voit
         la cliente, et le meilleur moment pour fixer la seconde date. */
      dueDate: date,
      priority: "Haute", clientId: client.id,
      notes: "Pack grossesse + naissance déjà réglé."
        + (duoTexte ? "\n" + duoTexte : "")
        + "\n\nÀ faire le jour de la séance grossesse : convenir avec elle"
        + " qu'elle prévienne dès la naissance, pour caler la séance"
        + " dans les 10 jours qui suivent.",
      stripeSession: session.id
    });
  }

  /* Les tirages payes d avance : "20x30:2,40x60:1". Au moment de reserver
     les photos n existaient pas, donc ni numeros ni adresse : c est le
     rappel ci-dessous qui evite que Matt encaisse sans jamais les reclamer. */
  if (tiragesLignes.length) {
    data.taches = data.taches || [];
    data.taches.push({
      id: uid(), done: false,
      title: "Tirages à préparer — " + name,
      /* Echeance le jour de la seance : c'est la que Matt la voit, et
         c'est le bon moment pour lui demander ses numeros de photos. */
      dueDate: date,
      priority: "Haute", clientId: client.id,
      notes: "Réglés d'avance à la réservation :\n"
        + tiragesLignes.map(l => "· " + l).join("\n")
        + "\n\nElle choisira leurs photos et donnera son adresse dans sa galerie :"
        + " en la préparant, vérifie « Tirages déjà réglés » (rempli d'office).",
      stripeSession: session.id
    });
  }

  // Liberation du verrou pose au checkout.
  if (md.lockId) data.mbsLocks = data.mbsLocks.filter(l => l.id !== md.lockId);

  // Le code promo n'est brule qu'ici : paiement confirme, donc usage definitif.
  if (md.coupon) {
    try { await consumeCoupon(couponStore(), md.coupon, session.id, now); } catch (e) {}
  }

  data.t = now;
  await store.setJSON("data", data);

  // Notification push a Matt.
  try {
    await notifyAll(
      "Nouvelle réservation Mybabyshoot",
      name + " · " + typeLbl + (duoTexte ? " (" + NOM_GAMME[paire[0]] + " + " + NOM_GAMME[paire[1]] + ")"
          : NOM_GAMME[md.gamme] ? " en " + NOM_GAMME[md.gamme] : "")
        + " le " + frDate(date) + " à " + time + " · acompte " + acompte + " €"
        + (Number(md.jumeaux) > 0 ? " · JUMEAUX" : "") + (md.lieuExt ? " · EXTÉRIEUR " + md.lieuExt : ""),
      "/"
    );
  } catch (e) { /* non bloquant */ }

  /* Facture (PDF) : numero continu + generation, non bloquant.
     En integral la seance est soldee des la reservation, c'est donc une
     facture normale qui part, pas une facture d'acompte. */
  let invNum = null, invPdf = null;
  try {
    const dateStr = new Date(now).toLocaleDateString("fr-FR");
    invNum = await nextInvoiceNumber();
    /* Le detail de la prestation : formule, options, remise. Reconstruit
       depuis les metadonnees, avec les prix de la grille. */
    const lignes = lignesSeance(md);
    invPdf = toutRegle
      ? await makeFinalInvoicePdf({
          number: invNum, dateStr, client: { name, email },
          typeLabel: typeLbl, seanceDateFr: frDate(date),
          total, acompte: 0, lignes
        })
      : await makeInvoicePdf({
          number: invNum, dateStr, client: { name, email },
          typeLabel: typeLbl, seanceDateFr: frDate(date),
          time, acompte, total, lignes
        });
    await saveInvoice({
      number: invNum, kind: toutRegle ? "solde" : "acompte", pdf: invPdf,
      client: { name, email }, montant: toutRegle ? total : acompte,
      dateStr,
      detail: (toutRegle ? "Séance réglée " : "Acompte ") + typeLbl + " du " + frDate(date) + " a " + time
    });
  } catch (e) { /* non bloquant : une facture ratee ne doit pas casser la reservation */ }

  // Email de confirmation au client (+ facture jointe, copie a Matt). Best effort.
  await sendClientEmail({ prenom, email, type, date, time, acompte, total, invNum, invPdf, integral: toutRegle, lieu: md.lieuExt || "", supplements: lignesSupplements(md) });

  return new Response(JSON.stringify({ received: true, booked: true }), { status: 200 });
};

export const config = { path: "/.netlify/functions/mbs-webhook" };
