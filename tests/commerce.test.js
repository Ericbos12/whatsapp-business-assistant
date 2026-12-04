const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { MockWhatsAppClient, startTestServer } = require('./helpers');
const { MemoryStore } = require('../src/db/memoryStore');
const { BaileysSessionManager } = require('../src/modules/whatsapp/baileysManager');
const { PaystackProvider } = require('../src/modules/payments/paystackProvider');
const { PaymentService } = require('../src/modules/payments/paymentService');
const { NotificationService } = require('../src/modules/notification/notificationService');

function signPaystack(rawBody, secretKey) {
  return crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
}

function buildMetaWebhook({ phoneNumberId, id, from, name = 'Ama Mensah', type = 'text', body = '', interactive = null }) {
  const msg = {
    from,
    id,
    timestamp: String(Math.floor(Date.now() / 1000)),
    type
  };
  if (type === 'text') msg.text = { body };
  if (type === 'interactive') msg.interactive = interactive;

  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_MULTI',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '233200000000',
                phone_number_id: phoneNumberId
              },
              contacts: [{ wa_id: from, profile: { name } }],
              messages: [msg]
            }
          }
        ]
      }
    ]
  };
}

class MockPaystackHttp {
  constructor() {
    this.calls = [];
    this.nextChargeStatus = 'pay_offline';
    this.nextOtpStatus = 'success';
  }

  async post(url, payload, config) {
    this.calls.push({ method: 'POST', url, payload, headers: config?.headers });
    if (url.endsWith('/transaction/initialize')) {
      return {
        data: {
          status: true,
          message: 'Authorization URL created',
          data: {
            authorization_url: `https://checkout.paystack.com/mock_${payload.reference}`,
            access_code: 'acc_mock_123',
            reference: payload.reference
          }
        }
      };
    }
    if (url.endsWith('/charge')) {
      return {
        data: {
          status: true,
          message: 'Charge attempted',
          data: {
            reference: payload.reference,
            status: this.nextChargeStatus,
            display_text:
              this.nextChargeStatus === 'send_otp'
                ? 'Please enter the OTP sent to your Telecel number.'
                : 'Please complete the authorization prompt on your mobile phone.'
          }
        }
      };
    }
    if (url.endsWith('/charge/submit_otp')) {
      return {
        data: {
          status: true,
          message: 'OTP submitted',
          data: {
            reference: payload.reference,
            status: this.nextOtpStatus,
            display_text: 'Charge successful'
          }
        }
      };
    }
    throw new Error(`Unexpected Paystack POST URL: ${url}`);
  }
}

