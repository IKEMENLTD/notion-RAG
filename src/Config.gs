/**
 * Config.gs
 * 同期ジョブ全体の設定とシークレットアクセサ。
 * 実キーはスクリプトプロパティ (プロジェクト設定 > スクリプト プロパティ) に保存する。
 */

const CONFIG = {
  // ---- Notion (🔴 自環境のIDに書き換え必須。Phase 3.4 で取得した値) ----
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
  SCHEMA_VERSION: 'v2.1-topic-fixed', // v1=time-window, v2=topic-segmented, v2.1=重複表示/順序修正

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
