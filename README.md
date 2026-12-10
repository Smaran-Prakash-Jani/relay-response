# RELAY: autonomous emergency-relief logistics swarm

**PromptWars × NIAT-SVYASA. Challenge: Autonomous Emergency Response & Supply Chain Logistics Swarm.**

**Live:** https://relay-response-gamma.vercel.app · press **Autopilot** for the 90-second story.

RELAY opens on a live **India flood watch**: a 48-hour rain field from Open-Meteo over the whole country, ranked flood hotspots by IMD category and the states they affect, plus what-if scenarios (×3 stress test, simulated Bay of Bengal cyclone). Pick any hotspot and **deploy the swarm there**: RELAY decodes that city's OpenStreetMap roads, schools, halls, hospitals, lakes and rivers from vector tiles in the browser and builds a full operation in seconds. Bengaluru East ships as a bundled, offline-safe demo theatre.

In every theatre, six specialised agents watch the weather, triage shelter requests, source stock and plan safe road routes. They dispatch vehicles and re-plan on their own when a bridge closes, a depot floods or an SOS arrives. A language model is part of the loop, but it can only propose: every stock, capacity and road-safety rule is enforced by code before anything changes.

![RELAY overview](docs/screenshot.jpg)

## Chosen vertical

**Autonomous Emergency Response & Supply Chain Logistics Swarm.**

The persona is the **relief logistics coordinator** in a district emergency operations centre during a flood, a cyclone or a conflict. They must get drinking water, food kits, medical kits and blankets from a few depots to many shelters with a small fleet, while roads close, lakes overflow, stock is lost and new SOS calls arrive. RELAY is their autonomous assistant: it monitors conditions, decides and dispatches on its own, explains every decision with evidence, and escalates only what genuinely needs a human (a boat or air drop, a humanitarian corridor, external resupply).

## Approach and logic

The agents are **deterministic and auditable**; the language model is **advisory**. Each agent owns one decision and writes its proposal, checks and outcome to the activity log.

| Agent | Decides | Logic |
|---|---|---|
| **Weather** | Where it is unsafe to drive | Rainfall (mm/h) widens a risk zone around each real lake and river: radius × (1 + rain / 55). Above a water body's threshold its core floods. Risk roads cost 1.8× travel time; flooded roads are impassable. |
| **Demand** | Which need goes first | Priority score = band weight (critical 3, high 2, normal 1) × 100 + people / 10 + item urgency (medical 15, water 12, food 8, blankets 4) + 0.2 per minute waiting. The optional AI ranking may reorder within a band, never across bands. |
| **Supply** | Which depot sources it | Available = on-hand − reserved. The depot with the lowest *route time + wait for a vehicle* wins; large needs split across depots; token remnants are skipped. A lost-stock event cuts reservations back to what exists and re-sources the rest. |
| **Routing** | Which roads the truck takes | A\* on the OpenStreetMap road graph. Cost = length ÷ road-class speed (40 km/h motorway down to 10 km/h living streets, flood-season urban speeds) × hazard. Closed roads and flooded or unsafe cores are excluded; a vehicle without a verified safe path is held; flooded-edge escape is not inferred from a snapped node. The rejected shortest path is recorded with the reason. |
| **Dispatch** | Which vehicle goes | The smallest idle vehicle at that depot that can carry the load (trucks 1,800 kg, vans 750 kg). Every dispatch passes `commitDelivery()`: stock net of reservations, capacity, vehicle idle at the depot, no closure, no flooded edge, no over-commitment. |
| **Coordinator** | When to re-plan | Event-driven: any agent can request a cycle (vehicle back at depot, closure, rain surge, stock loss, SOS, unsafe area). A cycle re-validates active trips, then reservations, dispatches queued work, triages and allocates. |

Each agent is its own module in `src/engine/agents/`; `src/engine/engine.ts` is the command reducer that wires them together.

**Decisions follow the user's context.** Everything is recomputed from the current state: the theatre the coordinator chose, the rain scenario, stock on hand, where each vehicle is, active closures and the disruptions they injected. The same command id is never applied twice within one operation (reset starts a new operation), so retries are safe.

## How the solution works

