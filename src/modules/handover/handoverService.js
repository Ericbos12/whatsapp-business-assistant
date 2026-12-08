const { logger } = require('../../utils/logger');
const { PERSONAL_HANDOVER_MESSAGE, isCustomBusinessTenant } = require('../../config/constants');

const HANDOVER_PATTERNS = [
  /\b(speak|talk|chat|connect)\s+(to|with)\s+(the\s+)?(developer|human|person|engineer|owner|someone|agent|representative)\b/i,
  /\b(can i talk to (a human|someone)|want a human|real human|real person|human representative)\b/i,
  /\b(personal assistance|call me|can (you|someone) call|phone call|discuss my project directly|speak directly)\b/i,
  /\b(i want to start my project|ready to start my project|custom quotation|need a custom quote)\b/i,
  /\b(how do i make payment|how do i pay|how to pay|payment details|payment instructions|momo number|mobile money number|bank details|where do i pay|send.*payment)\b/i,
  /\b(svc_human|talk to developer|speak with developer)\b/i
];

const PAYMENT_PATTERN = /\b(how do i make payment|how do i pay|how to pay|payment details|payment instructions|momo number|mobile money|bank details|where do i pay)\b/i;

function isExplicitHandoverRequest(text, interactiveId = null) {
  if (interactiveId === 'svc_human') return true;
  const s = String(text || '').trim();
  if (!s) return false;
  return HANDOVER_PATTERNS.some((rx) => rx.test(s));
}

class HandoverService {
  constructor({ db, notificationService }) {
    this.db = db;
    this.notificationService = notificationService;
  }

  /**
   * Executes human handover:
   *  1. Marks conversation as needs_human + pauses automated replies.
   *  2. Attempts verified developer notification via NotificationService.
   *  3. Records audit log in handover_events.
   *  4. Builds an honest customer reply (never claims notification succeeded unless confirmed,
   *     and never invents payment details).
   */
  async triggerHandover({ customer, conversation, lead, reason, tenant = null, whatsappClient = null }) {
    const tenantId = tenant?.id || conversation?.tenant_id || 'default';
    const isCustomTenant = isCustomBusinessTenant(tenant);
    const ownerLabel = isCustomTenant ? (tenant.owner_name || tenant.name || 'our team') : 'the developer';
    const cleanReason = reason || `Customer requested direct assistance from ${ownerLabel}`;
    const isPaymentQuery = PAYMENT_PATTERN.test(cleanReason);

    const notificationResult = await this.notificationService.notifyDeveloper({
      customer,
      conversation,
      lead,
      reason: cleanReason,
      tenant,
      whatsappClient
    });

    await this.db.createHandoverEvent({
      tenantId,
      conversationId: conversation.id,
      customerId: customer.id,
      reason: cleanReason,
      notificationChannel: notificationResult.channel,
      notificationConfirmed: notificationResult.confirmed,
      notificationError: notificationResult.error
    });

    await this.db.updateConversation(conversation.id, {
      status: 'needs_human',
      automation_paused: true,
      handover_requested: true,
      handover_reason: cleanReason,
      handover_notified: notificationResult.confirmed,
      handover_notified_at: notificationResult.confirmed ? new Date().toISOString() : null
    });

    await this.db.upsertLead(
      conversation.id,
      customer.id,
      {
        status: 'handover_requested',
        developer_contact_approved: true,
        summary: lead?.summary || conversation.summary || cleanReason
      },
      tenantId
    );

    logger.info(
      {
        tenantId,
        conversationId: conversation.id,
        confirmed: notificationResult.confirmed,
        channel: notificationResult.channel
      },
      'Processed human handover request'
    );

    const missingContactPrompt = !customer?.name
      ? ' If you like, feel free to share your name and best contact detail (or email) while you wait.'
      : '';

    const paymentNote = isPaymentQuery
      ? ` For your security, ${ownerLabel} will share the official payment instructions directly—no payment is required until your requirements are confirmed.`
      : '';

    let customerReply;
    if (notificationResult.confirmed) {
      customerReply =
        `Of course! I've notified ${ownerLabel} and shared your conversation history so you won't need to repeat yourself. A human representative will follow up with you shortly.${paymentNote}${missingContactPrompt}`;
    } else {
      customerReply =
        `Of course! I've flagged your conversation for direct follow-up by ${ownerLabel} and preserved your full message history. Automated replies are paused while your request sits in the review queue (instant alert delivery isn't currently connected, so they'll respond as soon as they check the queue).${paymentNote}${missingContactPrompt}`;
    }

    return {
      customerReply,
      notificationConfirmed: notificationResult.confirmed,
      channel: notificationResult.channel,
      error: notificationResult.error
    };
  }

  /**
   * Handles non-business / "something else" enquiries:
   *  1. Marks conversation as personal + needs_human + pauses automated replies
   *     so personal contacts aren't interrupted by business AI replies.
   *  2. Notifies owner (best effort) and logs a handover event without creating a business lead.
   *  3. Replies warmly that owner will reach out shortly.
   */
  async triggerPersonalHandover({ customer, conversation, reason, tenant = null, whatsappClient = null }) {
    const tenantId = tenant?.id || conversation?.tenant_id || 'default';
    const isCustomTenant = isCustomBusinessTenant(tenant);
    const ownerName = isCustomTenant ? (tenant.owner_name || tenant.name || 'the owner') : 'Eric';
    const cleanReason =
      reason || `Non-business / personal message — sender asked to reach ${ownerName} directly`;

    const notificationResult = await this.notificationService.notifyDeveloper({
      customer,
      conversation,
      lead: null,
      reason: cleanReason,
      tenant,
      whatsappClient
    });

    await this.db.createHandoverEvent({
      tenantId,
      conversationId: conversation.id,
      customerId: customer.id,
      reason: cleanReason,
      notificationChannel: notificationResult.channel,
      notificationConfirmed: notificationResult.confirmed,
      notificationError: notificationResult.error
    });

    await this.db.updateConversation(conversation.id, {
      status: 'needs_human',
      purpose_status: 'personal',
      automation_paused: true,
      handover_requested: true,
      handover_reason: cleanReason,
      handover_notified: notificationResult.confirmed,
      handover_notified_at: notificationResult.confirmed ? new Date().toISOString() : null
    });

    logger.info(
      {
        tenantId,
        conversationId: conversation.id,
        confirmed: notificationResult.confirmed,
        channel: notificationResult.channel
      },
      `Processed non-business personal handover to ${ownerName}`
    );

    const customerReply = isCustomTenant
      ? `No problem at all! Thank you for letting me know. ${ownerName} will reach out to you shortly. 😊`
      : PERSONAL_HANDOVER_MESSAGE;

    return {
      customerReply,
      notificationConfirmed: notificationResult.confirmed,
      channel: notificationResult.channel,
      error: notificationResult.error,
      personal: true
    };
  }
}

module.exports = {
  HandoverService,
  isExplicitHandoverRequest
};
