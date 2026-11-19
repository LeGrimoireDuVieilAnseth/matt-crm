// netlify/functions/mbs-lightroom.js
// Ce que demande le module Lightroom relie au CRM (19/11/2026, voir
// mbs-lightroom.mjs). Public : le module n'a pas le mot de passe du CRM,
// seulement SA cle (48 caracteres tires au hasard, dont le CRM ne garde que
// l'empreinte).
//
//   POST (formulaire) cle, action=a_importer
//        les selections que Matt a envoyees sur Lightroom, pas encore importees
//   POST (formulaire) cle, action=importee, selection=ID
//        l'import de cette selection est fait
//
// Reponse en texte simple (le module ne lit pas le JSON), une information
// par ligne, champs separes par une tabulation :
//   selection <id> <cliente>      photo <numero>      demande <numero> <texte>
//
// Une cle inconnue ne recoit rien (reponse vide), sans dire pourquoi. Les
// essais ne sont pas comptes (mbs-garde) : avec 48 caracteres au hasard il
// n'y a rien a deviner, et compter couterait une lecture de plus a chaque
// question du module, qui en pose une par minute tant que Lightroom est
// ouvert.
import { galerieStore } from "../mbs-galeries.mjs";
import { lireEtat, bonneCle, RE_CLE, selectionsAImporter, marquerImportee } from "../mbs-lightroom.mjs";

const texte = (s, statut = 200) => new Response(s, {
  status: statut, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
});
/* Une tabulation ou un retour a la ligne dans un nom casserait la reponse. */
const propre = (s) => String(s == null ? "" : s).replace(/[\t\r\n]+/g, " ").trim();

export default async (request) => {
  if (request.method !== "POST") return texte("", 405);
  let p;
  try { p = new URLSearchParams(await request.text()); } catch (e) { return texte("", 400); }
  const cle = String(p.get("cle") || ""), action = String(p.get("action") || "");
  if (!RE_CLE.test(cle)) return texte("", 400);
  try {
    const store = galerieStore();
    const etat = await lireEtat(store);
    if (!bonneCle(etat, cle)) return texte("");

    if (action === "a_importer") {
      const lignes = [];
      for (const s of await selectionsAImporter(store, etat)) {
        lignes.push(["selection", s.id, propre(s.client)].join("\t"));
        for (const n of s.numeros) lignes.push(["photo", propre(n)].join("\t"));
        for (const [n, t] of Object.entries(s.demandes)) lignes.push(["demande", propre(n), propre(t).slice(0, 300)].join("\t"));
      }
      return texte(lignes.join("\n") + (lignes.length ? "\n" : ""));
    }
    if (action === "importee") {
      const ok = await marquerImportee(store, String(p.get("selection") || ""));
      return texte(ok ? "ok\n" : "", ok ? 200 : 400);
    }
    return texte("", 400);
  } catch (e) {
    console.error("mbs-lightroom", e && e.message);
    return texte("", 502);
  }
};

export const config = { path: "/.netlify/functions/mbs-lightroom" };
