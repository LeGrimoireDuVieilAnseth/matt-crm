// netlify/functions/mbs-chat.js
// Assistant IA du site Mybabyshoot + relais vers Matt.
// - POST {convId?, message, history?} : ajoute le message du visiteur.
//   Mode "ia" : Claude Haiku repond (et peut prevenir Matt via l'outil
//   prevenir_matt -> notification push). Mode "matt" : pas d'IA, Matt
//   repond depuis le CRM, le site recupere ses messages via le GET.
// - GET ?conv=ID&after=N : renvoie les messages a partir de l'index N
//   (polling du widget du site).
// Conversations stockees dans le store Blobs "mbs-chat" (cle conv-ID),
// index des conversations dans la cle "convindex".
import Anthropic from "@anthropic-ai/sdk";
import { getStore } from "@netlify/blobs";
import { notifyAll } from "../push-lib.mjs";
import { normBrand, systemFor, idxKey, consKey, BRAND_LABEL, NOEL_CHAT, DECOR_NOEL_CHAT } from "../chat-brands.mjs";
import { remiseNoelActive, decorNoelActif, themeActif, grilleDuJour } from "../mbs-lib.mjs";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });

/* 09/12/2026 (Matt) : plus de formulaire de contact propose, un bouton WhatsApp vers son numero. */
const FALLBACK =
  "Je ne suis pas disponible pour le moment. Vous pouvez joindre Matt directement au 06 47 76 54 17 : il vous répondra très vite !";
const FALLBACK_MBS =
  "Je ne suis pas disponible pour le moment. Écrivez à Matt sur WhatsApp avec le bouton ci-dessous, ou appelez-le au 06 47 76 54 17 : il vous répondra très vite !";
const repli = (conv) => normBrand(conv.brand) === "mybabyshoot"
  ? { reply: FALLBACK_MBS, bouton: { d: "whatsapp" } }
  : { reply: FALLBACK };

// Garde-fou : nombre maximum de reponses IA par jour (protege le budget)
const DAILY_MAX = 400;

/* 09/12/2026 (demande de Matt) : l'assistant ne demande plus le prenom d'office. Le visiteur laisse, s'il
   le veut, son nom et son telephone dans la petite case du chat (site), avec un bouton « Rappelez-moi ».
   L'outil ne sert plus qu'a noter ce que le visiteur donne DE LUI-MEME dans la conversation : plus aucun
   champ obligatoire (un visiteur peut donner son telephone sans son prenom). */
const TOOLS = [{
  name: "noter_identite",
  description: "Enregistre l'identite que le visiteur donne DE LUI-MEME dans la conversation (son prenom, son nom, son telephone ou son email), pour que Matt sache a qui il parle. Ne demande jamais ces informations pour pouvoir appeler cet outil.",
  input_schema: {
    type: "object",
    properties: {
      prenom: { type: "string", description: "Le prenom du visiteur, s'il le donne" },
      nom:    { type: "string", description: "Son nom de famille, s'il le donne" },
      tel:    { type: "string", description: "Son telephone, s'il le donne" },
      email:  { type: "string", description: "Son email, s'il le donne" }
    }
  }
}, {
  name: "prevenir_matt",
  description: "Envoie immediatement une notification sur le telephone de Matt (le photographe). A utiliser des qu'un visiteur souhaite etre rappele, parler a Matt, proposer un appel a un moment precis, ou pose une question qui merite que Matt reprenne la conversation en personne. Une seule fois par demande.",
  input_schema: {
    type: "object",
    properties: {
      resume: { type: "string", description: "Resume tres court de la demande (1 phrase), avec le prenom et le telephone du visiteur si connus" },
      quand: { type: "string", description: "Le moment souhaite si le visiteur en propose un (ex : dans 30 minutes, ce soir)" }
    },
    required: ["resume"]
  }
}];

/* GUIDER AVEC UN BOUTON (09/12/2026, demande de Matt : « rediriger la personne suivant la demande »,
   par exemple une cliente qui ecrit le code de son bon cadeau). L'assistant ne choisit qu'une destination
   de cette liste fermee, jamais une adresse : c'est le site qui sait ou elle mene. Avec un code, le site
   l'entre pour elle et le verifie lui-meme (meme chemin que le lien ?code=, memes limites d'essais) :
   l'assistant ne dit jamais si un code est bon. Mybabyshoot seulement (le seul site qui a le chat). */
