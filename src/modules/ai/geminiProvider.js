const axios = require('axios');
const { getEnv } = require('../../config/env');
const { safeJsonParse } = require('../../utils/sanitize');
const { logger } = require('../../utils/logger');

const DEFAULT_FALLBACK_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.0-flash'
];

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
  const candidateModels = Array.from(
    new Set([env.geminiModel, ...DEFAULT_FALLBACK_MODELS].filter(Boolean))
  );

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
          contents,
          generationConfig: {
            temperature: 0.4,
            maxOutputTokens: 1500,
            responseMimeType: 'application/json'
          }
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: Math.min(env.aiTimeoutMs, 20000)
        }
      );

      const parts = res.data?.candidates?.[0]?.content?.parts || [];
      const rawText = stripCodeFences(parts.map((p) => p.text || '').join(''));
      const parsed = safeJsonParse(rawText);
      if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
        return { ...parsed, provider: `gemini:${model}` };
      }
      lastError = new Error(`Gemini (${model}) returned invalid JSON payload`);
    } catch (err) {
      const status = err.response?.status;
      logger.warn({ model, status, err: err.message }, 'Gemini model attempt failed; trying next');
      lastError = err;
    }
  }

  throw lastError || new Error('All Gemini models failed');
}

async function classifyJsonWithGemini({ systemPrompt, userPrompt, httpClient = axios }) {
  const env = getEnv();
  if (!env.geminiApiKey) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  const candidateModels = Array.from(
    new Set([env.geminiModel, ...DEFAULT_FALLBACK_MODELS].filter(Boolean))
  );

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
      const rawText = stripCodeFences(parts.map((p) => p.text || '').join(''));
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
