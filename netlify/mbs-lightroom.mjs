// netlify/mbs-lightroom.mjs
/* LE MODULE LIGHTROOM RELIE AU CRM (19/11/2026, demande de Matt : « dans
   Galpi, en un clic ca les envoie directement dans Lightroom, j'aimerais
   exactement la meme chose »). Repris de Galpi, adapte au CRM : un seul
   photographe, des galeries rangees dans Netlify Blobs.

   LE PARCOURS
     1. Reglages > Module Lightroom : le CRM tire une cle au hasard (48
        caracteres), n'en garde que l'empreinte, et donne a Matt un
        installateur Windows qui contient le module et CETTE cle. Refaire
        l'installateur remplace la cle : l'ancien module ne recoit plus rien.
     2. Dans une galerie, « Envoyer sur Lightroom » note l'heure sur le choix
        de la cliente (t.lr.demandeLe) et inscrit la galerie dans la liste
        d'attente.
     3. Le module, ouvert dans Lightroom, demande avec sa cle les selections
        a importer (functions/mbs-lightroom.js), propose l'import, puis
        signale qu'il est fait (t.lr.importees).

   CE QUE LA CLE PERMET : lire le nom des clientes, les numeros des photos
   choisies et leurs demandes de retouche, pour les seules selections que
   Matt a envoyees depuis moins de 7 jours ; et dire qu'un import est fait.
   Rien d'autre.

   LA CLE N'EST ECRITE NULLE PART DANS LE DEPOT (il est public) : elle nait
   ici, part dans le fichier que Matt telecharge, et la base n'en garde que
   l'empreinte.

   UN SEUL PETIT FICHIER POUR TOUT : « lightroom », dans le magasin des
   galeries : { hash, le, attente:[{ j, le }] }. Le module interroge le CRM
   regulierement tant que Lightroom est ouvert ; chaque question ne lit que
   ce fichier quand rien n'attend. */
import { createHash, timingSafeEqual } from "node:crypto";
import { SOURCES } from "./mbs-lightroom-sources.mjs";
import { zip } from "./mbs-zip.mjs";
import { lireGalerie, enregistrer, seancesDe, NOM_SEANCE } from "./mbs-galeries.mjs";

const FICHIER = "lightroom";
/* Une selection envoyee reste proposee 7 jours, comme dans Galpi. */
export const DUREE_DEMANDE = 7 * 86400000;
const ATTENTE_MAX = 20;
/* Le module en propose au plus 5 a la fois. */
const PROPOSEES_MAX = 5;

