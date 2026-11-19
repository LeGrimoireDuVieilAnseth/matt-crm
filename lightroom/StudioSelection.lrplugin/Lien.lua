--[[ Studio : le lien lightroom://fr.mattlaphoto.studio/ (19/11/2026).
     Quand Matt touche « Envoyer sur Lightroom » dans le CRM depuis son
     ordinateur, le CRM ouvre ce lien : Lightroom passe devant et le module
     verifie tout de suite, sans attendre son tour.
     Si Lightroom etait ferme, le lien l'ouvre mais ne passe pas toujours
     par ici : la verification du demarrage (Demarrage.lua) s'en charge.
     Le lien ne transporte rien : la selection vient toujours du CRM, avec
     la cle du module. ]]

local LrDate = import "LrDate"
local Etat = require "Etat"

return {
  URLHandler = function(url)
    Etat.vif = LrDate.currentTime() + 600
    Etat.presse = true          -- la boucle de Demarrage.lua verifie a la seconde
  end
}
