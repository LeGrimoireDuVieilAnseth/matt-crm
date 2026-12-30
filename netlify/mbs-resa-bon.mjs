// netlify/mbs-resa-bon.mjs
// Une reservation reglee par un bon cadeau ou un code de seconde seance (pack) : elle s'enregistre sans paiement de
// la seance. Deux chemins y menent (13/11/2026) :
//   - mbs-checkout, quand il n'y a rien a payer (le cas habituel) ;
//   - mbs-webhook, quand il reste un SUPPLEMENT (dimanche, jumeaux) : elle le regle en ligne
//     (choix de Matt), et la reservation s'enregistre une fois ce paiement confirme (`supplement`).
// La fonction vivait dans mbs-checkout.js (confirmerSansPaiement) : elle est ici pour que les deux chemins
// enregistrent exactement la meme chose.
import { loadData, pruneLocks, typeLabelFr, typeLabelCliente, tachePhotosNoel, lignesSupplements, nomSupplements, champsFormuleNom, uid, BRAND, PLACE } from "./mbs-lib.mjs";
import { couponStore, consumeCoupon, prettyGift } from "./mbs-coupons.mjs";
import { notifyAll } from "./push-lib.mjs";
import { sendMail } from "./mbs-mail.mjs";

function frDate(iso) {
  const p = String(iso).split("-");
  return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0] : iso;
}

/* Bon cadeau couvrant la totalite, ou code de reservation : on enregistre nous-memes la reservation dans le CRM,
   on brule le bon, on previent Matt et on confirme au client.
   supplement (facultatif) : { montant, session, facture:{ numero, pdf } } les supplements (dimanche, jumeaux), deja payes. */
