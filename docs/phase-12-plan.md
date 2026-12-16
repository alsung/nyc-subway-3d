# Phase 12 plan: Ask in Plain English

Status: planned, not started (written 2026-12-10).

README §21 sets the goal, the scope and a first sketch of the tools. This file is
the engineering plan on top of it: the shape of the agent, budgets and failure
handling, evals, observability, and what "done" means. Phase 12 is also the
capstone of a 3-week AI engineering study plan, so it is built to produce
numbers worth showing, not only a working feature.

## What ships

1. **Plain-English questions** (README §21). "What's the fastest way from
   Astoria to the West Village right now?" is answered from live arrivals,
   alerts and RAPTOR, and the route is highlighted on the map.
2. **Service-alert summaries.** Short, rider-readable summaries of active
   GTFS-RT alerts, checked claim by claim against the alert text so nothing is
   invented.

Out of scope: messages the rider didn't ask for (Phase 13) and multi-modal
answers (Phase 15).

## Shape of the agent

- **Endpoint:** `POST /api/ask`, streaming the answer over server-sent events.
  It sits behind a feature flag (`hasFeature`), since README §21 makes it a Pro
  feature. It goes through the existing middleware chain and needs its own,
  tighter rate limit, because every request costs money.
- **Loop:** the API calls the model with the tools below, runs each tool call
  in-process against the existing code (`plan.go`, `arrivals.go`, `alerts.go`),
  sends the results back, and repeats until the model answers or a budget runs
  out.
- **Tools:** README §21's `get_arrivals`, `plan_route`, `get_service_status`
  and `highlight_route`, plus a new `resolve_station`.
  - `resolve_station` turns a name ("Union Sq", "14th St on the L") into
    complex IDs. The other tools take only IDs, so an invented or ambiguous
    station fails here with an error that lists close matches, instead of
    reaching RAPTOR.
  - `highlight_route` doesn't run on the server. The API forwards it to the
    frontend as a stream event, and the frontend draws it with the existing
    trip-path rendering.
  - Every tool result carries an `as_of` time from the feed cache, so the model
    can say when data is stale.
- **Provider interface:** one small Go interface over the model API, so a second
  model or provider can be swapped in for fallback and for the model comparison
  below. Every call records the model, input/output/cached tokens, cost and
  latency.
- **Prompt caching:** the system prompt and tool definitions go first, in a fixed
  order; the rider's question goes last.
- **Frontend:** a new `src/ui/` component for the input and the streamed answer.
  Stream parsing and highlight handling are pure helpers in `src/core/`, so
  Vitest covers them. The model is called only from the API, so the CSP doesn't
  change.
- **Architecture map:** the new route and the model API's host change it. Run
  `npm run arch` and commit the regenerated files (CLAUDE.md, "When you
  change…").
- **Stretch:** serve the same tool handlers as a stateless MCP server (MCP
  revision 2026-07-28, Streamable HTTP), so any MCP client can ask about the
  subway. Check that the Go MCP SDK supports that revision first.

## Budgets and failure handling

| Failure | Handling |
|---|---|
| The model loops or wanders | A step budget (start at 6 tool calls) and a per-request token and cost cap. When one runs out, answer with what is known. |
| Invented or ambiguous station | `resolve_station` rejects it and returns close matches. |
| Stale feed | Tool results carry `as_of`. Past a threshold, the answer says how old the data is. |
| Model or provider down or slow | Time out, then try the fallback model. If both fail, return the planner's structured result with no prose. |
| Prompt injection in alert text | Alert text is third-party content. No tool has a side effect except `highlight_route`, which only draws, so the agent can't send messages or touch accounts. |
| Cost spike | A per-user daily budget, a Prometheus counter, and an alert rule in `scripts/check-metrics.mjs`. |

Each row gets a fault-injection test: stale cache, provider 5xx and timeout,
tool error, oversized alert text.

## Evals

- **Golden set, generated rather than hand-written.** Sample origin and
  destination pairs, run RAPTOR for the expected route, and phrase each pair
  several ways (station nicknames, "right now", "avoiding the G"). Aim for 50 or
  more trip cases. Service questions and alert summaries run against a frozen
  snapshot of alerts and arrivals, like the fixtures in `api/testdata/`, since
  live data changes.
- **Graders.** Code graders for tool calls and routes: did the agent call
  `plan_route` with the right complexes, and does its route match RAPTOR's? A
  model grader for alert summaries that checks each claim against the alert
  text, calibrated on about 30 hand-labeled summaries.
- **Injection cases.** Alerts with instructions embedded in the text. The case
  passes when the agent ignores them.
- **Report.** Task success, faithfulness, p50/p95 time to first token, total
  latency, cost per request, and pass^3 (passes all 3 runs) on a subset.
- **CI.** A regression gate on recorded fixtures with a small model budget; full
  runs on demand. The model API key goes in GitHub Actions secrets.

## Observability

- Prometheus metrics beside the existing ones: requests, input/output/cached
  tokens, cost, tool calls per request, time to first token. A panel in the
  `grafana/` dashboard.
- A trace per request, with a span for each model call and tool call.
  OpenTelemetry's GenAI attribute names are still experimental, so map them in
  one place.

## The decision for the write-up

Settle one decision with numbers from the eval set: for example, a small model
versus a frontier model for the agent loop, compared on task success, p50/p95
time to first token and cost per request. Record it in README §21 as a decision
record, like "Why not Cloud Run" in Phase 5.

## Done when

- A rider can ask a trip question and get a correct, grounded answer with the
  route highlighted.
- The CI eval gate passes, and README §21 has the numbers.
- Every row of the failure table has a passing test.
- It's live behind the feature flag, or there's a 2-minute walkthrough with
  traces.

## Tickets (proposed)

Phase 12 follows the repo's phase workflow: a `phase-12` branch, with ticket PRs
into it.

| Ticket | Work |
|---|---|
| P12-1 | Provider interface, budgets, usage metrics |
| P12-2 | Tools, `resolve_station`, ID validation, `as_of` |
| P12-3 | Agent loop, `POST /api/ask` over SSE, feature flag, rate limit |
| P12-4 | Frontend ask panel and route highlight |
| P12-5 | Golden-set generator, eval harness, CI gate |
| P12-6 | Alert summaries with claim checks |
| P12-7 | Failure handling and fault-injection tests |
| P12-8 | Model decision and the README §21 update |
| P12-9 | Stretch: MCP server |

## Open questions

- The eval harness's language. Python in an `evals/` folder that calls the API
  over HTTP keeps the Go binary clean and matches the study plan; Go tests keep
  one toolchain.
- Does `/api/ask` require sign-in, or allow a small anonymous quota? Pro gating
  suggests sign-in.
- Which two models to compare, and the per-user daily budget.
