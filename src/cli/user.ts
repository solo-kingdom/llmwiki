import { hashPassword } from "../auth/password.js";
import { ensurePersonalSpaceForUser } from "../auth/provision.js";
import { resolveDatabaseUrl } from "../config.js";
import { openDatabase } from "../db/pool.js";
import { openStore } from "../store/postgres/db.js";
import type { UserRole } from "../store/types.js";

export async function runUserCreate(
  opts: { username: string; password: string; role?: string; displayName?: string; email?: string },
  databaseUrlFlag?: string,
): Promise<void> {
  const pool = openDatabase(resolveDatabaseUrl(databaseUrlFlag));
  const store = await openStore(pool);
  try {
    const role: UserRole = opts.role === "admin" ? "admin" : "member";
    const passwordHash = await hashPassword(opts.password);
    const created = await store.createUser!({
      username: opts.username,
      display_name: opts.displayName ?? opts.username,
      email: opts.email ?? "",
      password_hash: passwordHash,
      role,
      status: "active",
      allow_promote: role === "admin",
    });
    const user = await ensurePersonalSpaceForUser(store, created);
    console.log(JSON.stringify({ ok: true, user }, null, 2));
  } finally {
    await store.close();
  }
}

export async function runUserResetPassword(
  opts: { username: string; password: string },
  databaseUrlFlag?: string,
): Promise<void> {
  const pool = openDatabase(resolveDatabaseUrl(databaseUrlFlag));
  const store = await openStore(pool);
  try {
    const existing = await store.getUserByUsername!(opts.username);
    if (!existing) {
      throw new Error(`user not found: ${opts.username}`);
    }
    const passwordHash = await hashPassword(opts.password);
    const updated = await store.updateUser!(existing.id, {
      password_hash: passwordHash,
      bump_session_version: true,
    });
    console.log(JSON.stringify({ ok: true, user: updated }, null, 2));
  } finally {
    await store.close();
  }
}

export async function runUserList(databaseUrlFlag?: string): Promise<void> {
  const pool = openDatabase(resolveDatabaseUrl(databaseUrlFlag));
  const store = await openStore(pool);
  try {
    const users = await store.listUsers!();
    console.log(JSON.stringify({ users }, null, 2));
  } finally {
    await store.close();
  }
}
