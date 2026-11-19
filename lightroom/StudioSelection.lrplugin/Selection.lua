--[[ La partie sans Lightroom : lire les numeros copies depuis le CRM et
     retrouver les fichiers qui leur correspondent. Aucun appel a Lightroom
     ici, pour pouvoir la tester en dehors (banc d'essai de Claude).
     Meme fichier que dans le module de Galpi (9 - Revelo/lightroom).

     Ce que le CRM copie (copierNumerosGal, index.html) :
       - une seance : "MAT05838, MAT05840, MAT05902"
       - deux seances (pack) : une ligne par seance,
         "Grossesse : MAT05838, MAT05840" puis "Naissance : MAT07001"
     Un numero = le nom du fichier sans son extension (nomDePhoto,
     mbs-galeries.mjs), donc le meme que celui du fichier brut. ]]

local Selection = {}

-- Rang des formats : le brut d'abord, puis le TIFF/PSD, puis le JPEG.
-- Une photo prise en RAW + JPEG n'entre qu'une fois, en brut.
local RANG = {
  arw = 1, cr2 = 1, cr3 = 1, crw = 1, nef = 1, nrw = 1, raf = 1, orf = 1,
  rw2 = 1, pef = 1, srw = 1, x3f = 1, iiq = 1, ["3fr"] = 1, erf = 1,
  mef = 1, mos = 1, kdc = 1, dcr = 1, sr2 = 1, srf = 1, rwl = 1, dng = 1,
  tif = 2, tiff = 2, psd = 2, psb = 2,
  heic = 3, heif = 3,
  jpg = 4, jpeg = 4,
  png = 5,
}

-- nil si ce n'est pas une photo
function Selection.rangExtension(ext)
  return RANG[string.lower(ext or "")]
end

-- Les numeros, dans l'ordre, sans doublon.
function Selection.extraireNumeros(texte)
  texte = tostring(texte or "")
  texte = (texte:gsub("^\239\187\191", ""))          -- BOM laisse par PowerShell
  local vus, liste = {}, {}
  for ligne in (texte .. "\n"):gmatch("([^\n]*)\n") do
    ligne = (ligne:gsub("\r", ""))
    -- "Séance grossesse : MAT01, MAT02" : on retire l'etiquette de la seance
    ligne = (ligne:gsub("^[^,]-:%s*", ""))
    for mot in ligne:gmatch("[^,;%s]+") do
      -- un nom colle avec son extension ("MAT05838.jpg") garde son numero
      local base, ext = mot:match("^(.+)%.(%w+)$")
      if base and Selection.rangExtension(ext) then mot = base end
      local cle = mot:lower()
      if mot:find("%w") and not vus[cle] then
        vus[cle] = true
        liste[#liste + 1] = mot
      end
    end
  end
  return liste
end

--[[ Associe chaque numero a un fichier du dossier.
     fichiers : chemins complets (tout le dossier de la cliente, sous-dossiers
     compris) ; feuille(chemin) rend le nom du fichier.
     Rend : trouves (chemins, sans doublon), manquants (numeros). ]]
function Selection.associer(numeros, fichiers, feuille)
  local parNom = {}       -- nom sans extension, en minuscules -> meilleur fichier
  for _, chemin in ipairs(fichiers) do
    local nom = feuille(chemin) or ""
    local base, ext = nom:match("^(.+)%.([^.]+)$")
    local rang = base and Selection.rangExtension(ext)
    -- "._MAT05838.ARW" : les fichiers fantomes d'un disque passe sur Mac
    if rang and base:sub(1, 2) ~= "._" then
      local cle = base:lower()
      local actuel = parNom[cle]
      -- a format egal, le fichier le moins enfoui (pas la copie allegee
      -- rangee dans un sous-dossier)
      if not actuel or rang < actuel.rang or (rang == actuel.rang and #chemin < #actuel.chemin) then
        parNom[cle] = { chemin = chemin, rang = rang }
      end
    end
  end

  local trouves, manquants, pris = {}, {}, {}
  local function prendre(f)
    if not pris[f.chemin] then
      pris[f.chemin] = true
      trouves[#trouves + 1] = f.chemin
    end
  end
  for _, n in ipairs(numeros) do
    local cle = n:lower()
    local f = parNom[cle]
    if f then
      prendre(f)
    else
      -- Comme le filtre « Contient » de Lightroom : un seul fichier dont le
      -- nom contient le numero. S'il y en a plusieurs, on ne devine pas.
      local seul, nb = nil, 0
      for nom, g in pairs(parNom) do
        if nom:find(cle, 1, true) then seul = g; nb = nb + 1 end
      end
      if nb == 1 then prendre(seul) else manquants[#manquants + 1] = n end
    end
  end
  return trouves, manquants
end

return Selection
