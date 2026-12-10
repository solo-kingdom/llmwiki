import { createHash, randomBytes } from "node:crypto";
import { RULES_SCAFFOLD_MD } from "../ingest/prompts.js";
import { logger } from "../logger.js";
import type { Store } from "../store/interfaces.js";
import {
  CONFIG_AUTH_AUTO_CREATE_PERSONAL_SPACE,
  CONFIG_AUTH_COOKIE_SECRET,
  DEFAULT_SPACE_ID,
  type UserRecord,
} from "../store/types.js";
import { hashPassword } from "./password.js";

export async function resolvePersistentCookieSecret(
  db: Store,
  token: string,
  fallbackSecret: string,
): Promise<Buffer> {
  const envSecret = process.env.LLMWIKI_SESSION_SECRET?.trim() ?? "";
  if (envSecret) {
    return createHash("sha256").update(`llmwiki-session-env-v1:${envSecret}`, "utf8").digest();
  }
  if (token) {
    return createHash("sha256").update(`llmwiki-session-v1:${token}`, "utf8").digest();
  }
  try {
    const existing = (await db.getConfig(CONFIG_AUTH_COOKIE_SECRET)).trim();
    if (existing) {
      return createHash("sha256").update(`llmwiki-session-cfg-v1:${existing}`, "utf8").digest();
    }
    const generated = randomBytes(32).toString("hex");
    await db.setConfig(CONFIG_AUTH_COOKIE_SECRET, generated);
    return createHash("sha256").update(`llmwiki-session-cfg-v1:${generated}`, "utf8").digest();
  } catch {
    return createHash("sha256").update(`llmwiki-session-dev-v1:${fallbackSecret}`, "utf8").digest();
  }
}

export async function isAutoCreatePersonalSpaceEnabled(db: Store): Promise<boolean> {
  try {
    const raw = (await db.getConfig(CONFIG_AUTH_AUTO_CREATE_PERSONAL_SPACE)).trim().toLowerCase();
    if (!raw) return true;
    return raw !== "false" && raw !== "0" && raw !== "off";
  } catch {
    return true;
  }
}

function sanitizeSpaceSlug(username: string): string {
  const cleaned = username
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 22);
  return cleaned ? `u-${cleaned}` : `u-${randomBytes(3).toString("hex")}`;
}

export async function ensurePersonalSpaceForUser(db: Store, user: UserRecord): Promise<UserRecord> {
  if (typeof db.createSpace !== "function" || typeof db.getSpace !== "function") {
    return user;
  }
  const enabled = await isAutoCreatePersonalSpaceEnabled(db);
  if (!enabled) {
    if (typeof db.upsertSpaceMember === "function") {
      const defaultSpace = await db.getSpace(DEFAULT_SPACE_ID);
      if (defaultSpace) {
        await db.upsertSpaceMember(DEFAULT_SPACE_ID, user.id, user.role === "admin" ? "admin" : "r").catch(
          () => undefined,
        );
      }
    }
    return user;
  }

  const baseId = sanitizeSpaceSlug(user.username);
  let targetId = baseId;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const existing = await db.getSpace(targetId);
    if (!existing) break;
    targetId = `${baseId.slice(0, 24)}-${randomBytes(2).toString("hex")}`;
  }

  try {
    await db.createSpace({
      id: targetId,
      name: `${user.display_name || user.username} 的空间`,
      description: `${user.username} 专属私有空间`,
      kind: "private",
      visibility: "private",
      allow_public: false,
      owner_user_id: user.id,
      structure_policy_mode: "enforce",
      rules: RULES_SCAFFOLD_MD,
    });
    if (typeof db.upsertSpaceMember === "function") {
      await db.upsertSpaceMember(targetId, user.id, "admin");
    }
    if (typeof db.updateUser === "function") {
      const updated = await db.updateUser(user.id, { default_space_id: targetId });
      if (updated) return updated;
    }
    return { ...user, default_space_id: targetId };
  } catch (error) {
    logger.warn({ error, userId: user.id }, "failed to auto-create personal space");
    return user;
  }
}

export async function bootstrapEnvAdmin(db: Store): Promise<UserRecord | null> {
  const username = process.env.LLMWIKI_ADMIN_USERNAME?.trim().toLowerCase() ?? "";
  const password = process.env.LLMWIKI_ADMIN_PASSWORD ?? "";
  if (!username || !password) return null;
  if (typeof db.countUsers !== "function" || typeof db.createUser !== "function") return null;

  const total = await db.countUsers();
  if (total > 0) return null;

  const passwordHash = await hashPassword(password);
  const created = await db.createUser({
    username,
    display_name: process.env.LLMWIKI_ADMIN_DISPLAY_NAME?.trim() || username,
    email: process.env.LLMWIKI_ADMIN_EMAIL?.trim() || "",
    password_hash: passwordHash,
    role: "admin",
    status: "active",
    allow_promote: true,
  });
  const finalized = await ensurePersonalSpaceForUser(db, created);
  logger.info({ username: finalized.username }, "bootstrapped initial admin user from environment");
  return finalized;
}
