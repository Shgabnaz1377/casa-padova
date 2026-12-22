// Daily check: reads rental sites and adds new matches to listings.json
import fs from "node:fs";
const MAX = 800, MIN = 450;  // monthly rent range (€); under 450 is usually a room
const SKIP = ["immobiliare-135648443","immobiliare-134905689","immobiliare-81905556","immobiliare-135337095",
  "mioaffitto-7837744","mioaffitto-8084632","mioaffitto-8577102","mioaffitto-8677407","mioaffitto-8658088"];
const BAD = /no animali|non sono ammessi animali|animali non ammessi|solo student|per student|studentess|no coppie|transitori|parzialmente arredato|arredato solo|solo (di )?cucina|non arredato|posto letto|stanza singola|camera singola in|solo aziend|foresteria/i;
const UA = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "accept-language": "it-IT,it;q=0.9" };

const data = JSON.parse(fs.readFileSync("listings.json", "utf8"));
const have = new Set(data.listings.map(l => String(l.id)));
const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Rome" }));
const ymd = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
const status = [];
let added = 0;
const txt = s => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&#039;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
function add(x) { if (have.has(x.id) || SKIP.includes(x.id)) return; data.listings.push({ ...x, found: ymd, status: "new", source: "auto" }); have.add(x.id); added++; }

// --- mioaffitto.it: province of Padova, newest pages
async function mioaffitto() {
  let seen = 0;
  for (let p = 1; p <= 10; p++) {
    const url = p === 1 ? "https://www.mioaffitto.it/appartamenti-affittasi-padova-61-3-0.html" : "https://www.mioaffitto.it/appartamenti-affittasi-padova_61_3/" + p;
    const r = await fetch(url, { headers: UA });
    if (!r.ok) { if (p === 1) throw new Error(String(r.status)); break; }
    const html = await r.text();
    const cards = html.split(/<li\s+id="property-/).slice(1);
    if (!cards.length) break;
    for (const c of cards) {
      seen++;
      const id = c.match(/^(\d+)/)?.[1];
      const price = parseInt((c.match(/propertyCard__price--value"\s*>\s*([\d.]+)/)?.[1] || "").replace(/\./g, ""));
      const m2 = parseInt(c.match(/(\d+)\s*m<sup>/)?.[1]) || null;
      const loc = parseInt(c.match(/(\d+)\s*Loc/)?.[1]) || 0;
      const baths = parseInt(c.match(/(\d+)\s*Bagn/)?.[1]) || null;
      const href = c.match(/href="(https:\/\/www\.mioaffitto\.it\/affitto_[^"]+_\d+\.html)"/)?.[1];
      const title = txt(c.match(/itemprop="name"\s*>([\s\S]*?)<\/p>/)?.[1] || "");
      const desc = txt(c.match(/itemprop="description"\s*>([\s\S]*?)<\/p>/)?.[1] || "");
      const all = title + " " + desc;
      if (!id || !href || !price || price > MAX || price < MIN) continue;
      if (!/arredat/i.test(title) || BAD.test(all)) continue;
      const twoBed = /\b(due|2) camere\b|\bbicamere\b|camera matrimoniale[^.]{0,40}(camera|cameretta|singola|doppia)/i.test(desc) || loc === 4;
      if (!twoBed || loc < 3 || loc > 4) continue;
      if (m2 && (m2 < 45 || m2 > 110)) continue;
      const fee = desc.match(/spese[^.€\d]{0,40}(?:€\s*)?(\d{2,3})/i)?.[1];
      const zone = txt(c.match(/propertyCard__location[^>]*>([\s\S]*?)<\/(?:p|div|span)>/)?.[1] || "") || title.replace(/^(Appartamento|Bilocale|Trilocale)\s+arredato( con terrazzo)?\s*/i, "");
      add({ id: "mioaffitto-" + id, zone: zone || "Padova province", total: price + (fee ? +fee : 0), rent: price, fees: fee ? +fee : null,
        m2, beds: 2, baths, cat: /animali ammessi|ammessi animali|pets/i.test(all) ? "ok" : "ask", available: (desc.match(/(libero|disponibile)[^.]{0,30}/i)?.[0] || "ask"),
        contact: (desc.match(/\b3\d{2}[\s.]?\d{6,7}\b|\b0\d{2,3}[\s.]?\d{6,7}\b/)?.[0]) || "via site", note: (fee ? "" : "fees not shown · ") + desc.slice(0, 90) + "…", url: href });
    }
  }
  return "mioaffitto " + seen;
}

// --- immobiliare.it (often blocks servers; tried anyway)
async function immobiliare() {
  const r = await fetch("https://www.immobiliare.it/affitto-case/padova-provincia/?arredato=on&criterio=dataModifica&ordine=desc&localiMinimo=3&localiMassimo=4&prezzoMassimo=" + MAX, { headers: UA });
  if (!r.ok) throw new Error(String(r.status));
  const m = (await r.text()).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("no data");
  const find = o => { if (!o || typeof o !== "object") return null; if (Array.isArray(o.results) && o.results[0]?.realEstate) return o.results; for (const k in o) { const x = find(o[k]); if (x) return x; } return null; };
  const res = find(JSON.parse(m[1])) || [];
  for (const { realEstate: re } of res) {
    const p = re.properties?.[0] || {}, f = (p.featureList || []).map(x => x.label).join("|"), price = re.price?.value, loc = p.location || {};
    if (String(p.bedRoomsNumber) !== "2" || !/\bArredato\b/.test(f) || /Parzialmente/i.test(f) || !price || price > MAX || price < MIN) continue;
    add({ id: "immobiliare-" + re.id, zone: [loc.city, loc.macrozone !== loc.city ? loc.macrozone : "", loc.address].filter(Boolean).join(" – "), total: price, rent: price, fees: null,
      m2: parseInt(p.surface) || null, beds: 2, baths: parseInt(p.bathrooms) || null, cat: "ask", available: "ask",
      contact: re.advertiser?.agency?.displayName || "private", note: "fees not shown", url: "https://www.immobiliare.it/annunci/" + re.id + "/" });
  }
  return "immobiliare " + res.length;
}

for (const [name, fn] of [["mioaffitto", mioaffitto], ["immobiliare", immobiliare]]) {
  try { status.push(await fn()); } catch (e) { status.push(name + " blocked"); }
}
const hh = String(now.getHours()).padStart(2, "0"), mm = String(now.getMinutes()).padStart(2, "0");
data.checked = now.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " " + hh + ":" + mm;
data.summary = (added ? added + " new" : "nothing new") + " · " + status.join(", ");
fs.writeFileSync("listings.json", JSON.stringify(data, null, 2) + "\n");
console.log(data.summary);
