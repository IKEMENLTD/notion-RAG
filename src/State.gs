/**
 * State.gs
 * 同期ジョブの進捗カーソル + キュー + リトライ + in-flight を管理する。
 *
 * state構造:
 *   cursor.last_page_processed   : backfill 次読み込みページ (1始まり)
 *   cursor.backfill_complete     : backfill 完了フラグ
 *   cursor.max_happened_at       : 全ページで見た最大 happenedAt (incremental cursor)
 *   processing_queue[]           : { meetingId, enqueuedAt, attempts }  (FIFO)
 *   retry_queue[]                : { meetingId, lastError, nextAt, attempts } (nextAt昇順保持)
 *   in_flight[]                  : { meetingId, startedAt } (処理中、orphan回復用)
 *   seen_event_ids[]             : 最大 SEEN_EVENT_IDS_MAX のリングバッファ (replay対策)
 *   dead_letters[]               : 最終退場した meetingId とエラー (最大100)
 *   stats                        : { totalSynced, lastSyncAt, errors24h[] }
 */

const STATE_KEY = 'STATE';

// ---- 永続化 ----

function loadState() {
  const raw = PropertiesService.getScriptProperties().getProperty(STATE_KEY);
  if (!raw) return defaultState_();
  try {
    const s = JSON.parse(raw);
    return mergeDefaults_(s);
  } catch (e) {
    // parse失敗時は backup キーに raw を退避してからリセット (M-6 対策)
    const backupKey = `STATE_BACKUP_${new Date().toISOString().slice(0, 10)}`;
    try { PropertiesService.getScriptProperties().setProperty(backupKey, raw.slice(0, 450 * 1024)); }
    catch (_) {}
    L.warn('state_parse_failed_reset', { err: String(e).slice(0, 200), backupKey });
    return defaultState_();
  }
}

function saveState(state) {
  // 最初のstringify。上限超過時は trim & 再stringify。
  let str = JSON.stringify(state);
  if (str.length > CONFIG.STATE_BYTES_SOFT_LIMIT) {
    trimState_(state);
    str = JSON.stringify(state);
  }
  if (str.length > 450 * 1024) {
    // Property 500KB 硬直制限ギリ手前。最後の防衛線
    // in_flight は削らない (データロス直結)
    L.error('state_hard_overflow_truncating', { bytes: str.length });
    state.processing_queue = state.processing_queue.slice(-800);
    state.retry_queue = state.retry_queue.slice(-400);
    state.seen_event_ids = state.seen_event_ids.slice(-100);
    state.dead_letters = state.dead_letters.slice(-50);
    str = JSON.stringify(state);
  }
  PropertiesService.getScriptProperties().setProperty(STATE_KEY, str);
}

function trimState_(state) {
  // errors24h: 24時間超を削除
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  state.stats.errors24h = (state.stats.errors24h || []).filter(ts => new Date(ts).getTime() >= cutoff);
  // dead_letters は最大100
  if (state.dead_letters.length > 100) state.dead_letters = state.dead_letters.slice(-100);
  // seen_event_ids
  if (state.seen_event_ids.length > CONFIG.SEEN_EVENT_IDS_MAX) {
    state.seen_event_ids = state.seen_event_ids.slice(-CONFIG.SEEN_EVENT_IDS_MAX);
  }
}

function defaultState_() {
  return mergeDefaults_({});
}

function mergeDefaults_(s) {
  return {
    cursor: Object.assign({
      last_page_processed: 0,
      backfill_complete: false,
      max_happened_at: null,
    }, s.cursor || {}),
    processing_queue: s.processing_queue || [],
    retry_queue: s.retry_queue || [],
    in_flight: s.in_flight || [],
    seen_event_ids: s.seen_event_ids || [],
    dead_letters: s.dead_letters || [],
    stats: Object.assign({
      totalSynced: 0,
      lastSyncAt: null,
      lastSyncMeetingId: null,
      errors24h: [],
    }, s.stats || {}),
  };
}

// ---- Queue ----

function queueSize(state) {
  return (state.processing_queue.length || 0) +
         (state.retry_queue.length || 0) +
         (state.in_flight.length || 0);
}

function hasSeenEvent(state, eventId) {
  if (!eventId) return false;
  return state.seen_event_ids.indexOf(eventId) !== -1;
}

