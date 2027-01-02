import { logger } from "../logger.js";

const LOCK_THRESHOLD_MS = 5000;

export interface LockStats {
  path: string;
  waitMs: number;
  holdMs: number;
}

interface PageLock {
  locked: boolean;
  refCount: number;
  lockTime: number;
  waiters: Array<() => void>;
}

export class PageLockManager {
  private readonly locks = new Map<string, PageLock>();
  private readonly stats: LockStats[] = [];

  forSpace(spaceId: string): PageLockManager {
    const cleanSpace = spaceId.trim().toLowerCase();
    const parent = this;
    if (!cleanSpace) return parent;
    return {
      forSpace: (nextSpace: string) => parent.forSpace(nextSpace),
      lock: (path: string) => parent.lock(qualifySpaceLockPath(cleanSpace, path)),
      lockAll: (paths: string[]) =>
        parent.lockAll(paths.map((item) => qualifySpaceLockPath(cleanSpace, item))),
      activeLocks: () => parent.activeLocks(),
      statsSnapshot: () => parent.statsSnapshot(),
    } as PageLockManager;
  }

  async lock(path: string, spaceId?: string): Promise<() => void> {
    const qualified = spaceId ? qualifySpaceLockPath(spaceId, path) : path;
    const normalized = normalizePath(qualified);
    const waitStart = Date.now();
    let entry = this.locks.get(normalized);
    if (!entry) {
      entry = { locked: false, refCount: 0, lockTime: 0, waiters: [] };
      this.locks.set(normalized, entry);
    }
    entry.refCount += 1;

    if (entry.locked) {
      await new Promise<void>((resolve) => entry!.waiters.push(resolve));
    }
    entry.locked = true;
    entry.lockTime = Date.now();
    const waitMs = Date.now() - waitStart;
    if (waitMs > LOCK_THRESHOLD_MS) {
      logger.warn({ path: normalized, waitMs }, "page lock wait exceeded threshold");
    }
    this.pushStats({ path: normalized, waitMs, holdMs: 0 });

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const holdMs = Date.now() - entry!.lockTime;
      if (holdMs > LOCK_THRESHOLD_MS) {
        logger.warn({ path: normalized, holdMs }, "page lock hold exceeded threshold");
      }
      this.pushStats({ path: normalized, waitMs: 0, holdMs });
      entry!.refCount -= 1;
      const next = entry!.waiters.shift();
      if (next) {
        next();
        return;
      }
      entry!.locked = false;
      if (entry!.refCount <= 0) this.locks.delete(normalized);
    };
  }

  /**
   * Takes every lock in a stable order, so two jobs that overlap on several pages wait for each
   * other instead of deadlocking. The returned function releases all of them exactly once.
   */
  async lockAll(paths: string[], spaceId?: string): Promise<() => void> {
    const releases: Array<() => void> = [];
    const qualified = spaceId ? paths.map((p) => qualifySpaceLockPath(spaceId, p)) : paths;
    const unique = [...new Set(qualified.map(normalizePath))].sort();
    try {
      for (const normalized of unique) releases.push(await this.lock(normalized));
    } catch (error) {
      for (const release of releases.reverse()) release();
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const release of releases.reverse()) release();
    };
  }

  activeLocks(): string[] {
    return [...this.locks.keys()];
  }

  statsSnapshot(): LockStats[] {
    return [...this.stats];
  }

  private pushStats(item: LockStats): void {
    this.stats.push(item);
    if (this.stats.length > 256) this.stats.shift();
  }
}

function qualifySpaceLockPath(spaceId: string, value: string): string {
  const cleanSpace = spaceId.trim().toLowerCase();
  const cleanPath = normalizePath(value);
  return cleanSpace ? `${cleanSpace}:${cleanPath}` : cleanPath;
}

function normalizePath(value: string): string {
  return value.toLowerCase().replace(/^\/+/, "").replace(/\/+$/, "");
}

export { normalizePath };

/** Runs `critical` while holding every lock in `paths`. */
export async function withPageLocks<T>(
  manager: PageLockManager,
  paths: string[],
  critical: () => Promise<T>,
): Promise<T> {
  const release = await manager.lockAll(paths);
  try {
    return await critical();
  } finally {
    release();
  }
}

export interface AdvisoryLockClient {
  query(text: string, values?: unknown[]): Promise<unknown>;
  release(): void;
}

export interface AdvisoryLockPool<C extends AdvisoryLockClient = AdvisoryLockClient> {
  connect(): Promise<C>;
}

/**
 * Multi-instance safe page locking via PostgreSQL `pg_advisory_xact_lock`.
 * Acquires locks in sorted deterministic order inside a transaction and passes the
 * checked-out transaction `client` to `critical` so callers execute on the same
 * connection without borrowing a second pool connection (preventing pool deadlock).
 */
export async function withAdvisoryPageLocks<T, C extends AdvisoryLockClient = AdvisoryLockClient>(
  pool: AdvisoryLockPool<C>,
  spaceId: string,
  paths: string[],
  critical: (client: C) => Promise<T>,
): Promise<T> {
  const uniqueKeys = [
    ...new Set(paths.map((p) => `llmwiki:page:${qualifySpaceLockPath(spaceId, p)}`)),
  ].sort();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const key of uniqueKeys) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    }
    const result = await critical(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
