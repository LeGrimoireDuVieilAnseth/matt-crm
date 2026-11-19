--[[ L'import d'une selection dans Lightroom (19/11/2026, repris tel quel
     du module de Galpi), commun au menu (numeros colles) et au module
     connecte (selection recue du CRM). Seules les photos choisies entrent
     dans le catalogue, ajoutees sur place (rien n'est copie ni deplace sur
     le disque), rangees dans une collection au nom de la cliente, dans
     l'ensemble « Retouches clientes ». Une photo deja au catalogue n'est
     pas importee deux fois. Les demandes de retouche de la cliente sont
     ecrites dans la legende des photos (si la legende est vide). ]]

local LrApplication     = import "LrApplication"
local LrApplicationView = import "LrApplicationView"
local LrBinding         = import "LrBinding"
local LrDialogs         = import "LrDialogs"
local LrFileUtils       = import "LrFileUtils"
local LrPathUtils       = import "LrPathUtils"
local LrPrefs           = import "LrPrefs"
local LrProgressScope   = import "LrProgressScope"
local LrTasks           = import "LrTasks"
local LrView            = import "LrView"

local Selection = require "Selection"
local prefs = LrPrefs.prefsForPlugin()

local Import = {}
Import.ENSEMBLE = "Retouches clientes"

local function pluriel(n, mot)
  return n .. " " .. mot .. (n > 1 and "s" or "")
end
Import.pluriel = pluriel

--[[ numeros : la liste des numeros ; client : le nom de la cliente (ou nil) ;
     demandes : { [numero] = texte } (ou nil) ; titre : le titre des fenetres.
     Rend true si des photos sont entrees dans la collection. ]]
