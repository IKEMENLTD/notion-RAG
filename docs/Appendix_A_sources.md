# Appendix A: 全ソースコード (完全版)

このファイルは `IMPLEMENTATION_MANUAL.md` の付録です。以下の9ファイルを `IMPLEMENTATION_MANUAL.md` と同じディレクトリに配置してください。

**配置先**: `~/Downloads/tldv_notion_sync/` (Windows: `C:\Users\YOURNAME\Downloads\tldv_notion_sync\`)

| # | ファイル名 | 役割 |
|---|---|---|
| 1 | `appsscript.json` | OAuth scope / Web App 設定 |
| 2 | `Config.gs` | 設定定数 + シークレット取得 |
| 3 | `Logger.gs` | 構造化ログ + redact |
| 4 | `State.gs` | キュー/リトライ/in_flight 管理 |
| 5 | `TldvClient.gs` | tl:dv API wrapper |
| 6 | `NotionClient.gs` | Notion API wrapper + block builders |
| 7 | `Enricher.gs` | Claude enrichment (デフォルトOFF) |
| 8 | `Code.gs` | エントリポイント + 会議処理コア |
| 9 | `.claspignore` | clasp除外設定 |

> 💡 **配布方法**: 本書 (IMPLEMENTATION_MANUAL.md + Appendix_A_sources.md) と **.gs 9ファイルをセット** で渡すこと。単体PDFだけだと実装できない。

---

## 1. `appsscript.json`

```json
{
  "timeZone": "Asia/Tokyo",
  "dependencies": {},
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8",
  "webapp": {
    "executeAs": "USER_DEPLOYING",
    "access": "ANYONE_ANONYMOUS"
  },
  "oauthScopes": [
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/script.scriptapp"
  ]
}
```

> `runtimeVersion: "V8"` 必須。ES6+ 構文 (const/let/arrow/template literal/spread) を使うため。Rhino runtime では動かない。

---

## 2. `Config.gs`

```javascript
/**
 * Config.gs
 * 同期ジョブ全体の設定とシークレットアクセサ。
 * 実キーはスクリプトプロパティ (プロジェクト設定 > スクリプト プロパティ) に保存する。
 */

const CONFIG = {
  // ---- Notion (🔴 自環境のIDに書き換え必須。下記はプレースホルダ) ----
  NOTION_PARENT_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  NOTION_MEETINGS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  NOTION_ACTION_ITEMS_DB_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  NOTION_SYNC_STATE_PAGE_ID: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  NOTION_API_BASE: 'https://api.notion.com/v1',
  NOTION_API_VERSION: '2022-06-28',

  // ---- tl:dv ----
  TLDV_API_BASE: 'https://pasta.tldv.io/v1alpha1',

  // ---- Claude (optional, enrichment) ----
  CLAUDE_API_BASE: 'https://api.anthropic.com/v1',
  CLAUDE_MODEL: 'claude-haiku-4-5-20251001',
  CLAUDE_MAX_TOKENS: 4096,
  CLAUDE_API_VERSION: '2023-06-01',

  // ---- 実行時設定 (Consumer: 6min / Workspace: 30min) ----
  SAFE_EXECUTION_MS: 3.5 * 60 * 1000, // 6分制限の保守側
  PER_ITEM_BUDGET_MS: 180 * 1000,     // 1会議あたり予算。超えそうなら中断
  ITEMS_PER_RUN: 10,                  // 新規作成8.5秒想定、3.5分bugetで余裕
  BACKFILL_PAGE_SIZE: 50,
  INCREMENTAL_MAX_PAGES: 20,          // incremental fetchで1回にめくる最大ページ数
  MAX_RETRIES: 5,
  MAX_PARTIAL_ATTEMPTS: 8,          // partial進捗がN回超えたらdead_letter

  // ---- チャンク/レート設定 ----
  TRANSCRIPT_CHUNK_CHARS: 1900,
  NOTION_BLOCK_MAX_CHARS: 1900,       // Notion text content 上限 2000
  NOTION_CHILDREN_PER_CALL: 90,       // 上限100、保守側
  NOTION_DELETE_THROTTLE_MS: 350,     // Notion: 3 req/sec 平均 -> 333ms間隔
  NOTION_MAX_CLEAR_BLOCKS_PER_RUN: 120, // 1ジョブ内で消せる最大ブロック数

  // ---- キュー上限 (PropertiesService 500KB制限対策) ----
  QUEUE_SOFT_LIMIT: 3000,              // processing+retry合計。超えると新規 enqueue を抑制
  STATE_BYTES_SOFT_LIMIT: 350 * 1024,  // state JSON 350KB超で dead-letter に退避
  SEEN_EVENT_IDS_MAX: 500,             // replay detection 用リングバッファ
  IN_FLIGHT_TTL_MS: 20 * 60 * 1000,   // 20分以上前の in_flight は再キュー (orphan recovery)

  // ---- webhook ----
  WEBHOOK_MAX_BODY_BYTES: 256 * 1024, // 256KB
  WEBHOOK_TOKEN_QUERY_PARAM: 't',      // doPost URL の ?t=<TLDV_WEBHOOK_SECRET>

  // ---- Notion Title / properties上限 ----
  NOTION_TITLE_MAX: 2000,
  NOTION_RICH_TEXT_MAX: 1900,

  // ---- enrichment トグル ----
  ENABLE_ENRICHMENT: false, // true にする前に ANTHROPIC_API_KEY を設定

  // ---- スキーマバージョン (変更するとhash再計算→全件再同期誘発) ----
  SCHEMA_VERSION: 'v2-topic-toggle', // v1=time-window, v2=topic-segmented

  // ---- チャンキング設定 ----
  TOPIC_TRANSCRIPT_MAX_CHARS: 8000,   // 1 topic内のtranscript合計最大 (超えたら省略)
  TOPIC_SPEAKERS_PREVIEW: 5,          // heading に出す話者数上限
  FALLBACK_WINDOW_MIN: 5,             // topic情報無しの時の時間窓 (分)

  // ---- 許容される Type (LLM出力の正規化用 whitelist) ----
  TYPE_WHITELIST: ['1on1', 'Team', 'Client', 'Sales', 'Strategy', 'Training', 'Other'],
  PRIORITY_WHITELIST: ['High', 'Medium', 'Low'],
  SYNC_STATUS: { QUEUED: 'Queued', SYNCING: 'Syncing', SYNCED: 'Synced', ENRICHED: 'Enriched', ERROR: 'Error' },

  // ---- Type推定のキーワードルール ----
  TYPE_RULES: [
    { keywords: ['1on1', '1:1', '個別'], type: '1on1' },
    { keywords: ['定例', 'チーム', 'team'], type: 'Team' },
    { keywords: ['商談', 'client', 'クライアント'], type: 'Client' },
    { keywords: ['セールス', 'sales', '営業'], type: 'Sales' },
    { keywords: ['戦略', 'strategy', '経営'], type: 'Strategy' },
    { keywords: ['研修', 'training', 'トレーニング'], type: 'Training' },
  ],
};

// ---- シークレット取得 (キャッシュ付き) ----
let __SECRET_CACHE = null;
function _secrets_() {
  if (__SECRET_CACHE) return __SECRET_CACHE;
  __SECRET_CACHE = PropertiesService.getScriptProperties().getProperties();
  return __SECRET_CACHE;
}
function _invalidateSecretCache() { __SECRET_CACHE = null; }

function getSecret_(key, required) {
  const v = _secrets_()[key];
  if (!v && required) {
    throw new Error(`Script Property "${key}" が未設定です。プロジェクト設定 > スクリプトプロパティで追加してください。`);
  }
  return v || '';
}

function getTldvApiKey_()       { return getSecret_('TLDV_API_KEY', true); }
function getNotionToken_()      { return getSecret_('NOTION_INTEGRATION_TOKEN', true); }
function getClaudeApiKey_()     { return getSecret_('ANTHROPIC_API_KEY', false); }
function getWebhookSecret_()    { return getSecret_('TLDV_WEBHOOK_SECRET', false); }
// Webhook認証は常に必須 (fail-closed設計)
function isWebhookAuthRequired_() { return true; }
```

⚠️ **4つの `NOTION_*_ID` を自環境の値に書き換え必須**。Phase 3.4 で取得したハイフン付きUUID。

---

## 3. `Logger.gs`

```javascript
/**
 * Logger.gs
 * 構造化ログ + シークレット redaction。
 */

const L = {
  info(msg, ctx)  { log_('INFO', msg, ctx); },
  warn(msg, ctx)  { log_('WARN', msg, ctx); },
  error(msg, ctx) { log_('ERROR', msg, ctx); },
  debug(msg, ctx) { log_('DEBUG', msg, ctx); },
};

function log_(level, msg, ctx) {
  const safeCtx = _redactObj(ctx || {});
  // msgとlevel/tsが ctx の同名キーで上書きされないよう、後置で固定
  console.log(JSON.stringify(Object.assign({}, safeCtx, {
    ts: new Date().toISOString(),
    level,
    msg,
  })));
}

// 公開: 外部から str を redact したい時用 (requeueForRetry 等)
function redactString_(s) { return _redact(s); }

function _redactObj(o) {
  const out = {};
  for (const k in o) {
    const v = o[k];
    if (typeof v === 'string') out[k] = _redact(v);
    else if (typeof v === 'object' && v !== null) out[k] = _redactObj(v);
    else out[k] = v;
  }
  return out;
}

function _redact(s) {
  if (!s) return s;
  return String(s)
    .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer ***')
    .replace(/x-api-key["':\s=]+[A-Za-z0-9_\-]+/gi, 'x-api-key: ***')
    .replace(/secret_[A-Za-z0-9]+/g, 'secret_***')
    .replace(/sk-ant-[A-Za-z0-9_\-]+/g, 'sk-ant-***')
    .replace(/ntn_[A-Za-z0-9]+/g, 'ntn_***')
    // URL クエリ形式の token/key/secret
    .replace(/([?&])(t|token|api[_-]?key|apikey|secret|key|password)=[^&\s"'<>]+/gi, '$1$2=***')
    // JSON 形式 "token":"xxx"
    .replace(/"(token|secret|api[_-]?key|apikey|password)"\s*:\s*"[^"]+"/gi, '"$1":"***"')
    // 汎用: 32文字以上の hex 連続 (API キー/ハッシュ)
    .replace(/\b[a-f0-9]{32,}\b/gi, '***hex***');
}
```

---

## 4. `State.gs`

```javascript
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
```

---

## 5. `TldvClient.gs`

```javascript
/**
 * TldvClient.gs
 * tl:dv API v1alpha1 のラッパー。
 *
 * 認証: x-api-key ヘッダ
 * Base: https://pasta.tldv.io/v1alpha1
 */

const Tldv = {

  /**
   * 会議一覧を1ページ取得。 pageSize を必ず送る。
   * @return { page, pages, total, pageSize, results[] }
   */
  listMeetings(page) {
    const q = `?page=${encodeURIComponent(page)}&pageSize=${CONFIG.BACKFILL_PAGE_SIZE}`;
    const url = `${CONFIG.TLDV_API_BASE}/meetings${q}`;
    return tldvFetch_(url);
  },

  /**
   * 会議詳細。
   */
  getMeeting(meetingId) {
    const url = `${CONFIG.TLDV_API_BASE}/meetings/${encodeURIComponent(meetingId)}`;
    return tldvFetch_(url);
  },

  /**
   * トランスクリプト。{ id, meetingId, data: [{ speaker, text, startTime, endTime }] }
   * 大会議でUrlFetchAppの60秒timeoutに到達する可能性があるため、
   * allowFailure:true でタイムアウト時はnull返却→呼出側はnotesのみで同期続行できる。
   */
  getTranscript(meetingId) {
    const url = `${CONFIG.TLDV_API_BASE}/meetings/${encodeURIComponent(meetingId)}/transcript`;
    return tldvFetch_(url, { allow404: true, allowFailure: true });
  },

  /**
   * 構造化ノート。{ structuredNotes, markdownContent, topics }
   */
  getNotes(meetingId) {
    const url = `${CONFIG.TLDV_API_BASE}/meetings/${encodeURIComponent(meetingId)}/notes`;
    return tldvFetch_(url, { allow404: true });
  },
};

/**
 * 共通fetch: 3回まで指数バックオフ (429 & 5xx)、Retry-After respect
 * @param opts { allow404: boolean, allowFailure: boolean } allowFailure=trueならUrlFetch自体の例外もnull返す
 */
function tldvFetch_(url, opts) {
  opts = opts || {};
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = UrlFetchApp.fetch(url, {
        method: 'get',
        headers: { 'x-api-key': getTldvApiKey_(), 'accept': 'application/json' },
        muteHttpExceptions: true,
      });
    } catch (e) {
      // UrlFetchApp 自体の失敗 (60秒timeout, DNS等)
      lastErr = `fetch_failure ${String(e).slice(0, 120)}`;
      if (attempt === 2 && opts.allowFailure) {
        L.warn('tldv_fetch_failure_fallback', { url: url.split('?')[0], err: lastErr });
        return null;
      }
      Utilities.sleep(1000 * (attempt + 1));
      continue;
    }
    const code = res.getResponseCode();
    const body = res.getContentText();

    if (code >= 200 && code < 300) return body ? JSON.parse(body) : null;
    if (code === 404 && opts.allow404) return null;
    if (code === 429 || code >= 500) {
      lastErr = `${code} ${body.slice(0, 120)}`;
      const sleepMs = _pickRetrySleepMs(res, 1000 * (attempt + 1));
      Utilities.sleep(sleepMs);
      continue;
    }
    // 4xx 以外は即throw (認証・pathエラー等)、bodyはログのみ
    L.warn('tldv_4xx', { code, url: url.split('?')[0], body: redactString_(body.slice(0, 300)) });
    throw new Error(`tl:dv ${code} ${url.split('?')[0]}`);
  }
  if (opts.allowFailure) {
    L.warn('tldv_retries_fallback', { url: url.split('?')[0], err: lastErr });
    return null;
  }
  throw new Error(`tl:dv retries exhausted ${url.split('?')[0]}: ${lastErr}`);
}
```

---

## 6. `NotionClient.gs`

```javascript
/**
 * NotionClient.gs
 * Notion REST API (v2022-06-28) を GAS から叩くクライアント。
 *
 * 認証: Bearer <Internal Integration Secret>
 * シークレットは NOTION_INTEGRATION_TOKEN (スクリプトプロパティ)
 */

const Notion = {

  /**
   * Meetings DB を tldv_id で検索し既存ページ取得。
   */
  findMeetingByTldvId(tldvId) {
    const body = {
      filter: { property: 'tldv_id', rich_text: { equals: String(tldvId) } },
      page_size: 1,
    };
    const res = notionFetch_(`/databases/${CONFIG.NOTION_MEETINGS_DB_ID}/query`, 'post', body);
    return (res.results && res.results[0]) || null;
  },

  /**
   * Meetings DB にページを新規作成。children は appendBlocks で別途投入させる。
   */
  createMeetingPage(properties) {
    const body = {
      parent: { database_id: CONFIG.NOTION_MEETINGS_DB_ID },
      properties,
    };
    return notionFetch_('/pages', 'post', body);
  },

  /**
   * 既存ページのプロパティを更新。
   */
  updatePageProperties(pageId, properties) {
    return notionFetch_(`/pages/${pageId}`, 'patch', { properties });
  },

  /**
   * ページ本文を空にする。
   * delete 失敗したブロックIDを skipIds で記録し、list結果からfilter することで無限ループを防ぐ。
   * @param {string} pageId
   * @param {Object} opts { budgetFn: function(): boolean, maxBlocks: number }
   * @return {Object} { cleared: number, remaining: boolean }
   */
  clearPageContent(pageId, opts) {
    opts = opts || {};
    const maxBlocks = opts.maxBlocks || CONFIG.NOTION_MAX_CLEAR_BLOCKS_PER_RUN;
    const budgetFn = opts.budgetFn || (() => true);

    let cleared = 0;
    let iter = 0;
    const MAX_ITER = 30;
    const skipIds = {};

    while (iter++ < MAX_ITER) {
      if (!budgetFn()) return { cleared, remaining: true };

      const list = notionFetch_(`/blocks/${pageId}/children?page_size=100`, 'get');
      const blocks = (list.results || []).filter(b => b && b.id && !skipIds[b.id]);
      if (blocks.length === 0) {
        // 削除不可ブロックしか残っていない = 事実上これ以上消せない
        const hasSkipped = Object.keys(skipIds).length > 0;
        return { cleared, remaining: hasSkipped }; // skipあれば remaining=true (呼出側に判断委ねる)
      }

      let deletedThisIter = 0;
      for (const b of blocks) {
        if (cleared >= maxBlocks) return { cleared, remaining: true };
        if (!budgetFn()) return { cleared, remaining: true };
        try {
          notionFetch_(`/blocks/${b.id}`, 'delete');
          cleared++;
          deletedThisIter++;
          Utilities.sleep(CONFIG.NOTION_DELETE_THROTTLE_MS);
        } catch (e) {
          skipIds[b.id] = true;
          L.warn('block_delete_failed', { blockId: b.id, err: redactString_(String(e)).slice(0, 120) });
        }
      }
      // このイテレーションで1つも消せなかった = 全て skip → 進捗なし、remaining:true で抜ける
      if (deletedThisIter === 0) {
        return { cleared, remaining: true };
      }
    }
    // MAX_ITER 到達 = まだ何かある可能性
    return { cleared, remaining: true };
  },

  /**
   * ページにブロックを追加。chunk単位 (<=90) で送信。途中で止めたい時は budgetFn 渡す。
   */
  appendBlocks(pageId, blocks, opts) {
    opts = opts || {};
    const budgetFn = opts.budgetFn || (() => true);
    let i = 0;
    let totalSent = 0;
    while (i < blocks.length) {
      if (!budgetFn()) return { sent: totalSent, remaining: blocks.slice(i) };
      const slice = blocks.slice(i, i + CONFIG.NOTION_CHILDREN_PER_CALL);
      notionFetch_(`/blocks/${pageId}/children`, 'patch', { children: slice });
      totalSent += slice.length;
      i += slice.length;
    }
    return { sent: totalSent, remaining: [] };
  },

  createActionItem(props) {
    const body = {
      parent: { database_id: CONFIG.NOTION_ACTION_ITEMS_DB_ID },
      properties: props,
    };
    return notionFetch_('/pages', 'post', body);
  },

  /**
   * meetingPageId に紐づく Action Items を全件 (ページネーションあり)
   */
  findActionItemsForMeeting(meetingPageId) {
    const all = [];
    let cursor = undefined;
    let iter = 0;
    do {
      const body = {
        filter: { property: 'Source Meeting', relation: { contains: meetingPageId } },
        page_size: 100,
      };
      if (cursor) body.start_cursor = cursor;
      const res = notionFetch_(`/databases/${CONFIG.NOTION_ACTION_ITEMS_DB_ID}/query`, 'post', body);
      if (res.results) for (const r of res.results) all.push(r);
      cursor = res.has_more ? res.next_cursor : null;
    } while (cursor && iter++ < 20);
    return all;
  },

  archivePage(pageId) {
    return notionFetch_(`/pages/${pageId}`, 'patch', { archived: true });
  },

  /**
   * シンプルな疎通確認: DB が Integration にshare されているか。
   */
  pingDatabase(dbId) {
    return notionFetch_(`/databases/${dbId}/query`, 'post', { page_size: 1 });
  },
};

// ---- 低レベル fetch (3回 exp backoff) ----

function notionFetch_(path, method, body) {
  const url = CONFIG.NOTION_API_BASE + path;
  const opts = {
    method: method || 'get',
    headers: {
      'Authorization': 'Bearer ' + getNotionToken_(),
      'Notion-Version': CONFIG.NOTION_API_VERSION,
      'Content-Type': 'application/json',
    },
    muteHttpExceptions: true,
  };
  if (body) opts.payload = JSON.stringify(body);

  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = UrlFetchApp.fetch(url, opts);
    } catch (e) {
      // ネットワーク一過性失敗 (DNS/TLS等)
      lastErr = `fetch_failure ${String(e).slice(0, 120)}`;
      Utilities.sleep(1000 * (attempt + 1));
      continue;
    }
    const code = res.getResponseCode();
    const text = res.getContentText();
    if (code >= 200 && code < 300) {
      return text ? JSON.parse(text) : null;
    }
    if (code === 429 || code >= 500) {
      lastErr = `${code} ${text.slice(0, 120)}`;
      const sleepMs = _pickRetrySleepMs(res, 1000 * (attempt + 1));
      Utilities.sleep(sleepMs);
      continue;
    }
    // 4xx を即throw (path/auth/権限エラー)、bodyはログのみ
    L.warn('notion_4xx', { code, path: path.split('?')[0], body: redactString_(text.slice(0, 300)) });
    throw new Error(`Notion ${code} ${method} ${path.split('?')[0]}`);
  }
  throw new Error(`Notion retries exhausted ${method} ${path.split('?')[0]}: ${lastErr}`);
}

/**
 * 429/5xx時に Retry-After ヘッダを respect する (秒指定)。
 * getHeaders() (標準API) を使用。ヘッダ配列にも対応。
 */
function _pickRetrySleepMs(res, fallbackMs) {
  try {
    const h = (res.getHeaders && res.getHeaders()) || (res.getAllHeaders && res.getAllHeaders()) || {};
    let ra = h['Retry-After'] || h['retry-after'] || h['Retry-after'];
    if (Array.isArray(ra)) ra = ra[0];
    if (ra) {
      const n = parseInt(String(ra), 10);
      if (isFinite(n) && n > 0) return Math.min(n * 1000, 30000);
    }
  } catch (_) {}
  return Math.min(fallbackMs, 30000);
}

// ---- Block builders ----

const NotionBlock = {
  heading2(text) { return { object: 'block', type: 'heading_2', heading_2: { rich_text: toRichText_(text) } }; },
  heading3(text) { return { object: 'block', type: 'heading_3', heading_3: { rich_text: toRichText_(text) } }; },
  paragraph(text) { return { object: 'block', type: 'paragraph', paragraph: { rich_text: toRichText_(text) } }; },
  bullet(text) { return { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: toRichText_(text) } }; },
  quote(text) { return { object: 'block', type: 'quote', quote: { rich_text: toRichText_(text) } }; },
  divider() { return { object: 'block', type: 'divider', divider: {} }; },
  callout(emoji, text) {
    return { object: 'block', type: 'callout',
             callout: { rich_text: toRichText_(text), icon: { type: 'emoji', emoji } } };
  },
  todo(text) { return { object: 'block', type: 'to_do', to_do: { rich_text: toRichText_(text), checked: false } }; },
  /**
   * toggle block. `children` 配列を渡すと折り畳みコンテンツとして入る。
   * Notion API: toggle.children は作成時に同一リクエスト内でネスト可能。
   */
  toggle(text, children) {
    return {
      object: 'block',
      type: 'toggle',
      toggle: {
        rich_text: toRichText_(text),
        children: children || [],
      },
    };
  },
};

