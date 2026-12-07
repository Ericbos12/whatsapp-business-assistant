const axios = require('axios');
const { getEnv } = require('../../config/env');
const { normalizePhone, cleanText, sanitizeImageUrl } = require('../../utils/sanitize');
const { logger } = require('../../utils/logger');

class WhatsAppClient {
  constructor({ httpClient = axios, phoneNumberId = null, accessToken = null, apiVersion = null } = {}) {
    this.http = httpClient;
    this.phoneNumberIdOverride = phoneNumberId ? String(phoneNumberId).trim() : null;
    this.accessTokenOverride = accessToken ? String(accessToken).trim() : null;
    this.apiVersionOverride = apiVersion ? String(apiVersion).trim() : null;
  }

  getCredentials() {
    const env = getEnv();
    return {
      phoneNumberId: this.phoneNumberIdOverride || env.whatsappPhoneNumberId,
      accessToken: this.accessTokenOverride || env.whatsappAccessToken,
      apiVersion: this.apiVersionOverride || env.whatsappApiVersion || 'v21.0'
    };
  }

  isConfigured() {
    const { phoneNumberId, accessToken } = this.getCredentials();
    return Boolean(accessToken && phoneNumberId);
  }

  getConnectionStatus() {
    const { phoneNumberId } = this.getCredentials();
    const configured = this.isConfigured();
    return {
      provider: 'cloud_api',
      connected: configured,
      state: configured ? 'open' : 'disconnected',
      phoneNumberId: phoneNumberId || null
    };
  }

  getMessagesUrl() {
    const { apiVersion, phoneNumberId } = this.getCredentials();
    return `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
  }

  getHeaders() {
    const { accessToken } = this.getCredentials();
    return {
      Authorization: `Bearer ${accessToken}`,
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

  async sendImage(toPhone, imageUrl, caption = '') {
    const safeUrl = sanitizeImageUrl(imageUrl);
    if (!safeUrl) {
      throw new Error('Invalid or unsafe image URL (only public https:// URLs are allowed)');
    }
    const to = normalizePhone(toPhone);
    const cleanCaption = cleanText(caption, 1024);
    return this.postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'image',
      image: {
        link: safeUrl,
        ...(cleanCaption ? { caption: cleanCaption } : {})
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

  /**
   * Sends an official Meta Cloud API Call-To-Action URL button (ideal for Paystack Checkout Links).
   */
  async sendInteractiveCtaUrl(
    toPhone,
    { headerText = '', bodyText, footerText = '', buttonText = 'Pay Now', url }
  ) {
    const to = normalizePhone(toPhone);
    const cleanUrl = String(url || '').trim();
    if (!cleanUrl) {
      return this.sendText(to, bodyText);
    }

    const interactive = {
      type: 'cta_url',
      body: { text: cleanText(bodyText, 1024) },
      action: {
        name: 'cta_url',
        parameters: {
          display_text: cleanText(buttonText, 20) || 'Pay Now',
          url: cleanUrl
        }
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
    const { accessToken, apiVersion } = this.getCredentials();
    if (!accessToken || !mediaId) {
      throw new Error('Cannot fetch media metadata without WHATSAPP_ACCESS_TOKEN and mediaId');
    }
    const res = await this.http.get(`https://graph.facebook.com/${apiVersion}/${mediaId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15000
    });
    return res.data;
  }

  async downloadMediaBuffer(mediaUrl) {
    const { accessToken } = this.getCredentials();
    const res = await this.http.get(mediaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      responseType: 'arraybuffer',
      timeout: 25000
    });
    return Buffer.from(res.data);
  }
}

module.exports = { WhatsAppClient };
