import {
  createHarness,
  createPermissionHandlerForMode,
  type HarnixSettings,
  type HarnessDebugEvent,
  type HarnessProviderCredentials,
  type HarnessReasoningEffort,
  type HarnessStopReason,
  type HarnessTool,
} from "harnix";
import { llmMessagesForRecord, recordLLMRequest, recordLLMResponse } from "../ingest/job_events.js";
import type { JobRecorder } from "../ingest/types.js";
import {
  resolveContextWindow,
  resolveEffectiveSettingsMaxTokens,
  resolveModelMetadata,
  resolveTurnMaxTokens,
  type ResolvedModelMetadata,
  type TurnPurpose,
} from "../llm/model_limits.js";
import type { ToolExecutor, ToolLoopConfig } from "../llm/types.js";
import type { Store } from "../store/interfaces.js";
import { loadHarnixSettings, resolveProviderCredentials } from "./settings.js";

export interface IngestStepInput {
  step: string;
  purpose: TurnPurpose;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxTokens?: number;
  reasoningEffort?: HarnessReasoningEffort;
  tools?: ToolExecutor | null;
  toolLoopConfig?: ToolLoopConfig | null;
  recorder?: JobRecorder | null;
}

export interface IngestStepResult {
  text: string;
  stopReason: HarnessStopReason;
  truncated: boolean;
  maxTokensUsed: number;
}

export interface IngestRunner {
  readonly model: string;
  runStep(input: IngestStepInput): Promise<IngestStepResult>;
  runTextTurn(input: Omit<IngestStepInput, "tools" | "toolLoopConfig">): Promise<IngestStepResult>;
}

export interface HarnixIngestRunnerOptions {
  kind: "native" | "pi";
  settings: HarnixSettings;
  provider: HarnessProviderCredentials;
  modelMeta: ResolvedModelMetadata;
}

function normalizeCallKey(name: string, args: Record<string, unknown>): string {
  const normalizedName = name.trim().toLowerCase();
  return `${normalizedName}:${stableStringify(args)}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function truncateText(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max)}…`;
}

/**
 * Executes background ingest, repair, merge, and sanitization steps through
 * the unified Harnix runtime, preserving tool deduplication, exhaustion
 * synthesis, and JobRecorder observability.
 */
export class HarnixIngestRunner implements IngestRunner {
  readonly model: string;

  constructor(private readonly options: HarnixIngestRunnerOptions) {
    this.model = options.provider.model;
  }

  async runTextTurn(
    input: Omit<IngestStepInput, "tools" | "toolLoopConfig">,
  ): Promise<IngestStepResult> {
    return this.runStep({
      ...input,
      tools: null,
      toolLoopConfig: { maxRounds: 0, maxToolCallsPerRound: 0 },
    });
  }

