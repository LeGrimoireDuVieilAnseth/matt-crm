// Prepare le module Lightroom pour le CRM (19/11/2026).
// A relancer apres chaque modification d'un fichier .lua :
//   node lightroom/construire.mjs
// Il ecrit netlify/mbs-lightroom-sources.mjs : les fichiers Lua (sauf
// Cle.lua), que la fonction mbs-galerie-admin glisse dans l'installateur
// avec une cle toute neuve. La cle, elle, n'est jamais ecrite ici : le
// depot est public.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ici = path.dirname(fileURLToPath(import.meta.url));
const dossier = path.join(ici, "StudioSelection.lrplugin");
const sources = {};
for (const f of fs.readdirSync(dossier).filter(x => x.endsWith(".lua") && x !== "Cle.lua").sort())
  sources[f] = fs.readFileSync(path.join(dossier, f), "utf8").replace(/\r\n/g, "\n");
fs.writeFileSync(path.join(ici, "..", "netlify", "mbs-lightroom-sources.mjs"),
  "// FABRIQUE par lightroom/construire.mjs : ne pas modifier a la main.\nexport const SOURCES = " + JSON.stringify(sources, null, 1) + ";\n");
console.log("ok :", Object.keys(sources).length, "fichiers Lua");
