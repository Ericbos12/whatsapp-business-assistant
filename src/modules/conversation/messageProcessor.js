const {
  WELCOME_MESSAGE,
  FALLBACK_ERROR_MESSAGE,
  QUICK_SERVICE_BUTTONS,
  SERVICE_LIST_SECTIONS
} = require('../../config/constants');
const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');
const { isExplicitHandoverRequest } = require('../handover/handoverService');

function isPureGreeting(text) {
  return /^(hi|hello|hey|good morning|good afternoon|good evening|greetings|start|yo|hola)[!.?\s]*$/i.test(
    String(text || '').trim()
  );
}

class MessageProcessor {
  constructor({ db, aiService, handoverService, whatsappClient, mediaService }) {
    this.db = db;
    this.aiService = aiService;
    this.handoverService = handoverService;
    this.whatsappClient = whatsappClient;
    this.mediaService = mediaService;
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
        if (interactiveMode === 'welcome_buttons') {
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
    const sendWelcome = this.shouldSendWelcome(conversation);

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

    // 6. Respect global or per-conversation automation pause (manual takeover)
    const globalPaused = Boolean(await this.db.getSetting('global_automation_paused', false));
    if (globalPaused || conversation.automation_paused) {
      logger.info(
        { conversationId: conversation.id, globalPaused, convPaused: conversation.automation_paused },
        'Automation paused; inbound message logged without auto-reply'
      );
      return { duplicate: false, paused: true, conversationId: conversation.id, replies: [] };
    }

    const replies = [];

    // 7. Handle first-contact welcome (exact Section 3 copy)
    if (sendWelcome) {
      await this.db.updateConversation(conversation.id, {
        welcome_sent_at: new Date().toISOString()
      });

      const welcomeOut = await this.dispatchOutbound({
        to: customer.phone,
        conversationId: conversation.id,
        text: WELCOME_MESSAGE,
        interactiveMode: 'welcome_buttons'
      });
      replies.push(welcomeOut.saved.content);

      // If the user's opening message was just a simple greeting ("Hi"), stop after welcome
      if (isPureGreeting(effectiveText)) {
        return { duplicate: false, conversationId: conversation.id, replies };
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
        const handover = await this.handoverService.triggerHandover({
          customer: updatedCustomer,
          conversation,
          lead: updatedLead,
          reason: aiResult.handover_reason || 'Customer requested developer follow-up'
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

module.exports = { MessageProcessor };