1. **Monitor.** The India flood watch fetches a 48-hour Open-Meteo forecast for 230+ points, animates the rain field and ranks cities by IMD 24-hour category. *Forecast*, *×3 stress test* and *cyclone simulation* are switchable what-ifs.
2. **Deploy.** Picking a hotspot loads that city's OpenStreetMap roads, schools, halls, hospitals, lakes and rivers from vector tiles in the browser, builds a strongly connected road graph, and generates depots, shelter needs and flood zones from real places. Bengaluru East ships as a bundled offline theatre.
3. **Plan.** *Start operation* runs the first cycle: Demand ranks needs (optionally with the AI), Supply picks depots, Routing plans safe roads, Dispatch commits deliveries through the constraint gate.
4. **Re-plan.** Vehicles move in simulated time. Bridge closures, rain surges, stock loss, SOS calls, unsafe areas and roads closed on the map each trigger a cycle; affected vehicles are re-routed from where they are, with before/after evidence, or held and escalated when no safe road exists.
5. **Explain.** The route revision card, the coordinator brief (AI-written only if every number it cites exists in the engine data), the autonomy ledger and the filterable activity log show why each decision was made.

## Assumptions

- **Simulation, clearly labelled.** Shelters, needs, stock, fleet, incidents and the cyclone and unsafe-area events are scenario data. In deployed cities they are generated deterministically from the place name, so the same city always produces the same scenario. Road networks, place names, water bodies and the rain forecast are real.
- **Flood model.** Rainfall-to-flood mapping is a transparent heuristic around mapped water bodies, not a hydrological model; it ignores terrain elevation and drainage.
- **Fleet.** Eight vehicles over three depots; items weigh 1 kg per litre of water, 2 kg per food kit, 1.2 kg per medical kit, 1.5 kg per blanket.
- **Roads.** Speeds depend only on road class. Turn restrictions, vehicle height or weight limits and live passability are not modelled.
- **Conflict.** Unsafe areas are generic and simulated; no real conflict or place is depicted. Convoys never enter them; shelters inside wait for a negotiated corridor.
- **AI.** A model is optional. Without one (or if the hosted model refuses), the deterministic agents run everything and the header says *AI offline · rules only*.

## What it does

| Problem statement asks for | How RELAY does it |
|---|---|
| Monitor weather conditions | **India flood watch** animates 48 hours of Open-Meteo precipitation over 230+ points and ranks cities by IMD rainfall category, with a ×3 stress test and a simulated cyclone track. In a theatre, the **Weather agent** turns rainfall into flood-risk zones around real OSM lakes and rivers: risk roads are slowed, flooded cores become impassable. |
| Monitor vehicle locations | Eight vehicles move along their road routes in simulated time; positions, progress and ETAs update on the map and in the Fleet view. |
| Identify available supplies | **Supply agent** tracks on-hand stock and reservations per depot. A reservation can never exceed what a depot holds. |
| Determine safe delivery routes | **Routing agent** runs A\* over a 53,531-node, 124,742-edge directed OpenStreetMap road graph. It avoids closed roads and flooded segments, prefers to stay out of risk zones, and records the unsafe shortest path it rejected. |
| Coordinate relief orders and deliveries autonomously | **Demand** ranks needs, **Dispatch** assigns vehicles by capacity, and the **Coordinator** runs a cycle whenever any agent raises an event: a vehicle returning, a closure, a stock loss or a new SOS. |
| Emergency response beyond weather | **All-hazards.** The *Unsafe area* disruption simulates hostilities across a busy corridor: relief convoys are barred from the core, nearby roads are driven with caution, active vehicles re-plan around it, and shelters inside are held for a negotiated humanitarian corridor instead of sending a vehicle into danger. |
| Collaborative network of specialised AI agents | Each agent writes proposals, checks and decisions to an auditable activity log. The Coordinator can ask a language model (Google Gemini, Vercel AI Gateway or local Ollama) to rank open needs and write the situation brief; the engine validates both before using them. |

## Citizen, tracking and driver views

RELAY now covers the whole chain, from the person who needs help to the driver who brings it. Open them from the console rail (**Citizen**, **Driver**) or directly:

