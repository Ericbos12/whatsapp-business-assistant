const crypto = require('crypto');
const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');
const {
  PaystackProvider,
  detectGhanaMomoProvider,
  getMomoProviderLabel
} = require('./paystackProvider');

function formatMoney(amountMinor, currency = 'GHS') {
  const cur = String(currency || 'GHS').toUpperCase();
  const major = (Number(amountMinor || 0) / 100).toFixed(2);
  return `${cur} ${major}`;
}

function buildPaymentReference(orderNumber) {
  const safeNum = String(orderNumber || 'ORD').replace(/[^A-Za-z0-9_-]/g, '');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PAY-${safeNum}-${suffix}`;
}

function resolveCustomerEmail(customer, tenant) {
  if (customer?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) {
    return customer.email;
  }
  const env = getEnv();
  const phone = String(customer?.phone || customer?.wa_id || 'customer').replace(/\D/g, '') || 'customer';
  const tenantSlug = String(tenant?.id || 'shop').replace(/[^a-z0-9-]/gi, '');
  return `${phone}.${tenantSlug}@${env.paystackDefaultEmailDomain || 'orders.whatsapp-bot.local'}`;
}

class PaymentService {
  constructor({
    db,
    providers = {},
    whatsappClient = null,
    whatsappManager = null,
    notificationService = null
  }) {
    this.db = db;
    this.providers = {
      paystack: providers.paystack || new PaystackProvider()
    };
    this.whatsappClient = whatsappClient;
    this.whatsappManager = whatsappManager;
    this.notificationService = notificationService;
  }

  getProvider(tenant = null) {
    const name = String(tenant?.payment_provider || 'paystack').trim().toLowerCase();
    return this.providers[name] || this.providers.paystack;
  }

  resolveSecretKey(tenant = null) {
    const env = getEnv();
    return String(tenant?.paystack_secret_key || env.paystackSecretKey || '').trim();
  }

  isConfiguredForTenant(tenant = null) {
    return Boolean(this.resolveSecretKey(tenant));
  }

  async resolveWhatsappClientForTenant(tenant) {
    const tid = tenant?.id || 'default';
    if (this.whatsappManager) {
      const existing = this.whatsappManager.getClient(tid);
      if (existing) return existing;
      if (typeof this.whatsappManager.ensureClient === 'function') {
        return this.whatsappManager.ensureClient(tenant);
      }
    }
    return tid === 'default' ? this.whatsappClient : null;
  }

  async createPaymentLink({ tenant, order, customer }) {
    const secretKey = this.resolveSecretKey(tenant);
    if (!secretKey) {
      throw new Error('Payment gateway is not configured yet for this business (missing Paystack Secret Key).');
    }
    if (!order || order.total_minor <= 0) {
      throw new Error('Order total must be greater than zero to create a payment link.');
    }

    const provider = this.getProvider(tenant);
    const reference = buildPaymentReference(order.order_number);
    const env = getEnv();
    const callbackUrl = env.publicBaseUrl
      ? `${env.publicBaseUrl}/payments/callback?order=${encodeURIComponent(order.order_number)}`
      : null;

    const init = await provider.initializeTransaction({
      secretKey,
      email: resolveCustomerEmail(customer, tenant),
      amountMinor: order.total_minor,
      currency: order.currency || tenant?.currency || 'GHS',
      reference,
      callbackUrl,
      metadata: {
        tenant_id: tenant?.id || order.tenant_id,
        order_id: order.id,
        order_number: order.order_number,
        customer_id: customer?.id || order.customer_id,
        customer_phone: customer?.phone || order.customer_phone
      }
    });

    const updatedOrder = await this.db.updateOrder(
      order.id,
      {
        status: 'awaiting_payment',
        payment_status: 'pending',
        payment_provider: provider.name,
        payment_method: 'paystack_link',
        payment_reference: init.reference,
        payment_url: init.authorizationUrl
      },
      order.tenant_id
    );

    return {
      order: updatedOrder,
      paymentUrl: init.authorizationUrl,
      reference: init.reference
    };
  }

  async initiateDirectMomo({ tenant, order, customer, momoPhone, momoProvider = null, hintText = '' }) {
    const secretKey = this.resolveSecretKey(tenant);
    if (!secretKey) {
      throw new Error('Payment gateway is not configured yet for this business (missing Paystack Secret Key).');
    }
    if (!order || order.total_minor <= 0) {
      throw new Error('Order total must be greater than zero to charge Mobile Money.');
    }

    const detectedProvider = momoProvider || detectGhanaMomoProvider(momoPhone, hintText);
    if (!detectedProvider) {
      return {
        needsNetworkSelection: true,
        order
      };
    }

    const provider = this.getProvider(tenant);
    const reference = buildPaymentReference(order.order_number);

    const charge = await provider.chargeMobileMoney({
      secretKey,
      email: resolveCustomerEmail(customer, tenant),
      amountMinor: order.total_minor,
      currency: order.currency || tenant?.currency || 'GHS',
      reference,
      phone: momoPhone,
      provider: detectedProvider,
      metadata: {
        tenant_id: tenant?.id || order.tenant_id,
        order_id: order.id,
        order_number: order.order_number,
        customer_id: customer?.id || order.customer_id,
        customer_phone: customer?.phone || order.customer_phone
      }
    });

    const paymentStatus =
      charge.status === 'send_otp'
        ? 'awaiting_otp'
        : charge.status === 'success'
          ? 'paid'
          : 'pending';

    const updatedOrder = await this.db.updateOrder(
      order.id,
      {
        status: paymentStatus === 'paid' ? 'paid' : 'awaiting_payment',
        payment_status: paymentStatus,
        payment_provider: provider.name,
        payment_method: 'paystack_momo',
        payment_reference: charge.reference,
        momo_phone: charge.momoPhone,
        momo_provider: charge.momoProvider,
        paid_at: paymentStatus === 'paid' ? new Date().toISOString() : undefined
      },
      order.tenant_id
    );

    if (paymentStatus === 'paid') {
      await this.finalizePaidOrder({
        order: updatedOrder,
        tenant,
        source: 'momo_instant'
      });
    }

    return {
      needsNetworkSelection: false,
      needsOtp: charge.status === 'send_otp',
      paidImmediately: paymentStatus === 'paid',
      providerLabel: getMomoProviderLabel(charge.momoProvider),
      displayText: charge.displayText,
      reference: charge.reference,
      order: updatedOrder
    };
  }

  async submitMomoOtp({ tenant, order, otp }) {
    const secretKey = this.resolveSecretKey(tenant);
    if (!secretKey) {
      throw new Error('Payment gateway is not configured for this business.');
    }
    if (!order?.payment_reference) {
      throw new Error('No pending Mobile Money charge found for this order.');
    }

    const provider = this.getProvider(tenant);
    const res = await provider.submitChargeOtp({
      secretKey,
      reference: order.payment_reference,
      otp
    });

    const isPaid = res.status === 'success';
    const updatedOrder = await this.db.updateOrder(
      order.id,
      {
        status: isPaid ? 'paid' : 'awaiting_payment',
        payment_status: isPaid ? 'paid' : 'pending',
        paid_at: isPaid ? new Date().toISOString() : undefined
      },
      order.tenant_id
    );

    if (isPaid) {
      await this.finalizePaidOrder({
        order: updatedOrder,
        tenant,
        source: 'momo_otp_submit'
      });
    }

    return {
      paidImmediately: isPaid,
      displayText: res.displayText,
      order: updatedOrder
    };
  }

  formatCustomerReceipt(order, tenant) {
    const businessName = tenant?.name || 'Our Store';
    const itemLines = (order.items || [])
      .map(
        (it) =>
          `• ${it.quantity}x ${it.product_name} — ${formatMoney(it.line_total_minor, order.currency)}`
      )
      .join('\n');

    const lines = [
      `✅ *Payment Received — ${businessName}*`,
      `Order: *${order.order_number}*`,
      '',
      itemLines,
      order.delivery_fee_minor > 0
        ? `Delivery: ${formatMoney(order.delivery_fee_minor, order.currency)}`
        : null,
      `*Total Paid:* ${formatMoney(order.total_minor, order.currency)}`,
      order.fulfillment_type === 'pickup'
        ? 'Fulfillment: Store Pickup'
        : order.delivery_address
          ? `Delivery to: ${order.delivery_address}`
          : 'Fulfillment: Delivery',
      '',
      `Thank you for your order! Our team has been notified and will keep you updated here.`
    ];

    return lines.filter((l) => l !== null).join('\n');
  }

  async finalizePaidOrder({ order, tenant, source = 'webhook' }) {
    if (!order) return null;
    const resolvedTenant = tenant || (await this.db.getTenantById(order.tenant_id));

    // Decrement stock for linked catalog items
    for (const item of order.items || []) {
      if (item.product_id) {
        await this.db.decrementProductStock(item.product_id, item.quantity);
      }
    }

    const receiptText = this.formatCustomerReceipt(order, resolvedTenant);
    const waClient = await this.resolveWhatsappClientForTenant(resolvedTenant);

    // Send WhatsApp receipt to customer
    let customerNotified = false;
    if (waClient?.isConfigured?.() && order.customer_phone) {
      try {
        const sendRes = await waClient.sendText(order.customer_phone, receiptText);
        customerNotified = true;
        if (order.conversation_id) {
          await this.db.saveMessage({
            conversationId: order.conversation_id,
            waMessageId: sendRes?.waMessageId || null,
            direction: 'outbound',
            senderType: 'assistant',
            messageType: 'text',
            content: receiptText,
            deliveryStatus: 'sent'
          });
        }
      } catch (err) {
        logger.error(
          { tenantId: order.tenant_id, orderId: order.id, err: err.message },
          'Failed to send WhatsApp payment receipt to customer'
        );
      }
    }

    // Notify business owner / dispatch via NotificationService (WhatsApp / Webhook / Email)
    let ownerNotification = { confirmed: false, channel: null, error: null };
    if (this.notificationService && typeof this.notificationService.notifyOrderEvent === 'function') {
      ownerNotification = await this.notificationService.notifyOrderEvent({
        tenant: resolvedTenant,
        order,
        event: 'order_paid',
        whatsappClient: waClient
      });
    }

    logger.info(
      {
        tenantId: order.tenant_id,
        orderId: order.id,
        orderNumber: order.order_number,
        source,
        customerNotified,
        ownerNotification
      },
      'Finalized paid order'
    );

    return { order, customerNotified, ownerNotification };
  }

  /**
   * Processes and verifies an incoming Paystack webhook (`charge.success` / `charge.failed`).
   * Enforces HMAC-SHA512 signature check, idempotency, and amount/currency verification.
   */
  async handlePaystackWebhook({ rawBody, signature, payload, tenantIdHint = null }) {
    const eventType = String(payload?.event || '').trim();
    const data = payload?.data || {};
    const reference = String(data.reference || '').trim();

    let order = reference ? await this.db.getOrderByPaymentReference(reference) : null;
    const tenantId =
      order?.tenant_id ||
      tenantIdHint ||
      data.metadata?.tenant_id ||
      'default';
    const tenant = await this.db.getTenantById(tenantId);

    const secretKey = this.resolveSecretKey(tenant);
    const provider = this.providers.paystack;
    if (!provider.verifyWebhookSignature(rawBody, signature, secretKey)) {
      const err = new Error('Invalid Paystack webhook signature');
      err.statusCode = 401;
      throw err;
    }

    if (!order && data.metadata?.order_id) {
      order = await this.db.getOrderById(data.metadata.order_id, tenantId);
    }

    const providerEventId = `${eventType}:${data.id || reference || crypto.randomUUID()}`;
    const eventLog = await this.db.recordPaymentEvent({
      tenantId,
      orderId: order?.id || null,
      provider: 'paystack',
      providerEventId,
      eventType,
      reference,
      amountMinor: data.amount,
      currency: data.currency,
      status: data.status,
      rawPayload: payload
    });

    if (!eventLog.inserted) {
      logger.info({ providerEventId, reference }, 'Duplicate Paystack webhook ignored');
      return { duplicate: true, handled: false, order };
    }

    if (!order) {
      logger.warn({ reference, eventType, tenantId }, 'Paystack webhook received for unknown order');
      return { duplicate: false, handled: false, reason: 'order_not_found' };
    }

    if (eventType === 'charge.success' && String(data.status || '').toLowerCase() === 'success') {
      if (order.payment_status === 'paid') {
        return { duplicate: true, handled: false, order };
      }

      // Security check: ensure amount paid covers the order total and currency matches
      const paidAmount = Number.parseInt(data.amount, 10) || 0;
      const paidCurrency = String(data.currency || '').toUpperCase();
      if (
        paidAmount < order.total_minor ||
        (paidCurrency && paidCurrency !== String(order.currency || 'GHS').toUpperCase())
      ) {
        logger.warn(
          {
            orderId: order.id,
            expectedMinor: order.total_minor,
            paidAmount,
            expectedCurrency: order.currency,
            paidCurrency
          },
          'Paystack webhook amount/currency mismatch; order NOT marked paid'
        );
        return { duplicate: false, handled: false, reason: 'amount_mismatch', order };
      }

      const paidOrder = await this.db.updateOrder(
        order.id,
        {
          status: 'paid',
          payment_status: 'paid',
          paid_at: data.paid_at || new Date().toISOString()
        },
        order.tenant_id
      );

      const finalized = await this.finalizePaidOrder({
        order: paidOrder,
        tenant,
        source: 'paystack_webhook'
      });

      return {
        duplicate: false,
        handled: true,
        eventType,
        order: paidOrder,
        customerNotified: finalized?.customerNotified || false,
        ownerNotification: finalized?.ownerNotification || null
      };
    }

    if (eventType === 'charge.failed') {
      if (order.payment_status !== 'paid') {
        const failedOrder = await this.db.updateOrder(
          order.id,
          { payment_status: 'failed' },
          order.tenant_id
        );
        const waClient = await this.resolveWhatsappClientForTenant(tenant);
        if (waClient?.isConfigured?.() && failedOrder?.customer_phone) {
          const failMsg =
            `⚠️ Payment for order *${failedOrder.order_number}* did not go through. ` +
            `Reply *pay* to try again with a payment link or Mobile Money prompt.`;
          try {
            await waClient.sendText(failedOrder.customer_phone, failMsg);
          } catch (err) {
            logger.warn({ err: err.message }, 'Failed to notify customer of failed payment');
          }
        }
        return { duplicate: false, handled: true, eventType, order: failedOrder };
      }
    }

    return { duplicate: false, handled: false, eventType, order };
  }
}

module.exports = {
  PaymentService,
  formatMoney,
  buildPaymentReference
};