/**
 * rich_text array builder. 1個の text.content は 2000文字まで、rich_text[] は最大100要素。
 * text が空の場合は空配列を返さず、空のtext item を1つ入れる (title 必須プロパティ対策)。
 */
function toRichText_(text) {
  const s = String(text == null ? '' : text);
  if (s.length === 0) return [{ type: 'text', text: { content: '' } }];
  const chunks = [];
  for (let i = 0; i < s.length && chunks.length < 95; i += CONFIG.NOTION_RICH_TEXT_MAX) {
    chunks.push({ type: 'text', text: { content: s.slice(i, i + CONFIG.NOTION_RICH_TEXT_MAX) } });
  }
  return chunks;
}
```

---

## 7. `Enricher.gs`

```javascript
/**
 * Enricher.gs
 * Claude API (Haiku 4.5) で会議データを enrich する。
 * ANTHROPIC_API_KEY 未設定 or ENABLE_ENRICHMENT=false の時は fallback (tl:dvデータのみ)。
 */

const Enricher = {

  /**
   * @param {Object} meeting    tl:dv /meetings/{id}
   * @param {Object} notes      tl:dv /notes
   * @param {Object} transcript tl:dv /transcript
   * @return {Object} { executiveSummary, type, topics, actionItems, keyQuotes, enrichedByLLM }
   */
  enrich(meeting, notes, transcript) {
    if (!CONFIG.ENABLE_ENRICHMENT || !getClaudeApiKey_()) {
      return this.fallback_(meeting, notes);
    }
    try {
      const prompt = this.buildPrompt_(meeting, notes, transcript);
      const r = callClaudeWithRetry_(prompt);
      if (r.truncated) L.warn('claude_truncated', { stop_reason: r.stop_reason });
      const parsed = this.safeParse_(r.text);
      if (!parsed) {
        L.warn('claude_parse_failed');
        return this.fallback_(meeting, notes);
      }
      return {
        executiveSummary: String(parsed.executiveSummary || '').slice(0, 1000),
        type: normalizeType_(parsed.type, meeting),
        topics: Array.isArray(parsed.topics) ? parsed.topics.filter(x => typeof x === 'string').slice(0, 10) : [],
        actionItems: normalizeActionItems_(parsed.actionItems),
        keyQuotes: normalizeKeyQuotes_(parsed.keyQuotes),
        enrichedByLLM: true,
      };
    } catch (e) {
      L.warn('enrich_failed_fallback', { err: redactString_(String(e)).slice(0, 200) });
      return this.fallback_(meeting, notes);
    }
  },

  fallback_(meeting, notes) {
    const topics = (notes && Array.isArray(notes.topics))
      ? notes.topics.map(t => t && t.title).filter(Boolean).slice(0, 10) : [];
    let summary = '';
    if (notes && Array.isArray(notes.topics)) {
      summary = notes.topics.slice(0, 3)
        .map(t => t && t.summary).filter(Boolean).join(' / ').slice(0, 400);
    }
    return {
      executiveSummary: summary,
      type: guessTypeFromName_(meeting),
      topics,
      actionItems: [],
      keyQuotes: [],
      enrichedByLLM: false,
    };
  },

  buildPrompt_(meeting, notes, transcript) {
    const name = String(meeting.name || '').slice(0, 200);
    const topicsMd = (notes && Array.isArray(notes.topics))
      ? notes.topics.map(t => `- ${t && t.title}: ${(t && t.summary) || ''}`).join('\n')
      : '';
    const markdown = (notes && notes.markdownContent) ? notes.markdownContent.slice(0, 8000) : '';
    const transcriptSample = (transcript && Array.isArray(transcript.data))
      ? transcript.data.slice(0, 80).map(x => `${x.speaker}: ${x.text}`).join('\n').slice(0, 6000)
      : '';

    return `あなたは会議記録を構造化する専門アシスタントです。以下の会議データから JSON だけを出力してください。

# 会議名
${name}

# tl:dv の構造化トピック
${topicsMd || '(なし)'}

# マークダウン要約
${markdown || '(なし)'}

# トランスクリプト冒頭
${transcriptSample || '(なし)'}

# 出力スキーマ
{
  "executiveSummary": "3行以内の要約。主題・結論・次アクションを詰める",
  "type": "1on1 | Team | Client | Sales | Strategy | Training | Other のいずれか",
  "topics": ["抽象度中くらいのトピックタグを最大10個"],
  "actionItems": [{"task": "具体的動詞で始まる", "assignee": "担当者名 or null", "dueDate": "YYYY-MM-DD or null", "priority": "High|Medium|Low", "context": "根拠の引用 (80字)"}],
  "keyQuotes": [{"speaker": "発言者", "text": "印象的な発言", "timestamp": 秒数 or null}]
}

JSON のみを返してください。コードブロックや説明文は不要です。`;
  },

  /**
   * JSON文字列を抽出・parse。まず全文parse → fail したら先頭{〜末尾}をregexで切り出し。
   */
  safeParse_(raw) {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (_) {}
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch (_) { return null; }
  },
};

