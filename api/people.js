// API covoiturage : stocke les participants dans Upstash Redis (via l'intégration Vercel).
const KEY = "covoit:people";
const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

async function redis(...cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

async function getAll() {
  const flat = (await redis("HGETALL", KEY)) || [];
  const out = [];
  for (let i = 0; i < flat.length; i += 2) {
    try { out.push(JSON.parse(flat[i + 1])); } catch {}
  }
  return out;
}

const s = (v, n = 60) => String(v ?? "").trim().slice(0, n);

function clean(p) {
  const conducteur = !!p.conducteur;
  return {
    id: s(p.id, 40) || Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
    prenom: s(p.prenom, 40),
    vientDe: s(p.vientDe),
    arriveA: ["Gare", "Aéroport", "En voiture"].includes(p.arriveA) ? p.arriveA : "",
    lieu: s(p.lieu, 80),
    heure: s(p.heure, 5),
    conducteur,
    places: conducteur ? Math.max(0, Math.min(8, parseInt(p.places, 10) || 0)) : 0,
    departDe: conducteur ? s(p.departDe, 80) : "",
    heureDepart: conducteur ? s(p.heureDepart, 5) : "",
    voiture: conducteur ? "" : s(p.voiture, 40),
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!URL_ || !TOKEN) return res.status(500).json({ error: "Base de données non connectée (voir README)." });
  try {
    if (req.method === "GET") return res.status(200).json(await getAll());
    if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée" });

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const all = await getAll();
    const byId = Object.fromEntries(all.map((p) => [p.id, p]));
    const passengers = (driverId, exceptId) => all.filter((p) => p.voiture === driverId && p.id !== exceptId).length;

    if (body.action === "upsert") {
      const p = clean(body.person || {});
      if (!p.prenom) return res.status(400).json({ error: "Le prénom est obligatoire." });
      if (!byId[p.id] && all.length >= 200) return res.status(400).json({ error: "Liste pleine." });
      if (p.voiture) {
        const d = byId[p.voiture];
        if (!d || !d.conducteur) p.voiture = "";
        else if (passengers(d.id, p.id) >= d.places) return res.status(409).json({ error: `La voiture de ${d.prenom} est complète.` });
      }
      // Un conducteur qui réduit ses places ou arrête de conduire : on libère les passagers en trop
      const cmds = [["HSET", KEY, p.id, JSON.stringify(p)]];
      const mine = all.filter((x) => x.voiture === p.id);
      const keep = p.conducteur ? p.places : 0;
      mine.slice(keep).forEach((x) => cmds.push(["HSET", KEY, x.id, JSON.stringify({ ...x, voiture: "" })]));
      for (const c of cmds) await redis(...c);
      return res.status(200).json({ ok: true, id: p.id });
    }

    if (body.action === "delete") {
      const id = s(body.id, 40);
      await redis("HDEL", KEY, id);
      for (const x of all.filter((x) => x.voiture === id)) await redis("HSET", KEY, x.id, JSON.stringify({ ...x, voiture: "" }));
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "Action inconnue" });
  } catch (e) {
    return res.status(500).json({ error: "Erreur serveur : " + e.message });
  }
}
