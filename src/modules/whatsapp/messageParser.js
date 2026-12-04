const { normalizePhone, cleanText } = require('../../utils/sanitize');

/**
 * Parses an official Meta WhatsApp Business Platform Cloud API webhook payload
 * into normalized incoming messages and delivery status updates.
 */
function parseWebhookPayload(payload) {
  const messages = [];
  const statuses = [];

  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value;
      if (!value) continue;

      const phoneNumberId = cleanText(value.metadata?.phone_number_id || '', 120) || null;
      const displayPhoneNumber = normalizePhone(value.metadata?.display_phone_number || '') || null;

      // Build lookup map of WhatsApp contact profile names
      const contactsByWaId = {};
      for (const c of value.contacts || []) {
        if (c?.wa_id) {
          contactsByWaId[normalizePhone(c.wa_id)] = cleanText(c.profile?.name || '', 120);
        }
      }

      // 1. Parse delivery/read/failed statuses
      for (const st of value.statuses || []) {
        if (!st?.id) continue;
        statuses.push({
          waMessageId: st.id,
          recipientId: normalizePhone(st.recipient_id || ''),
          status: cleanText(st.status || '', 40),
          timestamp: st.timestamp || null,
          phoneNumberId,
          displayPhoneNumber,
          errors: Array.isArray(st.errors) ? st.errors : []
        });
      }

      // 2. Parse incoming user messages
      for (const msg of value.messages || []) {
        if (!msg?.from) continue;
        const from = normalizePhone(msg.from);
        const senderName = contactsByWaId[from] || '';
        const base = {
          waMessageId: msg.id || null,
          from,
          waId: from,
          senderName,
          phoneNumberId,
          displayPhoneNumber,
          timestamp: msg.timestamp || null,
          type: msg.type || 'unknown',
          text: '',
          interactiveId: null,
          media: null,
          sharedContacts: null,
          raw: msg
        };

        switch (msg.type) {
          case 'text':
            base.text = cleanText(msg.text?.body || '', 4000);
            break;

          case 'interactive': {
            const btn = msg.interactive?.button_reply;
            const list = msg.interactive?.list_reply;
            if (btn) {
              base.interactiveId = cleanText(btn.id || '', 120);
              base.text = cleanText(btn.title || btn.id || '', 500);
            } else if (list) {
              base.interactiveId = cleanText(list.id || '', 120);
              base.text = cleanText(
                list.description ? `${list.title} (${list.description})` : list.title || list.id || '',
                500
              );
            }
            break;
          }

          case 'button':
            base.text = cleanText(msg.button?.text || msg.button?.payload || '', 500);
            break;

          case 'image':
            base.text = cleanText(msg.image?.caption || '', 2000);
            base.media = {
              kind: 'image',
              id: msg.image?.id || null,
              mimeType: msg.image?.mime_type || 'image/jpeg',
              caption: cleanText(msg.image?.caption || '', 2000)
            };
            break;

          case 'document':
            base.text = cleanText(msg.document?.caption || '', 2000);
            base.media = {
              kind: 'document',
              id: msg.document?.id || null,
              mimeType: msg.document?.mime_type || 'application/octet-stream',
              filename: cleanText(msg.document?.filename || 'document', 240),
              caption: cleanText(msg.document?.caption || '', 2000)
            };
            break;

          case 'audio':
            base.media = {
              kind: 'audio',
              id: msg.audio?.id || null,
              mimeType: msg.audio?.mime_type || 'audio/ogg',
              voice: Boolean(msg.audio?.voice)
            };
            break;

          case 'contacts':
            base.sharedContacts = Array.isArray(msg.contacts) ? msg.contacts : [];
            base.text = base.sharedContacts
              .map((c) => {
                const name = c?.name?.formatted_name || 'Contact';
                const phone = c?.phones?.[0]?.phone || '';
                const email = c?.emails?.[0]?.email || '';
                return [name, phone, email].filter(Boolean).join(' - ');
              })
              .join('; ');
            break;

          default:
            base.text = '';
            break;
        }

        messages.push(base);
      }
    }
  }

  return { messages, statuses };
}

module.exports = { parseWebhookPayload };
