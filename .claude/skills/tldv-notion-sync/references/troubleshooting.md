# Troubleshooting Reference

## Diagnosis First: Read Current State

```bash
# Basic (no auth)
curl "https://script.google.com/macros/s/XXXXX/exec"
# → {"ok":true}

# Authed detailed
curl "https://script.google.com/macros/s/XXXXX/exec?t=YOUR_SECRET"

# Verbose (dead_letters detail, retry, in_flight, cursor)
curl "https://script.google.com/macros/s/XXXXX/exec?t=YOUR_SECRET&v=1"
```

Or in GAS editor, run `debugDumpState` → logs each dead_letter individually.

## Log Message Catalog

### INFO (normal operations)

| msg | meaning | action |
|---|---|---|
| `setup_start` / `setup_done` | setup() function bracket | none |
| `notion_meetings_ok` / `notion_action_items_ok` | Notion DB ping succeeded | none |
| `tldv_ok` | tl:dv API reached (`total` count) | none |
| `claude_ok` | Claude API reached (enrichment only) | none |
| `triggers_installed` / `triggers_removed` | trigger management | none |
| `sync_skip_locked` | another syncLoop holds lock | wait, normal |
| `incremental_skip_locked` | runIncrementalFetch lock contention | wait |
| `incremental_skip_backfill_in_progress` | backfill owns priority | wait |
| `incremental_done` | incremental scan complete (`added`) | none |
| `backfill_reset` | cursor reset, backfill restart | none |
| `backfill_page` | 1 page processed (`page`/`added`/`totalPages`) | none |
| `backfill_complete` | all pages done | - |
| `process_start` / `process_done` | per-meeting processing | none |
| `skip_unchanged` | content_hash matched, no work | none |
| `sync_loop_done` | syncLoop iteration complete (`processed`/`partial`/queue stats) | none |
| `action_items_skip_empty_replacement` | enrichment returned [] → preserve existing items | none |
| `clear_partial_yield` | PHASE5 clear timeout, next run continues | none |
| `append_partial_yield` | PHASE5 append timeout | none |
| `webhook_received` | valid Webhook processed | none |
| `skip_enqueue_dead_letter` | dead_letter entry prevents re-enqueue | manual revive if needed |
| `dead_letter_revived` | reviveMeeting success | none |
| `tldv_403_skip` | old meeting, skip notes gracefully | none |

### WARN (attention)

| msg | meaning | action |
|---|---|---|
| `recover_orphans` | in_flight items past 20min TTL | monitor; if repeated → investigate strict cause |
| `block_delete_failed` | undeletable Notion block (sync_blocks etc) | usually benign, skipIds prevents loop |
| `clear_skipOnly_force_progress` | all remaining blocks unidentifiable | proceed; will attempt append anyway |
| `action_item_create_failed` | individual action item failed | check task name length/format |
| `action_item_archive_failed` | couldn't archive old action item | old items remain (duplicates) |
| `claude_truncated` | max_tokens hit | increase `CLAUDE_MAX_TOKENS` (default 4096) |
| `claude_parse_failed` | Claude returned non-JSON | fallback to tl:dv notes, warn |
| `enrich_failed_fallback` | Claude exception | fallback used |
| `enrichment_enabled_but_no_key` | `ENABLE_ENRICHMENT=true` but missing key | add `ANTHROPIC_API_KEY` to Script Properties |
| `claude_failed` | Claude API error (setup check) | check key/billing |
| `notion_4xx` | Notion 4xx (body logged with redact) | **match body to schema mismatch / property validation** |
| `tldv_4xx` | tl:dv 4xx | 401=key, 403=old meeting, 404=deleted |
| `tldv_fetch_failure_fallback` | network failure, null returned | transcript timeout most likely |
| `tldv_retries_fallback` | 3 retries exhausted, null returned | transcript only, meta syncs OK |
| `state_parse_failed_reset` | state JSON corruption, backup created | check `STATE_BACKUP_YYYY-MM-DD` for recovery |
| `queue_soft_limit_reached` | 3000+ items queued | investigate Webhook flood or stuck trigger |
| `webhook_oversize` | POST body > 256KB | reject, tl:dv payload should never be this large |
| `webhook_secret_missing_public_endpoint` | setup warning, not runtime | add `TLDV_WEBHOOK_SECRET` |

### ERROR (investigate)

| msg | meaning | action |
|---|---|---|
| `process_failed_requeue` | processing exception, retry_queue | check `err` field, match to known bugs |
| `giveup_after_max_retries` | 5 failures → dead_letter | revive after fixing root cause |
| `partial_max_attempts_exceeded` | 8 partial timeouts → dead_letter | likely huge meeting; split or skip |
| `orphan_max_recoveries` | 10 orphan recoveries → dead_letter | GAS instability? check quota |
| `state_hard_overflow_truncating` | 450KB+ state, truncating | reduce queue buildup, faster processing |
| `webhook_secret_not_configured` | doPost called with unset secret | set Script Property |
| `webhook_error` | doPost unhandled exception | check err, may be parse fail |
| `backfill_page_failed` | tl:dv list failure mid-backfill | retry next run, persists cursor |

