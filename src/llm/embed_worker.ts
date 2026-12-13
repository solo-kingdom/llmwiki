import { logger } from "../logger.js";
import type { Store } from "../store/interfaces.js";
import type { Client } from "./client.js";
import {
  backfillMissingEmbeddings,
  parseEnvBatchSize,
  parseSpaceFilter,
  type BackfillEmbeddingsResult,
} from "./embed_backfill.js";
import {
  embeddingClient,
  isAutoEmbeddingEnabled,
  isEmbeddingNotConfiguredError,
} from "./embeddings.js";
import type { EmbeddingSettings } from "./types.js";

const DEFAULT_POLL_INTERVAL_MS = 10_000;
const DEFAULT_WORKER_BATCH_SIZE = 16;
const DEFAULT_BASE_BACKOFF_MS = 30_000;
const DEFAULT_MAX_BACKOFF_MS = 5 * 60 * 1000;

export interface EmbeddingWorkerOptions {
  pollIntervalMs?: number;
  batchSize?: number;
  spaces?: string | string[] | null;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  resolveClient?: (db: Store) => Promise<{ client: Pick<Client, "embeddings">; settings: EmbeddingSettings }>;
}

export interface EmbeddingRunOutcome {
  status: "disabled" | "unconfigured" | "backed_off" | "idle" | "embedded" | "error";
  embedded: number;
  isolated?: number;
  spaces?: string[];
  error?: string;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export class EmbeddingWorker {
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly spaces: string[] | null;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;
  private readonly resolveClient: (
    db: Store,
  ) => Promise<{ client: Pick<Client, "embeddings">; settings: EmbeddingSettings }>;

  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private activeRun: Promise<EmbeddingRunOutcome> | null = null;
  private rerunRequested = false;
  private abortController: AbortController | null = null;
  private consecutiveFailures = 0;
  private nextRetryAt = 0;

  constructor(
    private readonly db: Store,
    options: EmbeddingWorkerOptions = {},
  ) {
    this.pollIntervalMs =
      options.pollIntervalMs ?? parsePositiveInt(process.env.LLMWIKI_EMBED_POLL_MS, DEFAULT_POLL_INTERVAL_MS);
    this.batchSize =
      options.batchSize ?? parseEnvBatchSize(process.env.LLMWIKI_EMBED_BATCH, DEFAULT_WORKER_BATCH_SIZE);
    this.spaces =
      options.spaces !== undefined
        ? parseSpaceFilter(options.spaces)
        : parseSpaceFilter(process.env.LLMWIKI_EMBED_SPACES);
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.now = options.now ?? Date.now;
    this.resolveClient = options.resolveClient ?? embeddingClient;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const interval = this.pollIntervalMs > 0 ? this.pollIntervalMs : DEFAULT_POLL_INTERVAL_MS;
    this.timer = setInterval(() => {
      void this.trigger();
    }, interval);
    this.timer.unref?.();
    void this.trigger();
  }

  stop(): void {
    this.running = false;
    this.rerunRequested = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abortController?.abort();
  }

  wake(options: { resetBackoff?: boolean } = {}): void {
    if (options.resetBackoff) {
      this.consecutiveFailures = 0;
      this.nextRetryAt = 0;
    }
    if (!this.running) return;
    void this.trigger();
  }

  async idle(): Promise<void> {
    while (this.activeRun) {
      await this.activeRun.catch(() => undefined);
    }
  }

  private trigger(): Promise<EmbeddingRunOutcome> | undefined {
    if (!this.running) return undefined;
    if (this.activeRun) {
      this.rerunRequested = true;
      return this.activeRun;
    }
    const run = this.executeCycle().finally(() => {
      if (this.activeRun === run) this.activeRun = null;
      if (this.running && this.rerunRequested) {
        this.rerunRequested = false;
        void this.trigger();
      }
    });
    this.activeRun = run;
    return run;
  }

  /** Runs a single convergence pass; exposed for deterministic unit tests. */
  async runOnce(): Promise<EmbeddingRunOutcome> {
    if (this.activeRun) return this.activeRun;
    const run = this.executeCycle().finally(() => {
      if (this.activeRun === run) this.activeRun = null;
    });
    this.activeRun = run;
    return run;
  }

  private async executeCycle(): Promise<EmbeddingRunOutcome> {
    const enabled = await isAutoEmbeddingEnabled(this.db);
    if (!enabled) {
      return { status: "disabled", embedded: 0 };
    }

    if (this.nextRetryAt > 0 && this.now() < this.nextRetryAt) {
      return { status: "backed_off", embedded: 0 };
    }

    const controller = new AbortController();
    this.abortController = controller;
    try {
      const result = await backfillMissingEmbeddings(this.db, {
        batchSize: this.batchSize,
        spaces: this.spaces,
        signal: controller.signal,
        shouldContinue: () => !controller.signal.aborted,
        resolveClient: this.resolveClient,
      });
      if (this.consecutiveFailures > 0) {
        logger.info(
          { model: result.model, embedded: result.total },
          "async embedding worker recovered after previous failures",
        );
      }
      this.consecutiveFailures = 0;
      this.nextRetryAt = 0;
      if (result.total > 0) {
        logger.info(
          {
            model: result.model,
            total: result.total,
            isolated: result.isolated,
            bySpace: result.bySpace,
          },
          "async embedded missing chunks",
        );
        return {
          status: "embedded",
          embedded: result.total,
          ...(result.isolated > 0 ? { isolated: result.isolated } : {}),
          spaces: result.spaces,
        };
      }
      return {
        status: "idle",
        embedded: 0,
        ...(result.isolated > 0 ? { isolated: result.isolated } : {}),
        spaces: result.spaces,
      };
    } catch (error) {
      if (controller.signal.aborted) {
        return { status: "idle", embedded: 0 };
      }
      if (isEmbeddingNotConfiguredError(error)) {
        this.consecutiveFailures = 0;
        this.nextRetryAt = 0;
        return { status: "unconfigured", embedded: 0 };
      }
      const message = error instanceof Error ? error.message : String(error);
      this.consecutiveFailures += 1;
      const delayMs = Math.min(
        this.maxBackoffMs,
        this.baseBackoffMs * 2 ** (this.consecutiveFailures - 1),
      );
      this.nextRetryAt = this.now() + delayMs;
      logger.warn(
        { error: message, failures: this.consecutiveFailures, retryInMs: delayMs },
        "async embedding pass failed; backing off",
      );
      return { status: "error", embedded: 0, error: message };
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }
}
