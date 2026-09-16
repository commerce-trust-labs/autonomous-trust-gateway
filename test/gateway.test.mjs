import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { createGateway } from "../src/server.js";

// ── mock upstreams ───────────────────────────────────────────────
const openaiMock = http.createServer(async (req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    id: "chatcmpl-mock", object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content: "ok (openai mock)" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
  }));
});
const anthropicMock = http.createServer(async (req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    id: "msg-mock", type: "message", role: "assistant",
    content: [{ type: "text", text: "ok (anthropic mock)" }],
    usage: { input_tokens: 200, output_tokens: 55 },
  }));
});

const listen = (srv) => new Promise((r) => srv.listen(0, () => r(srv.address().port)));

let gateway, gwPort, eventsDir;

before(async () => {
  const oaPort = await listen(openaiMock);
  const anPort = await listen(anthropicMock);
  eventsDir = mkdtempSync(join(tmpdir(), "at-gw-"));
  const cfg = {
    port: 0,
    defaultTier: "enterprise",
    budgets: { defaultPerTaskTokens: 400 },
    eventsDir,
    tiers: {
      enterprise: { surface: "openai", baseUrl: `http://127.0.0.1:${oaPort}`, model: "enterprise-model-a", provider: "example-hosted" },
      frontier: { surface: "anthropic", baseUrl: `http://127.0.0.1:${anPort}`, model: "frontier-model-x", escalation: { allowed: true, toTier: "frontier", trigger: "risk or uncertainty" } },
    },
  };
  gateway = createGateway(cfg);
  gwPort = await listen(gateway);
});

after(() => { gateway.close(); openaiMock.close(); anthropicMock.close(); });

const call = (path, { headers = {}, body = {} } = {}) =>
  fetch(`http://127.0.0.1:${gwPort}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test("routes the OpenAI-compatible surface to the default tier and meters usage", async () => {
  const res = await call("/v1/chat/completions", {
    headers: { "x-at-task-ref": "task_e2e00001" },
    body: { model: "caller-model-ignored", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-at-tier"), "enterprise");
  assert.equal(res.headers.get("x-at-tokens-used"), "150");
  const out = await res.json();
  assert.equal(out.choices[0].message.content, "ok (openai mock)");
});

test("routes the Anthropic surface when the tier header names an anthropic tier", async () => {
  const res = await call("/v1/messages", {
    headers: { "x-at-task-ref": "task_e2e00002", "x-at-tier": "frontier" },
    body: { model: "caller-model-ignored", max_tokens: 64, messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-at-tier"), "frontier");
  assert.equal(res.headers.get("x-at-tokens-used"), "255");
});

test("rejects cross-surface routing with an honest 502", async () => {
  const res = await call("/v1/chat/completions", { headers: { "x-at-tier": "frontier" } });
  assert.equal(res.status, 502);
  const out = await res.json();
  assert.match(out.error.message, /cross-surface translation is roadmap/i);
});

test("enforces the per-task token budget with 429", async () => {
  const h = { "x-at-task-ref": "task_budget01" };
  const b = { messages: [] };
  assert.equal((await call("/v1/chat/completions", { headers: h, body: b })).status, 200); // 150
  assert.equal((await call("/v1/chat/completions", { headers: h, body: b })).status, 200); // 300
  assert.equal((await call("/v1/chat/completions", { headers: h, body: b })).status, 200); // 450 > 400 recorded post-paid
  const blocked = await call("/v1/chat/completions", { headers: h, body: b });
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error.message, /budget exhausted/);
});

test("emits one Execution Tier Binding per task+tier, conformant to the v1 contract schema", async () => {
  const lines = readFileSync(join(eventsDir, "tier-bindings.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const forTask = lines.filter((d) => d.taskRef === "task_e2e00001");
  assert.equal(forTask.length, 1, "binding emitted exactly once per task+tier");

  const schemaDir = join(process.cwd(), "node_modules", "autonomous-trust-contracts", "schemas", "v1");
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(JSON.parse(readFileSync(join(schemaDir, "common.schema.json"), "utf8")));
  const validate = ajv.compile(JSON.parse(readFileSync(join(schemaDir, "execution-tier-binding.schema.json"), "utf8")));
  for (const doc of lines) assert.ok(validate(doc), ajv.errorsText(validate.errors));
});

test("emits OTel GenAI usage telemetry with task and binding attribution", async () => {
  const lines = readFileSync(join(eventsDir, "usage.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const rec = lines.find((l) => l["at.task_ref"] === "task_e2e00002");
  assert.equal(rec.event, "gen_ai.client.inference");
  assert.equal(rec["gen_ai.usage.input_tokens"], 200);
  assert.equal(rec["gen_ai.usage.output_tokens"], 55);
  assert.equal(rec["gen_ai.request.model"], "frontier-model-x");
  assert.ok(rec["at.binding_ref"].startsWith("bind_"));
});
