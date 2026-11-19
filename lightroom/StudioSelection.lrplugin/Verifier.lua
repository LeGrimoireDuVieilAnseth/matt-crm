-- Studio : le menu « Vérifier les sélections envoyées depuis Studio » (sans attendre).
local LrTasks = import "LrTasks"
local verifier = require "Verification"
LrTasks.startAsyncTask(function() verifier(true) end)
