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
