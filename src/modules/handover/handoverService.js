const { logger } = require('../../utils/logger');

const HANDOVER_PATTERNS = [
  /\b(speak|talk|chat|connect)\s+(to|with)\s+(the\s+)?(developer|human|person|engineer|owner|someone|agent|representative)\b/i,
  /\b(can i talk to a human|want a human|real human|real person|human representative)\b/i,
  /\b(personal assistance|call me|can someone call|phone call|discuss my project directly|speak directly)\b/i,
  /\b(svc_human|talk to developer|speak with developer)\b/i
];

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
   *  4. Builds an honest customer reply (never claims notification succeeded unless confirmed).
   */
  async triggerHandover({ customer, conversation, lead, reason }) {
    const cleanReason = reason || 'Customer requested direct assistance from the developer';

    const notificationResult = await this.notificationService.notifyDeveloper({
      customer,
      conversation,
      lead,
      reason: cleanReason
    });

    await this.db.createHandoverEvent({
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

    if (lead) {
      await this.db.upsertLead(conversation.id, customer.id, {
        status: 'handover_requested',
        developer_contact_approved: true
      });
    } else {
      await this.db.upsertLead(conversation.id, customer.id, {
        status: 'handover_requested',
        developer_contact_approved: true,
        summary: conversation.summary || cleanReason
      });
    }

    logger.info(
      {
        conversationId: conversation.id,
        confirmed: notificationResult.confirmed,
        channel: notificationResult.channel
      },
      'Processed human handover request'
    );

    const missingContactPrompt = !customer?.name
      ? ' If you like, feel free to share your name and best contact detail (or email) while you wait.'
      : '';

    let customerReply;
    if (notificationResult.confirmed) {
      customerReply =
        `Of course! I've notified the developer and shared your conversation history so you won't need to repeat yourself. A human representative will follow up with you shortly.${missingContactPrompt}`;
    } else {
      // Honest reporting: never falsely claim a live notification was delivered
      customerReply =
        `Of course! I've flagged your conversation for direct follow-up by the developer and preserved your full message history. Automated replies are paused while your request sits in the developer's review queue (instant alert delivery isn't currently connected, so they'll respond as soon as they check the queue).${missingContactPrompt}`;
    }

    return {
      customerReply,
      notificationConfirmed: notificationResult.confirmed,
      channel: notificationResult.channel,
      error: notificationResult.error
    };
  }
}

module.exports = {
  HandoverService,
  isExplicitHandoverRequest
};
