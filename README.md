# Saturday, Sorted — Perfect Saturday Planner

[Open the Saturday planner](https://edddtri.github.io/adityatrip.official/) · [Source code](https://github.com/EdddTri/adityatrip.official) · [Watch the demo (MP4)](https://edddtri.github.io/adityatrip.official/demo/)

Plan a Saturday for one person in INR. Start with the prefilled Bangalore example, click **Plan my Saturday**, and open **Behind your plan** for the execution trace. No account or visitor API key is needed. The result badge shows which planner produced the itinerary.

## Run locally

Use Node.js 24 and npm. On Windows the Cloudflare development runtime also needs the Microsoft Visual C++ x64 runtime. From the extracted project folder run

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:5173. The local classifier and route scoring work without credentials. To enable OpenAI, copy `.env.example` to `.env` in the project root, fill in `OPENAI_API_KEY`, and restart the dev server. Leave `OPENAI_MODEL=gpt-5.4-mini` or use a Responses API model with strict function calls and structured outputs. If a local `.dev.vars` is present, Wrangler may use it in place of `.env`. Use one configuration file.

```sh
npm test
npm run typecheck
npm run build
npm run start
```

The last command previews the Worker build and can run in local mode because its config directory is under dist. Use `npm run dev` to test with the root `.env`. Automated tests inject fake model responses and require no OpenAI credits.

## How it works

The UI uses React and TypeScript with Next.js App Router conventions. GitHub Pages serves the public React interface. Vinext builds the planning API and the same interface for a Cloudflare Worker on Sites. All planning is server-side. There is no application database. The app accepts city, budget, duration, mood, interests, constraints and an optional local start time. The API accepts the assignment's JSON directly at `POST /api/plan`. The optional `widerFoodSearch` flag requests a larger vegan search after the user selects that option.

[LangGraph](https://docs.langchain.com/oss/javascript/langgraph/workflows-agents) controls a single planning agent with a bounded retry loop. [The state graph](lib/planner.ts) carries preferences, retrieved records, route scores and validation results between steps. Keys and callbacks stay outside graph state.

```mermaid
flowchart TD
    A[Validate preferences] -->|Supported| B[Classify pace and choose a search tool]
    A -->|Unknown city or constraint| H[Offer a labeled home alternative]
    B -->|Live performance required| Q[Ask for a change and offer a home idea]
    B --> C[Retrieve places and filter activities and meals]
    C -->|No relevant options| Q
    C --> D[Compute semantic similarities if available]
    D --> E[Schedule, filter and rank routes]
    E -->|No feasible route| Q
    Q -->|User confirms a change in the UI| A
    Q -->|Home option| H
    E -->|Tool call available| F[Select a shortlisted route and explain stops]
    E -->|Local mode| G[Use highest scoring route]
    F -->|Proposal| V{Validation passed?}
    F -->|Request failure| G
    V -->|First rejection with feedback| F
    V -->|Second rejection| G
    V -->|Yes| Z[Recompute and verify final plan]
    H --> Z
    G --> Z
```

1. Parse city, start time, duration, budget and supported restrictions in code. Missing input triggers a field question. An unknown restriction gets an explicit warning and an at-home alternative.
2. [OpenAI function calling](lib/openai.ts) uses a required, strict tool choice. The model reads the mood and returns pace, search phrase, primary intent, required interests, dietary signals, whether live music is required and one of `search_outing`, `search_activities` or `search_meals`. The server validates arguments and runs the search. A [local naive Bayes classifier](lib/mood.ts) trained on 24 short examples supplies a backup pace when the call fails.
3. [Place retrieval](lib/places.ts) queries OpenStreetMap via Overpass and Wikimedia GeoSearch concurrently around fixed central points in each supported city. Matches can refine guide coordinates or add nearby places. The server filters by area, budget and supported constraints. [Intent checks](lib/intent.ts) preserve the sole interest and explicit requirements. Food requires a meal stop. A music tag on a park supports a personal playlist only. Empty searches trigger a choice before any change. The [city guide](lib/catalog.ts) also works during network failures.
4. [Semantic search](lib/openai.ts) sends the search phrase and eligible place descriptions in one batch to [text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small). It compares 256-dimensional vectors with cosine similarity in memory. This small pool needs no vector database. If embeddings fail the ranking drops that factor.
5. [Multi-criteria decision making](lib/planner.ts) uses a weighted sum. The planner enumerates short routes in one area and rejects violations before scoring. A partial route can grow to cover additional required interests. Completed candidates must cover every required interest and at least one selected interest. It weights interest coverage, semantic similarity, pace, remaining budget, transfer time, quietness and source quality. A tired user gets a higher penalty for long transfers. Weights are design choices. The search keeps up to five distinct stop sets within 12 points of the top score, using the best order for each set.
6. The model gets the shortlist and place evidence as a [function result](https://developers.openai.com/api/docs/guides/function-calling) linked to the original call. It chooses a complete route key from a strict enumeration and explains why each stop fits. The server checks explanation count and required interests again. Code owns times, costs, links and final checks. A rejected draft gets one revision. A provider failure or a second rejection switches to the best local route.
7. [The endpoint](app/api/plan/route.ts) streams newline-delimited JSON with trace, result and error events. [The UI](app/page.tsx) shows tool names, cumulative elapsed times, source counts and trade-offs. The trace describes operations and outcomes.

## Clarifying preferences

For a vague mood such as “not sure”, the UI asks one pace question before requesting a plan. With multiple interests, an activity becomes mandatory only if the user explicitly requests it. Select one interest to make that interest required.

## When no route fits

[Clarification logic](lib/clarify.ts) can suggest a new budget, start time or duration based on a compatible stop. The planner also offers a wider search for vegan meals when no eligible record is available. The user can accept a change, edit the original form or view a free home idea. A changed request starts a fresh graph run. Dietary and access restrictions are never removed by these buttons. The result carries an optional `clarification` object. The UI shows the question first and keeps the home alternative hidden until requested. An unsupported city or unverifiable restriction displays a coverage warning with a labeled home option.

The app has no performance schedule. A live music request therefore gets a clarification. Free-text intent classification can miss nuance. Use the constraint fields for hard requirements.

## Test the behavior

| Try | Expected outcome |
| --- | --- |
| Bangalore, ₹2,000, four hours, tired, food/music/walks, vegetarian and fewer crowds | A gentle route within limits. Check the food stop, trade-offs and trace. |
| Bangalore, ₹0, one hour at 09:00, walks | A free stop without paid transfers. |
| Mumbai, art and food, 11:00 | A Mumbai route, subject to budget and restrictions. |
| A city outside the guide or a severe allergy | A transparent coverage warning and a no-purchase alternative. |
| Bangalore, ₹0, Food only, 12:00, two hours | No silent budget increase. Try a new estimate, edit the budget or choose a home idea. |
| Bangalore, vegan lunch only, two hours from noon | A compatible meal or a choice to check a wider radius if nothing is found. |
| Mumbai, Music only, “I only want live music” | No invented event. A home listening idea requires confirmation. |
| Bangalore, Art, indoors only, 09:00, three hours | If the guide has no match at 09:00, try a later start. |
| Remove all interests | A request to choose one. |

[Tests](tests/planner.test.ts) include 33 tests covering intent preservation, follow-up choices, wider-search filtering and 96 combinations of cities, budgets, durations and restrictions, plus mocked AI success, repair, failure and invalid IDs. These are functional checks. They do not measure classifier accuracy or guarantee real-world conditions.

## Evaluation and monitoring

```sh
npm run eval
npm run eval:live
```

[The LangSmith evaluation suite](evaluations/saturday.ts) uses 14 fixed requests and the saved guide to isolate planner behavior from changes in map data. The first command runs locally without credentials. The second reads `.env` and spends OpenAI credits. Both check cost arithmetic, time, place membership, selected restrictions, fallback, clarification and execution mode. Six planned outings also check mandatory interests and report mean interest coverage. The live run adds a separate call to the configured model to grade relevance, personalization and grounding against the selected records for six supported requests. The eight remaining cases cover clarification and fallback. Experiments use `uploadRuns: false`.

A browser test exposed food-only and music-only plans that contained no requested activity. Removing the empty-category substitution and enforcing intent before ranking fixed the issue. A separate test caught excess model explanations for a single stop. We now constrain the response length and verify the number of reasons. In a development run all 14 deterministic scenarios passed and all six generated outings passed each of the three judge criteria. The sample is small, uses the same model family for generation and review, and does not establish real-world accuracy.

[LangSmith monitoring](lib/observability.ts) is optional. Set a [LangSmith API key](https://docs.langchain.com/langsmith/create-account-api-key) as `LANGSMITH_API_KEY` on the server and use the matching `LANGSMITH_ENDPOINT` for your region. Set `LANGSMITH_WORKSPACE_ID` when required by your organization. Restart locally or redeploy on the host. Generate an itinerary and look in `LANGSMITH_PROJECT` (default `saturday-sorted`) for **Saturday planner** and its child runs. Explicit SDK instrumentation records step timing, tool choice, counts, ranking weights and validation outcomes. It excludes raw user text, prompts, venue names, answers and secrets. Leave automatic environment tracing off. The in-app trace works independently.

## Data and limits

The guide covers Bangalore and Mumbai. Sources include [Karnataka Tourism](https://karnatakatourism.org/en/attractions/cubbon-park/), [MAP](https://map-india.org/visit-us/), [Incredible India](https://www.incredibleindia.gov.in/en/maharashtra/mumbai/jehangir-art-gallery) and [Dakshinayan](https://dakshinayan.in/pages/outlets). Live lookup uses [© OpenStreetMap contributors, ODbL](https://www.openstreetmap.org/copyright) and [Wikipedia contributors](https://en.wikipedia.org/wiki/Wikipedia:Copyrights). The app caches successful lookups for 30 minutes per worker and retries empty results after one minute. The nearby queries use fixed coordinates, with 1.25 km and 1.4 km search radii respectively. With permission a separate OpenStreetMap query looks for vegan tags within 5 km of the same city search point. The coverage area stays limited to the two cities. They can return no usable records. The app sends preferences and place evidence to OpenAI with Responses API storage disabled. Map queries contain only public search areas and categories. Check menu, entry price and access before travelling. Dietary tags indicate the planned order, not a kitchen certification. Crowd tags, coordinates and prices are estimates. No live inventory, routing, traffic, event feeds or bookings are used.

The clock starts at the first stop. Travel to and from home is excluded. Transfers use straight-line distance times 1.4, with a walk up to 0.8 km when allowed or a ride estimate otherwise. The time buffer is 10% of available minutes rounded down, capped at 15 minutes. The cost buffer rounds up to the next rupee. Saturday plans must end by midnight.

## Hosting

The public link uses the `gh-pages` branch of [EdddTri/adityatrip.official](https://github.com/EdddTri/adityatrip.official). The `main` branch contains the source. Both entry points render the same React component. `npm run dev` serves the UI and API together for local testing. No separate Pages deployment is necessary to run locally.

For a separate deployment, first deploy the API and set the allowed browser origin in [lib/browser-origin.ts](lib/browser-origin.ts) to your Pages origin. Set `PLANNER_API_ORIGIN` in your shell to the public HTTPS origin of your server without a trailing slash, then run `npm run build:pages`. Publish the contents of `dist/pages` to the Pages branch. The server address is public. Only the server receives API credentials.

Keep `.env` private. A deployed app needs its own `OPENAI_API_KEY` secret in the hosting environment. Set it there and deploy again. Local file changes do not propagate. The optional model name can be a regular environment variable. The submission ZIP omits the deployment-specific `.openai/hosting.json`. Local runs and builds work without it. Use your own registration for a separate Sites project.

`GET /api/health` reports configuration only. To confirm the model works, generate a supported itinerary and look for **LLM itinerary** and final validation in the trace. **Local planner** indicates the fallback search. Public requests can consume the owner's provider credits. The demo limits requests per worker instance. A larger launch would need a shared rate limiter and provider spending controls.

## AI assistance

I used ChatGPT and Codex to compare approaches, build the React UI and LangGraph workflow, and document the design.

Codex helped run browser and API tests, investigate irrelevant recommendations, and add regression tests and follow-up choices.