function markEventSeen(state, eventId) {
  if (!eventId) return;
  state.seen_event_ids.push(eventId);
  if (state.seen_event_ids.length > CONFIG.SEEN_EVENT_IDS_MAX) {
    state.seen_event_ids = state.seen_event_ids.slice(-CONFIG.SEEN_EVENT_IDS_MAX);
  }
}

function enqueue(state, meetingId) {
  if (!meetingId || typeof meetingId !== 'string') return false;
  if (queueSize(state) >= CONFIG.QUEUE_SOFT_LIMIT) {
    L.warn('queue_soft_limit_reached', { size: queueSize(state), meetingId });
    return false;
  }
  // dead_letter 済みは再enqueueしない (無限ループ防止)
  const isDead = state.dead_letters.some(x => x.meetingId === meetingId);
  if (isDead) {
    L.info('skip_enqueue_dead_letter', { meetingId });
    return false;
  }
  // 重複チェック (processing/retry/in_flight)
  const inProc = state.processing_queue.some(x => x.meetingId === meetingId);
  if (inProc) return false;
  const inRetry = state.retry_queue.some(x => x.meetingId === meetingId);
  if (inRetry) return false;
  const inFlight = state.in_flight.some(x => x.meetingId === meetingId);
  if (inFlight) return false;

  state.processing_queue.push({
    meetingId,
    enqueuedAt: new Date().toISOString(),
    attempts: 0,
  });
  return true;
}

/**
 * retry_queueから「到来済み」のitemを processing_queue の末尾に戻し、
 * processing_queue 先頭を1件取り出して in_flight に移す (atomic)。
 * 呼び出し側は saveState(state) を呼んで永続化する責任を持つ。
 *
 * orphanRecoveries と partialAttempts はin_flight経由でも失われないよう伝播する。
 */
function dequeueForProcessing(state) {
  // 1. retry_queue の due item を processing_queue 末尾へ
  const now = Date.now();
  const ready = [];
  state.retry_queue = state.retry_queue.filter(item => {
    if (new Date(item.nextAt).getTime() <= now) {
      ready.push(item);
      return false;
    }
    return true;
  });
  for (const r of ready) state.processing_queue.push(r);

  // 2. 先頭1件取得
  const item = state.processing_queue.shift();
  if (!item) return null;

  // 3. in_flight へ移動 (メタ情報すべて伝播)
  state.in_flight.push({
    meetingId: item.meetingId,
    startedAt: new Date().toISOString(),
    attempts: item.attempts || 0,
    orphanRecoveries: item.orphanRecoveries || 0,
    partialAttempts: item.partialAttempts || 0,
  });
  return item;
}

/**
 * 処理中アイテムを in_flight から削除 (成功時)
 */
function completeInFlight(state, meetingId) {
  state.in_flight = state.in_flight.filter(x => x.meetingId !== meetingId);
}

/**
 * 処理失敗 → リトライキューへ登録 + in_flight から削除
 */
function requeueForRetry(state, item, err) {
  completeInFlight(state, item.meetingId);
  const attempts = (item.attempts || 0) + 1;
  if (attempts > CONFIG.MAX_RETRIES) {
    L.error('giveup_after_max_retries', { meetingId: item.meetingId, err: redactString_(String(err)).slice(0, 300) });
    state.dead_letters.push({
      meetingId: item.meetingId,
      err: redactString_(String(err)).slice(0, 300),
      diedAt: new Date().toISOString(),
    });
    recordErrorStats_(state);
    return;
  }
  const delayMin = Math.max(2, Math.min(60, Math.pow(2, attempts))); // 2,4,8,16,32
  const retryItem = {
    meetingId: item.meetingId,
    attempts,
    lastError: redactString_(String(err)).slice(0, 300),
    nextAt: new Date(Date.now() + delayMin * 60 * 1000).toISOString(),
  };
  // nextAt昇順に挿入 (dequeue コスト削減)
  const i = state.retry_queue.findIndex(x => new Date(x.nextAt).getTime() > new Date(retryItem.nextAt).getTime());
  if (i < 0) state.retry_queue.push(retryItem);
  else state.retry_queue.splice(i, 0, retryItem);
}