test('Multi-tenant Meta Cloud API: end-to-end ordering, Paystack Payment Link CTA, verified webhook receipt, stock deduction & owner alert', async () => {
  const db = new MemoryStore();
  const mockPaystackHttp = new MockPaystackHttp();
  const paystackProvider = new PaystackProvider({ httpClient: mockPaystackHttp });

  const tenantClients = new Map();
  const whatsappManager = new BaileysSessionManager({
    db,
    autoStartSockets: false,
    clientFactory: (tenant) => {
      const c = new MockWhatsAppClient();
      tenantClients.set(tenant.id, c);
      return c;
    }
  });

  const notificationService = new NotificationService({ whatsappManager });
  const paymentService = new PaymentService({
    db,
    providers: { paystack: paystackProvider },
    whatsappManager,
    notificationService
  });

  const srv = await startTestServer({
    db,
    whatsappManager,
    notificationService,
    paymentService,
    env: {
      PUBLIC_BASE_URL: 'https://bot.example.com'
    }
  });

  try {
    // 1. Create two isolated client shops on separate Meta Phone Number IDs via Master Admin API
    const createShopA = await fetch(`${srv.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': 'test_admin_key_123'
      },
      body: JSON.stringify({
        id: 'mama-jollof',
        name: 'Mama Jollof Kitchen',
        owner_name: 'Abena',
        whatsapp_provider: 'cloud_api',
        meta_phone_number_id: 'META_PHONE_A',
        meta_access_token: 'secret_meta_token_a',
        commerce_enabled: true,
        currency: 'GHS',
        delivery_fee: 20,
        paystack_secret_key: 'sk_test_mama_jollof_secret',
        paystack_public_key: 'pk_test_mama_jollof_public',
        order_alert_phone: '233240000999',
        auto_generate: false
      })
    });
    assert.equal(createShopA.status, 201);
    const shopAData = await createShopA.json();
    const shopAKey = shopAData.tenant.admin_api_key;

    // Secrets must NEVER be leaked back in API responses
    assert.equal(shopAData.tenant.meta_access_token, undefined);
    assert.equal(shopAData.tenant.paystack_secret_key, undefined);
    assert.equal(shopAData.tenant.has_meta_access_token, true);
    assert.equal(shopAData.tenant.has_paystack_secret_key, true);

    const createShopB = await fetch(`${srv.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': 'test_admin_key_123'
      },
      body: JSON.stringify({
        id: 'kicks-hub',
        name: 'Kicks Hub Accra',
        owner_name: 'Kojo',
        whatsapp_provider: 'cloud_api',
        meta_phone_number_id: 'META_PHONE_B',
        commerce_enabled: true,
        currency: 'GHS',
        paystack_secret_key: 'sk_test_kicks_secret',
        auto_generate: false
      })
    });
    assert.equal(createShopB.status, 201);

    // 2. Seed products for Mama Jollof using Mama Jollof's scoped Client Admin Key
    const prod1Res = await fetch(`${srv.baseUrl}/api/admin/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': shopAKey },
      body: JSON.stringify({
        sku: 'jollof-chicken',
        name: 'Jollof Rice',
        category: 'Meals',
        price: 60.0,
        stock_quantity: 10,
        description: 'Smoky party jollof with grilled chicken'
      })
    });
    assert.equal(prod1Res.status, 201);
    const { product: jollof } = await prod1Res.json();
    assert.equal(jollof.price_minor, 6000);

    const prod2Res = await fetch(`${srv.baseUrl}/api/admin/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': shopAKey },
      body: JSON.stringify({
        sku: 'sobolo',
        name: 'Sobolo',
        category: 'Drinks',
        price: 15.0,
        stock_quantity: 25
      })
    });
    assert.equal(prod2Res.status, 201);

    // 3. Customer sends "menu" to META_PHONE_A -> routed strictly to mama-jollof & receives Meta Interactive List
    const menuRes = await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_PHONE_A',
        id: 'wamid.shopA.1',
        from: '233241111222',
        body: 'menu'
      })
    );
    assert.equal(menuRes.status, 200);
    const clientA = tenantClients.get('mama-jollof');
    const clientB = tenantClients.get('kicks-hub');
    assert.ok(clientA, 'Mama Jollof client should be initialized');
    assert.equal(clientA.sentMessages.length, 1);
    assert.equal(clientA.sentMessages[0].kind, 'list');
    assert.equal(clientB.sentMessages.length, 0, 'Kicks Hub must remain completely isolated');

    // 4. Customer orders in natural language with delivery location -> exact server-calculated total + Payment Buttons
    const orderRes = await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_PHONE_A',
        id: 'wamid.shopA.2',
        from: '233241111222',
        body: 'I want 2 Jollof Rice and 1 Sobolo deliver to East Legon'
      })
    );
    assert.equal(orderRes.status, 200);
    const summaryMsg = clientA.sentMessages[1];
    assert.equal(summaryMsg.kind, 'buttons');
    // 2 * 60 + 1 * 15 + 20 delivery = GHS 155.00
    assert.match(summaryMsg.body, /GHS 155\.00/);
    assert.match(summaryMsg.body, /East Legon/);
    assert.ok(summaryMsg.buttons.some((b) => b.id === 'pay_method_link'));
    assert.ok(summaryMsg.buttons.some((b) => b.id === 'pay_method_momo'));

    // 5. Customer taps "Pay via Link" -> Paystack initialize called & Meta CTA URL Button sent!
    const linkTapRes = await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_PHONE_A',
        id: 'wamid.shopA.3',
        from: '233241111222',
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'pay_method_link', title: 'Pay via Link' }
        }
      })
    );
    assert.equal(linkTapRes.status, 200);
    const ctaMsg = clientA.sentMessages[2];
    assert.equal(ctaMsg.kind, 'cta_url');
    assert.match(ctaMsg.url, /^https:\/\/checkout\.paystack\.com\/mock_PAY-/);
    assert.equal(mockPaystackHttp.calls.length, 1);
    assert.equal(mockPaystackHttp.calls[0].payload.amount, 15500);
    assert.equal(mockPaystackHttp.calls[0].payload.currency, 'GHS');

    const ordersAfterLink = await db.listOrders({ tenantId: 'mama-jollof' });
    assert.equal(ordersAfterLink.length, 1);
    const order = ordersAfterLink[0];
    assert.equal(order.status, 'awaiting_payment');
    assert.equal(order.payment_status, 'pending');
    assert.equal(order.total_minor, 15500);

    // 6a. Reject forged Paystack webhook with wrong signature
    const paystackPayload = {
      event: 'charge.success',
      data: {
        id: 900100,
        status: 'success',
        reference: order.payment_reference,
        amount: 15500,
        currency: 'GHS',
        paid_at: new Date().toISOString(),
        metadata: { tenant_id: 'mama-jollof', order_id: order.id }
      }
    };
    const rawPaystack = JSON.stringify(paystackPayload);
    const badSigRes = await fetch(`${srv.baseUrl}/webhooks/paystack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': 'bad_signature_hex'
      },
      body: rawPaystack
    });
    assert.equal(badSigRes.status, 401);

    // 6b. Reject underpaid amount tampering even with valid signature
    const underpaidPayload = {
      ...paystackPayload,
      data: { ...paystackPayload.data, id: 900101, amount: 500 }
    };
    const rawUnderpaid = JSON.stringify(underpaidPayload);
    const underpaidRes = await fetch(`${srv.baseUrl}/webhooks/paystack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': signPaystack(rawUnderpaid, 'sk_test_mama_jollof_secret')
      },
      body: rawUnderpaid
    });
    assert.equal(underpaidRes.status, 200);
    const underpaidJson = await underpaidRes.json();
    assert.equal(underpaidJson.reason, 'amount_mismatch');
    assert.equal((await db.getOrderById(order.id)).payment_status, 'pending');

    // 6c. Valid signed Paystack charge.success -> marks paid, deducts stock, sends customer receipt + owner alert!
    const validPayRes = await fetch(`${srv.baseUrl}/webhooks/paystack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': signPaystack(rawPaystack, 'sk_test_mama_jollof_secret')
      },
      body: rawPaystack
    });
    assert.equal(validPayRes.status, 200);
    const validPayJson = await validPayRes.json();
    assert.equal(validPayJson.handled, true);
    assert.equal(validPayJson.customerNotified, true);
    assert.equal(validPayJson.ownerNotification.confirmed, true);

    const paidOrder = await db.getOrderById(order.id);
    assert.equal(paidOrder.status, 'paid');
    assert.equal(paidOrder.payment_status, 'paid');

    // Stock decremented from 10 -> 8 for Jollof Rice
    const updatedJollof = await db.getProductById(jollof.id);
    assert.equal(updatedJollof.stock_quantity, 8);

    // Customer received receipt AND owner (233240000999) received Paid Order alert
    const customerReceipt = clientA.sentMessages.find(
      (m) => m.to === '233241111222' && /Payment Received/i.test(m.body || '')
    );
    const ownerAlert = clientA.sentMessages.find(
      (m) => m.to === '233240000999' && /PAID ORDER RECEIVED/i.test(m.body || '')
    );
    assert.ok(customerReceipt, 'Customer must receive automatic WhatsApp payment receipt');
    assert.ok(ownerAlert, 'Owner must receive automatic Paid Order alert');

    // 6d. Duplicate Paystack webhook is idempotently ignored
    const dupRes = await fetch(`${srv.baseUrl}/webhooks/paystack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': signPaystack(rawPaystack, 'sk_test_mama_jollof_secret')
      },
      body: rawPaystack
    });
    assert.equal(dupRes.status, 200);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.duplicate, true);
    assert.equal((await db.getProductById(jollof.id)).stock_quantity, 8, 'Stock must not decrement twice');

    // 7. Admin updates order to out_for_delivery -> customer automatically notified on WhatsApp!
    const statusPatchRes = await fetch(`${srv.baseUrl}/api/admin/orders/${order.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': shopAKey },
      body: JSON.stringify({ status: 'out_for_delivery' })
    });
    assert.equal(statusPatchRes.status, 200);
    const statusPatchJson = await statusPatchRes.json();
    assert.equal(statusPatchJson.order.status, 'out_for_delivery');
    assert.equal(statusPatchJson.customerNotification.sent, true);

    const deliveryUpdateMsg = clientA.sentMessages.find(
      (m) => m.to === '233241111222' && /out for delivery/i.test(m.body || '')
    );
    assert.ok(deliveryUpdateMsg, 'Customer must be notified when admin updates order to out_for_delivery');

    // 8. Checkout callback page renders cleanly
    const cbRes = await fetch(`${srv.baseUrl}/payments/callback?order=${order.order_number}`);
    assert.equal(cbRes.status, 200);
    const cbHtml = await cbRes.text();
    assert.match(cbHtml, new RegExp(order.order_number));
  } finally {
    await srv.close();
  }
});

test('Direct Mobile Money prompt flow (interactive product tap -> Direct MoMo -> OTP -> paid confirmation)', async () => {
  const db = new MemoryStore();
  const mockPaystackHttp = new MockPaystackHttp();
  mockPaystackHttp.nextChargeStatus = 'send_otp';
  mockPaystackHttp.nextOtpStatus = 'success';

  const paystackProvider = new PaystackProvider({ httpClient: mockPaystackHttp });
  const tenantClients = new Map();
  const whatsappManager = new BaileysSessionManager({
    db,
    autoStartSockets: false,
    clientFactory: (tenant) => {
      const c = new MockWhatsAppClient();
      tenantClients.set(tenant.id, c);
      return c;
    }
  });
  const notificationService = new NotificationService({ whatsappManager });
  const paymentService = new PaymentService({
    db,
    providers: { paystack: paystackProvider },
    whatsappManager,
    notificationService
  });

  const srv = await startTestServer({
    db,
    whatsappManager,
    notificationService,
    paymentService
  });

  try {
    const tenant = await db.createTenant({
      id: 'fresh-bakery',
      name: 'Fresh Bakery',
      owner_name: 'Yaw',
      whatsapp_provider: 'cloud_api',
      meta_phone_number_id: 'META_BAKERY_1',
      commerce_enabled: true,
      currency: 'GHS',
      delivery_fee_minor: 0,
      paystack_secret_key: 'sk_test_bakery_secret',
      order_alert_phone: '233200001111'
    });
    const cake = await db.upsertProduct({
      tenantId: tenant.id,
      sku: 'choco-cake',
      name: 'Chocolate Cake',
      price_minor: 12000,
      stock_quantity: 5
    });

    // 1. Customer taps product directly from Interactive List (`prod_<id>`)
    await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_BAKERY_1',
        id: 'wamid.bak.1',
        from: '233201234567',
        type: 'interactive',
        interactive: {
          type: 'list_reply',
          list_reply: { id: `prod_${cake.id}`, title: 'Chocolate Cake' }
        }
      })
    );

    // 2. Customer taps "Checkout & Pay"
    await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_BAKERY_1',
        id: 'wamid.bak.2',
        from: '233201234567',
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'order_checkout', title: 'Checkout & Pay' }
        }
      })
    );

    // 3. Customer taps "Direct MoMo Prompt" -> bot asks for MoMo number
    await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_BAKERY_1',
        id: 'wamid.bak.3',
        from: '233201234567',
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'pay_method_momo', title: 'Direct MoMo Prompt' }
        }
      })
    );

    // 4. Customer replies with Telecel number "0201234567" -> Paystack /charge called with provider 'vod' -> asks for OTP
    await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_BAKERY_1',
        id: 'wamid.bak.4',
        from: '233201234567',
        body: '0201234567'
      })
    );

    const chargeCall = mockPaystackHttp.calls.find((c) => c.url.endsWith('/charge'));
    assert.ok(chargeCall, 'Paystack /charge endpoint must be called');
    assert.equal(chargeCall.payload.mobile_money.phone, '0201234567');
    assert.equal(chargeCall.payload.mobile_money.provider, 'vod');

    const [pendingOrder] = await db.listOrders({ tenantId: tenant.id });
    assert.equal(pendingOrder.payment_status, 'awaiting_otp');

    // 5. Customer replies with 6-digit OTP -> Paystack /charge/submit_otp called -> paid immediately + stock reduced!
    await srv.postSignedWebhook(
      buildMetaWebhook({
        phoneNumberId: 'META_BAKERY_1',
        id: 'wamid.bak.5',
        from: '233201234567',
        body: '654321'
      })
    );

    const otpCall = mockPaystackHttp.calls.find((c) => c.url.endsWith('/charge/submit_otp'));
    assert.ok(otpCall, 'Paystack /charge/submit_otp must be called');
    assert.equal(otpCall.payload.otp, '654321');

    const finalOrder = await db.getOrderById(pendingOrder.id);
    assert.equal(finalOrder.status, 'paid');
    assert.equal(finalOrder.payment_status, 'paid');
    assert.equal((await db.getProductById(cake.id)).stock_quantity, 4);
  } finally {
    await srv.close();
  }
});

test('One-Box /api/admin/train-bot extracts welcome message, knowledge base, and priced products from a single plain-English box', async () => {
  const srv = await startTestServer();
  try {
    const brainText = [
      'Welcome message: Hello! Welcome to Accra Grill House in Osu! What can we prepare for you today?',
      'Working hours: Monday to Sunday, 10am to 10pm.',
      'Menu:',
      '- Tilapia & Banku - GHS 85',
      '- Jollof & Chicken - GHS 60',
      '- Fresh Sobolo - GHS 15'
    ].join('\n');

    const res = await fetch(`${srv.baseUrl}/api/admin/train-bot`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': 'test_admin_key_123'
      },
      body: JSON.stringify({
        name: 'Accra Grill House',
        owner_name: 'Kofi',
        brain_text: brainText,
        purpose_screening_enabled: false
      })
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.tenant.brain_text, brainText);
    assert.match(json.tenant.welcome_message, /Welcome to Accra Grill House/i);
    assert.ok(json.summary.knowledgeItemsUpdated >= 2);
    assert.equal(json.summary.productsExtracted, 3);

    const prodsRes = await fetch(`${srv.baseUrl}/api/admin/products`, {
      headers: { 'X-Admin-Key': 'test_admin_key_123' }
    });
    const { products } = await prodsRes.json();
    assert.equal(products.length, 3);
    assert.ok(products.some((p) => p.name === 'Tilapia & Banku' && p.price_minor === 8500));
    assert.ok(products.some((p) => p.name === 'Fresh Sobolo' && p.price_minor === 1500));
  } finally {
    await srv.close();
  }
});
