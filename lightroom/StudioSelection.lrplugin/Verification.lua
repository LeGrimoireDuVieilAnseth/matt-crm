--[[ Studio (19/11/2026) : demander au CRM les selections envoyees sur
     Lightroom, et proposer de les importer. Appelee regulierement
     (Demarrage.lua), apres un clic depuis l'ordinateur (Lien.lua) et par le
     menu « Vérifier les sélections envoyées depuis Studio » (manuel = true :
     on dit aussi quand il n'y a rien, et on repropose ce qui a ete remis
     a plus tard). ]]

local LrDate            = import "LrDate"
local LrDialogs         = import "LrDialogs"
local LrFunctionContext = import "LrFunctionContext"
local LrTasks           = import "LrTasks"

local Etat   = require "Etat"
local Studio = require "Studio"
local Import = require "Import"

local TITRE = "Studio"

return function(manuel)
  if Etat.occupe then return end
  if not Studio.connecte() then
    if manuel then LrDialogs.message(TITRE, "Ce module n'est pas relié à ton CRM. Dans Studio, ouvre Réglages, puis « Module Lightroom », et installe le module depuis là.", "info") end
    return
  end
  Etat.occupe = true
  local ok, liste = LrTasks.pcall(Studio.aImporter)
  if not ok or not liste then
    Etat.occupe = false
    if manuel then LrDialogs.message(TITRE, "Le CRM ne répond pas. Vérifie ta connexion internet, puis réessaie.", "warning") end
    return
  end
  local proposees = 0
  for _, s in ipairs(liste) do
    if (manuel or not Etat.vues[s.id]) and #s.numeros > 0 then
      Etat.vues[s.id] = true
      Etat.vif = LrDate.currentTime() + 600      -- une selection arrive : on reste attentif dix minutes
      proposees = proposees + 1
      LrFunctionContext.callWithContext("StudioImport", function(context)
        LrDialogs.attachErrorDialogToFunctionContext(context)
        local nb = #s.numeros
        local choix = LrDialogs.confirm(
          "Sélection de " .. (s.cliente ~= "" and s.cliente or "ta cliente"),
          Import.pluriel(nb, "photo") .. " à importer dans Lightroom, envoyée" .. (nb > 1 and "s" or "") .. " depuis Studio.\n\nChoisis ensuite le dossier des photos brutes : seules ces photos-là entreront dans Lightroom.",
          "Choisir le dossier…", "Plus tard")
        if choix == "ok" then
          local fait = Import.lancer(context, s.numeros, s.cliente ~= "" and s.cliente or nil, s.demandes, "Sélection de la cliente")
          if fait then LrTasks.pcall(Studio.importee, s.id) end
        end
      end)
    end
  end
  Etat.occupe = false
  if manuel and proposees == 0 then LrDialogs.message(TITRE, "Aucune sélection en attente. Dans Studio, ouvre la galerie de ta cliente et touche « Envoyer sur Lightroom ».", "info") end
end
