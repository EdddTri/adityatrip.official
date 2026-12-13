import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import {
  chooseSearch,
  semanticSearch,
  generateFinalPlan,
  type AIConfig,
  type Call,
} from "./openai.ts";
import { nearby } from "./places.ts";
import {
  basicIntent,
  mergeIntent,
  relevant,
  coversIntent,
  matches,
} from "./intent.ts";
import { askForChange } from "./clarify.ts";
import { PlannerTrace, type Monitoring } from "./observability.ts";
import { catalog, supportedCities } from "./catalog.ts";
import { classifyMood } from "./mood.ts";
import type {
  Clarification,
  Input,
  Place,
  Plan,
  Preferences,
  Proposal,
  Stop,
  StreamEvent,
} from "./types.ts";

export class InputError extends Error {}
type Emit = (event: StreamEvent) => void;
export function parseUserPreferences(raw: unknown): Preferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new InputError("Please send a preference object.");
  const input = raw as Record<string, unknown>;
  const stringField = (name: string, limit: number) => {
    if (
      typeof input[name] !== "string" ||
      !input[name].trim() ||
      input[name].length > limit
    )
      throw new InputError(
        `Please provide ${name.replaceAll("_", " ")} (up to ${limit} characters).`,
      );
    return (input[name] as string).trim();
  };
  const requestedCity = stringField("city", 80);
  const city = /^(bengaluru|bangalore)$/i.test(requestedCity)
    ? "Bangalore"
    : /^(mumbai|bombay)$/i.test(requestedCity)
      ? "Mumbai"
      : requestedCity;
  if (
    typeof input.budget !== "number" ||
    !Number.isInteger(input.budget) ||
    input.budget < 0 ||
    input.budget > 100000
  )
    throw new InputError(
      "What is your budget? Enter an amount from ₹0 to ₹100,000 for one person.",
    );
  const available_time = stringField("available_time", 50).toLowerCase();
  let minutes = 0;
  const timePattern =
    /^(?:(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h))?\s*(?:(\d+)\s*(?:minutes?|mins?|m))?$/;
  const timeMatch = available_time.match(timePattern);
  if (timeMatch && (timeMatch[1] || timeMatch[2]))
    minutes = Math.round(
      Number(timeMatch[1] || 0) * 60 + Number(timeMatch[2] || 0),
    );
  if (minutes < 30 || minutes > 720)
    throw new InputError(
      "How much time do you have? Use 30 minutes to 12 hours, for example “4 hours” or “1 hour 30 minutes”.",
    );
  const mood = stringField("mood", 300);
  const listField = (name: string, max: number): string[] => {
    if (
      !Array.isArray(input[name]) ||
      input[name].length > max ||
      input[name].some((x: unknown) => typeof x !== "string" || x.length > 120)
    )
      throw new InputError(
        `Please provide ${name} as a short list of text values.`,
      );
    return [
      ...new Set(
        (input[name] as string[])
          .map((x) => x.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
  };
  const interests = listField("interests", 12);
  if (!interests.length)
    throw new InputError(
      "What sounds enjoyable: food, music, walks, art, books, or nature? Choose at least one.",
    );
  const constraints = listField("constraints", 12);
  const start_time =
    input.start_time === undefined ? "11:00" : String(input.start_time);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start_time))
    throw new InputError("Choose a valid start time, such as 11:00.");
  const [hour, minute] = start_time.split(":").map(Number);
  const startMinutes = hour * 60 + minute;
  if (startMinutes + minutes > 1440)
    throw new InputError(
      "Please choose a start time and duration that finish before midnight on Saturday.",
    );
  const rules = {
    vegetarian: /^(strictly )?(vegetarian|veg|no meat)$/,
    vegan: /^vegan$/,
    quiet: /^(avoid (crowds|crowded places)|quiet|quiet places|no crowds)$/,
    indoors:
      /^(indoors|indoor only|indoors only|avoid (sun|rain)|no outdoor activities)$/,
    noWalking: /^(no walking|avoid walking|no long walks|limited walking)$/,
    alcoholFree: /^(no alcohol|alcohol[- ]free)$/,
  };
  const has = (rule: RegExp) => constraints.some((c) => rule.test(c));
  const pace = classifyMood(mood);
  const intent = basicIntent(interests, mood);
  const dietText = mood.replace(
    /\b(?:not|isn't|aren't|don't need to be)\s+(?:a\s+)?(?:vegan|vegetarian)\b/gi,
    "",
  );
  const vegan = has(rules.vegan) || /\bvegan\b/i.test(dietText);
  return {
    city,
    budget: input.budget,
    available_time,
    mood,
    ...intent,
    interests: [...new Set([...interests, ...intent.requiredInterests])],
    widerFoodSearch: input.widerFoodSearch === true,
    constraints,
    start_time,
    minutes,
    startMinutes,
    pace,
    lowEnergy: pace === "gentle",
    quiet: has(rules.quiet),
    vegetarian:
      has(rules.vegetarian) || vegan || /\bvegetarian\b/i.test(dietText),
    vegan,
    indoors: has(rules.indoors),
    noWalking: has(rules.noWalking),
    unsupportedConstraints: [
      ...constraints.filter(
        (c) => !Object.values(rules).some((rule) => rule.test(c)),
      ),
      ...(/\b(allerg(?:y|ies|ic)|anaphyla\w*)\b/i.test(mood)
        ? ["allergy requirements"]
        : []),
      ...(/\b(wheelchair|step[- ]free|accessible entrance)\b/i.test(mood)
        ? ["accessibility requirements"]
        : []),
    ],
  };
}

function compatible(place: Place, p: Preferences) {
  return (
    place.city === p.city &&
    place.cost <= p.budget &&
    (!p.indoors || place.indoor) &&
    (!p.noWalking || !place.walking) &&
    (!p.quiet || place.crowd !== "high") &&
    (!p.vegetarian || place.kind !== "food" || place.vegetarian) &&
    (!p.vegan || place.kind !== "food" || place.vegan) &&
    place.close >= p.startMinutes + place.duration
  );
}

export function getActivityOptions(
  p: Preferences,
  guide: Place[] = catalog,
): Place[] {
  return guide.filter(
    (place) => place.kind === "activity" && compatible(place, p),
  );
}
export function getFoodOptions(
  p: Preferences,
  guide: Place[] = catalog,
): Place[] {
  return guide.filter((place) => place.kind === "food" && compatible(place, p));
}

// A rough route estimate, explicitly not a live directions service.
export function estimateTravel(a: Place, b: Place, p: Preferences) {
  if (a.dataKind === "at-home" && b.dataKind === "at-home")
    return { minutes: 0, cost: 0 };
  const radians = Math.PI / 180;
  const dLat = (b.lat - a.lat) * radians,
    dLng = (b.lng - a.lng) * radians;
  const value =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * radians) *
      Math.cos(b.lat * radians) *
      Math.sin(dLng / 2) ** 2;
  const km = 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(value))) * 1.4;
  if (km <= 0.8 && !p.noWalking)
    return { minutes: Math.max(10, Math.ceil((km / 3.5) * 60)), cost: 0 };
  return {
    minutes: Math.max(15, Math.ceil((km / 12) * 60 + 8)),
    cost: Math.max(80, Math.ceil((45 + km * 22) / 10) * 10),
  };
}

