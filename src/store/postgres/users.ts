import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { UserStore } from "../interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type SpaceMemberRecord,
  type SpaceRole,
  type UserIdentityRecord,
  type UserRecord,
  type UserRole,
  type UserStatus,
  type UserWithSecret,
} from "../types.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows } from "./sql.js";

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

export class UserValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserValidationError";
  }
}

export class UserConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserConflictError";
  }
}

export class UserNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserNotFoundError";
  }
}

export function validateUsername(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(clean)) {
    throw new UserValidationError(
      "username must be 2-32 chars of lowercase letters, digits, '.', '_' or '-', starting with letter or digit",
    );
  }
  return clean;
}

const USER_SELECT = `
  id, username, display_name, email, password_hash, role, status,
  default_space_id, allow_promote, session_version, last_login_at,
  created_at, updated_at`;

function scanUserWithSecret(row: unknown[]): UserWithSecret {
  const passwordHash = asString(row[4]);
  const roleRaw = asString(row[5]);
  const statusRaw = asString(row[6]);
  return {
    id: asString(row[0]),
    username: asString(row[1]),
    display_name: asString(row[2]),
    email: asString(row[3]),
    password_hash: passwordHash,
    role: roleRaw === "admin" ? "admin" : "member",
    status: statusRaw === "disabled" ? "disabled" : "active",
    default_space_id: asString(row[7]) || DEFAULT_SPACE_ID,
    allow_promote: Boolean(row[8]),
    session_version: asNumber(row[9]) || 1,
    has_password: passwordHash.trim() !== "",
    last_login_at: row[10] == null || asString(row[10]).trim() === "" ? null : asUtcTimestamp(row[10]),
    created_at: asUtcTimestamp(row[11]),
    updated_at: asUtcTimestamp(row[12]),
  };
}

export function toPublicUser(user: UserWithSecret): UserRecord {
  const { password_hash: _ignored, ...rest } = user;
  return rest;
}

function scanIdentity(row: unknown[]): UserIdentityRecord {
  return {
    id: asString(row[0]),
    user_id: asString(row[1]),
    provider_id: asString(row[2]),
    subject: asString(row[3]),
    username: asString(row[4]),
    email: asString(row[5]),
    avatar_url: asString(row[6]),
    created_at: asUtcTimestamp(row[7]),
    updated_at: asUtcTimestamp(row[8]),
  };
}

function scanSpaceMember(row: unknown[]): SpaceMemberRecord {
  const roleRaw = asString(row[2]);
  const role: SpaceRole = roleRaw === "admin" || roleRaw === "rw" ? roleRaw : "r";
  const userRoleRaw = row[6] == null ? "" : asString(row[6]);
  const userStatusRaw = row[7] == null ? "" : asString(row[7]);
  return {
    space_id: asString(row[0]),
    user_id: asString(row[1]),
    role,
    ...(row[3] != null ? { username: asString(row[3]) } : {}),
    ...(row[4] != null ? { display_name: asString(row[4]) } : {}),
    ...(row[5] != null ? { email: asString(row[5]) } : {}),
    ...(userRoleRaw ? { user_role: userRoleRaw === "admin" ? "admin" : "member" } : {}),
    ...(userStatusRaw ? { user_status: userStatusRaw === "disabled" ? "disabled" : "active" } : {}),
    created_at: asUtcTimestamp(row[8]),
    updated_at: asUtcTimestamp(row[9]),
  };
}

