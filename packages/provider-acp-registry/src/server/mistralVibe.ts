import type { AcpSessionRuntime } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  clampPercent,
  makeUsageLimits,
  makeUnavailableUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AcpRegistrySettings } from "../settings.ts";

export function isMistralVibe(settings: AcpRegistrySettings) {
  return settings.source === "local"
    ? /^(?:mistral-)?vibe(?:-acp)?(\.exe|\.cmd)?$/i.test(
        settings.commandPath.split(/[\\/]/).pop() ?? "",
      )
    : settings.agentId === "mistral-vibe";
}

const Account = Schema.Struct({
  status: Schema.String,
  plan: Schema.optional(Schema.NullOr(Schema.Struct({ kind: Schema.String }))),
  budget: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        usagePercentage: Schema.Finite,
        resetAt: Schema.optional(Schema.NullOr(Schema.String)),
        paygEnabled: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
});

const decodeAccount = Schema.decodeUnknownOption(Account);

// Vibe 3.2.4 exposes the monthly plan through ACP. usage_update is context size.
export const readMistralVibeUsage = Effect.fn("MistralVibe.readUsage")(function* (
  runtime: Pick<AcpSessionRuntime["Service"], "request">,
  sessionId: string,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const response = yield* runtime
    .request("_account/read", { sessionId })
    .pipe(Effect.timeout("5 seconds"), Effect.option);
  if (Option.isNone(response)) return undefined;
  const account = decodeAccount(response.value);
  if (Option.isNone(account)) return undefined;
  const { status, plan, budget } = account.value;
  if (status !== "ready") return undefined;
  if (plan?.kind === "api") {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
      message: "This Mistral API key is billed per use and has no Vibe plan allowance.",
    });
  }
  if (!budget) return undefined;
  const reset = budget.resetAt ? DateTime.make(budget.resetAt) : Option.none();
  return makeUsageLimits({
    checkedAt,
    windows: [
      {
        id: budget.paygEnabled ? "vibe_monthly_payg" : "vibe_monthly",
        kind: "monthly",
        label: budget.paygEnabled ? "Vibe monthly (paid overage)" : "Vibe monthly",
        usedPercent: clampPercent(budget.usagePercentage),
        ...(Option.isSome(reset) ? { resetsAt: DateTime.formatIso(reset.value) } : {}),
      },
    ],
  });
});