/**
 * 起動時に呼び、in_flight で長時間残っているアイテムを retry_queue に回復。
 * (前回実行が強制kill されたケースの救済)
 * orphanは環境原因 (GAS強制kill等) なので attempts は据え置き、dead_letter直行を避ける。
 */
function recoverOrphanedInFlight(state) {
  const now = Date.now();
  const orphans = [];
  state.in_flight = state.in_flight.filter(x => {
    if (now - new Date(x.startedAt).getTime() > CONFIG.IN_FLIGHT_TTL_MS) {
      orphans.push(x);
      return false;
    }
    return true;
  });
  if (orphans.length) {
    L.warn('recover_orphans', { count: orphans.length });
    for (const o of orphans) {
      // orphan は環境原因 (GAS強制kill等) なので attempts 据え置き。
      // ただし無限回復防止のため orphanRecoveries でカウント、10回超で dead_letter。
      const orphanCount = (o.orphanRecoveries || 0) + 1;
      if (orphanCount > 10) {
        L.error('orphan_max_recoveries', { meetingId: o.meetingId, orphanCount });
        state.dead_letters.push({
          meetingId: o.meetingId,
          err: 'orphan_recovery_exceeded',
          diedAt: new Date().toISOString(),
        });
        recordErrorStats_(state);
        continue;
      }
      state.retry_queue.push({
        meetingId: o.meetingId,
        attempts: o.attempts || 0,
        orphanRecoveries: orphanCount,
        partialAttempts: o.partialAttempts || 0,
        lastError: 'orphan_recovery',
        nextAt: new Date(Date.now() + 60 * 1000).toISOString(), // 1分後リトライ
      });
    }
  }
}

function recordSuccess(state, meetingId) {
  completeInFlight(state, meetingId);
  state.stats.totalSynced = (state.stats.totalSynced || 0) + 1;
  state.stats.lastSyncAt = new Date().toISOString();
  state.stats.lastSyncMeetingId = meetingId;
}

/**
 * 部分進捗のため同じ meeting を再投入する。
 * attempts は据え置き、partialAttempts をインクリメント。
 * N回超えると dead_letter に入れる (無限 partial ループ防止)。
 */
function requeuePartial(state, meetingId) {
  const inFlightItem = state.in_flight.find(x => x.meetingId === meetingId);
  completeInFlight(state, meetingId);

  const partialCount = ((inFlightItem && inFlightItem.partialAttempts) || 0) + 1;
  if (partialCount > CONFIG.MAX_PARTIAL_ATTEMPTS) {
    L.error('partial_max_attempts_exceeded', { meetingId, partialCount });
    state.dead_letters.push({
      meetingId,
      err: 'partial_progress_exceeded',
      diedAt: new Date().toISOString(),
    });
    recordErrorStats_(state);
    return;
  }
  // 既に再enqueue されているなら何もしない
  if (state.processing_queue.some(x => x.meetingId === meetingId)) return;
  if (state.retry_queue.some(x => x.meetingId === meetingId)) return;
  if (state.dead_letters.some(x => x.meetingId === meetingId)) return;
  state.processing_queue.push({
    meetingId,
    enqueuedAt: new Date().toISOString(),
    attempts: (inFlightItem && inFlightItem.attempts) || 0,
    orphanRecoveries: (inFlightItem && inFlightItem.orphanRecoveries) || 0,
    partialAttempts: partialCount,
  });
}

/**
 * dead_letter から meeting を手動復活させる。
 */
function reviveFromDeadLetter(state, meetingId) {
  const idx = state.dead_letters.findIndex(x => x.meetingId === meetingId);
  if (idx === -1) return false;
  state.dead_letters.splice(idx, 1);
  state.processing_queue.push({
    meetingId,
    enqueuedAt: new Date().toISOString(),
    attempts: 0,
    orphanRecoveries: 0,
    partialAttempts: 0,
  });
  return true;
}

function recordErrorStats_(state) {
  state.stats.errors24h = state.stats.errors24h || [];
  state.stats.errors24h.push(new Date().toISOString());
  // 24h フィルタはsaveState時のtrim側で行う
}

function hasRemainingWork(state) {
  return state.processing_queue.length > 0 ||
         state.retry_queue.length > 0 ||
         state.in_flight.length > 0 ||
         !state.cursor.backfill_complete;
}
