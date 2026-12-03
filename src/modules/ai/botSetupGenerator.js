const axios = require('axios');
const { getEnv } = require('../../config/env');
const { cleanText, safeJsonParse, slugifyTenantId } = require('../../utils/sanitize');
const { logger } = require('../../utils/logger');

const VALID_CATEGORIES = new Set(['service', 'pricing', 'faq', 'policy', 'business_info']);
const GEMINI_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-flash-latest'
];

function stripCodeFences(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function buildFallbackBotSetup({ name, owner_name, brief, purpose_screening_enabled = false }) {
  const businessName = cleanText(name, 120) || 'Our Business';
  const ownerName = cleanText(owner_name, 100) || 'the owner';
  const cleanBrief = cleanText(brief, 2000);
  const shortRole = cleanBrief
    ? cleanText(cleanBrief.split(/[.!?\n]/)[0], 180)
    : `${businessName} customer support and enquiry assistant`;

  const welcomeMessage = purpose_screening_enabled
    ? `Hello! 👋 Welcome to *${businessName}*!\n\nI'm ${businessName}'s AI-powered virtual assistant. Are you messaging for *business purposes*, or is it for *something else*?\n\nIf it's for something else, just let me know and ${ownerName} will reach out to you shortly.`
    : `Hello! 👋 Welcome to *${businessName}*! I'm your AI virtual assistant. I can share details about what we offer, answer your questions, and connect you with ${ownerName} whenever you're ready. How can I help you today?`;

  const systemInstructions = [
    `1. Greeting & Tone: Be warm, helpful, clear, and concise while representing ${businessName}.`,
    `2. Enquiry & Lead Flow: Ask only 1-2 natural follow-up questions at a time to understand what the customer needs, their preferred timing/quantity, and contact name.`,
    `3. Pricing & Accuracy: Only quote prices, hours, or offers that explicitly appear in the Approved Knowledge Base. For custom quotes or unlisted details, gather their requirements and offer to connect them with ${ownerName}.`,
    `4. Handover: When the customer asks to book/pay, requests a custom quote, or asks for a human, summarize what they need and set "needs_handover": true so ${ownerName} is notified.`
  ].join('\n');

  const knowledgeItems = [
    {
      slug: 'business-overview',
      category: 'business_info',
      title: `${businessName} — Overview & Offerings`,
      content:
        cleanBrief ||
        `${businessName} serves customers with quality products and services managed by ${ownerName}.`,
      is_active: true,
      sort_order: 10
    },
    {
      slug: 'pricing-and-quotes',
      category: 'pricing',
      title: 'Pricing & Payment Policy',
      content: `Only share prices explicitly listed in ${businessName}'s Knowledge Base. Never invent fees or payment accounts—for custom quotes or official payment instructions, gather the customer's details and connect them with ${ownerName}.`,
      is_active: true,
      sort_order: 20
    },
    {
      slug: 'faq-how-to-start',
      category: 'faq',
      title: 'How to Book or Place an Enquiry',
      content: `Customers can tell us what they need, their preferred date/time or quantity, and their name right here on WhatsApp. We summarize their request and connect them with ${ownerName} to confirm.`,
      is_active: true,
      sort_order: 30
    },
    {
      slug: 'policy-ai-and-privacy',
      category: 'policy',
      title: 'Assistant Identity & Privacy',
      content: `This is ${businessName}'s AI-powered virtual assistant supporting ${ownerName}. Customer details are kept strictly for assisting with their enquiry and can be deleted on request.`,
      is_active: true,
      sort_order: 40
    }
  ];

  return {
    bot_role: shortRole,
    welcome_message: welcomeMessage,
    system_instructions: systemInstructions,
    knowledge_items: knowledgeItems
  };
}

function normalizeGeneratedSetup(raw, input) {
  const fallback = buildFallbackBotSetup(input);
  const botRole = cleanText(raw?.bot_role, 240) || fallback.bot_role;
  const welcomeMessage = cleanText(raw?.welcome_message, 1500) || fallback.welcome_message;
  const systemInstructions = cleanText(raw?.system_instructions, 3500) || fallback.system_instructions;

  const seenSlugs = new Set();
  const normalizedItems = [];
  if (Array.isArray(raw?.knowledge_items)) {
    raw.knowledge_items.slice(0, 8).forEach((item, idx) => {
      const title = cleanText(item?.title, 160);
      const content = cleanText(item?.content, 3000);
      if (!title || !content) return;
      const category = VALID_CATEGORIES.has(item?.category) ? item.category : 'service';
      let slug = slugifyTenantId(item?.slug || title) || `item-${idx + 1}`;
      if (seenSlugs.has(slug)) slug = `${slug}-${idx + 1}`;
      seenSlugs.add(slug);
      normalizedItems.push({
        slug,
        category,
        title,
        content,
        is_active: true,
        sort_order: (idx + 1) * 10
      });
    });
  }

  return {
    bot_role: botRole,
    welcome_message: welcomeMessage,
    system_instructions: systemInstructions,
    knowledge_items: normalizedItems.length >= 2 ? normalizedItems : fallback.knowledge_items
  };
}

function buildGeneratorPrompts({ name, owner_name, brief, purpose_screening_enabled }) {
  const systemPrompt = `You design production-ready WhatsApp Business AI assistants from short plain-English descriptions.
Given minimal details about a client's business, generate their complete bot configuration in STRICT JSON ONLY.

RULES:
- Never invent specific prices, phone numbers, addresses, or opening hours that are NOT in the user's description.
- If the user's description DOES include prices, services, location, or hours, extract them accurately into structured knowledge_items so the bot can quote them accurately.
- If no prices are provided, create a clear pricing policy telling the bot not to invent prices and to gather details for the owner to quote.
- Keep welcome_message friendly, concise, and natural for WhatsApp (2-4 lines).
- If purpose_screening_enabled is true, welcome_message MUST ask whether the contact is reaching out for business purposes or something else.
- If purpose_screening_enabled is false, welcome_message should warmly welcome customers straight into helping them with the business.
- Make system_instructions actionable: specify tone, 1-2 step discovery/booking/order questions appropriate for this specific industry, pricing/payment guardrails, and when to trigger human handover to the owner.
- Generate 3 to 6 clean, non-redundant knowledge_items with categories chosen ONLY from: "business_info", "service", "pricing", "faq", "policy".

Return ONLY valid JSON matching this exact schema:
{
  "bot_role": "Short 1-line description of what this business does",
  "welcome_message": "WhatsApp welcome greeting",
  "system_instructions": "Clear numbered rules and conversation/discovery flow tailored to this business",
  "knowledge_items": [
    {
      "slug": "url-friendly-slug",
      "category": "business_info|service|pricing|faq|policy",
      "title": "Short title",
      "content": "Grounded factual content the bot is allowed to share"
    }
  ]
}`;

  const userPrompt = [
    `Business Name: ${cleanText(name, 120)}`,
    `Owner / Human Contact Name: ${cleanText(owner_name, 100) || 'Business Owner'}`,
    `Personal vs. Business Screening Enabled: ${purpose_screening_enabled ? 'YES' : 'NO'}`,
    `Short Business Description:\n${cleanText(brief, 2000) || 'General business customer support and enquiry handling.'}`
  ].join('\n');

  return { systemPrompt, userPrompt };
}

async function callGeminiSetup({ systemPrompt, userPrompt, env, httpClient }) {
  const models = Array.from(new Set([env.geminiModel, ...GEMINI_MODELS].filter(Boolean)));
  let lastErr = null;
  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;
    try {
      const res = await httpClient.post(
        url,
        {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.4,
            maxOutputTokens: 1400,
            responseMimeType: 'application/json'
          }
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: Math.min(env.aiTimeoutMs, 20000)
        }
      );
      const parts = res.data?.candidates?.[0]?.content?.parts || [];
      const parsed = safeJsonParse(stripCodeFences(parts.map((p) => p.text || '').join('')));
      if (parsed && typeof parsed === 'object') {
        return { parsed, provider: `gemini:${model}` };
      }
      lastErr = new Error(`Gemini (${model}) returned invalid setup JSON`);
    } catch (err) {
      logger.warn({ model, err: err.message }, 'Gemini bot setup generation failed; trying next');
      lastErr = err;
    }
  }
  throw lastErr || new Error('Gemini setup generation failed');
}

