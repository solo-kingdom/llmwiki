import { createHash, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "../dist/server/app.js";
import { UserConflictError, UserValidationError, validateUsername } from "../dist/store/postgres/users.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const webRoot = path.join(repoRoot, "web", "dist");
const PORT = Number(process.env.PORT || "8901");

const workspace = path.join(os.tmpdir(), `llmwiki-mu-e2e-${process.pid}`);
await mkdir(workspace, { recursive: true });

// Built-in Mock OIDC IdP
const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = keyPair.publicKey.export({ format: "jwk" });
publicJwk.kid = "e2e-oidc-key";
publicJwk.use = "sig";
publicJwk.alg = "RS256";

const authCodes = new Map();
let idpOrigin = "";

function signIdToken(claims) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "e2e-oidc-key" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  const sig = signer.sign(keyPair.privateKey).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

const idpServer = createServer(async (req, res) => {
  const reqUrl = new URL(req.url || "/", idpOrigin);
  if (req.method === "GET" && reqUrl.pathname === "/.well-known/openid-configuration") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        issuer: idpOrigin,
        authorization_endpoint: `${idpOrigin}/oauth/authorize`,
        token_endpoint: `${idpOrigin}/oauth/token`,
        userinfo_endpoint: `${idpOrigin}/oauth/userinfo`,
        jwks_uri: `${idpOrigin}/.well-known/jwks`,
      }),
    );
    return;
  }
  if (req.method === "GET" && reqUrl.pathname === "/.well-known/jwks") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ keys: [publicJwk] }));
    return;
  }
  if (req.method === "GET" && reqUrl.pathname === "/oauth/authorize") {
    const redirectUri = reqUrl.searchParams.get("redirect_uri") || "";
    const state = reqUrl.searchParams.get("state") || "";
    const codeChallenge = reqUrl.searchParams.get("code_challenge") || "";
    const code = `code-${randomUUID()}`;
    authCodes.set(code, {
      codeChallenge,
      subject: "oidc-sub-charlie",
      username: "charlie",
      name: "Charlie OIDC",
      email: "charlie@example.com",
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    back.searchParams.set("state", state);
    res.writeHead(302, { Location: back.toString() });
    res.end();
    return;
  }
  if (req.method === "POST" && reqUrl.pathname === "/oauth/token") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    const code = params.get("code") || "";
    const verifier = params.get("code_verifier") || "";
    const entry = authCodes.get(code);
    if (!entry) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_grant" }));
      return;
    }
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    if (challenge !== entry.codeChallenge) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_pkce" }));
      return;
    }
    authCodes.delete(code);
    const nowSec = Math.floor(Date.now() / 1000);
    const idToken = signIdToken({
      iss: idpOrigin,
      aud: "e2e-oidc-client",
      sub: entry.subject,
      preferred_username: entry.username,
      name: entry.name,
      email: entry.email,
      iat: nowSec,
      exp: nowSec + 300,
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        access_token: `access:${entry.subject}`,
        id_token: idToken,
        token_type: "Bearer",
      }),
    );
    return;
  }
  if (req.method === "GET" && reqUrl.pathname === "/oauth/userinfo") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ sub: "oidc-sub-charlie", preferred_username: "charlie", name: "Charlie OIDC" }));
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => {
  idpServer.listen(0, "127.0.0.1", () => {
    const addr = idpServer.address();
    idpOrigin = `http://127.0.0.1:${addr.port}`;
    resolve();
  });
});