| View | URL | What it does |
|---|---|---|
| **Request help** | `#/request` | A public, phone-first form with no account and no phone number. The person describes the situation in English, Tamil, Hindi, Kannada or Tanglish, typed or spoken (Web Speech). An **on-device triage** (`src/intake/triage.ts`, no network, no model) picks out supplies, number of people and life-risk signals (trapped, water rising, insulin, newborn…) and shows *what it understood and which words triggered it*, so the person can correct it before sending. Location comes from area chips, GPS or a pin on an interactive map limited to the operation area. |
| **Track** | `#/track/RLY-XXXX-XXXX` | A private tracking page that updates live: received → checked and ranked → assigned → on the way (vehicle and ETA) → delivered, per item, or the exact reason a request was refused or could not be supplied. Codes avoid look-alike characters so they survive being read over a phone. The same request is offered as **one checksummed SMS** for people without data. |
| **Driver SMS** | `#/driver` | Every moving vehicle's job is encoded as **one 160-character ASCII SMS** with a **CRC-16/CCITT checksum** (`src/sms/codec.ts`): delivery, cargo, destination pin, ETA and the safe road sequence (roads are dropped from the end to fit, never truncated mid-field). The driver page decodes it offline, refuses damaged messages (*Simulate damage* shows this), and composes checksummed replies. A **Road blocked** reply closes the road at the vehicle's position and the agents re-plan every affected trip. |

**Citizen requests go through the same gate as everything else.** The engine's `intake` command (`intakeRequest()` in the Demand agent) treats the request as untrusted input: valid tracking code, location inside the operation area, a drivable road within 1.5 km, whole-number quantities within limits, known priority. Accepted needs are triaged with every other request (critical always first); refusals are recorded with a reason the citizen sees. The same tracking code is never registered twice.

**How the views talk.** In this demo the three views share a local bridge (`src/intake/bridge.ts`: `BroadcastChannel` plus `localStorage`) so they work across tabs on one device with no server. In a deployment, this is where an SMS gateway or a sync API plugs in; the message formats are already SMS-ready.

**Try it:** open the console and press *Start operation*, open **Citizen** in another tab, press *Try: Tanglish*, pick an area and send. Watch the request appear in the console's activity log and get dispatched, then open **Driver** to see that vehicle's SMS.

## 90-second demo

Press **Autopilot** to play the whole story hands-free with captions (about 90 seconds). Only the disasters are scripted: every allocation, route and re-plan is made live by the agents, and the **autonomy ledger** above the KPIs counts it from the audit log (cycles, agent decisions, dispatches, safety checks passed and caught, unsafe paths rejected, AI rankings corrected by code). To drive it yourself:

0. **India flood watch.** Press play on the rain timeline, switch to *Cyclone sim* and watch Tamil Nadu, Andhra Pradesh and Karnataka light up. Pick Chennai and **Deploy swarm**: roads, shelters and flood zones load live from OpenStreetMap (or use the Bengaluru East demo theatre offline).
1. **Start operation.** Cycle 1: the AI Coordinator ranks 10 shelter needs and Supply compares depots by route ETA. Dispatch sends 8 vehicles and queues reservations for the rest.
2. **Bridge closure.** The busiest major road ahead of the most critical vehicle closes. Routing re-plans from the vehicle's current position. The *Route revision* card shows before/after ETA, the rejected options and the constraint checks.
3. **Depot stock loss.** 70% of a depot's stock is written off. Reservations above what is left are cut and re-sourced from another depot.
4. **New SOS request.** A hospital annex needs 150 trauma kits. The swarm sends what exists and reports the exact shortfall as **unmet demand** instead of pretending.
5. **Rain surge.** Lakes overflow (Bellandur and Varthur in the demo theatre) and roads inside the flood cores become impassable. Any route through them is revised, or held with an escalation if no safe road exists.
6. **Unsafe area (conflict).** Hostilities are reported across the busiest corridor. Convoys are barred, routes bend around it with evidence, and any shelter inside is held for a humanitarian corridor.
7. **Close a road.** Click any road on the map. **Activity** holds the full audit log, filterable by agent.

## Architecture