export async function confirmerReservationBon({ store, lockId, now, md, supplement = null }) {
  const data = await loadData(store);
  pruneLocks(data, now);
  /* Idempotence : Stripe peut rappeler le webhook ; une session deja enregistree ne l'est pas deux fois. */
  if (supplement && supplement.session && (data.seances.some(s => s.stripeSession === supplement.session)
      || data.paiements.some(p => p.stripeSession === supplement.session))) return { deja: true };

  const typeLbl = typeLabelFr(md.type);
  const name = [md.prenom, md.nom].filter(Boolean).join(" ").trim() || "Client Mybabyshoot";
  const email = (md.email || "").trim();
  const tel   = (md.tel || "").trim();
  const sup   = supplement ? Number(supplement.montant) || 0 : 0;
  /* Un code de reservation (seance deja payee) n'est pas un bon cadeau : voir plus bas. */
  const estResa = md.kind === "reservation";

  let client = data.clients.find(c =>
    c.brand === BRAND &&
    ((email && c.email && c.email.toLowerCase() === email.toLowerCase()) ||
     (tel && c.tel && c.tel.replace(/\s/g, "") === tel.replace(/\s/g, "")))
  );
  if (!client) {
    client = {
      id: uid(), brand: BRAND, name, status: "Confirme", type: typeLbl,
      tel, email, insta: "", source: estResa ? "Code de réservation" : "Bon cadeau",
      notes: "", fromSite: true, createdAt: now
    };
    data.clients.push(client);
  } else {
    client.tel = client.tel || tel;
    client.email = client.email || email;
    /* 10/11/2026 : une seance reservee avec un bon cadeau ou un code est une
       reservation confirmee, comme une reservation payee. On ne redescend
       pas une fiche plus avancee (seance faite, livree) ; une fiche archivee
       (ancienne cliente) revient dans la liste. */
    if (!["Seance faite", "Livre"].includes(client.status)) client.status = "Confirme";
    /* majServeur : le site a change cette fiche. Studio, ouvert ailleurs, sait
       alors qu'il doit reprendre ce changement au lieu de l'ecraser. */
    client.majServeur = now;
  }

  /* Un code de RESERVATION n'est pas un bon cadeau : la seance a deja ete
     payee dans le pack. On enregistre la seance, et AUCUNE ligne de
     paiement : en creer une ferait compter le pack deux fois dans le
     tableau de bord des ventes. (Les supplements, dimanche et jumeaux,
     sont une vraie recette : ils ont leur propre ligne.) */
  /* 02/12/2026 : un code de reservation sert aussi pour TOUTE seance deja
     reglee (lien « Séance déjà payée » du CRM : un pack jamais termine, un
     reglement fait autrement). La fiche, la notification et le mail ne
     parlent donc plus de « seconde séance du pack », mais d'une seance deja
     reglee, ce qui est vrai dans les deux cas. */
  const detail = estResa
    ? "Code de réservation " + prettyGift(md.coupon) + "."
    : "Bon cadeau " + prettyGift(md.coupon) + " (-" + md.remise + " €, séance " + md.totalPlein + " €).";
  const nomSup = nomSupplements(md);
  const phraseSup = sup ? (Number(md.jumeaux) > 0 ? " JUMEAUX." : "") + " " + lignesSupplements(md).map(l => l.libelle + " " + l.montant + " €").join(", ") + " : réglé en ligne." : "";

  /* Deux formules portent ce mot, a ne pas confondre : le « Mini-shoot spécial
     Noël » de 45 minutes (retire le 13/11/2026), et le Mini-shoot d'aujourd'hui
     (30/11/2026), une seance habituelle avec 5 photos retouchees, sans les brutes. */
  const nomFormule = String(md.formule || "");
  const miniBon = !estResa && /mini-shoot sp[ée]cial/i.test(nomFormule);
  /* Ce que la fiche doit dire en clair avant que Matt prepare la galerie. */
  const precisionBon = nomFormule === "Mini-shoot" ? " (5 photos retouchées, SANS les photos brutes)"
    : nomFormule === "Essentielle" ? " (ancienne formule : 5 photos retouchées + les photos brutes)"
    : /mini-shoot/i.test(nomFormule) ? " (Mini-shoot : 5 photos retouchées, SANS les photos brutes)"
    : /essentielle/i.test(nomFormule) ? " (Essentielle, ancienne formule : les photos brutes sont comprises)" : "";
  data.seances.push({
    id: uid(), clientId: client.id, brand: BRAND, type: typeLbl,
    date: md.date, time: md.time, place: PLACE, status: "A venir",
    ...(miniBon ? { duree: 45 } : {}),
    ...champsFormuleNom(md.formule, md.type),
    notes: estResa
      /* « Formule X » : la galerie du CRM relit ce mot pour proposer la
         bonne formule (et rappeler si les photos brutes sont comprises). */
      ? "Séance déjà réglée : la cliente a choisi son créneau elle-même, avec son lien ou son code. "
        + (md.formule ? "Formule " + md.formule + precisionBon + ". " : "")
        + detail + phraseSup + " Rien à encaisser."
      : "Réservation en ligne réglée avec un bon cadeau. "
        + (miniBon ? "Formule Mini-shoot spécial Noël (45 min, 5 photos retouchées, sans les photos brutes). "
           : md.formule ? "Formule " + md.formule + precisionBon + ". " : "")
        + detail + phraseSup + " Rien à encaisser le jour J.",
    createdAt: now, giftCode: md.coupon,
    ...(supplement && supplement.session ? { stripeSession: supplement.session } : {})
  });
  if (!estResa) data.paiements.push({
    id: uid(), brand: BRAND, clientId: client.id,
    label: "Séance réglée par bon cadeau",
    total: String(md.totalPlein), acompte: String(md.totalPlein), statut: "Solde",
    date: new Date(now).toISOString().slice(0, 10), dueDate: md.date,
    notes: detail + " Déjà payé par l'acheteur du bon.",
    giftCode: md.coupon
  });
  /* Les supplements payes en ligne : une recette a part entiere, soldee. */
  if (sup) data.paiements.push({
    id: uid(), brand: BRAND, clientId: client.id,
    label: nomSup + " " + typeLbl,
    total: String(sup), acompte: String(sup), statut: "Solde",
    date: new Date(now).toISOString().slice(0, 10), dueDate: md.date,
    notes: "Séance du " + frDate(md.date) + " : " + nomSup.toLowerCase() + ", réglé en ligne via Stripe."
      + (estResa ? " Séance déjà réglée (code de réservation " + prettyGift(md.coupon) + ")." : " Séance réglée par le bon cadeau " + prettyGift(md.coupon) + "."),
    stripeSession: supplement.session || "", giftCode: md.coupon,
    ...(supplement.facture && supplement.facture.numero ? { facture: supplement.facture.numero } : {})
  });

  /* Le pack ne bloque qu'un creneau, celui de la grossesse. Quand il est
     offert, rien ne passe par Stripe : le webhook, qui pose d'habitude ce
     rappel, n'est jamais appele. Sans ces lignes, la seconde seance ne
     tiendrait qu'a la memoire de Matt, dans le cas le plus frequent. */
  if (md.type === "duo") {
    data.taches = data.taches || [];
    data.taches.push({
      id: uid(), done: false,
      title: "Caler la séance naissance — " + name,
      dueDate: md.date,
      priority: "Haute", clientId: client.id,
      notes: "Pack grossesse + naissance réglé par bon cadeau."
        + (md.formule ? "\n" + md.formule + "." : "")
        + "\n\nÀ faire le jour de la séance grossesse : convenir avec elle"
        + " qu'elle prévienne dès la naissance, pour caler la séance"
        + " dans les 10 jours qui suivent.",
      giftCode: md.coupon
    });
    /* Un bon de pack achete a Noel porte ses 5 photos imprimees offertes. */
    if (/photos imprimées/i.test(String(md.formule || ""))) data.taches.push(tachePhotosNoel(name, md.date, client.id, { giftCode: md.coupon }));
  }

  data.mbsLocks = data.mbsLocks.filter(l => l.id !== lockId);
  data.t = now;
  await store.setJSON("data", data);

  // Le bon est brule maintenant : la seance est confirmee.
  try { await consumeCoupon(couponStore(), md.coupon, "cadeau-" + md.date + "-" + md.time, now); } catch (e) {}

  try {
    await notifyAll(
      estResa ? "Séance déjà réglée : date choisie" : "Nouvelle réservation (bon cadeau)",
      name + " · " + typeLbl + (nomFormule ? " en " + nomFormule : "") + " le " + frDate(md.date) + " à " + md.time + " · "
        + (sup ? nomSup.toLowerCase() + " : " + sup + " € réglés" : "rien à encaisser"),
      "/"
    );
  } catch (e) {}

  if (email) {
    const site = md.site || "https://mybabyshoot.fr";
    const html =
      "<p>Bonjour " + (md.prenom || "") + " !</p>" +
      (estResa
        ? "<p>C'est noté, votre séance est réservée.</p>"
        : "<p>Tout d'abord, j'espère que ce cadeau vous fait plaisir !</p>") +
      "<p>Votre réservation est bien confirmée.</p>" +
      "<ul>" +
      "<li><b>Séance :</b> " + typeLabelCliente(md.type) + "</li>" +
      "<li><b>Date :</b> " + frDate(md.date) + " à " + md.time + "</li>" +
      "<li><b>Lieu :</b> " + PLACE + "</li>" +
      // Reglee par un bon cadeau : on ne parle ni de reglement ni de solde,
      // la personne n'a rien a payer et n'a pas a revoir le code ici. Seul
      // le supplement qu'elle vient de regler est rappele.
      (sup ? lignesSupplements(md).map(l => "<li><b>" + l.libelle + " :</b> " + l.montant + " €, réglé en ligne (facture jointe)</li>").join("") : "") +
      "</ul>" +
      "<p>Au plaisir de vous rencontrer !</p>" +
      "<p>Si vous avez des questions, appelez-moi ou échangeons sur WhatsApp au 06 47 76 54 17.</p>" +
      "<p>Mybabyshoot · <a href=\"" + site + "\">" + site.replace(/^https?:\/\//, "") + "</a></p>";
    const f = supplement && supplement.facture;
    await sendMail({ to: email, subject: "Votre réservation est confirmée · Mybabyshoot", html,
      ...(f && f.pdf ? { attachments: [{ filename: "Facture-" + (f.numero || "supplement") + ".pdf", content: f.pdf, contentType: "application/pdf" }] } : {}) });
  }
  return { ok: true };
}
