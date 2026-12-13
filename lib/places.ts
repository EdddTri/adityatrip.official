import type { Place } from "./types.ts";
import { catalog } from "./catalog.ts";

const areas = {
  Bangalore: { lat: 12.974, lng: 77.596, area: "Central Bengaluru" },
  Mumbai: { lat: 18.927, lng: 72.831, area: "South Mumbai" },
};
type Element = {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};
type Lookup = { places: Place[]; source: "live" | "cached" | "guide" };
const cache = new Map<string, { expires: number; places: Place[] }>();
const clean = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const known = new Set(catalog.map((p) => clean(p.name)));

// Remote records provide names, categories and locations. Time and price
// allowances are deliberately conservative, never quoted as live facts.
export function normalizePlaces(
  elements: Element[],
  city: string,
  wider = false,
): Place[] {
  const area = areas[city as keyof typeof areas];
  if (!area) return [];
  const seen = new Set(known),
    result: Place[] = [];
  for (const e of elements) {
    const tags = e.tags || {},
      name = (tags["name:en"] || tags.name || "").trim();
    const point = e.center ?? e;
    const lat = point.lat,
      lng = point.lon;
    if (
      !name ||
      name.length > 80 ||
      /[<>\n\r]/.test(name) ||
      seen.has(clean(name)) ||
      !Number.isSafeInteger(e.id) ||
      !["node", "way", "relation"].includes(e.type)
    )
      continue;
    if (
      typeof lat !== "number" ||
      typeof lng !== "number" ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      (wider
        ? 111.32 *
            Math.hypot(
              lat - area.lat,
              (lng - area.lng) * Math.cos((area.lat * Math.PI) / 180),
            ) >
          5
        : Math.hypot(lat - area.lat, lng - area.lng) > 0.016)
    )
      continue;
    if (
      tags.access &&
      !["yes", "public", "customers", "permissive"].includes(tags.access)
    )
      continue;
    if (
      tags.opening_hours &&
      /Sa(?:turday)?\s+(?:off|closed)/i.test(tags.opening_hours)
    )
      continue;
    const kind = tags.amenity || tags.tourism || tags.shop;
    if (
      !["library", "cafe", "restaurant", "museum", "gallery", "books"].includes(
        kind,
      )
    )
      continue;
    const food = kind === "cafe" || kind === "restaurant";
    const books = kind === "books" || kind === "library";
    const vegan = ["only", "yes"].includes(tags["diet:vegan"]);
    const vegetarian =
      vegan || ["only", "yes"].includes(tags["diet:vegetarian"]);
    const description = food
      ? "Take a seated break at this mapped " +
        kind +
        ". Confirm the menu, ingredients and seating before ordering."
      : books
        ? "Browse a few titles and pick a chapter to read. Check visitor access first."
        : "Choose one display to explore at this " +
          kind +
          ". Confirm admission before travelling.";
    seen.add(clean(name));
    result.push({
      id: "osm-" + e.type + "-" + e.id,
      name,
      city,
      area: wider ? city + " · wider search" : area.area,
      kind: food ? "food" : "activity",
      interests: food ? ["food"] : books ? ["books"] : ["art"],
      description: description + " Hours and spending are planning estimates.",
      duration: food ? 45 : books ? 35 : 60,
      cost: kind === "restaurant" ? 600 : food ? 350 : books ? 100 : 400,
      energy: "low",
      crowd: "medium",
      indoor:
        tags.indoor === "yes" || (!food && tags.outdoor_seating !== "only"),
      vegetarian,
      vegan,
      walking: false,
      open: 660,
      close: food ? 1200 : 1020,
      lat,
      lng,
      source: "https://www.openstreetmap.org/" + e.type + "/" + e.id,
      dataKind: "osm",
    });
  }
  return result;
}

