const { MemoryStore } = require('../src/db/memoryStore');
const { createApp } = require('../src/app');
const { computeWebhookSignature } = require('../src/middleware/webhookSignature');

class MockWhatsAppClient {
  constructor({ configured = true, failSend = false } = {}) {
    this.configured = configured;
    this.failSend = failSend;
    this.sentMessages = [];
    this.readReceipts = [];
    this.counter = 0;
  }

  isConfigured() {
    return this.configured;
  }

  async sendText(to, body) {
    if (this.failSend) throw new Error('Simulated WhatsApp API outage');
    this.counter += 1;
    const waMessageId = `wamid.out.${this.counter}`;
    this.sentMessages.push({ kind: 'text', to, body, waMessageId });
    return { waMessageId };
  }

  async sendImage(to, imageUrl, caption = '') {
    if (this.failSend) throw new Error('Simulated WhatsApp API outage');
    this.counter += 1;
    const waMessageId = `wamid.img.${this.counter}`;
    this.sentMessages.push({ kind: 'image', to, imageUrl, caption, body: caption, waMessageId });
    return { waMessageId };
  }

  async sendInteractiveButtons(to, body, buttons) {
    if (this.failSend) throw new Error('Simulated WhatsApp API outage');
    this.counter += 1;
    const waMessageId = `wamid.btn.${this.counter}`;
    this.sentMessages.push({ kind: 'buttons', to, body, buttons, waMessageId });
    return { waMessageId };
  }

  async sendInteractiveList(to, options) {
    if (this.failSend) throw new Error('Simulated WhatsApp API outage');
    this.counter += 1;
    const waMessageId = `wamid.list.${this.counter}`;
    this.sentMessages.push({ kind: 'list', to, ...options, waMessageId });
    return { waMessageId };
  }

  async sendInteractiveCtaUrl(to, options) {
    if (this.failSend) throw new Error('Simulated WhatsApp API outage');
    this.counter += 1;
    const waMessageId = `wamid.cta.${this.counter}`;
    this.sentMessages.push({ kind: 'cta_url', to, ...options, waMessageId });
    return { waMessageId };
  }

  async markRead(waMessageId) {
    this.readReceipts.push(waMessageId);
  }
}

function buildTextWebhook({ id, from, name = 'Test Client', body }) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_TEST',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              contacts: [{ wa_id: from, profile: { name } }],
              messages: [
                {
                  from,
                  id,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body }
                }
              ]
            }
          }
        ]
      }
    ]
  };
}

async function startTestServer(options = {}) {
  process.env.NODE_ENV = 'test';
  process.env.STORAGE_MODE = 'memory';
  process.env.WHATSAPP_VERIFY_TOKEN = 'test_verify_token';
  process.env.WHATSAPP_APP_SECRET = 'test_app_secret';
  process.env.WHATSAPP_VERIFY_SIGNATURE = 'true';
  process.env.ADMIN_API_KEY = 'test_admin_key_123';
  process.env.AI_PROVIDER = 'fallback';
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.DEVELOPER_WHATSAPP_NUMBER;
  delete process.env.NOTIFICATION_WEBHOOK_URL;
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_TO;

  if (options.env) {
    Object.assign(process.env, options.env);
  }

  const db = options.db || new MemoryStore();
  const whatsappClient = options.whatsappClient || new MockWhatsAppClient();
  const { app, services } = createApp({
    db,
    whatsappClient,
    whatsappManager: options.whatsappManager,
    aiService: options.aiService,
    notificationService: options.notificationService,
    mediaService: options.mediaService,
    paymentService: options.paymentService,
    orderService: options.orderService
  });

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function postSignedWebhook(payload, secretOverride = process.env.WHATSAPP_APP_SECRET) {
    const raw = JSON.stringify(payload);
    const headers = { 'Content-Type': 'application/json' };
    if (secretOverride !== null) {
      headers['X-Hub-Signature-256'] = computeWebhookSignature(raw, secretOverride);
    }
    const res = await fetch(`${baseUrl}/webhook?sync=true`, {
      method: 'POST',
      headers,
      body: raw
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, text, json };
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
  }

  return { baseUrl, db, whatsappClient, services, postSignedWebhook, close };
}

module.exports = {
  MockWhatsAppClient,
  buildTextWebhook,
  startTestServer
};