export function schedulePlan(
  proposal: Proposal,
  options: Place[],
  p: Preferences,
): Stop[] {
  let clock = p.startMinutes;
  return proposal.stops.map((selection, index) => {
    const place = options.find((option) => option.id === selection.id);
    if (!place)
      throw new Error("A proposed venue was not in the retrieved catalog.");
    const previous = index
      ? options.find((option) => option.id === proposal.stops[index - 1].id)
      : undefined;
    const travel = previous
      ? estimateTravel(previous, place, p)
      : { minutes: 0, cost: 0 };
    clock += travel.minutes;
    const start = Math.max(clock, place.open);
    clock = start + place.duration;
    return {
      ...place,
      why: selection.why,
      start,
      end: clock,
      travelMinutes: travel.minutes,
      travelCost: travel.cost,
    };
  });
}

export function estimateCost(stops: Stop[], p: Preferences): Plan["cost"] {
  const activities = stops
    .filter((s) => s.kind === "activity")
    .reduce((sum, s) => sum + s.cost, 0);
  const food = stops
    .filter((s) => s.kind === "food")
    .reduce((sum, s) => sum + s.cost, 0);
  const travel = stops.reduce((sum, s) => sum + s.travelCost, 0);
  const contingency = Math.ceil((activities + food + travel) * 0.15);
  const total = activities + food + travel + contingency;
  return {
    activities,
    food,
    travel,
    contingency,
    total,
    remaining: p.budget - total,
  };
}