```
src/engine/graph.ts     binary OSM graph loader, grid snapping, A* (time cost × flood hazard), route geometry
src/engine/scenario.ts  theatre + scenario: shelters, depots, fleet, lakes, rainfall → flood zones
src/engine/engine.ts    pure command reducer apply(state, command, ctx); wires the agents
src/engine/agents/      one module per agent: weather, demand, supply, routing, dispatch, coordinator
src/engine/core.ts      engine context, audit log; ledger.ts stock queries; selectors.ts KPIs + AI snapshot
src/weather/india.ts    Open-Meteo 48 h forecast (cached, snapshot fallback), IMD categories, hotspots, cyclone sim
src/theatre/osm.ts      deploy anywhere: OpenFreeMap z14 tiles → strongly connected road graph + generated scenario
src/ai/client.ts        AI calls (plan + brief) with a deterministic fallback brief
src/hooks/useAutopilot.ts  the captioned 90-second story; disruption beats are data
server/ai.ts            model bridge (Gemini, AI Gateway or Ollama), guardrails, rate limiter
api/ai.ts               Vercel function for POST /api/ai
server/serve.ts         container server for Cloud Run (static build + /api/ai)
src/components/*        MapLibre map, India panel + rain timeline, KPIs, agents, revision card, tables
scripts/build_data.py   compacts the OSM extract into public/data/graph.bin (~4 MB)
```

**Safety by construction.** `commitDelivery()` in `agents/dispatch.ts` is the only path that creates a delivery. It checks on-hand stock net of reservations, vehicle capacity, that the vehicle is idle at the depot, that the route avoids closures and flooded edges, and that the request is not over-committed. A failed check is logged and nothing is committed. AI output passes a separate gate: unknown ids are dropped, missing needs are appended, and critical needs can never be ranked below lower priority bands. Every command carries an id, so a repeated click or retry is a no-op.

## Quality, security, efficiency, accessibility

