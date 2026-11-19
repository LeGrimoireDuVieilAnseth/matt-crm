-- Studio : l'etat du module connecte, partage entre ses fichiers.
--   actif  : la verification reguliere tourne
--   vues   : les selections deja proposees depuis l'ouverture de Lightroom
--   occupe : une verification est en cours
--   vif    : jusqu'a quand verifier souvent (toutes les 15 secondes), en
--            secondes de LrDate ; ensuite, une fois par minute
--   presse : un clic vient d'arriver (Lien.lua), la boucle n'attend plus
return { actif = true, vues = {}, occupe = false, vif = 0, presse = false }
