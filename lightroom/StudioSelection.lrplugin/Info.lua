--[[ Module externe Lightroom Classic du CRM de Matt, « Studio »
     (19/11/2026, repris du module de Galpi, lui-meme repris du premier
     module de Matt).

     Importe dans le catalogue UNIQUEMENT les photos choisies par la
     cliente dans sa galerie, au lieu d'importer tout le dossier puis de
     filtrer.
     - Module relie au CRM (telecharge depuis Studio, Reglages, « Module
       Lightroom ») : quand Matt touche « Envoyer sur Lightroom » dans une
       galerie, Lightroom propose l'import tout seul (Demarrage.lua, et
       Lien.lua quand le clic vient de l'ordinateur).
     - Menu de secours : Bibliotheque > Modules externes supplementaires >
       Importer la selection (les numeros copies).

     Installation : l'installateur Windows fourni par Studio range ce
     dossier dans le dossier Modules de Lightroom, charge tout seul au
     demarrage. A la main : Fichier > Gestionnaire de modules externes >
     Ajouter, puis choisir ce dossier (StudioSelection.lrplugin).

     L'identifiant est tout en minuscules et sans tiret : c'est aussi
     l'adresse du lien lightroom://fr.mattlaphoto.studio/ (Lien.lua). ]]

return {
  LrSdkVersion = 10.0,
  LrSdkMinimumVersion = 6.0,
  LrToolkitIdentifier = "fr.mattlaphoto.studio",
  LrPluginName = "Studio : sélection de la cliente",

  -- le module connecte demarre avec Lightroom
  LrInitPlugin = "Demarrage.lua",
  LrForceInitPlugin = true,
  LrShutdownPlugin = "Arret.lua",
  -- un clic sur « Envoyer sur Lightroom », depuis l'ordinateur, le reveille tout de suite
  URLHandler = "Lien.lua",

  -- Bibliotheque > Modules externes supplementaires
  LrLibraryMenuItems = {
    { title = "Vérifier les sélections envoyées depuis Studio", file = "Verifier.lua" },
    { title = "Importer la sélection de la cliente (numéros copiés)…", file = "ImporterSelection.lua" },
  },
  -- Fichier > Modules externes supplementaires
  LrExportMenuItems = {
    { title = "Vérifier les sélections envoyées depuis Studio", file = "Verifier.lua" },
    { title = "Importer la sélection de la cliente (numéros copiés)…", file = "ImporterSelection.lua" },
  },

  VERSION = { major = 2, minor = 0, revision = 0, build = 1 },
}