## Common Failures & Fixes

### "Notion 400 post /pages"

Root cause varies. Enable verbose body logging:
```javascript
// In NotionClient.gs notionFetch_, 4xx branch includes body in throw message (already v3)
L.warn('notion_4xx', { code, path, body: redactString_(text.slice(0, 500)) });
throw new Error(`Notion ${code} ${method} ${path}: ${snippet}`);
```

Common messages:
| Notion error `body.message` | Root cause | Fix |
|---|---|---|
| `body.properties.Date.date.is_datetime should be not present` | `is_datetime: true` sent | Fixed: `_buildPropertiesNoHash` in Code.gs omits `is_datetime`. See [schema.md#meetings-db-13-properties](schema.md#meetings-db-13-properties) row "Date" |
| `body.properties.XXX is not a property that exists` | DB schema mismatch | Property name must exact-match [schema.md](schema.md) copy-paste list |
| `body.properties.Type.select.name is not a valid option` | Type not in TYPE_WHITELIST | `normalizeType_` should prevent this. Check `Config.gs` `TYPE_WHITELIST` includes the name |
| `body.properties.Title.title.0.text.content should be at most 2000 characters long` | Title exceeds limit | Already capped at `NOTION_TITLE_MAX=2000` in `_buildPropertiesNoHash`. If leaked, check if code was modified |
| `body.parent.database_id should be a valid uuid` | Config.gs ID wrong format | Verify hyphenated UUID (not 32-char hex). See [schema.md#id-format-normalization](schema.md#id-format-normalization) |

### dead_letters > 0

1. `debugDumpState` in editor to see each entry's `err` field
2. Categorize:
   - `Notion 400` → investigate body (see above)
   - `tl:dv 401` → `TLDV_API_KEY` expired/wrong
   - `tl:dv 403` → old meeting permission (should auto-skip in v3 with `allow403`)
   - `tl:dv 404` → meeting deleted on tl:dv side
   - `Claude XXX` → check key/billing/model
3. After root cause fixed, run `reviveAllDeadLetters` (requires trigger stopped first):
   ```
   removeTriggers → reviveAllDeadLetters → syncLoop (test) → installTriggers
   ```

### Sync not progressing (`totalSynced` frozen)

Check:
1. Triggers exist: editor ⏰ sidebar, expect 2 entries
2. Recent execution: editor `≡` → Executions → last syncLoop timestamp
3. Quota: logs with `Execution killed` → hit daily limit, resumes next day
4. State lock stuck: `sync_skip_locked` consecutive entries for >20min → orphan recovery should clear, if not → manual `debugDumpState` + investigate

### Existing pages don't reflect new chunking

Expected with content_hash idempotency. Force re-sync:
1. Bump `SCHEMA_VERSION` in Config.gs (e.g., `v2.1-topic-fixed` → `v2.2-fixed-again`)
2. `clasp push --force`
3. No other action needed; existing pages' hash will mismatch on next syncLoop and re-process

Or for one specific page: clear the `Content Hash` property in Notion UI → next run re-processes that page only.

### Notion rate limit (429) storm

Symptoms: many `notion_4xx` with `code:429`
Fixes:
- Increase `NOTION_DELETE_THROTTLE_MS` (350 → 500 or 700)
- Lower `NOTION_MAX_CLEAR_BLOCKS_PER_RUN` (120 → 60)
- `_pickRetrySleepMs` already respects `Retry-After` header

### Bootstrap.gs remained after Phase 8 cleanup

Risk: Secrets-embedded code in project.
Fix:
1. Editor file list → right-click `Bootstrap.gs` → Delete
2. `clasp pull` (to sync state)
3. Verify by `clasp pull` + `ls *.gs` (should not include Bootstrap.gs)

### Webhook not received

Check order:
1. tl:dv Webhook configured URL has `?t=<correct secret>`
2. Web App URL ends with `/exec` (not `/dev`)
3. Web App access setting: "Anyone" (not "Only myself")
4. Sample POST works:
   ```bash
   python -c "import urllib.request,json;r=urllib.request.Request('URL?t=SECRET',data=json.dumps({'id':'t','event':'MeetingReady','data':{'id':'x'}}).encode(),headers={'Content-Type':'application/json'});print(urllib.request.urlopen(r).read())"
   ```
5. Logs have `webhook_received` entries with recent timestamps

### Japanese transcript looks wrong

Symptom: `ゲ ロ ン ち ゃ ん` (1-char spaces)
Cause: tl:dv API peculiarity for Japanese
Fix: already handled in `_normalizeJpText`. If seen in Notion, it means:
- Page was synced before v3 fix → bump SCHEMA_VERSION to force re-sync
- Code `Code.gs _normalizeJpText` is disabled/broken — verify it's called inside `_appendTranscriptSection_`

### `state_parse_failed_reset` appeared

State JSON got corrupted (partial write, encoding issue).
Recovery:
1. GAS editor → ⚙️ → Script Properties
2. Find `STATE_BACKUP_YYYY-MM-DD` key (the date of the corruption)
3. Copy its value
4. Paste into `STATE` key
5. Run `debugDumpState` to verify recovery

If backup too old or missing, run `forceFullResync` to restart from scratch.

## Known Bugs Detail

Full technical breakdown of the bugs referenced in [SKILL.md#known-bugs-registry](../SKILL.md#known-bugs-registry).

### 1. `is_datetime: true` → Notion 400

Notion Date property API accepts only `{ start, end? }` — `is_datetime` is auto-detected from the `start` value's format (ISO with time vs date-only). Passing it explicitly triggers `body.properties.Date.date.is_datetime should be not present`.
- Fixed in: `_buildPropertiesNoHash` in `Code.gs` (omits the field)
- See: [schema.md#meetings-db-13-properties](schema.md#meetings-db-13-properties) Date row

### 2. Japanese transcript 1-char spacing

tl:dv returns Japanese transcripts as `ゲ ロ ン ち ゃ ん` (half-width space between every non-ASCII character). English transcripts unaffected.
- Fixed in: `_normalizeJpText` in `Code.gs`
- Regex: `/(?<=[^\x00-\x7F])\s(?=[^\x00-\x7F])/g` — deletes single spaces between two non-ASCII chars

### 3. Logger `_redactObj` infinite recursion

Passing GAS-native objects (e.g., `ScriptApp.Trigger`) to `L.info/warn/error` caused `RangeError: Maximum call stack size exceeded` because objects have circular refs.
- Fixed in: `Logger.gs` — `_redactObj` now has `MAX_DEPTH=8` and a `seen WeakSet` for cycle detection
- Mitigation pattern: extract primitive fields before logging GAS objects

### 4. tl:dv 403 on old `/notes`

Old meetings (ownership changed, archived plans) return 403 on `/meetings/XXX/notes` and `/transcript` but 200 on `/meetings/XXX` metadata.
- Fixed in: `tldvFetch_` accepts `allow403: true` → returns `null` instead of throwing. `getNotes` and `getTranscript` use this flag.
- Effect: meeting syncs with metadata only (no topic summary, no transcript). Marked in log as `tldv_403_skip`.

### 5. v2 topic time-range non-monotonic

See [architecture.md#transcript-chunking-design-rationale](architecture.md#transcript-chunking-design-rationale).

### 6. v2 + v1 Topics double-print

See [architecture.md#transcript-chunking-design-rationale](architecture.md#transcript-chunking-design-rationale).

### 7. Webhook fail-open (pre-v3.0)

v2 and earlier: `TLDV_WEBHOOK_SECRET` was optional. Missing secret → Webhook accepted all requests including forged POSTs.
- Fixed in: `doPost` (v3.0) checks secret at entry, returns `webhook_secret_not_configured` ERROR if not set. `isWebhookAuthRequired_()` always returns true.

### 8. Cloudflare 1010 on tl:dv API

Cloudflare bot filter blocks bare curl requests → `error code: 1010`.
- Fixed in: `tldvFetch_` in `TldvClient.gs` now sets `User-Agent: Mozilla/5.0 (GAS tldv-notion-sync)` header (v3.1.0+).
- If you hand-roll tl:dv calls for debugging (curl/Python/PowerShell), remember to include a browser-like `User-Agent` header, otherwise you'll hit 1010.

## Critical Tips

Full list (Top 3 are in [SKILL.md#top-3-critical-tips](../SKILL.md#top-3-critical-tips)):

4. **Webhook event names are camelCase**: `MeetingReady` and `TranscriptReady` — exactly these strings, no spaces. The tl:dv UI provides a dropdown so exact spelling is handled, but any API-driven registration must match exactly.

5. **Never pass `ScriptApp.Trigger` objects to `L.info`** — they have circular refs. `_redactObj` has a depth limit now but the safer pattern is to extract primitive properties (id, function name, next run) before logging.

6. **Bootstrap.gs must be deleted from GAS side after Script Properties setup**. `clasp push` does not always delete files removed locally — always verify in the GAS editor UI. See [deployment.md#method-a-recommended-bootstrapgs](deployment.md#secret-management).

7. **SCHEMA_VERSION bump triggers full re-sync**: content_hash includes SCHEMA_VERSION, so changing it forces hash mismatch on all existing pages. Use when chunking strategy changes.

8. **Web App re-deploy keeps the same URL** when you use "Manage Deployments → Edit → New Version". Creating "New Deployment" gets a different URL and breaks tl:dv Webhook. Always edit existing. See [deployment.md#re-deploy-after-code-changes](deployment.md#re-deploy-after-code-changes).

## Reviving dead_letter Items

### reviveMeeting (single item)

🔴 **`reviveMeeting(meetingId)` takes a required argument, but GAS editor's ▶ button invokes with NO argument.** Direct click fails with "undefined meetingId".

Use this wrapper pattern:

**Step 1**: In the GAS editor, add at the end of any `.gs` file:
```javascript
function _reviveTarget() {
  // Replace with the actual meetingId from dead_letters
  return reviveMeeting('PASTE_MEETING_ID_HERE');
}
```

**Step 2**: Save (Ctrl+S).

**Step 3**: Function selector → `_reviveTarget` → ▶ Run.

**Step 4**: Expected log: `{"meetingId":"...","msg":"dead_letter_revived"}` and return value `revived: xxxxx`.

**Step 5**: After revival, delete `_reviveTarget` from the file (cleanup).

### reviveAllDeadLetters (bulk)

This function **already exists** in `Code.gs` (not something you need to write). But it requires the `LockService` lock, so stop triggers first:

```
1. removeTriggers       (releases lock)
2. reviveAllDeadLetters  (moves all dead_letters → processing_queue)
3. installTriggers      (resumes automatic processing)
```

Expected log: `{"count": N, "msg": "revive_all_dead_letters"}`.

### Recovery After Root Cause Fix

1. Identify root cause from `debugDumpState` output (see [diagnosis-first](#diagnosis-first-read-current-state))
2. Fix the code and `clasp push --force`
3. Re-deploy Web App if `doPost`/`doGet` changed (see [deployment.md#re-deploy-after-code-changes](deployment.md#re-deploy-after-code-changes))
4. `removeTriggers` → `reviveAllDeadLetters` → `syncLoop` (test manually) → `installTriggers`

## Pause Backfill (temporary)

To pause backfill without losing progress (e.g., during investigation):

```javascript
// Add to any .gs file temporarily
function pauseBackfill() {
  const state = loadState();
  state.cursor.backfill_complete = true;
  saveState(state);
  return 'paused';
}
```

Run once via editor. Next `syncLoop` will see `backfill_complete=true` and skip page fetching. Existing queue items continue to process.

To resume: run `runBackfill()` (resets cursor + re-enqueues).

## Notion Relation Loss Recovery

If `Source Meeting` relation on an `Action Items` page is accidentally removed (manual edit / Notion sync conflict), the reverse lookup in `findActionItemsForMeeting(pageId)` won't see it. Impact: duplicate action items on next re-sync.

Recovery:
1. Identify affected Meeting page (`Content Hash` clear or `Sync Status` set to `Queued`)
2. Next `syncLoop` re-processes the meeting → Action Items recreated with correct relation
3. Orphan Action Items (with missing relation) can be identified via Notion Database view filtered by `Source Meeting is empty`, then manually archived

## Notion Option 100 Limit

Multi-select and select properties have a Notion-side limit of **100 distinct option values** per database. Long-term `Topics` multi_select accumulation can hit this.

Symptom: `notion_4xx` with `code: 400` and body mentioning `options`.

Mitigation:
- Periodically prune unused `Topics` options in Notion UI (Meetings DB → Topics column header → remove option)
- Or migrate `Topics` from multi_select to rich_text (lose per-option filtering but avoid limit)

## Cloudflare 1010 Workaround

If accessing tl:dv API manually (outside this skill's `tldvFetch_`), you may see:
```
error code: 1010
```

This is Cloudflare's bot filter. The fix is a browser-like `User-Agent` header:

**Inside the GAS code**: `tldvFetch_` in `TldvClient.gs` sets `User-Agent: Mozilla/5.0 (GAS tldv-notion-sync)` (v3.1.0+).

**For manual debugging**:
- curl: `curl -H "User-Agent: Mozilla/5.0" -H "x-api-key: XXX" https://pasta.tldv.io/v1alpha1/meetings`
- Python: `urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0', 'x-api-key': 'XXX'})`
- PowerShell: `Invoke-RestMethod -UserAgent "Mozilla/5.0" -Headers @{'x-api-key'='XXX'} -Uri ...`

## Emergency Kill Switch

If something is catastrophically wrong (spamming Notion, looping):

```
1. removeTriggers          (stops periodic processing)
2. In GAS editor, disable Web App: Deploy → Manage Deployments → existing → Archive
   (this stops Webhook receipt)
3. Investigate
4. Fix
5. Re-deploy Web App + installTriggers
```
