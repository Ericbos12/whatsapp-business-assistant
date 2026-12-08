const {
  WELCOME_MESSAGE,
  BUSINESS_CONFIRMED_MESSAGE,
  PURPOSE_CLARIFICATION_MESSAGE,
  FALLBACK_ERROR_MESSAGE,
  PURPOSE_SCREENING_BUTTONS,
  QUICK_SERVICE_BUTTONS,
  SERVICE_LIST_SECTIONS,
  isCustomBusinessTenant
} = require('../../config/constants');
const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');
const { isExplicitHandoverRequest } = require('../handover/handoverService');
const { evaluatePausedConversation } = require('./settlementEvaluator');

function isPureGreeting(text) {
  return /^(hi|hello|hey|good morning|good afternoon|good evening|greetings|start|yo|hola)[!.?\s]*$/i.test(
    String(text || '').trim()
  );
}

function isDemoTrigger(text) {
  const s = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .trim();
  if (!s) return false;
  return (
    /^(demo|bot demo|try demo|start demo|show demo|run demo|send demo|whatsapp bot demo|live demo|hi demo|hello demo)[!.?\s]*$/i.test(
      s
    ) ||
    /^(hi|hello|hey)?[\s,!.-]*(i want (a |the |to try (a |the )?)?demo|can i (see|try|get) (a |the )?demo|show me (a |the )?demo|demo please)[!.?\s]*$/i.test(
      s
    )
  );
}

function hasDemoMode(tenant) {
  return Boolean(tenant && /\[DEMO_MODE\]/i.test(String(tenant.system_instructions || '')));
}

function hasCustomBrainDemoPrompt(tenant) {
  const brain = String(tenant?.brain_text || '').trim();
  if (!brain) return false;
  return (
    /\bdemo\b/i.test(brain) &&
    /(trigger|simulation|interactive|live\s+demo|sample\s+store|shopping\s+simulation|replies?\b.*\bdemo\b|word\s*["']?demo)/i.test(
      brain
    )
  );
}

function buildInteractiveDemoMenu(tenant) {
  const owner = tenant?.owner_name || 'Eric';
  return (
    `🚀 *Welcome to ${owner}'s Live WhatsApp AI Bot Demo!*\n\n` +
    `You're chatting live with an AI-powered WhatsApp assistant built by ${owner}—working 24/7 to reply to customers, answer questions, take orders or bookings, and capture leads automatically.\n\n` +
    `*Pick a live business demo to try right now* (reply with 1, 2, 3, or 4):\n` +
    `1️⃣ *Online Shop / Boutique* — browse items, ask delivery fees & place a sample order\n` +
    `2️⃣ *Clinic / Salon Booking* — check services & book a sample appointment\n` +
    `3️⃣ *Restaurant / Food Delivery* — view menu & place a sample food order\n` +
    `4️⃣ *Test It For YOUR Business* — tell me your business and watch me act as YOUR bot live!\n\n` +
    `💡 Anytime you want a bot like this for your business, just reply *"I want one"* or *"Talk to ${owner}"*.`
  );
}

/**
 * Classifies a contact's reply to the initial "business purpose vs. something else" screening prompt.
 * Returns: 'personal' | 'business_only' | 'business_with_details' | 'unclear'
 */
function classifyPurposeReply(text, interactiveId = null) {
  if (interactiveId === 'purpose_personal') return 'personal';
  if (interactiveId === 'purpose_business') return 'business_only';

  const trimmed = String(text || '').trim();
  const lower = trimmed.toLowerCase();

  if (trimmed === '2') return 'personal';
  if (trimmed === '1') return 'business_only';

  // Explicit personal / non-business / "something else" replies
  if (
    /^(no|nope|nah|else|other|personal|private|not business|not for business|something else)[!.?\s]*$/i.test(
      lower
    ) ||
    /\b(something else|not\s+(for\s+)?business|not\s+a\s+business|non[- ]?business|personal\s+(matter|reason|issue|chat|thing|stuff)|it'?s\s+personal|just\s+(personal|checking|saying|greeting|want to talk|calling|texting)|family|friend|classmate|assignment|lecture|other\s+(matter|reason|purpose|thing)|want\s+eric|speak\s+(to|with)\s+eric|talk\s+(to|with)\s+eric|is\s+eric\s+(there|available|around|free))\b/i.test(
      lower
    )
  ) {
    return 'personal';
  }

  // Short pure business confirmation ("1", "Business", "Yes", "For business purposes")
  if (
    /^(yes|yeah|yep|yup|sure|business|for business|business purpose|business purposes|it'?s for business|yes\s*,?\s*(it'?s\s*)?(for\s*)?business(\s+purposes?)?|work|services?)[!.?\s]*$/i.test(
      lower
    )
  ) {
    return 'business_only';
  }

  // Business confirmation or direct business / IT enquiry with details included
  if (
    /\b(business|demo|web\s?sit|webiste|wbsite|website|chat\s?bot|whatsapp|bot|software|web app|mobile app|\bai\b|artificial intelligence|automation|it support|it solution|tech support|project|price|pricing|cost|how much|quote|quotation|service|developer|human|payment|portfolio|e-?commerce|online store|school|attendance|inventory|booking|domain|are you (a )?(human|bot|ai))\b/i.test(
      lower
    )
  ) {
    return 'business_with_details';
  }

  return 'unclear';
}

