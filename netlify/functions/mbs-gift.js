// netlify/functions/mbs-gift.js
// Achat d'un bon cadeau Mybabyshoot : l'acheteur paie la totalite tout de suite,
// le code n'est cree qu'au paiement confirme (dans mbs-webhook).
import Stripe from "stripe";
import { offreCadeau, styleValide } from "../mbs-coupons.mjs";
import { typeConnu, REMISE_NOEL, remiseNoelActive, prixBon, grilleDuJour, todayISOParis, OFFRE_MINI } from "../mbs-lib.mjs";

const SEANCE_LABEL = {
  grossesse: "Séance photo grossesse",
  naissance: "Séance photo naissance / bébé",
  bebe:      "Séance photo bébé",
  famille:   "Séance photo famille",
  duo:       "Séances photo grossesse et naissance"
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" }
});

export default async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ ok: false, error: "method" }, 405);

  const secret = process.env.STRIPE_SECRET_KEY;
  if (!secret) return json({ ok: false, error: "stripe_not_configured" }, 503);

  let body;
  try { body = await request.json(); }
  catch (e) { return json({ ok: false, error: "json" }, 400); }

  // L'offre fixe le prix cote serveur : le navigateur n'envoie qu'un identifiant.
  const offre = offreCadeau(body.offre);
  if (!offre) return json({ ok: false, error: "offre" }, 400);
  /* Le bon du mini-shoot ne s'achete que pendant l'offre de Noel. */
  /* (retire le 13/11/2026 : OFFRE_MINI.active vaut false, le bon ne s'achete plus) */
  if (offre.noel && (!OFFRE_MINI.active || !(await remiseNoelActive())))
    return json({ ok: false, error: "offre", message: "Le mini-shoot spécial Noël n'est plus proposé." }, 400);
  /* Les 100 euros de Noel valent aussi pour le bon d'une seance unique
     (pas le pack, qui a ses prix de Noel, ni le mini-shoot). Le bon porte le
     montant paye ; il couvre quand meme toute la formule, meme apres Noel. */
  const jour = todayISOParis(), noelActif = await remiseNoelActive({ jour });
  const remiseNoel = (!offre.duo && !offre.noel && noelActif) ? REMISE_NOEL.montant : 0;
  /* Le bon d'un pack pendant Noel : les prix de Noel des deux seances.
     Plus de photos imprimees offertes (Matt, 16/11/2026). */
  /* Un pack couvre les deux seances ; sinon le client choisit laquelle.
     La liste des types vendus fait foi : avant, tout ce qui n'etait pas
     "naissance" devenait "grossesse", et un bon achete depuis l'onglet
     Bebe annoncait une seance grossesse a celle qui le recevait. */
  const demande = String(body.seance || "");
  const seance = offre.duo ? "duo" : (typeConnu(demande) && demande !== "duo" ? demande : "grossesse");
  /* Le prix du bon : la grille du jour, qui depend du type de seance (25/12/2026), Noel compris. */
  const montant = prixBon(offre, seance, { noel: noelActif, grille: grilleDuJour(jour) });

  const prenom = String(body.prenom || "").trim().slice(0, 60);
  const nom    = String(body.nom || "").trim().slice(0, 60);
  const email  = String(body.email || "").trim().slice(0, 120);
  const tel    = String(body.tel || "").trim().slice(0, 30);
  const pour   = String(body.pour || "").trim().slice(0, 60);      // prenom du beneficiaire
  const mot    = String(body.message || "").trim().slice(0, 200);  // petit mot sur le bon
  const style  = styleValide(body.style);                          // habillage choisi
  const label  = offre.nom;

  if (!prenom || !email) return json({ ok: false, error: "missing_client" }, 400);

  try {
    const stripe = new Stripe(secret);
    const origin = request.headers.get("origin") || "";
    const site = (process.env.MBS_SITE_URL || origin || "https://mybabyshoot.fr").replace(/\/+$/, "");

    /* Un seul moyen de paiement par page, celui que l'acheteur vient de
       choisir sur le site. Presenter la carte a cote de Klarna ferait
       s'ouvrir la page sur Link, le paiement enregistre de Stripe : il
       faudrait alors deviner qu'on clique "payer autrement" pour arriver a
       ce qu'on a demande. Des clientes s'y sont perdues sur les seances,
       il n'y a pas de raison de refaire l'erreur ici. */
    const troisFois = String(body.paiement || "") === "3x";

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: troisFois ? ["klarna"] : ["card"],
      customer_email: email || undefined,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "eur",
          unit_amount: montant * 100,
          product_data: {
            name: "Bon cadeau Mybabyshoot · formule " + label,
            description: (SEANCE_LABEL[seance] || "") + " · valable 18 mois au studio, à La Mulatière."
          }
        }
      }],
      success_url: site + "/?cadeau=ok&valeur=" + montant + "&session_id={CHECKOUT_SESSION_ID}",
      cancel_url: site + "/?cadeau=annule",
      metadata: {
        app: "mbs-gift", montant: String(montant), noel: remiseNoel ? String(remiseNoel) : "",
        offre: offre.id, seance, label, style,
        // Le site reellement utilise pour l'achat : c'est lui qui sert bon.html.
        // Sans ca l'email pointerait vers mybabyshoot.fr, encore chez Wix.
        site,
        prenom, nom, email, tel, pour, mot
      }
    });

    return json({ ok: true, url: session.url });
  } catch (e) {
    return json({ ok: false, error: "stripe_error", detail: String(e && e.message || e) }, 502);
  }
};

export const config = { path: "/.netlify/functions/mbs-gift" };
