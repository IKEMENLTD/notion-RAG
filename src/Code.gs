/**
 * Code.gs
 * エントリーポイント + 会議処理コア。
 *
 * エントリ:
 *   setup()                 : 初回接続確認 (手動)
 *   installTriggers()       : トリガー設置 (手動)
 *   removeTriggers()        : トリガー全削除 (手動・自プロジェクトのsync用のみ)
 *   runBackfill()           : 初回バックフィル起動 (手動)
 *   syncLoop()              : 時間駆動 (5min)
 *   runIncrementalFetch()   : 時間駆動 (15min)
 *   doPost(e)               : Web App (Webhook)
 *   doGet(e)                : Web App (status)
 */

// =====================================================
// setup
// =====================================================

function setup() {
  _invalidateSecretCache();
  L.info('setup_start');

  // Notion
  try {
    Notion.pingDatabase(CONFIG.NOTION_MEETINGS_DB_ID);
    L.info('notion_meetings_ok');
  } catch (e) {
    throw new Error(`Notion Meetings DB接続失敗: ${redactString_(String(e)).slice(0, 200)}`);
  }
  try {
    Notion.pingDatabase(CONFIG.NOTION_ACTION_ITEMS_DB_ID);
    L.info('notion_action_items_ok');
  } catch (e) {
    throw new Error(`Notion Action Items DB接続失敗 (Integrationへのshare忘れ?): ${redactString_(String(e)).slice(0, 200)}`);
  }

  // tl:dv
  try {
    const r = Tldv.listMeetings(1);
    L.info('tldv_ok', { total: r.total, pageSize: r.pageSize, pages: r.pages });
  } catch (e) {
    throw new Error(`tl:dv接続失敗: ${redactString_(String(e)).slice(0, 200)}`);
  }

  // Claude (enrichment有効時のみ)
  if (CONFIG.ENABLE_ENRICHMENT) {
    if (!getClaudeApiKey_()) {
      L.warn('enrichment_enabled_but_no_key');
    } else {
      try {
        const r = callClaudeWithRetry_('Reply with just the word OK.');
        L.info('claude_ok', { echo: String(r.text).slice(0, 40) });
      } catch (e) {
        L.warn('claude_failed', { err: redactString_(String(e)).slice(0, 200) });
      }
    }
  }

  // Webhook secret (推奨)
  if (!getWebhookSecret_()) {
    L.warn('webhook_secret_missing_public_endpoint');
  }

  L.info('setup_done');
  return 'OK (ログで詳細確認)';
}

// =====================================================
// trigger 管理
// =====================================================

const MANAGED_HANDLERS = ['syncLoop', 'runIncrementalFetch'];

function installTriggers() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('installTriggers: could not acquire lock');
  try {
    _removeManagedTriggers_();
    ScriptApp.newTrigger('syncLoop').timeBased().everyMinutes(5).create();
    ScriptApp.newTrigger('runIncrementalFetch').timeBased().everyMinutes(15).create();
    L.info('triggers_installed');
    return 'installed';
  } finally {
    lock.releaseLock();
  }
}

function removeTriggers() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('removeTriggers: could not acquire lock');
  try {
    _removeManagedTriggers_();
  } finally {
    lock.releaseLock();
  }
}

function _removeManagedTriggers_() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  for (const t of triggers) {
    if (MANAGED_HANDLERS.indexOf(t.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  }
  L.info('triggers_removed', { removed });
}

/**
 * dead_letter から復活させる。エディタで手動実行:
 *   reviveMeeting('abc123xyz')
 */
function reviveMeeting(meetingId) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('busy');
  try {
    const state = loadState();
    const ok = reviveFromDeadLetter(state, meetingId);
    if (ok) {
      saveState(state);
      L.info('dead_letter_revived', { meetingId });
      return `revived: ${meetingId}`;
    }
    return `not found in dead_letters: ${meetingId}`;
  } finally {
    lock.releaseLock();
  }
}

// =====================================================
// backfill
// =====================================================

function runBackfill() {
  const state = loadState();
  state.cursor.last_page_processed = 0;
  state.cursor.backfill_complete = false;
  state.cursor.max_happened_at = null;
  saveState(state);
  L.info('backfill_reset');
  syncLoop();
  return 'backfill started (triggers continue)';
}

// =====================================================
// syncLoop (5min)
// =====================================================

