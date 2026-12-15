import CONFIG from "../config.json";

const TZ = CONFIG.timezone;

// ---------- helpers ----------
const json = (o, status = 200, extra = {}) =>
  new Response(JSON.stringify(o), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
  });

// Cache an upstream fetch for `ttl` seconds using the free Workers Cache API.
async function cached(key, ttl, producer) {
  const cache = caches.default;
  const req = new Request("https://cache.local/" + encodeURIComponent(key));
  const hit = await cache.match(req);
  if (hit) return hit.json();
  let val;
  try { val = await producer(); } catch (e) { return { __error: String(e) }; }
  await cache.put(req, new Response(JSON.stringify(val), { headers: { "cache-control": `max-age=${ttl}` } }));
  return val;
}

const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d); // YYYY-MM-DD in SGT
const sgtOffset = "+08:00";

// ---------- Google service account auth (no sign-in, no expiry) ----------
const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uStr = (s) => b64u(new TextEncoder().encode(s));

async function googleToken(env, scope) {
  const sa = JSON.parse(env.GOOGLE_SA_JSON);
  const now = Math.floor(Date.now() / 1000);
  const head = b64uStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64uStr(JSON.stringify({ iss: sa.client_email, scope, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + claim));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + claim + "." + b64u(sig) }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("google token: " + JSON.stringify(j));
  return j.access_token;
}

// ---------- calendar ----------
function classifyPlace(title) {
  const t = title.toLowerCase();
  for (const [place, words] of Object.entries(CONFIG.placeKeywords))
    if (words.some((w) => t.includes(w))) return place;
  return null;
}

