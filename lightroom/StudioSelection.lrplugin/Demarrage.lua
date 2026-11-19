--[[ Le module connecte (19/11/2026) : des que Lightroom s'ouvre, il
     regarde si Matt a touche « Envoyer sur Lightroom » dans une galerie du
     CRM. Si oui, il propose d'importer la selection (Matt choisit
     seulement le dossier des photos brutes).

     Le rythme : toutes les 15 secondes pendant les 10 minutes qui suivent
     l'ouverture de Lightroom ou une selection recue, puis une fois par
     minute. Chaque verification est un appel au CRM, et les appels se
     paient en credits chez Netlify : Lightroom reste souvent ouvert toute
     la journee. Un clic depuis l'ordinateur n'attend pas (Lien.lua).

     « Plus tard » : la selection n'est plus proposee jusqu'au prochain
     demarrage de Lightroom, a un nouvel envoi depuis le CRM, ou au menu
     « Vérifier les sélections envoyées depuis Studio ». ]]

local LrDate  = import "LrDate"
local LrTasks = import "LrTasks"
local Etat = require "Etat"
local verifier = require "Verification"

local VIF, CALME, DUREE_VIF = 15, 60, 600

Etat.actif = true
Etat.vif = LrDate.currentTime() + DUREE_VIF
LrTasks.startAsyncTask(function()
  LrTasks.sleep(10)          -- laisser Lightroom finir de s'ouvrir
  while Etat.actif do
    LrTasks.pcall(verifier, false)
    -- l'attente, seconde par seconde : un clic (Etat.presse) ou l'arret du module la coupe
    local ecoule = 0
    while Etat.actif and not Etat.presse do
      local attente = (LrDate.currentTime() < Etat.vif) and VIF or CALME
      if ecoule >= attente then break end
      LrTasks.sleep(1)
      ecoule = ecoule + 1
    end
    Etat.presse = false
  end
end)
