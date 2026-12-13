---
name: llmwiki-query
description: Answer questions from an llmwiki vault and inspect its structure over HTTP — search chunks, read pages, walk backlinks/forward links, and find uncited or stale material. Use when the user asks what the wiki knows about a topic, wants a summary grounded in wiki pages, or asks how pages relate.
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
---

# llmwiki-query

Answer from the vault, never from memory. `$LLMWIKI_URL` and the optional auth header come from the `llmwiki` entry skill.

## Search

```bash
curl -fsS -G "${AUTH[@]}" "$LLMWIKI_URL/api/v1/search" \
  --data-urlencode "q=attention mechanism" \
  --data-urlencode "scope=wiki" \
  --data-urlencode "mode=hybrid" \
  --data-urlencode "limit=10" \
  --data-urlencode "offset=0" \
  --data-urlencode "filter=wiki" \
  --data-urlencode "match=fuzzy" \
  --data-urlencode "types=concept"
```

- `q` is required; an empty `q` returns `400`.
- `scope` (`wiki|archives|mirror|all`, default `wiki`): searches Wiki pages, raw Archives (`archive_results` / `archive_total`), Mirror items (`mirror_results` / `mirror_total`), or all in parallel. When `scope=all`, the response also returns `unified_results` — a cross-domain normalized ranked list (`{domain, id, title, path, space_id, space_name, snippet, score, domain_score, match_type, updated_at, item}`) suitable for single-stream display.
- `mode` (`hybrid|keyword|semantic`, default `hybrid`): `hybrid` fuses keyword + vector results for general questions; `semantic` uses vectors only and fits paraphrased queries and deduplication; `keyword` fits identifiers, error codes, and command names — exact hits can drop to rank 2–3 under `hybrid`.
- `filter=wiki` (default) searches business wiki pages and skips hidden dirs (`wiki/sources/`); use `filter=wiki/sources` to search source summaries under `wiki/sources/` (`filter=sources` only matches legacy non-wiki `source_kind!=wiki` rows and will not return `wiki/sources/`); `filter=wiki/<subpath>` narrows by path prefix, while `folder=<subpath>` filters inside the active `filter` scope (under the default `filter=wiki`, `folder=sources` is still excluded).
- `match` (`fuzzy|all_terms|phrase|regex`, default `fuzzy`) and `case_sensitive=true|false`: exact `phrase` and `regex` (invalid regex returns `400`) run keyword-only (`effective_mode` becomes `keyword`) and return `matched_lines: [{line, text}]`.
- `match_type`: under `hybrid` / `semantic`, `hybrid` (recalled by both keyword and vector signals), `keyword` (lexical-only hit), or `semantic` (vector-only hit — noisier, confirm via `snippet`); under `match=phrase|regex`, `phrase` or `regex`.
- `score` is not comparable across modes: `keyword` is a lexical score, `semantic` is cosine similarity, and `hybrid` is an RRF rank-fusion score (not a confidence score).
- Rich filters: `types`, `kinds`, `statuses`, `confidences`, `tags` + `tag_mode=any|all`, `updated_after`, `updated_before`, `archived` (`exclude|include|only`, default `exclude`), `review_overdue=true`, `sort` (`relevance|updated_desc|updated_asc`), `group_by` (`document|chunk`, default `document`).
- Pagination & mode observability: `limit` (1–100), `offset`, `total`, `has_more`, `min_cosine` (`0–1`, overrides global `embedding_min_cosine` default `0.48`; `0` disables cosine filtering), plus `effective_mode` and `degraded_reason`. Vector hits below `min_cosine` are filtered out (`mode=semantic` returns empty on unrelated queries), while `hybrid` can still include broad keyword bigram matches, so judge coverage by reading content/snippets or checking `mode=semantic`.
- A non-empty `degraded_reason` means vector search was unavailable, timed out (query embedding enforces a short timeout with zero retries so search never stalls), or `match=phrase|regex` forced keyword-only fallback: try alternative phrasings or retry later. Note `effective_mode=hybrid` only means the vector query itself did not error; embeddings are generated asynchronously after page writes or `reindex`, so keyword hits appear immediately while semantic hits catch up later.
- Search also matches `aliases`, `symptoms`, `tags`, and metadata `description`. Each chunk carries `relative_path`, `tags`, `updated_at`, `snippet`, `description`, `version`, and optional `matched_lines`.

Search behaviour that matters:

- Keyword search uses PostgreSQL full-text search + trigram (`pg_trgm`); combined with vector recall, natural-language queries work directly in both Chinese and English. Prefer `mode=keyword` for identifiers, error codes, and command names.
- Metadata (`title`, `filename`, `path`) is matched too.
- Zero results from one phrasing is not proof of absence: try 1–2 alternative phrasings (or `mode=semantic` to inspect cosine similarity), then search `filter=wiki/sources` (or list `GET /api/v1/documents?folder=sources`), and check `scope=archives` when raw material may exist.

## Read pages

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/documents/by-path?path=wiki/concepts/attention.md&include_content=false"
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/documents/{id}/content"
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/documents/batch-get" \
  -H 'Content-Type: application/json' -d '{"paths":["wiki/concepts/attention.md"],"fields":"outline"}'
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/documents?source_kind=wiki&exclude_hidden=true&paginated=true&limit=50"
```

`GET /api/v1/documents/by-path` addresses directly by path (`include_content=false` omits body). `POST /api/v1/documents/batch-get` fetches multiple pages (`fields=meta|content|outline`). `GET /api/v1/documents` supports `folder`, `tags`, `tag_mode`, `updated_after`, `updated_before`, `limit`, `offset`, `paginated=true`.

## Structure and relations

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph?limit=300"        # {nodes, edges, total_nodes, truncated}
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/backlinks/{id}"   # who links here
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/forward/{id}"     # what this page links to
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/uncited"          # sources no page cites
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/stale"            # pages needing refresh
```

Nodes carry `{id, document_id, title, type, link_count}`; edges carry `{source, target, type}` and are keyed by page path, not document id. Backlink and forward rows use the same `path`-is-a-directory convention plus `filename`. `truncated: true` means the graph is cut to `limit` nodes — raise `limit` only when you really need the full picture.

## Answer protocol

1. Search 2–3 phrasings before deciding a topic is missing.
2. Read the top 2–5 pages fully; the snippet is not the page.
3. Check `backlinks` for pages that contradict or qualify the answer.
4. Answer in the user's language, citing page paths (`wiki/concepts/attention.md`) for every claim.
5. If the vault does not cover it, say so plainly, name what is missing, and offer `llmwiki-ingest` to add a source. Do not fill the gap with general knowledge unless the user asked for it and you label it as outside the vault.
6. When sources and pages disagree, present both and name the conflict instead of picking one silently.

## Read-only guard

Query work never writes. If answering requires a new page or a merge, hand off to `llmwiki-organize` and keep the user's question answered from what already exists.

## Multi-space & mounted search

- Pass `?space=<id>` (or `X-LLMWiki-Space: <id>`) to search a specific space.
- `include_mounts=true` (default) overlays readonly `shared` spaces mounted onto the active space; pass `include_mounts=false` to restrict to the active space only.
- Pass `spaces=work,common` for explicit multi-space search (all listed spaces must be readable by your credential, otherwise `403`).
- Every hit includes `space_id` and `space_name`; cite both path and `space_id` when hits come from a mounted shared space.
