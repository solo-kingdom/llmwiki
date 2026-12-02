import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { defaultHarnixSettings } from "harnix";
import type { JobRecorder } from "../ingest/types.js";
import type { ToolExecutor } from "../llm/types.js";
import type { Store } from "../store/interfaces.js";
import { CONFIG_HARNIX_SETTINGS } from "./settings.js";
import { HarnixIngestRunner, createIngestRunnerFromInstance } from "./ingest_runner.js";

function startServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => handler(req, Buffer.concat(chunks).toString("utf8"), res));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("expected TCP address");
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function sendAnthropicSse(res: http.ServerResponse, text: string, stopReason = "end_turn"): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const events = [
    ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: "MiniMax-M2.5", stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } }],
    ["message_stop", { type: "message_stop" }],
  ] as const;
  for (const [ev, data] of events) {
    res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  res.end();
}

function sendOpenAiTextSse(res: http.ServerResponse, text: string, finishReason = "stop"): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({
      id: "c1",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({
      id: "c1",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

function sendOpenAiToolCallSse(
  res: http.ServerResponse,
  callId: string,
  name: string,
  argsJson: string,
): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({
      id: "c_tool",
      object: "chat.completion.chunk",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name, arguments: argsJson },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({
      id: "c_tool",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

describe("HarnixIngestRunner", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("sends output_config.effort=low without thinking.disabled and dynamic max_tokens for MiniMax Anthropic", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const srv = await startServer((_req, body, res) => {
      requests.push(JSON.parse(body) as Record<string, unknown>);
      sendAnthropicSse(res, "plan-ok");
    });
    cleanups.push(() => srv.close());

    const runner = new HarnixIngestRunner({
      kind: "native",
      settings: defaultHarnixSettings(),
      provider: {
        kind: "anthropic",
        baseUrl: `${srv.url}/minimaxi.com/anthropic`,
        apiKey: "sk-test",
        model: "MiniMax-M2.5",
      },
      modelMeta: {
        contextLimit: 200_000,
        outputLimit: 65_536,
        reasoning: true,
        source: "db_catalog",
      },
    });

    const result = await runner.runTextTurn({
      step: "plan",
      purpose: "plan",
      systemPrompt: "sys",
      userPrompt: "usr",
      temperature: 0.2,
    });

    expect(result.text).toBe("plan-ok");
    expect(result.truncated).toBe(false);
    expect(result.maxTokensUsed).toBe(32_768);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.["max_tokens"]).toBe(32_768);
    expect(requests[0]?.["output_config"]).toEqual({ effort: "low" });
    expect(requests[0]?.["thinking"]).toBeUndefined();
  });

  it("deduplicates identical tool calls and records tool_round events", async () => {
    let turn = 0;
    const srv = await startServer((_req, _body, res) => {
      turn += 1;
      if (turn <= 2) {
        sendOpenAiToolCallSse(res, `call_${turn}`, "read_page", '{"path":"a.md"}');
      } else {
        sendOpenAiTextSse(res, "final-analysis");
      }
    });
    cleanups.push(() => srv.close());

    let executeCount = 0;
    const executor: ToolExecutor = {
      listTools: async () => [
        {
          name: "read_page",
          description: "Read a wiki page",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
      execute: async () => {
        executeCount += 1;
        return "page-content";
      },
    };

    const events: Array<{ step: string; phase: string; message: string; payload: Record<string, unknown> | null }> = [];
    const recorder: JobRecorder = {
      record: (step, phase, message, payload) => {
        events.push({ step, phase, message, payload });
      },
    };

    const runner = new HarnixIngestRunner({
      kind: "native",
      settings: defaultHarnixSettings(),
      provider: {
        kind: "openai",
        baseUrl: `${srv.url}/v1`,
        apiKey: "sk-test",
        model: "gpt-test",
      },
      modelMeta: {
        contextLimit: 128_000,
        outputLimit: 32_768,
        reasoning: false,
        source: "db_catalog",
      },
    });

    const res = await runner.runStep({
      step: "analysis",
      purpose: "analysis",
      systemPrompt: "sys",
      userPrompt: "usr",
      temperature: 0.2,
      tools: executor,
      toolLoopConfig: { maxRounds: 4, maxToolCallsPerRound: 4 },
      recorder,
    });

    expect(res.text).toBe("final-analysis");
    expect(executeCount).toBe(1);
    const toolRoundEvents = events.filter((e) => e.phase === "tool_round");
    expect(toolRoundEvents.length).toBeGreaterThanOrEqual(2);
  });

  it("triggers a final tool-free synthesis turn when max_turns is exhausted", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    let turn = 0;
    const srv = await startServer((_req, body, res) => {
      turn += 1;
      requestBodies.push(JSON.parse(body) as Record<string, unknown>);
      if (turn === 1) {
        sendOpenAiToolCallSse(res, "call_1", "read_page", '{"path":"a.md"}');
      } else {
        sendOpenAiTextSse(res, "synthesized-output");
      }
    });
    cleanups.push(() => srv.close());

    const executor: ToolExecutor = {
      listTools: async () => [
        {
          name: "read_page",
          description: "Read a wiki page",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
      execute: async () => "page-content",
    };

    const events: Array<{ step: string; phase: string; message: string }> = [];
    const recorder: JobRecorder = {
      record: (step, phase, message) => {
        events.push({ step, phase, message });
      },
    };

    const runner = new HarnixIngestRunner({
      kind: "native",
      settings: defaultHarnixSettings(),
      provider: {
        kind: "openai",
        baseUrl: `${srv.url}/v1`,
        apiKey: "sk-test",
        model: "gpt-test",
      },
      modelMeta: {
        contextLimit: 128_000,
        outputLimit: 32_768,
        reasoning: false,
        source: "db_catalog",
      },
    });

    const res = await runner.runStep({
      step: "plan",
      purpose: "plan",
      systemPrompt: "sys",
      userPrompt: "usr",
      temperature: 0.2,
      tools: executor,
      toolLoopConfig: { maxRounds: 1, maxToolCallsPerRound: 4 },
      recorder,
    });

    expect(res.text).toBe("synthesized-output");
    expect(requestBodies).toHaveLength(2);
    expect(requestBodies[0]?.["tools"]).toBeDefined();
    expect(requestBodies[1]?.["tools"]).toBeUndefined();
    expect(events.some((e) => e.phase === "warn" && e.message.includes("forcing final tool-free synthesis"))).toBe(true);
  });

  it("records a warn event and sets truncated=true when stopReason is max_tokens", async () => {
    const srv = await startServer((_req, _body, res) => {
      sendAnthropicSse(res, "partial-output", "max_tokens");
    });
    cleanups.push(() => srv.close());

    const events: Array<{ step: string; phase: string; message: string; payload: Record<string, unknown> | null }> = [];
    const recorder: JobRecorder = {
      record: (step, phase, message, payload) => {
        events.push({ step, phase, message, payload });
      },
    };

    const runner = new HarnixIngestRunner({
      kind: "native",
      settings: defaultHarnixSettings(),
      provider: {
        kind: "anthropic",
        baseUrl: `${srv.url}/minimaxi.com/anthropic`,
        apiKey: "sk-test",
        model: "MiniMax-M2.5",
      },
      modelMeta: {
        contextLimit: 200_000,
        outputLimit: 65_536,
        reasoning: true,
        source: "db_catalog",
      },
    });

    const res = await runner.runTextTurn({
      step: "generation",
      purpose: "generation",
      systemPrompt: "sys",
      userPrompt: "usr",
      temperature: 0.2,
      recorder,
    });

    expect(res.truncated).toBe(true);
    expect(res.stopReason).toBe("max_tokens");
    expect(events.some((e) => e.step === "generation" && e.phase === "warn")).toBe(true);
  });

  it("createIngestRunnerFromInstance falls back to native when defaultKind is acp", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const srv = await startServer((_req, body, res) => {
      requests.push(JSON.parse(body) as Record<string, unknown>);
      sendOpenAiTextSse(res, "from-native-fallback");
    });
    cleanups.push(() => srv.close());

    const store = {
      getConfig: async (key: string) =>
        key === CONFIG_HARNIX_SETTINGS
          ? JSON.stringify({ version: 1, defaultKind: "acp" })
          : "",
      getProviderInstance: async () => ({
        id: "inst_1",
        name: "Test",
        catalog_id: "openai",
        api_format: "openai",
        api_key: "sk-test",
        base_url: `${srv.url}/v1`,
        models: ["gpt-test"],
        created_at: "",
        updated_at: "",
      }),
      listModelsByProvider: async () => [
        {
          provider_id: "openai",
          model_id: "gpt-test",
          name: "GPT Test",
          family: "gpt",
          context_limit: 128_000,
          output_limit: 32_768,
          cost_input: 0,
          cost_output: 0,
          reasoning: false,
          tool_call: true,
          attachment: false,
          modalities: "text",
        },
      ],
      listProviders: async () => [],
      getProviderInfo: async () => null,
    } as unknown as Store;

    const runner = await createIngestRunnerFromInstance(store, "inst_1", "gpt-test");
    const res = await runner.runTextTurn({
      step: "merge",
      purpose: "merge",
      systemPrompt: "sys",
      userPrompt: "usr",
      temperature: 0.2,
    });

    expect(res.text).toBe("from-native-fallback");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.["max_tokens"]).toBe(32_768);
  });
});