**Code quality.** Strict TypeScript (`strict`, `noUnusedLocals`) across app, server and tests, and [oxlint](https://oxc.rs) (correctness rules as errors, React hook rules, zero warnings allowed). The engine is a pure command reducer with no I/O (`apply(state, command, ctx)`), so every agent decision is reproducible and testable. Each agent is one module with one job; shared state queries live in `ledger.ts`, so no agent reaches into another's internals. One function, `commitDelivery()`, is the only way a delivery is created. The Autopilot script lives in its own hook, with its disruption beats as data. CI runs lint, typecheck, tests and build on every push.

**Security.** Content-Security-Policy limited to this origin, the OpenFreeMap tile host and the Open-Meteo API, plus HSTS, `nosniff`, `X-Frame-Options: DENY`, a referrer policy and a permissions policy (`vercel.json`, `server/serve.ts`). `/api/ai` accepts only POST, caps the body at 30 KB and the snapshot at 24 KB, validates the task, rate-limits model calls (40 a minute per client, 400 per instance, then `429` with `Retry-After`) so nobody can run up the AI bill, and never exposes model keys to the browser (server-side key or Vercel OIDC). Model output is untrusted: request ids must match `REQ-<digits>` and exist, rankings cannot demote critical needs, and briefs citing numbers absent from the engine data are rejected. The container server blocks path traversal and fails closed on errors. `npm audit` reports 0 vulnerabilities in production dependencies.

**Efficiency.** The 53,531-node road graph ships as a 3.9 MB typed-array binary (CSR adjacency) instead of GeoJSON. Snapping uses a spatial grid index; A\* uses a binary heap with an expansion cap; per-edge flood hazard is cached per zone set. The forecast request is de-duplicated, cached for 45 minutes and backed by a bundled snapshot; live theatre conditions are fetched once per theatre, keyed by coordinates rather than object identity (the engine clones state on every tick). The city builder and vector-tile decoders load only when a city is deployed, and MapLibre, React and UI libraries are split into separate chunks served with immutable caching.

**Accessibility.** Skip link, landmarks (`nav`, `main`, `header`, `aside`), labelled controls and toggle states (`aria-pressed`), live regions for autopilot captions and loading progress, visible keyboard focus, Escape to cancel the road tool, `prefers-reduced-motion` support, contrast-checked colours, and text alternatives to the map in the Requests, Supply, Fleet and Activity views.

## Run it

```bash
npm install
npm run dev            # http://127.0.0.1:5173
npm run lint           # oxlint, zero warnings allowed
npm test               # 29 tests: engine, theatre builder, weather, AI guardrails + rate limit, server
npm run test:coverage  # line / branch / function coverage (about 80% / 85% / 93%)
npm run build          # static build + /api/ai function for Vercel
```

**Deploy.** Vercel: `vercel deploy --prod` (static site + `api/ai.ts`). Cloud Run: the `Dockerfile` builds the app and serves `dist/` plus `POST /api/ai` from `server/serve.ts` (plain `node:http`, security headers, 30 KB body limit, path-traversal guard) on `$PORT`:

```bash
gcloud run deploy relay --source . --region asia-south1 --allow-unauthenticated
```

**AI.** Set `GEMINI_API_KEY` (a [Google AI Studio](https://aistudio.google.com/apikey) key; the free tier is enough) and RELAY calls Gemini through Google's OpenAI-compatible endpoint; `RELAY_GEMINI_MODEL` picks the model (default `gemini-flash-latest`). Alternatively set `AI_GATEWAY_API_KEY` (or `RELAY_AI=gateway` to use the deployment's Vercel OIDC token) for the Vercel AI Gateway (`RELAY_HOSTED_MODEL`). Locally, with [Ollama](https://ollama.com) running and `qwen3.5:2b` pulled, the dev server connects automatically (`RELAY_MODEL` and `OLLAMA_URL` override the defaults). Without a model the app runs fully on the deterministic agents and says so in the header.

## Data and honesty

- Roads and lakes: © OpenStreetMap contributors (ODbL 1.0), bbox `77.60,12.885,77.77,13.015`, retrieved 2026-12-10. See `public/data/SOURCE.txt`.
- Deployed theatres: roads, place names and water bodies come from © OpenStreetMap contributors via [OpenFreeMap](https://openfreemap.org) vector tiles (OpenMapTiles schema). Which buildings act as shelters, their needs, depot locations and stock are generated deterministically from the place name.
- Rain forecast: [Open-Meteo](https://open-meteo.com) (CC BY 4.0), fetched live and cached for 45 minutes, with a bundled snapshot if the API is unreachable. The ×3 and cyclone scenarios are labelled what-ifs, not forecasts.
- Shelters, stock, fleet, rainfall and incidents are **scenario data**. The UI labels everything as a simulation.
- Routing does not model turn restrictions, vehicle height or weight limits, or real-time flood passability. Do not use it for real operations without a production routing provider.

## Tests

`tests/engine.test.ts` loads the real graph and checks the following after every command: contiguous road routes, no negative stock, reservations never above stock, no over-commitment, capacity limits, one delivery per vehicle, no route through a closed road, and no driving through flood water. It also covers idempotency, re-routing after a closure, re-sourcing after stock loss, and a 4-hour run where every reachable request is fulfilled.

`tests/ai.test.ts` stubs the model and proves the guardrails: invented request ids are dropped, a reply with no usable ranking is refused, a brief citing numbers that are not in the engine data is retried once with feedback and then rejected (422), and outages or oversized inputs fail closed. It also checks that `GEMINI_API_KEY` routes to Google's endpoint with the key only in the server-side header, that a client gets 40 model calls a minute before a `429` with `Retry-After`, and that the limiter's windows reset and its client map stays bounded.

`tests/server.test.ts` starts the Cloud Run server on a temporary build: security headers including a Content-Security-Policy, immutable caching for hashed assets, SPA fallback, a path-traversal attempt (403), and `/api/ai` method, size, JSON and task validation.

`tests/weather.test.ts` checks the IMD category thresholds, the ×3 and cyclone what-ifs, hotspot ranking and the one-entry-per-state rule.

`tests/theatre.test.ts` runs offline on synthetic tile data: the tile-to-graph builder must keep only the strongly connected road network (one-way dead ends pruned), the generated scenario must use the named places, dispatch vehicles and complete deliveries, and the same place must always produce the same scenario.
