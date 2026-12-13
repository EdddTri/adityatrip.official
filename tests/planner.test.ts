import test from "node:test";
import assert from "node:assert/strict";
import {
  parseUserPreferences,
  runPlanner,
  schedulePlan,
  validatePlan,
  estimateCost,
  estimateTravel,
} from "../lib/planner.ts";
import { catalog } from "../lib/catalog.ts";
import { classifyMood } from "../lib/mood.ts";
import type { Input, Proposal, StreamEvent } from "../lib/types.ts";

const example: Input = {
  city: "Bangalore",
  budget: 2000,
  available_time: "4 hours",
  mood: "tired but wants to do something fun",
  interests: ["food", "music", "walks"],
  constraints: ["vegetarian", "avoid crowded places"],
};

test("local mood model adjusts pace and handles unfamiliar words conservatively", () => {
  assert.equal(classifyMood(example.mood), "gentle");
  assert.equal(classifyMood("drained after work"), "gentle");
  assert.equal(classifyMood("feeling adventurous"), "active");
  assert.equal(classifyMood("not tired"), "active");
  assert.equal(classifyMood("xyzzy"), "flexible");
});

test("local planning uses pace to change the route without changing the budget", async () => {
  const inputs = {
    ...example,
    interests: ["art", "walks", "food", "books"],
    available_time: "6 hours",
  };
  const slow = await runPlanner(inputs, {}, () => {});
  const active = await runPlanner(
    { ...inputs, mood: "feeling energetic" },
    {},
    () => {},
  );
  assert.ok(slow.stops.length <= 3);
  assert.ok(active.stops.length > slow.stops.length);
});
const modelResponse = (proposal: Proposal) =>
  new Response(
    JSON.stringify({
      output: [
        {
          content: [
            {
              type: "output_text",
              text: JSON.stringify({
                title: proposal.title,
                summary: proposal.summary,
                route: proposal.stops.map((s) => s.id).join("|"),
                reasons: proposal.stops.map((s) => s.why),
              }),
            },
          ],
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

test("assignment example produces real catalog stops, reasons, and affordable totals", async () => {
  const events: StreamEvent[] = [];
  const plan = await runPlanner(example, {}, (event) => events.push(event));
  assert.equal(plan.fallback, false);
  assert.ok(plan.stops.some((s) => s.kind === "food"));
  assert.ok(plan.stops.some((s) => s.kind === "activity"));
  assert.ok(
    plan.stops.every(
      (s) => catalog.some((c) => c.id === s.id) && s.why.length > 10,
    ),
  );
  assert.ok(plan.cost.total <= 2000);
  assert.ok(plan.duration <= 240);
  assert.equal(
    plan.cost.total,
    plan.cost.activities +
      plan.cost.food +
      plan.cost.travel +
      plan.cost.contingency,
  );
  assert.equal(plan.cost.remaining, 2000 - plan.cost.total);
  assert.ok(events.filter((e) => e.type === "trace").length >= 6);
  assert.equal(events.at(-1)?.type, "result");
});

test("Bengaluru alias and mixed duration units normalize correctly", () => {
  const p = parseUserPreferences({
    ...example,
    city: " Bengaluru ",
    available_time: "1 hour 30 minutes",
  });
  assert.equal(p.city, "Bangalore");
  assert.equal(p.minutes, 90);
  assert.equal(p.lowEnergy, true);
});

test("invalid budgets, ambiguous time, missing interests, and overnight plans ask for correction", () => {
  for (const change of [
    { budget: -1 },
    { budget: NaN },
    { budget: "2000" },
    { available_time: "all day" },
    { available_time: "4 hours tomorrow" },
    { interests: [] },
    { start_time: "22:30" },
  ]) {
    assert.throws(() => parseUserPreferences({ ...example, ...change }));
  }
});

test("₹0 and one hour gives a free realistic stop without paid travel", async () => {
  const p = await runPlanner(
    {
      ...example,
      budget: 0,
      available_time: "1 hour",
      start_time: "09:00",
      interests: ["walks"],
      constraints: [],
    },
    {},
    () => {},
  );
  assert.equal(p.cost.total, 0);
  assert.ok(p.duration <= 60);
  assert.equal(p.fallback, false);
});

test("unsupported city produces a labeled fallback instead of fabricated local venues", async () => {
  const p = await runPlanner({ ...example, city: "Atlantis" }, {}, () => {});
  assert.equal(p.fallback, true);
  assert.equal(p.mode, "basic");
  assert.equal(p.cost.total, 0);
  assert.ok(p.stops.every((s) => s.dataKind === "at-home" && !s.source));
  assert.ok(p.warnings.some((w) => w.includes("Atlantis")));
});

test("unverifiable accessibility or allergy requirements are never silently ignored", async () => {
  for (const constraint of [
    "wheelchair accessible",
    "severe peanut allergy",
    "vegetarian and wheelchair accessible",
  ]) {
    const p = await runPlanner(
      { ...example, constraints: [constraint] },
      {},
      () => {},
    );
    assert.equal(p.fallback, true);
    assert.ok(p.warnings.some((w) => w.includes(constraint)));
    assert.ok(p.stops.every((s) => s.dataKind === "at-home"));
  }
});

test("late start and short duration never schedule closed venues", async () => {
  const p = await runPlanner(
    { ...example, start_time: "21:00", available_time: "30 minutes" },
    {},
    () => {},
  );
  assert.equal(p.fallback, true);
  assert.ok(p.duration <= 30);
});

test("budget/time invariants hold across cities, budgets, durations, and supported constraints", async () => {
  for (const city of ["Bangalore", "Mumbai"])
    for (const budget of [0, 100, 500, 2000])
      for (const available_time of ["30 minutes", "1 hour", "4 hours"])
        for (const constraints of [
          [],
          ["vegetarian"],
          ["vegan"],
          ["indoors only", "no long walks"],
        ]) {
          const p = await runPlanner(
            { ...example, city, budget, available_time, constraints },
            {},
            () => {},
          );
          assert.ok(
            p.cost.total <= budget,
            JSON.stringify({ city, budget, available_time, constraints }),
          );
          assert.ok(p.duration <= p.preferences.minutes);
          assert.ok(p.spareMinutes >= 0);
          assert.equal(validatePlan(p.stops, p.preferences).valid, true);
          if (constraints.includes("vegan"))
            assert.ok(p.stops.every((s) => s.kind !== "food" || s.vegan));
          if (constraints.includes("indoors only"))
            assert.ok(p.stops.every((s) => s.indoor));
          if (constraints.includes("no long walks"))
            assert.ok(p.stops.every((s) => !s.walking));
        }
});

test("code rejects nonexistent venue IDs, duplicate stops, and cross-city selections", () => {
  const p = parseUserPreferences(example);
  assert.throws(() =>
    schedulePlan(
      {
        title: "x",
        summary: "x",
        stops: [{ id: "hallucinated-venue", why: "x" }],
      },
      catalog,
      p,
    ),
  );
  const duplicate = schedulePlan(
    {
      title: "x",
      summary: "x",
      stops: [
        { id: "blr-cubbon", why: "x" },
        { id: "blr-cubbon", why: "x" },
      ],
    },
    catalog,
    p,
  );
  assert.equal(validatePlan(duplicate, p).valid, false);
  const wrongCity = schedulePlan(
    { title: "x", summary: "x", stops: [{ id: "mum-jehangir", why: "x" }] },
    catalog,
    p,
  );
  assert.equal(validatePlan(wrongCity, p).valid, false);
});

test("travel, waiting for opening, and contingency count against limits", () => {
  const p = parseUserPreferences({
    ...example,
    start_time: "09:00",
    available_time: "2 hours",
  });
  const stops = schedulePlan(
    { title: "x", summary: "x", stops: [{ id: "blr-map", why: "x" }] },
    catalog,
    p,
  );
  assert.equal(stops[0].start, 600);
  assert.equal(validatePlan(stops, p).valid, false);
  assert.equal(estimateCost(stops, p).contingency, 75);
  const travel = estimateTravel(
    catalog[0],
    catalog.find((c) => c.id === "blr-ime")!,
    p,
  );
  assert.ok(travel.minutes > 30);
  assert.ok(travel.cost > 0);
});

function mockOpenAI(
  respond: (routes: string[][], issues: string[]) => string[],
  scope = "search_outing",
  pace = "gentle",
) {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const req = JSON.parse(String(init?.body));
    if (String(url).endsWith("/embeddings")) {
      calls.push("embedding");
      return Response.json({
        data: req.input.map((_: string, index: number) => ({
          index,
          embedding: Array(256).fill(1),
        })),
      });
    }
    if (req.tools) {
      calls.push("intent");
      assert.ok(req.tools.some((t: { name: string }) => t.name === scope));
      return Response.json({
        output: [
          {
            type: "function_call",
            name: scope,
            call_id: "call_123",
            arguments: JSON.stringify({
              pace,
              query: "quiet break",
              primaryIntent: "mixed",
              requiredInterests: [],
              liveMusic: false,
              diet: "unspecified",
            }),
          },
        ],
      });
    }
    calls.push("draft");
    const reply = req.input.find(
      (i: { type: string }) => i.type === "function_call_output",
    );
    assert.equal(reply.call_id, "call_123");
    const routes = JSON.parse(reply.output).routes.map(
      (r: { ids: string[] }) => r.ids,
    );
    const issues = JSON.parse(req.input[0].content).previousValidationIssues;
    return modelResponse({
      title: "A little break",
      summary: "A balanced outing.",
      stops: respond(routes, issues).map((id) => ({
        id,
        why: "A low-effort stop for your tired mood.",
      })),
    });
  };
  return { calls, fetcher };
}

test("native choice controls retrieval, carries intent and returns the matching tool output", async () => {
  const mock = mockOpenAI((r) => r[0], "search_meals", "active");
  const plan = await runPlanner(
    { ...example, interests: ["food"] },
    { apiKey: "mock", fetcher: mock.fetcher },
    () => {},
  );
  assert.deepEqual(mock.calls, ["intent", "embedding", "draft"]);
  assert.equal(plan.mode, "ai");
  assert.equal(plan.preferences.pace, "active");
  assert.ok(plan.stops.every((s) => s.kind === "food"));
  assert.equal(plan.retrieval?.semantic, true);
});

test("an invalid AI route gets one repair with actual budget feedback", async () => {
  let repaired = false;
  const mock = mockOpenAI((routes, issues) => {
    if (!issues.length) return ["blr-map"];
    repaired = issues.some((i) => i.includes("budget"));
    return routes[0];
  });
  const plan = await runPlanner(
    { ...example, budget: 500, interests: ["food", "music", "walks", "art"] },
    { apiKey: "mock", fetcher: mock.fetcher },
    () => {},
  );
  assert.ok(repaired);
  assert.equal(plan.mode, "ai");
  assert.ok(plan.cost.total <= 500);
  assert.deepEqual(mock.calls, ["intent", "embedding", "draft", "draft"]);
});
test("invented IDs after a second attempt are replaced by feasible local results", async () => {
  const mock = mockOpenAI(() => ["invented"]);
  const plan = await runPlanner(
    example,
    { apiKey: "mock", fetcher: mock.fetcher },
    () => {},
  );
  assert.equal(plan.mode, "basic");
  assert.ok(plan.stops.every((s) => catalog.some((c) => c.id === s.id)));
  assert.equal(mock.calls.filter((n) => n === "draft").length, 2);
});
test("provider outages and invalid tool calls cannot invoke an arbitrary tool", async () => {
  for (const fetcher of [
    async () => new Response("unavailable", { status: 503 }),
    async () => new Response("{bad json"),
    async () =>
      Response.json({
        output: [
          {
            type: "function_call",
            name: "unknown",
            arguments: "{}",
            call_id: "1",
          },
        ],
      }),
  ]) {
    const plan = await runPlanner(
      example,
      { apiKey: "mock", fetcher },
      () => {},
    );
    assert.equal(plan.mode, "basic");
    assert.ok(plan.warnings.some((w) => w.includes("AI service")));
  }
});
test("failed embeddings and map requests preserve the native planning path", async () => {
  const mock = mockOpenAI((r) => r[0]);
  const fetcher: typeof fetch = (url, init) =>
    String(url).includes("embeddings")
      ? Promise.resolve(new Response("", { status: 429 }))
      : mock.fetcher(url, init);
  const plan = await runPlanner(
    example,
    {
      apiKey: "mock",
      fetcher,
      live: true,
      mapFetcher: async () => {
        throw Error("offline");
      },
    },
    () => {},
  );
  assert.equal(plan.mode, "ai");
  assert.equal(plan.retrieval?.semantic, false);
  assert.equal(plan.retrieval?.source, "guide");
});
test("untrusted map data is geographically bounded and dietary metadata matters", async () => {
  const { normalizePlaces } = await import("../lib/places.ts");
  const { getFoodOptions } = await import("../lib/planner.ts");
  const point = {
    type: "node",
    id: 7,
    lat: 12.974,
    lon: 77.596,
    tags: { name: "Unverified café", amenity: "cafe" },
  };
  const places = normalizePlaces(
    [
      point,
      { ...point, lat: 30, id: 8, tags: { ...point.tags, name: "Wrong city" } },
      {
        ...point,
        id: 9,
        tags: {
          ...point.tags,
          name: "Vegetarian café",
          "diet:vegetarian": "only",
        },
      },
    ],
    "Bangalore",
  );
  assert.equal(places.length, 2);
  assert.deepEqual(
    getFoodOptions(parseUserPreferences(example), places).map((o) => o.id),
    ["osm-node-9"],
  );
});
test("cosine matching reorders semantically different places, never rescues an invalid route", async () => {
  const { rankRoutes } = await import("../lib/planner.ts");
  const p = parseUserPreferences({
    ...example,
    budget: 0,
    available_time: "1 hour",
    interests: ["walks"],
  });
  const places = [
    { ...catalog[0], id: "a" },
    { ...catalog[0], id: "b" },
    { ...catalog[0], id: "c", cost: 1 },
  ];
  assert.equal(
    rankRoutes(places, p, { a: 0, b: 0.8, c: 1 }).routes[0].ids[0],
    "b",
  );
  assert.equal(
    rankRoutes(places, p, { a: 0.8, b: 0, c: 1 }).routes[0].ids[0],
    "a",
  );
});
test("LangSmith sends a parent trace and sanitized node runs without user text", async () => {
  const batches: string[] = [];
  const plan = await runPlanner(
    { ...example, mood: "private phrase xyz" },
    {
      monitoring: {
        apiKey: "mock",
        fetchImplementation: async (_url, init) => {
          if (init?.body) batches.push(await new Response(init.body).text());
          return Response.json({}, { status: 200 });
        },
      },
    },
    () => {},
  );
  assert.equal(plan.mode, "basic");
  assert.ok(batches.length > 0);
  const batch = batches.join("");
  assert.ok(batch.includes("rankRoutes") && batch.includes("parent_run_id"));
  assert.ok(
    !batch.includes("private phrase xyz") && !batch.includes("Cubbon Park"),
  );
});
test("a meal invented in a free walk summary gets rejected and repaired", async () => {
  const mock = mockOpenAI((r) => r[0], "search_activities");
  let drafts = 0;
  const fetcher: typeof fetch = async (url, init) => {
    const res = await mock.fetcher(url, init);
    if (mock.calls.at(-1) !== "draft" || drafts++ > 0) return res;
    return new Response(
      (await res.text()).replace(
        "A balanced outing.",
        "Add a café snack on the way.",
      ),
    );
  };
  const p = await runPlanner(
    {
      ...example,
      budget: 0,
      available_time: "1 hour",
      start_time: "09:00",
      interests: ["walks"],
    },
    { apiKey: "mock", fetcher },
    () => {},
  );
  assert.equal(p.mode, "ai");
  assert.equal(drafts, 2);
  assert.equal(p.summary, "A balanced outing.");
});
const lunch: Input = {
  ...example,
  budget: 1200,
  start_time: "12:00",
  available_time: "2 hours",
  mood: "I am hungry. I only want a vegan lunch.",
  interests: ["food"],
  constraints: ["vegan"],
};

test("food-only requests never turn into activity-only itineraries, even with a bad scope", async () => {
  for (const scope of ["search_meals", "search_activities", "search_outing"]) {
    const mock = mockOpenAI((r) => r[0], scope);
    const p = await runPlanner(
      lunch,
      {
        apiKey: "mock",
        fetcher: mock.fetcher,
        live: true,
        mapFetcher: async () => new Response("", { status: 503 }),
      },
      () => {},
    );
    assert.equal(p.fallback, true);
    assert.match(p.clarification!.reason, /vegan/);
    assert.equal(p.clarification!.action?.change.widerFoodSearch, true);
    assert.deepEqual(mock.calls, ["intent"]);
    assert.ok(p.stops.every((s) => s.dataKind === "at-home"));
  }
});

test("expanded search uses the wider vegan query once and respects tags and radius", async () => {
  let query = "";
  const mapFetcher: typeof fetch = async (url) => {
    query = decodeURIComponent(String(url));
    return Response.json({
      elements: [
        {
          type: "node",
          id: 18,
          lat: 12.994,
          lon: 77.596,
          tags: { name: "Tagged cafe", amenity: "cafe", "diet:vegan": "only" },
        },
        {
          type: "node",
          id: 19,
          lat: 12.995,
          lon: 77.596,
          tags: { name: "Unknown menu", amenity: "cafe" },
        },
        {
          type: "node",
          id: 20,
          lat: 13.2,
          lon: 77.596,
          tags: {
            name: "Far away",
            amenity: "restaurant",
            "diet:vegan": "only",
          },
        },
      ],
    });
  };
  const p = await runPlanner(
    { ...lunch, widerFoodSearch: true },
    { live: true, mapFetcher },
    () => {},
  );
  assert.match(query, /around:5000/);
  assert.match(query, /diet:vegan/);
  assert.equal(p.fallback, false);
  assert.deepEqual(
    p.stops.map((s) => s.id),
    ["osm-node-18"],
  );
  const none = await runPlanner(
    { ...lunch, widerFoodSearch: true },
    { live: true, mapFetcher: async () => Response.json({ elements: [] }) },
    () => {},
  );
  assert.equal(none.clarification?.action, undefined);
  assert.match(none.clarification!.reason, /wider search/);
});

test("zero budget only changes after accepting a viable meal estimate", async () => {
  const input = {
    ...lunch,
    budget: 0,
    mood: "A simple meal",
    constraints: ["vegetarian"],
  };
  const a = await runPlanner(input, {}, () => {});
  assert.equal(a.fallback, true);
  assert.equal(a.preferences.budget, 0);
  assert.equal(a.clarification?.action?.change.budget, 403);
  const b = await runPlanner(
    { ...input, ...a.clarification!.action!.change },
    {},
    () => {},
  );
  assert.equal(b.fallback, false);
  assert.ok(b.stops.every((s) => s.kind === "food" && s.vegetarian));
  assert.ok(b.cost.total <= 403);
});

test("neither a park nor a museum fulfills a live music request", async () => {
  for (const city of ["Mumbai", "Bangalore"]) {
    const p = await runPlanner(
      {
        ...example,
        city,
        mood: "Live music is the only thing I want",
        interests: ["music"],
      },
      {},
      () => {},
    );
    assert.equal(p.fallback, true);
    assert.ok(p.preferences.liveMusic);
    assert.match(p.clarification!.reason, /live performance/);
    assert.equal(p.stops[0].id, "home-reset");
  }
  const generic = await runPlanner(
    { ...example, city: "Mumbai", interests: ["music"] },
    {},
    () => {},
  );
  assert.ok(generic.clarification);
});

test("museum and walking suggestions keep original settings until accepted", async () => {
  const morning = {
    ...example,
    mood: "A quiet morning",
    start_time: "09:00",
    available_time: "3 hours",
    budget: 700,
    interests: ["art"],
    constraints: ["indoors only"],
  };
  const short = {
    ...morning,
    budget: 0,
    available_time: "30 minutes",
    interests: ["walks"],
    constraints: [],
  };
  for (const [input, change] of [
    [morning, { start_time: "10:00" }],
    [short, { available_time: "1 hour" }],
  ] as const) {
    const first = await runPlanner(input, {}, () => {});
    assert.equal(first.fallback, true);
    assert.deepEqual(first.clarification?.action?.change, change);
    assert.equal(first.preferences.start_time, "09:00");
    const second = await runPlanner({ ...input, ...change }, {}, () => {});
    assert.equal(second.fallback, false);
    assert.ok(
      second.stops.some((s) =>
        s.interests.some((i) => input.interests.includes(i)),
      ),
    );
  }
});

test("a partial route can grow to cover every mandatory interest", async () => {
  const input = {
    ...example,
    interests: ["food", "books", "walks"],
    mood: "I must have food and books. A walk is optional.",
  };
  const p = await runPlanner(input, {}, () => {});
  assert.deepEqual(p.preferences.requiredInterests.sort(), ["books", "food"]);
  assert.equal(p.fallback, false);
  const partial = schedulePlan(
    { title: "", summary: "", stops: [{ id: "blr-library", why: "" }] },
    catalog,
    p.preferences,
  );
  assert.equal(validatePlan(partial, p.preferences).valid, false);
  assert.ok(
    p.stops.some((s) => s.kind === "food") &&
      p.stops.some((s) => s.interests.includes("books")),
  );
  const blocked = await runPlanner(
    { ...input, constraints: ["vegan"] },
    {},
    () => {},
  );
  assert.ok(blocked.clarification);
});

test("the native classifier can identify a must-have in a mixed request", async () => {
  const mock = mockOpenAI((r) => r[0]);
  const fetcher: typeof fetch = async (url, init) => {
    const res = await mock.fetcher(url, init);
    if (mock.calls.at(-1) !== "intent") return res;
    const data = (await res.json()) as { output: { arguments: string }[] };
    data.output[0].arguments = JSON.stringify({
      pace: "gentle",
      query: "a meal",
      primaryIntent: "food",
      requiredInterests: ["food"],
      liveMusic: false,
      diet: "vegan",
    });
    return Response.json(data);
  };
  const out = await runPlanner(
    { ...example, mood: "Lunch matters most", constraints: [] },
    { apiKey: "mock", fetcher },
    () => {},
  );
  assert.equal(out.preferences.vegan, true);
  assert.ok(out.clarification);
  assert.equal(out.preferences.primaryIntent, "food");
  assert.deepEqual(out.preferences.requiredInterests, ["food"]);
});
test("explicit food-only language narrows default chips even if the AI is offline", async () => {
  const p = await runPlanner(
    { ...example, mood: "I only want a vegetarian lunch" },
    {},
    () => {},
  );
  assert.equal(p.fallback, false);
  assert.ok(p.stops.every((s) => s.kind === "food" && s.vegetarian));
});
test("unverified access and allergy needs in the mood text prevent venue suggestions", async () => {
  for (const mood of [
    "I use a wheelchair and want a walk",
    "I am allergic to peanuts. Lunch please.",
  ]) {
    const plan = await runPlanner({ ...example, mood }, {}, () => {});
    assert.equal(plan.fallback, true);
    assert.ok(plan.preferences.unsupportedConstraints.length);
    assert.ok(plan.stops.every((s) => s.dataKind === "at-home"));
  }
});
test("mixed preference chips alone cannot make every activity mandatory", async () => {
  const { mergeIntent } = await import("../lib/intent.ts");
  const { rankRoutes } = await import("../lib/planner.ts");
  const raw = { ...example, city: "Mumbai" };
  const hint = {
    primaryIntent: "mixed",
    requiredInterests: example.interests,
    liveMusic: true,
    pace: "gentle",
    query: "a casual trip",
    diet: "vegetarian",
  } as const;
  const prefs = mergeIntent(parseUserPreferences(raw), hint);
  assert.deepEqual(prefs.requiredInterests, []);
  assert.equal(prefs.liveMusic, false);
  assert.ok(rankRoutes(catalog, prefs, {}).routes.length > 0);
  const explicit = mergeIntent(
    parseUserPreferences({ ...raw, mood: "Lunch is essential." }),
    hint,
  );
  assert.deepEqual(explicit.requiredInterests, ["food"]);
});