class MessageProcessor {
  constructor({
    db,
    aiService,
    handoverService,
    whatsappClient,
    whatsappManager = null,
    mediaService,
    orderService = null,
    settlementEvaluator = evaluatePausedConversation
  }) {
    this.db = db;
    this.aiService = aiService;
    this.handoverService = handoverService;
    this.whatsappClient = whatsappClient;
    this.whatsappManager = whatsappManager;
    this.mediaService = mediaService;
    this.orderService = orderService;
    this.settlementEvaluator = settlementEvaluator;
    this.conversationQueues = new Map();
  }

  enqueueForContact(key, fn) {
    const prev = this.conversationQueues.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = next.finally(() => {
      if (this.conversationQueues.get(key) === cleanup) {
        this.conversationQueues.delete(key);
      }
    });
    this.conversationQueues.set(key, cleanup);
    return next;
  }

  getClientForTenant(tenantId = 'default') {
    const tid = tenantId || 'default';
    return (
      this.whatsappManager?.getClient(tid) ||
      (tid === 'default' ? this.whatsappClient : null)
    );
  }

  async resolveClientForTenant(tenant) {
    const tid = tenant?.id || 'default';
    const existing = this.getClientForTenant(tid);
    if (existing) return existing;
    if (this.whatsappManager && typeof this.whatsappManager.ensureClient === 'function') {
      return this.whatsappManager.ensureClient(tenant);
    }
    return tid === 'default' ? this.whatsappClient : null;
  }

  buildTenantWelcomeMessage(tenant) {
    if (tenant?.welcome_message) return tenant.welcome_message;
    if (!tenant || !isCustomBusinessTenant(tenant)) return WELCOME_MESSAGE;
    const owner = tenant.owner_name || 'our team';
    if (tenant.purpose_screening_enabled) {
      return `Hello! 👋 Welcome to *${tenant.name}*!\n\nI'm ${tenant.name}'s AI-powered virtual assistant. Are you messaging for *business purposes*, or is it for *something else*?\n\nIf it's for something else, just let me know and ${owner} will reach out to you shortly.`;
    }
    return `Hello! 👋 Welcome to *${tenant.name}*! I'm the AI virtual assistant here to help you with any questions, bookings, or enquiries. How can I assist you today?`;
  }

  buildTenantBusinessConfirmedMessage(tenant) {
    if (!tenant || !isCustomBusinessTenant(tenant)) return BUSINESS_CONFIRMED_MESSAGE;
    return `Great! I'd be happy to help you with *${tenant.name}*. What can I assist you with today?`;
  }

  buildTenantClarificationMessage(tenant) {
    if (!tenant || !isCustomBusinessTenant(tenant)) return PURPOSE_CLARIFICATION_MESSAGE;
    const owner = tenant.owner_name || 'our team';
    return `Just to be sure—are you reaching out for *business purposes* regarding ${tenant.name}, or is it for *something else*? Reply *1* for Business or *2* for Something else, and if it's something else ${owner} will reach out to you shortly.`;
  }

  shouldSendWelcome(conversation) {
    if (!conversation.welcome_sent_at) return true;
    const env = getEnv();
    const hoursSinceWelcome =
      (Date.now() - new Date(conversation.welcome_sent_at).getTime()) / 3600000;
    const hoursSinceLastMsg =
      (Date.now() - new Date(conversation.last_message_at).getTime()) / 3600000;
    // Never repeat welcome during an active ongoing conversation
    return hoursSinceWelcome >= env.welcomeResetHours && hoursSinceLastMsg >= env.welcomeResetHours;
  }

