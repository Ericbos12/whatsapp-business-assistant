const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');
const { sanitizeImageUrl } = require('../../utils/sanitize');
const { buildSystemPrompt } = require('./promptBuilder');
const { generateWithOpenAI } = require('./openaiProvider');
const { generateWithGemini } = require('./geminiProvider');
const { generateFallbackResponse } = require('./fallbackAssistant');

class AIService {
  constructor({ providers = {} } = {}) {
    this.openai = providers.openai || generateWithOpenAI;
    this.gemini = providers.gemini || generateWithGemini;
    this.fallback = providers.fallback || generateFallbackResponse;
  }

  /**
   * Generates a grounded, structured assistant response using the configured LLM provider,
   * failing over cleanly to secondary provider or context-aware fallback on API errors.
   */
  async generateResponse({
    tenant = null,
    userMessage,
    historyMessages = [],
    customer = {},
    lead = null,
    conversation = {},
    knowledgeBase = [],
    products = [],
    activeOrder = null,
    mediaItems = []
  }) {
    const env = getEnv();
    const systemPrompt = buildSystemPrompt({
      tenant,
      knowledgeBase,
      products,
      activeOrder,
      mediaItems,
      customer,
      lead,
      conversation
    });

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
        const fn = providerName === 'openai' ? this.openai : this.gemini;
        const result = await fn({ systemPrompt, historyMessages, userMessage });
        if (result && typeof result.reply === 'string' && result.reply.trim()) {
          return this.normalizeResult(result);
        }
      } catch (err) {
        logger.warn({ provider: providerName, err: err.message }, 'AI provider call failed; trying fallback');
      }
    }

    const fallbackRes = this.fallback({
      tenant,
      userMessage,
      historyMessages,
      customer,
      lead,
      conversation,
      knowledgeBase,
      mediaItems
    });
    return this.normalizeResult(fallbackRes);
  }

  normalizeResult(raw) {
    return {
      reply: String(raw?.reply || '').trim(),
      image_url: sanitizeImageUrl(raw?.image_url) || null,
      intent: raw?.intent || 'general',
      customer_updates: raw?.customer_updates && typeof raw.customer_updates === 'object' ? raw.customer_updates : {},
      lead_updates: raw?.lead_updates && typeof raw.lead_updates === 'object' ? raw.lead_updates : {},
      order_action: raw?.order_action && typeof raw.order_action === 'object' ? raw.order_action : null,
      needs_handover: Boolean(raw?.needs_handover),
      handover_reason: raw?.handover_reason || null,
      show_service_list: Boolean(raw?.show_service_list),
      conversation_summary: raw?.conversation_summary || null,
      provider: raw?.provider || 'fallback'
    };
  }
}

module.exports = { AIService };