// ---- Claude HTTP ----

function callClaudeWithRetry_(userPrompt) {
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = UrlFetchApp.fetch(CONFIG.CLAUDE_API_BASE + '/messages', {
        method: 'post',
        headers: {
          'x-api-key': getClaudeApiKey_(),
          'anthropic-version': CONFIG.CLAUDE_API_VERSION,
          'Content-Type': 'application/json',
        },
        payload: JSON.stringify({
          model: CONFIG.CLAUDE_MODEL,
          max_tokens: CONFIG.CLAUDE_MAX_TOKENS,
          messages: [{ role: 'user', content: userPrompt }],
        }),
        muteHttpExceptions: true,
      });
    } catch (e) {
      lastErr = `fetch_failure ${String(e).slice(0, 120)}`;
      Utilities.sleep(1500 * (attempt + 1));
      continue;
    }
    const code = res.getResponseCode();
    const body = res.getContentText();
    if (code >= 200 && code < 300) {
      const j = JSON.parse(body);
      const textBlocks = (j.content || []).filter(b => b && b.type === 'text');
      const text = textBlocks.map(b => b.text).join('\n');
      return {
        text,
        stop_reason: j.stop_reason,
        truncated: j.stop_reason === 'max_tokens',
      };
    }
    if (code === 408 || code === 429 || code === 529 || code >= 500) {
      lastErr = `${code} ${body.slice(0, 120)}`;
      // 529 (overloaded) は長めのバックオフ: 5s, 10s, 20s
      // それ以外 (408, 429, 5xx) は 1.5s, 3s, 4.5s
      const fallbackMs = (code === 529)
        ? 5000 * Math.pow(2, attempt)
        : 1500 * (attempt + 1);
      const sleepMs = _pickRetrySleepMs(res, fallbackMs);
      Utilities.sleep(sleepMs);
      continue;
    }
    L.warn('claude_4xx', { code, body: redactString_(body.slice(0, 250)) });
    throw new Error(`Claude ${code}`);
  }
  throw new Error(`Claude retries exhausted: ${lastErr}`);
}