export const RE_CLE = /^[0-9a-f]{48}$/;
export const empreinte = (cle) => createHash("sha256").update(String(cle || ""), "utf8").digest("hex");
export function bonneCle(etat, cle) {
  if (!etat || !etat.hash || !RE_CLE.test(String(cle || ""))) return false;
  const a = Buffer.from(String(etat.hash), "utf8"), b = Buffer.from(empreinte(cle), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function lireEtat(store) {
  try { return (await store.get(FICHIER, { type: "json" })) || {}; } catch (e) { return {}; }
}
const ecrireEtat = (store, etat) => store.setJSON(FICHIER, etat);

/* Une nouvelle cle pour le module : l'ancienne ne sert plus. */
export async function nouvelleCle(store, cle, now = Date.now()) {
  if (!RE_CLE.test(cle)) return false;
  const etat = await lireEtat(store);
  await ecrireEtat(store, { ...etat, hash: empreinte(cle), le: now });
  return true;
}

/* ---------- les choix d'une galerie ----------
   Le choix en cours (g.selection) et, dans une galerie a deux seances, les
   choix precedents (g.passees). Un choix sur deux seances part en DEUX
   selections : Matt retouche dans deux dossiers. */
const TOUT = "tout";
const choixDe = (g) => [...(g.passees || []), ...(g.selection ? [g.selection] : [])];
export function partiesDe(g, t) {
  if (g.formule !== "duo") return [TOUT];
  const s = seancesDe(g, t.coeurs || []);
  return s.length ? s : [TOUT];
}
const seanceDePhoto = (g, id) => (g.photos.find(p => p.id === id) || {}).s || "";
const idsDe = (g, t, partie) => (t.coeurs || []).filter(id => partie === TOUT || seanceDePhoto(g, id) === partie);
/* Le nom de la collection dans Lightroom : la cliente, puis la seance. */
function libelle(g, partie) {
  const nom = [g.prenom, g.nom].filter(Boolean).join(" ");
  const seance = NOM_SEANCE[partie === TOUT ? g.seance : partie];
  return [nom, seance ? seance.toLowerCase() : ""].filter(Boolean).join(" · ");
}
const faite = (t, partie) => !!(t.lr && t.lr.importees && t.lr.importees[partie] >= t.lr.demandeLe);

/* Les selections d'une galerie que le module doit proposer :
   [{ id, client, numeros, demandes:{ numero:texte } }]. L'id porte l'heure
   de l'envoi : renvoyer une selection la fait proposer a nouveau. */
export function aImporterDe(g, now = Date.now()) {
  const nom = Object.fromEntries(g.photos.map(p => [p.id, p.nom]));
  const out = [];
  for (const t of choixDe(g)) {
    const lr = t.lr;
    if (!lr || !lr.demandeLe || now - lr.demandeLe > DUREE_DEMANDE) continue;
    for (const partie of partiesDe(g, t)) {
      if (faite(t, partie)) continue;
      const ids = idsDe(g, t, partie).filter(id => nom[id]);
      if (!ids.length) continue;
      out.push({
        id: [g.jeton, t.at || 0, partie, lr.demandeLe].join("."),
        client: libelle(g, partie),
        numeros: ids.map(id => nom[id]),
        demandes: Object.fromEntries(ids.filter(id => t.notes && t.notes[id]).map(id => [nom[id], t.notes[id]])),
      });
    }
  }
  return out;
}

/* ---------- « Envoyer sur Lightroom » ----------
   tour : null pour le choix en cours, sinon le rang d'un choix precedent. */
export async function demander(store, g, tour, now = Date.now()) {
  const t = tour === null ? g.selection : (Number.isInteger(tour) ? (g.passees || [])[tour] : null);
  if (!t || !(t.coeurs || []).length) return { erreur: "choix" };
  t.lr = { ...(t.lr || {}), demandeLe: now };
  await enregistrer(store, g);
  const etat = await lireEtat(store);
  const attente = [{ j: g.jeton, le: now },
    ...(etat.attente || []).filter(x => x && x.j !== g.jeton && now - x.le < DUREE_DEMANDE)].slice(0, ATTENTE_MAX);
  await ecrireEtat(store, { ...etat, attente });
  return { demandeLe: now, module: !!etat.hash };
}

/* ---------- ce que le module demande ---------- */
export async function selectionsAImporter(store, etat, now = Date.now()) {
  const out = [];
  for (const x of (etat.attente || [])) {
    if (!x || now - x.le >= DUREE_DEMANDE) continue;
    const g = await lireGalerie(store, x.j);
    if (g) out.push(...aImporterDe(g, now));
    if (out.length >= PROPOSEES_MAX) break;
  }
  return out.slice(0, PROPOSEES_MAX);
}

const RE_SELECTION = /^([A-Z0-9]{16})\.(\d{1,15})\.([a-z]{1,12})\.(\d{1,15})$/;
/* L'import d'une selection est fait. La galerie sort de la liste d'attente
   quand plus rien n'y attend. */
export async function marquerImportee(store, id, now = Date.now()) {
  const m = RE_SELECTION.exec(String(id || ""));
  if (!m) return false;
  const g = await lireGalerie(store, m[1]);
  if (!g) return false;
  const t = choixDe(g).find(x => String(x.at || 0) === m[2]);
  if (!t || !t.lr || !t.lr.demandeLe || !partiesDe(g, t).includes(m[3])) return false;
  t.lr = { ...t.lr, importees: { ...(t.lr.importees || {}), [m[3]]: now } };
  await enregistrer(store, g);
  if (!aImporterDe(g, now).length) {
    const etat = await lireEtat(store);
    await ecrireEtat(store, { ...etat, attente: (etat.attente || []).filter(x => x && x.j !== g.jeton) });
  }
  return true;
}

/* ---------- la fabrication du module ----------
   moduleZip : le dossier StudioSelection.lrplugin, avec la cle dans Cle.lua.
   installateurWindows : un seul fichier .cmd a ouvrir une fois. Il contient
   le module (zip en base64 a la fin du fichier), le decode (certutil) et le
   range dans le dossier Modules de Lightroom
   (%APPDATA%\Adobe\Lightroom\Modules), que Lightroom charge tout seul a son
   demarrage (tar est livre avec Windows 10 et 11).
   Les sources Lua viennent de mbs-lightroom-sources.mjs, fabrique par
   lightroom/construire.mjs depuis lightroom/StudioSelection.lrplugin. */
const DOSSIER = "StudioSelection.lrplugin";
export const NOM_INSTALLATEUR = "Installer-Studio-Lightroom.cmd";

export function moduleZip(cle, adresse) {
  const site = /^https?:\/\/[a-z0-9.:-]+$/i.test(String(adresse || "")) ? adresse : "https://matt-crm.netlify.app";
  const fichiers = Object.entries(SOURCES).map(([nom, contenu]) => ({ nom: DOSSIER + "/" + nom, contenu }));
  fichiers.push({ nom: DOSSIER + "/Cle.lua", contenu:
    "-- Studio : la cle de CE module, reliee au CRM (ecrite au telechargement).\n"
    + "-- Retelecharger le module depuis le CRM la remplace : celle-ci ne sert alors plus.\n"
    + "return { cle = \"" + (RE_CLE.test(cle || "") ? cle : "") + "\", adresse = \"" + site + "\" }\n" });
  return zip(fichiers);
}

export function installateurWindows(cle, adresse) {
  const b64 = moduleZip(cle, adresse).toString("base64").match(/.{1,76}/g).map(l => "STUDIO64:" + l);
  const lignes = [
    "@echo off",
    "chcp 65001 >nul",
    "setlocal",
    "title Studio : module Lightroom",
    "echo.",
    "echo   Studio : installation du module pour Lightroom Classic",
    "echo.",
    "set \"DEST=%APPDATA%\\Adobe\\Lightroom\\Modules\"",
    "set \"B64=%TEMP%\\studio-lightroom.b64\"",
    "set \"ZIP=%TEMP%\\studio-lightroom.zip\"",
    /* Les outils de Windows d'abord : sur un ordinateur ou Git est installe,
       « tar » peut etre celui de Git, qui ne sait pas ouvrir un zip (vu au
       banc d'essai le 19/11/2026). */
    "set \"PATH=%SystemRoot%\\System32;%PATH%\"",
    "if not exist \"%DEST%\" mkdir \"%DEST%\"",
    "if exist \"%B64%\" del /q \"%B64%\"",
    "for /f \"usebackq tokens=1* delims=:\" %%a in (`findstr /b /c:\"STUDIO64:\" \"%~f0\"`) do >>\"%B64%\" echo %%b",
    "certutil -f -decode \"%B64%\" \"%ZIP%\" >nul 2>&1",
    "if errorlevel 1 goto rate",
    "if exist \"%DEST%\\" + DOSSIER + "\" rmdir /s /q \"%DEST%\\" + DOSSIER + "\"",
    "tar -xf \"%ZIP%\" -C \"%DEST%\" >nul 2>&1",
    "if errorlevel 1 goto rate",
    "if not exist \"%DEST%\\" + DOSSIER + "\\Info.lua\" goto rate",
    "del /q \"%B64%\" \"%ZIP%\" >nul 2>&1",
    "echo   C'est installé !",
    "echo.",
    "echo   Ferme Lightroom Classic s'il est ouvert, puis rouvre-le :",
    "echo   le module Studio se lance tout seul.",
    "echo   Ensuite, dans Studio, ouvre une galerie et touche « Envoyer sur Lightroom ».",
    "echo.",
    "pause",
    "exit /b 0",
    ":rate",
    "echo   L'installation n'a pas marché.",
    "echo   Ferme Lightroom Classic, puis ouvre ce fichier une nouvelle fois.",
    "echo.",
    "pause",
    "exit /b 1",
    ...b64,
    ""
  ];
  return Buffer.from(lignes.join("\r\n"), "utf8");
}
