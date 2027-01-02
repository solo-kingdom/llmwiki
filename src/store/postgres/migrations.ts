import type { Pool } from "pg";

export interface Migration {
  version: number;
  statements: string[];
}

const nowText = "to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')";

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE EXTENSION IF NOT EXISTS vector`,
      `CREATE EXTENSION IF NOT EXISTS pg_trgm`,

      `CREATE TABLE IF NOT EXISTS workspace (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        user_id TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,

      `CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        title TEXT,
        path TEXT NOT NULL DEFAULT '/',
        relative_path TEXT NOT NULL UNIQUE,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('wiki','source','asset')),
        file_type TEXT NOT NULL,
        file_size BIGINT NOT NULL DEFAULT 0,
        document_number BIGINT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','failed')),
        page_count BIGINT,
        content TEXT,
        tags TEXT NOT NULL DEFAULT '[]',
        date TEXT,
        metadata TEXT,
        error_message TEXT,
        version BIGINT NOT NULL DEFAULT 0,
        parser TEXT,
        content_hash TEXT,
        mtime_ns BIGINT,
        last_indexed_at TEXT,
        stale_since TEXT,
        highlights TEXT NOT NULL DEFAULT '[]',
        deleted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_documents_path ON documents(path)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_source_kind ON documents(source_kind)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_deleted_at ON documents(deleted_at)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_filename_trgm ON documents USING gin (filename gin_trgm_ops)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_title_trgm ON documents USING gin (title gin_trgm_ops)`,

      `CREATE TABLE IF NOT EXISTS document_pages (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page INTEGER NOT NULL,
        content TEXT NOT NULL,
        elements TEXT,
        UNIQUE(document_id, page)
      )`,

      `CREATE TABLE IF NOT EXISTS document_chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        page INTEGER,
        start_char INTEGER,
        token_count INTEGER NOT NULL,
        header_breadcrumb TEXT,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE(document_id, chunk_index)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chunks_doc ON document_chunks(document_id)`,
      `CREATE INDEX IF NOT EXISTS idx_chunks_fts ON document_chunks USING gin (to_tsvector('simple', content))`,
      `CREATE INDEX IF NOT EXISTS idx_chunks_content_trgm ON document_chunks USING gin (content gin_trgm_ops)`,

      `CREATE TABLE IF NOT EXISTS document_references (
        id TEXT PRIMARY KEY,
        source_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        target_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        reference_type TEXT NOT NULL CHECK (reference_type IN ('cites','links_to')),
        page INTEGER,
        UNIQUE(source_document_id, target_document_id, reference_type)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_refs_source ON document_references(source_document_id)`,
      `CREATE INDEX IF NOT EXISTS idx_refs_target ON document_references(target_document_id)`,

      `CREATE TABLE IF NOT EXISTS source_blobs (
        id TEXT PRIMARY KEY,
        document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        filename TEXT NOT NULL,
        media_type TEXT NOT NULL DEFAULT '',
        size BIGINT NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL UNIQUE,
        bytes BYTEA NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,

      `CREATE TABLE IF NOT EXISTS change_sets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('ingest','review_apply','rollback','manual','delete','import')),
        job_id TEXT NOT NULL DEFAULT '',
        review_id TEXT NOT NULL DEFAULT '',
        source_blob_id TEXT NOT NULL DEFAULT '',
        source_filename TEXT NOT NULL DEFAULT '',
        normalized_content TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        rollback_of TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_change_sets_created ON change_sets(created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS page_revisions (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        revision_no INTEGER NOT NULL,
        parent_revision_id TEXT NOT NULL DEFAULT '',
        change_set_id TEXT NOT NULL REFERENCES change_sets(id) ON DELETE CASCADE,
        operation TEXT NOT NULL CHECK (operation IN ('create','update','delete','restore')),
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        metadata TEXT NOT NULL DEFAULT '',
        content_hash TEXT NOT NULL DEFAULT '',
        source_kind TEXT NOT NULL DEFAULT '',
        file_type TEXT NOT NULL DEFAULT '',
        actor TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE(document_id, revision_no)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_revisions_change_set ON page_revisions(change_set_id)`,
      `CREATE INDEX IF NOT EXISTS idx_revisions_path ON page_revisions(relative_path, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS chunk_embeddings (
        chunk_id TEXT NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        dim INTEGER NOT NULL,
        embedding vector NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        PRIMARY KEY (chunk_id, model)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_model ON chunk_embeddings(model)`,

      `CREATE TABLE IF NOT EXISTS ingest_jobs (
        id TEXT PRIMARY KEY,
        parent_job_id TEXT REFERENCES ingest_jobs(id) ON DELETE SET NULL,
        input_type TEXT NOT NULL DEFAULT 'file',
        source_path TEXT NOT NULL,
        source_ref TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
        retries INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        error TEXT NOT NULL DEFAULT '',
        error_code TEXT NOT NULL DEFAULT '',
        error_message TEXT NOT NULL DEFAULT '',
        missing_dependency TEXT NOT NULL DEFAULT '',
        remediation TEXT NOT NULL DEFAULT '',
        result_summary TEXT NOT NULL DEFAULT '',
        runner_id TEXT NOT NULL DEFAULT '',
        heartbeat_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_jobs_status ON ingest_jobs(status)`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_jobs_created_at ON ingest_jobs(created_at)`,

      `CREATE TABLE IF NOT EXISTS ingest_job_events (
        id BIGSERIAL PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES ingest_jobs(id) ON DELETE CASCADE,
        step TEXT NOT NULL,
        phase TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_job_events_job_id ON ingest_job_events(job_id, id DESC)`,

      `CREATE TABLE IF NOT EXISTS ingest_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
        storage_path TEXT NOT NULL DEFAULT '',
        llm_instance_id TEXT NOT NULL DEFAULT '',
        llm_model TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'ingest' CHECK (mode IN ('ingest','qa','organize')),
        agent_kind TEXT NOT NULL DEFAULT 'native' CHECK (agent_kind IN ('native','acp')),
        acp_agent_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,

      `CREATE TABLE IF NOT EXISTS ingest_session_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES ingest_sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
        content TEXT NOT NULL DEFAULT '',
        message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text','attachment_summary')),
        attachment_id TEXT NOT NULL DEFAULT '',
        stream_status TEXT NOT NULL DEFAULT 'complete' CHECK (stream_status IN ('streaming','complete','incomplete','failed')),
        wiki_refs_json TEXT NOT NULL DEFAULT '',
        exclude_from_archive BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_session_messages_session ON ingest_session_messages(session_id, created_at)`,

      `CREATE TABLE IF NOT EXISTS ingest_session_references (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES ingest_sessions(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL,
        relative_path TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL CHECK (source IN ('user_mention','tool_read')),
        first_seen_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE(session_id, document_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_session_refs_session ON ingest_session_references(session_id, first_seen_at)`,

      `CREATE TABLE IF NOT EXISTS ingest_reviews (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL DEFAULT '',
        archive_source_path TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','ready_for_review','revising','approved','applying','succeeded','failed','cancelled')),
        current_plan_version INTEGER NOT NULL DEFAULT 0,
        approved_plan_version INTEGER NOT NULL DEFAULT 0,
        final_job_id TEXT NOT NULL DEFAULT '',
        change_set_id TEXT NOT NULL DEFAULT '',
        deep_organize BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_reviews_status ON ingest_reviews(status)`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_reviews_session ON ingest_reviews(session_id)`,

      `CREATE TABLE IF NOT EXISTS ingest_review_messages (
        id TEXT PRIMARY KEY,
        review_id TEXT NOT NULL REFERENCES ingest_reviews(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
        message_type TEXT NOT NULL DEFAULT 'feedback' CHECK (message_type IN ('feedback','plan_summary','status_note')),
        content TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_review_messages_review ON ingest_review_messages(review_id, created_at)`,

      `CREATE TABLE IF NOT EXISTS ingest_review_plans (
        id TEXT PRIMARY KEY,
        review_id TEXT NOT NULL REFERENCES ingest_reviews(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        plan_markdown TEXT NOT NULL DEFAULT '',
        plan_json TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE(review_id, version)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_review_plans_review ON ingest_review_plans(review_id, version)`,

      `CREATE TABLE IF NOT EXISTS app_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,

      `CREATE TABLE IF NOT EXISTS provider_instances (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        catalog_id TEXT NOT NULL,
        api_key TEXT NOT NULL DEFAULT '',
        base_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,

      `CREATE TABLE IF NOT EXISTS provider_info_cache (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        api_base TEXT NOT NULL DEFAULT '',
        api_format TEXT NOT NULL DEFAULT 'openai' CHECK (api_format IN ('openai','anthropic','ollama')),
        env_key TEXT NOT NULL DEFAULT '',
        doc_url TEXT NOT NULL DEFAULT ''
      )`,

      `CREATE TABLE IF NOT EXISTS provider_models_cache (
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        family TEXT NOT NULL DEFAULT '',
        context_limit INTEGER NOT NULL DEFAULT 0,
        output_limit INTEGER NOT NULL DEFAULT 0,
        cost_input DOUBLE PRECISION NOT NULL DEFAULT 0,
        cost_output DOUBLE PRECISION NOT NULL DEFAULT 0,
        reasoning BOOLEAN NOT NULL DEFAULT FALSE,
        tool_call BOOLEAN NOT NULL DEFAULT FALSE,
        attachment BOOLEAN NOT NULL DEFAULT FALSE,
        modalities TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (provider_id, model_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_provider_models_provider ON provider_models_cache(provider_id)`,

      `CREATE TABLE IF NOT EXISTS activity_logs (
        id BIGSERIAL PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('debug','info','warn','error')),
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        resource_type TEXT NOT NULL DEFAULT '',
        resource_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        details TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs(created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_activity_logs_category_created_at ON activity_logs(category, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS legacy_mapping (
        legacy_sha TEXT PRIMARY KEY,
        change_set_id TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 2,
    statements: [
      `CREATE TABLE IF NOT EXISTS session_message_events (
        id BIGSERIAL PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES ingest_session_messages(id) ON DELETE CASCADE,
        step TEXT NOT NULL,
        phase TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_session_msg_events_message ON session_message_events(message_id, id DESC)`,
    ],
  },
  {
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS document_reference_entries (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('related','source')),
        raw_text TEXT NOT NULL,
        target_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        annotation TEXT NOT NULL DEFAULT '',
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE(document_id, kind, raw_text, annotation)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ref_entries_doc ON document_reference_entries(document_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ref_entries_target ON document_reference_entries(target_document_id)`,
    ],
  },
  {
    version: 4,
    statements: [
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS page_type TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_documents_page_type ON documents(page_type)`,
      `WITH fm AS (
         SELECT id,
           lower(COALESCE(
             substring(
               substring(content FROM '\\A---[ \\t]*\\r?\\n(.*?)\\r?\\n---[ \\t]*(?:\\r?\\n|$)')
               FROM '(?n)^type:[ \\t]*([a-zA-Z]+)[ \\t]*\\r?$'
             ),
             ''
           )) AS fm_type
         FROM documents
         WHERE page_type = ''
       )
       UPDATE documents d
       SET page_type = CASE
         WHEN d.source_kind != 'wiki' THEN ''
         WHEN d.relative_path LIKE 'wiki/templates/%' THEN 'template'
         WHEN d.relative_path LIKE 'wiki/sources/%' THEN 'source'
         WHEN fm.fm_type IN ('entity','concept','source','synthesis','comparison','query','page') THEN fm.fm_type
         WHEN d.relative_path LIKE 'wiki/entities/%' THEN 'entity'
         WHEN d.relative_path LIKE 'wiki/concepts/%' THEN 'concept'
         WHEN d.relative_path LIKE 'wiki/synthesis/%' THEN 'synthesis'
         WHEN d.relative_path LIKE 'wiki/comparisons/%' THEN 'comparison'
         WHEN d.relative_path LIKE 'wiki/queries/%' THEN 'query'
         ELSE 'page'
       END
       FROM fm
       WHERE d.id = fm.id`,
      `CREATE TABLE IF NOT EXISTS wiki_folders (
        path TEXT PRIMARY KEY,
        display_name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `WITH RECURSIVE doc_folders AS (
        SELECT DISTINCT regexp_replace(
          regexp_replace(relative_path, '^wiki/', ''),
          '/[^/]+$',
          ''
        ) AS folder_path
        FROM documents
        WHERE source_kind = 'wiki'
          AND COALESCE(deleted_at, '') = ''
          AND relative_path LIKE 'wiki/%/%'
          AND relative_path NOT LIKE 'wiki/templates/%'
          AND relative_path NOT LIKE 'wiki/sources/%'
      ),
      ancestors AS (
        SELECT folder_path FROM doc_folders WHERE folder_path != ''
        UNION
        SELECT regexp_replace(folder_path, '/[^/]+$', '')
        FROM ancestors
        WHERE folder_path LIKE '%/%'
      )
      INSERT INTO wiki_folders (path)
      SELECT DISTINCT folder_path FROM ancestors WHERE folder_path != ''
      ON CONFLICT (path) DO NOTHING`,
      `ALTER TABLE page_revisions DROP CONSTRAINT IF EXISTS page_revisions_operation_check`,
      `ALTER TABLE page_revisions ADD CONSTRAINT page_revisions_operation_check
        CHECK (operation IN ('create','update','delete','restore','move'))`,
    ],
  },
  {
    version: 5,
    statements: [
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS confidence TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS page_status TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS experience_kind TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS last_verified TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS review_after TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS archived_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS archive_reason TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS superseded_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS aliases TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS symptoms TEXT NOT NULL DEFAULT '[]'`,
      `CREATE INDEX IF NOT EXISTS idx_documents_archived_at ON documents(archived_at)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_confidence ON documents(confidence)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_page_status ON documents(page_status)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_experience_kind ON documents(experience_kind)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_review_after ON documents(review_after)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_aliases_trgm ON documents USING gin (aliases gin_trgm_ops)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_symptoms_trgm ON documents USING gin (symptoms gin_trgm_ops)`,
      `ALTER TABLE page_revisions DROP CONSTRAINT IF EXISTS page_revisions_operation_check`,
      `ALTER TABLE page_revisions ADD CONSTRAINT page_revisions_operation_check
        CHECK (operation IN ('create','update','delete','restore','move','archive','reopen'))`,
      `WITH fm AS (
         SELECT id,
           lower(COALESCE(
             substring(
               substring(content FROM '\\A---[ \\t]*\\r?\\n(.*?)\\r?\\n---[ \\t]*(?:\\r?\\n|$)')
               FROM '(?n)^type:[ \\t]*([a-zA-Z]+)[ \\t]*\\r?$'
             ),
             ''
           )) AS fm_type
         FROM documents
         WHERE source_kind = 'wiki'
       )
       UPDATE documents d
       SET page_type = CASE
         WHEN fm.fm_type IN ('experience','ledger') THEN fm.fm_type
         WHEN d.relative_path LIKE 'wiki/experiences/%' AND d.page_type IN ('', 'page') THEN 'experience'
         WHEN d.relative_path LIKE 'wiki/ledgers/%' AND d.page_type IN ('', 'page') THEN 'ledger'
         ELSE d.page_type
       END
       FROM fm
       WHERE d.id = fm.id`,
    ],
  },
  {
    version: 6,
    statements: [
      `CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        prefix TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        last_used_at TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_created_at ON api_keys(created_at DESC)`,
    ],
  },
  {
    version: 7,
    statements: [
      `CREATE TABLE IF NOT EXISTS archive_folders (
        path TEXT PRIMARY KEY,
        display_name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE TABLE IF NOT EXISTS archive_files (
        id TEXT PRIMARY KEY,
        folder_path TEXT NOT NULL DEFAULT '',
        filename TEXT NOT NULL,
        relative_path TEXT NOT NULL UNIQUE,
        media_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        kind TEXT NOT NULL DEFAULT 'other',
        size BIGINT NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL DEFAULT '',
        storage_backend TEXT NOT NULL DEFAULT 'db' CHECK (storage_backend IN ('db','local','s3')),
        storage_key TEXT NOT NULL DEFAULT '',
        inline_bytes BYTEA,
        origin TEXT NOT NULL DEFAULT 'upload',
        source_ref TEXT NOT NULL DEFAULT '',
        ingest_job_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE(folder_path, filename)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_folder ON archive_files(folder_path)`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_kind ON archive_files(kind)`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_sha256 ON archive_files(sha256)`,
      `CREATE TABLE IF NOT EXISTS document_archive_sources (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        archive_file_id TEXT NOT NULL REFERENCES archive_files(id) ON DELETE CASCADE,
        change_set_id TEXT NOT NULL DEFAULT '',
        relation TEXT NOT NULL DEFAULT 'ingest_source',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        PRIMARY KEY (document_id, archive_file_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_doc_archive_sources_file ON document_archive_sources(archive_file_id)`,
      `ALTER TABLE ingest_jobs ADD COLUMN IF NOT EXISTS archive_file_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE change_sets ADD COLUMN IF NOT EXISTS archive_file_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE ingest_reviews ADD COLUMN IF NOT EXISTS archive_file_id TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 8,
    statements: [
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS searchable_text TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_filename_trgm ON archive_files USING gin (filename gin_trgm_ops)`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_path_trgm ON archive_files USING gin (relative_path gin_trgm_ops)`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_text_fts ON archive_files USING gin (to_tsvector('simple', COALESCE(searchable_text, '')))`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_text_trgm ON archive_files USING gin (COALESCE(searchable_text, '') gin_trgm_ops)`,
    ],
  },
  {
    version: 9,
    statements: [
      `ALTER TABLE provider_instances ADD COLUMN IF NOT EXISTS api_format TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE provider_instances ADD COLUMN IF NOT EXISTS models TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE provider_info_cache ADD COLUMN IF NOT EXISTS npm TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 10,
    statements: [
      `ALTER TABLE ingest_sessions DROP CONSTRAINT IF EXISTS ingest_sessions_agent_kind_check`,
      `ALTER TABLE ingest_sessions ADD CONSTRAINT ingest_sessions_agent_kind_check CHECK (agent_kind IN ('native','pi','acp'))`,
    ],
  },
  {
    version: 11,
    statements: [
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_title_trgm ON archive_files USING gin (title gin_trgm_ops)`,
    ],
  },
  {
    version: 12,
    statements: [
      `CREATE TABLE IF NOT EXISTS ingest_cache (
        cache_key TEXT PRIMARY KEY,
        source_name TEXT NOT NULL DEFAULT '',
        content_sha256 TEXT NOT NULL DEFAULT '',
        written_files TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
    ],
  },
  {
    version: 13,
    statements: [
      `CREATE TABLE IF NOT EXISTS api_access_logs (
        id BIGSERIAL PRIMARY KEY,
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        method TEXT NOT NULL,
        route_template TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        auth_type TEXT NOT NULL,
        user_id TEXT,
        api_key_id TEXT,
        api_key_prefix TEXT,
        api_key_name TEXT,
        auth_outcome TEXT NOT NULL,
        client_ip TEXT,
        user_agent TEXT,
        error_code TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_api_access_logs_occurred ON api_access_logs(occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_api_access_logs_route_occurred ON api_access_logs(route_template, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_api_access_logs_status_occurred ON api_access_logs(status_code, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_api_access_logs_key_occurred ON api_access_logs(api_key_id, occurred_at DESC)`,
    ],
  },
  {
    version: 14,
    statements: [
      `CREATE TABLE IF NOT EXISTS spaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'private' CHECK (kind IN ('private','shared')),
        visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public_readonly')),
        allow_public BOOLEAN NOT NULL DEFAULT FALSE,
        purpose TEXT NOT NULL DEFAULT '',
        rules TEXT NOT NULL DEFAULT '',
        prompts_step_appends TEXT NOT NULL DEFAULT '',
        rules_supplement TEXT NOT NULL DEFAULT '',
        structure_policy_mode TEXT NOT NULL DEFAULT '',
        storage_config_json TEXT NOT NULL DEFAULT '{}',
        redaction_terms_json TEXT NOT NULL DEFAULT '[]',
        notify_policy TEXT NOT NULL DEFAULT 'full' CHECK (notify_policy IN ('full','redacted','mute')),
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE TABLE IF NOT EXISTS space_mounts (
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        target_space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        mode TEXT NOT NULL DEFAULT 'readonly' CHECK (mode IN ('readonly')),
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        PRIMARY KEY (space_id, target_space_id),
        CHECK (space_id <> target_space_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_space_mounts_target ON space_mounts(target_space_id)`,

      `INSERT INTO spaces (
        id, name, description, kind, visibility, allow_public,
        purpose, rules, prompts_step_appends, rules_supplement, structure_policy_mode
      ) VALUES (
        'default',
        COALESCE(NULLIF((SELECT name FROM workspace ORDER BY created_at ASC, id ASC LIMIT 1), ''), 'Default'),
        COALESCE((SELECT description FROM workspace ORDER BY created_at ASC, id ASC LIMIT 1), ''),
        'private',
        'private',
        FALSE,
        COALESCE((SELECT value FROM app_config WHERE key = 'workspace_purpose'), ''),
        COALESCE((SELECT value FROM app_config WHERE key = 'workspace_rules'), ''),
        COALESCE((SELECT value FROM app_config WHERE key = 'prompts_step_appends'), ''),
        COALESCE((SELECT value FROM app_config WHERE key = 'rules_supplement'), ''),
        COALESCE((SELECT value FROM app_config WHERE key = 'structure_policy_mode'), '')
      ) ON CONFLICT (id) DO NOTHING`,

      `ALTER TABLE documents ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_relative_path_key`,
      `ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_space_relative_path_key`,
      `ALTER TABLE documents ADD CONSTRAINT documents_space_relative_path_key UNIQUE (space_id, relative_path)`,
      `CREATE INDEX IF NOT EXISTS idx_documents_space_kind ON documents(space_id, source_kind, deleted_at)`,

      `ALTER TABLE wiki_folders ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `ALTER TABLE wiki_folders DROP CONSTRAINT IF EXISTS wiki_folders_pkey`,
      `ALTER TABLE wiki_folders ADD PRIMARY KEY (space_id, path)`,

      `ALTER TABLE archive_folders ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `ALTER TABLE archive_folders DROP CONSTRAINT IF EXISTS archive_folders_pkey`,
      `ALTER TABLE archive_folders ADD PRIMARY KEY (space_id, path)`,

      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `ALTER TABLE archive_files DROP CONSTRAINT IF EXISTS archive_files_relative_path_key`,
      `ALTER TABLE archive_files DROP CONSTRAINT IF EXISTS archive_files_folder_path_filename_key`,
      `ALTER TABLE archive_files DROP CONSTRAINT IF EXISTS archive_files_space_relative_path_key`,
      `ALTER TABLE archive_files DROP CONSTRAINT IF EXISTS archive_files_space_folder_filename_key`,
      `ALTER TABLE archive_files ADD CONSTRAINT archive_files_space_relative_path_key UNIQUE (space_id, relative_path)`,
      `ALTER TABLE archive_files ADD CONSTRAINT archive_files_space_folder_filename_key UNIQUE (space_id, folder_path, filename)`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_space_sha256 ON archive_files(space_id, sha256)`,

      `ALTER TABLE source_blobs ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `ALTER TABLE source_blobs DROP CONSTRAINT IF EXISTS source_blobs_sha256_key`,
      `ALTER TABLE source_blobs DROP CONSTRAINT IF EXISTS source_blobs_space_sha256_key`,
      `ALTER TABLE source_blobs ADD CONSTRAINT source_blobs_space_sha256_key UNIQUE (space_id, sha256)`,

      `ALTER TABLE change_sets ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `ALTER TABLE change_sets DROP CONSTRAINT IF EXISTS change_sets_kind_check`,
      `ALTER TABLE change_sets ADD CONSTRAINT change_sets_kind_check CHECK (kind IN ('ingest','review_apply','rollback','manual','delete','import','promote'))`,
      `CREATE INDEX IF NOT EXISTS idx_change_sets_space_created ON change_sets(space_id, created_at DESC)`,

      `ALTER TABLE page_revisions ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `CREATE INDEX IF NOT EXISTS idx_page_revisions_space_path ON page_revisions(space_id, relative_path, created_at DESC)`,

      `ALTER TABLE ingest_jobs ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_jobs_space_status ON ingest_jobs(space_id, status, created_at DESC)`,

      `ALTER TABLE ingest_sessions ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_sessions_space_updated ON ingest_sessions(space_id, updated_at DESC)`,

      `ALTER TABLE ingest_reviews ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_reviews_space_status ON ingest_reviews(space_id, status, created_at DESC)`,

      `ALTER TABLE ingest_cache ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `ALTER TABLE ingest_cache DROP CONSTRAINT IF EXISTS ingest_cache_pkey`,
      `ALTER TABLE ingest_cache ADD PRIMARY KEY (space_id, cache_key)`,

      `ALTER TABLE activity_logs ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default' REFERENCES spaces(id)`,
      `CREATE INDEX IF NOT EXISTS idx_activity_logs_space_created ON activity_logs(space_id, created_at DESC)`,

      `ALTER TABLE api_access_logs ADD COLUMN IF NOT EXISTS space_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_api_access_logs_space_occurred ON api_access_logs(space_id, occurred_at DESC)`,

      `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS default_space_id TEXT NOT NULL DEFAULT 'default'`,
      `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS scopes_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS legacy_wildcard BOOLEAN NOT NULL DEFAULT FALSE`,
      `UPDATE api_keys SET legacy_wildcard = TRUE, scopes_json = '{"spaces":{"*":"admin"}}' WHERE scopes_json = '{}'`,
    ],
  },
  {
    version: 15,
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        default_space_id TEXT NOT NULL DEFAULT 'default',
        allow_promote BOOLEAN NOT NULL DEFAULT FALSE,
        session_version INTEGER NOT NULL DEFAULT 1,
        last_login_at TEXT,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,

      `CREATE TABLE IF NOT EXISTS user_identities (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE (provider_id, subject)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_user_identities_user ON user_identities(user_id)`,

      `CREATE TABLE IF NOT EXISTS space_members (
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'r' CHECK (role IN ('r', 'rw', 'admin')),
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText}),
        PRIMARY KEY (space_id, user_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_space_members_user ON space_members(user_id)`,

      `CREATE TABLE IF NOT EXISTS oauth_providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        preset TEXT NOT NULL DEFAULT 'oidc' CHECK (preset IN ('casdoor', 'github', 'oidc', 'custom')),
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        client_id TEXT NOT NULL,
        client_secret TEXT NOT NULL DEFAULT '',
        issuer_url TEXT NOT NULL DEFAULT '',
        authorize_url TEXT NOT NULL,
        token_url TEXT NOT NULL,
        userinfo_url TEXT NOT NULL DEFAULT '',
        jwks_url TEXT NOT NULL DEFAULT '',
        scopes TEXT NOT NULL DEFAULT 'openid profile email',
        allowed_origins_json TEXT NOT NULL DEFAULT '[]',
        auto_create_user BOOLEAN NOT NULL DEFAULT TRUE,
        admin_subjects_json TEXT NOT NULL DEFAULT '[]',
        admin_usernames_json TEXT NOT NULL DEFAULT '[]',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText})
      )`,

      `CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        nonce_hash TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        return_to TEXT NOT NULL DEFAULT '/',
        mode TEXT NOT NULL DEFAULT 'login' CHECK (mode IN ('login', 'bind')),
        bind_user_id TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,

      `ALTER TABLE spaces ADD COLUMN IF NOT EXISTS owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL`,
      `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id)`,
    ],
  },
  {
    version: 16,
    statements: [
      `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS key_ciphertext TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 17,
    statements: [
      `ALTER TABLE spaces ADD COLUMN IF NOT EXISTS open_auto_folder_domains_json TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE spaces ADD COLUMN IF NOT EXISTS ingest_review_mode TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE ingest_reviews ADD COLUMN IF NOT EXISTS trigger_code TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE ingest_reviews ADD COLUMN IF NOT EXISTS trigger_reason TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE ingest_reviews ADD COLUMN IF NOT EXISTS source_job_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE ingest_reviews ADD COLUMN IF NOT EXISTS review_mode TEXT NOT NULL DEFAULT 'manual'`,
    ],
  },
  {
    version: 18,
    statements: [
      `ALTER TABLE spaces ADD COLUMN IF NOT EXISTS archive_default_sync_policy TEXT NOT NULL DEFAULT 'manual'`,
      `ALTER TABLE archive_folders ADD COLUMN IF NOT EXISTS sync_policy TEXT NOT NULL DEFAULT 'inherit'`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS tags_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS metadata_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS sync_policy TEXT NOT NULL DEFAULT 'inherit'`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS sync_status TEXT NOT NULL DEFAULT 'untracked'`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS ingested_sha256 TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS last_synced_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS last_review_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS deleted_at TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_sync_status ON archive_files(space_id, sync_status)`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_deleted_at ON archive_files(space_id, deleted_at)`,
      `ALTER TABLE archive_files DROP CONSTRAINT IF EXISTS archive_files_space_relative_path_key`,
      `ALTER TABLE archive_files DROP CONSTRAINT IF EXISTS archive_files_space_folder_filename_key`,
      `CREATE UNIQUE INDEX IF NOT EXISTS archive_files_space_relative_path_active_key ON archive_files(space_id, relative_path) WHERE deleted_at = ''`,
      `CREATE UNIQUE INDEX IF NOT EXISTS archive_files_space_folder_filename_active_key ON archive_files(space_id, folder_path, filename) WHERE deleted_at = ''`,
      `ALTER TABLE ingest_jobs ADD COLUMN IF NOT EXISTS run_after TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 19,
    statements: [
      `ALTER TABLE ingest_jobs ADD COLUMN IF NOT EXISTS hints_json TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 20,
    statements: [
      `ALTER TABLE spaces ADD COLUMN IF NOT EXISTS doc_language TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 21,
    statements: [
      `DO $$
      DECLARE
        c RECORD;
      BEGIN
        FOR c IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'ingest_jobs'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%status%'
        LOOP
          EXECUTE format('ALTER TABLE ingest_jobs DROP CONSTRAINT %I', c.conname);
        END LOOP;
      END $$`,
      `ALTER TABLE ingest_jobs ADD CONSTRAINT ingest_jobs_status_check CHECK (status IN ('queued','running','succeeded','failed','cancelled','superseded','dismissed'))`,
    ],
  },
  {
    version: 22,
    statements: [
      `ALTER TABLE spaces ADD COLUMN IF NOT EXISTS mirror_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
      `CREATE TABLE IF NOT EXISTS mirror_folders (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK (category IN ('architecture','entities','identifiers','enums','configs','data','interfaces','rules','flows')),
        path TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText}),
        UNIQUE (space_id, category, path)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_folders_space_cat ON mirror_folders(space_id, category, sort_order, path)`,
      `CREATE TABLE IF NOT EXISTS mirror_items (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK (category IN ('architecture','entities','identifiers','enums','configs','data','interfaces','rules','flows')),
        folder_path TEXT NOT NULL DEFAULT '',
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        plain TEXT NOT NULL DEFAULT '',
        aliases_json TEXT NOT NULL DEFAULT '[]',
        source_ref TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','verified','deprecated')),
        verified_at TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        parent_flow_id TEXT REFERENCES mirror_items(id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        markdown_body TEXT NOT NULL DEFAULT '',
        search_text TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        updated_at TEXT NOT NULL DEFAULT (${nowText}),
        deleted_at TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS mirror_items_space_cat_slug_active ON mirror_items(space_id, category, slug) WHERE deleted_at = ''`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_items_space_cat ON mirror_items(space_id, category, deleted_at, sort_order, title)`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_items_parent_flow ON mirror_items(space_id, parent_flow_id) WHERE deleted_at = ''`,
      `CREATE TABLE IF NOT EXISTS mirror_links (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        source_item_id TEXT NOT NULL REFERENCES mirror_items(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL CHECK (target_type IN ('mirror_item','wiki_document','archive_file')),
        target_id TEXT NOT NULL,
        relation TEXT NOT NULL DEFAULT 'references',
        auto_derived BOOLEAN NOT NULL DEFAULT FALSE,
        meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_links_source ON mirror_links(space_id, source_item_id)`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_links_target ON mirror_links(space_id, target_type, target_id)`,
    ],
  },
  {
    version: 23,
    statements: [
      // 1. Convert any legacy non-Atlas architecture items into valid single-node FlowAtlasSpec payloads
      `UPDATE mirror_items
       SET markdown_body = TRIM(BOTH E'\n' FROM CONCAT_WS(E'\n\n', NULLIF(markdown_body, ''),
             CASE WHEN COALESCE(payload_json->>'repo', '') <> '' THEN 'Repo: ' || (payload_json->>'repo') ELSE NULL END,
             CASE WHEN COALESCE(payload_json->>'deployInfo', '') <> '' THEN 'Deploy: ' || (payload_json->>'deployInfo') ELSE NULL END)),
           payload_json = jsonb_build_object(
             'spec',
             jsonb_build_object(
               'meta', jsonb_build_object('title', title, 'subtitle', subtitle, 'width', 1200, 'height', 520),
               'lanes', jsonb_build_array(
                 jsonb_build_object('id', 'lane_main', 'label', COALESCE(NULLIF(payload_json->>'kind', ''), 'Architecture'), 'x', 40, 'y', 80, 'w', 1120, 'h', 380)
               ),
               'services', '[]'::jsonb,
               'nodes', jsonb_build_array(
                 jsonb_build_object(
                   'id', 'node_legacy',
                   'entity', title,
                   'name', COALESCE(NULLIF(subtitle, ''), title),
                   'kind', 'process',
                   'lane', 'lane_main',
                   'x', 120, 'y', 160, 'w', 260, 'h', 84,
                   'plain', plain,
                   'source', COALESCE(NULLIF(source_ref, ''), COALESCE(payload_json->>'repo', ''))
                 )
               ),
               'edges', '[]'::jsonb,
               'concepts', '[]'::jsonb
             )
           )
       WHERE category = 'architecture' AND NOT (payload_json ? 'spec')`,
      // 2. Preserve any legacy identifiers items by migrating them into entities (with slug collision safety)
      `UPDATE mirror_items mi
       SET category = 'entities',
           slug = CASE
             WHEN EXISTS (
               SELECT 1 FROM mirror_items other
               WHERE other.space_id = mi.space_id AND other.category = 'entities'
                 AND other.slug = mi.slug AND other.deleted_at = '' AND other.id <> mi.id
             ) THEN LEFT(mi.slug, 110) || '-id-' || LEFT(mi.id, 6)
             ELSE mi.slug
           END,
           markdown_body = TRIM(BOTH E'\n' FROM CONCAT_WS(E'\n\n', NULLIF(mi.markdown_body, ''), NULLIF(mi.payload_json->>'mappingNotes', ''))),
           payload_json = jsonb_build_object('kind', 'domain', 'storage', '[]'::jsonb, 'fields', '[]'::jsonb)
       WHERE mi.category = 'identifiers'`,
      // 3. Remove legacy rules rows (narrative rules live in Wiki); detach links first
      `DELETE FROM mirror_links
       WHERE source_item_id IN (SELECT id FROM mirror_items WHERE category = 'rules')
          OR (target_type = 'mirror_item' AND target_id IN (SELECT id FROM mirror_items WHERE category = 'rules'))`,
      `DELETE FROM mirror_items WHERE category = 'rules'`,
      `DELETE FROM mirror_folders WHERE category IN ('identifiers', 'rules')`,
      // 4. Tighten category CHECK constraints on mirror_folders & mirror_items to the 7 converged dimensions
      `DO $$
      DECLARE
        c RECORD;
      BEGIN
        FOR c IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'mirror_folders'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%category%'
        LOOP
          EXECUTE format('ALTER TABLE mirror_folders DROP CONSTRAINT %I', c.conname);
        END LOOP;
        FOR c IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'mirror_items'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%category%'
        LOOP
          EXECUTE format('ALTER TABLE mirror_items DROP CONSTRAINT %I', c.conname);
        END LOOP;
      END $$`,
      `ALTER TABLE mirror_folders ADD CONSTRAINT mirror_folders_category_check CHECK (category IN ('architecture','flows','entities','enums','configs','data','interfaces'))`,
      `ALTER TABLE mirror_items ADD CONSTRAINT mirror_items_category_check CHECK (category IN ('architecture','flows','entities','enums','configs','data','interfaces'))`,
      // 5. Add dedicated mirror_embeddings table for semantic & hybrid Mirror search
      `CREATE TABLE IF NOT EXISTS mirror_embeddings (
        item_id TEXT NOT NULL REFERENCES mirror_items(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        dim INTEGER NOT NULL,
        content_hash TEXT NOT NULL DEFAULT '',
        embedding vector NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${nowText}),
        PRIMARY KEY (item_id, model)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_embeddings_space_model ON mirror_embeddings(space_id, model)`,
    ],
  },
  {
    version: 24,
    statements: [
      `ALTER TABLE spaces ALTER COLUMN archive_default_sync_policy SET DEFAULT ''`,
    ],
  },
  {
    version: 25,
    statements: [
      // Converge space public access to single-source visibility: any legacy row that had
      // visibility='public_readonly' while allow_public=false must stay private after migration.
      `UPDATE spaces SET visibility = 'private' WHERE visibility = 'public_readonly' AND allow_public = FALSE`,
      `UPDATE spaces SET allow_public = (visibility = 'public_readonly')`,
      // Move Casdoor federated SSO trusted client IDs from env into oauth_providers config.
      `ALTER TABLE oauth_providers ADD COLUMN IF NOT EXISTS trusted_client_ids_json TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 26,
    statements: [
      // 1. Materialized chunk content hash, contextual FTS tsvector, and poison-pill embed error isolation
      `ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS content_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS content_tsv TSVECTOR`,
      `ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS embed_error TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_document_chunks_tsv ON document_chunks USING GIN (content_tsv)`,

      // 2. Denormalize space_id onto chunk_embeddings for index-backed space/model/dim filtering
      `ALTER TABLE chunk_embeddings ADD COLUMN IF NOT EXISTS space_id TEXT NOT NULL DEFAULT 'default'`,
      `UPDATE chunk_embeddings ce
       SET space_id = d.space_id
       FROM document_chunks dc
       JOIN documents d ON d.id = dc.document_id
       WHERE ce.chunk_id = dc.id AND ce.space_id <> d.space_id`,
      `CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_space_model ON chunk_embeddings (space_id, model, dim)`,

      // 3. Guarded partial HNSW indexes for chunk_embeddings (vector max 2000 dims; 3072 via halfvec)
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_hnsw_768
           ON chunk_embeddings USING hnsw ((embedding::vector(768)) vector_cosine_ops)
           WHERE dim = 768;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_hnsw_1024
           ON chunk_embeddings USING hnsw ((embedding::vector(1024)) vector_cosine_ops)
           WHERE dim = 1024;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_hnsw_1536
           ON chunk_embeddings USING hnsw ((embedding::vector(1536)) vector_cosine_ops)
           WHERE dim = 1536;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_hnsw_3072_hv
           ON chunk_embeddings USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops)
           WHERE dim = 3072;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,

      // 4. Mirror embeddings composite index + guarded partial HNSW indexes
      `CREATE INDEX IF NOT EXISTS idx_mirror_embeddings_space_model_dim ON mirror_embeddings (space_id, model, dim)`,
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_mirror_embeddings_hnsw_768
           ON mirror_embeddings USING hnsw ((embedding::vector(768)) vector_cosine_ops)
           WHERE dim = 768;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_mirror_embeddings_hnsw_1024
           ON mirror_embeddings USING hnsw ((embedding::vector(1024)) vector_cosine_ops)
           WHERE dim = 1024;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_mirror_embeddings_hnsw_1536
           ON mirror_embeddings USING hnsw ((embedding::vector(1536)) vector_cosine_ops)
           WHERE dim = 1536;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,
      `DO $$ BEGIN
         CREATE INDEX IF NOT EXISTS idx_mirror_embeddings_hnsw_3072_hv
           ON mirror_embeddings USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops)
           WHERE dim = 3072;
       EXCEPTION WHEN OTHERS THEN NULL;
       END $$`,

      // 5. Mirror persisted embed_content_hash + materialized search_tsv
      `ALTER TABLE mirror_items ADD COLUMN IF NOT EXISTS embed_content_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE mirror_items ADD COLUMN IF NOT EXISTS search_tsv TSVECTOR`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_items_search_tsv ON mirror_items USING GIN (search_tsv)`,

      // 6. Archive materialized search_tsv (includes tags_json)
      `ALTER TABLE archive_files ADD COLUMN IF NOT EXISTS search_tsv TSVECTOR`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_search_tsv ON archive_files USING GIN (search_tsv)`,

      // 7. Prefix pattern indexes for LIKE 'prefix/%' folder/path queries
      `CREATE INDEX IF NOT EXISTS idx_documents_space_relpath_pattern ON documents (space_id, relative_path text_pattern_ops)`,
      `CREATE INDEX IF NOT EXISTS idx_archive_files_space_folder_pattern ON archive_files (space_id, folder_path text_pattern_ops)`,
      `CREATE INDEX IF NOT EXISTS idx_mirror_items_space_cat_folder_pattern ON mirror_items (space_id, category, folder_path text_pattern_ops)`,
    ],
  },
  {
    version: 27,
    statements: [
      // Expand Mirror category CHECK constraints to include 'canvas' (Free Canvas / Module Entities)
      `DO $$
      DECLARE
        c RECORD;
      BEGIN
        FOR c IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'mirror_folders'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%category%'
        LOOP
          EXECUTE format('ALTER TABLE mirror_folders DROP CONSTRAINT %I', c.conname);
        END LOOP;
        FOR c IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'mirror_items'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%category%'
        LOOP
          EXECUTE format('ALTER TABLE mirror_items DROP CONSTRAINT %I', c.conname);
        END LOOP;
      END $$`,
      `ALTER TABLE mirror_folders ADD CONSTRAINT mirror_folders_category_check CHECK (category IN ('canvas','architecture','flows','entities','enums','configs','data','interfaces'))`,
      `ALTER TABLE mirror_items ADD CONSTRAINT mirror_items_category_check CHECK (category IN ('canvas','architecture','flows','entities','enums','configs','data','interfaces'))`,
    ],
  },
  {
    version: 28,
    statements: [
      // Isolate direct ingest audit records from async worker claiming, stale recovery, and retry
      `ALTER TABLE ingest_jobs ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'async'`,
      `DO $$
      DECLARE
        c RECORD;
      BEGIN
        FOR c IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'ingest_jobs'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%execution_mode%'
        LOOP
          EXECUTE format('ALTER TABLE ingest_jobs DROP CONSTRAINT %I', c.conname);
        END LOOP;
      END $$`,
      `ALTER TABLE ingest_jobs ADD CONSTRAINT ingest_jobs_execution_mode_check CHECK (execution_mode IN ('async','direct'))`,
      `CREATE INDEX IF NOT EXISTS idx_ingest_jobs_async_claim ON ingest_jobs(execution_mode, status, created_at, id) WHERE execution_mode = 'async'`,
    ],
  },
  {
    version: 29,
    statements: [
      // Ensure deleting a space cascades to all 12 v14 space-scoped tables
      `DO $$
      DECLARE
        tbl TEXT;
        c RECORD;
      BEGIN
        FOREACH tbl IN ARRAY ARRAY[
          'documents',
          'wiki_folders',
          'archive_folders',
          'archive_files',
          'source_blobs',
          'change_sets',
          'page_revisions',
          'ingest_jobs',
          'ingest_sessions',
          'ingest_reviews',
          'ingest_cache',
          'activity_logs'
        ] LOOP
          FOR c IN
            SELECT con.conname
            FROM pg_constraint con
            JOIN pg_attribute att
              ON att.attrelid = con.conrelid
             AND att.attnum = ANY(con.conkey)
            WHERE con.conrelid = format('%I', tbl)::regclass
              AND con.contype = 'f'
              AND con.confrelid = 'spaces'::regclass
              AND att.attname = 'space_id'
              AND array_length(con.conkey, 1) = 1
          LOOP
            EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', tbl, c.conname);
          END LOOP;
          EXECUTE format(
            'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE',
            tbl,
            tbl || '_space_id_fkey'
          );
        END LOOP;
      END $$`,
    ],
  },
  {
    version: 30,
    statements: [
      `UPDATE documents SET stale_since = NULL WHERE stale_since = ''`,
    ],
  },
  {
    version: 31,
    statements: [
      `DROP INDEX IF EXISTS idx_documents_review_after`,
    ],
  },
  {
    version: 32,
    statements: [
      `ALTER TABLE spaces ADD COLUMN IF NOT EXISTS data_revision BIGINT NOT NULL DEFAULT 0`,
      `CREATE TABLE IF NOT EXISTS lint_snapshots (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        data_revision BIGINT NOT NULL DEFAULT 0,
        stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        issues_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        error_count INTEGER NOT NULL DEFAULT 0,
        warning_count INTEGER NOT NULL DEFAULT 0,
        info_count INTEGER NOT NULL DEFAULT 0,
        issue_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${nowText})
      )`,
      `CREATE INDEX IF NOT EXISTS idx_lint_snapshots_space_rev ON lint_snapshots(space_id, data_revision DESC, created_at DESC)`,
    ],
  },
];

export async function migrate(pool: Pool): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (${nowText})
    )`,
  );
  const { rows } = await pool.query<{ current: number }>(
    `SELECT COALESCE(MAX(version), 0)::int AS current FROM schema_migrations`,
  );
  const current = rows[0]?.current ?? 0;
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const statement of migration.statements) {
        try {
          await client.query(statement);
        } catch (error) {
          if (statement.trim().startsWith("CREATE EXTENSION") && isConcurrentExtensionError(error)) {
            continue;
          }
          throw error;
        }
      }
      await client.query(`INSERT INTO schema_migrations (version) VALUES ($1)`, [migration.version]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`migration ${migration.version}: ${errorMessage(error)}`);
    } finally {
      client.release();
    }
  }
}

function isConcurrentExtensionError(error: unknown): boolean {
  const message = errorMessage(error);
  return message.includes("already exists") || message.includes("duplicate key value");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
