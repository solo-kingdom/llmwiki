import { Pool, type PoolClient, type PoolConfig } from "pg";

export type Db = Pool;

const DEFAULT_POOL_MAX = 10;
const MIN_POOL_MAX = 1;
const MAX_POOL_MAX = 100;

export function resolvePoolConfig(
  databaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): PoolConfig {
  const rawMax = Number.parseInt((env.PG_POOL_MAX ?? "").trim(), 10);
  const max = Number.isFinite(rawMax)
    ? Math.max(MIN_POOL_MAX, Math.min(MAX_POOL_MAX, rawMax))
    : DEFAULT_POOL_MAX;

  const rawTimeout = Number.parseInt((env.PG_STATEMENT_TIMEOUT_MS ?? "").trim(), 10);
  const statementTimeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : undefined;

  return {
    connectionString: databaseUrl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    ...(statementTimeout !== undefined ? { statement_timeout: statementTimeout } : {}),
  };
}

export function openDatabase(databaseUrl: string, env: NodeJS.ProcessEnv = process.env): Pool {
  return new Pool(resolvePoolConfig(databaseUrl, env));
}

/**
 * Execute a read-only query callback with a bounded `SET LOCAL statement_timeout`
 * so slow read endpoints cannot saturate the connection pool.
 */
export async function withReadTimeout<T>(
  pool: Pool,
  timeoutMs: number,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const safeMs = Math.max(100, Math.floor(timeoutMs));
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`SET LOCAL statement_timeout = ${safeMs}`);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function closeDatabase(pool: Pool): Promise<void> {
  await pool.end();
}