export function usersRepo(pool: Pool): Required<UserStore> {
  return {
    async countUsers(): Promise<number> {
      const row = await queryOne<unknown[]>(pool, `SELECT COUNT(*)::int FROM users`);
      return row ? asNumber(row[0]) : 0;
    },

    async countActiveAdmins(): Promise<number> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT COUNT(*)::int FROM users WHERE role = 'admin' AND status = 'active'`,
      );
      return row ? asNumber(row[0]) : 0;
    },

    async listUsers(): Promise<UserRecord[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${USER_SELECT} FROM users ORDER BY created_at ASC, id ASC`,
      );
      return rows.map((row) => toPublicUser(scanUserWithSecret(row)));
    },

    async getUserById(id: string): Promise<UserWithSecret | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${USER_SELECT} FROM users WHERE id = $1`,
        [id],
      );
      return row ? scanUserWithSecret(row) : null;
    },

    async getUserByUsername(username: string): Promise<UserWithSecret | null> {
      const clean = username.trim().toLowerCase();
      if (!clean) return null;
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${USER_SELECT} FROM users WHERE username = $1`,
        [clean],
      );
      return row ? scanUserWithSecret(row) : null;
    },

    async createUser(input): Promise<UserRecord> {
      const username = validateUsername(input.username);
      const existing = await this.getUserByUsername(username);
      if (existing) {
        throw new UserConflictError(`username already exists: ${username}`);
      }
      const id = input.id?.trim() || randomUUID();
      const displayName = (input.display_name ?? "").trim() || username;
      const email = (input.email ?? "").trim();
      const role: UserRole = input.role === "admin" ? "admin" : "member";
      const status: UserStatus = input.status === "disabled" ? "disabled" : "active";
      const defaultSpaceId = (input.default_space_id ?? "").trim() || DEFAULT_SPACE_ID;
      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO users (
          id, username, display_name, email, password_hash, role, status,
          default_space_id, allow_promote, session_version, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, ${NOW_TEXT}, ${NOW_TEXT})
        RETURNING ${USER_SELECT}`,
        [
          id,
          username,
          displayName,
          email,
          input.password_hash ?? "",
          role,
          status,
          defaultSpaceId,
          Boolean(input.allow_promote),
        ],
      );
      if (!row) throw new Error("failed to create user");
      return toPublicUser(scanUserWithSecret(row));
    },

    async updateUser(id, patch): Promise<UserRecord | null> {
      const existing = await this.getUserById(id);
      if (!existing) return null;

      const sets: string[] = [];
      const args: unknown[] = [];
      const push = (col: string, val: unknown) => {
        args.push(val);
        sets.push(`${col} = $${args.length}`);
      };

      if (patch.display_name !== undefined) {
        const clean = patch.display_name.trim();
        if (!clean) throw new UserValidationError("display_name cannot be empty");
        push("display_name", clean);
      }
      if (patch.email !== undefined) push("email", patch.email.trim());
      if (patch.password_hash !== undefined) push("password_hash", patch.password_hash);
      if (patch.role !== undefined) push("role", patch.role === "admin" ? "admin" : "member");
      if (patch.status !== undefined) push("status", patch.status === "disabled" ? "disabled" : "active");
      if (patch.default_space_id !== undefined) {
        push("default_space_id", patch.default_space_id.trim() || DEFAULT_SPACE_ID);
      }
      if (patch.allow_promote !== undefined) push("allow_promote", Boolean(patch.allow_promote));
      if (patch.bump_session_version) {
        sets.push(`session_version = session_version + 1`);
      }

      if (sets.length === 0) return toPublicUser(existing);
      sets.push(`updated_at = ${NOW_TEXT}`);
      args.push(id);
      const row = await queryOne<unknown[]>(
        pool,
        `UPDATE users SET ${sets.join(", ")} WHERE id = $${args.length} RETURNING ${USER_SELECT}`,
        args,
      );
      return row ? toPublicUser(scanUserWithSecret(row)) : null;
    },

    async deleteUser(id: string): Promise<boolean> {
      const count = await exec(pool, `DELETE FROM users WHERE id = $1`, [id]);
      return count > 0;
    },

    async touchUserLogin(id: string): Promise<void> {
      await exec(pool, `UPDATE users SET last_login_at = ${NOW_TEXT} WHERE id = $1`, [id]);
    },

    async listUserSpaceRoles(userId: string): Promise<Record<string, SpaceRole>> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT space_id, role FROM space_members WHERE user_id = $1`,
        [userId],
      );
      const roles: Record<string, SpaceRole> = {};
      for (const row of rows) {
        const spaceId = asString(row[0]);
        const roleRaw = asString(row[1]);
        if (spaceId && (roleRaw === "r" || roleRaw === "rw" || roleRaw === "admin")) {
          roles[spaceId] = roleRaw;
        }
      }
      return roles;
    },

    async listSpaceMembers(spaceId: string): Promise<SpaceMemberRecord[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT m.space_id, m.user_id, m.role, u.username, u.display_name, u.email, u.role, u.status, m.created_at, m.updated_at
         FROM space_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.space_id = $1
         ORDER BY m.created_at ASC, u.username ASC`,
        [spaceId],
      );
      return rows.map(scanSpaceMember);
    },

    async upsertSpaceMember(spaceId: string, userId: string, role: SpaceRole): Promise<SpaceMemberRecord> {
      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO space_members (space_id, user_id, role, created_at, updated_at)
         VALUES ($1, $2, $3, ${NOW_TEXT}, ${NOW_TEXT})
         ON CONFLICT (space_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = ${NOW_TEXT}
         RETURNING space_id, user_id, role, NULL, NULL, NULL, NULL, NULL, created_at, updated_at`,
        [spaceId, userId, role],
      );
      if (!row) throw new Error("failed to upsert space member");
      return scanSpaceMember(row);
    },

    async deleteSpaceMember(spaceId: string, userId: string): Promise<boolean> {
      const count = await exec(
        pool,
        `DELETE FROM space_members WHERE space_id = $1 AND user_id = $2`,
        [spaceId, userId],
      );
      return count > 0;
    },

    async listUserIdentities(userId: string): Promise<UserIdentityRecord[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT id, user_id, provider_id, subject, username, email, avatar_url, created_at, updated_at
         FROM user_identities
         WHERE user_id = $1
         ORDER BY created_at ASC`,
        [userId],
      );
      return rows.map(scanIdentity);
    },

    async findUserIdentity(providerId: string, subject: string): Promise<UserIdentityRecord | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT id, user_id, provider_id, subject, username, email, avatar_url, created_at, updated_at
         FROM user_identities
         WHERE provider_id = $1 AND subject = $2`,
        [providerId, subject],
      );
      return row ? scanIdentity(row) : null;
    },

    async createUserIdentity(input): Promise<UserIdentityRecord> {
      const id = input.id?.trim() || randomUUID();
      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO user_identities (
          id, user_id, provider_id, subject, username, email, avatar_url, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, ${NOW_TEXT}, ${NOW_TEXT})
        RETURNING id, user_id, provider_id, subject, username, email, avatar_url, created_at, updated_at`,
        [
          id,
          input.user_id,
          input.provider_id,
          input.subject,
          input.username ?? "",
          input.email ?? "",
          input.avatar_url ?? "",
        ],
      );
      if (!row) throw new Error("failed to create user identity");
      return scanIdentity(row);
    },

    async deleteUserIdentity(id: string, userId?: string): Promise<boolean> {
      if (userId) {
        const count = await exec(
          pool,
          `DELETE FROM user_identities WHERE id = $1 AND user_id = $2`,
          [id, userId],
        );
        return count > 0;
      }
      const count = await exec(pool, `DELETE FROM user_identities WHERE id = $1`, [id]);
      return count > 0;
    },
  };
}
