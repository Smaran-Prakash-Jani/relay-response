# RELAY: autonomous flood-relief logistics swarm

**PromptWars × NIAT-SVYASA. Challenge: Autonomous Emergency Response & Supply Chain Logistics Swarm.**

RELAY opens on a live **India flood watch**: a 48-hour rain field from Open-Meteo over the whole country, ranked flood hotspots by IMD category and the states they affect, plus what-if scenarios (×3 stress test, simulated Bay of Bengal cyclone). Pick any hotspot and **deploy the swarm there**: RELAY decodes that city's OpenStreetMap roads, schools, halls, hospitals, lakes and rivers from vector tiles in the browser and builds a full operation in seconds. Bengaluru East ships as a bundled, offline-safe demo theatre.

In every theatre, six specialised agents watch the weather, triage shelter requests, source stock and plan safe road routes. They dispatch vehicles and re-plan on their own when a bridge closes, a depot floods or an SOS arrives. A language model is part of the loop, but it can only propose: every stock, capacity and road-safety rule is enforced by code before anything changes.

![RELAY overview](docs/screenshot.jpg)

## What it does

| Problem statement asks for | How RELAY does it |
|---|---|
| Monitor weather conditions | **India flood watch** animates 48 hours of Open-Meteo precipitation over 230+ points and ranks cities by IMD rainfall category, with a ×3 stress test and a simulated cyclone track. In a theatre, the **Weather agent** turns rainfall into flood-risk zones around real OSM lakes and rivers: risk roads are slowed, flooded cores become impassable. |
| Monitor vehicle locations | Eight vehicles move along their road routes in simulated time; positions, progress and ETAs update on the map and in the Fleet view. |
| Identify available supplies | **Supply agent** tracks on-hand stock and reservations per depot. A reservation can never exceed what a depot holds. |
| Determine safe delivery routes | **Routing agent** runs A\* over a 53,531-node, 124,742-edge directed OpenStreetMap road graph. It avoids closed roads and flooded segments, prefers to stay out of risk zones, and records the unsafe shortest path it rejected. |
| Coordinate relief orders and deliveries autonomously | **Demand** ranks needs, **Dispatch** assigns vehicles by capacity, and the **Coordinator** runs a cycle whenever any agent raises an event: a vehicle returning, a closure, a stock loss or a new SOS. |
| Emergency response beyond weather | **All-hazards.** The *Unsafe area* disruption simulates hostilities across a busy corridor: relief convoys are barred from the core, nearby roads are driven with caution, active vehicles re-plan around it, and shelters inside are held for a negotiated humanitarian corridor instead of sending a vehicle into danger. |
| Collaborative network of specialised AI agents | Each agent writes proposals, checks and decisions to an auditable activity log. The Coordinator can ask a language model (local Ollama or Vercel AI Gateway) to rank open needs; the engine validates that ranking before using it. |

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
src/weather/india.ts    Open-Meteo 48 h forecast (cached, snapshot fallback), IMD categories, hotspots, cyclone sim
src/theatre/osm.ts      deploy anywhere: OpenFreeMap z14 tiles → strongly connected road graph + generated scenario
src/engine/engine.ts    pure command reducer: agents + constraint gate + audit log
src/ai/client.ts        AI calls (plan + brief) with a deterministic fallback brief
server/ai.ts            model bridge: Ollama locally or Vercel AI Gateway when hosted
api/ai.ts               Vercel function for POST /api/ai
server/serve.ts         container server for Cloud Run (static build + /api/ai)
src/components/*        MapLibre map, India panel + rain timeline, KPIs, agents, revision card, tables
scripts/build_data.py   compacts the OSM extract into public/data/graph.bin (~4 MB)
```

**Safety by construction.** `commitDelivery()` is the only path that creates a delivery. It checks on-hand stock net of reservations, vehicle capacity, that the vehicle is idle at the depot, that the route avoids closures and flooded edges, and that the request is not over-committed. A failed check is logged and nothing is committed. AI output passes a separate gate: unknown ids are dropped, missing needs are appended, and critical needs can never be ranked below lower priority bands. Every command carries an id, so a repeated click or retry is a no-op.

## Run it

```bash
npm install
npm run dev            # http://127.0.0.1:5173
npm test               # 26 tests: engine, theatre builder, weather, AI guardrails, server
npm run test:coverage  # line / branch / function coverage (about 80% / 85% / 93%)
npm run build          # static build + /api/ai function for Vercel
```

**Deploy.** Vercel: `vercel deploy --prod` (static site + `api/ai.ts`). Cloud Run: the `Dockerfile` builds the app and serves `dist/` plus `POST /api/ai` from `server/serve.ts` (plain `node:http`, security headers, 30 KB body limit, path-traversal guard) on `$PORT`:

```bash
gcloud run deploy relay --source . --region asia-south1 --allow-unauthenticated
```

**AI.** With [Ollama](https://ollama.com) running and `qwen3.5:2b` pulled, the dev server connects automatically (`RELAY_MODEL` and `OLLAMA_URL` override the defaults). When hosted, set `AI_GATEWAY_API_KEY` or use Vercel OIDC; `RELAY_HOSTED_MODEL` picks the model. Without a model the app runs fully on the deterministic agents and says so in the header.

## Data and honesty

- Roads and lakes: © OpenStreetMap contributors (ODbL 1.0), bbox `77.60,12.885,77.77,13.015`, retrieved 2026-12-10. See `public/data/SOURCE.txt`.
- Deployed theatres: roads, place names and water bodies come from © OpenStreetMap contributors via [OpenFreeMap](https://openfreemap.org) vector tiles (OpenMapTiles schema). Which buildings act as shelters, their needs, depot locations and stock are generated deterministically from the place name.
- Rain forecast: [Open-Meteo](https://open-meteo.com) (CC BY 4.0), fetched live and cached for 45 minutes, with a bundled snapshot if the API is unreachable. The ×3 and cyclone scenarios are labelled what-ifs, not forecasts.
- Shelters, stock, fleet, rainfall and incidents are **scenario data**. The UI labels everything as a simulation.
- Routing does not model turn restrictions, vehicle height or weight limits, or real-time flood passability. Do not use it for real operations without a production routing provider.

## Tests

`tests/engine.test.ts` loads the real graph and checks the following after every command: contiguous road routes, no negative stock, reservations never above stock, no over-commitment, capacity limits, one delivery per vehicle, no route through a closed road, and no driving through flood water. It also covers idempotency, re-routing after a closure, re-sourcing after stock loss, and a 4-hour run where every reachable request is fulfilled.

`tests/ai.test.ts` stubs the model and proves the guardrails: invented request ids are dropped, a reply with no usable ranking is refused, a brief citing numbers that are not in the engine data is retried once with feedback and then rejected (422), and outages or oversized inputs fail closed.

`tests/server.test.ts` starts the Cloud Run server on a temporary build: security headers including a Content-Security-Policy, immutable caching for hashed assets, SPA fallback, a path-traversal attempt (403), and `/api/ai` method, size, JSON and task validation.

`tests/weather.test.ts` checks the IMD category thresholds, the ×3 and cyclone what-ifs, hotspot ranking and the one-entry-per-state rule.

`tests/theatre.test.ts` runs offline on synthetic tile data: the tile-to-graph builder must keep only the strongly connected road network (one-way dead ends pruned), the generated scenario must use the named places, dispatch vehicles and complete deliveries, and the same place must always produce the same scenario.