function Import.lancer(context, numeros, client, demandes, titre)
  local catalog = LrApplication.activeCatalog()
  local f = LrView.osFactory()
  local props = LrBinding.makePropertyTable(context)
  demandes = demandes or {}

  ---------------------------------------------------------------- 1. dossier
  local choix = LrDialogs.runOpenPanel {
    title = "Le dossier des photos brutes" .. (client and (" de " .. client) or ""),
    canChooseFiles = false, canChooseDirectories = true, allowsMultipleSelection = false,
    initialDirectory = prefs.dernierDossier,
  }
  if not choix or not choix[1] then return false end
  local dossier = choix[1]
  prefs.dernierDossier = LrPathUtils.parent(dossier) or dossier

  ---------------------------------------------------------------- 2. recherche
  local progres = LrProgressScope { title = "Recherche des photos de la sélection…", functionContext = context }
  local fichiers = {}
  for chemin in LrFileUtils.recursiveFiles(dossier) do
    -- jamais dans les apercus d'un catalogue range la par hasard
    if not chemin:find("%.lrdata") then fichiers[#fichiers + 1] = chemin end
    if #fichiers % 300 == 0 then
      LrTasks.yield()
      if progres:isCanceled() then return false end
    end
  end
  progres:done()

  local trouves, manquants = Selection.associer(numeros, fichiers, LrPathUtils.leafName)
  if #trouves == 0 then
    LrDialogs.message(titre, "Aucune des " .. pluriel(#numeros, "photo") .. " n'est dans ce dossier :\n"
      .. dossier .. "\n\nVérifie que c'est bien le dossier des photos brutes" .. (client and (" de " .. client) or "") .. ".", "warning")
    return false
  end

  ---------------------------------------------------------------- 3. confirmation
  props.collection = (client and client ~= "") and client or ("À retoucher · " .. LrPathUtils.leafName(dossier))
  local enfants = {
    bind_to_object = props,
    spacing = f:control_spacing(),
    f:static_text {
      title = pluriel(#trouves, "photo") .. " trouvée" .. (#trouves > 1 and "s" or "") .. " sur " .. pluriel(#numeros, "numéro") .. ".",
      font = "<system/bold>",
    },
  }
  if #manquants > 0 then
    enfants[#enfants + 1] = f:static_text {
      title = "Introuvable" .. (#manquants > 1 and "s" or "") .. " dans ce dossier : " .. table.concat(manquants, ", "),
      width_in_chars = 55, height_in_lines = 3,
    }
  end
  local nbDemandes = 0
  for _ in pairs(demandes) do nbDemandes = nbDemandes + 1 end
  if nbDemandes > 0 then
    enfants[#enfants + 1] = f:static_text {
      title = pluriel(nbDemandes, "demande") .. " de retouche, écrite" .. (nbDemandes > 1 and "s" or "") .. " dans la légende des photos.",
      width_in_chars = 55,
    }
  end
  enfants[#enfants + 1] = f:static_text { title = "Nom de la collection :" }
  enfants[#enfants + 1] = f:edit_field { value = LrView.bind("collection"), width_in_chars = 45 }
  enfants[#enfants + 1] = f:static_text {
    title = "Les photos sont ajoutées sur place : rien n'est copié ni déplacé sur le disque.",
    width_in_chars = 55,
  }
  if LrDialogs.presentModalDialog { title = titre, contents = f:column(enfants), actionVerb = "Importer" } ~= "ok" then return false end

  local nomCollection = tostring(props.collection or ""):gsub("^%s+", ""):gsub("%s+$", "")
  if nomCollection == "" then nomCollection = "À retoucher · " .. LrPathUtils.leafName(dossier) end

  ---------------------------------------------------------------- 4. import
  local photos, aAjouter, echecs, nbDeja = {}, {}, {}, 0
  for _, chemin in ipairs(trouves) do
    local p = catalog:findPhotoByPath(chemin)
    if p then
      photos[#photos + 1] = p
      nbDeja = nbDeja + 1
    else
      aAjouter[#aAjouter + 1] = chemin
    end
  end

  -- la demande de retouche d'une photo, retrouvee par son nom de fichier
  local function demandeDe(chemin)
    local base = (LrPathUtils.leafName(chemin) or ""):match("^(.+)%.[^.]+$") or ""
    for numero, texte in pairs(demandes) do
      if numero:lower() == base:lower() then return texte end
    end
    return nil
  end

  local collection
  catalog:withWriteAccessDo(titre, function()
    for _, chemin in ipairs(aAjouter) do
      local ok, p = LrTasks.pcall(function() return catalog:addPhoto(chemin) end)
      if ok and p then photos[#photos + 1] = p else echecs[#echecs + 1] = LrPathUtils.leafName(chemin) end
    end
    local ensemble = catalog:createCollectionSet(Import.ENSEMBLE, nil, true)
    collection = catalog:createCollection(nomCollection, ensemble, true)
    if #photos > 0 then collection:addPhotos(photos) end
    -- les demandes de retouche dans la legende, sans effacer une legende deja ecrite
    if nbDemandes > 0 then
      for _, p in ipairs(photos) do
        LrTasks.pcall(function()
          local texte = demandeDe(p:getRawMetadata("path"))
          local actuelle = p:getFormattedMetadata("caption")
          if texte and (actuelle == nil or actuelle == "") then p:setRawMetadata("caption", "Demande de la cliente : " .. texte) end
        end)
      end
    end
  end, { timeout = 300 })

  -- Lightroom s'ouvre sur la collection, les photos selectionnees
  LrTasks.pcall(function() LrApplicationView.switchToModule("library") end)
  if collection then
    LrTasks.pcall(function()
      catalog:setActiveSources { collection }
      if #photos > 0 then catalog:setSelectedPhotos(photos[1], photos) end
    end)
  end

  local msg = pluriel(#photos, "photo") .. " dans la collection « " .. nomCollection .. " » (" .. Import.ENSEMBLE .. ")."
  if nbDeja > 0 then msg = msg .. "\n" .. pluriel(nbDeja, "photo") .. " étai" .. (nbDeja > 1 and "en" or "") .. "t déjà dans le catalogue : pas importée" .. (nbDeja > 1 and "s" or "") .. " une seconde fois." end
  if #manquants > 0 then msg = msg .. "\nIntrouvable" .. (#manquants > 1 and "s" or "") .. " : " .. table.concat(manquants, ", ") end
  if #echecs > 0 then msg = msg .. "\nRefusée" .. (#echecs > 1 and "s" or "") .. " par Lightroom : " .. table.concat(echecs, ", ") end
  LrDialogs.message("C'est prêt", msg, "info")
  return #photos > 0
end

return Import
