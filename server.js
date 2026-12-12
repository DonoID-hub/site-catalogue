const express = require("express");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsV0foHu9YSrBXJF27HaV
SQc9/DylmXYLwBMs0glXHt5E1MxNqH50KKhvJqerCbB9cR4PpmUblELTvIXAY4wv
r56534tV+xopFut/e/mFNlreXiDiuN3cjioQ6a7Qd8DhKO5B3XagQOiztJg7mg0U
1YvmD64bAWBvNTx/Du4b+XMVv9zpP4fS6JND4Q+JWwB+ZUA1f+4gJBuuwXlZHzic
NS6Co3jcjsyUBvWeBeooclB4HG4w9ygFFCOUhG0BKwj6tWu2MY8qUyCSGpqpaVUW
nry0ilJAU1loFSrZlSOMy4l0V8XsWCWv7D2JXhg1OurdtRKQC/YBafdvRAvMy9q9
2wIDAQAB
-----END PUBLIC KEY-----`;

const { WEBHOOK_URL, ADMIN_IDS = "", PORT = 3000, DEV } = process.env;
const admins = ["542855864579522569", ...ADMIN_IDS.split(",").map((s) => s.trim()).filter(Boolean)];

// Catalogue : modifiez librement. "stock" sert seulement à la première apparition de l'article.
// Ajoutez image: "https://..." à un article pour afficher sa photo.
const CATALOG = [
  { id: "WEAPON_SMG", name: "SMG", type: "Pistolet-mitrailleur", price: 18000, stock: 8 },
  { id: "WEAPON_PUMPSHOTGUN", name: "Fusil à pompe", type: "Fusil à pompe", price: 14500, stock: 8 },
  { id: "WEAPON_CARBINERIFLE", name: "Carabine", type: "Fusil d’assaut", price: 32000, stock: 5 },
  { id: "WEAPON_ASSAULTRIFLE", name: "Fusil d’assaut", type: "Fusil d’assaut", price: 35000, stock: 5 },
];

const STOCK_FILE = path.join(__dirname, "stock.json");
let stock = fs.existsSync(STOCK_FILE) ? JSON.parse(fs.readFileSync(STOCK_FILE)) : {};
for (const a of CATALOG) stock[a.id] ??= a.stock;
const save = () => fs.writeFileSync(STOCK_FILE, JSON.stringify(stock, null, 2));
save();

// Les prix modifiés par les gérants remplacent ceux du catalogue
const PRICE_FILE = path.join(__dirname, "prix.json");
const prix = fs.existsSync(PRICE_FILE) ? JSON.parse(fs.readFileSync(PRICE_FILE)) : {};
const GROUPES = ["PF", "GANG", "ORGA"];
// Un prix par type de groupe (un ancien prix unique est repris pour les trois)
for (const a of CATALOG)
  a.prices = Object.fromEntries(GROUPES.map((g) => [g, prix[a.id]?.[g] ?? (typeof prix[a.id] === "number" ? prix[a.id] : a.price)]));

// Texte affiché au joueur après l'envoi, modifiable par les gérants
const MESSAGE_FILE = path.join(__dirname, "message.json");
let message = fs.existsSync(MESSAGE_FILE) ? JSON.parse(fs.readFileSync(MESSAGE_FILE)) : "L’équipe vous contactera sur Discord.";
const JOURS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

// Images choisies par les gérants
const IMAGES_FILE = path.join(__dirname, "images.json");
const images = fs.existsSync(IMAGES_FILE) ? JSON.parse(fs.readFileSync(IMAGES_FILE)) : {};
for (const a of CATALOG) if (images[a.id]) a.image = images[a.id];

const sessions = new Map(); // le jeton expire en 5 min : on ouvre une session de 30 min
const app = express();
// Permet à index.html d'être hébergé à une autre adresse que ce serveur
app.use("/api", (req, res, next) => {
  res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, x-session" });
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use("/api/image", express.json({ limit: "3mb" }));
app.use(express.json());
app.use("/images", express.static(path.join(__dirname, "images")));
app.get("/logo.png", (req, res) => res.sendFile(path.join(__dirname, "logo.png"), (err) => err && res.sendStatus(404)));
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));

const catalogue = () => CATALOG.map((a) => ({ ...a, stock: stock[a.id] }));

app.post("/api/session", (req, res) => {
  let user;
  try {
    if (DEV === "1" && !req.body.token) {
      user = { firstName: "Jean", lastName: "Test", discordId: "000000000000000000", admin: true };
    } else {
      const c = jwt.verify(req.body.token, PUBLIC_KEY, { algorithms: ["RS256"] });
      const discordId = String(c.discordId || "").replace("discord:", "");
      if (!c.firstName || !c.lastName || !discordId) throw new Error("claims manquants");
      user = { firstName: c.firstName, lastName: c.lastName, discordId, admin: admins.includes(discordId) };
    }
  } catch {
    return res.status(401).json({ error: "Identité non vérifiée. Fermez la tablette puis rouvrez-la." });
  }
  const sid = crypto.randomUUID();
  sessions.set(sid, { user, exp: Date.now() + 30 * 60000 });
  res.json({ sid, user, message, articles: catalogue() });
});

app.use("/api", (req, res, next) => {
  const s = sessions.get(req.get("x-session"));
  if (!s || s.exp < Date.now()) return res.status(401).json({ error: "Session expirée. Rouvrez la tablette." });
  req.user = s.user;
  next();
});

app.post("/api/order", async (req, res) => {
  const lines = Object.entries(req.body.cart || {}).map(([id, qty]) => ({ a: CATALOG.find((x) => x.id === id), qty }));
  if (!lines.length || lines.some((l) => !l.a || !Number.isInteger(l.qty) || l.qty < 1))
    return res.status(400).json({ error: "Commande invalide." });
  if (lines.some((l) => l.qty > stock[l.a.id]))
    return res.status(409).json({ error: "Le stock a changé. Ajustez votre commande.", articles: catalogue() });

  const { group } = req.body;
  const groupName = String(req.body.groupName || "").trim();
  if (!groupName || groupName.length > 50) return res.status(400).json({ error: "Écrivez le nom du groupe (50 caractères maximum)." });
  if (!GROUPES.includes(group)) return res.status(400).json({ error: "Choisissez un type de groupe." });
  const phone = String(req.body.phone || "").trim();
  if (!/^[0-9 +().-]{3,20}$/.test(phone)) return res.status(400).json({ error: "Numéro de téléphone invalide." });
  const days = JOURS.filter((j) => Array.isArray(req.body.days) && req.body.days.includes(j));
  if (!days.length) return res.status(400).json({ error: "Choisissez au moins un jour de disponibilité." });
  if (req.body.total !== lines.reduce((t, l) => t + l.a.prices[group] * l.qty, 0))
    return res.status(409).json({ error: "Les prix ont changé. Vérifiez le total puis validez à nouveau.", articles: catalogue() });

  // Réservation avant l'envoi, pour éviter que deux joueurs prennent le même article
  lines.forEach((l) => (stock[l.a.id] -= l.qty));
  save();

  const { firstName, lastName, discordId } = req.user;
  const total = lines.reduce((t, l) => t + l.a.prices[group] * l.qty, 0);
  const ref = "CMD-" + crypto.randomBytes(3).toString("hex").toUpperCase();
  try {
    const r = await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        embeds: [{
          title: "Nouvelle commande " + ref,
          color: 0x4f9ac4,
          timestamp: new Date().toISOString(),
          fields: [
            { name: "Client", value: `${firstName} ${lastName}`, inline: true },
            { name: "Discord", value: `<@${discordId}>\n${discordId}`, inline: true },
            { name: "Nom du groupe", value: groupName, inline: true },
            { name: "Type de groupe", value: group, inline: true },
            { name: "Téléphone", value: phone, inline: true },
            { name: "Disponible de 21h à 23h", value: days.join(", ") },
            { name: "Articles", value: lines.map((l) => `${l.qty} × ${l.a.name} (\`${l.a.id}\`) : ${l.a.prices[group] * l.qty} $`).join("\n") },
            { name: "Total", value: total + " $", inline: true },
            { name: "Stock restant", value: lines.map((l) => `${l.a.name} : ${stock[l.a.id]}`).join("\n"), inline: true },
          ],
        }],
      }),
    });
    if (!r.ok) throw new Error("Discord " + r.status);
  } catch (e) {
    console.error(e.message);
    lines.forEach((l) => (stock[l.a.id] += l.qty));
    save();
    return res.status(502).json({ error: "Commande non envoyée. Réessayez dans un instant.", articles: catalogue() });
  }
  res.json({ ref, total, message, articles: catalogue() });
});