async function loadCalendar(env, days = 42) {
  const token = await googleToken(env, "https://www.googleapis.com/auth/calendar.readonly");
  const start = new Date(ymd(new Date()) + "T00:00:00" + sgtOffset);
  const end = new Date(start.getTime() + days * 86400000);
  const events = [], places = [], errors = [];

  await Promise.all(CONFIG.calendars.map(async (cal) => {
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events`);
    url.search = new URLSearchParams({
      timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: "true", orderBy: "startTime",
      maxResults: "250", timeZone: TZ,
      fields: "items(id,summary,start,end,colorId,visibility,transparency,status)",
    });
    const r = await fetch(url, { headers: { authorization: "Bearer " + token } });
    if (!r.ok) { let why = ""; try { const j = await r.json(); why = (j.error && (j.error.message || j.error.status)) || ""; } catch {} errors.push({ calendar: cal.id, status: r.status, why: String(why).slice(0, 200) }); return; }
    const { items = [] } = await r.json();
    for (const it of items) {
      if (it.status === "cancelled") continue;
      const who = cal.owner || (cal.byColor && cal.byColor[it.colorId]) || cal.default || "family";
      const allDay = !!it.start.date;
      const s = it.start.dateTime || it.start.date + "T00:00:00" + sgtOffset;
      const e = it.end.dateTime || it.end.date + "T00:00:00" + sgtOffset;
      const hrs = (new Date(e) - new Date(s)) / 3600000;
      const title = it.visibility === "private" ? "Busy" : it.summary || "(no title)";
      const place = (allDay || hrs >= CONFIG.fullDayHours) ? classifyPlace(it.summary || "") : null;
      if (place) {
        // all-day end date is exclusive in Google's API
        const last = allDay ? ymd(new Date(new Date(e).getTime() - 86400000)) : ymd(new Date(e));
        places.push({ p: who, place, from: ymd(new Date(s)), to: last, label: title });
      } else if (!allDay || hrs < 24 * 30) {
        events.push({ id: it.id, p: who, t: title, s, e, allDay });
      }
    }
  }));
  return { events, places, errors };
}

// ---------- weather (Open-Meteo, no key) ----------
async function loadWeather() {
  const { lat, lng } = CONFIG.location;
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&timezone=${encodeURIComponent(TZ)}&forecast_days=7` +
    `&hourly=temperature_2m,precipitation_probability&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code`;
  const j = await (await fetch(u)).json();
  const today = ymd(new Date());
  const hourly = [];
  j.hourly.time.forEach((t, i) => {
    if (t.startsWith(today)) hourly.push([Math.round(j.hourly.temperature_2m[i]), j.hourly.precipitation_probability[i] ?? 0]);
  });
  const cond = (c) => c >= 95 ? "storm" : c >= 51 ? "rain" : c >= 45 ? "cloud" : c >= 2 ? "partly" : "sun";
  const daily = j.daily.time.map((d, i) => ({
    date: d, hi: Math.round(j.daily.temperature_2m_max[i]), lo: Math.round(j.daily.temperature_2m_min[i]),
    r: j.daily.precipitation_probability_max[i] ?? 0, c: cond(j.daily.weather_code[i]),
  }));
  return { hourly, daily };
}

// ---------- news (Google News RSS) ----------
const decode = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
async function loadNews() {
  const out = {};
  const UA = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", accept: "application/rss+xml, application/xml, text/xml, */*" };
  const parse = (x) => [...x.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 6).map((m) => {
    const raw = decode((m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
    const i = raw.lastIndexOf(" - ");
    const src = decode((m[1].match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || "");
    const pub = (m[1].match(/<pubDate>(.*?)<\/pubDate>/) || [])[1];
    const mins = pub ? Math.max(1, Math.round((Date.now() - new Date(pub)) / 60000)) : null;
    const ago = mins == null ? "" : mins < 60 ? mins + "m ago" : mins < 1440 ? Math.round(mins / 60) + "h ago" : Math.round(mins / 1440) + "d ago";
    return [i > 0 ? raw.slice(0, i) : raw, src || (i > 0 ? raw.slice(i + 3) : ""), ago];
  }).filter((r) => r[0]);
  const feeds = (q) => [
    `https://news.google.com/rss/search?q=${encodeURIComponent(q + " when:1d")}&hl=en-SG&gl=SG&ceid=SG:en`,
    `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setmkt=en-SG`,
  ];
  await Promise.all(Object.entries(CONFIG.topics).map(async ([name, q]) => {
    out[name] = [];
    for (const url of feeds(q)) {
      try {
        const r = await fetch(url, { headers: UA });
        if (!r.ok) continue;
        const items = parse(await r.text());
        if (items.length) { out[name] = items; break; }
      } catch {}
    }
  }));
  return out;
}

// ---------- stocks (Finnhub free tier; optional) ----------
async function loadStocks(env) {
  if (!env.FINNHUB_KEY) return [];
  const rows = await Promise.all(CONFIG.stocks.map(async (sym) => {
    try {
      const q = await (await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym)}&token=${env.FINNHUB_KEY}`)).json();
      return q && q.c ? [sym, q.c, q.dp ?? 0] : null;
    } catch { return null; }
  }));
  return rows.filter(Boolean);
}

// ---------- API ----------
async function dashboard(env) {
  const [cal, wx, news, stocks] = await Promise.all([
    cached("cal2", 60, () => loadCalendar(env)),
    cached("wx", 900, loadWeather),
    cached("news2", 900, loadNews),
    cached("stocks", 300, () => loadStocks(env)),
  ]);
  return {
    generatedAt: new Date().toISOString(),
    today: ymd(new Date()),
    location: CONFIG.location,
    people: CONFIG.people,
    calendar: cal, weather: wx, news, ticker: stocks,
  };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/dashboard") {
      if (env.DISPLAY_KEY && url.searchParams.get("k") !== env.DISPLAY_KEY) return json({ error: "unauthorised" }, 401);
      return json(await dashboard(env));
    }
    if (url.pathname === "/api/health") return json({ ok: true, time: new Date().toISOString() });
    return new Response("Not found", { status: 404 });
  },
};
