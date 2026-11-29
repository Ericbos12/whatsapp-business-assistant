const axios = require('axios');
const { getEnv } = require('../../config/env');
const { normalizePhone, cleanText } = require('../../utils/sanitize');
const { logger } = require('../../utils/logger');

class WhatsAppClient {
  constructor({ httpClient = axios } = {}) {
    this.http = httpClient;
  }

  isConfigured() {
    const env = getEnv();
    return Boolean(env.whatsappAccessToken && env.whatsappPhoneNumberId);
  }

  getMessagesUrl() {
    const env = getEnv();
    return `https://graph.facebook.com/${env.whatsappApiVersion}/${env.whatsappPhoneNumberId}/messages`;
  }

  getHeaders() {
    const env = getEnv();
    return {
      Authorization: `Bearer ${env.whatsappAccessToken}`,
      'Content-Type': 'application/json'
    };
  }

  async postMessage(payload) {
    if (!this.isConfigured()) {
      throw new Error(
        'WhatsApp Cloud API is not configured (missing WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID)'
      );
    }

    const res = await this.http.post(this.getMessagesUrl(), payload, {
      headers: this.getHeaders(),
      timeout: 15000
    });

    return {
      waMessageId: res.data?.messages?.[0]?.id || null,
      raw: res.data
    };
  }

  async sendText(toPhone, body) {
    const to = normalizePhone(toPhone);
    return this.postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: {
        preview_url: false,
        body: cleanText(body, 4096)
      }
    });
  }

  /**
   * Sends up to 3 WhatsApp interactive quick-reply buttons.
   */
  async sendInteractiveButtons(toPhone, bodyText, buttons = []) {
    const to = normalizePhone(toPhone);
    const safeButtons = buttons.slice(0, 3).map((b, idx) => ({
      type: 'reply',
      reply: {
        id: cleanText(b.id || `btn_${idx + 1}`, 256),
        title: cleanText(b.title || `Option ${idx + 1}`, 20)
      }
    }));

    if (safeButtons.length === 0) {
      return this.sendText(to, bodyText);
    }

    return this.postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: cleanText(bodyText, 1024) },
        action: { buttons: safeButtons }
      }
    });
  }

  /**
   * Sends a WhatsApp interactive list message (up to 10 rows across sections).
   */
  async sendInteractiveList(toPhone, { headerText = '', bodyText, footerText = '', buttonText = 'View Services', sections = [] }) {
    const to = normalizePhone(toPhone);
    const interactive = {
      type: 'list',
      body: { text: cleanText(bodyText, 1024) },
      action: {
        button: cleanText(buttonText, 20),
        sections: sections.map((sec) => ({
          title: cleanText(sec.title || 'Options', 24),
          rows: (sec.rows || []).slice(0, 10).map((row, idx) => ({
            id: cleanText(row.id || `row_${idx + 1}`, 200),
            title: cleanText(row.title || 'Option', 24),
            description: cleanText(row.description || '', 72)
          }))
        }))
      }
    };

    if (headerText) {
      interactive.header = { type: 'text', text: cleanText(headerText, 60) };
    }
    if (footerText) {
      interactive.footer = { text: cleanText(footerText, 60) };
    }

    return this.postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive
    });
  }

  async markRead(waMessageId) {
    if (!this.isConfigured() || !waMessageId) return;
    try {
      await this.http.post(
        this.getMessagesUrl(),
        {
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: waMessageId
        },
        {
          headers: this.getHeaders(),
          timeout: 10000
        }
      );
    } catch (err) {
      logger.debug({ err: err.message, waMessageId }, 'Failed to mark WhatsApp message read');
    }
  }

  async getMediaMetadata(mediaId) {
    const env = getEnv();
    if (!env.whatsappAccessToken || !mediaId) {
      throw new Error('Cannot fetch media metadata without WHATSAPP_ACCESS_TOKEN and mediaId');
    }
    const res = await this.http.get(
      `https://graph.facebook.com/${env.whatsappApiVersion}/${mediaId}`,
      {
        headers: { Authorization: `Bearer ${env.whatsappAccessToken}` },
        timeout: 15000
      }
    );
    return res.data;
  }

  async downloadMediaBuffer(mediaUrl) {
    const env = getEnv();
    const res = await this.http.get(mediaUrl, {
      headers: { Authorization: `Bearer ${env.whatsappAccessToken}` },
      responseType: 'arraybuffer',
      timeout: 25000
    });
    return Buffer.from(res.data);
  }
}

module.exports = { WhatsAppClient };
