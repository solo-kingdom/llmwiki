import type { Context } from "hono";
import { record } from "../activity/index.js";
import { hashPassword, validatePassword } from "../auth/password.js";
import { ensurePersonalSpaceForUser } from "../auth/provision.js";
import { getAuthContext } from "../server/auth.js";
import { UserConflictError, UserValidationError } from "../store/postgres/users.js";
import type { SpaceRole, UserRole, UserStatus } from "../store/types.js";
import { getID, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

const VALID_SPACE_ROLES = new Set<SpaceRole>(["r", "rw", "admin"]);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

export function usersApi(ctx: ApiContext) {
  return {
    async listUsers(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      if (typeof ctx.db.listUsers !== "function") {
        return writeError(c, 501, "user management is not supported by this store");
      }
      try {
        const users = await ctx.db.listUsers();
        const enriched = await Promise.all(
          users.map(async (u) => {
            const space_roles =
              typeof ctx.db.listUserSpaceRoles === "function"
                ? await ctx.db.listUserSpaceRoles(u.id)
                : {};
            const identities =
              typeof ctx.db.listUserIdentities === "function"
                ? (await ctx.db.listUserIdentities(u.id)).map((ident) => ({
                    id: ident.id,
                    provider_id: ident.provider_id,
                    subject: ident.subject,
                    username: ident.username,
                    email: ident.email,
                  }))
                : [];
            const api_key_count =
              typeof ctx.db.countApiKeysByUser === "function"
                ? await ctx.db.countApiKeysByUser(u.id)
                : 0;
            return {
              ...u,
              space_roles,
              identities,
              api_key_count,
            };
          }),
        );
        return writeJson(c, 200, { users: enriched });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async createUser(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      if (typeof ctx.db.createUser !== "function") {
        return writeError(c, 501, "user management is not supported by this store");
      }
      const body = await readJsonBody<{
        username?: unknown;
        display_name?: unknown;
        email?: unknown;
        password?: unknown;
        role?: unknown;
        status?: unknown;
        allow_promote?: unknown;
        create_personal_space?: unknown;
        space_roles?: unknown;
      }>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      const username = typeof body.username === "string" ? body.username : "";
      const role: UserRole = body.role === "admin" ? "admin" : "member";
      if (body.role !== undefined && body.role !== "admin" && body.role !== "member") {
        return writeError(c, 400, "invalid role: must be admin or member");
      }
      const status: UserStatus = body.status === "disabled" ? "disabled" : "active";
      if (body.status !== undefined && body.status !== "active" && body.status !== "disabled") {
        return writeError(c, 400, "invalid status: must be active or disabled");
      }

      let passwordHash = "";
      if (typeof body.password === "string" && body.password !== "") {
        const err = validatePassword(body.password);
        if (err) return writeError(c, 400, err);
        passwordHash = await hashPassword(body.password);
      }

      const spaceRolesToGrant: Array<[string, SpaceRole]> = [];
      if (body.space_roles !== undefined) {
        if (!isPlainObject(body.space_roles)) {
          return writeError(c, 400, "space_roles must be an object");
        }
        for (const [sid, rawRole] of Object.entries(body.space_roles)) {
          const spaceId = sid.trim();
          if (!spaceId) return writeError(c, 400, "space_roles contains an empty space id");
          if (typeof rawRole !== "string" || !VALID_SPACE_ROLES.has(rawRole as SpaceRole)) {
            return writeError(c, 400, `invalid role for space "${spaceId}": must be r, rw, or admin`);
          }
          if (typeof ctx.db.getSpace === "function") {
            const exists = await ctx.db.getSpace(spaceId);
            if (!exists) return writeError(c, 400, `space does not exist: ${spaceId}`);
          }
          spaceRolesToGrant.push([spaceId, rawRole as SpaceRole]);
        }
      }

      try {
        const created = await ctx.db.createUser({
          username,
          display_name: typeof body.display_name === "string" ? body.display_name : "",
          email: typeof body.email === "string" ? body.email : "",
          password_hash: passwordHash,
          role,
          status,
          allow_promote: body.allow_promote !== undefined ? Boolean(body.allow_promote) : role === "admin",
        });

        let finalized = created;
        if (body.create_personal_space !== false) {
          finalized = await ensurePersonalSpaceForUser(ctx.db, created);
        }

        if (spaceRolesToGrant.length > 0 && typeof ctx.db.upsertSpaceMember === "function") {
          for (const [spaceId, spaceRole] of spaceRolesToGrant) {
            await ctx.db.upsertSpaceMember(spaceId, finalized.id, spaceRole);
          }
        }

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "user_created",
          message: `管理员创建了用户「${finalized.username}」（${finalized.role}）`,
          resourceType: "user",
          resourceId: finalized.id,
          source: "api",
        });

        const space_roles =
          typeof ctx.db.listUserSpaceRoles === "function"
            ? await ctx.db.listUserSpaceRoles(finalized.id)
            : {};
        return writeJson(c, 201, { user: { ...finalized, space_roles } });
      } catch (error) {
        if (error instanceof UserValidationError) return writeError(c, 400, error.message);
        if (error instanceof UserConflictError) return writeError(c, 409, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async updateUser(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      if (typeof ctx.db.getUserById !== "function" || typeof ctx.db.updateUser !== "function") {
        return writeError(c, 501, "user management is not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");

      const body = await readJsonBody<{
        display_name?: unknown;
        email?: unknown;
        role?: unknown;
        status?: unknown;
        allow_promote?: unknown;
        password?: unknown;
        default_space_id?: unknown;
      }>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      try {
        const existing = await ctx.db.getUserById(id);
        if (!existing) return writeError(c, 404, "user not found");

        if (body.role !== undefined && body.role !== "admin" && body.role !== "member") {
          return writeError(c, 400, "invalid role: must be admin or member");
        }
        if (body.status !== undefined && body.status !== "active" && body.status !== "disabled") {
          return writeError(c, 400, "invalid status: must be active or disabled");
        }

        if (auth.userId === existing.id && body.status === "disabled") {
          return writeError(c, 400, "cannot disable yourself");
        }

        const nextRole: UserRole = (body.role as UserRole | undefined) ?? existing.role;
        const nextStatus: UserStatus = (body.status as UserStatus | undefined) ?? existing.status;
        const wasActiveAdmin = existing.role === "admin" && existing.status === "active";
        const remainsActiveAdmin = nextRole === "admin" && nextStatus === "active";
        if (wasActiveAdmin && !remainsActiveAdmin && typeof ctx.db.countActiveAdmins === "function") {
          const activeAdmins = await ctx.db.countActiveAdmins();
          if (activeAdmins <= 1) {
            return writeError(c, 400, "cannot disable or demote the last active global admin");
          }
        }

        let nextPasswordHash: string | undefined;
        let bumpSessionVersion = false;
        if (typeof body.password === "string" && body.password !== "") {
          const err = validatePassword(body.password);
          if (err) return writeError(c, 400, err);
          nextPasswordHash = await hashPassword(body.password);
          bumpSessionVersion = true;
        }
        if (nextStatus === "disabled" || (existing.role === "admin" && nextRole === "member")) {
          bumpSessionVersion = true;
        }

        if (typeof body.default_space_id === "string" && body.default_space_id.trim() && typeof ctx.db.getSpace === "function") {
          const sp = await ctx.db.getSpace(body.default_space_id.trim());
          if (!sp) return writeError(c, 400, `space does not exist: ${body.default_space_id}`);
        }

        const updated = await ctx.db.updateUser(id, {
          ...(typeof body.display_name === "string" ? { display_name: body.display_name } : {}),
          ...(typeof body.email === "string" ? { email: body.email } : {}),
          ...(body.role !== undefined ? { role: nextRole } : {}),
          ...(body.status !== undefined ? { status: nextStatus } : {}),
          ...(body.allow_promote !== undefined ? { allow_promote: Boolean(body.allow_promote) } : {}),
          ...(typeof body.default_space_id === "string" && body.default_space_id.trim()
            ? { default_space_id: body.default_space_id.trim() }
            : {}),
          ...(nextPasswordHash !== undefined ? { password_hash: nextPasswordHash } : {}),
          ...(bumpSessionVersion ? { bump_session_version: true } : {}),
        });
        if (!updated) return writeError(c, 404, "user not found");

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "user_updated",
          message: `管理员更新了用户「${updated.username}」`,
          resourceType: "user",
          resourceId: updated.id,
          source: "api",
        });

        const space_roles =
          typeof ctx.db.listUserSpaceRoles === "function"
            ? await ctx.db.listUserSpaceRoles(updated.id)
            : {};
        return writeJson(c, 200, { user: { ...updated, space_roles } });
      } catch (error) {
        if (error instanceof UserValidationError) return writeError(c, 400, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteUser(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      if (typeof ctx.db.getUserById !== "function" || typeof ctx.db.deleteUser !== "function") {
        return writeError(c, 501, "user management is not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");

      try {
        const existing = await ctx.db.getUserById(id);
        if (!existing) return writeError(c, 404, "user not found");

        if (auth.userId === existing.id) {
          return writeError(c, 400, "cannot delete yourself");
        }
        if (
          existing.role === "admin" &&
          existing.status === "active" &&
          typeof ctx.db.countActiveAdmins === "function"
        ) {
          const activeAdmins = await ctx.db.countActiveAdmins();
          if (activeAdmins <= 1) {
            return writeError(c, 400, "cannot delete the last active global admin");
          }
        }

        const deleted = await ctx.db.deleteUser(id);
        if (!deleted) return writeError(c, 404, "user not found");

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "user_deleted",
          message: `管理员删除了用户「${existing.username}」`,
          resourceType: "user",
          resourceId: id,
          source: "api",
        });
        return writeJson(c, 200, { deleted: true });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
