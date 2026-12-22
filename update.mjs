// Daily check: reads immobiliare.it search results and adds new matches to listings.json
import fs from "node:fs";
const MAX = 800;               // max monthly rent (€)
const SKIP = ["135648443","134905689","81905556","135337095"]; // already known or transitional
const BASE = "https://www.immobiliare.it/affitto-case/padova-provincia/?arredato=on&criterio=dataModifica&ordine=desc&localiMinimo=3&localiMassimo=4&prezzoMassimo=" + MAX;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const file = "listings.json";
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const have = new Set(data.listings.map(l => String(l.id)));
const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Rome" }));
const ymd = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;

function findResults(o) {
  if (!o || typeof o !== "object") return null;
  if (Array.isArray(o.results) && o.results[0]?.realEstate) return o.results;
  for (const k in o) { const r = findResults(o[k]); if (r) return r; }
  return null;
}

let added = 0, seen = 0, ok = false, note = "";
for (let pag = 1; pag <= 3; pag++) {
  try {
    const res = await fetch(BASE + (pag > 1 ? "&pag=" + pag : ""), { headers: { "user-agent": UA, "accept-language": "it-IT,it;q=0.9" } });
    if (!res.ok) { note = "immobiliare " + res.status; break; }
    const html = await res.text();
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) { note = "immobiliare: no data"; break; }
    const results = findResults(JSON.parse(m[1])) || [];
    ok = true;
    if (!results.length) break;
    for (const { realEstate: re } of results) {
      seen++;
      const p = re.properties?.[0] || {};
      const id = "immobiliare-" + re.id;
      const feats = (p.featureList || []).map(f => f.label).join(" | ");
      const price = re.price?.value || p.price?.value;
      if (have.has(id) || SKIP.includes(String(re.id))) continue;
      if (String(p.bedRoomsNumber) !== "2") continue;
      if (!/\bArredato\b/.test(feats) || /Parzialmente|Non arredato/i.test(feats)) continue;
      if (!price || price > MAX || price < 450) continue; // under 450 is usually a room
      if (/stanza|camera|posto letto/i.test(re.title || "")) continue;
      const loc = p.location || {};
      data.listings.push({
        id, zone: [loc.city, loc.macrozone !== loc.city ? loc.macrozone : "", loc.address].filter(Boolean).join(" – "),
        total: price, rent: price, fees: null,
        m2: parseInt(p.surface) || null, beds: 2, baths: parseInt(p.bathrooms) || null,
        cat: "ask", available: "ask",
        contact: re.advertiser?.agency?.displayName || "private",
        note: "fees not shown – check" + (re.advertiser?.agency?.phones?.[0]?.value ? " · " + re.advertiser.agency.phones[0].value : ""),
        url: "https://www.immobiliare.it/annunci/" + re.id + "/",
        found: ymd, status: "new", source: "auto"
      });
      have.add(id); added++;
    }
  } catch (e) { note = "immobiliare error"; break; }
}

const hh = String(now.getHours()).padStart(2,"0"), mm = String(now.getMinutes()).padStart(2,"0");
data.checked = now.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " " + hh + ":" + mm;
data.summary = !ok ? "site check failed (" + note + ")" : added ? added + " new" : "nothing new (" + seen + " checked)";
fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
console.log(data.summary);
