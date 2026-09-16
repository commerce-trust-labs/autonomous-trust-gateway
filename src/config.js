import { readFileSync } from "node:fs";

const SURFACES = new Set(["openai", "anthropic"]);
const TIERS = new Set(["local", "enterprise", "frontier", "specialized"]);

export function loadConfig(path = process.env.AT_GATEWAY_CONFIG || "gateway.config.json") {
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  if (!cfg.tiers || Object.keys(cfg.tiers).length === 0) throw new Error("config: at least one tier is required");
  for (const [name, tier] of Object.entries(cfg.tiers)) {
    if (!TIERS.has(name)) throw new Error(`config: "${name}" is not a capability tier (${[...TIERS].join(", ")}) — tiers are capability classes, never vendors`);
    if (!tier.baseUrl) throw new Error(`config: tier "${name}" is missing baseUrl`);
    if (!SURFACES.has(tier.surface)) throw new Error(`config: tier "${name}" surface must be one of ${[...SURFACES].join(", ")}`);
    if (!tier.model) throw new Error(`config: tier "${name}" is missing model`);
  }
  if (!cfg.tiers[cfg.defaultTier]) throw new Error(`config: defaultTier "${cfg.defaultTier}" is not a configured tier`);
  cfg.port ??= 8787;
  cfg.budgets ??= {};
  cfg.budgets.defaultPerTaskTokens ??= 500000;
  cfg.eventsDir ??= "var/events";
  return cfg;
}