// In-memory store
const now = new Date().toISOString();
const spaces = new Map([
  [
    "default",
    {
      id: "default",
      name: "默认空间",
      description: "Default workspace",
      kind: "private",
      visibility: "private",
      allow_public: false,
      owner_user_id: null,
      purpose: "",
      rules: "",
      prompts_step_appends: "",
      rules_supplement: "",
      structure_policy_mode: "",
      storage_config: {},
      redaction_terms: [],
      notify_policy: "full",
      sort_order: 0,
      archived_at: "",
      created_at: now,
      updated_at: now,
    },
  ],
  [
    "team",
    {
      id: "team",
      name: "团队空间",
      description: "Team shared space",
      kind: "shared",
      visibility: "private",
      allow_public: false,
      owner_user_id: null,
      purpose: "",
      rules: "",
      prompts_step_appends: "",
      rules_supplement: "",
      structure_policy_mode: "",
      storage_config: {},
      redaction_terms: [],
      notify_policy: "full",
      sort_order: 1,
      archived_at: "",
      created_at: now,
      updated_at: now,
    },
  ],
]);

const users = new Map();
const members = new Map();
const identities = new Map();
const keys = new Map();
const oauthStates = new Map();
const oauthProviders = new Map([
  [
    "mock-oidc",
    {
      id: "mock-oidc",
      name: "Mock OIDC",
      preset: "oidc",
      enabled: true,
      client_id: "e2e-oidc-client",
      client_secret: "e2e-oidc-secret",
      issuer_url: idpOrigin,
      authorize_url: `${idpOrigin}/oauth/authorize`,
      token_url: `${idpOrigin}/oauth/token`,
      userinfo_url: `${idpOrigin}/oauth/userinfo`,
      jwks_url: `${idpOrigin}/.well-known/jwks`,
      scopes: "openid profile email",
      allowed_origins: [`http://127.0.0.1:${PORT}`],
      auto_create_user: true,
      admin_subjects: [],
      admin_usernames: [],
      sort_order: 0,
      created_at: now,
      updated_at: now,
    },
  ],
]);
const config = new Map([
  ["ui_language", "zh"],
  ["doc_language", "zh"],
]);

const toPublicUser = (u) => {
  const { password_hash: _ignored, ...rest } = u;
  return rest;
};
const toPublicKey = (k) => {
  const { key_hash: _ignoredHash, key_ciphertext: _ignoredCipher, ...rest } = k;
  return { ...rest, recoverable: Boolean(k.key_ciphertext) };
};

