import http from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { auth } from "./auth.js";
import { toNodeHandler, fromNodeHeaders } from "better-auth/node";
import { getMigrations } from "better-auth/db/migration";
import { createClient } from "@libsql/client";

const authHandler = toNodeHandler(auth);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const MIME = { ".html":"text/html; charset=utf-8", ".js":"application/javascript; charset=utf-8",
  ".css":"text/css; charset=utf-8", ".json":"application/json; charset=utf-8", ".svg":"image/svg+xml",
  ".png":"image/png", ".ico":"image/x-icon", ".webmanifest":"application/manifest+json" };

// ---------- Réglages ----------
const PORT = Number(process.env.PORT || 8787);
const PLAY_MS = Number(process.env.PLAY_MS || 120_000); // 2 min de jeu
const BREAK_MS = Number(process.env.BREAK_MS || 30_000); // 30 s pour voir les scores
const CYCLE_MS = PLAY_MS + BREAK_MS;
const EPOCH = 0;          // référence fixe : ne plus la changer une fois en prod
const FLUSH_DELAY_MS = 10_000; // délai après le début de la pause avant d'enregistrer (laisse arriver les derniers scores)
const KEEP_ROUNDS = 10;   // on ne garde que les dernières manches en mémoire
const MAX_NAME = 24;
// Retire emojis / pictogrammes / drapeaux d'un pseudo, compacte les espaces et tronque
function cleanName(s) {
  return String(s || "")
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}\u{20E3}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);
}

// ---------- État mémoire ----------
const players = new Map();        // id -> { username }
const scoresByRound = new Map();  // round -> Map(id -> { id, username, score, words, total })

// ---------- Scores persistants (SQLite/libsql) ----------
const scoresDb = createClient({ url: process.env.SCORES_DB || "file:./scores.db" });
const flushedRounds = new Set();
const flushTs = new Map();         // round -> date d'enregistrement, pour corriger un score arrivé encore plus tard
const capturedRounds = new Set();  // manches dont les animaux ont été attribués pour de bon

async function initScoresDb() {
  await scoresDb.execute(`CREATE TABLE IF NOT EXISTS results(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT, username TEXT,
    score INTEGER, found INTEGER, total INTEGER,
    ts INTEGER)`);
  await scoresDb.execute(`CREATE INDEX IF NOT EXISTS idx_results_ts ON results(ts)`);
  await scoresDb.execute(`CREATE INDEX IF NOT EXISTS idx_results_user ON results(user_id, score)`);
  await scoresDb.execute(`CREATE TABLE IF NOT EXISTS defs(mot TEXT PRIMARY KEY, def TEXT, ts INTEGER)`);
}