const DESTINATIONS = ["utiliser_bon", "utiliser_code", "reserver", "offrir_bon", "tarifs", "galerie", "avis", "itineraire", "appeler", "whatsapp"];
const AVEC_CODE = ["utiliser_bon", "utiliser_code"];
const OUTIL_BOUTON = {
  name: "montrer_bouton",
  description: "Affiche sous ta reponse un bouton qui emmene le visiteur au bon endroit du site. Un seul bouton par reponse, seulement quand il l'aide vraiment a faire ce qu'il demande.",
  input_schema: {
    type: "object",
    properties: {
      destination: {
        type: "string",
        enum: DESTINATIONS,
        description: "utiliser_bon : utiliser un bon cadeau recu (entrer son code et choisir sa date). utiliser_code : entrer un code de reservation (seconde seance d'un pack, code donne par Matt) et choisir sa date. reserver : choisir sa date et reserver une seance. offrir_bon : acheter un bon cadeau pour l'offrir. tarifs : les formules et les prix. galerie : les photos. avis : les avis des clientes. itineraire : venir au studio. appeler : telephoner a Matt. whatsapp : ecrire a Matt sur WhatsApp (pour le contacter ou lui laisser un message, a la place du formulaire de contact)."
      },
      code: { type: "string", description: "Seulement avec utiliser_bon ou utiliser_code : le code du bon cadeau ou de reservation, exactement comme le visiteur l'a ecrit, s'il l'a donne. Sinon, laisse vide." }
    },
    required: ["destination"]
  }
};

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

async function saveConv(store, conv) {
  const brand = normBrand(conv.brand);
  conv.updatedAt = Date.now();
  await store.setJSON("conv-" + conv.id, conv);
  // index des conversations pour le CRM
  let index = [];
  try { index = (await store.get(idxKey(brand), { type: "json" })) || []; } catch (e) {}
  index = index.filter(x => x.id !== conv.id);
  const last = conv.messages[conv.messages.length - 1];
  const v = conv.visiteur || {};
  index.unshift({
    id: conv.id,
    nom: [v.prenom, v.nom].filter(Boolean).join(" ").trim(),
    tel: v.tel || "",
    updatedAt: conv.updatedAt,
    brand,
    mode: conv.mode,
    flagged: !!conv.flagged,
    unread: conv.unread || 0,
    preview: last ? String(last.content).slice(0, 90) : ""
  });
  await store.setJSON(idxKey(brand), index.slice(0, 100));
}

