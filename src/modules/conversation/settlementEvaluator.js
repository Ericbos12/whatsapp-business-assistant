const { getEnv } = require('../../config/env');
const { classifyJsonWithGemini } = require('../ai/geminiProvider');
const { logger } = require('../../utils/logger');

const STRONG_CLOSING_RX =
  /^(thanks|thank you|thank you so much|thanks a lot|thanks\s+eric|thank you\s+eric|thx|tysm|appreciate it|much appreciated|god bless( you)?|bless you|bye|goodbye|bye\s+eric|take care|good\s*night|have a (great|nice|good) (day|evening|weekend)|alright\s+thanks?|ok(ay)?\s+thanks?|all\s+sorted|everything\s+is\s+(sorted|settled|good|done|working)|we'?re\s+(good|done|all set|settled)|all\s+set|all\s+good|sorted|settled|🙏+|👍+|👌+|❤️+|💯+)[!.?\s😊🙏👍👌❤️💯]*$/i;

const SOFT_ACK_RX =
  /^(ok|okay|alright|cool|noted|got it|seen|sure|fine|great|awesome|perfect|nice|cheers)[!.?\s😊👍👌]*$/i;

const OWNER_CLOSING_RX =
  /\b(you'?re welcome|your welcome|no problem|no worries|my pleasure|anytime|all sorted|everything is (sorted|settled|set|ready|done|working)|all set|all done|we'?re (done|good|all set|sorted)|glad (it'?s|everything|we could|to help)|happy to help|take care|goodbye|\bbye\b|good\s*night|have a (great|nice|good) (day|evening|weekend)|let me know anytime|reach out anytime|feel free to reach out|thanks for (reaching out|doing business|working with)|thank you for your business)\b/i;

const CUSTOMER_SETTLEMENT_PHRASE_RX =
  /\b(everything is (sorted|settled|fine|working|good|done)|all sorted|all settled|we'?re (done|settled|all set)|received it.*thank|thank you.*(sorted|settled|done|help)|thanks.*(sorted|settled|done|eric|bro))\b/i;

const FRESH_OPENER_RX =
  /^(hi|hello|hey|good morning|good afternoon|good evening|greetings|yo|hola)[!.?\s👋😊]*$/i;

function isStrongClosingCourtesy(text) {
  return STRONG_CLOSING_RX.test(String(text || '').trim());
}

function isSoftAcknowledgement(text) {
  return SOFT_ACK_RX.test(String(text || '').trim());
}

function isOwnerClosingMessage(text) {
  const s = String(text || '').trim();
  if (!s || s.endsWith('?')) return false;
  return OWNER_CLOSING_RX.test(s);
}

function isFreshConversationOpener(text) {
  const s = String(text || '').trim();
  if (FRESH_OPENER_RX.test(s)) return true;
  return /\b(new project|another project|another website|another chatbot|i need a (website|chatbot|bot|software|system)|how much|can you build)\b/i.test(
    s
  );
}

function formatTranscriptForClassifier(recentMessages = [], incomingText = '', minutesSincePrev = 0) {
  const lines = [];
  for (const m of (recentMessages || []).slice(-12)) {
    let speaker = 'CUSTOMER';
    if (m.sender_type === 'human_admin') speaker = 'OWNER (Eric)';
    else if (m.sender_type === 'assistant') speaker = 'ASSISTANT';
    else if (m.sender_type === 'system') speaker = 'SYSTEM';
    lines.push(`${speaker}: ${String(m.content || '').trim()}`);
  }
  lines.push(`--- [${Math.round(minutesSincePrev)} minutes later] ---`);
  lines.push(`NEW INCOMING CUSTOMER MESSAGE: ${String(incomingText || '').trim()}`);
  return lines.join('\n');
}

const SETTLEMENT_SYSTEM_PROMPT = `You evaluate paused WhatsApp conversations between a business owner named Eric (OWNER) and a contact (CUSTOMER) to decide if their manual discussion has been completely finished and settled so Eric's virtual assistant can automatically resume.

RULES (BE CONSERVATIVE — NEVER INTERRUPT AN ACTIVE CONVERSATION):
1. "settled": true ONLY if the conversation clearly shows that Eric and the customer have finished what they were discussing and everything has been resolved/settled (for example: Eric confirmed it is done/sorted/delivered, exchanged thanks/welcome/goodbye, or enough time passed after a completed discussion).
2. If Eric has NOT replied yet and the customer is still waiting or adding details (like sharing an email, asking a question, or saying "call me"), "settled" MUST be false.
3. If Eric asked a question or promised to check/send something and hasn't finished yet, "settled" MUST be false.
4. Classify "incoming_type" for the NEW INCOMING CUSTOMER MESSAGE:
   - "closing_courtesy": The customer is simply wrapping up the finished discussion (e.g., "Thanks", "Thank you Eric", "Alright bye", "Okay noted", "👍", "God bless"). The bot should silently auto-resume for future chats WITHOUT replying right now.
   - "new_conversation": The previous matter was ALREADY finished/settled, and the customer is now starting a fresh conversation (e.g., saying "Hi", "Hello", "Good morning", or bringing up a brand-new topic/request later). The bot should auto-resume AND reply immediately.
   - "continuation": The customer is continuing, clarifying, or following up on the ongoing discussion with Eric. Keep paused.

Return ONLY valid JSON:
{
  "settled": true or false,
  "incoming_type": "closing_courtesy" | "new_conversation" | "continuation",
  "reason": "1 short sentence explaining your decision"
}`;

function evaluateWithRules({ recentMessages = [], incomingText = '', minutesSincePrev = 0, inactivityHours = 12 }) {
  const text = String(incomingText || '').trim();
  const hoursSincePrev = minutesSincePrev / 60;

  // 1. Long inactivity safety net (e.g., 12+ hours of silence -> new day / settled)
  if (hoursSincePrev >= inactivityHours) {
    if (isStrongClosingCourtesy(text)) {
      return {
        decision: 'settle_silently',
        reason: `Paused chat inactive for ${hoursSincePrev.toFixed(1)}h and customer sent closing courtesy`,
        source: 'rules:inactivity'
      };
    }
    return {
      decision: 'resume_and_reply',
      reason: `Paused chat inactive for ${hoursSincePrev.toFixed(1)}h (>= ${inactivityHours}h auto-resume threshold)`,
      source: 'rules:inactivity'
    };
  }

  // Find messages since the last assistant handover/pause (focus on the active manual exchange)
  const ownerMessages = recentMessages.filter((m) => m.sender_type === 'human_admin');
  const lastOwnerMsg = ownerMessages.length > 0 ? ownerMessages[ownerMessages.length - 1] : null;
  const lastMsg = recentMessages.length > 0 ? recentMessages[recentMessages.length - 1] : null;
  const ownerSentClosing = lastOwnerMsg ? isOwnerClosingMessage(lastOwnerMsg.content) : false;
  const ownerAskedQuestion = lastOwnerMsg ? String(lastOwnerMsg.content || '').trim().endsWith('?') : false;

  // 2. Customer explicitly confirms everything is settled / thanks & goodbye
  if (CUSTOMER_SETTLEMENT_PHRASE_RX.test(text)) {
    return {
      decision: 'settle_silently',
      reason: 'Customer explicitly confirmed discussion is sorted/settled',
      source: 'rules:customer_settlement'
    };
  }

  // 3. Owner already wrapped up with a closing message
  if (ownerSentClosing) {
    if (isStrongClosingCourtesy(text) || isSoftAcknowledgement(text)) {
      return {
        decision: 'settle_silently',
        reason: 'Owner closed the discussion and customer replied with a closing courtesy',
        source: 'rules:owner_closed_courtesy'
      };
    }
    if (isFreshConversationOpener(text)) {
      return {
        decision: 'resume_and_reply',
        reason: 'Previous discussion was settled by owner; customer started a fresh conversation',
        source: 'rules:owner_closed_new_opener'
      };
    }
  }

  // 4. Owner replied (not asking a question) and customer replies with a strong thank-you / bye
  if (lastOwnerMsg && !ownerAskedQuestion && isStrongClosingCourtesy(text)) {
    return {
      decision: 'settle_silently',
      reason: 'Customer sent strong closing/thank-you after owner response',
      source: 'rules:post_owner_thanks'
    };
  }

  // 5. Last message before this one was already a customer closing remark after owner replied,
  //    and now customer sends a fresh greeting/opener
  if (
    lastOwnerMsg &&
    lastMsg &&
    lastMsg.sender_type === 'customer' &&
    isStrongClosingCourtesy(lastMsg.content) &&
    isFreshConversationOpener(text)
  ) {
    return {
      decision: 'resume_and_reply',
      reason: 'Previous chat ended with customer closing courtesy; starting fresh conversation',
      source: 'rules:post_closing_new_opener'
    };
  }

  return {
    decision: 'keep_paused',
    reason: 'Conversation appears ongoing or still awaiting owner follow-up',
    source: 'rules:keep_paused'
  };
}

/**
 * Evaluates whether a paused conversation between Eric (owner) and a customer has been
 * finished and settled, deciding whether to keep paused, auto-resume silently (on "thanks/bye"),
 * or auto-resume and reply immediately (on a new conversation).
 */
async function evaluatePausedConversation({
  recentMessages = [],
  incomingText = '',
  previousLastMessageAt = null,
  inactivityHours = null,
  aiClassifier = null
} = {}) {
  const env = getEnv();
  const resolvedInactivityHours =
    inactivityHours !== null && inactivityHours !== undefined
      ? inactivityHours
      : env.autoResumeInactivityHours;

  const prevTs = previousLastMessageAt
    ? new Date(previousLastMessageAt).getTime()
    : recentMessages.length > 0
      ? new Date(recentMessages[recentMessages.length - 1].created_at).getTime()
      : Date.now();
  const minutesSincePrev = Number.isFinite(prevTs) ? Math.max(0, (Date.now() - prevTs) / 60000) : 0;
  const hoursSincePrev = minutesSincePrev / 60;

  // Fast path: inactivity threshold exceeded
  if (hoursSincePrev >= resolvedInactivityHours) {
    return evaluateWithRules({
      recentMessages,
      incomingText,
      minutesSincePrev,
      inactivityHours: resolvedInactivityHours
    });
  }

  const hasOwnerReply = recentMessages.some((m) => m.sender_type === 'human_admin');
  const hasSettlementSignal =
    hasOwnerReply ||
    CUSTOMER_SETTLEMENT_PHRASE_RX.test(String(incomingText || '')) ||
    isStrongClosingCourtesy(incomingText) ||
    minutesSincePrev >= 60;

  // Use AI semantic settlement check when configured and relevant signals exist
  const canUseGemini =
    typeof aiClassifier === 'function' ||
    (env.aiProvider === 'gemini' && Boolean(env.geminiApiKey));

  if (hasSettlementSignal && canUseGemini) {
    try {
      const userPrompt = formatTranscriptForClassifier(recentMessages, incomingText, minutesSincePrev);
      const parsed =
        typeof aiClassifier === 'function'
          ? await aiClassifier({ systemPrompt: SETTLEMENT_SYSTEM_PROMPT, userPrompt })
          : await classifyJsonWithGemini({ systemPrompt: SETTLEMENT_SYSTEM_PROMPT, userPrompt });

      if (parsed && typeof parsed.settled === 'boolean') {
        const reason = String(parsed.reason || 'AI settlement evaluation');
        const source = parsed.provider ? `ai:${parsed.provider}` : 'ai';

        if (parsed.settled === true && parsed.incoming_type === 'closing_courtesy') {
          return { decision: 'settle_silently', reason, source };
        }
        if (parsed.settled === true && parsed.incoming_type === 'new_conversation') {
          return { decision: 'resume_and_reply', reason, source };
        }
        return { decision: 'keep_paused', reason, source };
      }
    } catch (err) {
      logger.warn(
        { err: err.message },
        'AI settlement evaluator failed; falling back to rule-based settlement check'
      );
    }
  }

  return evaluateWithRules({
    recentMessages,
    incomingText,
    minutesSincePrev,
    inactivityHours: resolvedInactivityHours
  });
}

module.exports = {
  evaluatePausedConversation,
  evaluateWithRules,
  isStrongClosingCourtesy,
  isSoftAcknowledgement,
  isOwnerClosingMessage,
  isFreshConversationOpener
};
