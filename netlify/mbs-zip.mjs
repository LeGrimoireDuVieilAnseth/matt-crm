// netlify/mbs-zip.mjs
// Un petit fabricant de fichiers zip (sans compression), pour le module
// Lightroom (19/11/2026, repris de Galpi). Pas de bibliotheque : le format
// « stocke » suffit pour quelques fichiers texte.
const TABLE = (() => { const t = new Uint32Array(256); for(let n = 0; n < 256; n++){ let c = n; for(let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b){ let c = 0xFFFFFFFF; for(let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

/* fichiers : [{ nom:"Dossier/fichier.lua", contenu:string|Uint8Array }] ; rend un Buffer */
export function zip(fichiers){
  const d = new Date(), heure = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const locaux = [], centraux = []; let decalage = 0;
  for(const f of fichiers){
    const nom = Buffer.from(f.nom, "utf8"), donnees = typeof f.contenu === "string" ? Buffer.from(f.contenu, "utf8") : Buffer.from(f.contenu);
    const crc = crc32(donnees);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(0x0800, 6); l.writeUInt16LE(0, 8);
    l.writeUInt16LE(heure, 10); l.writeUInt16LE(date, 12); l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(donnees.length, 18); l.writeUInt32LE(donnees.length, 22); l.writeUInt16LE(nom.length, 26); l.writeUInt16LE(0, 28);
    locaux.push(l, nom, donnees);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10);
    c.writeUInt16LE(heure, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(donnees.length, 20); c.writeUInt32LE(donnees.length, 24); c.writeUInt16LE(nom.length, 28);
    c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36); c.writeUInt32LE(0, 38); c.writeUInt32LE(decalage, 42);
    centraux.push(c, nom);
    decalage += 30 + nom.length + donnees.length;
  }
  const central = Buffer.concat(centraux), fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(fichiers.length, 8); fin.writeUInt16LE(fichiers.length, 10);
  fin.writeUInt32LE(central.length, 12); fin.writeUInt32LE(decalage, 16);
  return Buffer.concat([...locaux, central, fin]);
}
