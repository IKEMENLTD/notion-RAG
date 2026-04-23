# Architecture Reference

## Core Design Principles

1. **Fail-safe, never fail-silent**: Every failure path goes somewhere trackable (retry_queue → dead_letter). No data loss without a log.
2. **Content-hash-driven idempotency**: Same input → skip. Changed input → re-sync. Schema change → force re-sync.
3. **Time-boxed execution**: Every run has a budget (`SAFE_EXECUTION_MS=3.5min` vs GAS 6min limit). Processing yields cleanly before quota kill.
4. **Topic-semantic chunking**: Transcript stored by topic boundaries (tl:dv structuredNotes), not arbitrary time windows.

## 7-Phase _processOne

```
function _processOne(item, state, budgetFn)
  ↓
PHASE 1: Fetch
  - Tldv.getMeeting(id)           → must succeed
  - Tldv.getNotes(id)              → allow404, allow403
  - Tldv.getTranscript(id)         → allow404, allowFailure (60s timeout tolerance)

PHASE 2: Hash & Skip check
  - _computeHash(meeting, notes, transcript)  ← includes SCHEMA_VERSION
  - Notion.findMeetingByTldvId(id)
  - If existing hash matches AND status=Synced|Enriched → return 'done'
  - Else proceed

PHASE 3: Enrich (optional)
  - Enricher.enrich() 
    - if ENABLE_ENRICHMENT && ANTHROPIC_API_KEY → Claude call
    - else → fallback_ (tl:dv notes summarized)
  - Returns { executiveSummary, type, topics, actionItems, keyQuotes, enrichedByLLM }

PHASE 4: Upsert page (Syncing state)
  - _buildPropertiesNoHash(meeting, enriched)
  - Sync Status = 'Syncing'  ← NOT final Content Hash yet
  - Notion.createMeetingPage() or updatePageProperties()
  
PHASE 5: Rebuild body (clear → append)
  - Notion.clearPageContent() with skipIds + budgetFn
    - If clear.remaining && cleared===0 && budget remaining → force-progress to PHASE 6 (skip-only mode)
    - If clear.remaining && legitimate time-out → return 'partial'
  - _buildBlocks() → _appendTopicSegmentedTranscript or _appendTimeWindowTranscript
  - Notion.appendBlocks() with budget awareness
    - If append.remaining[] > 0 → return 'partial'
  - On any throw → _trySetErrorStatus(pageId) → re-throw

PHASE 6: Action Items (create-first policy)
  - if desired.length === 0 → skip (preserve existing, don't wipe)
  - else:
    - create all new action items
    - if createdIds.length > 0 → archive old (that aren't in createdIds)
    - if all creates failed → keep old (safer than empty)

PHASE 7: Final commit
  - Write Content Hash (final) + Sync Status (Synced/Enriched)
  - Return 'done'
```

**Key invariant**: Content Hash is written ONLY in PHASE 7 after all side effects are complete. If PHASE 4/5/6 throws, hash stays old → next run detects mismatch → retry correctly.

## 4-Queue State Machine

```
                    ┌─────────────────────┐
          Webhook → │  processing_queue   │ (FIFO)
          Backfill →│                     │
                    └──────────┬──────────┘
                               │ dequeueForProcessing()
                               ▼
                    ┌─────────────────────┐
                    │     in_flight       │ (20min TTL)
                    │   (actively being   │
                    │     processed)      │
                    └──────────┬──────────┘
                               │
                    ┌──────────┼──────────┐
                    │          │          │
                Success    partial     throw
                    ↓          ↓          ↓
                    │   requeue    requeueForRetry
                    │   Partial    (exp backoff)
                    │          │          │
                    ↓          ↓          ↓
           recordSuccess  processing   retry_queue
                         queue (end)     (nextAt sorted)
                               │          │
                               │          │ nextAt <= now
                               │          ↓
                               │   processing_queue
                               │
                         ┌─────┴─────┐
                    partialAttempts  attempts
                       > 8 ?         > 5 ?
                         │           │
                         └─────┬─────┘
                               ▼
                    ┌─────────────────────┐
                    │   dead_letters      │ (manual revive required)
                    └─────────────────────┘

  Recovery path (on startup):
    in_flight item startedAt > 20min ago
       → orphanRecoveries++
       → if orphanRecoveries > 10 → dead_letter
       → else → retry_queue (attempts unchanged)
```

Constants:
- `CONFIG.IN_FLIGHT_TTL_MS = 20 * 60 * 1000` (20 min before orphan recovery kicks in) — defined in `Config.gs`
- `CONFIG.MAX_RETRIES = 5` (processing failures before dead_letter) — defined in `Config.gs`
- `CONFIG.MAX_PARTIAL_ATTEMPTS = 8` (partial timeouts before dead_letter) — defined in `Config.gs`
- Orphan recovery cap = `10` (hardcoded in `State.gs` `recoverOrphanedInFlight`, not in Config)

## Transcript Chunking Design Rationale

The v2.1 design emerged from two production bugs in v2.0:

