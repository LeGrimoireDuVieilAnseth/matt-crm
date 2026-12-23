// netlify/functions/mbs-lien-admin.js
// Les liens de paiement, cote CRM. Protege par le mot de passe (CRM_KEY).
//
//   GET  ?liens=1                : tous les liens, du plus recent au plus ancien
//   GET  ?client=ID              : ceux d'une cliente
//   POST {action:"creer", ...}   : cree un lien et rend son adresse
//   POST {action:"creer-solde", paiementId, ...} : le lien du solde d'une seance
//   POST {action:"annuler", code}: eteint un lien non paye
//   POST {action:"envoyer", code}: envoie le lien par mail a la cliente
import { lienStore, creerLien, majIndex, normaliserCode, montantValide,
         vuePublique, optionsDe, extrasDe, aDesExtras, normaliserExtras,
         creerLienSolde, estSolde, etatSolde, enEuros, SOLDE_SEUIL_3X,
         LIEN_MIN, LIEN_MAX } from "../mbs-liens.mjs";
import { sendMail } from "../mbs-mail.mjs";
import { crmStore, loadData } from "../mbs-lib.mjs";
import { libelleSeance } from "../mbs-invoice.mjs";
import { cleCRM, statutRefus, MESSAGE_TROP_CRM } from "../mbs-garde.mjs";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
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

const siteUrl = () =>
  (process.env.MBS_SITE_URL || "https://www.mybabyshoot.fr").replace(/\/+$/, "");

