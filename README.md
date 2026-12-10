# RELAY: autonomous flood-relief logistics swarm

**PromptWars × NIAT-SVYASA. Challenge: Autonomous Emergency Response & Supply Chain Logistics Swarm.**

RELAY is a command centre for a simulated flood in Bengaluru East. Six specialised agents watch the weather, triage shelter requests, source stock and plan safe road routes. They dispatch vehicles and re-plan on their own when a bridge closes, a depot floods or an SOS arrives. A language model is part of the loop, but it can only propose: every stock, capacity and road-safety rule is enforced by code before anything changes.

![RELAY overview](docs/screenshot.jpg)

## What it does

| Problem statement asks for | How RELAY does it |
|---|---|
| Monitor weather conditions | **Weather agent** turns rainfall into flood-risk zones around real OSM lakes. Risk roads are slowed; flooded cores become impassable. Live Bengaluru conditions from Open-Meteo are shown for context. |
| Monitor vehicle locations | Eight vehicles move along their road routes in simulated time; positions, progress and ETAs update on the map and in the Fleet view. |
| Identify available supplies | **Supply agent** tracks on-hand stock and reservations per depot. A reservation can never exceed what a depot holds. |
| Determine safe delivery routes | **Routing agent** runs A\* over a 53,531-node, 124,742-edge directed OpenStreetMap road graph. It avoids closed roads and flooded segments, prefers to stay out of risk zones, and records the unsafe shortest path it rejected. |
| Coordinate relief orders and deliveries autonomously | **Demand** ranks needs, **Dispatch** assigns vehicles by capacity, and the **Coordinator** runs a cycle whenever any agent raises an event: a vehicle returning, a closure, a stock loss or a new SOS. |
| Collaborative network of specialised AI agents | Each agent writes proposals, checks and decisions to an auditable activity log. The Coordinator can ask a language model (local Ollama or Vercel AI Gateway) to rank open needs; the engine validates that ranking before using it. |

## 90-second demo

1. **Start operation.** Cycle 1: the AI Coordinator ranks 10 shelter needs and Supply compares depots by route ETA. Dispatch sends 8 vehicles and queues reservations for the rest.
2. **Bridge closure.** The busiest major road ahead of the most critical vehicle closes. Routing re-plans from the vehicle's current position. The *Route revision* card shows before/after ETA, the rejected options and the constraint checks.
3. **Depot stock loss.** 70% of a depot's stock is written off. Reservations above what is left are cut and re-sourced from another depot.
4. **New SOS request.** A hospital annex needs 150 trauma kits. The swarm sends what exists and reports the exact shortfall as **unmet demand** instead of pretending.
5. **Rain surge.** Bellandur and Varthur lakes overflow and roads inside the flood cores become impassable. Any route through them is revised, or held with an escalation if no safe road exists.
6. **Close a road.** Click any road on the map. **Activity** holds the full audit log, filterable by agent.

## Architecture

```
src/engine/graph.ts     binary OSM graph loader, grid snapping, A* (time cost × flood hazard), route geometry
src/engine/scenario.ts  simulated scenario: shelters, depots, fleet, lakes, rainfall → flood zones
src/engine/engine.ts    pure command reducer: agents + constraint gate + audit log
src/ai/client.ts        AI calls (plan + brief) with a deterministic fallback brief
server/ai.ts            model bridge: Ollama locally or Vercel AI Gateway when hosted
api/ai.ts               Vercel function for POST /api/ai
src/components/*        MapLibre map, KPIs, agents strip, timeline, revision card, tables
scripts/build_data.py   compacts the OSM extract into public/data/graph.bin (~4 MB)
```

**Safety by construction.** `commitDelivery()` is the only path that creates a delivery. It checks on-hand stock net of reservations, vehicle capacity, that the vehicle is idle at the depot, that the route avoids closures and flooded edges, and that the request is not over-committed. A failed check is logged and nothing is committed. AI output passes a separate gate: unknown ids are dropped, missing needs are appended, and critical needs can never be ranked below lower priority bands. Every command carries an id, so a repeated click or retry is a no-op.

## Run it

```bash
npm install
npm run dev            # http://127.0.0.1:5173
npm test               # engine tests on the real road graph
npm run build          # static build + /api/ai function for Vercel
```

**AI.** With [Ollama](https://ollama.com) running and `qwen3.5:2b` pulled, the dev server connects automatically (`RELAY_MODEL` and `OLLAMA_URL` override the defaults). When hosted, set `AI_GATEWAY_API_KEY` or use Vercel OIDC; `RELAY_HOSTED_MODEL` picks the model. Without a model the app runs fully on the deterministic agents and says so in the header.

## Data and honesty

- Roads and lakes: © OpenStreetMap contributors (ODbL 1.0), bbox `77.60,12.885,77.77,13.015`, retrieved 2026-12-10. See `public/data/SOURCE.txt`.
- Shelters, stock, fleet, rainfall and incidents are **scenario data**. The UI labels everything as a simulation.
- Routing does not model turn restrictions, vehicle height or weight limits, or real-time flood passability. Do not use it for real operations without a production routing provider.

## Tests

`tests/engine.test.ts` loads the real graph and checks the following after every command: contiguous road routes, no negative stock, reservations never above stock, no over-commitment, capacity limits, one delivery per vehicle, no route through a closed road, and no driving through flood water. It also covers idempotency, re-routing after a closure, re-sourcing after stock loss, and a 4-hour run where every reachable request is fulfilled.
