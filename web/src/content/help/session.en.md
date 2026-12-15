## Session Modes

The Ingest page offers three session modes that control AI behavior and available tools:

| Mode | Purpose | Tools | Characteristics |
|------|---------|-------|-----------------|
| **Chat** (default) | Explore materials, digest content | search, read, web_fetch | High conversational freedom, ideal for daily ingestion |
| **QA** | Query existing wiki knowledge | search, read, web_fetch, references | Focused knowledge retrieval; answers can be archived as query pages |
| **Organize** | Restructure and optimize wiki | All tools (incl. audit, structure, gaps, similar) | AI calls diagnostic tools in first round; most rounds (12) |

**Ingest flow**:

1. Select a mode and start chatting (or add context / upload attachments)
2. Interact with AI over multiple turns to explore and understand materials
3. When satisfied, click **Archive** → the conversation is saved to **Archives** and queued for automatic Wiki ingestion (non-blocking auto-review)
4. Monitor execution on **Jobs** (and roll back anytime on **Timeline** if needed)
5. Read results on **Wiki**

**Merge protection**: writing to an existing page merges by default (locked fields preserved, arrays unioned, body intelligently merged by LLM) — your existing content is never overwritten.