type Article = { title: string; lat: number; lon: number; pageid: number };
const headers = {
  "User-Agent":
    "SaturdaySorted/1.0 (+https://edddtri.github.io/adityatrip.official/)",
};
async function wiki(city: string, request: typeof fetch) {
  const area = areas[city as keyof typeof areas];
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.search = new URLSearchParams({
    action: "query",
    list: "geosearch",
    gscoord: area.lat + "|" + area.lng,
    gsradius: "1400",
    gslimit: "60",
    format: "json",
  }).toString();
  const r = await request(url, { headers, signal: AbortSignal.timeout(3500) });
  if (!r.ok) return [];
  const { query } = (await r.json()) as { query: { geosearch: Article[] } };
  const hits: Place[] = [];
  for (const row of query.geosearch) {
    if (
      !Number.isSafeInteger(row.pageid) ||
      typeof row.title !== "string" ||
      row.title.length > 90 ||
      !Number.isFinite(row.lat) ||
      !Number.isFinite(row.lon) ||
      Math.hypot(row.lat - area.lat, row.lon - area.lng) > 0.016
    )
      continue;
    const name = row.title.split(",")[0];
    const wikiUrl = "https://en.wikipedia.org/?curid=" + row.pageid;
    const existing = catalog.find(
      (o) =>
        o.city === city &&
        o.area === area.area &&
        clean(o.name) === clean(name),
    );
    if (existing) {
      hits.push({ ...existing, lat: row.lat, lng: row.lon, wikiUrl });
    } else if (/( Museum| Art Gallery|^Gallery G)$/.test(name)) {
      hits.push({
        id: "wiki-" + row.pageid,
        name,
        city,
        area: area.area,
        lat: row.lat,
        lng: row.lon,
        dataKind: "wiki",
        source: wikiUrl,
        kind: "activity",
        interests: ["art"],
        description:
          "Pick one exhibit to explore. Confirm Saturday admission and hours before leaving. The price is a planning allowance.",
        cost: 400,
        duration: 70,
        open: 660,
        close: 1020,
        energy: "low",
        walking: false,
        indoor: true,
        crowd: "medium",
        vegetarian: false,
        vegan: false,
      });
    }
  }
  return hits;
}

export async function nearby(
  city: string,
  request: typeof fetch = fetch,
  wider = false,
): Promise<Lookup> {
  const area = areas[city as keyof typeof areas];
  const empty: Lookup = { places: [], source: "guide" };
  if (!area) return empty;
  const key = wider ? city + "-vegan" : city;
  const saved = cache.get(key);
  if (request === fetch && saved && saved.expires > Date.now())
    return saved.places.length
      ? { places: saved.places, source: "cached" }
      : empty;
  const around =
    "(around:" +
    (wider ? 5000 : 1250) +
    "," +
    area.lat +
    "," +
    area.lng +
    ")[name]";
  const query = wider
    ? "[out:json][timeout:6];nwr" +
      around +
      '[amenity~"^(cafe|restaurant)$"]["diet:vegan"~"^(yes|only)$"];out center 80;'
    : "[out:json][timeout:6];(nwr" +
      around +
      '[amenity~"^(library|cafe|restaurant)$"];nwr' +
      around +
      '[tourism~"^(museum|gallery)$"];nwr' +
      around +
      "[shop=books];);out center 140;";
  const articles = wider
    ? Promise.resolve([] as Place[])
    : wiki(city, request).catch(() => []);
  let places: Place[] = [];
  try {
    const response = await request(
      "https://overpass-api.de/api/interpreter?data=" +
        encodeURIComponent(query),
      {
        signal: AbortSignal.timeout(3200),
        headers,
      },
    );
    if (response.ok)
      places = normalizePlaces(
        ((await response.json()) as { elements: Element[] }).elements,
        city,
        wider,
      );
  } catch {
    /* An unavailable map must never prevent a guided route. */
  }
  const wikiPlaces = await articles;
  places = [
    ...wikiPlaces,
    ...places.filter(
      (o) => !wikiPlaces.some((w) => clean(w.name) === clean(o.name)),
    ),
  ];
  if (request === fetch)
    cache.set(key, {
      expires: Date.now() + (places.length ? 1800000 : 60000),
      places,
    });
  return places.length ? { places, source: "live" } : empty;
}