// ---- Normalization helpers ----

function normalizeType_(raw, meeting) {
  const s = String(raw || '').trim();
  if (CONFIG.TYPE_WHITELIST.indexOf(s) !== -1) return s;
  return guessTypeFromName_(meeting);
}

function guessTypeFromName_(meeting) {
  const name = String((meeting && meeting.name) || '').toLowerCase();
  for (const rule of CONFIG.TYPE_RULES) {
    if (rule.keywords.some(k => name.includes(k.toLowerCase()))) return rule.type;
  }
  return 'Other';
}

function normalizeActionItems_(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(x => x && typeof x.task === 'string' && x.task.trim().length > 0)
    .slice(0, 30)
    .map(x => ({
      task: String(x.task).slice(0, 300),
      assignee: x.assignee ? String(x.assignee).slice(0, 80) : null,
      dueDate: isValidIsoDate_(x.dueDate) ? x.dueDate : null,
      priority: CONFIG.PRIORITY_WHITELIST.indexOf(String(x.priority)) !== -1 ? x.priority : 'Medium',
      context: x.context ? String(x.context).slice(0, 400) : null,
    }));
}

function normalizeKeyQuotes_(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(x => x && typeof x.text === 'string' && x.text.trim().length > 0)
    .slice(0, 20)
    .map(x => ({
      text: String(x.text).slice(0, 500),
      speaker: x.speaker ? String(x.speaker).slice(0, 80) : '',
      timestamp: typeof x.timestamp === 'number' && x.timestamp >= 0 ? x.timestamp : null,
    }));
}