function syncLoop() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    L.info('sync_skip_locked');
    return;
  }
  const startedAt = Date.now();
  const budgetFn = () => (Date.now() - startedAt) < CONFIG.SAFE_EXECUTION_MS;
  let state = loadState();

  try {
    recoverOrphanedInFlight(state);

    // 1. backfill が未完了なら1ページ分enqueue (safe-guardで失敗しても続行)
    if (!state.cursor.backfill_complete && budgetFn()) {
      try {
        _backfillOnePage(state);
      } catch (e) {
        L.error('backfill_page_failed', { err: redactString_(String(e)).slice(0, 200) });
      }
      saveState(state);
    }

    // 2. キューから処理 (ITEMS_PER_RUN件または時間切れまで)
    // partial もカウントに入れて同一meetingの永続独占を防ぐ
    let processed = 0;
    let partial = 0;
    while ((processed + partial) < CONFIG.ITEMS_PER_RUN && budgetFn()) {
      const item = dequeueForProcessing(state);
      if (!item) break;
      saveState(state); // dequeue の in_flight を先に永続化

      try {
        const result = _processOne(item, state, budgetFn);
        if (result === 'partial') {
          // 部分進捗: 再投入、attempts は増やさず、recordSuccess もしない
          requeuePartial(state, item.meetingId);
          partial++;
        } else {
          recordSuccess(state, item.meetingId);
          processed++;
        }
      } catch (e) {
        L.error('process_failed_requeue', { meetingId: item.meetingId, err: redactString_(String(e)).slice(0, 200) });
        requeueForRetry(state, item, e);
      }
      saveState(state);
    }

    L.info('sync_loop_done', {
      processed,
      partial,
      queueLen: state.processing_queue.length,
      retryLen: state.retry_queue.length,
      inFlight: state.in_flight.length,
      elapsedMs: Date.now() - startedAt,
    });
  } finally {
    lock.releaseLock();
  }
}

// =====================================================
// incremental fetch (15min)
// =====================================================

function runIncrementalFetch() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    L.info('incremental_skip_locked');
    return;
  }
  try {
    const state = loadState();
    if (!state.cursor.backfill_complete) {
      L.info('incremental_skip_backfill_in_progress');
      return;
    }
    const cursorMs = state.cursor.max_happened_at
      ? new Date(state.cursor.max_happened_at).getTime() : 0;
    let latestMs = cursorMs;
    let added = 0;

    // page=1 から「cursor より古い会議が現れる or 空」まで辿る
    // 前提: tl:dv /meetings は happenedAt 降順で返す (API仕様で明示されていないが観測動作)
    for (let page = 1; page <= CONFIG.INCREMENTAL_MAX_PAGES; page++) {
      const list = Tldv.listMeetings(page);
      const results = list.results || [];
      if (!results.length) break;

      let foundOlder = false;
      for (const m of results) {
        const ts = new Date(m.happenedAt).getTime();
        if (!isFinite(ts)) continue;
        if (ts > cursorMs) {
          if (enqueue(state, m.id)) added++;
          if (ts > latestMs) latestMs = ts;
        } else {
          foundOlder = true;
        }
      }
      if (foundOlder) break;
      if (page >= (list.pages || 1)) break;
    }

    if (latestMs > cursorMs) {
      state.cursor.max_happened_at = new Date(latestMs).toISOString();
    }
    saveState(state);
    L.info('incremental_done', { added });
  } finally {
    lock.releaseLock();
  }
}

// =====================================================
// Webhook (Web App doPost)
// =====================================================

function doPost(e) {
  try {
    // 1. 認証ファースト (未認証リクエストでのログ発火を最小化)
    // secret rotation に即時対応するため毎回 cache 無効化
    _invalidateSecretCache();
    const secret = getWebhookSecret_();
    if (!secret) {
      L.error('webhook_secret_not_configured');
      return _jsonResp({ ok: false, err: 'not_configured' });
    }
    const provided = (e && e.parameter && e.parameter[CONFIG.WEBHOOK_TOKEN_QUERY_PARAM]) || '';
    if (!_timingSafeEq(provided, secret)) {
      return _jsonResp({ ok: false, err: 'unauthorized' });
    }

    // 2. 認証済み後の基本validate
    if (!e || !e.postData || typeof e.postData.contents !== 'string') {
      return _jsonResp({ ok: false, err: 'bad_request' });
    }
    const length = (e.postData.length != null) ? e.postData.length : e.postData.contents.length;
    if (length > CONFIG.WEBHOOK_MAX_BODY_BYTES) {
      L.warn('webhook_oversize', { bytes: length });
      return _jsonResp({ ok: false, err: 'payload_too_large' });
    }
    const ctype = String(e.postData.type || '');
    if (ctype && !/^application\/json/i.test(ctype)) {
      return _jsonResp({ ok: false, err: 'unsupported_media' });
    }

    // 3. JSON parse
    let payload;
    try { payload = JSON.parse(e.postData.contents); }
    catch (_) { return _jsonResp({ ok: false, err: 'invalid_json' }); }

    // 4. meetingId抽出 (MeetingReadyはdata.id=meetingId, TranscriptReadyはdata.meetingId=meetingId)
    const event = String(payload.event || '');
    const data = (payload && payload.data) || {};
    const meetingId = String(data.meetingId || data.id || '').trim();
    if (!meetingId || !/^[A-Za-z0-9_\-]{1,128}$/.test(meetingId)) {
      return _jsonResp({ ok: false, err: 'invalid_meetingId' });
    }

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      return _jsonResp({ ok: false, err: 'busy' });
    }
    try {
      const state = loadState();
      // 5. replay dedup (eventIdが無ければ合成して dedup 対象化)
      let eventId = payload.id || payload.eventId;
      if (typeof eventId !== 'string' || eventId.length < 1 || eventId.length > 200) {
        // eventId 欠如時は (meetingId, event, payload.executedAt or now-bucket) から合成
        const bucket = String(payload.executedAt || Math.floor(Date.now() / 60000));
        eventId = _sha256Hex(`${meetingId}|${event}|${bucket}`);
      }
      if (hasSeenEvent(state, eventId)) {
        return _jsonResp({ ok: true, duplicate: true });
      }
      markEventSeen(state, eventId);

      const queued = enqueue(state, meetingId);
      saveState(state);
      L.info('webhook_received', { event, meetingId, queued });
      return _jsonResp({ ok: true, queued });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    L.error('webhook_error', { err: redactString_(String(err)).slice(0, 200) });
    return _jsonResp({ ok: false }); // 詳細は外へ返さない
  }
}