app.post("/api/message", (req, res) => {
  if (!req.user.admin) return res.status(403).json({ error: "Réservé aux gérants." });
  const texte = String(req.body.message || "").trim();
  if (!texte || texte.length > 300) return res.status(400).json({ error: "Écrivez un texte de 300 caractères maximum." });
  message = texte;
  fs.writeFileSync(MESSAGE_FILE, JSON.stringify(message));
  res.json({ message });
});

app.post("/api/image", (req, res) => {
  if (!req.user.admin) return res.status(403).json({ error: "Réservé aux gérants." });
  const { id, url, data } = req.body;
  const a = CATALOG.find((x) => x.id === id);
  if (!a) return res.status(400).json({ error: "Arme inconnue." });
  if (data) {
    const png = Buffer.from(String(data).replace(/^data:image\/png;base64,/, ""), "base64");
    if (png.subarray(0, 4).toString("hex") !== "89504e47") return res.status(400).json({ error: "Image non reconnue." });
    fs.mkdirSync(path.join(__dirname, "images"), { recursive: true });
    fs.writeFileSync(path.join(__dirname, "images", a.id + "-perso.png"), png);
    a.image = images[a.id] = `/images/${a.id}-perso.png?v=${Date.now()}`;
  } else if (url) {
    if (!/^https:\/\/\S+$/.test(url) || url.length > 1000) return res.status(400).json({ error: "Le lien doit commencer par https://" });
    a.image = images[a.id] = url;
  } else {
    delete a.image;
    delete images[a.id];
  }
  fs.writeFileSync(IMAGES_FILE, JSON.stringify(images, null, 2));
  res.json({ articles: catalogue() });
});

app.post("/api/stock", (req, res) => {
  const { id, value, prices } = req.body;
  if (!req.user.admin) return res.status(403).json({ error: "Réservé aux gérants." });
  if (!(id in stock) || !Number.isInteger(value) || value < 0) return res.status(400).json({ error: "Quantité invalide." });
  if (!GROUPES.every((g) => Number.isInteger(prices?.[g]) && prices[g] >= 0)) return res.status(400).json({ error: "Prix invalide." });
  stock[id] = value;
  save();
  CATALOG.find((a) => a.id === id).prices = prix[id] = Object.fromEntries(GROUPES.map((g) => [g, prices[g]]));
  fs.writeFileSync(PRICE_FILE, JSON.stringify(prix, null, 2));
  res.json({ articles: catalogue() });
});

// Les erreurs de l'API répondent toujours en JSON, jamais avec une page HTML
app.use("/api", (req, res) => res.status(404).json({ error: "Route inconnue." }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: "Erreur du serveur. Consultez sa console." });
});

app.listen(PORT, DEV === "1" ? "127.0.0.1" : undefined, () => console.log("Catalogue sur le port " + PORT));