export function validatePlan(
  stops: Stop[],
  p: Preferences,
  partial = false,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const cost = estimateCost(stops, p);
  const buffer = Math.min(15, Math.floor(p.minutes * 0.1));
  const totalTime = stops.length
    ? stops[stops.length - 1].end - p.startMinutes + buffer
    : 0;
  if (!stops.length) issues.push("The plan contains no stops.");
  if (stops.length > 4 || (p.lowEnergy && stops.length > 3))
    issues.push("Too many stops for the selected pace.");
  if (new Set(stops.map((s) => s.id)).size !== stops.length)
    issues.push("The same stop appears more than once.");
  if (stops.filter((s) => s.kind === "food").length > 1)
    issues.push("Choose only one meal or café stop.");
  if (
    stops.some(
      (s, i) =>
        s.start - (i ? stops[i - 1].end : p.startMinutes) - s.travelMinutes >
        15,
    )
  )
    issues.push("Choose a place that opens closer to the requested time.");
  if (new Set(stops.map((s) => s.area)).size > 1)
    issues.push("The route crosses planning areas.");
  if (cost.total > p.budget)
    issues.push(`Estimated total ₹${cost.total} exceeds the budget.`);
  if (totalTime > p.minutes)
    issues.push(
      `The route needs ${totalTime} minutes including travel, waits, and buffer.`,
    );
  for (const stop of stops) {
    if (!compatible(stop, p))
      issues.push(`${stop.name} does not match a supported constraint.`);
    if (
      stop.start < stop.open ||
      stop.end > stop.close ||
      (stop.lastEntry !== undefined && stop.start > stop.lastEntry)
    )
      issues.push(`${stop.name} is outside its catalog visiting window.`);
  }
  if (
    !partial &&
    stops.some((s) => s.dataKind !== "at-home") &&
    !coversIntent(stops, p)
  )
    issues.push(
      "Include all required interests and at least one requested activity.",
    );
  return { valid: issues.length === 0, issues };
}

function fitExplanation(place: Place, p: Preferences) {
  const matched = place.interests.filter((i) => p.interests.includes(i));
  const parts = [
    place.kind === "food"
      ? `A ${p.vegan ? "vegan " : p.vegetarian ? "vegetarian " : ""}food break at ${place.name} gives you time to recharge with about ₹${place.cost} set aside. Confirm the menu before ordering.`
      : place.walking
        ? p.lowEnergy
          ? `A short walk at ${place.name} lets you turn back as soon as you feel tired.`
          : `A self-guided walk at ${place.name} gives you room to explore at your own speed.`
        : `You have ${place.duration} minutes to explore ${matched.join(" and ") || "something different"} without a fixed tour schedule.`,
  ];
  if (place.id === "blr-cubbon" && matched.includes("music"))
    parts.push("Bring headphones for a quiet listening break on a bench.");
  if (p.quiet && place.crowd === "low")
    parts.push("This option is rated quieter in the guide.");
  return parts.join(" ");
}

