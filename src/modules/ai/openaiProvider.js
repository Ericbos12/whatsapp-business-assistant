const axios = require('axios');
const { getEnv } = require('../../config/env');
const { safeJsonParse } = require('../../utils/sanitize');

async function generateWithOpenAI({ systemPrompt, historyMessages, userMessage, httpClient = axios }) {
  const env = getEnv();
  if (!env.openaiApiKey) {
    throw new Error('OPENAI_API_KEY is not configured');
  }

  const messages = [{ role: 'system', content: systemPrompt }];

  for (const msg of historyMessages) {
    messages.push({
      role: msg.direction === 'inbound' ? 'user' : 'assistant',
      content: msg.content
    });
  }

  messages.push({ role: 'user', content: userMessage });

  const res = await httpClient.post(
    'https://api.openai.com/v1/chat/completions',
    {
      model: env.openaiModel,
      temperature: 0.4,
      max_tokens: 1500,
      response_format: { type: 'json_object' },
      messages
    },
    {
      headers: {
        Authorization: `Bearer ${env.openaiApiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: env.aiTimeoutMs
    }
  );

  const rawText = res.data?.choices?.[0]?.message?.content || '';
  const parsed = safeJsonParse(rawText);
  if (!parsed || typeof parsed.reply !== 'string') {
    throw new Error('OpenAI returned invalid JSON payload');
  }
  return { ...parsed, provider: 'openai' };
}

module.exports = { generateWithOpenAI };
