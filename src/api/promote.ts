import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import {
  assertValidWikiDocumentMutation,
  DocumentMutationValidationError,
} from "../engine/document_mutation.js";
import { parseFrontmatter, upsertFrontmatterFields } from "../engine/frontmatter.js";
import { assertCanonicalWikiWritePath, resolveEffectiveDocLanguage } from "../engine/placement_policy.js";
import { ReferenceParser } from "../engine/references.js";
import { validateWikiWritePath } from "../engine/wiki_org.js";
import { createIngestRunnerFromInstance } from "../harness/ingest_runner.js";
import { loadWorkspaceRules } from "../ingest/prompts.js";
import {
  downgradeUnresolvedInternalLinks,
  findCrossSpaceInternalLinks,
  sanitizeForPromote,
  scanUnredactedForApply,
  stripPrivateSourceReferences,
} from "../promote/sanitize.js";
import { getAuthContext, hasSpaceRole } from "../server/auth.js";
import { scopedStore } from "../store/interfaces.js";
import { DEFAULT_SPACE_ID, type Document } from "../store/types.js";
import {
  applyPageWrite,
  getID,
  readJsonBody,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";

function normalizePromoteTargetPath(raw: unknown, fallbackPath: string): string {
  const candidate = typeof raw === "string" && raw.trim() ? raw.trim() : fallbackPath;
  const clean = candidate.replace(/^\/+/, "");
  if (!clean) return "wiki/promoted-page.md";
  const withExt = clean.endsWith(".md") ? clean : `${clean}.md`;
  return withExt.startsWith("wiki/") ? withExt : `wiki/${withExt}`;
}

function splitFrontmatterAndBody(markdown: string): { frontmatter: string; body: string } {
  const fmMatch = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  if (!fmMatch) return { frontmatter: "", body: markdown };
  return {
    frontmatter: fmMatch[0],
    body: markdown.slice(fmMatch[0].length),
  };
}

function truncatePromoteRule(raw: string | undefined, maxChars = 2000): string {
  const clean = (raw ?? "").trim();
  if (!clean) return "";
  const runes = [...clean];
  return runes.length <= maxChars ? clean : `${runes.slice(0, maxChars).join("")}\n...(truncated)`;
}

function splitDirAndFilename(relPath: string): { path: string; filename: string } {
  const lastSlash = relPath.lastIndexOf("/");
  if (lastSlash < 0) return { path: "/", filename: relPath };
  return {
    path: `/${relPath.slice(0, lastSlash)}/`,
    filename: relPath.slice(lastSlash + 1),
  };
}

export function promoteApi(ctx: ApiContext) {
  return {
    async promoteDocument(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !auth.allowPromote) {
        return writeError(c, 403, "forbidden: credential is not allowed to promote documents");
      }

      const id = getID(c);
      if (!id) return writeError(c, 400, "document id is required");

      const body = await readJsonBody<{
        target_space_id?: unknown;
        target_path?: unknown;
        mode?: unknown;
        use_llm_sanitize?: unknown;
        downgrade_unresolved_links?: unknown;
        title?: unknown;
        content_override?: unknown;
      }>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      const sourceSpaceId = ctx.spaceId ?? DEFAULT_SPACE_ID;
      const targetSpaceId =
        typeof body.target_space_id === "string" ? body.target_space_id.trim() : "";
      if (!targetSpaceId) return writeError(c, 400, "target_space_id is required");
      if (targetSpaceId === sourceSpaceId) {
        return writeError(c, 400, "target_space_id must differ from source space");
      }

      const mode = body.mode === "preview" || body.mode === "apply" ? body.mode : "";
      if (!mode) return writeError(c, 400, "mode must be preview or apply");

      if (!hasSpaceRole(auth, targetSpaceId, "rw")) {
        return writeError(c, 403, "forbidden: insufficient write permission on target space");
      }

      const rootDb = ctx.globalDb ?? ctx.db;
      try {
        if (typeof rootDb.getSpace === "function") {
          const targetSpace = await rootDb.getSpace(targetSpaceId);
          if (!targetSpace) return writeError(c, 404, `target space not found: ${targetSpaceId}`);
        }

        const doc = await ctx.db.getDocument(id);
        if (!doc || doc.deleted_at) {
          return writeError(c, 404, "document not found");
        }

        const sourceSpace =
          typeof rootDb.getSpace === "function"
            ? await rootDb.getSpace(sourceSpaceId).catch(() => null)
            : null;
        const redactionTerms = sourceSpace?.redaction_terms ?? [];

        const rawTitle = doc.title || doc.filename || id;
        const rawContent = doc.content ?? "";
        const fallbackPath = doc.relative_path || `wiki/${doc.filename || `${id}.md`}`;
        const suggestedPath = normalizePromoteTargetPath(body.target_path, fallbackPath);

        const preview = sanitizeForPromote(rawTitle, rawContent, redactionTerms);
        const targetDb = scopedStore(rootDb, targetSpaceId);
        const targetDocs =
          typeof targetDb.listDocumentsFiltered === "function"
            ? await targetDb.listDocumentsFiltered({ archived: "include" }).catch(() => [])
            : [];
        const targetParser = new ReferenceParser(
          targetDocs.map((d) => ({
            id: d.id,
            filename: d.filename,
            title: d.title,
            path: d.path,
            aliases: d.aliases ?? [],
          })),
        );

        if (mode === "preview") {
          let sanitizedTitle = preview.sanitized_title;
          let sanitizedContent = preview.sanitized_content;

          if (body.use_llm_sanitize === true && typeof rootDb.getConfig === "function") {
            try {
              const instanceId = (await rootDb.getConfig("last_instance_id")).trim();
              const model = (await rootDb.getConfig("last_model")).trim();
              if (instanceId && model) {
                const [targetDocLang, targetRules] = await Promise.all([
                  resolveEffectiveDocLanguage(targetDb).catch(() => "zh" as const),
                  loadWorkspaceRules(targetDb).catch(() => ({
                    globalRules: "",
                    purpose: "",
                    rules: "",
                    stepAppends: {},
                    supplement: "",
                  })),
                ]);
                const langRule =
                  targetDocLang === "en"
                    ? "Write the output in English."
                    : "使用简体中文输出正文。";
                const { frontmatter, body: bodyOnly } = splitFrontmatterAndBody(sanitizedContent);
                const promptSections: string[] = [
                  `Generalize the following already-redacted Markdown body for the target knowledge space. Preserve all <REDACTED> placeholders, technical accuracy, and Markdown heading structure; remove any remaining private business context without adding new facts. ${langRule} Output ONLY the Markdown body (do NOT add or emit YAML frontmatter).`,
                ];
                const targetGlobal = truncatePromoteRule(targetRules.globalRules);
                if (targetGlobal) promptSections.push(`## Global Rules\n\n${targetGlobal}`);
                const targetPurpose = truncatePromoteRule(targetRules.purpose);
                if (targetPurpose) promptSections.push(`## Target Space Purpose\n\n${targetPurpose}`);
                const targetSpaceRules = truncatePromoteRule(targetRules.rules);
                if (targetSpaceRules) promptSections.push(`## Target Space Rules\n\n${targetSpaceRules}`);
                const runner = await createIngestRunnerFromInstance(rootDb, instanceId, model);
                const resp = await runner.runTextTurn({
                  step: "promote_sanitize",
                  purpose: "promote",
                  systemPrompt: promptSections.join("\n\n"),
                  userPrompt: bodyOnly,
                  temperature: 0.2,
                });
                if (resp.text?.trim()) {
                  const cleanBody = splitFrontmatterAndBody(resp.text.trim()).body.trim();
                  const reassembled = frontmatter
                    ? `${frontmatter.replace(/\s*$/, "\n\n")}${cleanBody}\n`
                    : `${cleanBody}\n`;
                  sanitizedContent = stripPrivateSourceReferences(reassembled);
                }
              }
            } catch {
              // Fall back to deterministic sanitization when LLM is unavailable.
            }
          }

          const linkWarnings = findCrossSpaceInternalLinks(sanitizedContent, suggestedPath, targetParser);
          const allFindings = [
            ...preview.findings,
            ...linkWarnings.map((w) => ({
              type: "cross_space_internal_link",
              severity: "warn" as const,
              match_masked: w.raw,
              line: w.line,
            })),
          ];

          return writeJson(c, 200, {
            mode: "preview",
            target_space_id: targetSpaceId,
            suggested_path: suggestedPath,
            sanitized_title: sanitizedTitle,
            sanitized_content: sanitizedContent,
            findings: allFindings,
            link_warnings: linkWarnings,
            blocked_reasons: preview.blocked_reasons,
          });
        }

        const finalTitle =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : preview.sanitized_title;
        const finalContentRaw =
          typeof body.content_override === "string"
            ? body.content_override
            : preview.sanitized_content;

        const check = scanUnredactedForApply(finalTitle, finalContentRaw, redactionTerms);
        if (check.blocked_reasons.length > 0) {
          return writeJson(c, 422, {
            error: "promote blocked: unredacted sensitive content detected",
            blocked_reasons: check.blocked_reasons,
            findings: check.findings,
          });
        }

        let cleanContent = stripPrivateSourceReferences(finalContentRaw);
        let linkWarnings = findCrossSpaceInternalLinks(cleanContent, suggestedPath, targetParser);
        if (body.downgrade_unresolved_links === true && linkWarnings.length > 0) {
          cleanContent = downgradeUnresolvedInternalLinks(
            cleanContent,
            new Set(linkWarnings.map((w) => w.raw)),
          );
          linkWarnings = findCrossSpaceInternalLinks(cleanContent, suggestedPath, targetParser);
        }
        const existing = await targetDb.getDocumentByRelativePath(suggestedPath);
        try {
          validateWikiWritePath(suggestedPath);
          await assertCanonicalWikiWritePath(targetDb, suggestedPath, {
            existing: Boolean(existing),
            origin: "manual",
          });
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        if (parseFrontmatter(cleanContent).review_after) {
          cleanContent = upsertFrontmatterFields(cleanContent, {}, ["review_after"]);
        }
        let preparedPromote;
        try {
          preparedPromote = assertValidWikiDocumentMutation({
            relPath: suggestedPath,
            content: cleanContent,
            sourceKind: "wiki",
            fileType: "md",
            pageType: doc.page_type,
          });
        } catch (error) {
          if (error instanceof DocumentMutationValidationError) {
            return writeJson(c, error.status, {
              error: error.message,
              code: error.code,
              issues: error.issues,
            });
          }
          return writeError(c, 400, errorMessage(error));
        }
        const { path: dirPath, filename } = splitDirAndFilename(suggestedPath);

        const targetDoc: Document = {
          id: existing?.id ?? randomUUID(),
          space_id: targetSpaceId,
          user_id: existing?.user_id ?? "",
          filename,
          title: finalTitle,
          path: dirPath,
          relative_path: suggestedPath,
          source_kind: "wiki",
          file_type: "md",
          file_size: Buffer.byteLength(preparedPromote.content, "utf8"),
          document_number: existing?.document_number ?? 0,
          status: "ready",
          page_count: 1,
          content: preparedPromote.content,
          tags: [...(doc.tags ?? [])],
          date: doc.date ?? "",
          metadata: "{}",
          error_message: "",
          version: (existing?.version ?? 0) + 1,
          parser: "md",
          content_hash: preparedPromote.contentHash,
          stale_since: "",
          highlights: "",
          created_at: existing?.created_at ?? "",
          updated_at: "",
          ...(doc.page_type ? { page_type: doc.page_type } : {}),
          ...(doc.confidence ? { confidence: doc.confidence } : {}),
          ...(doc.page_status ? { page_status: doc.page_status } : {}),
          ...(doc.experience_kind ? { experience_kind: doc.experience_kind } : {}),
          ...(doc.last_verified ? { last_verified: doc.last_verified } : {}),
          ...(doc.aliases ? { aliases: [...doc.aliases] } : {}),
          ...(doc.symptoms ? { symptoms: [...doc.symptoms] } : {}),
        };

        await applyPageWrite(
          {
            ...ctx,
            db: targetDb,
            globalDb: rootDb,
            spaceId: targetSpaceId,
          },
          "promote",
          "promoted sanitized knowledge page",
          targetDoc,
          existing ? "update" : "create",
          undefined,
          preparedPromote.entries,
        );

        return writeJson(c, existing ? 200 : 201, {
          mode: "apply",
          target_space_id: targetSpaceId,
          operation: existing ? "update" : "create",
          link_warnings: linkWarnings,
          lint_warnings: preparedPromote.warnings,
          document: {
            id: targetDoc.id,
            space_id: targetSpaceId,
            title: targetDoc.title,
            relative_path: targetDoc.relative_path,
            ...(targetDoc.last_verified ? { last_verified: targetDoc.last_verified } : {}),
          },
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