**Bug 1: Topic time-range overlap and non-monotonic order**
tl:dv returns topics in "creation order" (typically presenter-chronological). But if the speaker revisits an earlier topic mid-meeting, `structuredNotes` for that topic contain a mix of early + late timestamps. Without sorting, topic ranges can overlap, show in non-monotonic order (e.g., 13:17 → 05:33), and leave gaps in the transcript.

**Fix**: `ranges.sort((a,b) => a.startSec - b.startSec)` after computing `startSec = min(timestamps)`. Gaps from range boundaries (next topic's start) are filled naturally.

**Bug 2: Double-print of Topics section + Topics & Transcript section**
v2.0 emitted both `🗂 Topics (tl:dv)` (topic summary only, v1-style) and `🗂 Topics & Transcript` (v2-style). The two sections duplicated topic titles.

**Fix**: branch on `hasTopicStructure = notes.topics && notes.structuredNotes`. If true → only emit `🗂 Topics & Transcript` (v2.1). If false → only emit `📜 Full Transcript` with 5-min windows (fallback). Never both.

## Data Flow: Transcript Chunking (v2.1)

```
tl:dv /transcript    tl:dv /notes
  { data: [...] }      { topics: [...], structuredNotes: [...] }
     │                      │
     └──────────┬───────────┘
                ▼
      hasTopicStructure?
        ├─ YES → _appendTopicSegmentedTranscript:
        │    1. groupBy(structuredNotes, topicId) → byTopic
        │    2. for each topic: range = [min(timestamps), max(timestamps)]
        │    3. ranges.sort((a,b) => a.startSec - b.startSec)  ← CRITICAL
        │    4. for each range: 
        │         entries = transcript.filter(e => range.startSec ≤ s < next.startSec)
        │    5. orphanBefore (发言 before first topic) → "🔖 Opening"
        │    6. Emit: heading_3 + callout(summary) + paragraph(💬speakers) + toggle(transcript) + divider
        │
        └─ NO → _appendTimeWindowTranscript (5-min windows, fallback)

Notion block output:
  heading_2: 🗂 Topics & Transcript
    heading_3: ⏱ 03:56-07:50 | 🎯 Topic Title
    callout 📝: Topic summary from tl:dv
    paragraph: 💬 Speaker1、Speaker2
    toggle: 📜 Full transcript (29 turns)
      ↳ paragraph × N (1900 chars max, split on sentence boundaries)
    divider
```

## Synchronization Invariants

1. **Atomicity weaker than ACID**: GAS has no true transactions. PHASE 4 writes properties, PHASE 5 modifies blocks, PHASE 7 commits hash. If interrupted between 5-7, next run detects hash mismatch + re-processes.

2. **Retry idempotency**: Same meeting re-processed yields same hash + same Notion state. Verified by `content_hash` comparison at PHASE 2.

3. **Queue uniqueness**: `enqueue()` rejects duplicates across processing/retry/in_flight/dead_letter. No meeting appears in 2 queues simultaneously.

4. **Event dedup**: `seen_event_ids` (500 ring buffer) prevents Webhook replay attacks. When eventId missing, synthesized from `SHA256(meetingId + event + executedAt-or-now-bucket)`.

5. **LockService single-writer guarantee**: `syncLoop` takes `LockService.getScriptLock()` at entry. Concurrent trigger firings wait up to 5 sec; if not acquired, they log `sync_skip_locked` and exit. `runIncrementalFetch` waits up to 30 sec. `doPost` waits up to 10 sec. This prevents any two writers from modifying state concurrently — no race conditions on the 4-queue state machine.

6. **SCHEMA_VERSION invalidation**: Changing `CONFIG.SCHEMA_VERSION` changes the hash seed for every meeting → all existing `Content Hash` values mismatch → next run re-processes everything. This is the authoritative way to roll out block-structure or chunking changes.

## Limits & Quotas

| Resource | Limit | Mitigation |
|---|---|---|
| GAS execution time | 6min Consumer / 30min Workspace | `SAFE_EXECUTION_MS=3.5min`, budget propagation |
| GAS daily exec | 6hr Consumer / 6hr Workspace | incremental work, 5min trigger |
| GAS URLFetch | 20k/day | 10-20 calls per meeting, sufficient |
| Script Property | 500KB total, 9KB per value | `STATE_BYTES_SOFT_LIMIT=350KB`, auto-trim, BACKUP on parse fail |
| Notion rate | 3 req/s average | `NOTION_DELETE_THROTTLE_MS=350`, `_pickRetrySleepMs` respects Retry-After |
| Notion block | 2000 chars/rich_text, 100 rich_text/block, 100 children/append | `NOTION_RICH_TEXT_MAX=1900`, `NOTION_CHILDREN_PER_CALL=90` |
| UrlFetchApp | 60s timeout (not configurable) | `allowFailure:true` on `/transcript` (null on timeout → continue) |
| Notion Title | 2000 chars | `NOTION_TITLE_MAX=2000` slice |
