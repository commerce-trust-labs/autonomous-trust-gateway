# Autonomous Trust — Engineering AI Gateway (v1.2)

**Governed autonomy, earned by evidence.** The second deliverable of the [Autonomous Trust](https://commercetrustlabs.org/reference-architecture.html) pluggability roadmap (§8.5): a small gateway that sits **in the model path** and gives an organization tier routing, token budgets, and cost attribution — without changing the developer's tools.

```
agent client ──► gateway ──► the tier's current provider
 (Claude Code,      │
  any OpenAI-       ├─ routes by capability tier (local · enterprise · frontier · specialized)
  compatible        ├─ enforces per-task token budgets (429 when exhausted)
  client)           ├─ emits Execution Tier Bindings (contract-conformant)
                    └─ emits OTel GenAI usage telemetry per call
```

Callers name **tiers, never vendors** — the gateway overrides the model field with the tier's configured model, so which provider occupies a tier is a routing-table entry, not a client-side decision.

## Quickstart

```bash
cp gateway.config.example.json gateway.config.json   # edit tiers for your estate
npm start                                            # listens on :8787
```

Two surfaces, both native pass-through:

- `POST /v1/chat/completions` — OpenAI-compatible clients (`OPENAI_BASE_URL=http://localhost:8787/v1`)
- `POST /v1/messages` — Anthropic-surface clients, e.g. Claude Code (`ANTHROPIC_BASE_URL=http://localhost:8787`)

Attribution and routing via headers:

| Header | Meaning |
|---|---|
| `x-at-task-ref` | Task this call belongs to (budget + attribution key) |
| `x-at-tier` | Capability tier override; otherwise `defaultTier` |

Every response carries `x-at-tier`, `x-at-binding-ref`, `x-at-tokens-used`, and `x-at-budget-remaining`. `GET /at/usage?task=<ref>` reports a task's spend; `GET /healthz` is the liveness probe.

## What it emits

- `var/events/tier-bindings.jsonl` — one **Execution Tier Binding** per task+tier, conforming to the [autonomous-trust-contracts](https://github.com/commerce-trust-labs/autonomous-trust-contracts) v1 schema. The test suite validates emissions against the published schemas — this gateway is the first consumer of its own spec.
- `var/events/usage.jsonl` — per-call telemetry using **OpenTelemetry GenAI semantic-convention attribute keys** (`gen_ai.usage.input_tokens`, `gen_ai.request.model`, …) plus `at.*` attribution, ready to ship into an OTLP pipeline.

## Honest limitations (v1.2)

- **Surface-native routing only**: an OpenAI-surface request cannot be served by an Anthropic-surface tier (you get an explicit 502). Cross-surface translation is v1.3.
- **Streaming usage is best-effort**: the gateway currently buffers the whole SSE response before returning it, so clients do not see tokens arrive live. Token counts are recovered by scanning the event text.
- **Cached tokens are not counted on the Anthropic surface**: `cache_creation_input_tokens` and `cache_read_input_tokens` are ignored, so usage and budgets under-report when prompt caching is on.
- **In-memory budget ledger**: per-process, resets on restart. A durable ledger arrives with the confidence kernel.
- **No auth on the gateway itself**: deploy inside your trust boundary; the gateway concentrates prompts and code, and must be treated as sensitive infrastructure (see §8 of the reference architecture).
- **Fail-closed**: if the gateway is down, clients pointed at it stop. Decide your fallback posture deliberately before putting it in a critical path.

## Tests

```bash
npm test
```

Six end-to-end tests against mock upstreams: both surfaces, tier routing, cross-surface refusal, budget enforcement, contract conformance of emitted bindings, and telemetry attribution.

## Container

```bash
docker build -t autonomous-trust-gateway .
docker run -p 8787:8787 -v $PWD/gateway.config.json:/app/gateway.config.json autonomous-trust-gateway
```

---

Part of [Commerce Trust Labs](https://commercetrustlabs.org) — an independent personal research initiative. Apache-2.0.