export default async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  const store = getStore({ name: "mbs-chat", consistency: "strong" });

  // ---------- GET : polling du widget ----------
  if (request.method === "GET") {
    const url = new URL(request.url);
    const id = (url.searchParams.get("conv") || "").replace(/[^a-z0-9]/gi, "");
    const after = Math.max(0, parseInt(url.searchParams.get("after"), 10) || 0);
    if (!id) return json({ ok: false, error: "conv" }, 400);
    const conv = await store.get("conv-" + id, { type: "json" });
    if (!conv) return json({ ok: false, error: "notfound" }, 404);
    return json({
      ok: true,
      brand: normBrand(conv.brand),
      // le prenom que le visiteur a lui-meme donne (sert au widget et au controle)
      nom: [(conv.visiteur || {}).prenom, (conv.visiteur || {}).nom].filter(Boolean).join(" ").trim(),
      mode: conv.mode,
      total: conv.messages.length,
      messages: conv.messages.slice(after).map(m => ({ role: m.role, content: m.content }))
    });
  }

  if (request.method !== "POST")
    return new Response("Methode non supportee", { status: 405, headers: cors });

  let body;
  try { body = await request.json(); }
  catch (e) { return json({ ok: false, error: "json" }, 400); }

  // ---------- message du visiteur ----------
  let text = "";
  if (typeof body.message === "string") text = body.message;
  else if (Array.isArray(body.messages)) {
    const last = body.messages[body.messages.length - 1];
    if (last && last.role === "user" && typeof last.content === "string") text = last.content;
  }
  const brand = normBrand(body.brand);
  text = (text || "").trim().slice(0, 800);
  if (!text) return json({ ok: false, error: "message" }, 400);

  /* La case facultative du chat (09/12/2026) : nom et telephone, envoyes avec chaque message s'ils sont
     remplis. « rappel » = le visiteur a clique sur « Rappelez-moi » : il faut alors un vrai numero. */
  const caseVis = body.visiteur && typeof body.visiteur === "object" ? body.visiteur : {};
  const nomCase = String(caseVis.nom || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const telCase = String(caseVis.tel || "").replace(/[^0-9+().\s-]/g, "").replace(/\s+/g, " ").trim().slice(0, 25);
  const rappel = body.rappel === true && telCase.replace(/\D/g, "").length >= 8;

  // ---------- charge ou cree la conversation ----------
  const convId = (typeof body.convId === "string" ? body.convId : "").replace(/[^a-z0-9]/gi, "");
  let conv = convId ? await store.get("conv-" + convId, { type: "json" }) : null;
  if (!conv) {
    conv = { id: uid(), brand, createdAt: Date.now(), mode: "ia", flagged: false, unread: 0, messages: [] };
    // migration douce : historique deja present cote widget
    if (Array.isArray(body.history)) {
      body.history
        .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .slice(-12)
        .forEach(m => conv.messages.push({ role: m.role, content: m.content.slice(0, 800), t: Date.now() }));
    }
  }
  if (!conv.brand) conv.brand = brand;
  conv.messages.push({ role: "user", content: text, t: Date.now() });
  conv.unread = (conv.unread || 0) + 1;
  if (conv.messages.length > 80) conv.messages = conv.messages.slice(-80);

  /* Ce que le visiteur a ecrit dans la case l'emporte : le nom entier va dans « prenom » (le CRM affiche
     prenom + nom), et parCase empeche l'assistant de l'ecraser ensuite avec un simple prenom. */
  if (nomCase || telCase) {
    const v = conv.visiteur || {};
    if (nomCase) { v.prenom = nomCase; delete v.nom; }
    if (telCase) v.tel = telCase;
    v.parCase = true;
    conv.visiteur = v;
  }
  /* « Rappelez-moi » : Matt est prevenu tout de suite, sans attendre que l'assistant y pense. */
  if (rappel) {
    conv.flagged = true;
    try {
      await notifyAll(BRAND_LABEL[conv.brand] + " : demande de rappel",
        (nomCase || "Un visiteur") + " · " + telCase, "/");
    } catch (e) {}
  }

  // ---------- mode manuel : Matt a repris la main ----------
  if (conv.mode === "matt") {
    await saveConv(store, conv);
    if (!rappel) {
      try { await notifyAll("Chat " + BRAND_LABEL[conv.brand], "Nouveau message : " + text.slice(0, 90), "/"); } catch (e) {}
    }
    return json({ ok: true, convId: conv.id, manual: true, total: conv.messages.length });
  }

  // ---------- corrections ecrites par Matt dans le CRM ----------
  let extra = "";
  try { extra = (await store.get(consKey(conv.brand))) || ""; } catch (e) {}
  /* Les prix de Noel, seulement pendant qu'ils s'appliquent vraiment. */
  let base = systemFor(conv.brand, { grille: grilleDuJour() });
  /* Le decor de Noel du studio, lui, dure jusqu'au 30 decembre : il a son
     propre bloc. L'habillage n'est lu qu'une fois pour les deux. */
  try {
    if (normBrand(conv.brand) === "mybabyshoot") {
      const theme = await themeActif();
      if (await remiseNoelActive({ theme })) base += "\n" + NOEL_CHAT;
      if (await decorNoelActif({ theme })) base += "\n" + DECOR_NOEL_CHAT;
    }
  } catch (e) {}
  /* Ce que l'assistant doit savoir de la case du chat. Des phrases fixes seulement : jamais le nom ni le
     numero tapes par le visiteur dans ces consignes. */
  const vConnu = conv.visiteur || {};
  if (rappel) {
    base += "\n\nDEMANDE DE RAPPEL : le visiteur vient de laisser son nom et son telephone dans la case du chat et de cliquer sur \"Rappelez-moi\". Matt a DEJA recu une notification sur son telephone : n'utilise PAS l'outil prevenir_matt pour cette demande, et ne redemande ni son nom ni son numero. Confirme-lui simplement, en une ou deux phrases, que Matt a bien recu sa demande de rappel, qu'il peut rester sur cette fenetre (Matt peut aussi y repondre) ou appeler le 06 47 76 54 17.";
  } else if (vConnu.tel) {
    base += "\n\nLe visiteur a deja laisse son telephone : ne le lui redemande pas.";
  }
  const systemPrompt = extra.trim()
    ? base + "\n\nCONSIGNES DE MATT (PRIORITAIRES)\nCe qui suit a ete ecrit par Matt lui-meme. En cas de contradiction avec ce qui precede, ces consignes l'emportent TOUJOURS.\n" + extra.trim().slice(0, 6000)
    : base;

  // ---------- mode IA ----------
  if (!process.env.ANTHROPIC_API_KEY) {
    await saveConv(store, conv);
    return json({ ok: true, convId: conv.id, ...repli(conv), off: true, total: conv.messages.length });
  }

  // plafond quotidien
  const today = new Date().toISOString().slice(0, 10);
  const quotaKey = "quota-" + today;
  let count = 0;
  try { count = parseInt(await store.get(quotaKey), 10) || 0; } catch (e) {}
  if (count >= DAILY_MAX) {
    await saveConv(store, conv);
    return json({ ok: true, convId: conv.id, ...repli(conv), off: true, total: conv.messages.length });
  }
  try { await store.set(quotaKey, String(count + 1)); } catch (e) {}

  // historique pour le modele (matt -> assistant, prefixe pour le contexte)
  const apiMessages = conv.messages.slice(-16).map(m => ({
    role: m.role === "user" ? "user" : "assistant",
    content: m.role === "matt" ? "Matt (le photographe) a repondu : " + m.content : m.content
  }));

  const outils = normBrand(conv.brand) === "mybabyshoot" ? [...TOOLS, OUTIL_BOUTON] : TOOLS;
  let bouton = null;

  try {
    const client = new Anthropic();
    let response = await client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 600,
      system: systemPrompt,
      tools: outils,
      messages: apiMessages
    });

    // Boucle d'outils : noter_identite (qui parle) et prevenir_matt (notification).
    const fil = [...apiMessages];
    let tours = 0;
    while (response.stop_reason === "tool_use" && tours < 3) {
      tours++;
      const appels = response.content.filter(b => b.type === "tool_use");
      if (!appels.length) break;
      const resultats = [];

      for (const t of appels) {
        const inp = t.input || {};
        if (t.name === "noter_identite") {
          const v = conv.visiteur || {};
          const prendre = (k, max) => {
            // ce que le visiteur a tape dans la case du chat n'est pas remplace
            if (v.parCase && (k === "prenom" || k === "nom" || (k === "tel" && v.tel))) return;
            const val = String(inp[k] || "").trim().slice(0, max);
            if (val) v[k] = val;
          };
          prendre("prenom", 40); prendre("nom", 40); prendre("tel", 25); prendre("email", 80);
          conv.visiteur = v;
          resultats.push({ type: "tool_result", tool_use_id: t.id, content: "Identite enregistree, merci." });
        } else if (t.name === "prevenir_matt") {
          const resume = String(inp.resume || "Demande de contact").slice(0, 120);
          const quand  = String(inp.quand || "").slice(0, 60);
          conv.flagged = true;
          // qui parle, avec son numero s'il l'a laisse (case du chat ou conversation)
          const vq = conv.visiteur || {};
          const nomQ = [vq.prenom, vq.nom].filter(Boolean).join(" ").trim();
          const quiTxt = nomQ && vq.tel ? nomQ + " (" + vq.tel + ")" : (nomQ || vq.tel || "");
          const qui = quiTxt ? quiTxt + " : " : "";
          try {
            await notifyAll(
              BRAND_LABEL[conv.brand] + " : un visiteur veut te parler",
              qui + resume + (quand ? " (" + quand + ")" : ""),
              "/"
            );
          } catch (e) {}
          resultats.push({ type: "tool_result", tool_use_id: t.id, content: "Matt a bien reçu la notification sur son téléphone. Il peut répondre directement dans cette conversation." });
        } else if (t.name === "montrer_bouton" && DESTINATIONS.includes(inp.destination)) {
          bouton = { d: inp.destination };
          const code = String(inp.code || "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 20);
          if (AVEC_CODE.includes(inp.destination) && code) bouton.code = code;
          resultats.push({ type: "tool_result", tool_use_id: t.id, content: "Le bouton est affiché sous ta réponse. Écris maintenant ta réponse en une ou deux phrases, sans recopier d'adresse de site." + (bouton.code ? " Ne dis pas si le code est valable : le site le vérifie quand le visiteur clique." : "") });
        } else {
          resultats.push({ type: "tool_result", tool_use_id: t.id, content: "ok" });
        }
      }

      fil.push({ role: "assistant", content: response.content });
      fil.push({ role: "user", content: resultats });
      response = await client.messages.create({
        model: "claude-haiku-4-5",
        max_tokens: 600,
        system: systemPrompt,
        tools: outils,
        messages: fil
      });
    }

    let reply = response.content
      .filter(b => b.type === "text")
      .map(b => b.text)
      .join("\n")
      .trim();
    /* pas un mot de l'assistant : le message de secours, avec WhatsApp sur Mybabyshoot */
    if (!reply) { const r = repli(conv); reply = r.reply; if (!bouton && r.bouton) bouton = r.bouton; }

    const msg = { role: "assistant", content: reply, t: Date.now() };
    if (bouton) msg.bouton = bouton;
    conv.messages.push(msg);
    await saveConv(store, conv);
    return json(bouton ? { ok: true, convId: conv.id, reply, bouton, total: conv.messages.length }
                       : { ok: true, convId: conv.id, reply, total: conv.messages.length });
  } catch (e) {
    await saveConv(store, conv);
    return json({ ok: true, convId: conv.id, ...repli(conv), off: true, total: conv.messages.length });
  }
};

export const config = { path: "/.netlify/functions/mbs-chat" };
