const {
  WELCOME_MESSAGE,
  BUSINESS_CONFIRMED_MESSAGE,
  PURPOSE_CLARIFICATION_MESSAGE,
  FALLBACK_ERROR_MESSAGE,
  PURPOSE_SCREENING_BUTTONS,
  QUICK_SERVICE_BUTTONS,
  SERVICE_LIST_SECTIONS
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
    /\b(business|web\s?sit|webiste|wbsite|website|chat\s?bot|whatsapp|bot|software|web app|mobile app|\bai\b|artificial intelligence|automation|it support|it solution|tech support|project|price|pricing|cost|how much|quote|quotation|service|developer|human|payment|portfolio|e-?commerce|online store|school|attendance|inventory|booking|domain|are you (a )?(human|bot|ai))\b/i.test(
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
    mediaService,
    settlementEvaluator = evaluatePausedConversation
  }) {
    this.db = db;
    this.aiService = aiService;
    this.handoverService = handoverService;
    this.whatsappClient = whatsappClient;
    this.mediaService = mediaService;
    this.settlementEvaluator = settlementEvaluator;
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

  async dispatchOutbound({ to, conversationId, text, interactiveMode = 'text' }) {
    let sendResult = { waMessageId: null };
    let deliveryStatus = 'logged';

    if (this.whatsappClient?.isConfigured()) {
      try {
        if (interactiveMode === 'purpose_screening') {
          sendResult = await this.whatsappClient.sendInteractiveButtons(
            to,
            text,
            PURPOSE_SCREENING_BUTTONS
          );
        } else if (interactiveMode === 'welcome_buttons') {
          sendResult = await this.whatsappClient.sendInteractiveButtons(
            to,
            text,
            QUICK_SERVICE_BUTTONS
          );
        } else if (interactiveMode === 'service_list') {
          sendResult = await this.whatsappClient.sendInteractiveList(to, {
            headerText: 'Our Services',
            bodyText: text,
            footerText: 'Select a service or type your question',
            buttonText: 'Explore Services',
            sections: SERVICE_LIST_SECTIONS
          });
        } else {
          sendResult = await this.whatsappClient.sendText(to, text);
        }
        deliveryStatus = 'sent';
      } catch (err) {
        logger.error({ err: err.message, to, interactiveMode }, 'WhatsApp Cloud API send failed');
        // Fallback to plain text if interactive payload rejected
        if (interactiveMode !== 'text') {
          try {
            sendResult = await this.whatsappClient.sendText(to, text);
            deliveryStatus = 'sent';
          } catch (fallbackErr) {
            logger.error({ err: fallbackErr.message, to }, 'WhatsApp plain text fallback failed');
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
      messageType: interactiveMode === 'text' ? 'text' : 'interactive',
      content: text,
      deliveryStatus
    });

    return { saved, deliveryStatus, waMessageId: sendResult.waMessageId };
  }

  /**
   * Main message processing pipeline for an incoming normalized WhatsApp message.
   */
  async processIncomingMessage(incoming) {
    const env = getEnv();

    // 1. Duplicate webhook message protection
    if (incoming.waMessageId) {
      const claimed = await this.db.claimWebhookMessageId(incoming.waMessageId);
      if (!claimed) {
        logger.info({ waMessageId: incoming.waMessageId }, 'Duplicate webhook message ignored');
        return { duplicate: true, replies: [] };
      }
    }

    // 2. Mark read (best effort)
    if (incoming.waMessageId && this.whatsappClient?.isConfigured()) {
      this.whatsappClient.markRead(incoming.waMessageId);
    }

    // 3. Upsert customer & retrieve isolated conversation
    const customer = await this.db.upsertCustomer({
      waId: incoming.waId || incoming.from,
      phone: incoming.from,
      name: incoming.senderName
    });
    let conversation = await this.db.getOrCreateConversation(customer.id);
    const previousLastMessageAt = conversation.last_message_at;
    let sendWelcome = this.shouldSendWelcome(conversation);

    // 4. Normalize media / audio / document enquiries
    let effectiveText = incoming.text || '';
    let transcript = null;

    if (incoming.type === 'audio' && incoming.media) {
      const tr = await this.mediaService.transcribeAudio(incoming.media);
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

    // 6. Respect global pause, or evaluate whether a manually paused conversation has settled
    const globalPaused = Boolean(await this.db.getSetting('global_automation_paused', false));
    if (globalPaused) {
      logger.info(
        { conversationId: conversation.id, globalPaused, convPaused: conversation.automation_paused },
        'Global automation paused; inbound message logged without auto-reply'
      );
      return { duplicate: false, paused: true, conversationId: conversation.id, replies: [] };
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

    // 7. Handle first-contact welcome & business vs. personal screening
    if (sendWelcome) {
      conversation =
        (await this.db.updateConversation(conversation.id, {
          welcome_sent_at: new Date().toISOString(),
          purpose_status: 'pending'
        })) || conversation;

      const welcomeOut = await this.dispatchOutbound({
        to: customer.phone,
        conversationId: conversation.id,
        text: WELCOME_MESSAGE,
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

    // 7b. Process reply to the business vs. "something else" screening question
    if (conversation.purpose_status === 'pending' || conversation.purpose_status === 'reprompted') {
      const classification = classifyPurposeReply(effectiveText, incoming.interactiveId);

      if (classification === 'personal') {
        const handover = await this.handoverService.triggerPersonalHandover({
          customer,
          conversation,
          reason: `Non-business / personal message for Eric: "${effectiveText.slice(0, 200)}"`
        });
        const out = await this.dispatchOutbound({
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
          to: customer.phone,
          conversationId: conversation.id,
          text: BUSINESS_CONFIRMED_MESSAGE,
          interactiveMode: 'welcome_buttons'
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
        // Unclear reply during screening: clarify once, then default to personal handover for Eric
        if (conversation.purpose_status === 'pending') {
          conversation =
            (await this.db.updateConversation(conversation.id, {
              purpose_status: 'reprompted'
            })) || conversation;
          const out = await this.dispatchOutbound({
            to: customer.phone,
            conversationId: conversation.id,
            text: PURPOSE_CLARIFICATION_MESSAGE,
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
          customer,
          conversation,
          reason: `Unconfirmed / non-business message routed to Eric: "${effectiveText.slice(0, 200)}"`
        });
        const out = await this.dispatchOutbound({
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
    if (incoming.type === 'audio' && !transcript) {
      const replyText =
        "Thanks for your voice note! I couldn't transcribe the audio automatically right now—could you type a quick summary of what you need, or let me know if you'd like the developer to listen and follow up?";
      const out = await this.dispatchOutbound({
        to: customer.phone,
        conversationId: conversation.id,
        text: replyText
      });
      replies.push(out.saved.content);
      return { duplicate: false, conversationId: conversation.id, replies };
    }

    if ((incoming.type === 'image' || incoming.type === 'document') && !incoming.text) {
      const kindLabel = incoming.type === 'document' ? 'document' : 'image';
      const replyText = `Thanks for sharing that ${kindLabel}! I've saved it to your enquiry for the developer to review. Could you briefly tell me what you'd like us to look at or build based on it?`;
      const out = await this.dispatchOutbound({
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
        customer,
        conversation,
        lead: existingLead,
        reason: `Customer requested human assistance: "${effectiveText.slice(0, 200)}"`
      });
      const out = await this.dispatchOutbound({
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

    // 10. Generate grounded AI response with full per-user memory & knowledge base
    try {
      const [recentMessages, knowledgeBase] = await Promise.all([
        this.db.getRecentMessages(conversation.id, env.aiMaxHistoryMessages),
        this.db.listKnowledgeBase({ activeOnly: true })
      ]);

      // Exclude the just-saved inbound message from history so it isn't duplicated
      const historyWithoutLatest = recentMessages.slice(0, -1);

      const aiResult = await this.aiService.generateResponse({
        userMessage: effectiveText,
        historyMessages: historyWithoutLatest,
        customer,
        lead: existingLead,
        conversation,
        knowledgeBase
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
        updatedLead = await this.db.upsertLead(conversation.id, customer.id, {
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
        });
      }

      // Update rolling conversation summary
      if (aiResult.conversation_summary) {
        conversation =
          (await this.db.updateConversation(conversation.id, {
            summary: aiResult.conversation_summary
          })) || conversation;
      }

      // If AI detected handover / customer confirmed developer contact, trigger verified handover
      if (aiResult.needs_handover || lu.developer_contact_approved === true) {
        const handoverReason = aiResult.handover_reason || 'Customer requested developer follow-up';
        const isPersonalSwitch = /\b(personal|non[- ]?business|something else)\b/i.test(handoverReason);
        const handover = isPersonalSwitch
          ? await this.handoverService.triggerPersonalHandover({
              customer: updatedCustomer,
              conversation,
              reason: handoverReason
            })
          : await this.handoverService.triggerHandover({
              customer: updatedCustomer,
              conversation,
              lead: updatedLead,
              reason: handoverReason
            });
        const out = await this.dispatchOutbound({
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

      // Send AI response (with interactive service list when customer explores services)
      const out = await this.dispatchOutbound({
        to: updatedCustomer.phone,
        conversationId: conversation.id,
        text: aiResult.reply || FALLBACK_ERROR_MESSAGE,
        interactiveMode: aiResult.show_service_list ? 'service_list' : 'text'
      });
      replies.push(out.saved.content);

      return {
        duplicate: false,
        conversationId: conversation.id,
        intent: aiResult.intent,
        provider: aiResult.provider,
        replies
      };
    } catch (err) {
      logger.error({ err: err.message, conversationId: conversation.id }, 'Message processing failed');
      const out = await this.dispatchOutbound({
        to: customer.phone,
        conversationId: conversation.id,
        text: FALLBACK_ERROR_MESSAGE
      });
      replies.push(out.saved.content);
      return { duplicate: false, conversationId: conversation.id, error: err.message, replies };
    }
  }

  /**
   * Records a manual outbound message sent directly by the WhatsApp owner (Eric) from their phone.
   * Only tracks contacts who already have a conversation so random personal contacts aren't added.
   * Pauses automation while Eric is actively chatting so the bot never interrupts mid-conversation.
   */
  async processOwnerMessage(ownerMsg) {
    if (!ownerMsg || !ownerMsg.to || !ownerMsg.text) {
      return { ignored: true, reason: 'empty_owner_message' };
    }

    if (ownerMsg.waMessageId) {
      const claimed = await this.db.claimWebhookMessageId(ownerMsg.waMessageId);
      if (!claimed) {
        return { duplicate: true, ignored: true };
      }
    }

    const customer = await this.db.getCustomerByWaId(ownerMsg.waId || ownerMsg.to);
    if (!customer) {
      return { ignored: true, reason: 'no_existing_customer' };
    }

    const conversation = await this.db.getOrCreateConversation(customer.id);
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
      { conversationId: conversation.id, customerPhone: customer.phone },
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

module.exports = { MessageProcessor, classifyPurposeReply };
