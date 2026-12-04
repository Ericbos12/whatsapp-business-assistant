const { logger } = require('../../utils/logger');
const { formatMoney } = require('../payments/paymentService');
const { detectGhanaMomoProvider } = require('../payments/paystackProvider');

const STATUS_LABELS = {
  draft: 'Draft (In Cart)',
  awaiting_payment: 'Awaiting Payment',
  paid: 'Paid & Confirmed',
  preparing: 'Being Prepared',
  out_for_delivery: 'Out for Delivery',
  completed: 'Completed / Delivered',
  cancelled: 'Cancelled'
};

function normalizeLookup(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findProductInCatalog(products = [], query = '') {
  if (!query || !products.length) return null;
  const raw = String(query).trim();
  const norm = normalizeLookup(raw);

  // 1. Exact ID or SKU match
  const exact = products.find(
    (p) => p.id === raw || String(p.sku || '').toLowerCase() === raw.toLowerCase()
  );
  if (exact) return exact;

  // 2. Exact normalized name match
  const exactName = products.find((p) => normalizeLookup(p.name) === norm);
  if (exactName) return exactName;

  // 3. Substring / token match (highest score)
  const queryTokens = norm.split(' ').filter((t) => t.length >= 2);
  let best = null;
  let bestScore = 0;

  for (const prod of products) {
    const prodNorm = normalizeLookup(`${prod.name} ${prod.sku || ''} ${prod.category || ''}`);
    if (prodNorm.includes(norm) && norm.length >= 3) {
      const score = 100 + norm.length;
      if (score > bestScore) {
        best = prod;
        bestScore = score;
      }
      continue;
    }
    if (queryTokens.length > 0) {
      const matched = queryTokens.filter((t) => prodNorm.includes(t)).length;
      const ratio = matched / queryTokens.length;
      if (ratio >= 0.6 && matched > 0) {
        const score = Math.round(ratio * 80) + matched * 5;
        if (score > bestScore) {
          best = prod;
          bestScore = score;
        }
      }
    }
  }

  return best;
}

/**
 * Extracts natural-language order items from text against the tenant's real product catalog.
 * Example: "I want 2 Jollof Rice and 1 Sobolo" -> [{ product, quantity: 2 }, { product, quantity: 1 }]
 */
function parseOrderItemsFromText(text, products = []) {
  if (!text || !products.length) return [];
  const lower = String(text).toLowerCase();
  const results = new Map();

  // Sort longer product names first to prevent partial overlap collisions
  const sorted = [...products].sort((a, b) => (b.name || '').length - (a.name || '').length);

  for (const prod of sorted) {
    if (prod.is_active === false) continue;
    const nameEsc = normalizeLookup(prod.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!nameEsc || nameEsc.length < 2) continue;

    // Match "<qty> [x] <product name>" or "<product name> x <qty>"
    const beforeRe = new RegExp(`(?:^|[\\s,;+&])(\\d{1,2})\\s*(?:x\\s*)?${nameEsc}\\b`, 'i');
    const afterRe = new RegExp(`\\b${nameEsc}\\s*(?:x|\\*)\\s*(\\d{1,2})\\b`, 'i');
    const plainRe = new RegExp(`\\b${nameEsc}\\b`, 'i');

    const normText = normalizeLookup(lower);
    let qty = 0;
    const mBefore = normText.match(beforeRe);
    const mAfter = normText.match(afterRe);
    if (mBefore) {
      qty = Number.parseInt(mBefore[1], 10);
    } else if (mAfter) {
      qty = Number.parseInt(mAfter[1], 10);
    } else if (plainRe.test(normText) && /\b(order|buy|want|need|get|add|send|give|take|please)\b/i.test(lower)) {
      qty = 1;
    }

    if (qty > 0) {
      results.set(prod.id, { product: prod, quantity: Math.min(qty, 50) });
    }
  }

  return Array.from(results.values());
}

function extractPhoneCandidate(text) {
  const match = String(text || '').match(/(?:\+?233|0)\d{9}\b|\b233\d{9}\b/);
  return match ? match[0].replace(/\D/g, '') : null;
}

class OrderService {
  constructor({ db, paymentService, whatsappClient = null, whatsappManager = null }) {
    this.db = db;
    this.paymentService = paymentService;
    this.whatsappClient = whatsappClient;
    this.whatsappManager = whatsappManager;
  }

  buildCatalogListResponse(tenant, products = []) {
    const active = products.filter((p) => p.is_active !== false && (p.stock_quantity === null || p.stock_quantity > 0));
    const businessName = tenant?.name || 'Our Store';
    if (active.length === 0) {
      return {
        text: `Our product catalog for *${businessName}* is currently being updated. Tell me what you're looking for and our team will assist you!`,
        interactiveMode: 'text'
      };
    }

    // Group products by category (Meta Cloud API allows max 10 rows total across sections)
    const grouped = new Map();
    let count = 0;
    for (const prod of active) {
      if (count >= 10) break;
      const cat = prod.category || 'Menu';
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push({
        id: `prod_${prod.id}`,
        title: String(prod.name).slice(0, 24),
        description: `${formatMoney(prod.price_minor, prod.currency)}${prod.description ? ` — ${prod.description}` : ''}`.slice(
          0,
          72
        )
      });
      count += 1;
    }

    const sections = Array.from(grouped.entries()).map(([title, rows]) => ({
      title: String(title).slice(0, 24),
      rows
    }));

    const textMenu = active
      .slice(0, 15)
      .map(
        (p, i) =>
          `${i + 1}. *${p.name}* — ${formatMoney(p.price_minor, p.currency)}${
            p.description ? ` (${p.description})` : ''
          }`
      )
      .join('\n');

    const bodyText =
      `🛍️ *${businessName} Menu / Catalog*\n\n${textMenu}\n\n` +
      `Tap *Browse Menu* below or simply type what you'd like to order (e.g. *"2 ${active[0].name}"*).`;

    return {
      text: bodyText,
      interactiveMode: 'custom_list',
      interactivePayload: {
        headerText: `${businessName}`.slice(0, 60),
        bodyText: `Browse our available items below or type your order directly (e.g. "2 ${active[0].name}").`,
        footerText: 'Tap an item to add it to your cart',
        buttonText: 'Browse Menu',
        sections
      }
    };
  }

  formatOrderSummary(order, tenant) {
    const cur = order.currency || tenant?.currency || 'GHS';
    const itemsText = (order.items || [])
      .map(
        (it) =>
          `• ${it.quantity}x *${it.product_name}* — ${formatMoney(it.line_total_minor, cur)}`
      )
      .join('\n');

    const lines = [
      `🧾 *Order Summary (${order.order_number})*`,
      '',
      itemsText || '• (No items yet)',
      '',
      `Subtotal: ${formatMoney(order.subtotal_minor, cur)}`,
      order.fulfillment_type === 'pickup'
        ? 'Fulfillment: *Store Pickup* (Free)'
        : `Delivery Fee: ${formatMoney(order.delivery_fee_minor, cur)}${
            order.delivery_address ? `\nDelivery Address: ${order.delivery_address}` : ''
          }`,
      `*Total: ${formatMoney(order.total_minor, cur)}*`
    ];
    return lines.join('\n');
  }

  buildPaymentChoiceResponse(order, tenant) {
    const summary = this.formatOrderSummary(order, tenant);
    const buttons = [];
    if (tenant?.payment_link_enabled !== false) {
      buttons.push({ id: 'pay_method_link', title: 'Pay via Link' });
    }
    if (tenant?.momo_direct_enabled !== false) {
      buttons.push({ id: 'pay_method_momo', title: 'Direct MoMo Prompt' });
    }
    buttons.push({ id: 'order_cancel', title: 'Cancel Order' });

    const instructions =
      buttons.length > 1
        ? '\n\nChoose how you would like to pay:'
        : '\n\nReply *pay* to complete your payment.';

    return {
      text: `${summary}${instructions}`,
      interactiveMode: 'custom_buttons',
      interactivePayload: {
        buttons: buttons.slice(0, 3)
      }
    };
  }

  async addOrReplaceItems({ tenant, customer, conversation, resolvedItems, replace = false }) {
    if (!resolvedItems || resolvedItems.length === 0) return null;

    // Validate stock before adding
    for (const entry of resolvedItems) {
      if (
        entry.product.stock_quantity !== null &&
        entry.product.stock_quantity !== undefined &&
        entry.quantity > entry.product.stock_quantity
      ) {
        throw new Error(
          `Sorry, we only have ${entry.product.stock_quantity} left in stock for *${entry.product.name}*.`
        );
      }
    }

    let order = await this.db.getActiveOrderForConversation(conversation.id, tenant.id);
    if (!order) {
      order = await this.db.createOrder({
        tenantId: tenant.id,
        customerId: customer.id,
        conversationId: conversation.id,
        currency: tenant.currency || 'GHS',
        fulfillment_type: 'delivery',
        delivery_fee_minor: tenant.delivery_fee_minor || 0,
        items: resolvedItems.map((e) => ({
          product_id: e.product.id,
          sku: e.product.sku,
          product_name: e.product.name,
          unit_price_minor: e.product.price_minor,
          quantity: e.quantity
        }))
      });
      return order;
    }

    const merged = new Map();
    if (!replace) {
      for (const existing of order.items || []) {
        const key = existing.product_id || existing.product_name;
        merged.set(key, {
          product_id: existing.product_id,
          sku: existing.sku,
          product_name: existing.product_name,
          unit_price_minor: existing.unit_price_minor,
          quantity: existing.quantity
        });
      }
    }

    for (const entry of resolvedItems) {
      const key = entry.product.id;
      const prev = merged.get(key);
      merged.set(key, {
        product_id: entry.product.id,
        sku: entry.product.sku,
        product_name: entry.product.name,
        unit_price_minor: entry.product.price_minor,
        quantity: replace ? entry.quantity : (prev?.quantity || 0) + entry.quantity
      });
    }

    return this.db.replaceOrderItems(order.id, Array.from(merged.values()), {
      delivery_fee_minor: order.fulfillment_type === 'pickup' ? 0 : tenant.delivery_fee_minor || 0
    });
  }

  async triggerPaymentLinkResponse({ tenant, order, customer }) {
    if (!this.paymentService?.isConfiguredForTenant(tenant)) {
      return {
        text:
          `${this.formatOrderSummary(order, tenant)}\n\n` +
          `Your order *${order.order_number}* is saved! Online checkout is currently being finalized—` +
          `our team will confirm payment instructions with you shortly.`,
        interactiveMode: 'text'
      };
    }

    const result = await this.paymentService.createPaymentLink({ tenant, order, customer });
    const amountLabel = formatMoney(result.order.total_minor, result.order.currency);
    const bodyText =
      `💳 *Ready to Pay — ${result.order.order_number}*\n\n` +
      `Total: *${amountLabel}*\n` +
      `Tap the button below to pay securely with Mobile Money or Card via Paystack:\n\n` +
      `${result.paymentUrl}\n\n` +
      `Once completed, your receipt will arrive automatically right here in WhatsApp!`;

    return {
      text: bodyText,
      interactiveMode: 'cta_url',
      interactivePayload: {
        headerText: `Pay ${amountLabel}`,
        bodyText:
          `Order *${result.order.order_number}* — Total: *${amountLabel}*.\n` +
          `Tap below to pay securely via Mobile Money or Card. Your receipt will be sent automatically once paid.`,
        footerText: `${tenant?.name || 'Secure Paystack Checkout'}`.slice(0, 60),
        buttonText: `Pay ${amountLabel}`.slice(0, 20),
        url: result.paymentUrl
      },
      order: result.order
    };
  }

  async triggerDirectMomoResponse({ tenant, order, customer, momoPhone, momoProvider = null, hintText = '' }) {
    if (!this.paymentService?.isConfiguredForTenant(tenant)) {
      return {
        text: `Direct Mobile Money checkout is not configured yet for *${tenant?.name || 'this store'}*. Please contact our team to complete payment.`,
        interactiveMode: 'text'
      };
    }

    if (!momoPhone) {
      await this.db.updateOrder(
        order.id,
        { status: 'awaiting_payment', payment_method: 'paystack_momo' },
        tenant.id
      );
      return {
        text:
          `📱 *Direct Mobile Money Payment (${order.order_number})*\n` +
          `Total: *${formatMoney(order.total_minor, order.currency)}*\n\n` +
          `Please reply with your Mobile Money number (e.g. *0241234567 MTN*, *0201234567 Telecel*, or reply *"my number"* to use your WhatsApp number).`,
        interactiveMode: 'text'
      };
    }

    const res = await this.paymentService.initiateDirectMomo({
      tenant,
      order,
      customer,
      momoPhone,
      momoProvider,
      hintText
    });

    if (res.needsNetworkSelection) {
      await this.db.updateOrder(
        order.id,
        { status: 'awaiting_payment', payment_method: 'paystack_momo', momo_phone: momoPhone },
        tenant.id
      );
      return {
        text: `Which Mobile Money network is *${momoPhone}* on?`,
        interactiveMode: 'custom_buttons',
        interactivePayload: {
          buttons: [
            { id: 'momo_net_mtn', title: 'MTN MoMo' },
            { id: 'momo_net_vod', title: 'Telecel Cash' },
            { id: 'momo_net_tgo', title: 'AT Money' }
          ]
        }
      };
    }

    if (res.paidImmediately) {
      return {
        text: `✅ Payment confirmed for *${res.order.order_number}*! Your receipt has been sent.`,
        interactiveMode: 'text',
        order: res.order
      };
    }

    if (res.needsOtp) {
      return {
        text:
          `🔐 *OTP Required (${res.providerLabel})*\n\n` +
          `${res.displayText}\n\n` +
          `Please reply right here with the OTP / authorization code sent to your phone.`,
        interactiveMode: 'text',
        order: res.order
      };
    }

    return {
      text:
        `📱 *Mobile Money Prompt Sent (${res.providerLabel})*\n` +
        `Order: *${res.order.order_number}* | Amount: *${formatMoney(res.order.total_minor, res.order.currency)}*\n\n` +
        `${res.displayText}\n\n` +
        `As soon as you approve it with your MoMo PIN, I'll confirm your order and send your receipt automatically!`,
      interactiveMode: 'text',
      order: res.order
    };
  }

  /**
   * Handles deterministic WhatsApp interactive taps, order commands, MoMo number/OTP replies,
   * and natural-language catalog matching when commerce is enabled for the tenant.
   * Returns null if the message should continue to the general AI assistant.
   */
  async handleIncomingCommerce({ tenant, customer, conversation, text = '', interactiveId = null }) {
    if (!tenant?.commerce_enabled) return null;

    const clean = String(text || '').trim();
    const lower = clean.toLowerCase();
    const activeOrder = await this.db.getActiveOrderForConversation(conversation.id, tenant.id);

    // 1. Show Product Catalog / Menu
    if (
      interactiveId === 'catalog_show' ||
      /^(menu|catalog|catalogue|products|price\s*list|shop|browse|show\s+(the\s+)?(menu|catalog|products|items)|view\s+(the\s+)?(menu|catalog|products))[\s!?.]*$/i.test(
        lower
      )
    ) {
      const products = await this.db.listProducts({ tenantId: tenant.id, activeOnly: true });
      return this.buildCatalogListResponse(tenant, products);
    }

    // 2. Customer tapped a specific product from Meta Interactive List (`prod_<uuid>`)
    if (interactiveId && interactiveId.startsWith('prod_')) {
      const prodId = interactiveId.slice(5);
      const product = await this.db.getProductById(prodId, tenant.id);
      if (!product || !product.is_active) {
        return { text: 'Sorry, that item is no longer available. Reply *menu* to see current items.', interactiveMode: 'text' };
      }
      const order = await this.addOrReplaceItems({
        tenant,
        customer,
        conversation,
        resolvedItems: [{ product, quantity: 1 }]
      });
      return {
        text:
          `Added *1x ${product.name}* to your cart!\n\n` +
          `${this.formatOrderSummary(order, tenant)}\n\n` +
          `Tap *Checkout* to pay, *Add More* to browse, or type your delivery address.`,
        interactiveMode: 'custom_buttons',
        interactivePayload: {
          buttons: [
            { id: 'order_checkout', title: 'Checkout & Pay' },
            { id: 'catalog_show', title: 'Add More Items' },
            { id: 'order_cancel', title: 'Cancel Order' }
          ]
        },
        order
      };
    }

    // 3. Cancel active order
    if (
      interactiveId === 'order_cancel' ||
      (activeOrder && /^(cancel(\s+my)?\s+order|never\s*mind|stop\s+order)[\s!?.]*$/i.test(lower))
    ) {
      if (!activeOrder) {
        return { text: 'You do not have an active order to cancel. Reply *menu* to start a new order.', interactiveMode: 'text' };
      }
      const cancelled = await this.db.updateOrder(activeOrder.id, { status: 'cancelled' }, tenant.id);
      return {
        text: `❌ Order *${cancelled.order_number}* has been cancelled. Reply *menu* anytime if you'd like to place a new order.`,
        interactiveMode: 'text',
        order: cancelled
      };
    }

    // 4. Order Status check
    if (
      interactiveId === 'order_status' ||
      /\b(order\s*status|track\s*(my\s*)?order|where\s+is\s+my\s+order|my\s+last\s+order)\b/i.test(lower)
    ) {
      const latest = await this.db.getLatestOrderForCustomer(customer.id, tenant.id);
      if (!latest) {
        return { text: `You haven't placed an order with *${tenant.name}* yet. Reply *menu* to browse our items!`, interactiveMode: 'text' };
      }
      return {
        text:
          `📦 *Order Status — ${latest.order_number}*\n` +
          `Status: *${STATUS_LABELS[latest.status] || latest.status}*\n` +
          `Payment: *${latest.payment_status}*\n` +
          `Total: *${formatMoney(latest.total_minor, latest.currency)}*`,
        interactiveMode: 'text',
        order: latest
      };
    }

    // 5. OTP submission for pending Direct MoMo charge
    if (activeOrder && activeOrder.payment_status === 'awaiting_otp') {
      const otpMatch = clean.match(/^\d{4,8}$/);
      if (otpMatch) {
        const res = await this.paymentService.submitMomoOtp({
          tenant,
          order: activeOrder,
          otp: otpMatch[0]
        });
        return {
          text: res.paidImmediately
            ? `✅ OTP verified and payment confirmed for *${res.order.order_number}*! Your receipt has been sent.`
            : `✅ OTP submitted for *${res.order.order_number}*. ${res.displayText}`,
          interactiveMode: 'text',
          order: res.order
        };
      }
    }

    // 6. MoMo network button reply (`momo_net_mtn`, `momo_net_vod`, `momo_net_tgo`)
    if (activeOrder && interactiveId && interactiveId.startsWith('momo_net_')) {
      const net = interactiveId.replace('momo_net_', '');
      const phone = activeOrder.momo_phone || customer.phone;
      return this.triggerDirectMomoResponse({
        tenant,
        order: activeOrder,
        customer,
        momoPhone: phone,
        momoProvider: net
      });
    }

    // 7. Payment Link selection
    if (
      activeOrder &&
      (interactiveId === 'pay_method_link' ||
        /\b(pay\s*(via\s*|with\s*)?(a\s*)?link|payment\s*link|pay\s*by\s*card|checkout\s*link|pay\s*online)\b/i.test(
          lower
        ))
    ) {
      return this.triggerPaymentLinkResponse({ tenant, order: activeOrder, customer });
    }

    // 8. Direct MoMo Prompt selection (or sending phone number after selecting MoMo)
    if (
      activeOrder &&
      (interactiveId === 'pay_method_momo' ||
        /\b(direct\s*momo|momo\s*prompt|pay\s*(via\s*|with\s*)?(mtn\s*|telecel\s*|vodafone\s*|at\s*)?(momo|mobile\s*money))\b/i.test(
          lower
        ))
    ) {
      const inlinePhone = extractPhoneCandidate(clean);
      const useOwnPhone = /\b(my\s*number|this\s*number|same\s*number)\b/i.test(lower);
      const momoPhone = inlinePhone || (useOwnPhone ? customer.phone : null);
      const momoProvider = detectGhanaMomoProvider(momoPhone || '', clean);
      return this.triggerDirectMomoResponse({
        tenant,
        order: activeOrder,
        customer,
        momoPhone,
        momoProvider,
        hintText: clean
      });
    }

    // 9. Customer replied with MoMo phone number (or "my number") while awaiting Direct MoMo details
    if (
      activeOrder &&
      activeOrder.status === 'awaiting_payment' &&
      activeOrder.payment_method === 'paystack_momo' &&
      activeOrder.payment_status === 'unpaid'
    ) {
      const inlinePhone = extractPhoneCandidate(clean);
      const useOwnPhone = /^(my\s*number|this\s*number|same\s*number|use\s*my\s*number|yes)[\s!?.]*$/i.test(lower);
      if (inlinePhone || useOwnPhone) {
        const momoPhone = inlinePhone || customer.phone;
        return this.triggerDirectMomoResponse({
          tenant,
          order: activeOrder,
          customer,
          momoPhone,
          hintText: clean
        });
      }
    }

    // 10. Checkout / Confirm Order tap or reply
    if (
      activeOrder &&
      (activeOrder.items || []).length > 0 &&
      (interactiveId === 'order_checkout' ||
        interactiveId === 'order_confirm' ||
        /^(checkout|confirm(\s+order)?|proceed\s+to\s+pay|pay(\s+now)?|yes\s*,?\s*confirm)[\s!?.]*$/i.test(lower))
    ) {
      const updated = await this.db.updateOrder(
        activeOrder.id,
        { status: 'awaiting_payment' },
        tenant.id
      );
      return this.buildPaymentChoiceResponse(updated, tenant);
    }

    // 11. Fulfillment choice: pickup vs delivery address while draft order exists
    if (activeOrder && activeOrder.status === 'draft') {
      if (/^(pickup|pick\s*up|i('ll| will)\s*pick\s*up|self\s*pickup)[\s!?.]*$/i.test(lower)) {
        const updated = await this.db.updateOrder(
          activeOrder.id,
          { fulfillment_type: 'pickup', delivery_fee_minor: 0, status: 'awaiting_payment' },
          tenant.id
        );
        return this.buildPaymentChoiceResponse(updated, tenant);
      }
      const deliverMatch = clean.match(/^(?:deliver(?:y)?(?:\s+to)?|address\s*[:\-]|location\s*[:\-])\s+(.{3,200})$/i);
      if (deliverMatch) {
        const updated = await this.db.updateOrder(
          activeOrder.id,
          {
            fulfillment_type: 'delivery',
            delivery_address: deliverMatch[1].trim(),
            delivery_fee_minor: tenant.delivery_fee_minor || 0,
            status: 'awaiting_payment'
          },
          tenant.id
        );
        return this.buildPaymentChoiceResponse(updated, tenant);
      }
    }

    // 12. Natural-language direct order matching against the tenant's real DB catalog
    const products = await this.db.listProducts({ tenantId: tenant.id, activeOnly: true });
    const parsedItems = parseOrderItemsFromText(clean, products);
    if (parsedItems.length > 0) {
      let order = await this.addOrReplaceItems({
        tenant,
        customer,
        conversation,
        resolvedItems: parsedItems
      });

      // Also capture inline pickup/delivery location if mentioned in the same sentence
      if (/\b(pick\s*up|pickup)\b/i.test(lower)) {
        order = await this.db.updateOrder(
          order.id,
          { fulfillment_type: 'pickup', delivery_fee_minor: 0 },
          tenant.id
        );
      } else {
        const inlineDelivery = clean.match(/\b(?:deliver(?:ed|y)?\s+to|at|in)\s+([a-z0-9\s,.-]{3,120})/i);
        if (inlineDelivery) {
          const addr = inlineDelivery[1].replace(/\b(and\s+pay.*|pay\s+with.*)$/i, '').trim();
          if (addr.length >= 3) {
            order = await this.db.updateOrder(
              order.id,
              { fulfillment_type: 'delivery', delivery_address: addr, delivery_fee_minor: tenant.delivery_fee_minor || 0 },
              tenant.id
            );
          }
        }
      }

      // If customer also asked to pay via MoMo or link in the same message, fast-track payment!
      const inlinePhone = extractPhoneCandidate(clean);
      if (/\b(momo|mobile\s*money)\b/i.test(lower) && inlinePhone) {
        return this.triggerDirectMomoResponse({
          tenant,
          order,
          customer,
          momoPhone: inlinePhone,
          hintText: clean
        });
      }
      if (/\b(pay\s*link|payment\s*link)\b/i.test(lower)) {
        return this.triggerPaymentLinkResponse({ tenant, order, customer });
      }

      // Otherwise show accurate server-calculated summary & checkout/payment buttons
      if (order.fulfillment_type === 'pickup' || order.delivery_address) {
        const ready = await this.db.updateOrder(order.id, { status: 'awaiting_payment' }, tenant.id);
        return this.buildPaymentChoiceResponse(ready, tenant);
      }

      return {
        text:
          `${this.formatOrderSummary(order, tenant)}\n\n` +
          `Reply with your *delivery location* (e.g. *"Deliver to East Legon"*), reply *Pickup*, or tap *Checkout & Pay* below:`,
        interactiveMode: 'custom_buttons',
        interactivePayload: {
          buttons: [
            { id: 'order_checkout', title: 'Checkout & Pay' },
            { id: 'catalog_show', title: 'Add More Items' },
            { id: 'order_cancel', title: 'Cancel Order' }
          ]
        },
        order
      };
    }

    return null;
  }

  /**
   * Executes structured `order_action` emitted by the LLM (OpenAI/Gemini), ensuring
   * all pricing, totals, and payment initiation happen strictly in trusted server code.
   */
  async applyAiOrderAction({ tenant, customer, conversation, orderAction }) {
    if (!tenant?.commerce_enabled || !orderAction || !orderAction.type || orderAction.type === 'none') {
      return null;
    }

    const type = String(orderAction.type).toLowerCase();
    const products = await this.db.listProducts({ tenantId: tenant.id, activeOnly: true });
    let activeOrder = await this.db.getActiveOrderForConversation(conversation.id, tenant.id);

    if (type === 'show_catalog') {
      return this.buildCatalogListResponse(tenant, products);
    }

    if (type === 'upsert_items' && Array.isArray(orderAction.items) && orderAction.items.length > 0) {
      const resolved = [];
      for (const reqItem of orderAction.items) {
        const prod = findProductInCatalog(products, reqItem.sku || reqItem.product_id || reqItem.name);
        if (prod) {
          resolved.push({
            product: prod,
            quantity: Math.max(1, Number.parseInt(reqItem.quantity, 10) || 1)
          });
        }
      }
      if (resolved.length === 0) return null;

      activeOrder = await this.addOrReplaceItems({
        tenant,
        customer,
        conversation,
        resolvedItems: resolved,
        replace: Boolean(orderAction.replace)
      });

      if (orderAction.fulfillment_type || orderAction.delivery_address) {
        activeOrder = await this.db.updateOrder(
          activeOrder.id,
          {
            fulfillment_type: orderAction.fulfillment_type || activeOrder.fulfillment_type,
            delivery_address: orderAction.delivery_address || activeOrder.delivery_address,
            delivery_fee_minor:
              (orderAction.fulfillment_type || activeOrder.fulfillment_type) === 'pickup'
                ? 0
                : tenant.delivery_fee_minor || 0
          },
          tenant.id
        );
      }

      if (activeOrder.fulfillment_type === 'pickup' || activeOrder.delivery_address) {
        activeOrder = await this.db.updateOrder(activeOrder.id, { status: 'awaiting_payment' }, tenant.id);
        return this.buildPaymentChoiceResponse(activeOrder, tenant);
      }

      return {
        text:
          `${this.formatOrderSummary(activeOrder, tenant)}\n\n` +
          `Reply with your *delivery location* (or *Pickup*), or tap *Checkout & Pay* to pay now:`,
        interactiveMode: 'custom_buttons',
        interactivePayload: {
          buttons: [
            { id: 'order_checkout', title: 'Checkout & Pay' },
            { id: 'catalog_show', title: 'Add More Items' },
            { id: 'order_cancel', title: 'Cancel Order' }
          ]
        },
        order: activeOrder
      };
    }

    if (type === 'set_delivery' && activeOrder) {
      const updated = await this.db.updateOrder(
        activeOrder.id,
        {
          fulfillment_type: orderAction.fulfillment_type || 'delivery',
          delivery_address: orderAction.delivery_address || activeOrder.delivery_address,
          delivery_fee_minor:
            orderAction.fulfillment_type === 'pickup' ? 0 : tenant.delivery_fee_minor || 0,
          status: 'awaiting_payment'
        },
        tenant.id
      );
      return this.buildPaymentChoiceResponse(updated, tenant);
    }

    if (type === 'confirm_order' && activeOrder && (activeOrder.items || []).length > 0) {
      const updated = await this.db.updateOrder(activeOrder.id, { status: 'awaiting_payment' }, tenant.id);
      return this.buildPaymentChoiceResponse(updated, tenant);
    }

    if (type === 'choose_payment_link' && activeOrder) {
      return this.triggerPaymentLinkResponse({ tenant, order: activeOrder, customer });
    }

    if (type === 'start_momo' && activeOrder) {
      return this.triggerDirectMomoResponse({
        tenant,
        order: activeOrder,
        customer,
        momoPhone: orderAction.momo_phone || null,
        momoProvider: orderAction.momo_provider || null
      });
    }

    if (type === 'cancel_order' && activeOrder) {
      const cancelled = await this.db.updateOrder(activeOrder.id, { status: 'cancelled' }, tenant.id);
      return {
        text: `❌ Order *${cancelled.order_number}* has been cancelled.`,
        interactiveMode: 'text',
        order: cancelled
      };
    }

    if (type === 'check_order_status') {
      const latest = await this.db.getLatestOrderForCustomer(customer.id, tenant.id);
      if (!latest) return null;
      return {
        text:
          `📦 *Order ${latest.order_number}*\n` +
          `Status: *${STATUS_LABELS[latest.status] || latest.status}*\n` +
          `Payment: *${latest.payment_status}*\n` +
          `Total: *${formatMoney(latest.total_minor, latest.currency)}*`,
        interactiveMode: 'text',
        order: latest
      };
    }

    return null;
  }

  /**
   * Sends an automated WhatsApp status update to the customer when an admin updates an order status.
   */
  async notifyCustomerOrderStatusUpdate({ tenant, order }) {
    if (!order || !order.customer_phone) return { sent: false };
    const statusMessages = {
      paid: `✅ Payment for order *${order.order_number}* is confirmed! Thank you.`,
      preparing: `👨‍🍳 Good news! Your order *${order.order_number}* from *${tenant?.name || 'us'}* is now being prepared.`,
      out_for_delivery: `🛵 Your order *${order.order_number}* is *out for delivery*! Please keep your phone nearby.`,
      completed: `🎉 Your order *${order.order_number}* has been marked *Completed*. Thank you for shopping with *${tenant?.name || 'us'}*!`,
      cancelled: `❌ Your order *${order.order_number}* has been cancelled. Reply here if you need any help.`
    };
    const msg = statusMessages[order.status];
    if (!msg) return { sent: false };

    let client = this.whatsappManager?.getClient(tenant.id);
    if (!client && this.whatsappManager && typeof this.whatsappManager.ensureClient === 'function') {
      client = await this.whatsappManager.ensureClient(tenant);
    }
    if (!client && tenant.id === 'default') client = this.whatsappClient;

    if (!client?.isConfigured?.()) return { sent: false };

    try {
      const res = await client.sendText(order.customer_phone, msg);
      if (order.conversation_id) {
        await this.db.saveMessage({
          conversationId: order.conversation_id,
          waMessageId: res?.waMessageId || null,
          direction: 'outbound',
          senderType: 'assistant',
          messageType: 'text',
          content: msg,
          deliveryStatus: 'sent'
        });
      }
      return { sent: true, waMessageId: res?.waMessageId || null };
    } catch (err) {
      logger.error({ tenantId: tenant.id, orderId: order.id, err: err.message }, 'Failed to notify customer of order status update');
      return { sent: false, error: err.message };
    }
  }
}

module.exports = {
  OrderService,
  findProductInCatalog,
  parseOrderItemsFromText,
  STATUS_LABELS
};
