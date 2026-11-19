--[[ Importer la selection de la cliente, a la main : le menu de secours,
     quand le module n'est pas relie au CRM ou sans internet.
     1. Les numeros : lus dans le presse-papiers (copies dans le CRM par le
        bouton « Copier les numéros »), modifiables avant de continuer.
     2. Puis l'import commun (Import.lua) : le dossier des photos brutes,
        seules les photos choisies entrent dans le catalogue. ]]

local LrBinding         = import "LrBinding"
local LrDialogs         = import "LrDialogs"
local LrFileUtils       = import "LrFileUtils"
local LrFunctionContext = import "LrFunctionContext"
local LrPathUtils       = import "LrPathUtils"
local LrTasks           = import "LrTasks"
local LrView            = import "LrView"

local Selection = require "Selection"
local Import    = require "Import"

local TITRE = "Importer la sélection de la cliente"

-- Le presse-papiers, en passant par un fichier temporaire (le SDK de
-- Lightroom ne sait pas le lire). En cas d'echec : chaine vide, et le
-- photographe colle lui-meme avec Ctrl+V.
local function lirePressePapiers()
  local ok, texte = LrTasks.pcall(function()
    local tmp = LrPathUtils.child(LrPathUtils.getStandardFilePath("temp"), "studio-selection-lr.txt")
    if LrFileUtils.exists(tmp) then LrFileUtils.delete(tmp) end
    local cmd
    if WIN_ENV then
      cmd = "powershell -NoProfile -NonInteractive -WindowStyle Hidden -Command \"Get-Clipboard | Out-File -LiteralPath '"
        .. tmp .. "' -Encoding utf8\""
    else
      cmd = "pbpaste > \"" .. tmp .. "\""
    end
    LrTasks.execute(cmd)
    local t = ""
    if LrFileUtils.exists(tmp) then
      t = LrFileUtils.readFile(tmp) or ""
      LrFileUtils.delete(tmp)
    end
    return t
  end)
  return ok and texte or ""
end

local function libelleCompte(texte)
  local n = #Selection.extraireNumeros(texte)
  if n == 0 then return "Aucun numéro pour l'instant : colle-les ci-dessus (Ctrl+V)." end
  return Import.pluriel(n, "numéro") .. " à importer."
end

LrFunctionContext.postAsyncTaskWithContext("ImporterSelectionStudio", function(context)
  LrDialogs.attachErrorDialogToFunctionContext(context)
  local f = LrView.osFactory()
  local props = LrBinding.makePropertyTable(context)

  props.numeros = lirePressePapiers()
  props.compte = libelleCompte(props.numeros)
  props:addObserver("numeros", function() props.compte = libelleCompte(props.numeros) end)

  local etape1 = f:column {
    bind_to_object = props,
    spacing = f:control_spacing(),
    f:static_text { title = "Les numéros copiés dans Studio (bouton « Copier les numéros ») :" },
    f:edit_field { value = LrView.bind("numeros"), width_in_chars = 55, height_in_lines = 6, immediate = true },
    f:static_text { title = LrView.bind("compte"), fill_horizontal = 1 },
    f:static_text {
      title = "Ensuite, tu choisis le dossier des photos brutes de ta cliente : seules ces photos-là entreront dans Lightroom.",
      width_in_chars = 55, height_in_lines = 2,
    },
  }
  if LrDialogs.presentModalDialog { title = TITRE, contents = etape1, actionVerb = "Choisir le dossier…" } ~= "ok" then return end

  local numeros = Selection.extraireNumeros(props.numeros)
  if #numeros == 0 then
    LrDialogs.message(TITRE, "Aucun numéro. Dans Studio, ouvre la galerie de ta cliente, touche « Copier les numéros », puis recommence.", "info")
    return
  end
  Import.lancer(context, numeros, nil, nil, TITRE)
end)