type Route = { ids: string[]; score: number; total: number; minutes: number };
type Ranking = {
  routes: Route[];
  count: number;
  weights: Record<string, number>;
};
export function rankRoutes(
  options: Place[],
  p: Preferences,
  similarity: Record<string, number>,
): Ranking {
  // Small catalog: enumerate valid ordered routes, compare different stop sets.
  const candidates = new Map<string, Route>();
  const weights = {
    interests: 42,
    meaning: Object.keys(similarity).length ? 18 : 0,
    pace: p.lowEnergy ? 20 : 12,
    cost: p.budget <= 500 ? 16 : 5,
    travel: p.lowEnergy ? 15 : 8,
    quiet: p.quiet ? 12 : 3,
    evidence: 7,
  };
  const scale = Object.values(weights).reduce((a, b) => a + b, 0);
  let count = 0;
  const visit = (chosen: Place[]) => {
    if (chosen.length) {
      const proposal = {
        title: "",
        summary: "",
        stops: chosen.map((o) => ({ id: o.id, why: "" })),
      };
      const stops = schedulePlan(proposal, options, p);
      if (!validatePlan(stops, p, true).valid) return;
      // A partial route may satisfy a second must-have after another stop.
      if (coversIntent(stops, p)) {
        count++;
        const total = estimateCost(stops, p).total;
        const n = stops.length;
        const avg = (f: (s: Stop) => number) =>
          stops.reduce((sum, s) => sum + f(s), 0) / n;
        const coverage =
          p.interests.filter((i) =>
            chosen.some((s) => s.interests.some((t) => t === i)),
          ).length / p.interests.length;
        const transfers = stops.reduce((sum, s) => sum + s.travelMinutes, 0);
        const target = Math.min(
          p.lowEnergy ? 2 : p.pace === "active" ? 4 : 3,
          Math.max(1, Math.floor(p.minutes / 55)),
        );
        const factors = {
          interests:
            coverage * 0.85 +
            avg((o) => +o.interests.some((i) => p.interests.includes(i))) *
              0.15,
          meaning: avg((o) => similarity[o.id] ?? 0),
          pace: Math.max(0, 1 - Math.abs(n - target) / target),
          cost: p.budget ? 1 - total / p.budget : 1,
          travel: 1 - transfers / p.minutes,
          quiet: avg((o) =>
            o.crowd === "low" ? 1 : o.crowd === "high" ? 0 : 0.5,
          ),
          evidence: avg((o) => (o.dataKind === "illustrative" ? 0 : 1)),
        };
        const score =
          Math.round(
            (1000 *
              (Object.keys(weights) as (keyof typeof weights)[]).reduce(
                (s, k) => s + weights[k] * factors[k],
                0,
              )) /
              scale,
          ) / 10;
        const ids = stops.map((s) => s.id),
          key = [...ids].sort().join(",");
        const minutes =
          stops[n - 1].end -
          p.startMinutes +
          Math.min(15, Math.floor(p.minutes * 0.1));
        const prior = candidates.get(key);
        if (
          !prior ||
          score > prior.score ||
          (score === prior.score && minutes < prior.minutes)
        )
          candidates.set(key, { ids, score, total, minutes });
      }
    }
    if (chosen.length >= (p.lowEnergy ? 3 : 4)) return;
    for (const o of options) {
      if (!relevant(o, p)) continue;
      if (
        chosen.some((s) => s.id === o.id) ||
        (chosen.length && chosen[0].area !== o.area)
      )
        continue;
      if (o.kind === "food" && chosen.some((s) => s.kind === "food")) continue;
      visit([...chosen, o]);
    }
  };
  visit([]);
  const ranked = [...candidates.values()].sort(
    (a, b) => b.score - a.score || a.minutes - b.minutes,
  );
  const routes = ranked
    .filter((r) => r.score >= ranked[0].score - 12)
    .slice(0, 5);
  return { routes, count, weights };
}

function localProposal(
  p: Preferences,
  options: Place[],
  route: Route,
): Proposal {
  return {
    title: p.lowEnergy
      ? "A little adventure, at your pace"
      : "Your Saturday, thoughtfully sorted",
    summary:
      "Nearby stops with time to pause and spending kept within your limit.",
    stops: route.ids.map((id) => ({
      id,
      why: fitExplanation(
        options.find((o) => o.id === id)!,
        p,
      ),
    })),
  };
}
export function createFallbackPlan(p: Preferences): {
  proposal: Proposal;
  options: Place[];
} {
  const duration = Math.min(40, Math.max(15, p.minutes - 5));
  const base = {
    city: p.city,
    area: "At home",
    kind: "activity",
    cost: 0,
    energy: "low",
    crowd: "low",
    indoor: true,
    vegetarian: false,
    vegan: false,
    walking: false,
    open: 0,
    close: 1440,
    lat: 0,
    lng: 0,
    dataKind: "at-home",
  } as const;
  const interests = p.interests;
  const options: Place[] = [
    {
      ...base,
      id: "home-reset",
      name: interests.includes("music")
        ? "Your own listening session"
        : interests.includes("books")
          ? "A chapter and a quiet corner"
          : "A small creative reset",
      interests: [
        interests.includes("music")
          ? "music"
          : interests.includes("books")
            ? "books"
            : "art",
      ],
      duration,
      description: interests.includes("music")
        ? "Pick an album you already have access to, settle into a comfortable seat, and listen without multitasking."
        : interests.includes("books")
          ? "Choose a book you already own and give yourself an uninterrupted reading break."
          : "Use paper you already have to sketch something nearby, or write a short list of things you want to try.",
    },
  ];
  if (
    !p.unsupportedConstraints.length &&
    !p.liveMusic &&
    (p.primaryIntent === "food" || p.requiredInterests.includes("food"))
  ) {
    Object.assign(options[0], {
      id: "home-food",
      name: "A pantry break at home",
      interests: ["food"],
      description:
        "Use ingredients you already have for a simple " +
        (p.vegan ? "vegan " : p.vegetarian ? "vegetarian " : "") +
        "snack. Check that everything fits your own dietary needs. No purchase is assumed.",
    });
  }
  return {
    options,
    proposal: {
      title: "A smaller Saturday still counts",
      summary:
        "A no-purchase, at-home alternative. No local venue or availability is implied.",
      stops: options.map((o) => ({
        id: o.id,
        why: "This keeps the spending at zero and the pace flexible, using things you already have.",
      })),
    },
  };
}