  async runStep(input: IngestStepInput): Promise<IngestStepResult> {
    const { kind, settings, provider, modelMeta } = this.options;
    const explicitOverride = resolveEffectiveSettingsMaxTokens(kind, settings);
    const maxTokensUsed =
      input.maxTokens ??
      resolveTurnMaxTokens({
        purpose: input.purpose,
        modelMeta,
        explicitOverride,
      });

    const boundEffort =
      kind === "pi" ? settings.pi.reasoningEffort : settings.native.reasoningEffort;
    const reasoningEffort: HarnessReasoningEffort =
      input.reasoningEffort ?? boundEffort ?? "low";

    const recorder = input.recorder ?? null;
    recordLLMRequest(
      recorder,
      input.step,
      this.model,
      llmMessagesForRecord([
        { role: "system", content: input.systemPrompt },
        { role: "user", content: input.userPrompt },
      ]),
      input.temperature,
      maxTokensUsed,
    );

    const started = Date.now();
    const useTools =
      Boolean(input.tools) &&
      (input.toolLoopConfig?.maxRounds ?? 0) > 0;
    const rawTools = useTools && input.tools ? await input.tools.listTools() : [];
    const seenCalls = new Set<string>();
    const pendingRoundCalls: Array<Record<string, unknown>> = [];
    let currentTurn = 1;

    const maxRounds = useTools ? Math.max(1, input.toolLoopConfig?.maxRounds ?? 4) : 1;
    const maxCallsPerRound = useTools
      ? Math.max(1, input.toolLoopConfig?.maxToolCallsPerRound ?? 4)
      : 1;

    const harnessTools: HarnessTool[] =
      useTools && input.tools
        ? rawTools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters ?? { type: "object", properties: {} },
            execute: async (args) => {
              const callKey = normalizeCallKey(tool.name, args);
              const callStarted = Date.now();
              const argsJson = JSON.stringify(args);
              let output: string;
              let deduped = false;
              let execError = "";

              if (seenCalls.has(callKey)) {
                deduped = true;
                output =
                  `Notice: identical call ${tool.name}(${truncateText(argsJson, 160)}) was already executed earlier in this loop. ` +
                  `Reuse the previous result and stop calling tools once you have enough information.`;
              } else {
                seenCalls.add(callKey);
                try {
                  output = await input.tools!.execute(tool.name, argsJson);
                } catch (error) {
                  execError = error instanceof Error ? error.message : String(error);
                  output = `tool error: ${execError}`;
                }
              }

              pendingRoundCalls.push({
                name: tool.name,
                arguments: truncateText(argsJson, 300),
                result_chars: [...output].length,
                duration_ms: Date.now() - callStarted,
                ...(deduped ? { deduped: true } : {}),
                ...(execError ? { error: execError } : { result_preview: truncateText(output, 240) }),
              });

              return {
                content: output,
                isError: Boolean(execError),
              };
            },
          }))
        : [];

    const flushRound = (turn: number) => {
      if (pendingRoundCalls.length === 0) return;
      const calls = pendingRoundCalls.splice(0, pendingRoundCalls.length);
      const remaining = Math.max(0, maxRounds - turn);
      recorder?.record(
        input.step,
        "tool_round",
        `round ${turn}/${maxRounds}: ${calls.map((c) => String(c.name ?? "")).join(", ")}`,
        {
          round: turn,
          max_rounds: maxRounds,
          remaining_rounds: remaining,
          calls,
        },
      );
    };

    const effectiveSettings: HarnixSettings =
      kind === "pi"
        ? {
            ...settings,
            pi: {
              ...settings.pi,
              maxTokens: maxTokensUsed,
              contextWindow: resolveContextWindow(modelMeta, settings.pi.contextWindow),
              reasoningEffort,
            },
          }
        : {
            ...settings,
            native: {
              ...settings.native,
              maxTokens: maxTokensUsed,
              reasoningEffort,
            },
          };

    const harness = createHarness({
      kind,
      settings: effectiveSettings,
      provider,
      defaultTools: harnessTools,
    });

    const timeoutMs =
      kind === "pi" ? settings.pi.timeoutMs : settings.native.timeoutMs;
    const onPermission = createPermissionHandlerForMode("allow_all");
    const onDebug = (event: HarnessDebugEvent) => {
      if (event.phase === "llm_request" && event.payload?.turn) {
        flushRound(currentTurn);
        currentTurn = Number(event.payload.turn);
      }
    };

    let result = await harness.run(
      {
        input: input.userPrompt,
        systemPrompt: input.systemPrompt,
        tools: harnessTools,
        temperature: input.temperature,
        maxTokens: maxTokensUsed,
        reasoningEffort,
        parallelToolCalls: harnessTools.length > 0,
        limits: {
          maxTurns: maxRounds,
          maxToolCalls: maxRounds * maxCallsPerRound,
          maxToolCallsPerTurn: maxCallsPerRound,
          timeoutMs,
        },
      },
      { onPermission, onDebug },
    );
    flushRound(currentTurn);

    if (
      useTools &&
      result.stopReason === "max_turns" &&
      (result.usage.toolCalls ?? 0) > 0
    ) {
      recorder?.record(
        input.step,
        "warn",
        `tool loop reached max rounds (${maxRounds}); forcing final tool-free synthesis`,
        {
          max_rounds: maxRounds,
          executed_calls: result.usage.toolCalls ?? 0,
        },
      );
      const synthesisResult = await harness.run(
        {
          systemPrompt: input.systemPrompt,
          history: result.messages,
          input: `工具调用轮次已达上限（${maxRounds} 轮）。请停止继续调用工具，立即基于前面已查询到的所有信息按要求格式输出最终结果。`,
          tools: [],
          temperature: input.temperature,
          maxTokens: maxTokensUsed,
          reasoningEffort,
          limits: { maxTurns: 1, timeoutMs },
        },
        { onPermission },
      );
      if (!synthesisResult.text.trim()) {
        throw new Error(`tool loop exceeded max rounds (${maxRounds})`);
      }
      result = synthesisResult;
    } else if (useTools && result.stopReason === "max_turns" && !result.text.trim()) {
      throw new Error(`tool loop exceeded max rounds (${maxRounds})`);
    }

    const truncated = result.stopReason === "max_tokens";
    if (truncated) {
      recorder?.record(input.step, "warn", "LLM response truncated at max_tokens", {
        stop_reason: result.stopReason,
        max_tokens: maxTokensUsed,
        char_count: result.text.length,
      });
    }
    recordLLMResponse(recorder, input.step, result.text, Date.now() - started);

    return {
      text: result.text,
      stopReason: result.stopReason,
      truncated,
      maxTokensUsed,
    };
  }
}

export async function createIngestRunnerFromInstance(
  db: Store,
  instanceId: string,
  model: string,
): Promise<HarnixIngestRunner> {
  const [settings, provider, modelMeta] = await Promise.all([
    loadHarnixSettings(db),
    resolveProviderCredentials(db, instanceId, model),
    resolveModelMetadata(db, instanceId, model),
  ]);
  const kind: "native" | "pi" = settings.defaultKind === "pi" ? "pi" : "native";
  return new HarnixIngestRunner({
    kind,
    settings,
    provider,
    modelMeta,
  });
}
