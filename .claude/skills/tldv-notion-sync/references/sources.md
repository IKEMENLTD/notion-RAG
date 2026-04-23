# Sources Reference

Where to find the 9 source files needed for deployment, and how to handle them.

## Repository Layout

When cloned, the repo provides sources at `src/`:

```
tldv-knowledge-sync/
├── src/
│   ├── appsscript.json       ← GAS runtime + webapp + OAuth
│   ├── Config.gs             ← 🔴 4 Notion IDs are placeholders, YOU MUST edit
│   ├── Logger.gs             ← structured log + redaction (_redactObj has depth cap)
│   ├── State.gs              ← queue / retry / in_flight / dead_letter / orphan recovery
│   ├── TldvClient.gs         ← tl:dv API (allow404, allow403, allowFailure)
│   ├── NotionClient.gs       ← Notion API (retry with Retry-After)
│   ├── Enricher.gs           ← Claude Haiku (OFF by default)
│   ├── Code.gs               ← entry points + 7-phase _processOne
│   └── .claspignore
```

## Source Acquisition Options (pick one)

### Option A: Clone the distribution repository (recommended)

> **Note**: `YOUR_ORG` below is a placeholder — replace with the actual GitHub organization / user where this repo is published by your deploying team. If you're reading this in the source repo itself, the correct URL is whatever is configured in your organization's distribution.

```bash
git clone https://github.com/IKEMENLTD/notion-RAG.git
cd tldv-knowledge-sync
ls src/
```

Expect 8 `.gs`/`.json` files + `.claspignore`. Total ~2000 lines of code.

### Option B: Read from `docs/Appendix_A_sources.md`

The distribution repo also includes `docs/Appendix_A_sources.md` (~2154 lines) with **all 9 source files embedded verbatim in markdown code blocks**. Each section is `## N. filename.gs` followed by ` ```javascript `. Copy out to local `.gs` files.

### Option C: Manual copy via Claude Code Skill

When this skill is active and the user needs deployment:
1. Use `Read` tool to load `src/Config.gs`, `src/Code.gs`, etc.
2. Use `Write` tool to duplicate to the user's working directory
3. Verify with `Grep "CONFIG = {"` and `Grep "_processOne"` that key symbols are present

## Files That MUST Be Edited Before First Push

### `src/Config.gs` — 4 Notion IDs (lines 9-12)

```javascript
// Before
NOTION_PARENT_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
NOTION_MEETINGS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
NOTION_ACTION_ITEMS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
NOTION_SYNC_STATE_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',

// After (replace with IDs obtained in Phase 3.4 from Notion)
NOTION_PARENT_PAGE_ID: 'a1b2c3d4-e5f6-7890-1234-5678901234ab',
NOTION_MEETINGS_DB_ID: 'b2c3d4e5-f6a7-8901-2345-678901234abc',
NOTION_ACTION_ITEMS_DB_ID: 'c3d4e5f6-a7b8-9012-3456-789012345abc',
NOTION_SYNC_STATE_PAGE_ID: 'd4e5f6a7-b8c9-0123-4567-890123456abc',
```

The exact property names are **hardcoded** (no other way to configure). See [schema.md#meetings-db-13-properties](schema.md#meetings-db-13-properties) for the full property list.

### `src/appsscript.json` — timezone (optional)

```json
"timeZone": "Asia/Tokyo"
```

Change to your IANA timezone only if non-Japan.

## Files NEVER to Commit

Add these to `.gitignore` (already done in the distribution repo):

- `.clasp.json` — contains your personal Script ID
- `Bootstrap.gs` — contains real secrets when present (see [deployment.md#method-a-bootstrap-gs-one-time](deployment.md#method-a-recommended-bootstrapgs-one-time))
- `.env`, `.env.*` — any env file with real credentials
- `node_modules/`

If you accidentally commit any of these, immediately:
1. Rotate the leaked secret (see [deployment.md#secret-rotation](deployment.md#secret-rotation))
2. `git rm --cached <file>` + commit
3. Consider `git filter-branch` or `BFG Repo-Cleaner` for history purge

## File-Function Map (for troubleshooting)

When a log message points to a function, find it here:

| Function | File | Rough location |
|---|---|---|
| `setup()`, `installTriggers()`, `removeTriggers()`, `runBackfill()`, `reviveMeeting()`, `reviveAllDeadLetters()`, `forceFullResync()`, `debugDumpState()`, `debugListTriggers()`, `doGet()`, `doPost()`, `syncLoop()`, `runIncrementalFetch()`, `_processOne()`, `_backfillOnePage()`, `_upsertActionItems()`, `_buildPropertiesNoHash()`, `_buildActionItemProperties()`, `_buildBlocks()`, `_appendTopicSegmentedTranscript()`, `_appendTimeWindowTranscript()`, `_appendTranscriptSection_()`, `_splitByBoundary()`, `_normalizeJpText()`, `_sanitizeHttpsUrl()`, `_computeHash()`, `_normalizeIso()`, `_fmtTs()`, `_trySetErrorStatus()`, `_timingSafeEq()`, `_jsonResp()`, `_sha256Hex()`, `_readRichText()`, `_readSelect()`, `_removeManagedTriggers_()` | `Code.gs` | Entry/core, ~1000 lines |
| `Notion.findMeetingByTldvId`, `Notion.createMeetingPage`, `Notion.updatePageProperties`, `Notion.clearPageContent`, `Notion.appendBlocks`, `Notion.createActionItem`, `Notion.findActionItemsForMeeting`, `Notion.archivePage`, `Notion.pingDatabase`, `notionFetch_()`, `_pickRetrySleepMs()`, `NotionBlock.*`, `toRichText_()` | `NotionClient.gs` | ~253 lines |
| `Tldv.listMeetings`, `Tldv.getMeeting`, `Tldv.getTranscript`, `Tldv.getNotes`, `tldvFetch_()` | `TldvClient.gs` | ~93 lines |
| `Enricher.enrich`, `Enricher.fallback_`, `Enricher.buildPrompt_`, `Enricher.safeParse_`, `callClaudeWithRetry_()`, `normalizeType_()`, `guessTypeFromName_()`, `normalizeActionItems_()`, `normalizeKeyQuotes_()`, `isValidIsoDate_()` | `Enricher.gs` | ~211 lines |
| `loadState()`, `saveState()`, `trimState_()`, `defaultState_()`, `mergeDefaults_()`, `queueSize()`, `hasSeenEvent()`, `markEventSeen()`, `enqueue()`, `dequeueForProcessing()`, `completeInFlight()`, `requeueForRetry()`, `requeuePartial()`, `recoverOrphanedInFlight()`, `reviveFromDeadLetter()`, `recordSuccess()`, `recordErrorStats_()`, `hasRemainingWork()` | `State.gs` | ~325 lines |
| `L.info/warn/error/debug`, `log_()`, `_redactObj()`, `_redact()`, `redactString_()` | `Logger.gs` | ~51 lines |
| `CONFIG` object, `_secrets_()`, `_invalidateSecretCache()`, `getSecret_()`, `getTldvApiKey_()`, `getNotionToken_()`, `getClaudeApiKey_()`, `getWebhookSecret_()`, `isWebhookAuthRequired_()` | `Config.gs` | ~104 lines |

## Related References
- Installation flow → [deployment.md](deployment.md)
- DB property names used by these sources → [schema.md](schema.md)
- Log messages emitted by these sources → [troubleshooting.md](troubleshooting.md)
- Architecture overview → [architecture.md](architecture.md)
