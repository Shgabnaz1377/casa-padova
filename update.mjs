// Daily check: finds matching flats, opens each listing for full details, removes ones that are gone,
// and writes new.md (turned into a GitHub issue = email alert) when something new appears.
import fs from "node:fs";
const MAX = 800, MIN = 450;  // monthly rent (€); under 450 is usually a room
const SKIP = ["immobiliare-135648443","immobiliare-134905689","immobiliare-81905556","immobiliare-135337095",
  "mioaffitto-7837744","mioaffitto-8084632","mioaffitto-8577102","mioaffitto-8677407","mioaffitto-8658088","immobiliare-135683665","immobiliare-134351165","immobiliare-91882392","immobiliare-135226581"];
const BAD = /no animali|non sono ammessi animali|animali non ammessi|non si accettano animali|senza animali|solo student|per student|studentess|no coppie|transitori|non arredato|posto letto|stanza singola|camera singola in|solo aziend|foresteria|uso turistico|affitti brevi/i;
const SOUTH = /guizza|voltabarozzo|salboro|bassanello|mandria|paltana|albignasego|ponte san nicol|maser|abano|montegrotto|selvazzano|tencarola|rubano|sarmeola|crocifisso|santa rita|sant'osvaldo|chiesanuova|brusegana/i;
const UA = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "accept-language": "it-IT,it;q=0.9" };