function doGet(e) {
  // 認証: ?t=<WEBHOOK_SECRET> が一致した時のみ詳細返す。無ければ最小情報のみ。
  const secret = getWebhookSecret_();
  const provided = (e && e.parameter && e.parameter[CONFIG.WEBHOOK_TOKEN_QUERY_PARAM]) || '';
  const authed = secret && _timingSafeEq(provided, secret);

  if (!authed) return _jsonResp({ ok: true });

  const state = loadState();
  const verbose = (e && e.parameter && e.parameter.v === '1');
  const resp = {
    ok: true,
    backfill_complete: !!state.cursor.backfill_complete,
    queue: state.processing_queue.length,
    retry: state.retry_queue.length,
    inFlight: state.in_flight.length,
    totalSynced: state.stats.totalSynced || 0,
    lastSyncAt: state.stats.lastSyncAt,
    lastSyncMeetingId: state.stats.lastSyncMeetingId,
    deadLetters: state.dead_letters.length,
    hasMoreWork: hasRemainingWork(state),
  };
  if (verbose) {
    // ?v=1 で dead_letters / retry / in_flight の詳細も返す
    resp.dead_letters_detail = state.dead_letters.slice(0, 50);
    resp.retry_detail = state.retry_queue.slice(0, 20);
    resp.in_flight_detail = state.in_flight.slice(0, 20);
    resp.errors_24h_count = (state.stats.errors24h || []).length;
    resp.cursor = state.cursor;
  }
  return _jsonResp(resp);
}

/**
 * 手動実行用: 全 dead_letter を processing_queue に戻す。
 * 実行前に doGet?v=1 で原因確認すること (APIエラーなら再試行しても無駄)。
 */
/**
 * デバッグ用: 現在のstateをログに出力。エディタから実行。
 * dead_letters / retry / in_flight の中身もログに分割して吐く。
 */
function debugDumpState() {
  const state = loadState();
  L.info('state_dump', {
    backfill_complete: state.cursor.backfill_complete,
    last_page_processed: state.cursor.last_page_processed,
    queue: state.processing_queue.length,
    retry: state.retry_queue.length,
    inFlight: state.in_flight.length,
    deadLetters: state.dead_letters.length,
    totalSynced: state.stats.totalSynced,
    lastSyncAt: state.stats.lastSyncAt,
    errors24h: (state.stats.errors24h || []).length,
  });
  // dead_letters を 1件ずつログに (最大50件)
  const dls = state.dead_letters.slice(0, 50);
  for (let i = 0; i < dls.length; i++) {
    L.info('dead_letter_detail', { i, meetingId: dls[i].meetingId, err: String(dls[i].err || '').slice(0, 250), diedAt: dls[i].diedAt });
  }
  // retry も数件出す
  const rq = state.retry_queue.slice(0, 10);
  for (let i = 0; i < rq.length; i++) {
    L.info('retry_detail', { i, meetingId: rq[i].meetingId, attempts: rq[i].attempts, nextAt: rq[i].nextAt, lastError: String(rq[i].lastError || '').slice(0, 250) });
  }
  const ifl = state.in_flight.slice(0, 10);
  for (let i = 0; i < ifl.length; i++) {
    L.info('in_flight_detail', { i, meetingId: ifl[i].meetingId, startedAt: ifl[i].startedAt, attempts: ifl[i].attempts });
  }
  return `dead_letters=${state.dead_letters.length}, retry=${state.retry_queue.length}, in_flight=${state.in_flight.length} logged`;
}

/**
 * デバッグ用: トリガー一覧をログ出力。
 * 循環参照対策のため ScriptApp オブジェクトは直接渡さず、primitive のみ抽出して渡す。
 */
function debugListTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  const list = [];
  for (let i = 0; i < triggers.length; i++) {
    const t = triggers[i];
    list.push({
      handler: String(t.getHandlerFunction()),
      type: String(t.getTriggerSource()),
      eventType: String(t.getEventType ? t.getEventType() : ''),
      id: String(t.getUniqueId()),
    });
  }
  L.info('triggers_count', { count: list.length });
  for (let i = 0; i < list.length; i++) {
    L.info('trigger_entry', list[i]);
  }
  return `${list.length} triggers logged`;
}

function reviveAllDeadLetters() {
  // lock長めに待つ (syncLoop実行中なら4分保持されるので5分まで待機)
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(300000)) throw new Error('busy after 5min wait - retry during idle period');
  try {
    const state = loadState();
    const ids = state.dead_letters.map(x => x.meetingId);
    for (const id of ids) reviveFromDeadLetter(state, id);
    saveState(state);
    L.info('revive_all_dead_letters', { count: ids.length });
    return `revived ${ids.length} items`;
  } finally { lock.releaseLock(); }
}