function isValidIsoDate_(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  if (isNaN(d.getTime())) return false;
  // '2026-02-30' 等の不正日付は toISOString が別日になる
  return d.toISOString().slice(0, 10) === s;
}
```

---

## 8. `Code.gs`

```javascript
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
  return _jsonResp({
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
  });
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

  if (notes && Array.isArray(notes.topics) && notes.topics.length) {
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
    const hasTopicStructure = notes &&
      Array.isArray(notes.topics) && notes.topics.length > 0 &&
      Array.isArray(notes.structuredNotes) && notes.structuredNotes.length > 0;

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
    const tsMin = notesForT[0].timestamp || 0;
    const tsMax = notesForT[notesForT.length - 1].timestamp || tsMin;
    ranges.push({ topic: t, startSec: tsMin, endSec: tsMax, structuredNotes: notesForT });
  }
  if (!ranges.length) { _appendTimeWindowTranscript(blocks, transcript); return; }

  // transcript 発言を時刻順ソート
  const sortedTranscript = transcript.data.slice().sort((a, b) => (a.startTime || 0) - (b.startTime || 0));

  // 各範囲に transcript 発言を割り当て。境界は次topicのstart or 末尾 とする (gap埋め)。
  for (let i = 0; i < ranges.length; i++) {
    const cur = ranges[i];
    const nextStart = (i + 1 < ranges.length) ? ranges[i + 1].startSec : Infinity;
    cur.entries = sortedTranscript.filter(e => {
      const s = toSec(e.startTime || 0);
      return s >= cur.startSec && s < nextStart;
    });
    // 実際の時間範囲を伸ばす (発言末尾まで)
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

```

### _processOne の 7 phases (参考表)

| Phase | 処理 | 失敗時挙動 |
|---|---|---|
| 1 | tl:dv から meeting / notes / transcript を取得 | transcript 失敗は null許容 |
| 2 | content hash計算 + 既存ページ検出。hash一致 & status=Synced なら skip | - |
| 3 | `Enricher.enrich` で enrichment (デフォルト fallback) | fallback 強制 |
| 4 | Notion Meeting ページ upsert。Sync Status = `Syncing`、Content Hash未書込 | throw |
| 5 | `clearPageContent` → `appendBlocks` で本文再構築 | partial 返却 or Error status |
| 6 | `_upsertActionItems` で action items create-first-then-archive | Error status |
| 7 | Content Hash + Sync Status (Synced/Enriched) 最終 commit | - |

---

## 9. `.claspignore`

```
README.md
IMPLEMENTATION_MANUAL.md
Appendix_A_sources.md
.claspignore
.clasp.json
.git/**
.gitignore
node_modules/**
Bootstrap.gs
```

**役割**: clasp push 時にこれらを送信対象から除外。
- `*.md`: ドキュメント (GAS側で不要)
- `.clasp.json`: Script ID 固有情報、個人用
- `.git/**`, `node_modules/**`: 開発環境ファイル
- `Bootstrap.gs`: 削除忘れによるシークレット残留防止

---

## 配布形式

### 推奨: Git リポジトリ配布
```bash
git clone <repo>
cd tldv_notion_sync
# Config.gs の4つのIDを書き換え
clasp login
clasp create --type standalone --title "tldv_notion_sync"
clasp push --force
# 以降は IMPLEMENTATION_MANUAL.md Phase 8以降
```

### 代替: ZIP配布
`tldv_notion_sync/` 配下の全ファイル (本書 + Appendix A + 9ソース) を zip化して社員に配布。展開後同様。

### NG: PDFのみ配布
本書単独配布だけだと実装不可。**必ず .gs 9ファイルを同梱**。
