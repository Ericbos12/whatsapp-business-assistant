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

  const isOpenRouter = /openrouter\.ai/i.test(env.openaiBaseUrl);
  const headers = {
    Authorization: `Bearer ${env.openaiApiKey}`,
    'Content-Type': 'application/json',
    ...(isOpenRouter
      ? {
          'HTTP-Referer': env.publicBaseUrl || 'https://whatsapp-business-assistant.local',
          'X-Title': 'WhatsApp Business Assistant'
        }
      : {})
  };

  const basePayload = {
    model: env.openaiModel,
    temperature: 0.4,
    max_tokens: 1500,
    messages
  };

  const reqTimeout = Math.min(env.aiTimeoutMs, 14000);
  let res;
  try {
    res = await httpClient.post(
      `${env.openaiBaseUrl}/chat/completions`,
      isOpenRouter ? basePayload : { ...basePayload, response_format: { type: 'json_object' } },
      { headers, timeout: reqTimeout }
    );
  } catch (err) {
    const status = err.response?.status;
    if (!isOpenRouter && (status === 400 || status === 422)) {
      res = await httpClient.post(`${env.openaiBaseUrl}/chat/completions`, basePayload, {
        headers,
        timeout: reqTimeout
      });
    } else {
      throw err;
    }
  }

  const rawText = res.data?.choices?.[0]?.message?.content || '';
  const parsed = safeJsonParse(rawText);
  if (!parsed || typeof parsed.reply !== 'string') {
    throw new Error('OpenAI returned invalid JSON payload');
  }
  return { ...parsed, provider: isOpenRouter ? `openrouter:${env.openaiModel}` : 'openai' };
}

module.exports = { generateWithOpenAI };
