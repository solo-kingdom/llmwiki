import {
  backfillMissingEmbeddings,
  DEFAULT_EMBED_BATCH_SIZE,
  parseEnvBatchSize,
  parseSpaceFilter,
} from "../llm/embed_backfill.js";
import { openCliStore } from "./workspace.js";

export interface RunEmbedOptions {
  batchSize?: number;
  spaces?: string | string[] | null;
  databaseUrl?: string;
}

export async function runEmbed(options: RunEmbedOptions = {}): Promise<void> {
  const batchSize =
    typeof options.batchSize === "number" && Number.isFinite(options.batchSize) && options.batchSize > 0
      ? Math.floor(options.batchSize)
      : parseEnvBatchSize(process.env.LLMWIKI_EMBED_BATCH, DEFAULT_EMBED_BATCH_SIZE);
  const spaces =
    options.spaces !== undefined
      ? parseSpaceFilter(options.spaces)
      : parseSpaceFilter(process.env.LLMWIKI_EMBED_SPACES);

  const store = await openCliStore(options.databaseUrl);
  try {
    const result = await backfillMissingEmbeddings(store, {
      batchSize,
      spaces,
      onBatch: ({ spaceId, spaceTotal, grandTotal }) => {
        console.error(`[${spaceId}] embedded ${spaceTotal} chunk(s) (total ${grandTotal})`);
      },
    });
    const summary = result.spaces.map((id) => `${id}=${result.bySpace[id] ?? 0}`).join(", ");
    console.log(
      `Embedded ${result.total} chunk(s) across ${result.spaces.length} space(s) [${summary}] with ${result.model}`,
    );
  } finally {
    await store.close();
  }
}