// ---------- Définitions (Wiktionnaire, section française, avec cache) ----------
// Gabarits qui PORTENT le texte de la définition -> on les rend en clair au lieu de les retirer
const DEFTPL = {
  "variante de": "Variante de", "variante ortho de": "Variante orthographique de", "variante orthographique de": "Variante orthographique de",
  "apocope": "Apocope de", "apocope de": "Apocope de", "aphérèse": "Aphérèse de", "aphérèse de": "Aphérèse de",
  "abréviation": "Abréviation de", "abréviation de": "Abréviation de", "ellipse": "Ellipse de", "ellipse de": "Ellipse de",
  "diminutif": "Diminutif de", "diminutif de": "Diminutif de", "augmentatif de": "Augmentatif de",
  "acronyme": "Acronyme de", "sigle": "Sigle de", "siglaison de": "Sigle de", "initialisme": "Initialisme de",
  "déverbal de": "Déverbal de", "déverbal": "Déverbal de",
};
function cleanWiki(s) {
  let out = s.replace(/\{\{([^|{}]+)\|([^|{}]+)(?:\|[^{}]*)?\}\}/g, (m, name, arg) => {
    const k = name.trim().toLowerCase();
    return DEFTPL[k] ? `${DEFTPL[k]} ${arg.trim()}.` : m;   // ex. {{apocope|université|fr}} -> "Apocope de université."
  });
  for (let i = 0; i < 5; i++) out = out.replace(/\{\{[^{}]*\}\}/g, "");   // gabarits restants (dérécursivés)
  return out
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")   // [[a|b]] -> b
    .replace(/\[\[([^\]]*)\]\]/g, "$1")              // [[a]] -> a
    .replace(/'''?/g, "")                            // gras / italique
    .replace(/<[^>]+>/g, "")                         // balises html
    .replace(/\(\s*\)/g, "")                         // parenthèses vides (gabarits retirés)
    .replace(/\.{2,}/g, ".")                         // points multiples
    .replace(/\s+([.,;:!?])/g, "$1")                 // espace avant ponctuation
    .replace(/\s+/g, " ").trim()
    .slice(0, 300);
}
// Récupère le lemme (forme de base) pointé par une définition de flexion
function lemmaOf(rawLine) {
  let m = rawLine.match(/\{\{fr-verbe-flexion\|\s*([^|}=]+)/i);              // conjugaisons : {{fr-verbe-flexion|manger|...}}
  if (m) return m[1].trim();
  m = rawLine.match(/\{\{[^|}]*\bde\|\s*([^|}=]+)/i);                       // {{pluriel de|chat|fr}}, {{féminin de|beau|fr}}
  if (m) return m[1].trim();
  const de = rawLine.toLowerCase().lastIndexOf(" de ");                     // "…de l'indicatif présent de [[manger]]" -> après le DERNIER "de"
  if (de >= 0) {
    const after = rawLine.slice(de);
    m = after.match(/\[\[([^\]|#]+)/) || after.match(/\{\{[^|}]*\|\s*([^|}=]+)/);
    if (m) return m[1].trim();
  }
  const links = [...rawLine.matchAll(/\[\[([^\]|#]+)/g)];                   // sinon : dernier lien de la ligne
  if (links.length) return links[links.length - 1][1].trim();
  return "";
}
// Étiquettes régionales / de registre : ces sens passent après les sens neutres
const MARGINAL = /\{\{\s*(suisse|belgique|québec|acadie|louisiane|afrique|familier|populaire|argot|argotique|vieilli|désuet|archaïque|vulgaire|rare|régional|dialectal)\b/i;
// Analyse la SECTION FRANÇAISE : { real: vraies définitions, base: lemme d'une flexion }
// Renvois de genre/nombre traités comme des flexions, même hors section "flexion"
const INFLECT = /\{\{\s*(?:masculin|féminin|feminin|singulier|pluriel)[a-zà-ÿ ]*\bde\s*\|/i;
// Analyse la SECTION FRANÇAISE -> liste ORDONNÉE d'items :
//   { kind:"def", text, marginal }  = vraie définition
//   { kind:"ref", lemma }           = renvoi (flexion / féminin de / pluriel de…) vers un mot de base
// Ignore les noms propres. Les sens régionaux/familiers sont repoussés (tri stable).
function parseFrench(wikitext) {
  const start = wikitext.search(/==\s*\{\{langue\|fr\}\}\s*==/);
  if (start < 0) return [];
  let sec = wikitext.slice(start);
  const nxt = sec.slice(4).search(/\n==\s*\{\{langue\|/);
  if (nxt >= 0) sec = sec.slice(0, nxt + 4);
  const SKIP = /^(nom propre|prénom|nom de famille|patronyme|toponyme)/i;
  let skip = false, flexion = false;
  const items = [];
  for (const l of sec.split("\n")) {
    const h = l.match(/^={3,}\s*\{\{S\|([^}]+)\}\}/);        // en-tête sous-section : {{S|type|fr|flexion}}
    if (h) { const p = h[1].split("|").map((x) => x.trim()); skip = SKIP.test(p[0]); flexion = p.includes("flexion"); continue; }
    if (!/^#[^#*:]/.test(l)) continue;
    if (skip) continue;
    const raw = l.replace(/^#\s*/, "");
    if (flexion || INFLECT.test(raw)) {                       // renvoi vers un lemme
      const lemma = lemmaOf(raw);
      if (lemma) items.push({ kind: "ref", lemma, marginal: 0 });
      continue;
    }
    const d = cleanWiki(raw);
    if (d && /[a-zà-ÿ]/i.test(d)) items.push({ kind: "def", text: d, marginal: MARGINAL.test(raw) ? 1 : 0 });   // au moins une lettre
  }
  items.sort((a, b) => a.marginal - b.marginal);   // sens neutres d'abord (tri stable => ordre des sections préservé)
  return items;
}
async function fetchDefinition(mot, depth = 0) {
  const S = "https://fr.wiktionary.org/w/api.php";
  const H = { headers: { "user-agent": "ChasseAuxMots/1.0 (+https://chasse-aux-mots.fr; jeu de lettres)" } };
  const s = await fetch(`${S}?action=query&list=search&srsearch=${encodeURIComponent(mot)}&srlimit=6&format=json&origin=*`, H);
  const sj = await s.json();
  const titles = [mot];   // la page au titre EXACT d'abord (fiable pour les petits mots courants)
  for (const x of (((sj.query && sj.query.search) || []).map((x) => x.title)))
    if (!titles.some((t) => t.toLowerCase() === x.toLowerCase())) titles.push(x);
  const c = await fetch(`${S}?action=query&prop=revisions&rvslots=main&rvprop=content&format=json&origin=*&titles=${encodeURIComponent(titles.join("|"))}`, H);
  const cj = await c.json();
  const pages = (cj.query && cj.query.pages) || {};
  const byTitle = {};
  for (const k in pages) {
    const p = pages[k];
    const wt = p.revisions && p.revisions[0] && p.revisions[0].slots && p.revisions[0].slots.main && p.revisions[0].slots.main["*"];
    if (p.title && wt) byTitle[p.title.toLowerCase()] = wt;
  }
  for (const t of titles) {               // 1er candidat qui produit quelque chose
    const wt = byTitle[t.toLowerCase()];
    if (!wt) continue;
    const items = parseFrench(wt);
    if (!items.length) continue;
    const out = [];
    for (const it of items) {
      if (out.length >= 3) break;
      if (it.kind === "def") { if (!out.includes(it.text)) out.push(it.text); }
      else if (depth < 1 && it.lemma && it.lemma.toLowerCase() !== mot.toLowerCase()) {   // renvoi -> définition du mot de base
        const sub = await fetchDefinition(it.lemma, depth + 1);
        for (const d of sub) { if (out.length >= 3) break; if (!out.includes(d)) out.push(d); }
      }
    }
    if (out.length) return out;
  }
  return [];
}
const DEF_VERSION = 9;   // à incrémenter quand on change l'extraction => invalide le cache
async function getDefinition(mot) {
  try {
    const r = await scoresDb.execute({ sql: "SELECT def FROM defs WHERE mot = ?", args: [mot] });
    if (r.rows.length) {
      const c = JSON.parse(r.rows[0].def || "{}");
      if (c && c.v === DEF_VERSION && Array.isArray(c.defs)) return c.defs;   // sinon : format/version périmé -> on ré-interroge
    }
  } catch {}
  let defs = [];
  try { defs = await fetchDefinition(mot); } catch {}
  // On ne met en cache QUE les résultats non vides : un échec transitoire (réseau, rate-limit)
  // ne doit pas figer un mot en "introuvable" pour toujours.
  if (defs.length) {
    try { await scoresDb.execute({ sql: "INSERT OR REPLACE INTO defs(mot, def, ts) VALUES(?,?,?)", args: [mot, JSON.stringify({ v: DEF_VERSION, defs }), Date.now()] }); } catch {}
  }
  return defs;
}

// Écrit en base les résultats des manches terminées (manche courante incluse 10 s après le début de la pause)
let flushing = null;   // une seule écriture à la fois : les autres demandes attendent la même
function flushFinishedRounds() {
  return flushing ||= doFlush().finally(() => { flushing = null; });
}
async function doFlush() {
  const cur = currentRound();
  for (const [round, m] of scoresByRound) {
    const finished = round < cur.round || (round === cur.round && cur.phase === "break" && cur.breakMs - cur.msLeft >= FLUSH_DELAY_MS);
    if (!finished || flushedRounds.has(round)) continue;
    flushedRounds.add(round);
    const ts = Date.now(); flushTs.set(round, ts);
    for (const e of m.values()) {
      if (e.score <= 0) continue;            // AFK : pas persisté
      const found = e.words ? e.words.length : 0;
      try {
        await scoresDb.execute({
          sql: "INSERT INTO results(user_id, username, score, found, total, ts) VALUES(?,?,?,?,?,?)",
          args: [e.id || "", e.username, e.score, found, e.total || 0, ts],
        });
      } catch (err) { /* on n'interrompt pas le jeu pour un souci d'écriture */ }
    }
    recordsCache = null;       // le palmarès a changé
    await captureAnimals(m);   // attribue les emojis d'animaux trouvés cette manche
    capturedRounds.add(round);
  }
  if (flushedRounds.size > 200) {
    for (const r of flushedRounds) { if (r < cur.round - KEEP_ROUNDS){ flushedRounds.delete(r); flushTs.delete(r); capturedRounds.delete(r); } }
  }
}

// Un score arrivé après l'enregistrement de sa manche (très mauvaise connexion) : on corrige la ligne, ou on l'ajoute
async function corrigeResultat(e, ts) {
  if (e.score <= 0) return;
  if (flushing) await flushing.catch(() => {});   // l'enregistrement est en cours : on passe après lui
  const found = e.words ? e.words.length : 0;
  try {
    const r = await scoresDb.execute({ sql: "UPDATE results SET username = ?, score = ?, found = ?, total = ? WHERE user_id = ? AND ts = ?", args: [e.username, e.score, found, e.total || 0, e.id, ts] });
    if (!r.rowsAffected) await scoresDb.execute({ sql: "INSERT INTO results(user_id, username, score, found, total, ts) VALUES(?,?,?,?,?,?)", args: [e.id, e.username, e.score, found, e.total || 0, ts] });
    recordsCache = null;
  } catch { /* on n'interrompt pas le jeu pour un souci d'écriture */ }
}

// Top 10 par fenêtre : meilleur par joueur (le bare-column suit le MAX, donc le bon pseudo)
async function topScores(sinceMs) {
  const r = await scoresDb.execute({
    sql: `SELECT user_id, username, MAX(score) AS best FROM results WHERE ts >= ? AND score > 0 GROUP BY user_id ORDER BY best DESC LIMIT 10`,
    args: [sinceMs],
  });
  return r.rows.map((x) => ({ id: String(x.user_id), username: x.username, score: Number(x.best) }));
}
async function topProportion(sinceMs) {
  const r = await scoresDb.execute({
    sql: `SELECT user_id, username, found, total, MAX(CAST(found AS REAL)/total) AS prop
          FROM results WHERE ts >= ? AND total > 0 AND found > 0 GROUP BY user_id ORDER BY prop DESC LIMIT 10`,
    args: [sinceMs],
  });
  return r.rows.map((x) => ({ id: String(x.user_id), username: x.username, prop: Number(x.prop), found: Number(x.found), total: Number(x.total) }));
}

// Palmarès gardé en mémoire : recalculé seulement quand il change (ou quand le jour change)
let recordsCache = null;   // { day, data } ; data = promesse du résultat
function getRecords() {
  const w = windows();
  if (recordsCache && recordsCache.day === w.day) return recordsCache.data;
  const data = Promise.all([
    topScores(w.day), topScores(w.week), topScores(w.all),
    topProportion(w.day), topProportion(w.week), topProportion(w.all),
  ]).then(([sd, sw, sa, pd, pw, pa]) => ({ scores: { day: sd, week: sw, all: sa }, props: { day: pd, week: pw, all: pa } }));
  const entry = recordsCache = { day: w.day, data };
  data.catch(() => { if (recordsCache === entry) recordsCache = null; });   // un échec n'est pas gardé
  return data;
}

// Ce qui est envoyé : jamais l'identifiant d'un joueur, mais son code public ; et pour chaque premier, son animal
async function publicRecords() {
  const data = await getRecords(), out = {};
  for (const quoi of Object.keys(data)) {
    out[quoi] = {};
    for (const quand of Object.keys(data[quoi])) {
      out[quoi][quand] = await Promise.all(data[quoi][quand].map(async ({ id, ...e }, i) => ({
        ...e, code: (referrals.get(id) || {}).code || "", ...(i === 0 ? await companionOf(id) : {}),
      })));
    }
  }
  return out;
}

// Fenêtres : depuis minuit (jour) et depuis lundi (semaine), en heure de Paris ; all-time
const TZ = "Europe/Paris";
function tzOffsetMs(ts) {
  const d = new Date(ts);
  const inTz = new Date(d.toLocaleString("en-US", { timeZone: TZ }));
  const inUtc = new Date(d.toLocaleString("en-US", { timeZone: "UTC" }));
  return inTz.getTime() - inUtc.getTime();
}
function parisYMD(ts) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(ts).split("-").map(Number); // [Y, M, D]
}
function startOfDayParis(now = Date.now()) {
  const [Y, M, D] = parisYMD(now);
  const guess = Date.UTC(Y, M - 1, D, 0, 0, 0);
  return guess - tzOffsetMs(guess);               // 00:00 Paris -> epoch UTC
}
function startOfWeekParis(now = Date.now()) {
  const [Y, M, D] = parisYMD(now);
  const dow = new Date(Date.UTC(Y, M - 1, D)).getUTCDay(); // 0=dim … 6=sam
  const sinceMonday = (dow + 6) % 7;                        // lundi=0
  const guess = Date.UTC(Y, M - 1, D - sinceMonday, 0, 0, 0);
  return guess - tzOffsetMs(guess);               // lundi 00:00 Paris -> epoch UTC
}
function windows() {
  const now = Date.now();
  return { day: startOfDayParis(now), week: startOfWeekParis(now), all: 0 };
}

// ---------- Manche dérivée de l'horloge ----------
// Tout vient du temps : la rotation "tourne toute seule", et n'importe qui
// retombe sur la bonne manche + la bonne phase sans se concerter.
function currentRound(now = Date.now()) {
  const round = Math.floor((now - EPOCH) / CYCLE_MS);
  const start = EPOCH + round * CYCLE_MS;
  const elapsed = now - start;
  const playing = elapsed < PLAY_MS;
  const phaseEndsAt = playing ? start + PLAY_MS : start + CYCLE_MS;
  return {
    round,
    seed: String(round),    // le front fait gridFromSeed(seed) -> même grille pour tous
    phase: playing ? "play" : "break",
    msLeft: phaseEndsAt - now,
    phaseEndsAt,
    serverTime: now,        // pour que le front cale son chrono sur l'horloge serveur
    playMs: PLAY_MS,
    breakMs: BREAK_MS,
  };
}

function leaderboard(round, reveal = false) {
  const m = scoresByRound.get(round);
  if (!m) return [];
  const tenus = reveal ? animauxTenus(round) : null;
  return [...m.values()]
    .filter((e) => e.score > 0)              // joueurs AFK (0 point) masqués
    .sort((a, b) => b.score - a.score)
    .map((e) => reveal
      ? { username: e.username, score: e.score, words: e.words || [], ...animauxDe(e.id, tenus) }
      : { username: e.username, score: e.score, emojis: emojisFor(e.id) });
}

// Qui tient quel animal, tout de suite : dès la fin de la manche, d'après les scores déjà reçus.
// L'attribution définitive se fait à l'enregistrement (captureAnimals) ; un score en retard peut encore la changer d'ici là.
function animauxTenus(round) {
  const qui = new Map([...animalHolders].map(([animal, h]) => [animal, h.id]));
  if (!capturedRounds.has(round)) for (const [animal, e] of gagnants(scoresByRound.get(round))) {
    if (qui.get(animal) !== (e.id || "")) { qui.delete(animal); qui.set(animal, e.id || ""); }
  }
  const tenus = new Map();
  for (const [animal, id] of qui) { if (!tenus.has(id)) tenus.set(id, []); tenus.get(id).push(animal); }
  return tenus;
}
function animauxDe(id, tenus) {
  const L = tenus.get(id) || [];
  let compagnon = companions.get(id) || "";
  if (!compagnon || (!heldBy(id).length && L.length)) compagnon = L[L.length - 1] || "";
  return { compagnon: L.includes(compagnon) ? compagnon : "", animaux: L };
}

function recordScore(id, round, score, words, total) {
  const p = players.get(id);
  if (!p) return false;
  if (!scoresByRound.has(round)) scoresByRound.set(round, new Map());
  const m = scoresByRound.get(round);
  const prev = m.get(id);
  const keptTotal = Math.max(total || 0, prev ? prev.total || 0 : 0);
  if (!prev || score > prev.score) {
    m.set(id, { id, username: p.username, score, words: words && words.length ? words : (prev ? prev.words : []), total: keptTotal });
  } else {
    prev.total = keptTotal;          // le total de la grille peut arriver après le pic de score
    prev.username = p.username;
  }
  if (scoresByRound.size > KEEP_ROUNDS) {
    const cutoff = round - KEEP_ROUNDS;
    for (const r of scoresByRound.keys()) if (r < cutoff) scoresByRound.delete(r);
  }
  return true;
}

// ---------- Usernames visiteurs (en attendant l'auth) ----------
// Adjectifs (au masculin) et animaux (avec leur genre) pour les pseudos d'invités
const ADJ = ["curieux","pantois","chétif","badin","vigoureux","stupide","rusé","robuste","vaillant","valeureux",
  "solide","aberrant","dédaigneux","repenti","résilient","affligé","ténébreux","sinistre","complaisant","hirsute",
  "trivial","grégaire","caduc","démodé","desséché","sage","rancunier","magnanime","indulgent","amer","malin","ravi",
  "sournois","dégarni","fringant","vif","sympa","timide","tordu","taiseux","fatigué","agile"];
// [nom, féminin ?]
const ANI = [["singe",0],["cheval",0],["âne",0],["chenille",1],["poisson",0],["ours",0],["aigle",0],["poussin",0],
  ["mouette",1],["goéland",0],["renard",0],["perdrix",1],["poule",1],["crapaud",0],["crevette",1],["vipère",1],
  ["pieuvre",1],["mulot",0],["seiche",1],["grillon",0],["sardine",1],["canard",0],["caille",1],["oie",1],["buse",1],
  ["loche",1],["ver",0],["écureuil",0],["chevreuil",0],["mouche",1],["antilope",1],["autruche",1],["buffle",0],
  ["toucan",0],["blaireau",0],["lièvre",0],["hérisson",0],["loir",0],["loutre",1],["hibou",0],["lynx",0],["corbeau",0],
  ["faucon",0],["castor",0],["rat",0],["mite",1],["cormoran",0],["caribou",0],["belette",1],["chouette",1],["lézard",0],
  ["moineau",0],["mésange",1],["pigeon",0],["escargot",0],["hareng",0],["anguille",1],["brochet",0]];
// Accorde un adjectif masculin au féminin
const FEM_IRR = { malin: "maligne" };
function feminize(adj) {
  if (FEM_IRR[adj]) return FEM_IRR[adj];
  if (adj === "sympa" || /e$/.test(adj)) return adj;          // -e (ou sympa) : invariable
  if (/eux$/.test(adj)) return adj.replace(/eux$/, "euse");   // curieux -> curieuse
  if (/if$/.test(adj)) return adj.replace(/if$/, "ive");      // vif -> vive
  if (/c$/.test(adj)) return adj.replace(/c$/, "que");        // caduc -> caduque
  if (/er$/.test(adj)) return adj.replace(/er$/, "ère");      // amer -> amère, rancunier -> rancunière
  return adj + "e";                                           // rusé -> rusée, vaillant -> vaillante…
}
function visitorName() {
  const [ani, fem] = ANI[(Math.random() * ANI.length) | 0];
  let adj = ADJ[(Math.random() * ADJ.length) | 0];
  if (fem) adj = feminize(adj);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return cap(adj) + cap(ani) + (100 + ((Math.random() * 900) | 0));
}

// ---------- Emojis d'animaux capturés au fil des manches ----------
// Le dernier joueur à trouver le nom d'un animal récupère son emoji ; à égalité de manche,
// c'est le meilleur score. Le détenteur garde l'emoji tant que personne d'autre ne le trouve.
const ANIMOJI = {
  singe:"🦧", cheval:"🐴", "âne":"🫏", chenille:"🐛", poisson:"🐟", ours:"🐻", aigle:"🦅",
  poussin:"🐤", mouette:"🕊️", "goéland":"🐦", renard:"🦊", perdrix:"🐦", poule:"🐔",
  crapaud:"🐸", crevette:"🦐", "vipère":"🐍", pieuvre:"🐙", mulot:"🐭", seiche:"🦑",
  grillon:"🦗", sardine:"🐟", canard:"🦆", caille:"🐦", oie:"🦢", buse:"🦅", loche:"🐟",
  ver:"🪱", "écureuil":"🐿️", chevreuil:"🦌", mouche:"🪰", antilope:"🦌", autruche:"🦤",
  buffle:"🐃", toucan:"🦜", blaireau:"🦡", "lièvre":"🐇", "hérisson":"🦔", loir:"🐭",
  loutre:"🦦", hibou:"🦉", lynx:"🐈", corbeau:"🐦", faucon:"🦅", castor:"🦫", rat:"🐀",
  mite:"🦋", cormoran:"🐦", caribou:"🦌", belette:"🐭", chouette:"🦉", "lézard":"🦎",
  moineau:"🐦", "mésange":"🐦", pigeon:"🐦", escargot:"🐌", hareng:"🐟", anguille:"🐟", brochet:"🐟",
  // Ajouts pour enrichir la collection (emojis distincts) — pas dans les pseudos, juste à collectionner
  chat:"🐱", chien:"🐶", lion:"🦁", loup:"🐺", tigre:"🐯", vache:"🐮", lapin:"🐰", souris:"🐁",
  cochon:"🐷", tortue:"🐢", crabe:"🦀", requin:"🦈", dauphin:"🐬", baleine:"🐋", girafe:"🦒",
  "zèbre":"🦓", panda:"🐼", koala:"🐨", lama:"🦙", "chèvre":"🐐", mouton:"🐑", abeille:"🐝",
  fourmi:"🐜", phoque:"🦭", crocodile:"🐊", "éléphant":"🐘", chameau:"🐫", gorille:"🦍",
  dinde:"🦃", paon:"🦚", coq:"🐓", "araignée":"🕷️", scorpion:"🦂", moustique:"🦟", "méduse":"🪼",
  bison:"🦬", sanglier:"🐗", kangourou:"🦘", paresseux:"🦥", hamster:"🐹", manchot:"🐧", flamant:"🦩",
};
const deacc = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const NORM_ANIMOJI = {};                 // "ecureuil" -> emoji (les mots trouvés sont sans accents)
for (const k in ANIMOJI) NORM_ANIMOJI[deacc(k)] = ANIMOJI[k];

const animalHolders = new Map();         // animal (normalisé) -> { id, name }
async function loadAnimals() {
  await scoresDb.execute(`CREATE TABLE IF NOT EXISTS animals(name TEXT PRIMARY KEY, holder_id TEXT, holder_name TEXT, ts INTEGER)`);
  try {
    const r = await scoresDb.execute("SELECT a.name, a.holder_id, a.holder_name, a.ts FROM animals a ORDER BY a.ts");   // le plus récent en dernier
    animalHolders.clear();
    for (const row of r.rows) animalHolders.set(String(row.name), { id: String(row.holder_id || ""), name: String(row.holder_name || ""), ts: Number(row.ts) || 0 });
  } catch {}
}
async function setAnimalHolder(animal, id, name) {
  animalHolders.delete(animal);                              // le plus récent passe en dernier
  animalHolders.set(animal, { id, name, ts: Date.now() });
  try { await scoresDb.execute({ sql: "INSERT OR REPLACE INTO animals(name, holder_id, holder_name, ts) VALUES(?,?,?,?)", args: [animal, id, name, Date.now()] }); } catch {}
}

// Liste affichable (emoji + nom joli + clé normalisée)
const ANIMAL_LIST = Object.keys(ANIMOJI).map((k) => ({ key: deacc(k), name: k, emoji: ANIMOJI[k] }));

// ---------- Parrainage ----------
// Chaque joueur a un code court partageable (lien ?p=CODE). Le premier arrivé via ce lien
// est rattaché à son parrain, définitivement (un parrain max, pas de boucle).
const referrals = new Map();   // id -> { code, name, parent (id|""), ts }
const codeToId = new Map();    // code -> id
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // sans I/O/0/1 (ambigus)
function newCode() {
  for (let tries = 0; tries < 40; tries++) {
    let c = "";
    for (let i = 0; i < 6; i++) c += CODE_ALPHABET[(Math.random() * CODE_ALPHABET.length) | 0];
    if (!codeToId.has(c)) return c;
  }
  return "P" + Date.now().toString(36).toUpperCase().slice(-6);
}
async function loadReferrals() {
  await scoresDb.execute(`CREATE TABLE IF NOT EXISTS referrals(
    id TEXT PRIMARY KEY, code TEXT UNIQUE, name TEXT, parent TEXT, ts INTEGER, seen INTEGER)`);
  try { await scoresDb.execute("ALTER TABLE referrals ADD COLUMN seen INTEGER"); } catch {}   // bases déjà créées
  try {
    const r = await scoresDb.execute("SELECT id, code, name, parent, ts, seen FROM referrals");
    referrals.clear(); codeToId.clear();                       // rechargement complet
    for (const row of r.rows) {
      const e = { code: String(row.code), name: String(row.name || ""), parent: String(row.parent || ""),
                  seen: Number(row.seen || row.ts || Date.now()) };
      referrals.set(String(row.id), e);
      codeToId.set(e.code, String(row.id));
    }
  } catch {}
}
async function saveReferral(id) {
  const e = referrals.get(id); if (!e) return;
  try { await scoresDb.execute({ sql: "INSERT OR REPLACE INTO referrals(id, code, name, parent, ts, seen) VALUES(?,?,?,?,?,?)", args: [id, e.code, e.name, e.parent, Date.now(), e.seen || Date.now()] }); } catch {}
}
// Inscrit le joueur (ou met à jour son pseudo) et renvoie son code
async function ensureReferral(id, name) {
  const now = Date.now();
  let e = referrals.get(id);
  if (!e) {
    e = { code: newCode(), name, parent: "", seen: now };
    referrals.set(id, e); codeToId.set(e.code, id);
    await saveReferral(id);
  } else {
    const stale = now - (e.seen || 0) > 3600_000;     // on n'écrit pas à chaque rafraîchissement
    const renamed = name && e.name !== name;
    e.seen = now; if (renamed) e.name = name;
    if (stale || renamed) await saveReferral(id);
  }
  return e.code;
}
// Rattache `id` au parrain désigné par `code` (une seule fois, sans boucle)
async function linkReferral(id, code) {
  const e = referrals.get(id); if (!e || e.parent) return;             // déjà parrainé -> on ne change pas
  const parentId = codeToId.get(String(code || "").toUpperCase().trim());
  if (!parentId || parentId === id) return;                            // code inconnu / auto-parrainage
  for (let p = parentId, n = 0; p && n < 200; n++) {                   // anti-boucle
    if (p === id) return;
    p = (referrals.get(p) || {}).parent || "";
  }
  e.parent = parentId;
  await saveReferral(id);
}
// Changement de pseudo : l'identité (id) ne bouge pas, mais le nom est recopié à plusieurs
// endroits (animaux détenus, palmarès, arbre, manche en cours) -> on propage partout.
async function renameEverywhere(id, name) {
  if (!id || !name) return;
  // animaux détenus
  for (const [animal, h] of animalHolders) {
    if (h.id === id && h.name !== name) {
      h.name = name;
      try { await scoresDb.execute({ sql: "UPDATE animals SET holder_name = ? WHERE name = ?", args: [name, animal] }); } catch {}
    }
  }
  // palmarès (records jour/semaine/toujours)
  try { await scoresDb.execute({ sql: "UPDATE results SET username = ? WHERE user_id = ?", args: [name, id] }); } catch {}
  recordsCache = null;
  // classements des manches encore en mémoire
  for (const m of scoresByRound.values()) { const e = m.get(id); if (e) e.username = name; }
  // arbre de parrainage
  const r = referrals.get(id);
  if (r && r.name !== name) { r.name = name; await saveReferral(id); }
}

// Création de compte / connexion : l'identité invité est reprise par le compte
// (on garde le parrain ET les filleuls acquis en tant qu'invité)
async function mergeReferral(accountId, guestId) {
  if (!guestId || accountId === guestId || isAccount(guestId)) return false;   // on ne reprend jamais un autre compte
  const g = referrals.get(guestId); if (!g) return false;
  const a = referrals.get(accountId); if (!a) return false;
  // le compte hérite du parrain de l'invité (sans créer de boucle)
  if (!a.parent && g.parent && g.parent !== accountId) {
    let ok = true;
    for (let p = g.parent, n = 0; p && n < 200; n++) { if (p === accountId) { ok = false; break; } p = (referrals.get(p) || {}).parent || ""; }
    if (ok) a.parent = g.parent;
  }
  // les filleuls de l'invité sont rattachés au compte
  for (const [id, e] of referrals) if (e.parent === guestId && id !== accountId) { e.parent = accountId; await saveReferral(id); }
  // l'ancienne fiche invité disparaît
  referrals.delete(guestId); codeToId.delete(g.code);
  try { await scoresDb.execute({ sql: "DELETE FROM referrals WHERE id = ?", args: [guestId] }); } catch {}
  await saveReferral(accountId);
  return true;
}
// Le compte récupère aussi les records et les animaux de l'invité
async function mergeGuestData(accountId, guestId, name) {
  players.delete(guestId);
  for (const m of scoresByRound.values()) {              // manches encore en mémoire : on garde le meilleur des deux
    const g = m.get(guestId); if (!g) continue;
    const a = m.get(accountId);
    m.delete(guestId);
    if (!a || g.score > a.score) m.set(accountId, { ...g, id: accountId, username: name });
  }
  for (const h of animalHolders.values()) if (h.id === guestId) { h.id = accountId; h.name = name; }
  await scoresDb.execute({ sql: "UPDATE animals SET holder_id = ?, holder_name = ? WHERE holder_id = ?", args: [accountId, name, guestId] });
  await scoresDb.execute({ sql: "UPDATE results SET user_id = ?, username = ? WHERE user_id = ?", args: [accountId, name, guestId] });
  const animal = companions.get(guestId);
  if (animal && !companions.get(accountId)) await setCompanion(accountId, animal);
  companions.delete(guestId);
  await scoresDb.execute({ sql: "DELETE FROM companions WHERE id = ?", args: [guestId] });
  recordsCache = null;
}
// Arbre public : on n'expose que les codes (jamais les ids internes)
// Arbre public : SEULS LES COMPTES y figurent. Les invités gardent une fiche interne
// (elle porte leur parrain et leurs filleuls, et sera reprise s'ils créent un compte),
// mais ils n'apparaissent pas dans la Basse-cour : leur identité tient à un navigateur,
// donc elle disparaîtrait au premier vide-cache ou changement d'appareil.
const isAccount = (id) => String(id).startsWith("u:");
function referralTree() {
  // Premier ancêtre qui est un compte : on « saute » les invités intermédiaires
  // pour ne pas couper une branche en deux.
  const parentCompte = (id) => {
    let p = (referrals.get(id) || {}).parent || "";
    for (let n = 0; p && n < 200; n++) {
      if (isAccount(p)) return p;
      p = (referrals.get(p) || {}).parent || "";
    }
    return "";
  };
  const nodes = [];
  for (const [id, e] of referrals) {
    if (!isAccount(id)) continue;
    const pid = parentCompte(id);
    const pe = pid ? referrals.get(pid) : null;
    nodes.push({ code: e.code, name: e.name || "Joueur", parent: pe ? pe.code : "" });
  }
  return nodes;
}

// ---------- Depuis combien de jours chaque animal n'est plus apparu dans une grille ----------
// Les grilles ne dépendent que du numéro de la manche : on peut donc recalculer celles du passé.
// ATTENTION : ce code doit rester identique à gridFromSeed() dans public/index.html, sinon les jours seront faux.
const GRILLES_DEPUIS = Date.UTC(2026, 6, 6);                 // les lettres rares datent du 5 juillet 2026 : avant, les grilles étaient différentes
const DES = ["EEEEAA","AAAEEN","IIOOUU","EEEIIA","RRTTNN","SSLLRR","TTNNDD","MMPPBB","CCDDGG","FFVVHH","LLNNRR","SSTTEE","OOUUEE","AIEOUE","RSTLNE","DPMBCG"];
const LETTRES_RARES = "JKQWXYZ".repeat(12) + "ABCDEFGHILMNOPRSTUV";
function grille(manche) {                                    // les 16 lettres, ligne par ligne, en minuscules
  let a = 2166136261 >>> 0;
  for (const c of "round-" + manche) a = Math.imul(a ^ c.charCodeAt(0), 16777619);
  const hasard = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const des = DES.slice();
  for (let i = des.length - 1; i > 0; i--) { const j = (hasard() * (i + 1)) | 0; [des[i], des[j]] = [des[j], des[i]]; }
  const g = des.map((d) => d[(hasard() * d.length) | 0]);
  for (let i = 0; i < 16; i++) if (hasard() < 0.0153) g[i] = LETTRES_RARES[(hasard() * LETTRES_RARES.length) | 0];
  return g.join("").toLowerCase();
}
const VOISINES = Array.from({ length: 16 }, (_, p) => Array.from({ length: 16 }, (_, q) => q).filter((q) => q !== p && Math.abs((q >> 2) - (p >> 2)) < 2 && Math.abs((q & 3) - (p & 3)) < 2));
function dansLaGrille(g, mot) {
  const suite = (p, i, prises) => g[p] === mot[i] && (i === mot.length - 1 || VOISINES[p].some((q) => !(prises >> q & 1) && suite(q, i + 1, prises | 1 << q)));
  for (let p = 0; p < 16; p++) if (suite(p, 0, 1 << p)) return true;
  return false;
}
const vus = new Map();                                       // animal -> dernière manche terminée où son nom était dans la grille
let vusJusqua = -1, vusPrets = false;
const mancheFinie = () => { const c = currentRound(); return c.phase === "break" ? c.round : c.round - 1; };   // jamais la grille en cours : ce serait un indice
async function remonteLesGrilles() {                         // au démarrage : du plus récent au plus ancien, par petits bouts pour ne pas gêner le jeu
  const noms = Object.keys(NORM_ANIMOJI), debut = Math.floor((GRILLES_DEPUIS - EPOCH) / CYCLE_MS);
  vusJusqua = mancheFinie();
  let reste = noms, t = Date.now();
  for (let m = vusJusqua; m >= debut && reste.length; m--) {
    const g = grille(m);
    if (reste.some((n) => dansLaGrille(g, n))) { for (const n of reste) if (dansLaGrille(g, n) && !vus.has(n)) vus.set(n, m); reste = reste.filter((n) => !vus.has(n)); }
    if (Date.now() - t > 8) { await new Promise((r) => setTimeout(r, 8)); t = Date.now(); }
  }
  vusPrets = true;
}
// { animal: nombre de jours } ; 0 = aujourd'hui, absent = jamais vu ; null = calcul pas encore fini
function joursSansVoir() {
  if (!vusPrets) return null;
  for (const fin = mancheFinie(); vusJusqua < fin;) {
    const g = grille(++vusJusqua);
    for (const n in NORM_ANIMOJI) if (dansLaGrille(g, n)) vus.set(n, vusJusqua);
  }
  const jour = startOfDayParis(), out = {};
  for (const n in NORM_ANIMOJI) {
    const t = vus.has(n) ? EPOCH + vus.get(n) * CYCLE_MS : (animalHolders.get(n) || {}).ts;      // sinon, le jour où il a été gagné
    if (t) out[n] = Math.max(0, Math.round((jour - startOfDayParis(t)) / 86_400_000));
  }
  return out;
}

// ---------- Compagnon : l'animal affiché dans le paysage du joueur ----------
// On garde le dernier choisi même s'il est pris par un autre : le paysage reste alors vide, à sa couleur.
const companions = new Map();            // id -> animal
async function loadCompanions() {
  await scoresDb.execute(`CREATE TABLE IF NOT EXISTS companions(id TEXT PRIMARY KEY, animal TEXT, ts INTEGER)`);
  try {
    const r = await scoresDb.execute("SELECT c.id, c.animal FROM companions c");
    companions.clear();
    for (const row of r.rows) companions.set(String(row.id), String(row.animal || ""));
  } catch {}
}
async function setCompanion(id, animal) {
  companions.set(id, animal);
  try { await scoresDb.execute({ sql: "INSERT OR REPLACE INTO companions(id, animal, ts) VALUES(?,?,?)", args: [id, animal, Date.now()] }); } catch {}
}
const heldBy = (id) => id ? [...animalHolders].filter(([, h]) => h.id === id).map(([animal]) => animal) : [];
const holds = (id, animal) => (animalHolders.get(animal) || {}).id === id;
// { compagnon, perdu } : "" = n'a jamais eu d'animal ; perdu = un autre joueur l'a pris
async function companionOf(id) {
  let animal = companions.get(id) || "";
  if (!animal) {                                             // jamais choisi : le dernier animal gagné
    animal = heldBy(id).pop() || "";
    if (animal) await setCompanion(id, animal);
  }
  return { compagnon: animal, perdu: !!animal && !holds(id, animal) };
}

// Emojis (uniques) détenus par un joueur
function emojisFor(id) {
  if (!id) return [];
  const out = [], seen = new Set();
  for (const [animal, h] of animalHolders) {
    if (h.id === id) {
      const e = NORM_ANIMOJI[animal]; if (e && !seen.has(e)) { seen.add(e); out.push(e); }
    }
  }
  return out;
}
// Fin de manche : chaque animal trouvé va au meilleur score parmi ceux qui l'ont trouvé
function gagnants(roundMap) {
  const out = new Map();
  for (const e of roundMap ? roundMap.values() : []) {
    for (const w of e.words || []) if (Object.hasOwn(NORM_ANIMOJI, w) && (!out.has(w) || e.score > out.get(w).score)) out.set(w, e);
  }
  return out;
}
async function captureAnimals(roundMap) {
  for (const [animal, best] of gagnants(roundMap)) {
    const cur = animalHolders.get(animal);
    if (cur && cur.id === (best.id || "")) continue;
    const seul = !heldBy(best.id).length;                     // il n'en avait plus aucun : celui-ci l'accompagne
    await setAnimalHolder(animal, best.id || "", best.username);
    if (seul && best.id) await setCompanion(best.id, animal);
  }
}

// ---------- Météo (Open-Meteo, gratuit et sans clé) ----------
// Le serveur garde les réponses en mémoire : une seule demande par ville toutes les 15 minutes.
const METEO_URL = process.env.METEO_URL || "https://api.open-meteo.com";
const GEO_URL = process.env.GEO_URL || "https://geocoding-api.open-meteo.com";
const remote = new Map();                // adresse -> { until, data (promesse) }
function fetchCached(url, ttl) {
  const hit = remote.get(url);
  if (hit && hit.until > Date.now()) return hit.data;
  const data = fetch(url, { signal: AbortSignal.timeout(6000) })
    .then((r) => { if (!r.ok) throw new Error("http " + r.status); return r.json(); });
  data.catch(() => { if ((remote.get(url) || {}).data === data) remote.delete(url); });   // un échec n'est pas gardé
  remote.delete(url); remote.set(url, { until: Date.now() + ttl, data });
  if (remote.size > 500) remote.delete(remote.keys().next().value);                       // la plus ancienne
  return data;
}
async function getWeather(lat, lon) {
  const j = await fetchCached(`${METEO_URL}/v1/forecast?latitude=${lat}&longitude=${lon}&current=weather_code&daily=sunrise,sunset&timezone=auto&timeformat=unixtime&forecast_days=2`, 15 * 60_000);
  return { code: Number(j.current.weather_code), lever: j.daily.sunrise, coucher: j.daily.sunset };   // en secondes UTC
}
async function findCities(q) {
  const j = await fetchCached(`${GEO_URL}/v1/search?name=${encodeURIComponent(q)}&count=5&language=fr`, 24 * 3600_000);
  return (j.results || []).map((v) => ({
    nom: v.name, lat: v.latitude, lon: v.longitude,
    ou: [v.admin1, v.country_code === "FR" ? "" : v.country].filter(Boolean).join(", "),
  }));
}

// ---------- Helpers HTTP ----------
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
};
function send(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

// Sert le site (la page du jeu) depuis ./public
async function serveStatic(res, pathname) {
  const rel = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end("Forbidden"); }
  try {
    const data = await readFile(filePath);
    const ext = path.extname(filePath);
    const noCache = ext === ".html" || ext === ".webmanifest" || filePath.endsWith("sw.js");
    const cacheControl = noCache ? "no-cache" : (ext === ".png" || ext === ".ico" ? "public, max-age=86400" : "no-cache");
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": cacheControl, ...CORS });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Page introuvable. Place le jeu dans server/public/index.html");
  }
}

// ---------- Routes ----------
const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
  let url;
  try { url = new URL(req.url, "http://x"); }
  catch { return send(res, 400, { error: "bad_url" }); }   // ex. « // » : ne doit pas arrêter le serveur
  const { pathname, searchParams } = url;

  try {
    // Auth : inscription, connexion (email/Google), session, déconnexion
    if (pathname.startsWith("/api/auth/")) return await authHandler(req, res);

    // État courant : seed de la manche + phase + temps restant + classement
    if (req.method === "GET" && pathname === "/api/state") {
      const st = currentRound();
      return send(res, 200, { ...st, leaderboard: leaderboard(st.round, st.phase === "break") });
    }

    // Rejoindre : si connecté -> identité du compte ; sinon -> visiteur (identité réutilisée si le client la renvoie)
    if (req.method === "POST" && pathname === "/api/join") {
      const body = await readBody(req);
      const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null);
      let id, username, authenticated = false;
      if (session?.user) {
        id = "u:" + session.user.id;                                   // identité stable du compte
        username = cleanName(session.user.name) || cleanName(session.user.email) || "Joueur";
        authenticated = true;
      } else {
        const gid = typeof body.guestId === "string" ? body.guestId.trim() : "";
        const clientId = /^[A-Za-z0-9_-]{8,64}$/.test(gid) ? gid : null;   // UUID invité (jamais un id de compte "u:…")
        const clientName = cleanName(body.guestName);
        id = clientId || randomUUID();                                  // réutilise l'identité invité si fournie
        username = clientName || visitorName();
      }
      players.set(id, { username });
      let code = "", merged = false;
      try {
        const before = (referrals.get(id) || {}).name;              // pseudo connu jusqu'ici
        code = await ensureReferral(id, username);
        if (before && before !== username) await renameEverywhere(id, username);
        if (authenticated && typeof body.guestId === "string" && body.guestId.trim())
          merged = await mergeReferral(id, body.guestId.trim());        // le compte reprend l'identité invité
        if (merged) await mergeGuestData(id, body.guestId.trim(), username);
        if (typeof body.ref === "string" && body.ref) await linkReferral(id, body.ref);
      } catch {}
      return send(res, 200, { id, username, authenticated, code, merged, ...await companionOf(id), ...currentRound() });
    }

    // Envoyer son score + ses mots pour la manche courante
    if (req.method === "POST" && pathname === "/api/score") {
      const body = await readBody(req);
      const id = String(body.id || "");
      const score = Math.max(0, Math.floor(Number(body.score) || 0));
      const words = (Array.isArray(body.words) ? body.words : [])
        .slice(0, 400)
        .map((w) => String(w).toLowerCase().replace(/[^a-zà-ÿ]/g, "").slice(0, 24))
        .filter(Boolean);
      const total = Math.max(0, Math.floor(Number(body.total) || 0));
      const now = currentRound();
      const round = Number.isInteger(body.round) ? body.round : now.round;
      if (round !== now.round) return send(res, 409, { error: "round_closed", current: now.round });
      const avant = { ...((scoresByRound.get(round) || new Map()).get(id) || {}) };
      if (!recordScore(id, round, score, words, total)) return send(res, 401, { error: "unknown_player" });
      const e = scoresByRound.get(round).get(id);
      if (flushTs.has(round) && (e.score !== avant.score || e.total !== avant.total)) await corrigeResultat(e, flushTs.get(round));
      return send(res, 200, { ok: true, round, leaderboard: leaderboard(round, now.phase === "break") });
    }

    // Palmarès persistant : meilleurs scores + meilleure proportion (jour / semaine / all-time)
    if (req.method === "GET" && pathname === "/api/records") {
      await flushFinishedRounds().catch(() => {});   // inclut la manche qui vient de finir
      return send(res, 200, await publicRecords());
    }

    // Définition d'un mot (Wiktionnaire, mise en cache)
    if (req.method === "GET" && pathname === "/api/define") {
      const mot = (searchParams.get("mot") || "").toLowerCase().replace(/[^a-zà-ÿ]/g, "").slice(0, 40);
      if (!mot || mot.length < 2) return send(res, 400, { error: "bad_word" });
      const def = await getDefinition(mot);
      return send(res, 200, { mot, defs: Array.isArray(def) ? def : [] });
    }

    // Fiche d'un joueur : ses records jour / semaine / toujours
    if (req.method === "GET" && pathname === "/api/player") {
      const code = String(searchParams.get("code") || "").toUpperCase().trim();
      const id = codeToId.get(code);
      if (!id) return send(res, 404, { error: "unknown" });
      await flushFinishedRounds().catch(() => {});
      const e = referrals.get(id) || {};
      const w = windows();
      const best = async (since) => {
        try {
          const r = await scoresDb.execute({
            sql: `SELECT score, found, total, ts FROM results
                  WHERE user_id = ? AND ts >= ? AND score > 0 ORDER BY score DESC LIMIT 1`,
            args: [id, since],
          });
          if (!r.rows.length) return null;
          const x = r.rows[0];
          return { score: Number(x.score), found: Number(x.found), total: Number(x.total), ts: Number(x.ts) };
        } catch { return null; }
      };
      const played = async (since) => {
        try {
          const r = await scoresDb.execute({
            sql: `SELECT COUNT(*) AS n FROM results WHERE user_id = ? AND ts >= ? AND score > 0`,
            args: [id, since],
          });
          return Number(r.rows[0] ? r.rows[0].n : 0);
        } catch { return 0; }
      };
      const [day, week, all, nAll] = await Promise.all([best(w.day), best(w.week), best(w.all), played(w.all)]);
      const emojis = emojisFor(id);
      return send(res, 200, { code, name: e.name || "Joueur", day, week, all, rounds: nAll, emojis });
    }

    // Arbre de parrainage (qui a ramené qui)
    if (req.method === "GET" && pathname === "/api/referrals") {
      return send(res, 200, { nodes: referralTree() });
    }

    // Liste des animaux (emoji + nom) + ce que ce joueur détient / masque
    if (req.method === "GET" && pathname === "/api/animals") {
      const id = searchParams.get("id") || "";
      const held = [], holders = {};
      for (const [animal, h] of animalHolders) {
        if (h.id === id) held.push(animal);
        if (h.name) holders[animal] = h.name;                 // qui détient chaque animal
      }
      return send(res, 200, { animals: ANIMAL_LIST, held, holders, jours: joursSansVoir(), ...(id ? await companionOf(id) : {}) });
    }
    // Choisir son compagnon parmi les animaux qu'on détient
    if (req.method === "POST" && pathname === "/api/animals/companion") {
      const body = await readBody(req);
      const id = typeof body.id === "string" ? body.id.trim() : "", animal = String(body.animal || "");
      if (!id || !holds(id, animal)) return send(res, 409, { error: "not_held", ...(id ? await companionOf(id) : {}) });
      await setCompanion(id, animal);
      return send(res, 200, { ok: true, ...await companionOf(id) });
    }

    // Météo d'une ville (pour le paysage) et recherche de villes
    if (req.method === "GET" && pathname === "/api/meteo") {
      const lat = parseFloat(searchParams.get("lat")), lon = parseFloat(searchParams.get("lon"));
      if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return send(res, 400, { error: "bad_place" });
      try { return send(res, 200, await getWeather(lat.toFixed(1), lon.toFixed(1))); }
      catch { return send(res, 502, { error: "weather_unavailable" }); }
    }
    if (req.method === "GET" && pathname === "/api/villes") {
      const q = (searchParams.get("q") || "").trim().toLowerCase().slice(0, 60);
      if (q.length < 2) return send(res, 200, { villes: [] });
      try { return send(res, 200, { villes: await findCities(q) }); }
      catch { return send(res, 502, { error: "cities_unavailable" }); }
    }
    // Classement d'une manche précise (ou la courante par défaut)
    if (req.method === "GET" && pathname === "/api/leaderboard") {
      const cur = currentRound();
      const round = searchParams.has("round") ? Number(searchParams.get("round")) : cur.round;
      const reveal = round < cur.round || (round === cur.round && cur.phase === "break");
      return send(res, 200, { round, leaderboard: leaderboard(round, reveal) });
    }

    // Tout autre GET hors /api : on sert le site statique
    if (req.method === "GET" && !pathname.startsWith("/api/")) {
      return serveStatic(res, pathname);
    }
    return send(res, 404, { error: "not_found" });
  } catch {
    return send(res, 500, { error: "server_error" });
  }
});

// Crée/complète les tables d'auth (idempotent) puis démarre
try {
  const mig = await getMigrations(auth.options);
  await mig.runMigrations();
} catch (e) {
  console.error("⚠ Migrations auth :", e.message);
}

// Base de scores persistante + flush périodique des manches terminées
try {
  await initScoresDb();
  await loadAnimals();
  await loadCompanions();
  await loadReferrals();
  setInterval(() => { flushFinishedRounds().catch(() => {}); }, Number(process.env.FLUSH_MS || 10_000));
} catch (e) {
  console.error("⚠ Base de scores :", e.message);
}

// Rechargement à chaud : `pm2 sendSignal SIGHUP <app>` après une modification manuelle
// de la base (ops/parrainage.mjs). Évite de couper le service.
process.on("SIGHUP", async () => {
  try {
    await loadReferrals();
    await loadAnimals();
    await loadCompanions();
    recordsCache = null;
    console.log(`↻ Rechargé depuis la base : ${referrals.size} joueur(s), ${animalHolders.size} animal/animaux attribué(s)`);
  } catch (e) { console.error("⚠ Rechargement impossible :", e.message); }
});

server.listen(PORT, () => {
  remonteLesGrilles().catch((e) => console.error("⚠ Jours des animaux :", e.message));
  const g = process.env.GOOGLE_CLIENT_ID ? "email + Google" : "email (Google non configuré)";
  console.log(`Chasse aux mots — serveur sur :${PORT} (manche ${PLAY_MS / 1000}s + pause ${BREAK_MS / 1000}s) — auth: ${g}`);
});