const State = Annotation.Root({
  request: Annotation<unknown>(),
  prefs: Annotation<Preferences>(),
  call: Annotation<Call | null>(),
  osm: Annotation<number>(),
  wikimedia: Annotation<number>(),
  places: Annotation<Place[]>(),
  source: Annotation<"guide" | "cached" | "live">(),
  scores: Annotation<Record<string, number>>(),
  ranking: Annotation<Ranking>(),
  draft: Annotation<Proposal | null>(),
  issues: Annotation<string[]>(),
  attempts: Annotation<number>(),
  mode: Annotation<"basic" | "ai">(),
  fallback: Annotation<boolean>(),
  clarification: Annotation<Clarification>(),
  warnings: Annotation<string[]>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
  result: Annotation<Plan>(),
});
type StateData = typeof State.State;
export async function runPlanner(
  raw: unknown,
  config: AIConfig & { monitoring?: Monitoring },
  emit: Emit,
): Promise<Plan> {
  const log = new PlannerTrace(config.monitoring);
  const trace = (
    tool: string,
    label: string,
    status: "running" | "done" | "warning",
    detail: string,
  ) =>
    emit({
      type: "trace",
      data: {
        tool,
        label,
        status,
        detail,
        elapsedMs: Date.now() - log.started,
      },
    });
  // Config and event callbacks stay outside graph state, scoped to this request.
  const graph = new StateGraph(State)
    .addNode("parse", async ({ request }: StateData) => {
      const prefs = await log.step(
        "parse",
        () => parseUserPreferences(request),
        (p) => ({ unsupported: p.unsupportedConstraints.length }),
      );
      trace(
        "parseUserPreferences",
        "Preferences understood",
        "done",
        prefs.city +
          " · ₹" +
          prefs.budget +
          " · " +
          prefs.minutes +
          " minutes.",
      );
      return {
        prefs,
        attempts: 0,
        issues: [],
        mode: "basic" as const,
        fallback: false,
        source: "guide" as const,
        call: null,
      };
    })
    .addNode("intent", async ({ prefs: p }: StateData) => {
      if (config.apiKey) {
        trace(
          "chooseSearch",
          "Interpreting your mood",
          "running",
          "Choosing a search for your interests.",
        );
        try {
          const call = await log.step(
            "chooseSearch",
            () => chooseSearch(p, config),
            (c) => ({ tool: c.name, pace: c.intent.pace }),
          );
          trace(
            "chooseSearch",
            "Search selected",
            "done",
            call.name + " · " + call.intent.pace + " pace.",
          );
          return {
            call,
            prefs: mergeIntent(p, call.intent),
          };
        } catch {
          trace(
            "chooseSearch",
            "Using local search",
            "warning",
            "OpenAI did not return a usable tool call.",
          );
        }
      }
      trace(
        "classifyMood",
        "Local mood estimate",
        "done",
        "Using a " + p.pace + " pace.",
      );
      return {
        call: null,
        warnings: [
          config.apiKey
            ? "The AI service was unavailable. Local search checked your options."
            : "The local mood classifier and route search made this plan.",
        ],
      };
    })
    .addNode("retrieve", async ({ prefs: p, call }: StateData) => {
      const scope =
        call?.name ??
        (p.interests.length === 1 && p.interests.includes("food")
          ? "search_meals"
          : p.interests.includes("food")
            ? "search_outing"
            : "search_activities");
      const wider = !!(
        p.widerFoodSearch &&
        p.vegan &&
        p.requiredInterests.includes("food")
      );
      trace(
        "checkIntent",
        "Priorities identified",
        "done",
        p.liveMusic
          ? "Live performance required."
          : p.requiredInterests.length
            ? "Required interests · " + p.requiredInterests.join(", ")
            : "Match at least one of " + p.interests.join(", ") + ".",
      );
      const data = await log.step(
        scope,
        async () => {
          if (!config.live) return { places: [], source: "guide" as const };
          trace(
            "nearby",
            "Looking up nearby places",
            "running",
            wider
              ? "Checking vegan meal tags within 5 km of the city search point."
              : "Checking public map and geographic records.",
          );
          return nearby(p.city, config.mapFetcher, wider);
        },
        (r) => ({ records: r.places.length, source: r.source }),
      );
      if (config.live) {
        const osm = data.places.filter((o) => o.dataKind === "osm").length;
        trace(
          "nearby",
          data.source === "guide"
            ? "Using the city guide"
            : "Nearby records found",
          data.source === "guide" ? "warning" : "done",
          data.source === "guide"
            ? "No usable live records. Using saved places."
            : (data.source === "cached"
                ? "Cached for up to 30 minutes. "
                : "Fresh lookup. ") +
                osm +
                " OpenStreetMap · " +
                (data.places.length - osm) +
                " Wikimedia records.",
        );
      }
      const guide = [
        ...new Map([...catalog, ...data.places].map((o) => [o.id, o])).values(),
      ];
      const activities = getActivityOptions(p, guide),
        foods = getFoodOptions(p, guide);
      trace(
        "getActivityOptions",
        "Activity filters applied",
        "done",
        activities.length + " eligible activities.",
      );
      trace(
        "getFoodOptions",
        "Meal filters applied",
        "done",
        foods.length + " eligible food options.",
      );
      const choices =
        scope === "search_meals"
          ? foods
          : scope === "search_activities"
            ? activities
            : [...activities, ...foods];
      const places = choices.filter((o) => relevant(o, p)).slice(0, 40);
      trace(
        scope,
        "Search completed",
        "done",
        places.length + " options returned for comparison.",
      );
      const osm = data.places.filter((o) => o.dataKind === "osm").length;
      return {
        places,
        source: data.source,
        osm,
        wikimedia: data.places.length - osm,
      };
    })
    .addNode("embed", async ({ call, places }: StateData) => {
      if (!call) return { scores: {} };
      try {
        const scores = await log.step(
          "semanticSearch",
          () => semanticSearch(call.intent.query, places, config),
          (s) => ({ vectors: Object.keys(s).length }),
        );
        trace(
          "semanticSearch",
          "Compared the meaning of your request",
          "done",
          "Matched your mood and interests against " +
            places.length +
            " place descriptions.",
        );
        return { scores };
      } catch {
        trace(
          "semanticSearch",
          "Using interest tags",
          "warning",
          "Embeddings unavailable. Scoring routes with the other criteria.",
        );
        return { scores: {} };
      }
    })
    .addNode("rank", async ({ places, prefs: p, scores }: StateData) => {
      // Retain the curated guide and shortlist live discoveries to bound combinatorics.
      const guide = places.filter(
        (o) => o.dataKind !== "osm" && o.dataKind !== "wiki",
      );
      const extra = places
        .filter((o) => o.dataKind === "osm" || o.dataKind === "wiki")
        .sort((a, b) => (scores[b.id] ?? 0) - (scores[a.id] ?? 0));
      const options = [
        ...guide,
        ...extra.filter((o) => o.kind === "activity").slice(0, 3),
        ...extra.filter((o) => o.kind === "food").slice(0, 3),
      ];
      const ranking = await log.step(
        "rankRoutes",
        () => rankRoutes(options, p, scores),
        (r) => ({
          valid: r.count,
          shortlist: r.routes.length,
          weights: r.weights,
        }),
      );
      trace(
        "rankRoutes",
        "Compared feasible routes",
        "done",
        ranking.count +
          " valid sequences · " +
          ranking.routes.length +
          " shortlisted. Scored interests, pace, transfers, cost, crowds and source quality.",
      );
      return { ranking, places: options };
    })
    .addNode(
      "compose",
      async ({ prefs, places, call, ranking, attempts, issues }: StateData) => {
        const label = attempts ? "repairPlan" : "generateFinalPlan";
        trace(
          label,
          attempts ? "Revising the route" : "Choosing your itinerary",
          "running",
          attempts
            ? issues.join(" ")
            : "Comparing shortlisted routes and writing reasons.",
        );
        const options = places.filter((o) =>
          ranking.routes.some((r) => r.ids.includes(o.id)),
        );
        try {
          const draft = await log.step(
            "compose",
            () =>
              generateFinalPlan(
                prefs,
                options,
                config,
                call!,
                ranking.routes,
                issues,
              ),
            (d) => ({ attempt: attempts + 1, stops: d.stops.length }),
          );
          trace(
            label,
            "Proposal received",
            "done",
            "Checking the selected route against your limits.",
          );
          return { draft, attempts: attempts + 1 };
        } catch {
          trace(
            label,
            "Switching to local search",
            "warning",
            "The language model did not return a usable proposal.",
          );
          return {
            draft: null,
            warnings: [
              "The AI service did not return a usable plan. The best local route was selected.",
            ],
          };
        }
      },
    )
    .addNode(
      "validate",
      async ({ draft, places, prefs, ranking }: StateData) => {
        const issues = await log.step(
          "validate",
          () => {
            if (
              !draft ||
              draft.stops.some((s) => !places.some((o) => o.id === s.id))
            )
              return ["Choose only retrieved IDs."];
            const selected = schedulePlan(draft, places, prefs);
            const check = validatePlan(selected, prefs);
            const prose = [
              draft.title,
              draft.summary,
              ...draft.stops.map((s) => s.why),
            ].join(" ");
            if (
              !selected.some((s) => s.kind === "food") &&
              /(?:^|[^\p{L}])(?:meals?|caf[eé]s?|snacks?|lunch|dinner|breakfast|brunch|coffee|restaurants?)(?!\p{L})/iu.test(
                prose,
              )
            )
              check.issues.push(
                "Remove meal and café references from a route without a food stop.",
              );
            if (
              !ranking.routes.some(
                (r) =>
                  r.ids.join(",") === draft.stops.map((s) => s.id).join(","),
              )
            )
              check.issues.push(
                "Use one shortlisted route in its exact order.",
              );
            return check.issues;
          },
          (i) => ({ issues: i.length }),
        );
        trace(
          "validatePlan",
          "Checked proposed route",
          issues.length ? "warning" : "done",
          issues.join(" ") ||
            "Itinerary fits the shortlist, schedule and budget.",
        );
        return {
          issues,
          mode: issues.length ? ("basic" as const) : ("ai" as const),
        };
      },
    )
    .addNode("local", async ({ prefs, places, ranking, issues }: StateData) => {
      const draft = await log.step(
        "local",
        () => localProposal(prefs, places, ranking.routes[0]),
        (d) => ({ stops: d.stops.length }),
      );
      trace(
        "localProposal",
        "Local route selected",
        "done",
        "Used the highest scoring feasible route.",
      );
      return {
        draft,
        mode: "basic" as const,
        warnings: issues.length
          ? [
              "The AI proposal failed validation. Local scoring selected a checked route.",
            ]
          : [],
      };
    })
    .addNode("clarify", async ({ prefs, places }: StateData) => {
      const clarification = await log.step(
        "clarify",
        () => askForChange(prefs, places ?? [], !!config.live),
        (q) => ({ field: q.edit, action: !!q.action }),
      );
      trace("clarify", "A choice is needed", "warning", clarification.reason);
      return { clarification };
    })
    .addNode("alternative", async ({ prefs: p, clarification }: StateData) => {
      const reason =
        clarification?.reason ??
        (!supportedCities.includes(p.city)
          ? "We do not have a place catalog for " +
            p.city +
            ". This is a generic at-home alternative."
          : p.unsupportedConstraints.length
            ? "We cannot verify these constraints: " +
              p.unsupportedConstraints.join(", ") +
              ". Please check whether this alternative is suitable."
            : "No available route fit the limits. Here is a no-purchase alternative.");
      const alt = await log.step(
        "createFallbackPlan",
        () => createFallbackPlan(p),
        () => ({ fallback: true }),
      );
      trace("createFallbackPlan", "A simpler alternative", "warning", reason);
      return {
        fallback: true,
        draft: alt.proposal,
        places: alt.options,
        warnings: [reason],
        mode: "basic" as const,
      };
    })
    .addNode("finish", async (s: StateData) => {
      const result = await log.step(
        "finish",
        () => finishPlan(s, trace),
        (plan) => ({ mode: plan.mode, stops: plan.stops.length }),
      );
      return { result };
    })
    .addEdge(START, "parse")
    .addConditionalEdges("parse", (s) =>
      !supportedCities.includes(s.prefs.city) ||
      s.prefs.unsupportedConstraints.length
        ? "alternative"
        : "intent",
    )
    .addConditionalEdges("intent", (s) =>
      s.prefs.liveMusic ? "clarify" : "retrieve",
    )
    .addConditionalEdges("retrieve", (s) =>
      s.places.length ? "embed" : "clarify",
    )
    .addEdge("embed", "rank")
    .addConditionalEdges("rank", (s) =>
      !s.ranking.routes.length ? "clarify" : s.call ? "compose" : "local",
    )
    .addConditionalEdges("compose", (s) => (s.draft ? "validate" : "local"))
    .addConditionalEdges("validate", (s) =>
      !s.issues.length ? "finish" : s.attempts < 2 ? "compose" : "local",
    )
    .addEdge("clarify", "alternative")
    .addEdge("alternative", "finish")
    .addEdge("local", "finish")
    .addEdge("finish", END)
    .compile();
  let plan: Plan | undefined;
  try {
    const state = await graph.invoke(
      { request: raw },
      { recursionLimit: 18, runName: "Saturday planner" },
    );
    plan = state.result;
    emit({ type: "result", data: plan });
    return plan;
  } finally {
    await log.finish(config.monitoring, plan);
  }
}
function finishPlan(
  s: StateData,
  trace: (
    tool: string,
    label: string,
    status: "running" | "done" | "warning",
    detail: string,
  ) => void,
): Plan {
  const { prefs: p, places: options, mode, fallback } = s;
  const warnings = [...s.warnings],
    tradeoffs: string[] = [];
  const proposal = s.draft!;
  const stops = schedulePlan(proposal, options, p);
  const cost = estimateCost(stops, p);
  trace(
    "estimateCost",
    "Spending added up",
    "done",
    `₹${cost.total} including ₹${cost.travel} between stops and ₹${cost.contingency} contingency.`,
  );
  const finalCheck = validatePlan(stops, p);
  if (!finalCheck.valid)
    throw new Error(
      "A valid plan could not be constructed. Please adjust your time or preferences.",
    );
  trace(
    "validatePlan",
    fallback ? "Home alternative checked" : "Final checks passed",
    "done",
    fallback
      ? "Checked the time and cost of the optional home idea."
      : "Recalculated time and spending and checked required interests.",
  );
  const bufferMinutes = Math.min(15, Math.floor(p.minutes * 0.1));
  const duration = stops[stops.length - 1].end - p.startMinutes + bufferMinutes;
  const covered = new Set<string>(stops.flatMap((s) => s.interests));
  const missing = p.interests.filter((i) => !covered.has(i));
  if (missing.length && !fallback)
    tradeoffs.push(
      `This plan leaves out ${missing.join(", ")} to stay within the available options, time, and budget.`,
    );
  if (p.lowEnergy && !fallback)
    tradeoffs.push(
      "Fewer stops and a gentle pace leave room to pause. You do not need to fill every available minute.",
    );
  if (
    p.interests.includes("music") &&
    stops.some((s) => s.id === "blr-cubbon") &&
    !stops.some((s) => s.id === "blr-ime")
  )
    tradeoffs.push(
      "Take a playlist for a listening break in the park. The music museum is across town in JP Nagar, so this keeps travel short.",
    );
  if (p.quiet && !fallback)
    warnings.push(
      "Crowd levels are editorial estimates, not live measurements. Choose another spot if the area feels busy.",
    );
  if (!fallback) {
    warnings.push(
      "The route starts at the first stop. Travel from home and back is not included because your starting address is unknown.",
    );
    warnings.push(
      "Prices, routes, and visiting windows are planning estimates. Check venue details and weather before leaving.",
    );
    if (stops.some((s) => s.dataKind === "illustrative"))
      warnings.push(
        "Meal stops marked “Illustrative” are budget allowances in an area, not verified restaurant bookings.",
      );
  }
  if (stops.some((o) => o.dataKind === "osm" || o.dataKind === "wiki"))
    warnings.push(
      "Map records supply locations. Confirm opening hours, access and costs directly before going.",
    );
  const plan: Plan = {
    ...proposal,
    clarification: s.clarification,
    retrieval: {
      source: s.source,
      osm: s.osm ?? 0,
      wikimedia: s.wikimedia ?? 0,
      count: (s.osm ?? 0) + (s.wikimedia ?? 0),
      semantic: !!s.scores && Object.keys(s.scores).length > 0,
      routes: s.ranking?.count ?? 0,
    },
    mode,
    fallback,
    preferences: p,
    stops,
    cost,
    duration,
    bufferMinutes,
    spareMinutes: p.minutes - duration,
    warnings: [...new Set(warnings)],
    tradeoffs,
    checks: [
      ...(!fallback
        ? [
            {
              label: "Matches your request",
              detail:
                "Included " +
                p.interests
                  .filter((i) => stops.some((s) => matches(s, i)))
                  .join(", ") +
                ". All required interests are covered.",
            },
          ]
        : []),
      {
        label: "Within estimated budget",
        detail: `₹${cost.total} of ₹${p.budget}, including 15% contingency on planned spending.`,
      },
      {
        label: "Within available time",
        detail: `${duration} of ${p.minutes} minutes, including waits, travel between stops, and a ${bufferMinutes}-minute buffer.`,
      },
      {
        label: fallback ? "Alternative clearly labeled" : "One planning area",
        detail: fallback
          ? "No local availability or venue is implied."
          : `All stops stay around ${stops[0].area}.`,
      },
      {
        label: "Constraints reviewed",
        detail: p.unsupportedConstraints.length
          ? "Unverifiable constraints are called out above; suitability is not guaranteed."
          : "Supported dietary, walking, indoor, and crowd filters applied. See the estimates and limitations.",
      },
    ],
  };

  return plan;
}
