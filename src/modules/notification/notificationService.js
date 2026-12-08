const axios = require('axios');
const nodemailer = require('nodemailer');
const { getEnv } = require('../../config/env');
const { isCustomBusinessTenant } = require('../../config/constants');
const { logger } = require('../../utils/logger');

/**
 * Dispatches verified notifications to the developer when a customer requests human
 * assistance or approves developer follow-up.
 * Returns { confirmed, channel, error } so the assistant NEVER makes false handover claims.
 */
class NotificationService {
  constructor({ whatsappClient = null, whatsappManager = null, httpClient = axios, mailTransporter = null } = {}) {
    this.whatsappClient = whatsappClient;
    this.whatsappManager = whatsappManager;
    this.http = httpClient;
    this.mailTransporter = mailTransporter;
  }

  formatDeveloperAlert({ customer, conversation, lead, reason, tenant = null }) {
    const header =
      isCustomBusinessTenant(tenant)
        ? `🔔 Human Handover Request — ${tenant.name}`
        : '🔔 Human Handover / Client Follow-Up Request';
    const lines = [
      header,
      `Client: ${customer?.name || 'Unknown'} (${customer?.phone || customer?.wa_id || 'N/A'})`,
      customer?.email ? `Email: ${customer.email}` : null,
      `Reason: ${reason || 'Customer requested to speak with a human representative'}`,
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

  async notifyDeveloper({ customer, conversation, lead, reason, tenant = null, whatsappClient = null }) {
    const env = getEnv();
    const tenantId = tenant?.id || conversation?.tenant_id || 'default';
    const isDefault = tenantId === 'default';
    const message = this.formatDeveloperAlert({ customer, conversation, lead, reason, tenant });
    const errors = [];

    const activeWaClient =
      whatsappClient || this.whatsappManager?.getClient(tenantId) || (isDefault ? this.whatsappClient : null);
    const targetWhatsappNumber =
      tenant?.handover_phone || (isDefault ? env.developerWhatsappNumber : '');
    const targetWebhookUrl =
      tenant?.notification_webhook_url || (isDefault ? env.notificationWebhookUrl : '');
    const targetEmail = tenant?.notification_email || (isDefault ? env.smtpTo : '');

    // Channel 1: WhatsApp message to owner/developer WhatsApp number
    if (targetWhatsappNumber && activeWaClient?.isConfigured()) {
      try {
        await activeWaClient.sendText(targetWhatsappNumber, message);
        return { confirmed: true, channel: 'whatsapp', error: null };
      } catch (err) {
        logger.error({ tenantId, err: err.message }, 'WhatsApp developer notification failed');
        errors.push(`whatsapp: ${err.message}`);
      }
    }

    // Channel 2: Custom Webhook (Slack / Discord / Zapier / Make / custom endpoint)
    if (targetWebhookUrl) {
      try {
        await this.http.post(
          targetWebhookUrl,
          {
            event: 'human_handover',
            tenantId,
            businessName: tenant?.name || null,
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
        logger.error({ tenantId, err: err.message }, 'Webhook developer notification failed');
        errors.push(`webhook: ${err.message}`);
      }
    }

    // Channel 3: SMTP Email
    if (env.smtpHost && targetEmail) {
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
          to: targetEmail,
          subject: `${tenant?.name ? `[${tenant.name}] ` : ''}WhatsApp Client Request: ${customer?.name || customer?.phone || 'New Enquiry'}`,
          text: message
        });
        return { confirmed: true, channel: 'email', error: null };
      } catch (err) {
        logger.error({ tenantId, err: err.message }, 'Email developer notification failed');
        errors.push(`email: ${err.message}`);
      }
    }

    return {
      confirmed: false,
      channel: null,
      error:
        errors.length > 0
          ? errors.join('; ')
          : 'No active owner/developer notification channel configured (WhatsApp, webhook, or SMTP)'
    };
  }

  formatOrderAlert({ order, tenant = null, event = 'order_paid' }) {
    const businessName = tenant?.name || 'Your Business';
    const cur = String(order?.currency || tenant?.currency || 'GHS').toUpperCase();
    const fmt = (minor) => `${cur} ${(Number(minor || 0) / 100).toFixed(2)}`;
    const header =
      event === 'order_paid'
        ? `💰 PAID ORDER RECEIVED — ${businessName}`
        : `🛒 NEW ORDER — ${businessName}`;
    const itemLines = (order?.items || []).map(
      (it) => `  • ${it.quantity}x ${it.product_name} (${fmt(it.line_total_minor)})`
    );

    const lines = [
      header,
      `Order #: ${order?.order_number || order?.id || 'N/A'}`,
      `Customer: ${order?.customer_name || 'Customer'} (${order?.customer_phone || order?.customer_wa_id || 'N/A'})`,
      'Items:',
      ...itemLines,
      order?.delivery_fee_minor > 0 ? `Delivery Fee: ${fmt(order.delivery_fee_minor)}` : null,
      `Total: ${fmt(order?.total_minor || 0)} (${order?.payment_status || 'unpaid'})`,
      order?.fulfillment_type === 'pickup'
        ? 'Fulfillment: Pickup'
        : `Delivery Address: ${order?.delivery_address || 'Not provided yet'}`,
      order?.payment_method ? `Payment Method: ${order.payment_method}` : null
    ];
    return lines.filter(Boolean).join('\n');
  }

  async notifyOrderEvent({ tenant = null, order, event = 'order_paid', whatsappClient = null }) {
    const env = getEnv();
    const tenantId = tenant?.id || order?.tenant_id || 'default';
    const isDefault = tenantId === 'default';
    const message = this.formatOrderAlert({ order, tenant, event });
    const errors = [];

    const activeWaClient =
      whatsappClient || this.whatsappManager?.getClient(tenantId) || (isDefault ? this.whatsappClient : null);
    const targetWhatsappNumber =
      tenant?.order_alert_phone || tenant?.handover_phone || (isDefault ? env.developerWhatsappNumber : '');
    const targetWebhookUrl =
      tenant?.notification_webhook_url || (isDefault ? env.notificationWebhookUrl : '');
    const targetEmail = tenant?.notification_email || (isDefault ? env.smtpTo : '');

    if (targetWhatsappNumber && activeWaClient?.isConfigured()) {
      try {
        await activeWaClient.sendText(targetWhatsappNumber, message);
        return { confirmed: true, channel: 'whatsapp', error: null };
      } catch (err) {
        logger.error({ tenantId, orderId: order?.id, err: err.message }, 'WhatsApp order alert failed');
        errors.push(`whatsapp: ${err.message}`);
      }
    }

    if (targetWebhookUrl) {
      try {
        await this.http.post(
          targetWebhookUrl,
          { event, tenantId, businessName: tenant?.name || null, text: message, order },
          { timeout: 10000 }
        );
        return { confirmed: true, channel: 'webhook', error: null };
      } catch (err) {
        logger.error({ tenantId, orderId: order?.id, err: err.message }, 'Webhook order alert failed');
        errors.push(`webhook: ${err.message}`);
      }
    }

    if (env.smtpHost && targetEmail) {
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
          to: targetEmail,
          subject: `[${tenant?.name || 'Store'}] ${event === 'order_paid' ? 'Paid Order' : 'New Order'} ${order?.order_number || ''}`,
          text: message
        });
        return { confirmed: true, channel: 'email', error: null };
      } catch (err) {
        logger.error({ tenantId, orderId: order?.id, err: err.message }, 'Email order alert failed');
        errors.push(`email: ${err.message}`);
      }
    }

    return {
      confirmed: false,
      channel: null,
      error: errors.length > 0 ? errors.join('; ') : 'No active order notification channel configured'
    };
  }
}

module.exports = { NotificationService };
