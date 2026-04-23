# Notion Schema Reference

## Meetings DB (13 properties)

🔴 **Property names are exact-match (case/space/parens). ANY typo → sync fails silently or with 400 validation errors.**

| # | Property Name | Notion Type | Code参照 | Notes |
|---|---|---|---|---|
| 1 | `Title` | Title | `_buildPropertiesNoHash` | Required, default title column, renamed to Title |
| 2 | `tldv_id` | Text | `findMeetingByTldvId` filter key | Unique-ish, used for upsert |
| 3 | `Date` | Date | Phase 4 properties | ISO 8601 `start` only, **NO `is_datetime` field** (see [troubleshooting.md#notion-400-post-pages](troubleshooting.md#notion-400-post-pages) for history) |
| 4 | `Duration (min)` | Number | `_buildPropertiesNoHash` | 半角スペース1つ + 括弧 |
| 5 | `Type` | Select | `normalizeType_` | Options: `1on1 / Team / Client / Sales / Strategy / Training / Other` |
| 6 | `Topics` | Multi-select | enriched.topics slice | Max 10, 90 chars each |
| 7 | `Attendees` | Multi-select | meeting.invitees dedup | Max 25, 90 chars each, dedup by name OR email |
| 8 | `Organizer` | Text | meeting.organizer.name | Single-line |
| 9 | `Sync Status` | Select | `_processOne` state machine | Options: `Queued / Syncing / Synced / Enriched / Error` |
| 10 | `Executive Summary` | Text | enriched.executiveSummary | 1900 chars max |
| 11 | `Recording URL` | URL | `_sanitizeHttpsUrl(meeting.url)` | HTTPS only, userinfo rejected |
| 12 | `Content Hash` | Text | PHASE 7 commit | SHA-256 hex (64 chars), diff detection key |
| 13 | `Last Synced At` | Last edited time | Auto | Read-only, Notion-managed |

### Copy-paste list (手入力ミス防止用)
```text
Title
tldv_id
Date
Duration (min)
Type
Topics
Attendees
Organizer
Sync Status
Executive Summary
Recording URL
Content Hash
Last Synced At
```

## Action Items DB (8 properties)

| # | Property Name | Notion Type | Notes |
|---|---|---|---|
| 1 | `Task` | Title | Required |
| 2 | `Assignee` | Text | From LLM-extracted string |
| 3 | `Due Date` | Date | `isValidIsoDate_` validated (rejects `2026-02-30` etc) |
| 4 | `Status` | Select | Options: `Open / In Progress / Done / Cancelled` |
| 5 | `Priority` | Select | Options: `High / Medium / Low` |
| 6 | `Source Meeting` | Relation → Meetings DB | **Two-way enabled**; used by `findActionItemsForMeeting` |
| 7 | `Context` | Text | Quote snippet from transcript |
| 8 | `Extracted At` | Created time | Auto |

### Copy-paste list
```text
Task
Assignee
Due Date
Status
Priority
Source Meeting
Context
Extracted At
```

## `_Sync State` Page

- Title: `_Sync State`
- Icon: ⚙️
- Content: empty
- **Status**: currently **reserved** — created and ID stored in `CONFIG.NOTION_SYNC_STATE_PAGE_ID`, but no code reads/writes to this page yet. Runtime state lives in GAS Script Properties via `saveState`/`loadState` (see [architecture.md#4-queue-state-machine](architecture.md#4-queue-state-machine)). This page is pre-provisioned for a future dashboard (health check, rate stats, error summary).
- **Why create it now?**: Phase 3 captures all 4 IDs atomically. Creating `_Sync State` later would mean re-entering Phase 3/4 (Integration connection) when the feature is added.

See [sources.md#file-function-map-for-troubleshooting](sources.md#file-function-map-for-troubleshooting) for Config.gs layout.

## SCHEMA_VERSION Management

See [architecture.md#synchronization-invariants](architecture.md#synchronization-invariants) item 6 for the invariant underpinning this mechanism.

The `SCHEMA_VERSION` constant in Config.gs is **part of the content hash computation** (`_computeHash` in Code.gs). This means:

- **Bumping version** (`v2-topic-toggle` → `v2.1-topic-fixed` → `v3-xyz`) forces **hash mismatch on ALL existing pages**
- On next run, every page is re-processed with the new chunking / formatting logic
- **Do not bump lightly** — 1000 pages re-sync = ~8 hours backgrounded

When to bump:
- ✅ Major chunking algorithm change (v1 → v2 topic-segmented)
- ✅ Block structure change (adding new heading, reordering sections)
- ✅ Required property addition
- ❌ Property value formatting only (just change code, existing pages update naturally on next content change)
- ❌ Enricher prompt tuning (doesn't change deterministic chunking)

## MCP-based DB Creation (方式A)

If Claude Code has Notion MCP connected:

```
Create in Notion:

1. Under existing page, create "🧠 Knowledge Base" parent page
2. Directly under parent page, create 3 items:

   A. Meetings DB (Database, Inline) with properties:
      - Title (title, default column renamed to "Title")
      - tldv_id (rich_text)
      - Date (date)
      - Duration (min) (number)  ← space+parens EXACT
      - Type (select, options: 1on1, Team, Client, Sales, Strategy, Training, Other)
      - Topics (multi_select, empty)
      - Attendees (multi_select, empty)
      - Organizer (rich_text)
      - Sync Status (select, options: Queued, Syncing, Synced, Enriched, Error)
      - Executive Summary (rich_text)
      - Recording URL (url)
      - Content Hash (rich_text)
      - Last Synced At (last_edited_time)

   B. Action Items DB (Database, Inline) with properties:
      - Task (title)
      - Assignee (rich_text)
      - Due Date (date)
      - Status (select: Open, In Progress, Done, Cancelled)
      - Priority (select: High, Medium, Low)
      - Source Meeting (relation → Meetings DB, two-way enabled)
      - Context (rich_text)
      - Extracted At (created_time)

   C. _Sync State (normal Page, empty, icon=⚙️)

3. Return all 4 IDs in JSON:
   {
     "parent_page_id": "...",
     "meetings_db_id": "...",
     "action_items_db_id": "...",
     "sync_state_page_id": "..."
   }

Critical: All 3 items (Meetings, Action Items, _Sync State) must be direct children of the Knowledge Base parent.
```

Expected MCP response (JSON with 4 IDs in UUID format with hyphens).

Failure signals (MCP returned partial data):
- Only 1-2 IDs returned
- Manual check shows DBs in wrong hierarchy
- Relation between Action Items → Meetings not two-way

Recovery: Delete everything MCP created, switch to 方式B (manual creation in Notion UI).

## ID Format Normalization

Notion URLs contain 32-char hex without hyphens:
```
https://www.notion.so/a1b2c3d4e5f6789012345678901234ab
                      ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
```

Config.gs expects hyphen-separated UUID format:
```
a1b2c3d4-e5f6-7890-1234-5678901234ab
```

Conversion (Git Bash):
```bash
echo "a1b2c3d4e5f6789012345678901234ab" | sed -E 's/(.{8})(.{4})(.{4})(.{4})(.{12})/\1-\2-\3-\4-\5/'
```

PowerShell:
```powershell
"a1b2c3d4e5f6789012345678901234ab" -replace '(.{8})(.{4})(.{4})(.{4})(.{12})','$1-$2-$3-$4-$5'
```

## UI Flow: Get IDs from Notion UI

To obtain the 4 IDs for [deployment.md#configgs-id-rewrite](deployment.md#configgs-id-rewrite-before-first-push):

**Parent Page (🧠 Knowledge Base):**
1. Open the page in Notion
2. Top-right `⋯` (three dots) → **Copy link**
3. URL: `https://www.notion.so/<hex32>?v=...` or `https://www.notion.so/<title-slug>-<hex32>`
4. Extract the last 32-hex portion before `?` → this is the raw ID
5. Convert to UUID format using commands above

**Meetings DB / Action Items DB:**
1. Open the database in Notion
2. Top-right `⋯` → **Copy link to view** (for inline DB: hover title → link icon)
3. Same extraction + UUID conversion

**_Sync State page:**
- Same as Parent Page steps 1-5

All 4 IDs go into `src/Config.gs` per [deployment.md#configgs-id-rewrite](deployment.md#configgs-id-rewrite-before-first-push).
