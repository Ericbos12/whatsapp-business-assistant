const axios = require('axios');
const { getEnv } = require('../../config/env');
const { safeJsonParse } = require('../../utils/sanitize');
const { logger } = require('../../utils/logger');

const DEFAULT_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-flash-lite-latest',
  'gemini-3.6-flash'
];

// In-memory cooldown per model so 429/503/404 models are skipped in 0ms on subsequent messages
const modelCooldownUntil = new Map();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function markModelFailure(model, err) {
  const status = err?.response?.status;
  let cooldownMs = 30 * 1000;
  if (status === 404) cooldownMs = 30 * 60 * 1000;
  else if (status === 429) cooldownMs = 5 * 60 * 1000;
  else if (status === 503 || err?.code === 'ECONNABORTED' || err?.code === 'ETIMEDOUT') {
    cooldownMs = 45 * 1000;
  }
  modelCooldownUntil.set(model, Date.now() + cooldownMs);
}

function buildCandidateModels(configuredModel) {
  const clean = String(configuredModel || '').trim();
  const baseList =
    !clean || clean === 'gemini-flash-lite-latest' || clean === 'gemini-flash-latest'
      ? [...DEFAULT_FALLBACK_MODELS]
      : Array.from(new Set([clean, ...DEFAULT_FALLBACK_MODELS]));

  const now = Date.now();
  const active = baseList.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  // If every model is in cooldown, probe only the top 2 so failover stays snappy
  return active.length > 0 ? active : baseList.slice(0, 2);
}

function extractTextFromParts(parts = []) {
  return (parts || [])
    .filter((p) => p && !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
}

function stripCodeFences(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function buildGeminiContents(historyMessages, userMessage) {
  const contents = [];
  for (const msg of historyMessages || []) {
    const role = msg.direction === 'inbound' ? 'user' : 'model';
    const text = String(msg.content || '').trim();
    if (!text) continue;
    // Merge consecutive messages of the same role so Gemini alternating-role rules are always respected
    if (contents.length > 0 && contents[contents.length - 1].role === role) {
      contents[contents.length - 1].parts[0].text += `\n${text}`;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }

  // Gemini requires conversations to start with a user turn
  while (contents.length > 0 && contents[0].role !== 'user') {
    contents.shift();
  }

  const cleanUser = String(userMessage || '').trim();
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts[0].text += `\n${cleanUser}`;
  } else {
    contents.push({ role: 'user', parts: [{ text: cleanUser }] });
  }

  return contents;
}

async function generateWithGemini({ systemPrompt, historyMessages, userMessage, httpClient = axios }) {
  const env = getEnv();
  if (!env.geminiApiKey) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  const contents = buildGeminiContents(historyMessages, userMessage);
  const candidateModels = buildCandidateModels(env.geminiModel);

  let lastError = null;
  const retryableModels = [];

  const tryModel = async (model, timeoutMs) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;
    const res = await httpClient.post(
      url,
      {
        systemInstruction: {
          parts: [{ text: systemPrompt }]
        },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 1800,
          responseMimeType: 'application/json'
        }
      },
      {
        headers: { 'Content-Type': 'application/json' },
        timeout: timeoutMs
      }
    );

    const parts = res.data?.candidates?.[0]?.content?.parts || [];
    const rawText = stripCodeFences(extractTextFromParts(parts));
    const parsed = safeJsonParse(rawText);
    if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
      return { ...parsed, provider: `gemini:${model}` };
    }
    throw new Error(`Gemini (${model}) returned invalid JSON payload`);
  };

  for (const model of candidateModels) {
    try {
      const result = await tryModel(model, Math.min(env.aiTimeoutMs, 6500));
      modelCooldownUntil.delete(model);
      return result;
    } catch (err) {
      const status = err.response?.status;
      markModelFailure(model, err);
      if (status === 503 || err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
        retryableModels.push(model);
      }
      logger.warn({ model, status, err: err.message }, 'Gemini model attempt failed; trying next');
      lastError = err;
    }
  }

  // Only do a retry pass if no secondary backup (OpenRouter/OpenAI) is configured
  const hasSecondaryBackup = Boolean(env.openaiApiKey);
  if (!hasSecondaryBackup && retryableModels.length > 0) {
    await delay(1000);
    for (const model of retryableModels.slice(0, 1)) {
      try {
        const result = await tryModel(model, Math.min(env.aiTimeoutMs, 8000));
        modelCooldownUntil.delete(model);
        return result;
      } catch (err) {
        const status = err.response?.status;
        logger.warn({ model, status, err: err.message }, 'Gemini retry attempt failed');
        lastError = err;
      }
    }
  }

  throw lastError || new Error('All Gemini models failed');
}

async function classifyJsonWithGemini({ systemPrompt, userPrompt, httpClient = axios }) {
  const env = getEnv();
  if (!env.geminiApiKey) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  const candidateModels = buildCandidateModels(env.geminiModel);

  let lastError = null;

  for (const model of candidateModels) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;
    try {
      const res = await httpClient.post(
        url,
        {
          systemInstruction: {
            parts: [{ text: systemPrompt }]
          },
          contents: [{ role: 'user', parts: [{ text: String(userPrompt || '').trim() }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 250,
            responseMimeType: 'application/json'
          }
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: Math.min(env.aiTimeoutMs, 10000)
        }
      );

      const parts = res.data?.candidates?.[0]?.content?.parts || [];
      const rawText = stripCodeFences(extractTextFromParts(parts));
      const parsed = safeJsonParse(rawText);
      if (parsed && typeof parsed === 'object') {
        return { ...parsed, provider: `gemini:${model}` };
      }
      lastError = new Error(`Gemini (${model}) returned invalid classifier JSON`);
    } catch (err) {
      const status = err.response?.status;
      logger.warn({ model, status, err: err.message }, 'Gemini classifier attempt failed; trying next');
      lastError = err;
    }
  }

  throw lastError || new Error('All Gemini classifier models failed');
}

module.exports = { generateWithGemini, classifyJsonWithGemini };