async function callOpenAISetup({ systemPrompt, userPrompt, env, httpClient }) {
  const res = await httpClient.post(
    'https://api.openai.com/v1/chat/completions',
    {
      model: env.openaiModel,
      temperature: 0.4,
      max_tokens: 1400,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    },
    {
      headers: {
        Authorization: `Bearer ${env.openaiApiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: env.aiTimeoutMs
    }
  );
  const raw = res.data?.choices?.[0]?.message?.content || '';
  const parsed = safeJsonParse(stripCodeFences(raw));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('OpenAI returned invalid setup JSON');
  }
  return { parsed, provider: 'openai' };
}

/**
 * Generates a client bot's complete role, welcome message, AI conversation logic,
 * and structured Knowledge Base items from just a brief 1-3 sentence business description.
 */
async function generateBotSetup(
  { name, owner_name = 'Business Owner', brief = '', purpose_screening_enabled = false },
  { httpClient = axios } = {}
) {
  const cleanName = cleanText(name, 120);
  if (!cleanName) {
    throw new Error('Business name is required to generate bot logic');
  }

  const input = {
    name: cleanName,
    owner_name: cleanText(owner_name, 100) || 'Business Owner',
    brief: cleanText(brief, 2000),
    purpose_screening_enabled: Boolean(purpose_screening_enabled)
  };

  const env = getEnv();
  const { systemPrompt, userPrompt } = buildGeneratorPrompts(input);

  const attemptOrder = [];
  if (env.aiProvider === 'gemini') {
    if (env.geminiApiKey) attemptOrder.push('gemini');
    if (env.openaiApiKey) attemptOrder.push('openai');
  } else if (env.aiProvider === 'openai') {
    if (env.openaiApiKey) attemptOrder.push('openai');
    if (env.geminiApiKey) attemptOrder.push('gemini');
  }

  for (const providerName of attemptOrder) {
    try {
      const result =
        providerName === 'gemini'
          ? await callGeminiSetup({ systemPrompt, userPrompt, env, httpClient })
          : await callOpenAISetup({ systemPrompt, userPrompt, env, httpClient });
      return {
        generated: normalizeGeneratedSetup(result.parsed, input),
        provider: result.provider
      };
    } catch (err) {
      logger.warn({ provider: providerName, err: err.message }, 'AI bot setup generator attempt failed');
    }
  }

  return {
    generated: buildFallbackBotSetup(input),
    provider: 'template'
  };
}

module.exports = {
  generateBotSetup,
  buildFallbackBotSetup,
  normalizeGeneratedSetup
};
