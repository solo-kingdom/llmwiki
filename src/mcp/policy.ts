import type { AuthContext } from "../server/auth.js";
import { isWriteToolName, DEFAULT_TOOL_READ, DEFAULT_TOOL_SEARCH, type McpConfig, type ServerConfig } from "./config.js";
import type { Tool } from "./types.js";

export function filterTools(tools: Tool[], cfg: McpConfig | null, server: ServerConfig | null): Tool[] {
  if (!cfg || !server) return [];
  const allowed = allowedSet(server, cfg.defaults.readonly_only);
  if (allowed.size === 0) return [];
  return tools.filter((tool) => allowed.has(tool.name.toLowerCase()));
}

export function allowedSet(server: ServerConfig, readonlyOnly: boolean): Set<string> {
  const tools =
    server.allowed_tools && server.allowed_tools.length > 0
      ? server.allowed_tools
      : readonlyOnly
        ? [DEFAULT_TOOL_SEARCH, DEFAULT_TOOL_READ]
        : [];
  const set = new Set<string>();
  for (const tool of tools) {
    const name = tool.trim().toLowerCase();
    if (!name) continue;
    if (readonlyOnly && isWriteToolName(name) && !server.allow_write_tools) continue;
    set.add(name);
  }
  return set;
}

export function isToolCallAllowed(
  cfg: McpConfig | null,
  server: ServerConfig | null,
  toolName: string,
): boolean {
  if (!cfg || !server) return false;
  return allowedSet(server, cfg.defaults.readonly_only).has(toolName.trim().toLowerCase());
}

export interface ToolPolicy {
  allowWriteTools: boolean;
  readonlyTools: Set<string>;
  writeTools: Set<string>;
}

export function defaultToolPolicy(allowWrite: boolean): ToolPolicy {
  return {
    allowWriteTools: allowWrite,
    readonlyTools: new Set([
      "guide",
      "space_rules",
      "search",
      "read",
      "references",
      "lint",
      "ping",
      "archive_list",
      "archive_read",
      "archive_search",
      "batch_read",
      "list_spaces",
      "ingest_job_status",
      "mirror_tree",
      "mirror_read",
      "mirror_search",
      "mirror_references",
      "mirror_layout_spec",
      "mirror_layout_canvas",
    ]),
    writeTools: new Set([
      "write",
      "delete",
      "move",
      "folder",
      "archive",
      "reopen",
      "batch_write",
      "archive_mkdir",
      "archive_upload",
      "archive_update",
      "archive_patch",
      "archive_move",
      "archive_delete",
      "archive_link",
      "archive_ingest",
      "archive_batch",
      "ingest_text",
      "promote",
      "mirror_upsert",
      "mirror_delete",
      "mirror_folder",
      "mirror_link",
      "mirror_import_flow_spec",
      "mirror_import_canvas",
    ]),
  };
}

export function effectivePolicyForAuth(basePolicy: ToolPolicy, auth?: AuthContext): ToolPolicy {
  if (!auth) return basePolicy;
  if (!auth.authenticated) {
    return { ...basePolicy, allowWriteTools: false };
  }
  if (auth.isGlobalAdmin) return basePolicy;
  const hasAnyWrite = Object.values(auth.spaceRoles).some((r) => r === "rw" || r === "admin");
  const allowWriteTools = basePolicy.allowWriteTools && hasAnyWrite;
  if (auth.allowPromote) {
    return { ...basePolicy, allowWriteTools };
  }
  const writeTools = new Set(basePolicy.writeTools);
  writeTools.delete("promote");
  return { ...basePolicy, allowWriteTools, writeTools };
}

export function toolPolicyAllows(policy: ToolPolicy, name: string): boolean {
  if (policy.readonlyTools.has(name)) return true;
  if (policy.writeTools.has(name)) return policy.allowWriteTools;
  return false;
}

export function toolPolicyFilter(policy: ToolPolicy, tools: Tool[]): Tool[] {
  return tools.filter((tool) => toolPolicyAllows(policy, tool.name));
}