function makeScopedView(spaceId) {
  return {
    spaceId,
    forSpace: (next) => makeScopedView(next),
    forSpaces: () => ({
      spaceIds: [spaceId],
      searchChunks: async () => [],
      searchVector: async () => [],
      searchArchiveFiles: async () => [],
    }),
    close: async () => undefined,
    getConfig: async (k) => config.get(k) ?? "",
    setConfig: async (k, v) => {
      config.set(k, v);
    },
    getAllConfig: async () => Object.fromEntries(config.entries()),
    getWorkspace: async () => ({
      id: "ws-e2e",
      name: spaces.get(spaceId)?.name ?? spaceId,
      description: "",
      user_id: "default",
      created_at: now,
    }),
    listSpaces: async () => [...spaces.values()],
    getSpace: async (id) => spaces.get(id) ?? null,
    createSpace: async (input) => {
      const s = {
        id: input.id,
        name: input.name,
        description: input.description ?? "",
        kind: input.kind ?? "private",
        visibility: input.visibility ?? "private",
        allow_public: Boolean(input.allow_public),
        owner_user_id: input.owner_user_id ?? null,
        purpose: "",
        rules: "",
        prompts_step_appends: "",
        rules_supplement: "",
        structure_policy_mode: "",
        storage_config: {},
        redaction_terms: [],
        notify_policy: "full",
        sort_order: input.sort_order ?? 10,
        archived_at: "",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      spaces.set(s.id, s);
      return s;
    },
    listSpaceMounts: async () => [],
    listDocumentsFiltered: async () => [],
    listDocuments: async () => [],
    listFolders: async () => [],
    listArchiveFolders: async () => [],
    listArchiveFiles: async () => [],
    listIngestJobs: async () => ({ jobs: [], total: 0, counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 } }),
    listChangeSets: async () => ({ items: [], total: 0, has_more: false }),
    listActivityLogs: async () => [],
    countActivityLogs: async () => 0,
    createActivityLog: async () => undefined,
    listProviders: async () => [],
    listProviderInstances: async () => [],
    cacheIsEmpty: async () => true,
    getDashboard: async () => ({}),
    countUsers: async () => users.size,
    countActiveAdmins: async () => [...users.values()].filter((u) => u.role === "admin" && u.status === "active").length,
    listUsers: async () => [...users.values()].map(toPublicUser),
    getUserById: async (id) => users.get(id) ?? null,
    getUserByUsername: async (username) => {
      const clean = username.trim().toLowerCase();
      return [...users.values()].find((u) => u.username === clean) ?? null;
    },
    createUser: async (input) => {
      const username = validateUsername(input.username);
      if ([...users.values()].some((u) => u.username === username)) {
        throw new UserConflictError(`username already exists: ${username}`);
      }
      const id = input.id || randomUUID();
      const rec = {
        id,
        username,
        display_name: input.display_name?.trim() || username,
        email: input.email?.trim() || "",
        password_hash: input.password_hash ?? "",
        role: input.role ?? "member",
        status: input.status ?? "active",
        default_space_id: input.default_space_id ?? "default",
        allow_promote: Boolean(input.allow_promote),
        session_version: 1,
        has_password: Boolean(input.password_hash),
        last_login_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      users.set(id, rec);
      return toPublicUser(rec);
    },
    updateUser: async (id, patch) => {
      const existing = users.get(id);
      if (!existing) return null;
      if (patch.display_name !== undefined) {
        if (!patch.display_name.trim()) throw new UserValidationError("empty display_name");
        existing.display_name = patch.display_name.trim();
      }
      if (patch.email !== undefined) existing.email = patch.email;
      if (patch.password_hash !== undefined) {
        existing.password_hash = patch.password_hash;
        existing.has_password = Boolean(patch.password_hash);
      }
      if (patch.role !== undefined) existing.role = patch.role;
      if (patch.status !== undefined) existing.status = patch.status;
      if (patch.default_space_id !== undefined) existing.default_space_id = patch.default_space_id;
      if (patch.allow_promote !== undefined) existing.allow_promote = patch.allow_promote;
      if (patch.bump_session_version) existing.session_version += 1;
      existing.updated_at = new Date().toISOString();
      return toPublicUser(existing);
    },
    deleteUser: async (id) => users.delete(id),
    touchUserLogin: async (id) => {
      const u = users.get(id);
      if (u) u.last_login_at = new Date().toISOString();
    },
    listUserSpaceRoles: async (userId) => {
      const out = {};
      for (const m of members.values()) {
        if (m.user_id === userId) out[m.space_id] = m.role;
      }
      return out;
    },
    listSpaceMembers: async (sid) => {
      const out = [];
      for (const m of members.values()) {
        if (m.space_id === sid) {
          const u = users.get(m.user_id);
          out.push({
            ...m,
            ...(u ? { username: u.username, display_name: u.display_name, email: u.email, user_role: u.role, user_status: u.status } : {}),
          });
        }
      }
      return out;
    },
    upsertSpaceMember: async (sid, userId, role) => {
      const m = { space_id: sid, user_id: userId, role, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      members.set(`${sid}:${userId}`, m);
      return m;
    },
    deleteSpaceMember: async (sid, userId) => members.delete(`${sid}:${userId}`),
    listUserIdentities: async (userId) => [...identities.values()].filter((i) => i.user_id === userId),
    findUserIdentity: async (pid, sub) => [...identities.values()].find((i) => i.provider_id === pid && i.subject === sub) ?? null,
    createUserIdentity: async (input) => {
      const rec = {
        id: input.id || randomUUID(),
        user_id: input.user_id,
        provider_id: input.provider_id,
        subject: input.subject,
        username: input.username ?? "",
        email: input.email ?? "",
        avatar_url: input.avatar_url ?? "",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      identities.set(rec.id, rec);
      return rec;
    },
    deleteUserIdentity: async (id, userId) => {
      const f = identities.get(id);
      if (!f || (userId && f.user_id !== userId)) return false;
      return identities.delete(id);
    },
    listOAuthProviders: async (onlyEnabled = false) =>
      [...oauthProviders.values()].filter((p) => !onlyEnabled || p.enabled),
    getOAuthProvider: async (id) => oauthProviders.get(id) ?? null,
    upsertOAuthProvider: async (input) => {
      const existing = oauthProviders.get(input.id);
      const rec = {
        id: input.id,
        name: input.name,
        preset: input.preset,
        enabled: input.enabled,
        client_id: input.client_id,
        client_secret: input.client_secret !== undefined ? input.client_secret : (existing?.client_secret ?? ""),
        issuer_url: input.issuer_url ?? "",
        authorize_url: input.authorize_url,
        token_url: input.token_url,
        userinfo_url: input.userinfo_url ?? "",
        jwks_url: input.jwks_url ?? "",
        scopes: input.scopes ?? "openid profile email",
        allowed_origins: input.allowed_origins ?? [],
        auto_create_user: input.auto_create_user ?? true,
        admin_subjects: input.admin_subjects ?? [],
        admin_usernames: input.admin_usernames ?? [],
        sort_order: input.sort_order ?? 0,
        created_at: existing?.created_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      oauthProviders.set(rec.id, rec);
      return rec;
    },
    deleteOAuthProvider: async (id) => oauthProviders.delete(id),
    createOAuthState: async (input) => {
      const rec = { ...input, created_at: new Date().toISOString() };
      oauthStates.set(rec.state, rec);
      return rec;
    },
    consumeOAuthState: async (state) => {
      const rec = oauthStates.get(state) ?? null;
      if (rec) oauthStates.delete(state);
      return rec;
    },
    purgeExpiredOAuthStates: async () => 0,
    createApiKey: async (input) => {
      const rec = { ...input, created_at: new Date().toISOString(), last_used_at: null };
      keys.set(rec.id, rec);
      return toPublicKey(rec);
    },
    listApiKeys: async () => [...keys.values()].map(toPublicKey),
    listApiKeysByUser: async (uid) => [...keys.values()].filter((k) => k.user_id === uid).map(toPublicKey),
    countApiKeys: async () => keys.size,
    countApiKeysByUser: async (uid) => [...keys.values()].filter((k) => k.user_id === uid).length,
    findApiKeyByHash: async (hash) => {
      const found = [...keys.values()].find((k) => k.key_hash === hash);
      return found ? toPublicKey(found) : null;
    },
    getApiKeyById: async (id) => {
      const found = keys.get(id);
      return found ? toPublicKey(found) : null;
    },
    getApiKeySecretById: async (id) => {
      const found = keys.get(id);
      return found ? { record: toPublicKey(found), key_ciphertext: found.key_ciphertext ?? "" } : null;
    },
    updateApiKey: async (id, patch) => {
      const found = keys.get(id);
      if (!found) return null;
      if (patch.name !== undefined) found.name = patch.name;
      if (patch.default_space_id !== undefined) found.default_space_id = patch.default_space_id;
      if (patch.scopes !== undefined) found.scopes = patch.scopes;
      if (patch.legacy_wildcard !== undefined) found.legacy_wildcard = patch.legacy_wildcard;
      return toPublicKey(found);
    },
    touchApiKey: async () => undefined,
    deleteApiKey: async (id) => keys.delete(id),
  };
}

const app = createApp({
  db: makeScopedView("default"),
  token: "",
  publicWiki: false,
  noMcp: true,
  mcpAllowWrite: false,
  workspace,
  webRoot,
  skillsRoot: path.join(repoRoot, "skills"),
  harnessManager: null,
  statsCollector: null,
});

const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: PORT }, () => {
  console.log(`e2e multi-user server listening on http://127.0.0.1:${PORT} (idp: ${idpOrigin})`);
});

const cleanup = async () => {
  server.close();
  idpServer.close();
  await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
  process.exit(0);
};
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
