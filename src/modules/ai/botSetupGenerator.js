const axios = require('axios');
const { getEnv } = require('../../config/env');
const { cleanText, safeJsonParse, slugifyTenantId } = require('../../utils/sanitize');
const { logger } = require('../../utils/logger');

const VALID_CATEGORIES = new Set(['service', 'pricing', 'faq', 'policy', 'business_info']);
const GEMINI_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-flash-lite-latest',
  'gemini-3.8-flash'
];

function isDirectAiPrompt(text = '') {
  const s = String(text || '').trim();
  if (!s) return false;
  return (
    /^\s*you\s+are\s+(an?\s+)?(ai|whatsapp|virtual|sales|commerce|customer|helpful)/i.test(s) ||
    /(?:^|\n)\s*#{1,4}\s*(trigger|role|persona|instructions|rules|initial response|behavior|workflow|flow)/i.test(
      s
    ) ||
    /\b(your (very )?first response must|when a user (replies|sends|messages|types)|act as an? ai|system prompt)\b/i.test(
      s
    )
  );
}

function stripCodeFences(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function extractExplicitWelcomeFromBrief(brief = '') {
  const text = String(brief || '');
  const match = text.match(
    /(?:^|\n)\s*(?:welcome\s*message|greeting|first\s*message|opening\s*message)\s*[:\-]\s*(.+?)(?=\n\s*(?:[A-Za-z][A-Za-z\s/]{2,30}\s*[:\-]|\n)|$)/is
  );
  if (match && match[1]) {
    const cleaned = cleanText(match[1].replace(/^["'`]+|["'`]+$/g, ''), 1500);
    if (cleaned.length >= 10) return cleaned;
  }
  return null;
}

function extractPricedProductsFromBrief(brief = '', defaultCurrency = 'GHS') {
  const text = String(brief || '');
  if (!text) return [];
  const items = [];
  const seen = new Set();

  // Split by newlines, bullets, semicolons, or commas before price patterns
  const chunks = text.split(/[\n;]+/);
  for (const rawLine of chunks) {
    const line = rawLine.replace(/^[\s•*\-\d.)]+/, '').trim();
    if (!line || line.length < 4 || line.length > 160) continue;
    // Skip delivery fee lines so they aren't added as products
    if (/\b(delivery\s*fee|shipping\s*fee|dispatch\s*fee)\b/i.test(line)) continue;

    // Match: "Item Name - GHS 60", "Item Name (GHS 300)", "Item Name: 45 cedis", "Item Name - $20"
    const m =
      line.match(
        /^([A-Za-z0-9][A-Za-z0-9\s&/+'-]{1,60}?)\s*(?:[:\-–—]|\()\s*(GHS|GH₵|₵|NGN|₦|KES|ZAR|USD|\$)\s*(\d+(?:[.,]\d{1,2})?)\s*\)?/i
      ) ||
      line.match(
        /^([A-Za-z0-9][A-Za-z0-9\s&/+'-]{1,60}?)\s*(?:[:\-–—]|\()\s*(\d+(?:[.,]\d{1,2})?)\s*(cedis?|ghs|ngn|naira|kes|usd|dollars?)\s*\)?/i
      );
    if (!m) continue;

    const itemName = cleanText(m[1], 120);
    let rawCur = defaultCurrency;
    let rawAmount = '';
    if (/^\d/.test(m[2])) {
      rawAmount = m[2];
      rawCur = m[3];
    } else {
      rawCur = m[2];
      rawAmount = m[3];
    }

    const amountFloat = Number.parseFloat(String(rawAmount).replace(',', ''));
    if (!itemName || !Number.isFinite(amountFloat) || amountFloat <= 0) continue;

    const upperCur = String(rawCur || defaultCurrency).toUpperCase();
    const currency =
      upperCur.includes('GH') || upperCur.includes('₵') || upperCur.includes('CEDI')
        ? 'GHS'
        : upperCur.includes('NGN') || upperCur.includes('₦') || upperCur.includes('NAIRA')
          ? 'NGN'
          : upperCur.includes('KES')
            ? 'KES'
            : upperCur.includes('ZAR')
              ? 'ZAR'
              : upperCur.includes('$') || upperCur.includes('USD') || upperCur.includes('DOLLAR')
                ? 'USD'
                : defaultCurrency;

    const sku = slugifyTenantId(itemName);
    if (!sku || seen.has(sku)) continue;
    seen.add(sku);
    items.push({
      sku,
      name: itemName,
      category: 'Menu / Services',
      price_minor: Math.round(amountFloat * 100),
      currency
    });
    if (items.length >= 20) break;
  }

  return items;
}

function buildFallbackBotSetup({ name, owner_name, brief, purpose_screening_enabled = false, currency = 'GHS' }) {
  const businessName = cleanText(name, 120) || 'Our Business';
  const ownerName = cleanText(owner_name, 100) || 'the owner';
  const cleanBrief = cleanText(brief, 24000);
  const directPrompt = isDirectAiPrompt(cleanBrief);
  const shortRole = cleanBrief
    ? cleanText(cleanBrief.split(/[.!?\n]/)[0], 180)
    : `${businessName} customer support and enquiry assistant`;

  const explicitWelcome = extractExplicitWelcomeFromBrief(cleanBrief);
  const welcomeMessage =
    explicitWelcome ||
    (purpose_screening_enabled
      ? `Hello! 👋 Welcome to *${businessName}*!\n\nI'm ${businessName}'s AI-powered virtual assistant. Are you messaging for *business purposes*, or is it for *something else*?\n\nIf it's for something else, just let me know and ${ownerName} will reach out to you shortly.`
      : `Hello! 👋 Welcome to *${businessName}*! I'm your AI virtual assistant. I can share details about what we offer, answer your questions, and connect you with ${ownerName} whenever you're ready. How can I help you today?`);

  const products = extractPricedProductsFromBrief(cleanBrief, currency);

  const systemInstructions = directPrompt
    ? cleanText(cleanBrief, 8000)
    : [
        `1. Greeting & Tone: Be warm, helpful, clear, and concise while representing ${businessName}.`,
        `2. Enquiry & Lead Flow: Ask only 1-2 natural follow-up questions at a time to understand what the customer needs, their preferred timing/quantity, and contact name.`,
        `3. Pricing & Accuracy: Only quote prices, hours, or offers that explicitly appear in the Approved Knowledge Base. For custom quotes or unlisted details, gather their requirements and offer to connect them with ${ownerName}.`,
        `4. Handover: When the customer asks to book/pay, requests a custom quote, or asks for a human, summarize what they need and set "needs_handover": true so ${ownerName} is notified.`
      ].join('\n');

  const knowledgeItems = directPrompt
    ? [
        {
          slug: 'business-overview',
          category: 'business_info',
          title: `${businessName} — Custom Assistant Instructions & Guide`,
          content: cleanText(cleanBrief, 3000),
          is_active: true,
          sort_order: 10
        },
        {
          slug: 'policy-ai-and-privacy',
          category: 'policy',
          title: 'Assistant Identity & Handover',
          content: `This is ${businessName}'s AI-powered virtual assistant supporting ${ownerName}. Follow the owner's custom instructions and connect the user with ${ownerName} whenever they request human assistance.`,
          is_active: true,
          sort_order: 20
        }
      ]
    : [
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
    knowledge_items: knowledgeItems,
    products
  };
}

function normalizeGeneratedSetup(raw, input) {
  const fallback = buildFallbackBotSetup(input);
  const botRole = cleanText(raw?.bot_role, 240) || fallback.bot_role;
  const welcomeMessage = cleanText(raw?.welcome_message, 1500) || fallback.welcome_message;
  const systemInstructions = cleanText(raw?.system_instructions, 8000) || fallback.system_instructions;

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

  const normalizedProducts = [];
  const seenProd = new Set();
  if (Array.isArray(raw?.products)) {
    for (const p of raw.products.slice(0, 20)) {
      const pName = cleanText(p?.name, 120);
      const priceMajor = Number.parseFloat(p?.price);
      const priceMinor =
        p?.price_minor !== undefined && p?.price_minor !== null
          ? Number.parseInt(p.price_minor, 10)
          : Number.isFinite(priceMajor)
            ? Math.round(priceMajor * 100)
            : NaN;
      if (!pName || !Number.isFinite(priceMinor) || priceMinor <= 0) continue;
      const sku = slugifyTenantId(p?.sku || pName);
      if (!sku || seenProd.has(sku)) continue;
      seenProd.add(sku);
      normalizedProducts.push({
        sku,
        name: pName,
        category: cleanText(p?.category, 60) || 'Menu / Services',
        description: cleanText(p?.description, 300) || null,
        price_minor: priceMinor,
        currency: cleanText(p?.currency, 5).toUpperCase() || input.currency || 'GHS'
      });
    }
  }

  return {
    bot_role: botRole,
    welcome_message: welcomeMessage,
    system_instructions: systemInstructions,
    knowledge_items: normalizedItems.length >= 2 ? normalizedItems : fallback.knowledge_items,
    products: normalizedProducts.length > 0 ? normalizedProducts : fallback.products
  };
}

function buildGeneratorPrompts({ name, owner_name, brief, purpose_screening_enabled }) {
  const systemPrompt = `You design production-ready WhatsApp Business AI assistants from short plain-English descriptions.
Given minimal details about a client's business, generate their complete bot configuration in STRICT JSON ONLY.

RULES:
- Never invent specific prices, phone numbers, addresses, or opening hours that are NOT in the user's description.
- If the user's description DOES include prices, services, location, or hours, extract them accurately into structured knowledge_items AND extract any specific priced items/products/menu items into "products" (empty array if no explicit prices were given).
- If the user explicitly wrote a welcome message or greeting in their description, use that exact greeting (cleaned up lightly if needed) for "welcome_message".
- If no prices are provided, create a clear pricing policy telling the bot not to invent prices and to gather details for the owner to quote.
- Keep welcome_message friendly, concise, and natural for WhatsApp (2-4 lines).
- If purpose_screening_enabled is true, welcome_message MUST ask whether the contact is reaching out for business purposes or something else.
- If purpose_screening_enabled is false, welcome_message should warmly welcome customers straight into helping them with the business.
- Make system_instructions actionable: specify tone, 1-2 step discovery/booking/order questions appropriate for this specific industry, pricing/payment guardrails, and when to trigger human handover to the owner.
- IMPORTANT: If the user pasted an explicit AI prompt, persona, trigger word (like "demo"), or interactive simulation flow, PRESERVE those exact trigger words, rules, persona, and simulation steps faithfully inside system_instructions and knowledge_items—do NOT replace them with generic restrictions that block their requested simulation or demo flow.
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
  ],
  "products": [
    {
      "sku": "url-friendly-sku",
      "name": "Item Name",
      "category": "Category",
      "price": 60.00,
      "currency": "GHS",
      "description": "Short optional description"
    }
  ]
}`;

  const userPrompt = [
    `Business Name: ${cleanText(name, 120)}`,
    `Owner / Human Contact Name: ${cleanText(owner_name, 100) || 'Business Owner'}`,
    `Personal vs. Business Screening Enabled: ${purpose_screening_enabled ? 'YES' : 'NO'}`,
    `Full Plain-English Business Info & Instructions:\n${cleanText(brief, 24000) || 'General business customer support and enquiry handling.'}`
  ].join('\n');

  return { systemPrompt, userPrompt };
}

async function callGeminiSetup({ systemPrompt, userPrompt, env, httpClient }) {
  const configured = String(env.geminiModel || '').trim();
  const models =
    !configured || configured === 'gemini-flash-lite-latest' || configured === 'gemini-flash-latest'
      ? Array.from(new Set([...GEMINI_MODELS, configured].filter(Boolean)))
      : Array.from(new Set([configured, ...GEMINI_MODELS].filter(Boolean)));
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
            maxOutputTokens: 2500,
            responseMimeType: 'application/json'
          }
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: Math.min(env.aiTimeoutMs, 15000)
        }
      );
      const parts = res.data?.candidates?.[0]?.content?.parts || [];
      const rawText = parts
        .filter((p) => p && !p.thought && typeof p.text === 'string')
        .map((p) => p.text)
        .join('');
      const parsed = safeJsonParse(stripCodeFences(rawText));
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
    max_tokens: 2500,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]
  };

  let res;
  try {
    res = await httpClient.post(
      `${env.openaiBaseUrl}/chat/completions`,
      isOpenRouter ? basePayload : { ...basePayload, response_format: { type: 'json_object' } },
      { headers, timeout: env.aiTimeoutMs }
    );
  } catch (err) {
    const status = err.response?.status;
    if (!isOpenRouter && (status === 400 || status === 422)) {
      res = await httpClient.post(`${env.openaiBaseUrl}/chat/completions`, basePayload, {
        headers,
        timeout: env.aiTimeoutMs
      });
    } else {
      throw err;
    }
  }
  const raw = res.data?.choices?.[0]?.message?.content || '';
  const parsed = safeJsonParse(stripCodeFences(raw));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('OpenAI returned invalid setup JSON');
  }
  return { parsed, provider: isOpenRouter ? `openrouter:${env.openaiModel}` : 'openai' };
}

/**
 * Generates a client bot's complete role, welcome message, AI conversation logic,
 * and structured Knowledge Base items from just a brief 1-3 sentence business description.
 */
async function generateBotSetup(
  { name, owner_name = 'Business Owner', brief = '', purpose_screening_enabled = false, currency = 'GHS' },
  { httpClient = axios } = {}
) {
  const cleanName = cleanText(name, 120);
  if (!cleanName) {
    throw new Error('Business name is required to generate bot logic');
  }

  const input = {
    name: cleanName,
    owner_name: cleanText(owner_name, 100) || 'Business Owner',
    brief: cleanText(brief, 24000),
    purpose_screening_enabled: Boolean(purpose_screening_enabled),
    currency: cleanText(currency, 5).toUpperCase() || 'GHS'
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
  normalizeGeneratedSetup,
  isDirectAiPrompt
};
