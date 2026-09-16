import http from "node:http";
import { loadConfig } from "./config.js";
import { Emitter } from "./emit.js";

const SURFACE_BY_PATH = {
  "/v1/chat/completions": "openai",
  "/v1/messages": "anthropic",
};

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

/** Best-effort usage extraction. Non-stream: provider usage object.
 *  Stream (SSE): last-seen token counts in the event text. */
const extractUsage = (surface, text, streamed) => {
  if (!streamed) {
    try {
      const u = JSON.parse(text).usage ?? {};
      return surface === "openai"
        ? { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0 }
        : { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0 };
    } catch { return { input: 0, output: 0 }; }
  }
  const last = (re) => { let m, v = 0; while ((m = re.exec(text))) v = Number(m[1]); return v; };
  return surface === "openai"
    ? { input: last(/"prompt_tokens"\s*:\s*(\d+)/g), output: last(/"completion_tokens"\s*:\s*(\d+)/g) }
    : { input: last(/"input_tokens"\s*:\s*(\d+)/g), output: last(/"output_tokens"\s*:\s*(\d+)/g) };
};

export function createGateway(cfg) {
  const emitter = new Emitter(cfg.eventsDir);
  const ledger = new Map();    // taskRef -> tokens used
  const bindings = new Map();  // `${taskRef}:${tier}` -> bindingId

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://gateway");
      if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { ok: true });
      if (req.method === "GET" && url.pathname === "/at/usage") {
        const task = url.searchParams.get("task");
        return json(res, 200, task
          ? { taskRef: task, tokensUsed: ledger.get(task) ?? 0, budget: cfg.budgets.defaultPerTaskTokens }
          : { tasks: [...ledger].map(([taskRef, tokensUsed]) => ({ taskRef, tokensUsed })) });
      }

      const surface = SURFACE_BY_PATH[url.pathname];
      if (req.method !== "POST" || !surface) return json(res, 404, { error: { message: `no route for ${req.method} ${url.pathname}` } });

      const taskRef = req.headers["x-at-task-ref"] || "task_untracked";
      const tier = req.headers["x-at-tier"] || cfg.defaultTier;
      const tierDef = cfg.tiers[tier];
      if (!tierDef) return json(res, 400, { error: { message: `unknown tier "${tier}" — configured tiers: ${Object.keys(cfg.tiers).join(", ")}` } });
      if (tierDef.surface !== surface)
        return json(res, 502, { error: { message: `tier "${tier}" upstream speaks ${tierDef.surface}; this endpoint is ${surface}. Cross-surface translation is roadmap (v1.3).` } });

      const budget = cfg.budgets.defaultPerTaskTokens;
      const used = ledger.get(taskRef) ?? 0;
      if (used >= budget)
        return json(res, 429, { error: { message: `token budget exhausted for ${taskRef}: ${used}/${budget}. Escalate or raise the budget explicitly.` } }, { "x-at-tokens-used": String(used), "x-at-budget": String(budget) });

      const bindKey = `${taskRef}:${tier}`;
      if (!bindings.has(bindKey))
        bindings.set(bindKey, emitter.tierBinding({ taskRef, tier, tierDef, budgetTotal: budget }).bindingId);
      const bindingRef = bindings.get(bindKey);

      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      body.model = tierDef.model; // the tier decides the model; callers name tiers, not vendors
      const streamed = body.stream === true;

      const headers = { "content-type": "application/json" };
      const key = tierDef.apiKeyEnv ? process.env[tierDef.apiKeyEnv] : undefined;
      if (surface === "openai" && key) headers.authorization = `Bearer ${key}`;
      if (surface === "anthropic") {
        if (key) headers["x-api-key"] = key;
        headers["anthropic-version"] = req.headers["anthropic-version"] || "2023-06-01";
      }

      const upstream = await fetch(new URL(url.pathname, tierDef.baseUrl), {
        method: "POST", headers, body: JSON.stringify(body),
      });

      const text = await upstream.text();
      const usage = extractUsage(surface, text, streamed);
      const total = usage.input + usage.output;
      ledger.set(taskRef, used + total);
      emitter.usage({ surface, tierDef, tier, taskRef, bindingRef, inputTokens: usage.input, outputTokens: usage.output, streamed, status: upstream.status });

      res.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
        "x-at-tier": tier,
        "x-at-binding-ref": bindingRef,
        "x-at-tokens-used": String(used + total),
        "x-at-budget-remaining": String(Math.max(0, budget - used - total)),
      });
      res.end(text);
    } catch (err) {
      json(res, 500, { error: { message: `gateway error: ${err.message}` } });
    }
  });
}

if (process.argv[1] && process.argv[1].endsWith("server.js")) {
  const cfg = loadConfig();
  createGateway(cfg).listen(cfg.port, () => console.log(`autonomous-trust-gateway listening on :${cfg.port}`));
}