/**
 * 手動実行用: 既存 Notion ページ全件の Content Hash をリセット (強制再同期)。
 * v2-topic-toggle スキーマ適用のため等。state.cursor.backfill_complete=false にして
 * tl:dv から全件取り直す方式。
 */
function forceFullResync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('busy');
  try {
    const state = loadState();
    state.cursor.last_page_processed = 0;
    state.cursor.backfill_complete = false;
    state.cursor.max_happened_at = null;
    state.processing_queue = [];  // 重複防止、tl:dv から取り直す
    state.retry_queue = [];
    // in_flight, dead_letters は保持 (dead_letters は enqueue側でブロックしてくれる)
    saveState(state);
    L.info('force_full_resync_triggered');
    return 'full resync queued - backfill will restart on next syncLoop';
  } finally { lock.releaseLock(); }
}

function _jsonResp(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function _timingSafeEq(a, b) {
  a = String(a || '');
  b = String(b || '');
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// =====================================================
// 内部: 1ページ分のbackfill
// =====================================================

function _backfillOnePage(state) {
  const page = (state.cursor.last_page_processed || 0) + 1;
  const list = Tldv.listMeetings(page);
  const results = list.results || [];
  const totalPages = list.pages || 1;

  let added = 0;
  let pageMaxMs = 0;
  for (const m of results) {
    if (enqueue(state, m.id)) added++;
    const ts = new Date(m.happenedAt).getTime();
    if (isFinite(ts) && ts > pageMaxMs) pageMaxMs = ts;
  }
  const cursorMs = state.cursor.max_happened_at ? new Date(state.cursor.max_happened_at).getTime() : 0;
  if (pageMaxMs > cursorMs) state.cursor.max_happened_at = new Date(pageMaxMs).toISOString();

  state.cursor.last_page_processed = page;
  if (page >= totalPages || results.length === 0) {
    state.cursor.backfill_complete = true;
    L.info('backfill_complete', { totalPages, finalPage: page });
  }
  L.info('backfill_page', { page, added, totalPages });
}

// =====================================================
// 内部: 1会議の処理 (5-phase, each保守的にcheckpoint)
// =====================================================

/**
 * 1会議の処理。
 * @return {'done'|'partial'} done=完了、partial=budget切れで継続要、失敗時はthrow
 */
function _processOne(item, state, budgetFn) {
  const meetingId = item.meetingId;
  const itemStartedAt = Date.now();
  const itemBudget = () => budgetFn() && (Date.now() - itemStartedAt) < CONFIG.PER_ITEM_BUDGET_MS;
  L.info('process_start', { meetingId });

  // PHASE 1: tl:dvからfetch (transcript は失敗許容)
  const meeting = Tldv.getMeeting(meetingId);
  if (!meeting || !meeting.id) throw new Error('meeting not found');
  const notes = Tldv.getNotes(meetingId);
  const transcript = Tldv.getTranscript(meetingId); // 失敗時はnull (TldvClient allowFailure)

  // PHASE 2: existing check & hash計算
  const contentHash = _computeHash(meeting, notes, transcript);
  const existing = Notion.findMeetingByTldvId(meetingId);
  if (existing) {
    const existingHash = _readRichText(existing.properties['Content Hash']);
    const existingStatus = _readSelect(existing.properties['Sync Status']);
    // hashが一致し、かつ前回が中断状態(Syncing/Error/Queued)でなければskip
    if (existingHash === contentHash &&
        existingStatus !== CONFIG.SYNC_STATUS.SYNCING &&
        existingStatus !== CONFIG.SYNC_STATUS.ERROR &&
        existingStatus !== CONFIG.SYNC_STATUS.QUEUED) {
      L.info('skip_unchanged', { meetingId });
      return 'done';
    }
  }

  // PHASE 3: enrich
  const enriched = Enricher.enrich(meeting, notes, transcript);

  // PHASE 4: Meeting page upsert (Syncing状態で作成/更新、Content Hash後置)
  let pageId;
  const initialProps = _buildPropertiesNoHash(meeting, enriched);
  initialProps['Sync Status'] = { select: { name: CONFIG.SYNC_STATUS.SYNCING } };

  if (existing) {
    Notion.updatePageProperties(existing.id, initialProps);
    pageId = existing.id;
  } else {
    const created = Notion.createMeetingPage(initialProps);
    pageId = created.id;
  }

  // PHASE 5: 本文再構築 (clear → append)
  try {
    const clearRes = Notion.clearPageContent(pageId, {
      budgetFn: itemBudget,
      maxBlocks: CONFIG.NOTION_MAX_CLEAR_BLOCKS_PER_RUN,
    });
    if (clearRes.remaining) {
      // cleared === 0 は「このrunで1ブロックも消せなかった」=削除不能ブロック残存
      // itemBudget 切れなら次runで進捗するが、budget はまだあって消せないなら skip-only状態
      if (clearRes.cleared === 0 && itemBudget()) {
        // 進捗ゼロで時間もある=削除不能→ PHASE6 に進んで可能な範囲で更新する (force progress)
        L.warn('clear_skipOnly_force_progress', { meetingId });
      } else {
        L.info('clear_partial_yield', { meetingId, cleared: clearRes.cleared });
        return 'partial';
      }
    }
    const blocks = _buildBlocks(meeting, notes, transcript, enriched);
    const appendRes = Notion.appendBlocks(pageId, blocks, { budgetFn: itemBudget });
    if (appendRes.remaining.length > 0) {
      L.info('append_partial_yield', { meetingId, sent: appendRes.sent, remaining: appendRes.remaining.length });
      return 'partial';
    }
  } catch (e) {
    _trySetErrorStatus(pageId);
    throw e;
  }

  // PHASE 6: Action Items (create-first, then archive old)
  try {
    _upsertActionItems(pageId, existing, enriched);
  } catch (e) {
    _trySetErrorStatus(pageId);
    throw e;
  }

  // PHASE 7: 最終 commit (Content Hash + Sync Status)
  // enrichedByLLM=true の時のみ ENRICHED 状態にする (fallback落ち時は SYNCED)
  const finalStatus = enriched.enrichedByLLM
    ? CONFIG.SYNC_STATUS.ENRICHED
    : CONFIG.SYNC_STATUS.SYNCED;
  Notion.updatePageProperties(pageId, {
    'Content Hash': { rich_text: [{ text: { content: contentHash } }] },
    'Sync Status': { select: { name: finalStatus } },
  });
  L.info('process_done', { meetingId, pageId, status: finalStatus });
  return 'done';
}

function _trySetErrorStatus(pageId) {
  if (!pageId) return;
  try {
    Notion.updatePageProperties(pageId, {
      'Sync Status': { select: { name: CONFIG.SYNC_STATUS.ERROR } },
    });
  } catch (_) {}
}

// =====================================================
// Action Items upsert (create-first policy)
// =====================================================

function _upsertActionItems(pageId, existing, enriched) {
  const desired = enriched.actionItems || [];

  // enrichment disabled/失敗で空配列の場合、「データなし」と「意図的に0件」の区別が付かない。
  // データロス防止のため、空配列ならば archive をスキップする (既存items保持)。
  // enrichment 有効で actionItems を積極的に抽出する時だけ入れ替えが走る。
  if (desired.length === 0) {
    L.info('action_items_skip_empty_replacement', { pageId });
    return;
  }

  // 新規Action Items を先に create
  const createdIds = [];
  for (const ai of desired) {
    try {
      const r = Notion.createActionItem(_buildActionItemProperties(ai, pageId));
      if (r && r.id) createdIds.push(r.id);
    } catch (e) {
      L.warn('action_item_create_failed', { task: (ai.task || '').slice(0, 80), err: redactString_(String(e)).slice(0, 120) });
    }
  }
  // 少なくとも1件 create 成功した場合のみ 旧Action Items を archive する (完全失敗時の既存データ保護)
  if (createdIds.length > 0 && existing) {
    const oldItems = Notion.findActionItemsForMeeting(pageId);
    for (const oi of oldItems) {
      if (createdIds.indexOf(oi.id) !== -1) continue; // 自分が今作ったのは残す
      try {
        Notion.archivePage(oi.id);
      } catch (e) {
        L.warn('action_item_archive_failed', { pageId: oi.id, err: redactString_(String(e)).slice(0, 120) });
      }
    }
  }
}

// =====================================================
// プロパティ / ブロック ビルダー
// =====================================================

function _buildPropertiesNoHash(meeting, enriched) {
  const props = {
    'Title': { title: [{ text: { content: String(meeting.name || '(untitled)').slice(0, CONFIG.NOTION_TITLE_MAX) } }] },
    'tldv_id': { rich_text: [{ text: { content: String(meeting.id) } }] },
  };

  // Date (normalize ISO + timezone)。Notion は start の形式で datetime判定する (is_datetime フィールドは存在しない)
  const normalized = _normalizeIso(meeting.happenedAt);
  if (normalized) {
    props['Date'] = { date: { start: normalized } };
  }

  if (typeof meeting.duration === 'number' && isFinite(meeting.duration)) {
    props['Duration (min)'] = { number: Math.round(meeting.duration / 60) };
  }

  // Type (必ずwhitelistから)
  const typeName = normalizeType_(enriched.type, meeting);
  props['Type'] = { select: { name: typeName } };

  // Topics (multi_select, 90chars cap)
  if (enriched.topics && enriched.topics.length) {
    props['Topics'] = {
      multi_select: enriched.topics.slice(0, 10)
        .map(t => String(t).slice(0, 90).trim())
        .filter(Boolean)
        .map(name => ({ name })),
    };
  }

  // Attendees (multi_select, dedup by name or email)
  if (Array.isArray(meeting.invitees) && meeting.invitees.length) {
    const seen = {};
    const items = [];
    for (const p of meeting.invitees) {
      if (!p) continue;
      const name = (p.name || p.email || '').toString().slice(0, 90).trim();
      if (!name || seen[name]) continue;
      seen[name] = true;
      items.push({ name });
      if (items.length >= 25) break;
    }
    if (items.length) props['Attendees'] = { multi_select: items };
  }

  if (meeting.organizer && (meeting.organizer.name || meeting.organizer.email)) {
    props['Organizer'] = {
      rich_text: [{ text: { content: String(meeting.organizer.name || meeting.organizer.email).slice(0, CONFIG.NOTION_RICH_TEXT_MAX) } }],
    };
  }

  if (enriched.executiveSummary) {
    props['Executive Summary'] = {
      rich_text: [{ text: { content: String(enriched.executiveSummary).slice(0, CONFIG.NOTION_RICH_TEXT_MAX) } }],
    };
  }

  // URL (allowlist: https:// のみ)
  const safeUrl = _sanitizeHttpsUrl(meeting.url);
  if (safeUrl) props['Recording URL'] = { url: safeUrl };

  return props;
}

function _buildActionItemProperties(ai, meetingPageId) {
  const props = {
    'Task': { title: [{ text: { content: String(ai.task || '').slice(0, CONFIG.NOTION_TITLE_MAX) } }] },
    'Source Meeting': { relation: [{ id: meetingPageId }] },
    'Status': { select: { name: 'Open' } },
  };
  if (ai.assignee) {
    props['Assignee'] = { rich_text: [{ text: { content: String(ai.assignee).slice(0, 90) } }] };
  }
  if (ai.dueDate && isValidIsoDate_(ai.dueDate)) {
    props['Due Date'] = { date: { start: ai.dueDate } };
  }
  if (CONFIG.PRIORITY_WHITELIST.indexOf(ai.priority) !== -1) {
    props['Priority'] = { select: { name: ai.priority } };
  }
  if (ai.context) {
    props['Context'] = { rich_text: [{ text: { content: String(ai.context).slice(0, CONFIG.NOTION_RICH_TEXT_MAX) } }] };
  }
  return props;
}

function _buildBlocks(meeting, notes, transcript, enriched) {
  const blocks = [];

  if (enriched.executiveSummary) {
    blocks.push(NotionBlock.heading2('📌 Executive Summary'));
    blocks.push(NotionBlock.callout('📌', enriched.executiveSummary));
  }

  // v2: 🗂 Topics & Transcript セクションで transcript と統合表示するため、
  // structuredNotes が取れる場合は独立の Topics セクションは出力しない (二重表示回避)。
  // structuredNotes が無い場合のみ、topic summary をここで出す。
  const hasTopicStructure = notes &&
    Array.isArray(notes.topics) && notes.topics.length > 0 &&
    Array.isArray(notes.structuredNotes) && notes.structuredNotes.length > 0;
  if (!hasTopicStructure && notes && Array.isArray(notes.topics) && notes.topics.length) {
    blocks.push(NotionBlock.heading2('🗂 Topics (tl:dv)'));
    for (const t of notes.topics) {
      blocks.push(NotionBlock.heading3(String((t && t.title) || 'Topic')));
      if (t && t.summary) blocks.push(NotionBlock.paragraph(String(t.summary)));
    }
  }

  if (enriched.keyQuotes && enriched.keyQuotes.length) {
    blocks.push(NotionBlock.heading2('💬 Key Quotes'));
    for (const q of enriched.keyQuotes) {
      const ts = (typeof q.timestamp === 'number') ? `[${_fmtTs(q.timestamp)}]` : '';
      blocks.push(NotionBlock.quote(`"${q.text}" — ${q.speaker || ''} ${ts}`.trim()));
    }
  }

  if (enriched.actionItems && enriched.actionItems.length) {
    blocks.push(NotionBlock.heading2('✅ Action Items'));
    for (const ai of enriched.actionItems) {
      const due = ai.dueDate ? ` (${ai.dueDate})` : '';
      const who = ai.assignee ? `@${ai.assignee} ` : '';
      blocks.push(NotionBlock.todo(`${who}${ai.task}${due}`));
    }
  }

  if (notes && notes.markdownContent) {
    blocks.push(NotionBlock.heading2('📝 Meeting Notes (tl:dv)'));
    const md = notes.markdownContent;
    for (let i = 0; i < md.length; i += CONFIG.NOTION_BLOCK_MAX_CHARS) {
      blocks.push(NotionBlock.paragraph(md.slice(i, i + CONFIG.NOTION_BLOCK_MAX_CHARS)));
    }
  }

  if (transcript && Array.isArray(transcript.data) && transcript.data.length) {
    blocks.push(NotionBlock.divider());
    // hasTopicStructure は上で計算済み (二重表示回避と統一)
    if (hasTopicStructure) {
      blocks.push(NotionBlock.heading2('🗂 Topics & Transcript'));
      _appendTopicSegmentedTranscript(blocks, transcript, notes);
    } else {
      blocks.push(NotionBlock.heading2('📜 Full Transcript'));
      _appendTimeWindowTranscript(blocks, transcript);
    }
  }

  return blocks;
}

/**
 * tl:dvの topics と structuredNotes を使って、トピック単位で transcript を分割する。
 * 各トピックを callout + toggle 内に paragraph で格納。
 */
function _appendTopicSegmentedTranscript(blocks, transcript, notes) {
  const maxStart = transcript.data.reduce((mx, x) => Math.max(mx, x.startTime || 0), 0);
  const toSec = (maxStart > 86400) ? (v => v / 1000) : (v => v);

  // topic id → topic object
  const topicMap = {};
  const topicsSorted = (notes.topics || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  for (const t of topicsSorted) topicMap[t.id] = t;

  // structuredNotes を topicId でグルーピング、時刻昇順に
  const byTopic = {};
  for (const sn of (notes.structuredNotes || [])) {
    if (!sn || !sn.topicId) continue;
    if (!byTopic[sn.topicId]) byTopic[sn.topicId] = [];
    byTopic[sn.topicId].push(sn);
  }
  for (const id in byTopic) {
    byTopic[id].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  }

  // 各 topic の時間範囲を決定 (structuredNotes の timestamp min/max)
  const ranges = [];
  for (const t of topicsSorted) {
    const notesForT = byTopic[t.id] || [];
    if (!notesForT.length) continue;
    const timestamps = notesForT.map(n => toSec(n.timestamp || 0));
    const tsMin = Math.min.apply(null, timestamps);
    const tsMax = Math.max.apply(null, timestamps);
    ranges.push({ topic: t, startSec: tsMin, endSec: tsMax, structuredNotes: notesForT });
  }
  if (!ranges.length) { _appendTimeWindowTranscript(blocks, transcript); return; }

  // ⚠️ 時間順にソート (tl:dv の order が非時系列な場合や topic が時間的に重複する場合の対処)
  ranges.sort((a, b) => a.startSec - b.startSec);

  // transcript 発言を時刻順ソート
  const sortedTranscript = transcript.data.slice().sort((a, b) => (a.startTime || 0) - (b.startTime || 0));

  // 各範囲に transcript 発言を割り当て。境界は次topicのstart or 末尾 とする (gap埋め)。
  // 重複範囲は時系列順で優先割り当て (先勝ち)。
  for (let i = 0; i < ranges.length; i++) {
    const cur = ranges[i];
    const nextStart = (i + 1 < ranges.length) ? ranges[i + 1].startSec : Infinity;
    // cur.startSec から次topicの開始まで (重複あっても時系列先が拾う)
    cur.entries = sortedTranscript.filter(e => {
      const s = toSec(e.startTime || 0);
      return s >= cur.startSec && s < nextStart;
    });
    if (cur.entries.length) {
      cur.actualEnd = toSec(cur.entries[cur.entries.length - 1].startTime || 0);
    } else {
      cur.actualEnd = cur.endSec;
    }
  }

  // topic範囲前の発言 (orphan) を先頭に
  const firstRangeStart = ranges[0].startSec;
  const orphanBefore = sortedTranscript.filter(e => toSec(e.startTime || 0) < firstRangeStart);
  if (orphanBefore.length) {
    _appendTranscriptSection_(blocks, {
      headingText: `⏱ 00:00 | 🔖 Opening`,
      summary: '',
      entries: orphanBefore,
    });
  }

  // 各 topic section を追加
  for (const range of ranges) {
    const headingText = `⏱ ${_fmtTs(range.startSec)}–${_fmtTs(range.actualEnd)} | 🎯 ${range.topic.title || 'Topic'}`;
    _appendTranscriptSection_(blocks, {
      headingText,
      summary: range.topic.summary || '',
      entries: range.entries,
    });
  }
}

/**
 * transcript の 1 section (topic相当 or orphan) を blocks に追加する。
 * heading_3 + callout(summary) + paragraph(speakers) + toggle(transcript) + divider
 */
function _appendTranscriptSection_(blocks, section) {
  blocks.push(NotionBlock.heading3(section.headingText));

  if (section.summary) {
    blocks.push(NotionBlock.callout('📝', section.summary));
  }

  const entries = section.entries || [];
  if (!entries.length) {
    blocks.push(NotionBlock.paragraph('(この区間に発言なし)'));
    blocks.push(NotionBlock.divider());
    return;
  }

  // 話者一覧
  const speakers = Array.from(new Set(entries.map(e => e.speaker).filter(Boolean)));
  const speakersText = speakers.slice(0, CONFIG.TOPIC_SPEAKERS_PREVIEW).join('、') +
    (speakers.length > CONFIG.TOPIC_SPEAKERS_PREVIEW ? ` 他${speakers.length - CONFIG.TOPIC_SPEAKERS_PREVIEW}名` : '');
  if (speakers.length) {
    blocks.push(NotionBlock.paragraph(`💬 ${speakersText}`));
  }

  // transcript 本体を toggle の中に paragraph で。
  // 発言境界で連結し、TOPIC_TRANSCRIPT_MAX_CHARSで打切り、paragraph単位はNOTION_BLOCK_MAX_CHARS。
  const body = entries
    .map(e => `${e.speaker || ''}: ${_normalizeJpText(e.text || '')}`)
    .join('\n');
  const truncated = body.length > CONFIG.TOPIC_TRANSCRIPT_MAX_CHARS;
  const finalBody = truncated
    ? body.slice(0, CONFIG.TOPIC_TRANSCRIPT_MAX_CHARS) + '\n\n... (以下省略、録画URL参照)'
    : body;

  // paragraph 単位で文境界を意識して分割
  const paragraphs = _splitByBoundary(finalBody, CONFIG.NOTION_BLOCK_MAX_CHARS);
  const children = paragraphs.map(p => NotionBlock.paragraph(p));
  const toggleLabel = `📜 Full transcript (${entries.length} turns${truncated ? ', truncated' : ''})`;
  blocks.push(NotionBlock.toggle(toggleLabel, children));

  blocks.push(NotionBlock.divider());
}

/**
 * topic情報が無い会議のフォールバック: 5分窓で発言連結 + 話者ごとにブロック境界。
 */
function _appendTimeWindowTranscript(blocks, transcript) {
  const maxStart = transcript.data.reduce((mx, x) => Math.max(mx, x.startTime || 0), 0);
  const toSec = (maxStart > 86400) ? (v => v / 1000) : (v => v);
  const windowSec = CONFIG.FALLBACK_WINDOW_MIN * 60;

  const sortedTranscript = transcript.data.slice().sort((a, b) => (a.startTime || 0) - (b.startTime || 0));
  const windows = {};
  for (const it of sortedTranscript) {
    const bucket = Math.floor(toSec(it.startTime || 0) / windowSec) * windowSec;
    if (!windows[bucket]) windows[bucket] = [];
    windows[bucket].push(it);
  }
  const bucketKeys = Object.keys(windows).map(Number).sort((a, b) => a - b);
  for (const bucket of bucketKeys) {
    const entries = windows[bucket];
    _appendTranscriptSection_(blocks, {
      headingText: `⏱ ${_fmtTs(bucket)}–${_fmtTs(bucket + windowSec)}`,
      summary: '',
      entries,
    });
  }
}

/**
 * テキストをmaxChar以下の paragraph に分割。できるだけ改行 or 句読点境界で切る。
 */
function _splitByBoundary(text, maxChar) {
  if (!text) return [];
  if (text.length <= maxChar) return [text];
  const out = [];
  let remaining = text;
  while (remaining.length > maxChar) {
    // maxChar 以内で最後の改行を優先、無ければ句読点、無ければ強制カット
    let cut = remaining.lastIndexOf('\n', maxChar);
    if (cut < maxChar * 0.5) cut = -1; // 前半で改行だと非効率、諦める
    if (cut < 0) {
      for (const punct of ['。', '?', '!', '、', '. ', ', ']) {
        const p = remaining.lastIndexOf(punct, maxChar);
        if (p > maxChar * 0.5) { cut = p + punct.length; break; }
      }
    }
    if (cut < 0) cut = maxChar; // 強制カット
    out.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) out.push(remaining);
  return out;
}

// =====================================================
// utilities
// =====================================================

function _fmtTs(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function _sha256Hex(s) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return bytes.map(b => ((b & 0xFF).toString(16).padStart(2, '0'))).join('');
}

function _computeHash(meeting, notes, transcript) {
  const inviteesKey = Array.isArray(meeting.invitees)
    ? meeting.invitees.map(p => p && (p.email || p.name) || '').join('|')
    : '';
  const topicsKey = (notes && Array.isArray(notes.topics))
    ? notes.topics.map(t => `${(t && t.title) || ''}::${(t && t.summary) || ''}`).join('\n')
    : '';
  const structuredKey = (notes && Array.isArray(notes.structuredNotes))
    ? notes.structuredNotes.map(s => `${(s && s.segmentId) || ''}|${(s && s.topicId) || ''}|${(s && s.text) || ''}`).join('\n')
    : '';
  // transcript は全文ハッシュ (length ではなく内容)
  const transcriptKey = (transcript && Array.isArray(transcript.data))
    ? transcript.data.map(x => `${x.speaker || ''}|${x.text || ''}|${x.startTime || 0}`).join('\n')
    : '';
  // SCHEMA_VERSION を含めることでスキーマ変更→全件自動再同期 (マニュアル運用強化)
  return _sha256Hex([
    `schema:${CONFIG.SCHEMA_VERSION}`,
    String(meeting.name || ''),
    String(meeting.happenedAt || ''),
    String(meeting.duration || ''),
    String(_sanitizeHttpsUrl(meeting.url) || ''),
    inviteesKey,
    (notes && notes.markdownContent) || '',
    topicsKey,
    structuredKey,
    transcriptKey,
  ].join('\n---\n'));
}

function _readRichText(prop) {
  if (!prop) return '';
  const arr = prop.rich_text || prop.title || [];
  return arr.map(x => x.plain_text || (x.text && x.text.content) || '').join('');
}

function _readSelect(prop) {
  if (!prop || !prop.select) return '';
  return prop.select.name || '';
}

function _normalizeIso(s) {
  if (!s) return null;
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

/**
 * tl:dv transcript の日本語文字列を正規化する。
 * "ゲ ロ ン" のように1文字ごとに半角空白が入っているのを除去。
 * 非ASCII文字(日本語/中国語等)同士の間の単一空白のみ削除、英単語の空白は保持。
 */
function _normalizeJpText(text) {
  const s = String(text || '');
  if (!s) return s;
  return s.replace(/(?<=[^\x00-\x7F])\s(?=[^\x00-\x7F])/g, '');
}

function _sanitizeHttpsUrl(u) {
  if (typeof u !== 'string') return null;
  if (u.length > 2000) return null;
  // 制御文字拒否
  if (/[\x00-\x1F\x7F]/.test(u)) return null;
  // userinfo拒否 (ホスト偽装防止)
  if (/^https:\/\/[^\/]*@/.test(u)) return null;
  // ホスト + オプショナルpath。厳格化
  if (!/^https:\/\/[A-Za-z0-9][A-Za-z0-9\-\.]{0,253}(:\d{1,5})?(\/[A-Za-z0-9\-\._~:\/?#\[\]@!$&'()*+,;=%]*)?$/.test(u)) {
    return null;
  }
  return u;
}
