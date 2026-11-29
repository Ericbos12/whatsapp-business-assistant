const axios = require('axios');
const nodemailer = require('nodemailer');
const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');

/**
 * Dispatches verified notifications to the developer when a customer requests human
 * assistance or approves developer follow-up.
 * Returns { confirmed, channel, error } so the assistant NEVER makes false handover claims.
 */
class NotificationService {
  constructor({ whatsappClient = null, httpClient = axios, mailTransporter = null } = {}) {
    this.whatsappClient = whatsappClient;
    this.http = httpClient;
    this.mailTransporter = mailTransporter;
  }

  formatDeveloperAlert({ customer, conversation, lead, reason }) {
    const lines = [
      '🔔 Human Handover / Client Follow-Up Request',
      `Client: ${customer?.name || 'Unknown'} (${customer?.phone || customer?.wa_id || 'N/A'})`,
      customer?.email ? `Email: ${customer.email}` : null,
      `Reason: ${reason || 'Customer requested to speak with the developer'}`,
      lead?.service_category ? `Service: ${lead.service_category}` : null,
      lead?.project_type ? `Project: ${lead.project_type}` : null,
      lead?.timeline ? `Timeline: ${lead.timeline}` : null,
      lead?.budget ? `Budget: ${lead.budget}` : null,
      conversation?.summary || lead?.summary
        ? `Summary: ${lead?.summary || conversation?.summary}`
        : null,
      `Conversation ID: ${conversation?.id || 'N/A'}`
    ];
    return lines.filter(Boolean).join('\n');
  }

  async notifyDeveloper({ customer, conversation, lead, reason }) {
    const env = getEnv();
    const message = this.formatDeveloperAlert({ customer, conversation, lead, reason });
    const errors = [];

    // Channel 1: Official WhatsApp Cloud API message to developer's WhatsApp number
    if (env.developerWhatsappNumber && this.whatsappClient?.isConfigured()) {
      try {
        await this.whatsappClient.sendText(env.developerWhatsappNumber, message);
        return { confirmed: true, channel: 'whatsapp', error: null };
      } catch (err) {
        logger.error({ err: err.message }, 'WhatsApp developer notification failed');
        errors.push(`whatsapp: ${err.message}`);
      }
    }

    // Channel 2: Custom Webhook (Slack / Discord / Zapier / Make / custom endpoint)
    if (env.notificationWebhookUrl) {
      try {
        await this.http.post(
          env.notificationWebhookUrl,
          {
            event: 'human_handover',
            text: message,
            customer: {
              id: customer?.id,
              name: customer?.name,
              phone: customer?.phone,
              email: customer?.email
            },
            conversationId: conversation?.id,
            lead: lead || null,
            reason
          },
          { timeout: 10000 }
        );
        return { confirmed: true, channel: 'webhook', error: null };
      } catch (err) {
        logger.error({ err: err.message }, 'Webhook developer notification failed');
        errors.push(`webhook: ${err.message}`);
      }
    }

    // Channel 3: SMTP Email
    if (env.smtpHost && env.smtpTo) {
      try {
        const transporter =
          this.mailTransporter ||
          nodemailer.createTransport({
            host: env.smtpHost,
            port: env.smtpPort,
            secure: env.smtpSecure,
            auth: env.smtpUser ? { user: env.smtpUser, pass: env.smtpPass } : undefined
          });

        await transporter.sendMail({
          from: env.smtpFrom || env.smtpUser || 'assistant@localhost',
          to: env.smtpTo,
          subject: `WhatsApp Client Request: ${customer?.name || customer?.phone || 'New Enquiry'}`,
          text: message
        });
        return { confirmed: true, channel: 'email', error: null };
      } catch (err) {
        logger.error({ err: err.message }, 'Email developer notification failed');
        errors.push(`email: ${err.message}`);
      }
    }

    return {
      confirmed: false,
      channel: null,
      error:
        errors.length > 0
          ? errors.join('; ')
          : 'No active developer notification channel configured (WhatsApp, webhook, or SMTP)'
    };
  }
}

module.exports = { NotificationService };
