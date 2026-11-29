const axios = require('axios');
const { getEnv } = require('../../config/env');
const { safeJsonParse } = require('../../utils/sanitize');

async function generateWithGemini({ systemPrompt, historyMessages, userMessage, httpClient = axios }) {
  const env = getEnv();
  if (!env.geminiApiKey) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  const contents = [];
  for (const msg of historyMessages) {
    contents.push({
      role: msg.direction === 'inbound' ? 'user' : 'model',
      parts: [{ text: msg.content }]
    });
  }
  contents.push({
    role: 'user',
    parts: [{ text: userMessage }]
  });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.geminiModel}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;
  const res = await httpClient.post(
    url,
    {
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 700,
        responseMimeType: 'application/json'
      }
    },
    {
      headers: { 'Content-Type': 'application/json' },
      timeout: env.aiTimeoutMs
    }
  );

  const parts = res.data?.candidates?.[0]?.content?.parts || [];
  const rawText = parts.map((p) => p.text || '').join('').trim();
  const parsed = safeJsonParse(rawText);
  if (!parsed || typeof parsed.reply !== 'string') {
    throw new Error('Gemini returned invalid JSON payload');
  }
  return { ...parsed, provider: 'gemini' };
}

module.exports = { generateWithGemini };