const adresseDuLien = (code) => siteUrl() + "/payer.html?c=" + code;

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export default async (request) => {
  const refus = await refusCle(request);
  if (refus) return refus;
  const store = lienStore();
  const url = new URL(request.url);

  if (request.method === "GET") {
    let idx = [];
    try { idx = (await store.get("liens", { type: "json" })) || []; } catch (e) {}
    const client = url.searchParams.get("client");
    const liste = (client ? idx.filter(l => l.clientId === client) : idx).slice(0, 200);
    return json({ ok: true, liens: liste.map(l => ({ ...l, url: adresseDuLien(l.code) })) });
  }

  if (request.method !== "POST") return json({ ok: false, erreur: "methode refusee" }, 405);
  let corps;
  try { corps = await request.json(); }
  catch (e) { return json({ ok: false, erreur: "json" }, 400); }

  /* ---------- creer ---------- */
  if (corps.action === "creer") {
    /* Le CRM envoie soit une liste de marches, soit un montant unique
       (l'ancienne forme, et celle du "autre montant"). On verifie ce qu'on
       recoit avant de creer : un lien sans prix ou sans libelle produirait
       une page muette, et une facture sans intitule. */
    const marches = Array.isArray(corps.options) ? corps.options : [];
    const sup = normaliserExtras(corps.extras);
    /* Un lien qui ne propose que des complements n'a pas de montant : son
       total depend de ce que la cliente cochera. */
    if (!marches.length && aDesExtras(sup)) {
      /* rien a verifier de plus : les prix des complements sont au serveur */
    } else if (marches.length) {
      const mauvaise = marches.find(o =>
        montantValide(o && o.montant) === null || !String((o && o.titre) || "").trim());
      if (mauvaise) {
        return json({ ok: false, erreur: "options",
          message: `Chaque proposition doit avoir un intitulé et un montant entre ${LIEN_MIN} et ${LIEN_MAX} euros.` }, 400);
      }
    } else {
      if (montantValide(corps.montant) === null) {
        return json({ ok: false, erreur: "montant",
          message: `Le montant doit être un nombre entre ${LIEN_MIN} et ${LIEN_MAX} euros.` }, 400);
      }
      if (!String(corps.libelle || "").trim()) {
        return json({ ok: false, erreur: "libelle",
          message: "Écris ce que la cliente règle : elle le verra sur la page et sur sa facture." }, 400);
      }
    }
    const lien = await creerLien(store, {
      clientId: corps.clientId, prenom: corps.prenom, nom: corps.nom,
      email: corps.email,
      montant: montantValide(corps.montant), libelle: String(corps.libelle || "").trim(),
      argument: corps.argument, gains: corps.gains, options: marches, extras: sup,
    });
    if (!lien) return json({ ok: false, erreur: "code" }, 500);
    return json({ ok: true, lien: vuePublique(lien), url: adresseDuLien(lien.code) });
  }

  /* ---------- creer le lien du solde d'une seance ----------
     Le CRM dit quel paiement finir de regler, et ce qu'il affiche a cet
     instant (total, deja regle, la seance). On garde ces chiffres dans le
     lien, mais la page et le paiement reliront le CRM : voir mbs-liens.mjs. */
  if (corps.action === "creer-solde") {
    const paiementId = String(corps.paiementId || "").trim();
    if (!paiementId) return json({ ok: false, erreur: "paiement", message: "Paiement introuvable." }, 400);

    /* Ce que le serveur connait deja de ce paiement. Il peut ne pas encore
       l'avoir (saisi a l'instant, pas encore synchronise) : ce n'est pas un
       refus, les chiffres du CRM suffisent pour creer le lien. */
    let data = null;
    try { data = await loadData(crmStore()); } catch (e) {}
    const p = data && (data.paiements || []).find(x => x && x.id === paiementId);
    if (p && p.brand && p.brand !== "mybabyshoot") {
      return json({ ok: false, erreur: "marque",
        message: "Le règlement du solde en ligne n'existe que pour Mybabyshoot." }, 400);
    }
    const nombre = (v) => {
      const n = parseFloat(String(v == null ? "" : v).replace(/\s/g, "").replace(",", "."));
      return Number.isFinite(n) ? n : 0;
    };
    const arrondi = (n) => Math.round(n * 100) / 100;
    const totalAvant = nombre(corps.total), regle = Math.max(0, nombre(corps.regle));
    const resteAvant = arrondi(totalAvant - regle);
    if (!(totalAvant > 0) || !(resteAvant > 0)) {
      return json({ ok: false, erreur: "rien",
        message: "Il ne reste rien à régler sur ce paiement." }, 400);
    }
    /* Le montant au choix (ristourne, ou supplement) : Matt demande autre
       chose que ce qui reste. C'est le total du paiement qui change, voir
       prixOrigine dans mbs-liens.mjs. Sans montant, rien ne bouge. */
    const voulu = (corps.montant == null || String(corps.montant).trim() === "") ? resteAvant : arrondi(nombre(corps.montant));
    const change = Math.abs(voulu - resteAvant) > 0.005;
    const reste = change ? voulu : resteAvant;
    if (!(reste >= LIEN_MIN) || reste > LIEN_MAX) {
      return json({ ok: false, erreur: "montant",
        message: `Le montant à régler doit être entre ${LIEN_MIN} et ${LIEN_MAX} euros.` }, 400);
    }
    const total = change ? arrondi(regle + voulu) : totalAvant;
    /* Le prix d'avant toute retouche : celui que le CRM connait, sinon le
       total qu'on s'apprete a changer. */
    const origine = nombre(corps.origine) > 0 ? arrondi(nombre(corps.origine)) : totalAvant;
    let ajustement = null;
    if (change) {
      const now = Date.now();
      const jourFr = new Date(now).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
      const ecart = arrondi(Math.abs(totalAvant - total));
      const ligne = total < totalAvant
        ? "Ristourne de " + enEuros(ecart) + " accordée le " + jourFr + " : total ramené de "
          + enEuros(totalAvant) + " à " + enEuros(total) + " (lien de solde)."
        : "Supplément de " + enEuros(ecart) + " ajouté le " + jourFr + " : total porté de "
          + enEuros(totalAvant) + " à " + enEuros(total) + " (lien de solde).";
      ajustement = { total: String(total), ligne, totalAjuste: { de: origine, a: total, le: now }, majServeur: 0 };
    }
    /* "Séance photo grossesse du 12/12/2026" : le type vient du CRM, il est
       remis en forme ici comme sur les factures. */
    const type = String(corps.seanceType || "").trim().slice(0, 60);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(corps.seanceDate || "")) ? String(corps.seanceDate) : "";
    const seance = libelleSeance(type) + (date ? " du " + date.split("-").reverse().join("/") : "");
    const lien = await creerLienSolde(store, {
      clientId: corps.clientId, paiementId, prenom: corps.prenom, nom: corps.nom, email: corps.email,
      seance, seanceType: type, seanceDate: date, total, regle, origine, argument: corps.argument,
    });
    if (!lien) return json({ ok: false, erreur: "code" }, 500);
    /* Le lien existe : le nouveau total s'ecrit aussi dans la copie du
       serveur, avec majServeur. Un autre appareil reste ouvert sur l'ancien
       total le reprendra au lieu de l'ecraser (reprendrePaiementServeur,
       dans le CRM). Les donnees sont relues juste avant, pour ne rien
       perdre de ce qui serait arrive entre-temps. Si le serveur ne connait
       pas encore ce paiement, le CRM l'enverra avec le reste. */
    if (ajustement) {
      try {
        const cstore = crmStore();
        const frais = await loadData(cstore);
        const pf = (frais.paiements || []).find(x => x && x.id === paiementId);
        if (pf) {
          pf.total = ajustement.total;
          pf.notes = (pf.notes ? pf.notes + "\n" : "") + ajustement.ligne;
          pf.totalAjuste = ajustement.totalAjuste;
          pf.majServeur = ajustement.totalAjuste.le;
          frais.t = ajustement.totalAjuste.le;
          await cstore.setJSON("data", frais);
          ajustement.majServeur = ajustement.totalAjuste.le;
        }
      } catch (e) {}
    }
    /* paiement : ce que le CRM doit reporter sur sa propre copie (rien si
       le montant n'a pas ete change). */
    return json({ ok: true, lien: vuePublique(lien), url: adresseDuLien(lien.code), paiement: ajustement });
  }

  /* ---------- annuler ---------- */
  if (corps.action === "annuler") {
    const code = normaliserCode(corps.code);
    let l = null;
    try { l = await store.get("l-" + code, { type: "json" }); } catch (e) {}
    if (!l) return json({ ok: false, erreur: "introuvable" }, 404);
    /* Un lien deja paye ne s'annule pas : l'argent est encaisse, et une
       facture porte son numero. Effacer la trace serait pire que tout. */
    if (l.statut === "paye") {
      return json({ ok: false, erreur: "deja_paye",
        message: "Ce lien a déjà été réglé, il ne peut plus être annulé." }, 400);
    }
    l.statut = "annule";
    await store.setJSON("l-" + code, l);
    await majIndex(store, code, { statut: "annule" });
    return json({ ok: true });
  }

  /* ---------- envoyer par mail ---------- */
  if (corps.action === "envoyer") {
    const code = normaliserCode(corps.code);
    let l = null;
    try { l = await store.get("l-" + code, { type: "json" }); } catch (e) {}
    if (!l) return json({ ok: false, erreur: "introuvable" }, 404);
    if (l.statut !== "attente") {
      return json({ ok: false, erreur: "etat",
        message: l.statut === "paye" ? "Ce lien est déjà réglé." : "Ce lien a été annulé." }, 400);
    }
    const email = String(corps.email || l.email || "").trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return json({ ok: false, erreur: "email", message: "Aucune adresse valable pour cette cliente." }, 400);
    }
    const lien = adresseDuLien(l.code);
    /* tu : Matt tutoie cette cliente (choix du CRM, 23/12/2026). */
    const d = (vous, toi) => corps.tu === true ? toi : vous;

    /* Le solde d'une seance : un mail a lui, qui dit le montant et les deux
       facons de regler. Le montant est relu dans le CRM, comme sur la page. */
    if (estSolde(l)) {
      let data = null;
      try { data = await loadData(crmStore()); } catch (e) {}
      const etat = etatSolde(l, data);
      if (etat.dejaRegle) {
        return json({ ok: false, erreur: "etat",
          message: "Cette séance est déjà réglée en entier : le lien n'a plus lieu d'être." }, 400);
      }
      const seanceTxt = (l.solde && l.solde.seance) || d("votre séance photo", "ta séance photo");
      /* Une ristourne accordee a la creation du lien : le mail la montre,
         comme la page (le tarif, puis la remise). */
      const remise = etat.origine > etat.total + 0.005 ? Math.round((etat.origine - etat.total) * 100) / 100 : 0;
      const html =
        "<p>Bonjour " + esc(l.prenom) + " !</p>" +
        "<p>Voici le lien pour régler le solde de " + d("votre", "ta") + " séance.</p>" +
        "<ul style=\"padding-left:18px;line-height:1.7\">" +
          "<li>" + esc(seanceTxt) + " · " + enEuros(remise ? etat.origine : etat.total) + "</li>" +
          (remise ? "<li>Remise · - " + enEuros(remise) + "</li>" : "") +
          "<li>Déjà réglé · " + enEuros(etat.regle) + "</li>" +
          "<li><b>Reste à régler · " + enEuros(etat.reste) + "</b></li>" +
        "</ul>" +
        (etat.reste >= SOLDE_SEUIL_3X
          ? "<p>" + d("Vous pouvez", "Tu peux") + " le régler en une fois par carte, ou en 3 fois sans frais avec Klarna : " + d("vous choisissez", "tu choisis") + " sur la page.</p>"
          : "") +
        "<p style=\"margin:22px 0\"><a href=\"" + lien + "\" style=\"background:#5E4430;color:#FAF4EA;padding:14px 26px;border-radius:999px;text-decoration:none;display:inline-block;font-weight:bold\">Régler le solde</a></p>" +
        "<p style=\"font-size:13px;color:#888\">Le paiement se fait en ligne, de façon sécurisée. " + d("Votre facture vous", "Ta facture te") + " sera envoyée automatiquement dès le règlement.</p>" +
        "<p>Si le bouton ne fonctionne pas, " + d("copiez cette adresse dans votre", "copie cette adresse dans ton") + " navigateur :<br>" +
        "<span style=\"font-size:13px\">" + lien + "</span></p>" +
        "<p>Une question ? " + d("Répondez à cet email ou appelez", "Réponds à cet email ou appelle") + " le 06 47 76 54 17.</p>" +
        "<p>À très vite<br>Matteo · Mybabyshoot</p>";
      try {
        await sendMail({ to: email, subject: "Le solde de " + d("votre", "ta") + " séance · Mybabyshoot", html });
      } catch (e) {
        return json({ ok: false, erreur: "envoi", message: "L'envoi a échoué : " + (e.message || e) }, 502);
      }
      return json({ ok: true, envoyeA: email });
    }

    /* Le mail ne refait pas l'argumentaire : c'est la page qui le porte, et
       Matt l'y a relu. Il dit juste ce qui l'attend, et quand il y a
       plusieurs marches il les nomme -- sinon le mail annoncerait un seul
       montant et la page en montrerait trois. */
    const marches = optionsDe(l);
    const extras = extrasDe(l);
    const aLaCarte = aDesExtras(extras);
    const quoi = [];
    if (extras.photos)  quoi.push("des photos retouchées en plus");
    if (extras.album)   quoi.push("un album imprimé");
    if (extras.tirages) quoi.push("des tirages papier");
    const plusieurs = marches.length > 1;
    const intro = aLaCarte
      ? "<p>Voici de quoi compléter " + d("votre", "ta") + " séance"
        + (quoi.length ? " : " + quoi.join(", ") : "")
        + ". " + d("Vous choisissez ce que vous voulez sur la page, et vous voyez", "Tu choisis ce que tu veux sur la page, et tu vois") + " le total avant de régler.</p>"
        + (marches.length ? "<ul style=\"padding-left:18px;line-height:1.7\">"
            + marches.map(o => "<li>" + esc(o.titre) + " · <b>" + o.montant + " €</b></li>").join("")
            + "</ul>" : "")
      : plusieurs
      ? "<p>Voici les possibilités dont nous avons parlé. " + d("Vous choisissez celle que vous voulez", "Tu choisis celle que tu veux") + " sur la page, il n'y a aucune obligation.</p>"
        + "<ul style=\"padding-left:18px;line-height:1.7\">"
        + marches.map(o => "<li>" + esc(o.titre) + " · <b>" + o.montant + " €</b></li>").join("")
        + "</ul>"
      : "<p>Voici le lien pour régler " + esc(l.libelle) + ".</p>";
    const texteBouton = (aLaCarte || plusieurs) ? "Voir et choisir" : "Régler " + l.montant + " €";
    const html =
      "<p>Bonjour " + esc(l.prenom) + " !</p>" +
      intro +
      "<p style=\"margin:22px 0\"><a href=\"" + lien + "\" style=\"background:#5E4430;color:#FAF4EA;padding:14px 26px;border-radius:999px;text-decoration:none;display:inline-block;font-weight:bold\">" + texteBouton + "</a></p>" +
      "<p style=\"font-size:13px;color:#888\">Le paiement se fait en ligne, de façon sécurisée. " + d("Votre facture vous", "Ta facture te") + " sera envoyée automatiquement dès le règlement.</p>" +
      "<p>Si le bouton ne fonctionne pas, " + d("copiez cette adresse dans votre", "copie cette adresse dans ton") + " navigateur :<br>" +
      "<span style=\"font-size:13px\">" + lien + "</span></p>" +
      "<p>Une question ? " + d("Répondez à cet email ou appelez", "Réponds à cet email ou appelle") + " le 06 47 76 54 17.</p>" +
      "<p>À très vite<br>Matteo · Mybabyshoot</p>";
    try {
      await sendMail({ to: email, subject: d("Votre", "Ton") + " lien de paiement · Mybabyshoot", html });
    } catch (e) {
      return json({ ok: false, erreur: "envoi", message: "L'envoi a échoué : " + (e.message || e) }, 502);
    }
    return json({ ok: true, envoyeA: email });
  }

  return json({ ok: false, erreur: "action inconnue" }, 400);
};
