--[[ Le lien avec le CRM (19/11/2026, repris de Galpi.lua). Le module
     demande au CRM, avec sa cle (Cle.lua, ecrite dans le module a son
     telechargement), les selections que Matt a envoyees sur Lightroom,
     puis signale qu'elles sont importees.
     Reponse du CRM (netlify/functions/mbs-lightroom.js) : du texte simple,
     une information par ligne, champs separes par une tabulation (pas de
     JSON : le SDK n'en lit pas) :
       selection <id> <cliente>
       photo <numero>
       demande <numero> <texte>
     Sans cle (module installe a la main), rien n'est demande. ]]

local LrHttp = import "LrHttp"

local okCle, Cle = pcall(require, "Cle")
if not okCle or type(Cle) ~= "table" then Cle = { cle = "", adresse = "https://matt-crm.netlify.app" } end

local Studio = {}

function Studio.connecte()
  return type(Cle.cle) == "string" and Cle.cle:match("^%x+$") ~= nil and #Cle.cle == 48
end

local function encoder(s)
  return (tostring(s or ""):gsub("[^%w%-_%.~]", function(c) return string.format("%%%02X", string.byte(c)) end))
end

local function appeler(action, selection)
  if not Studio.connecte() then return nil end
  local corps = "cle=" .. encoder(Cle.cle) .. "&action=" .. encoder(action) .. (selection and ("&selection=" .. encoder(selection)) or "")
  local reponse, entetes = LrHttp.post((Cle.adresse or "https://matt-crm.netlify.app") .. "/.netlify/functions/mbs-lightroom", corps,
    { { field = "Content-Type", value = "application/x-www-form-urlencoded" } }, "POST", 20)
  if not entetes or tonumber(entetes.status) ~= 200 or type(reponse) ~= "string" then return nil end
  return reponse
end

local function champs(ligne)
  local t = {}
  for c in (ligne .. "\t"):gmatch("([^\t]*)\t") do t[#t + 1] = c end
  return t
end

-- les selections a importer : { { id, cliente, numeros = {...}, demandes = { [numero] = texte } } }
function Studio.aImporter()
  local texte = appeler("a_importer")
  if not texte then return nil end
  local liste, courante = {}, nil
  for ligne in texte:gmatch("[^\r\n]+") do
    local c = champs(ligne)
    if c[1] == "selection" and c[2] then
      courante = { id = c[2], cliente = c[3] or "", numeros = {}, demandes = {} }
      liste[#liste + 1] = courante
    elseif c[1] == "photo" and courante and c[2] and c[2] ~= "" then
      courante.numeros[#courante.numeros + 1] = c[2]
    elseif c[1] == "demande" and courante and c[2] then
      courante.demandes[c[2]] = c[3] or ""
    end
  end
  return liste
end

function Studio.importee(id)
  return appeler("importee", id) ~= nil
end

return Studio
