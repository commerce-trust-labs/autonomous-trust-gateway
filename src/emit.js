import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const newId = (prefix) => `${prefix}_${randomBytes(6).toString("hex")}`;

export class Emitter {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }
  write(file, doc) {
    appendFileSync(join(this.dir, file), JSON.stringify(doc) + "\n");
    return doc;
  }
  /** Execution Tier Binding — conforms to autonomous-trust-contracts v1. */
  tierBinding({ taskRef, tier, tierDef, budgetTotal }) {
    return this.write("tier-bindings.jsonl", {
      contractVersion: "1.0.0",
      bindingId: newId("bind"),
      taskRef,
      tier,
      provider: tierDef.provider ?? new URL(tierDef.baseUrl).hostname,
      model: tierDef.model,
      tokenBudget: { total: budgetTotal },
      escalation: tierDef.escalation ?? { allowed: false },
      decidedAt: new Date().toISOString(),
      decidedBy: { type: "service", id: "svc:at-gateway" },
    });
  }
  /** OTel GenAI-semconv usage telemetry (not one of the seven contracts). */
  usage({ surface, tierDef, tier, taskRef, bindingRef, inputTokens, outputTokens, streamed, status }) {
    return this.write("usage.jsonl", {
      event: "gen_ai.client.inference",
      timestamp: new Date().toISOString(),
      "gen_ai.system": surface,
      "gen_ai.request.model": tierDef.model,
      "gen_ai.usage.input_tokens": inputTokens,
      "gen_ai.usage.output_tokens": outputTokens,
      "at.task_ref": taskRef,
      "at.tier": tier,
      "at.binding_ref": bindingRef,
      "at.streamed": streamed,
      "at.upstream_status": status,
    });
  }
}