const data = JSON.parse(fs.readFileSync("listings.json", "utf8"));
const have = new Set(data.listings.map(l => String(l.id)));
const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Rome" }));
const ymd = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
const status = [], fresh = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Read a page in its real charset: mioaffitto serves ISO-8859-1, and r.text() always assumes UTF-8 (à became �)
async function page(r) {
  const buf = new Uint8Array(await r.arrayBuffer());
  const head = new TextDecoder("latin1").decode(buf.subarray(0, 4096));
  let cs = ((r.headers.get("content-type") || "").match(/charset=["']?([\w-]+)/i) || head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || "utf-8";
  let out;
  try { out = new TextDecoder(cs.toLowerCase()).decode(buf); } catch { out = new TextDecoder("utf-8").decode(buf); }
  if (out.includes("\uFFFD")) out = new TextDecoder("windows-1252").decode(buf);   // wrong/missing charset label
  return out;
}
const ENT = { agrave: "à", aacute: "á", egrave: "è", eacute: "é", igrave: "ì", iacute: "í", ograve: "ò", oacute: "ó", ugrave: "ù", uacute: "ú", Agrave: "À", Egrave: "È", Eacute: "É", Igrave: "Ì", Ograve: "Ò", Ugrave: "Ù", deg: "°", sup2: "²", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", hellip: "…", ndash: "–", mdash: "—" };
const ent = s => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&([a-z0-9]+);/gi, (m, n) => ENT[n] || m);
const BROKEN = l => ["available", "desc", "zone", "contact"].some(k => String(l[k] || "").includes("\uFFFD"));
const txt = s => ent(String(s || "").replace(/<[^>]+>/g, " ")).replace(/&nbsp;/g, " ").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&euro;/g, "€").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function phoneOf(t) {
  const m = String(t).match(/(?:\+39[\s.]?)?\b(3\d{2})[\s.]?(\d{3})[\s.]?(\d{3,4})\b|(?:\+39[\s.]?)?\b(0\d{1,3})[\s.]?(\d{5,8})\b/);
  return m ? m[0].replace(/[\s.]/g, "").replace(/^\+39/, "") : "";
}
function score(l) {
  let s = 0, why = [];
  if (l.total) s += Math.max(0, (850 - l.total) / 25);   // cheaper ranks higher
  if (l.total && l.total <= 750) why.push("in ideal budget"); else if (l.total && l.total <= 800) why.push("within max");
  if (SOUTH.test(l.zone + " " + (l.desc || ""))) { s += 2; why.push("Padova sud area"); }
  if (/immediat|subito|febbraio|1 marzo|01\/03|gennaio/i.test(l.available)) { s += 2; why.push("free in time"); }
  if (l.cat === "ok") { s += 3; why.push("pets allowed"); }
  if (l.beds >= 2) { s += 3; why.push("2 bedrooms"); }
  if (l.furnished === "partial") { s -= 2; why.push("part-furnished"); }
  if (/privat/i.test(l.contact || "")) { s += 1; why.push("private, no agency fee"); }
  if (l.baths >= 2) { s += 1; why.push("2 bathrooms"); }
  if (/garage|box|posto auto/i.test(l.desc || "")) { s += 1; why.push("parking"); }
  if (/bidet/i.test(l.desc || "")) why.push("bidet");
  if (l.fees == null) why.push("fees unknown");
  l.score = s; l.why = why;
}

// Open one mioaffitto listing page; returns details or null if it no longer exists
async function detail(url) {
  const r = await fetch(url, { headers: UA, redirect: "manual" });
  if (r.status === 404 || r.status === 410 || (r.status >= 300 && r.status < 400)) return null;
  if (!r.ok) throw new Error(String(r.status));
  const h = await page(r);
  if (!/priceBlock/.test(h)) return null;
  const desc = txt(h.match(/<meta name="description" content="([^"]*)"/)?.[1]);
  const body = txt(h.match(/<span id="description"[^>]*>([\s\S]{0,8000}?)<\/span>/)?.[1]) || desc;
  const fees = parseInt(h.match(/\+\s*spese\s*(\d+)/)?.[1]) || null;
  const price = parseInt((h.match(/priceBlock__price[^>]*>\s*([\d.]+)/)?.[1] || "").replace(/\./g, "")) || null;
  const avail = txt(h.match(/Disponibilit[^<]{0,50}|Disponibile dal[^<]{0,30}/)?.[0]);
  const street = txt(h.match(/Indirizzo postale:<\/b>([^<]*)/)?.[1]);
  const quarter = txt(h.match(/Quartiere:<\/b>([^<]*)/)?.[1]);
  const city = txt(h.match(/Comune:<\/b>([^<]*)/)?.[1]);
  const agency = txt(h.match(/class="agency-logo"[^>]*alt="([^"]{2,80})"/)?.[1] || h.match(/microsite[\s\S]{0,300}?<strong>([^<]{2,80})<\/strong>/)?.[1]);
  const list = h.match(/imagesList:\s*\[([\s\S]*?)\]/)?.[1] || "";
  const photos = [...new Set([...list.matchAll(/"(https:\/\/images\.mioaffitto\.it\/[^"]+?)_(?:\{width\}|or|no)\.jpg"/g)].map(m => m[1] + "_or.jpg"))].slice(0, 15);
  return { desc: body || desc, fees, price, avail, zone: [city, quarter, street].filter(Boolean).join(" – "), agency, photos };
}

async function mioaffitto() {
  let seen = 0, opened = 0;
  const cands = [];
  for (let p = 1; p <= 10; p++) {
    const url = p === 1 ? "https://www.mioaffitto.it/appartamenti-affittasi-padova-61-3-0.html" : "https://www.mioaffitto.it/appartamenti-affittasi-padova_61_3/" + p;
    const r = await fetch(url, { headers: UA });
    if (!r.ok) { if (p === 1) throw new Error(String(r.status)); break; }
    const cards = (await page(r)).split(/<li\s+id="property-/).slice(1);
    if (!cards.length) break;
    for (const c of cards) {
      seen++;
      const id = c.match(/^(\d+)/)?.[1];
      const price = parseInt((c.match(/propertyCard__price--value"\s*>\s*([\d.]+)/)?.[1] || "").replace(/\./g, ""));
      const m2 = parseInt(c.match(/(\d+)\s*m<sup>/)?.[1]) || null;
      const loc = parseInt(c.match(/(\d+)\s*Loc/)?.[1]) || 0;
      const baths = parseInt(c.match(/(\d+)\s*Bagn/)?.[1]) || null;
      const href = c.match(/href="(https:\/\/www\.mioaffitto\.it\/affitto_[^"]+_\d+\.html)"/)?.[1];
      const title = txt(c.match(/itemprop="name"\s*>([\s\S]*?)<\/p>/)?.[1]);
      const desc = txt(c.match(/itemprop="description"\s*>([\s\S]*?)<\/p>/)?.[1]);
      if (!id || !href || !price || price > MAX || price < MIN) continue;
      if (!/arredat/i.test(title) || BAD.test(title + " " + desc)) continue;
      const twoBed = /\b(due|2) camere\b|\bbicamere\b|camera matrimoniale[^.]{0,40}(camera|cameretta|singola|doppia)/i.test(desc) || loc === 4;
      if (loc < 2 || loc > 4 || (m2 && (m2 < 40 || m2 > 110))) continue;   // 1 or 2 bedrooms
      const lid = "mioaffitto-" + id;
      if (have.has(lid) || SKIP.includes(lid)) continue;
      cands.push({ lid, price, m2, baths, href, beds: twoBed || loc >= 3 ? 2 : 1 });
    }
  }
  for (const c of cands.slice(0, 12)) {        // open each new candidate for the full text
    await sleep(1500); opened++;
    let d; try { d = await detail(c.href); } catch { d = null; }
    if (!d) continue;
    const all = d.desc;
    if (BAD.test(all)) continue;
    const partial = /parzialmente arredato|arredato solo|solo (la )?cucina|cucina arredata/i.test(all);
    const total = (d.price || c.price) + (d.fees || 0);
    if (total > (partial ? 750 : MAX)) continue;   // part-furnished: lower cap, furniture must be bought
    const l = { id: c.lid, zone: d.zone || "Padova province", total, rent: d.price || c.price, fees: d.fees, m2: c.m2, beds: c.beds, baths: c.baths, furnished: partial ? "partial" : "full",
      cat: /animali (sono )?ammessi|ammessi animali|accettiamo animali|animali benvenuti|pet friendly/i.test(all) ? "ok" : "ask",
      available: d.avail || "ask", contact: d.agency || "via site", phone: phoneOf(all), desc: all.slice(0, 1500), photos: d.photos, url: c.href,
      found: ymd, status: "new", source: "auto" };
    if (total > MAX) l.over = true;
    data.listings.push(l); have.add(l.id); fresh.push(l);
  }
  return `mioaffitto ${seen} seen, ${opened} opened`;
}

// Re-check the auto-found listings so rented/removed ones disappear
async function recheck() {
  let gone = 0;
  for (const l of data.listings.filter(l => l.status !== "gone" && /mioaffitto\.it/.test(l.url)).sort((a, b) => (BROKEN(b) + !b.photos?.length) - (BROKEN(a) + !a.photos?.length)).slice(0, 25)) {
    await sleep(1200);
    try {
      const d = await detail(l.url);
      if (!d) { l.status = "gone"; l.gone = ymd; gone++; }
      else {
        if (d.photos?.length) l.photos = d.photos;
        if (d.desc && d.desc.length > (l.desc || "").length) l.desc = d.desc.slice(0, 1500);
      }
      if (d && BROKEN(l)) {   // re-read text saved before the charset fix
        if (d.desc) l.desc = d.desc.slice(0, 700);
        if (d.avail) l.available = d.avail;
        if (d.zone) l.zone = d.zone;
        if (d.agency) l.contact = d.agency;
      }
    } catch {}
  }
  return gone ? gone + " removed" : "";
}

async function immobiliare() {
  const r = await fetch("https://www.immobiliare.it/affitto-case/padova-provincia/?arredato=on&criterio=dataModifica&ordine=desc&localiMinimo=3&localiMassimo=4&prezzoMassimo=" + MAX, { headers: UA });
  if (!r.ok) throw new Error(String(r.status));
  return "immobiliare ok";
}

for (const [name, fn] of [["mioaffitto", mioaffitto], ["recheck", recheck], ["immobiliare", immobiliare]]) {
  try { const s = await fn(); if (s) status.push(s); } catch (e) { status.push(name + " blocked"); }
}
for (const l of data.listings) score(l);
const hh = String(now.getHours()).padStart(2, "0"), mm = String(now.getMinutes()).padStart(2, "0");
data.checked = now.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " " + hh + ":" + mm;
data.summary = (fresh.length ? fresh.length + " new" : "nothing new") + " · " + status.join(", ");
fs.writeFileSync("listings.json", JSON.stringify(data, null, 2) + "\n");
if (fresh.length) {
  fs.writeFileSync("new.md", "New flats that match (open the page to message them in one tap):\nhttps://shgabnaz1377.github.io/casa-padova/\n\n" +
    fresh.map(l => `- **${l.zone}** · ${l.total} €${l.fees == null ? " + fees?" : ""} · ${l.m2 || "?"} m² · ${l.why.join(", ")}\n  ${l.url}`).join("\n") + "\n");
}
console.log(data.summary);
