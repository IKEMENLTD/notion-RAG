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

function _redactObj(o, depth, seen) {
  depth = depth || 0;
  seen = seen || [];
  // 深さ制限 & 循環参照検知 (ScriptApp.Trigger 等の不透明オブジェクト対応)
  if (depth > 10) return '[max_depth]';
  if (seen.indexOf(o) !== -1) return '[circular]';
  seen.push(o);
  const out = {};
  try {
    for (const k in o) {
      const v = o[k];
      if (typeof v === 'string') out[k] = _redact(v);
      else if (typeof v === 'object' && v !== null) {
        // 関数を持つオブジェクト (GASラッパ) は文字列化にフォールバック
        if (typeof v.getHandlerFunction === 'function' || typeof v.getUniqueId === 'function') {
          out[k] = '[GAS_Trigger]';
        } else {
          out[k] = _redactObj(v, depth + 1, seen);
        }
      }
      else if (typeof v === 'function') out[k] = '[function]';
      else out[k] = v;
    }
  } catch (e) {
    return '[redact_error]';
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