  async dispatchOutbound({
    tenantId = 'default',
    tenant = null,
    to,
    conversationId,
    text,
    imageUrl = null,
    interactiveMode = 'text',
    interactivePayload = null
  }) {
    let sendResult = { waMessageId: null };
    let deliveryStatus = 'logged';
    let sentAsImage = false;
    const client = tenant
      ? await this.resolveClientForTenant(tenant)
      : this.getClientForTenant(tenantId);

    const isReady =
      client?.isConfigured() ||
      (typeof client?.waitUntilReady === 'function' && (await client.waitUntilReady(8000)));

    if (isReady) {
      try {
        const mediaMatch =
          typeof imageUrl === 'string'
            ? imageUrl.match(/^\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
            : null;
        if (mediaMatch && typeof this.db.getMediaById === 'function') {
          const mediaItem = await this.db.getMediaById(mediaMatch[1], tenantId);
          if (mediaItem && mediaItem.data_base64) {
            if (typeof client.sendImageBuffer === 'function') {
              sendResult = await client.sendImageBuffer(
                to,
                Buffer.from(mediaItem.data_base64, 'base64'),
                mediaItem.mime_type,
                text
              );
              sentAsImage = true;
            } else if (typeof client.sendImage === 'function') {
              const env = getEnv();
              const resolvedUrl = env.publicBaseUrl
                ? `${env.publicBaseUrl}/media/${mediaItem.id}`
                : `/media/${mediaItem.id}`;
              sendResult = await client.sendImage(to, resolvedUrl, text);
              sentAsImage = true;
            } else {
              sendResult = await client.sendText(to, text);
            }
          } else {
            sendResult = await client.sendText(to, text);
          }
        } else if (imageUrl && typeof client.sendImage === 'function') {
          sendResult = await client.sendImage(to, imageUrl, text);
          sentAsImage = true;
        } else if (interactiveMode === 'purpose_screening') {
          sendResult = await client.sendInteractiveButtons(
            to,
            text,
            PURPOSE_SCREENING_BUTTONS
          );
        } else if (interactiveMode === 'welcome_buttons') {
          sendResult = await client.sendInteractiveButtons(
            to,
            text,
            QUICK_SERVICE_BUTTONS
          );
        } else if (interactiveMode === 'service_list') {
          sendResult = await client.sendInteractiveList(to, {
            headerText: 'Our Services',
            bodyText: text,
            footerText: 'Select a service or type your question',
            buttonText: 'Explore Services',
            sections: SERVICE_LIST_SECTIONS
          });
        } else if (interactiveMode === 'custom_buttons' && Array.isArray(interactivePayload?.buttons)) {
          sendResult = await client.sendInteractiveButtons(to, text, interactivePayload.buttons);
        } else if (interactiveMode === 'custom_list' && Array.isArray(interactivePayload?.sections)) {
          sendResult = await client.sendInteractiveList(to, interactivePayload);
        } else if (
          interactiveMode === 'cta_url' &&
          interactivePayload?.url &&
          typeof client.sendInteractiveCtaUrl === 'function'
        ) {
          sendResult = await client.sendInteractiveCtaUrl(to, interactivePayload);
        } else {
          sendResult = await client.sendText(to, text);
        }
        deliveryStatus = 'sent';
      } catch (err) {
        logger.error({ tenantId, err: err.message, to, interactiveMode, hasImage: Boolean(imageUrl) }, 'WhatsApp send failed');
        // Fallback to plain text if image or interactive payload rejected
        if (imageUrl || interactiveMode !== 'text') {
          try {
            sendResult = await client.sendText(to, text);
            sentAsImage = false;
            deliveryStatus = 'sent';
          } catch (fallbackErr) {
            logger.error({ tenantId, err: fallbackErr.message, to }, 'WhatsApp plain text fallback failed');
            deliveryStatus = 'failed';
          }
        } else {
          deliveryStatus = 'failed';
        }
      }
    }

    const saved = await this.db.saveMessage({
      conversationId,
      waMessageId: sendResult.waMessageId,
      direction: 'outbound',
      senderType: 'assistant',
      messageType: sentAsImage ? 'image' : interactiveMode === 'text' ? 'text' : 'interactive',
      content: text,
      deliveryStatus
    });

    return { saved, deliveryStatus, waMessageId: sendResult.waMessageId, sentAsImage };
  }

  /**
   * Main message processing pipeline for an incoming normalized WhatsApp message.
   * Serialized per (tenantId, sender) so rapid back-to-back messages never race each other.
   */
  async processIncomingMessage(incoming) {
    const tenantKey = incoming?.tenantId || 'default';
    const senderKey = incoming?.waId || incoming?.from || 'unknown';
    return this.enqueueForContact(`${tenantKey}:${senderKey}`, () =>
      this._processIncomingMessageSerialized(incoming)
    );
  }

  async _processIncomingMessageSerialized(incoming) {
    const env = getEnv();
    const tenantId = incoming.tenantId || 'default';
    const tenant = (typeof this.db.getTenantById === 'function'
      ? await this.db.getTenantById(tenantId)
      : null) || {
      id: tenantId,
      name: 'Software Engineering & AI Solutions',
      owner_name: 'Eric',
      purpose_screening_enabled: tenantId === 'default',
      automation_paused: false,
      is_active: true
    };
    const isDefaultTenant = tenant.id === 'default';
    const useDefaultDevCopy = !isCustomBusinessTenant(tenant);
    const client = await this.resolveClientForTenant(tenant);

    // 1. Duplicate webhook message protection (scoped per tenant)
    if (incoming.waMessageId) {
      const claimed = await this.db.claimWebhookMessageId(incoming.waMessageId, tenant.id);
      if (!claimed) {
        logger.info({ tenantId: tenant.id, waMessageId: incoming.waMessageId }, 'Duplicate webhook message ignored');
        return { duplicate: true, replies: [] };
      }
    }

    // 2. Mark read (best effort)
    if (incoming.waMessageId && client?.isConfigured()) {
      client.markRead(incoming.waMessageId);
    }

    // 3. Upsert customer & retrieve isolated conversation for this tenant
    const customer = await this.db.upsertCustomer({
      tenantId: tenant.id,
      waId: incoming.waId || incoming.from,
      phone: incoming.from,
      name: incoming.senderName
    });
    let conversation = await this.db.getOrCreateConversation(customer.id, tenant.id);
    const previousLastMessageAt = conversation.last_message_at;
    let sendWelcome = this.shouldSendWelcome(conversation);

    // 4. Normalize media / audio / document enquiries
    let effectiveText = incoming.text || '';
    let transcript = null;

    if (incoming.type === 'audio' && incoming.media) {
      const tr = await this.mediaService.transcribeAudio(incoming.media, { whatsappClient: client });
      if (tr.transcript) {
        transcript = tr.transcript;
        effectiveText = tr.transcript;
      } else {
        effectiveText = '[Voice message received — transcription unavailable]';
      }
    } else if (incoming.type === 'image' && incoming.media) {
      effectiveText = incoming.text
        ? `[Customer sent an image with caption]: ${incoming.text}`
        : '[Customer sent an image without caption]';
    } else if (incoming.type === 'document' && incoming.media) {
      const fname = incoming.media.filename || 'document';
      effectiveText = incoming.text
        ? `[Customer sent document "${fname}" with note]: ${incoming.text}`
        : `[Customer sent document "${fname}"]`;
    } else if (incoming.type === 'contacts' && incoming.text) {
      effectiveText = `[Customer shared contact]: ${incoming.text}`;
    }

    // 5. Persist inbound message BEFORE generating reply
    await this.db.saveMessage({
      conversationId: conversation.id,
      waMessageId: incoming.waMessageId,
      direction: 'inbound',
      senderType: 'customer',
      messageType: incoming.type || 'text',
      content: effectiveText || `[Unsupported message type: ${incoming.type}]`,
      mediaId: incoming.media?.id || null,
      mediaMimeType: incoming.media?.mimeType || null,
      mediaFilename: incoming.media?.filename || null,
      transcript,
      deliveryStatus: 'received',
      rawPayload: incoming.raw || null
    });

    // 6. Respect bot-level / global pause, or evaluate whether a manually paused conversation has settled
    const globalPaused = isDefaultTenant
      ? Boolean(await this.db.getSetting('global_automation_paused', false)) || Boolean(tenant.automation_paused)
      : Boolean(tenant.automation_paused);
    if (globalPaused) {
      logger.info(
        { tenantId: tenant.id, conversationId: conversation.id, globalPaused, convPaused: conversation.automation_paused },
        'Global automation paused; inbound message logged without auto-reply'
      );
      return { duplicate: false, paused: true, conversationId: conversation.id, replies: [] };
    }

    // 6b. Interactive DEMO fast-track (bypasses personal screening & unpauses existing chats)
    const customBrainDemo = hasCustomBrainDemoPrompt(tenant);
    const demoTriggerOnly = Boolean(tenant.demo_trigger_only);
    let customDemoTriggered = false;
    if (isDemoTrigger(effectiveText) && (hasDemoMode(tenant) || customBrainDemo || demoTriggerOnly)) {
      conversation =
        (await this.db.updateConversation(conversation.id, {
          automation_paused: false,
          status: 'open',
          handover_requested: false,
          welcome_sent_at: new Date().toISOString(),
          purpose_status: demoTriggerOnly ? 'demo' : 'business',
          summary: customBrainDemo || demoTriggerOnly
            ? 'Contact triggered custom Interactive Live Demo prompt'
            : 'Contact triggered Interactive Live WhatsApp Bot Demo via flyer'
        })) || conversation;

      if (typeof this.db.resolveConversationHandoverEvents === 'function') {
        await this.db.resolveConversationHandoverEvents(conversation.id);
      }

      if (customBrainDemo || demoTriggerOnly) {
        // Let the AI execute the owner's exact custom demo prompt from brain_text right away
        sendWelcome = false;
        customDemoTriggered = true;
      } else {
        await this.db.upsertLead(
          conversation.id,
          customer.id,
          {
            service_category: 'whatsapp_chatbot',
            project_type: 'WhatsApp AI chatbot (Flyer Demo)',
            status: 'discovering',
            summary: 'Replied DEMO to WhatsApp Bot flyer'
          },
          tenant.id
        );

        const demoOut = await this.dispatchOutbound({
          tenantId: tenant.id,
          to: customer.phone,
          conversationId: conversation.id,
          text: buildInteractiveDemoMenu(tenant),
          interactiveMode: 'text'
        });

        return {
          duplicate: false,
          demoStarted: true,
          conversationId: conversation.id,
          purposeStatus: 'business',
          replies: [demoOut.saved.content]
        };
      }
    }

    // 6c. Demo Trigger-Only guard: stay 100% silent for friends, family & normal chats until they send "demo"
    if (demoTriggerOnly && conversation.purpose_status !== 'demo') {
      logger.info(
        { tenantId: tenant.id, conversationId: conversation.id },
        'Demo Trigger-Only mode active; staying silent until contact sends "demo"'
      );
      return {
        duplicate: false,
        ignored: true,
        reason: 'awaiting_demo_trigger',
        conversationId: conversation.id,
        replies: []
      };
    }

    if (conversation.automation_paused) {
      const recentMessages = await this.db.getRecentMessages(conversation.id, 14);
      const historyWithoutLatest = recentMessages.slice(0, -1);
      const evaluation = await this.settlementEvaluator({
        recentMessages: historyWithoutLatest,
        incomingText: effectiveText,
        previousLastMessageAt
      });

      if (evaluation.decision === 'settle_silently') {
        await this.db.updateConversation(conversation.id, {
          automation_paused: false,
          status: 'open',
          handover_requested: false,
          welcome_sent_at: null,
          purpose_status: null
        });
        if (typeof this.db.resolveConversationHandoverEvents === 'function') {
          await this.db.resolveConversationHandoverEvents(conversation.id);
        }
        logger.info(
          { conversationId: conversation.id, reason: evaluation.reason, source: evaluation.source },
          'Conversation settled; silently auto-resumed bot for next interaction'
        );
        return {
          duplicate: false,
          paused: false,
          settled: true,
          autoResumed: true,
          settlementReason: evaluation.reason,
          conversationId: conversation.id,
          replies: []
        };
      }

      if (evaluation.decision === 'resume_and_reply') {
        conversation =
          (await this.db.updateConversation(conversation.id, {
            automation_paused: false,
            status: 'open',
            handover_requested: false,
            welcome_sent_at: null,
            purpose_status: null
          })) || conversation;
        if (typeof this.db.resolveConversationHandoverEvents === 'function') {
          await this.db.resolveConversationHandoverEvents(conversation.id);
        }
        sendWelcome = true;
        logger.info(
          { conversationId: conversation.id, reason: evaluation.reason, source: evaluation.source },
          'Previous discussion settled; auto-resuming bot and replying to fresh message'
        );
      } else {
        logger.info(
          {
            conversationId: conversation.id,
            globalPaused,
            convPaused: conversation.automation_paused,
            reason: evaluation.reason
          },
          'Automation paused; inbound message logged without auto-reply'
        );
        return { duplicate: false, paused: true, conversationId: conversation.id, replies: [] };
      }
    }

    const replies = [];

    // 7. Handle first-contact welcome & optional business vs. personal screening
    const screeningEnabled = Boolean(tenant.purpose_screening_enabled);

    if (sendWelcome) {
      if (screeningEnabled) {
        conversation =
          (await this.db.updateConversation(conversation.id, {
            welcome_sent_at: new Date().toISOString(),
            purpose_status: 'pending'
          })) || conversation;

        const welcomeOut = await this.dispatchOutbound({
          tenantId: tenant.id,
          to: customer.phone,
          conversationId: conversation.id,
          text: this.buildTenantWelcomeMessage(tenant),
          interactiveMode: 'purpose_screening'
        });
        replies.push(welcomeOut.saved.content);

        // Always pause after initial screening prompt to confirm business vs. something else
        return {
          duplicate: false,
          conversationId: conversation.id,
          purposeStatus: 'pending',
          replies
        };
      }

      // Screening disabled (pure business bot): record welcome_sent_at
      conversation =
        (await this.db.updateConversation(conversation.id, {
          welcome_sent_at: new Date().toISOString(),
          purpose_status: 'business'
        })) || conversation;

      // If it's a pure greeting, reply with the business welcome message right away
      if (isPureGreeting(effectiveText)) {
        const welcomeOut = await this.dispatchOutbound({
          tenantId: tenant.id,
          tenant,
          to: customer.phone,
          conversationId: conversation.id,
          text: this.buildTenantWelcomeMessage(tenant),
          interactiveMode: useDefaultDevCopy
            ? 'welcome_buttons'
            : tenant.commerce_enabled
              ? 'custom_buttons'
              : 'text',
          interactivePayload:
            !useDefaultDevCopy && tenant.commerce_enabled
              ? {
                  buttons: [
                    { id: 'catalog_show', title: 'Browse Menu' },
                    { id: 'order_status', title: 'Track My Order' }
                  ]
                }
              : null
        });
        replies.push(welcomeOut.saved.content);
        return {
          duplicate: false,
          conversationId: conversation.id,
          purposeStatus: 'business',
          replies
        };
      }
      // Otherwise fall through so the AI immediately answers their question on turn 1
    }

    // 7b. Process reply to the business vs. "something else" screening question
    if (
      screeningEnabled &&
      (conversation.purpose_status === 'pending' || conversation.purpose_status === 'reprompted')
    ) {
      const classification = classifyPurposeReply(effectiveText, incoming.interactiveId);
      const ownerName = tenant.owner_name || 'Eric';

      if (classification === 'personal') {
        const handover = await this.handoverService.triggerPersonalHandover({
          tenant,
          whatsappClient: client,
          customer,
          conversation,
          reason: `Non-business / personal message for ${ownerName}: "${effectiveText.slice(0, 200)}"`
        });
        const out = await this.dispatchOutbound({
          tenantId: tenant.id,
          to: customer.phone,
          conversationId: conversation.id,
          text: handover.customerReply
        });
        replies.push(out.saved.content);
        return {
          duplicate: false,
          conversationId: conversation.id,
          purposeStatus: 'personal',
          handover,
          replies
        };
      }

      if (classification === 'business_only') {
        conversation =
          (await this.db.updateConversation(conversation.id, {
            purpose_status: 'business'
          })) || conversation;
        const out = await this.dispatchOutbound({
          tenantId: tenant.id,
          to: customer.phone,
          conversationId: conversation.id,
          text: this.buildTenantBusinessConfirmedMessage(tenant),
          interactiveMode: useDefaultDevCopy ? 'welcome_buttons' : 'text'
        });
        replies.push(out.saved.content);
        return {
          duplicate: false,
          conversationId: conversation.id,
          purposeStatus: 'business',
          replies
        };
      }

      if (classification === 'business_with_details') {
        conversation =
          (await this.db.updateConversation(conversation.id, {
            purpose_status: 'business'
          })) || conversation;
        // Fall through to immediately answer their business enquiry below
      } else {
        // Unclear reply during screening: clarify once, then default to personal handover
        if (conversation.purpose_status === 'pending') {
          conversation =
            (await this.db.updateConversation(conversation.id, {
              purpose_status: 'reprompted'
            })) || conversation;
          const out = await this.dispatchOutbound({
            tenantId: tenant.id,
            to: customer.phone,
            conversationId: conversation.id,
            text: this.buildTenantClarificationMessage(tenant),
            interactiveMode: 'purpose_screening'
          });
          replies.push(out.saved.content);
          return {
            duplicate: false,
            conversationId: conversation.id,
            purposeStatus: 'reprompted',
            replies
          };
        }

        const handover = await this.handoverService.triggerPersonalHandover({
          tenant,
          whatsappClient: client,
          customer,
          conversation,
          reason: `Unconfirmed / non-business message routed to ${ownerName}: "${effectiveText.slice(0, 200)}"`
        });
        const out = await this.dispatchOutbound({
          tenantId: tenant.id,
          to: customer.phone,
          conversationId: conversation.id,
          text: handover.customerReply
        });
        replies.push(out.saved.content);
        return {
          duplicate: false,
          conversationId: conversation.id,
          purposeStatus: 'personal',
          handover,
          replies
        };
      }
    }

    // 8. Handle unreadable voice note / captionless media gently
    const ownerLabel = useDefaultDevCopy ? 'the developer' : (tenant.owner_name || tenant.name || 'our team');
    if (incoming.type === 'audio' && !transcript) {
      const replyText =
        `Thanks for your voice note! I couldn't transcribe the audio automatically right now—could you type a quick summary of what you need, or let me know if you'd like ${ownerLabel} to listen and follow up?`;
      const out = await this.dispatchOutbound({
        tenantId: tenant.id,
        to: customer.phone,
        conversationId: conversation.id,
        text: replyText
      });
      replies.push(out.saved.content);
      return { duplicate: false, conversationId: conversation.id, replies };
    }

    if ((incoming.type === 'image' || incoming.type === 'document') && !incoming.text) {
      const kindLabel = incoming.type === 'document' ? 'document' : 'image';
      const replyText = `Thanks for sharing that ${kindLabel}! I've saved it to your enquiry for ${ownerLabel} to review. Could you briefly tell me what you'd like us to look at or help with based on it?`;
      const out = await this.dispatchOutbound({
        tenantId: tenant.id,
        to: customer.phone,
        conversationId: conversation.id,
        text: replyText
      });
      replies.push(out.saved.content);
      return { duplicate: false, conversationId: conversation.id, replies };
    }

    // 9. Check for explicit human handover request
    const existingLead = await this.db.getLeadByConversationId(conversation.id);
    if (isExplicitHandoverRequest(effectiveText, incoming.interactiveId)) {
      const handover = await this.handoverService.triggerHandover({
        tenant,
        whatsappClient: client,
        customer,
        conversation,
        lead: existingLead,
        reason: `Customer requested human assistance: "${effectiveText.slice(0, 200)}"`
      });
      const out = await this.dispatchOutbound({
        tenantId: tenant.id,
        to: customer.phone,
        conversationId: conversation.id,
        text: handover.customerReply
      });
      replies.push(out.saved.content);
      return {
        duplicate: false,
        conversationId: conversation.id,
        handover,
        replies
      };
    }

    // 9.5. Handle automated commerce (Catalog, Cart, Checkout, Payment Link, Direct MoMo) when enabled
    if (tenant.commerce_enabled && this.orderService) {
      try {
        const commerceOutcome = await this.orderService.handleIncomingCommerce({
          tenant,
          customer,
          conversation,
          text: effectiveText,
          interactiveId: incoming.interactiveId
        });
        if (commerceOutcome && commerceOutcome.text) {
          const out = await this.dispatchOutbound({
            tenantId: tenant.id,
            tenant,
            to: customer.phone,
            conversationId: conversation.id,
            text: commerceOutcome.text,
            interactiveMode: commerceOutcome.interactiveMode || 'text',
            interactivePayload: commerceOutcome.interactivePayload || null
          });
          replies.push(out.saved.content);
          return {
            duplicate: false,
            conversationId: conversation.id,
            intent: 'order',
            order: commerceOutcome.order || null,
            replies
          };
        }
      } catch (commerceErr) {
        logger.warn(
          { tenantId: tenant.id, err: commerceErr.message, conversationId: conversation.id },
          'Commerce flow error; notifying customer cleanly'
        );
        const out = await this.dispatchOutbound({
          tenantId: tenant.id,
          tenant,
          to: customer.phone,
          conversationId: conversation.id,
          text: `⚠️ ${commerceErr.message}`
        });
        replies.push(out.saved.content);
        return {
          duplicate: false,
          conversationId: conversation.id,
          intent: 'order_error',
          replies
        };
      }
    }

    // 10. Generate grounded AI response with full per-user memory & tenant knowledge base
    try {
      if (client?.isConfigured() && typeof client.sendTyping === 'function') {
        client.sendTyping(customer.phone).catch(() => {});
      }
      const [recentMessages, knowledgeBase, products, activeOrder, mediaItems] = await Promise.all([
        this.db.getRecentMessages(conversation.id, env.aiMaxHistoryMessages),
        this.db.listKnowledgeBase({ tenantId: tenant.id, activeOnly: true }),
        tenant.commerce_enabled && typeof this.db.listProducts === 'function'
          ? this.db.listProducts({ tenantId: tenant.id, activeOnly: true })
          : Promise.resolve([]),
        tenant.commerce_enabled && typeof this.db.getActiveOrderForConversation === 'function'
          ? this.db.getActiveOrderForConversation(conversation.id, tenant.id)
          : Promise.resolve(null),
        typeof this.db.listMedia === 'function'
          ? this.db.listMedia({ tenantId: tenant.id })
          : Promise.resolve([])
      ]);

      // Exclude the just-saved inbound message from history so it isn't duplicated
      const historyWithoutLatest = recentMessages.slice(0, -1);

      const aiUserMessage = incoming.isStatusReply
        ? `[Customer replied to your WhatsApp Status]: ${effectiveText}`
        : effectiveText;

      const aiResult = await this.aiService.generateResponse({
        tenant,
        userMessage: aiUserMessage,
        historyMessages: historyWithoutLatest,
        customer,
        lead: existingLead,
        conversation,
        knowledgeBase,
        products,
        activeOrder,
        mediaItems
      });

      // Persist extracted customer info
      let updatedCustomer = customer;
      if (aiResult.customer_updates && Object.keys(aiResult.customer_updates).length > 0) {
        updatedCustomer = (await this.db.updateCustomer(customer.id, aiResult.customer_updates)) || customer;
      }

      // Persist extracted lead discovery requirements
      let updatedLead = existingLead;
      const lu = aiResult.lead_updates || {};
      const hasLeadData = Object.values(lu).some(
        (v) => v !== null && v !== undefined && (!Array.isArray(v) || v.length > 0) && v !== false
      );
      if (hasLeadData) {
        updatedLead = await this.db.upsertLead(
          conversation.id,
          customer.id,
          {
            service_category: lu.service_category || undefined,
            project_type: lu.project_type || undefined,
            purpose: lu.purpose || undefined,
            has_domain: lu.has_domain !== null && lu.has_domain !== undefined ? lu.has_domain : undefined,
            existing_software: lu.existing_software || undefined,
            business_problem: lu.business_problem || undefined,
            features: Array.isArray(lu.features) ? lu.features : [],
            timeline: lu.timeline || undefined,
            budget: lu.budget || undefined,
            summary: lu.summary || aiResult.conversation_summary || undefined,
            developer_contact_approved:
              lu.developer_contact_approved !== null && lu.developer_contact_approved !== undefined
                ? lu.developer_contact_approved
                : undefined,
            status: lu.status || (lu.ready_for_summary ? 'qualified' : undefined)
          },
          tenant.id
        );
      }

      // Update rolling conversation summary
      if (aiResult.conversation_summary) {
        conversation =
          (await this.db.updateConversation(conversation.id, {
            summary: aiResult.conversation_summary
          })) || conversation;
      }

      // If AI detected handover / customer confirmed owner contact, trigger verified handover
      if (aiResult.needs_handover || lu.developer_contact_approved === true) {
        const handoverReason = aiResult.handover_reason || `Customer requested follow-up from ${ownerLabel}`;
        const isPersonalSwitch = /\b(personal|non[- ]?business|something else)\b/i.test(handoverReason);
        const handover = isPersonalSwitch
          ? await this.handoverService.triggerPersonalHandover({
              tenant,
              whatsappClient: client,
              customer: updatedCustomer,
              conversation,
              reason: handoverReason
            })
          : await this.handoverService.triggerHandover({
              tenant,
              whatsappClient: client,
              customer: updatedCustomer,
              conversation,
              lead: updatedLead,
              reason: handoverReason
            });
        const out = await this.dispatchOutbound({
          tenantId: tenant.id,
          to: updatedCustomer.phone,
          conversationId: conversation.id,
          text: handover.customerReply
        });
        replies.push(out.saved.content);
        return {
          duplicate: false,
          conversationId: conversation.id,
          handover,
          replies
        };
      }

      // If AI emitted a structured order_action for a commerce-enabled tenant, execute it server-side
      if (
        tenant.commerce_enabled &&
        this.orderService &&
        aiResult.order_action &&
        aiResult.order_action.type &&
        aiResult.order_action.type !== 'none'
      ) {
        const actionOutcome = await this.orderService.applyAiOrderAction({
          tenant,
          customer: updatedCustomer,
          conversation,
          orderAction: aiResult.order_action
        });
        if (actionOutcome && actionOutcome.text) {
          const out = await this.dispatchOutbound({
            tenantId: tenant.id,
            tenant,
            to: updatedCustomer.phone,
            conversationId: conversation.id,
            text: actionOutcome.text,
            interactiveMode: actionOutcome.interactiveMode || 'text',
            interactivePayload: actionOutcome.interactivePayload || null
          });
          replies.push(out.saved.content);
          return {
            duplicate: false,
            conversationId: conversation.id,
            intent: aiResult.intent || 'order',
            provider: aiResult.provider,
            order: actionOutcome.order || null,
            replies
          };
        }
      }

      // Send AI response (with real WhatsApp image when aiResult.image_url is present)
      const fallbackErrText = useDefaultDevCopy
        ? FALLBACK_ERROR_MESSAGE
        : `I'm having a quick technical issue on my end right now. Please try sending that again in a moment, or let me know if you'd like to speak directly with ${ownerLabel}.`;
      const out = await this.dispatchOutbound({
        tenantId: tenant.id,
        tenant,
        to: updatedCustomer.phone,
        conversationId: conversation.id,
        text: aiResult.reply || fallbackErrText,
        imageUrl: aiResult.image_url || null,
        interactiveMode: useDefaultDevCopy && aiResult.show_service_list ? 'service_list' : 'text'
      });
      replies.push(out.saved.content);

      return {
        duplicate: false,
        conversationId: conversation.id,
        demoStarted: customDemoTriggered || undefined,
        purposeStatus: conversation.purpose_status || undefined,
        intent: aiResult.intent,
        provider: aiResult.provider,
        replies
      };
    } catch (err) {
      logger.error({ tenantId: tenant.id, err: err.message, conversationId: conversation.id }, 'Message processing failed');
      const fallbackErrText = useDefaultDevCopy
        ? FALLBACK_ERROR_MESSAGE
        : `I'm having a quick technical issue on my end right now. Please try sending that again in a moment, or let me know if you'd like to speak directly with ${ownerLabel}.`;
      const out = await this.dispatchOutbound({
        tenantId: tenant.id,
        to: customer.phone,
        conversationId: conversation.id,
        text: fallbackErrText
      });
      replies.push(out.saved.content);
      return { duplicate: false, conversationId: conversation.id, error: err.message, replies };
    }
  }

  /**
   * Records a manual outbound message sent directly by the WhatsApp account owner from their phone.
   * Only tracks contacts who already have a conversation so random personal contacts aren't added.
   * Pauses automation while the owner is actively chatting so the bot never interrupts mid-conversation.
   */
  async processOwnerMessage(ownerMsg) {
    if (!ownerMsg || !ownerMsg.to || !ownerMsg.text) {
      return { ignored: true, reason: 'empty_owner_message' };
    }

    const tenantId = ownerMsg.tenantId || 'default';

    if (ownerMsg.waMessageId) {
      const claimed = await this.db.claimWebhookMessageId(ownerMsg.waMessageId, tenantId);
      if (!claimed) {
        return { duplicate: true, ignored: true };
      }
    }

    const customer = await this.db.getCustomerByWaId(ownerMsg.waId || ownerMsg.to, tenantId);
    if (!customer) {
      return { ignored: true, reason: 'no_existing_customer' };
    }

    const conversation = await this.db.getOrCreateConversation(customer.id, tenantId);
    await this.db.saveMessage({
      conversationId: conversation.id,
      waMessageId: ownerMsg.waMessageId,
      direction: 'outbound',
      senderType: 'human_admin',
      messageType: ownerMsg.type || 'text',
      content: ownerMsg.text,
      deliveryStatus: 'sent',
      rawPayload: ownerMsg.raw || null
    });

    if (!conversation.automation_paused) {
      await this.db.updateConversation(conversation.id, {
        automation_paused: true
      });
    }

    logger.info(
      { tenantId, conversationId: conversation.id, customerPhone: customer.phone },
      'Recorded manual owner WhatsApp message in conversation history'
    );

    return { recorded: true, conversationId: conversation.id };
  }

  async processStatusUpdates(statuses = []) {
    for (const st of statuses) {
      await this.db.updateMessageStatus(st.waMessageId, st.status);
      if (st.status === 'failed') {
        logger.warn(
          { waMessageId: st.waMessageId, recipientId: st.recipientId, errors: st.errors },
          'WhatsApp reported message delivery failure'
        );
      }
    }
  }
}

module.exports = { MessageProcessor, classifyPurposeReply, isDemoTrigger };
