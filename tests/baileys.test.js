const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BaileysWhatsAppClient,
  parseBaileysMessage
} = require('../src/modules/whatsapp/baileysClient');
const { MemoryStore } = require('../src/db/memoryStore');
const { createApp } = require('../src/app');
const { WELCOME_MESSAGE } = require('../src/config/constants');

test('parseBaileysMessage parses private chats and ignores groups, self, and status broadcasts', () => {
  // Group chat ignored
  assert.equal(
    parseBaileysMessage({
      key: { remoteJid: '120363012345@g.us', fromMe: false, id: 'g1' },
      message: { conversation: 'Hello group' }
    }),
    null
  );

  // Status broadcast ignored
  assert.equal(
    parseBaileysMessage({
      key: { remoteJid: 'status@broadcast', fromMe: false, id: 's1' },
      message: { conversation: 'My status' }
    }),
    null
  );

  // Outbound self message ignored
  assert.equal(
    parseBaileysMessage({
      key: { remoteJid: '233201234567@s.whatsapp.net', fromMe: true, id: 'm0' },
      message: { conversation: 'Sent by me' }
    }),
    null
  );

  // Private customer text message parsed cleanly
  const parsed = parseBaileysMessage({
    key: { remoteJid: '233201234567@s.whatsapp.net', fromMe: false, id: 'm1' },
    pushName: 'Kofi',
    message: { conversation: 'I need a website for my shop' }
  });
  assert.equal(parsed.from, '233201234567');
  assert.equal(parsed.senderName, 'Kofi');
  assert.equal(parsed.type, 'text');
  assert.equal(parsed.text, 'I need a website for my shop');

  // LID addressing with remoteJidAlt resolves phone cleanly
  const lidParsed = parseBaileysMessage({
    key: {
      remoteJid: '183975561699517@lid',
      remoteJidAlt: '233200572859@s.whatsapp.net',
      fromMe: false,
      id: 'm2'
    },
    pushName: 'Eric',
    message: { extendedTextMessage: { text: 'Hello!' } }
  });
  assert.equal(lidParsed.from, '233200572859');
  assert.equal(lidParsed.replyJid, '183975561699517@lid');

  // WhatsApp Status reply with nested ephemeral wrapper is parsed and flagged as isStatusReply
  const statusReply = parseBaileysMessage({
    key: { remoteJid: '233241266117@s.whatsapp.net', fromMe: false, id: 'm-status-1' },
    pushName: 'Michael',
    message: {
      ephemeralMessage: {
        message: {
          extendedTextMessage: {
            text: 'Demo',
            contextInfo: {
              remoteJid: 'status@broadcast'
            }
          }
        }
      }
    }
  });
  assert.equal(statusReply.from, '233241266117');
  assert.equal(statusReply.text, 'Demo');
  assert.equal(statusReply.isStatusReply, true);
});

test('BaileysWhatsAppClient integrates end-to-end with MessageProcessor and developer handover', async () => {
  process.env.NODE_ENV = 'test';
  process.env.AI_PROVIDER = 'fallback';
  process.env.DEVELOPER_WHATSAPP_NUMBER = '233200572859';
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const sent = [];
  const client = new BaileysWhatsAppClient({ authDir: '.auth-test', pairingPhoneNumber: '' });
  client.connected = true;
  client.sock = {
    async sendMessage(jid, payload) {
      const id = `baileys.out.${sent.length + 1}`;
      sent.push({ jid, text: payload.text, id });
      return { key: { id } };
    }
  };

  const db = new MemoryStore();
  const { services } = createApp({ db, whatsappClient: client });

  // 1. First contact receives screening welcome message (Business Purpose vs Something Else)
  const incoming1 = parseBaileysMessage({
    key: { remoteJid: '233241111111@s.whatsapp.net', fromMe: false, id: 'b-in-1' },
    pushName: 'Nana',
    message: { conversation: 'Hi' }
  });
  await services.messageProcessor.processIncomingMessage(incoming1);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, '233241111111@s.whatsapp.net');
  assert.ok(sent[0].text.startsWith(WELCOME_MESSAGE));
  assert.match(sent[0].text, /1\. Business Purpose/);
  assert.match(sent[0].text, /2\. Something Else/);

  // 2. Replying "1" confirms business purpose and shows quick service options
  const incomingBiz = parseBaileysMessage({
    key: { remoteJid: '233241111111@s.whatsapp.net', fromMe: false, id: 'b-in-1b' },
    pushName: 'Nana',
    message: { conversation: '1' }
  });
  await services.messageProcessor.processIncomingMessage(incomingBiz);
  assert.match(sent[1].text, /1\. WhatsApp Chatbot/);

  // 3. Replying "3" triggers verified handover directly to developer over Baileys
  const incoming2 = parseBaileysMessage({
    key: { remoteJid: '233241111111@s.whatsapp.net', fromMe: false, id: 'b-in-2' },
    pushName: 'Nana',
    message: { conversation: '3' }
  });
  const res2 = await services.messageProcessor.processIncomingMessage(incoming2);

  assert.equal(res2.handover.notificationConfirmed, true);
  assert.equal(res2.handover.channel, 'whatsapp');
  const devAlert = sent.find((m) => m.jid === '233200572859@s.whatsapp.net');
  assert.ok(devAlert, 'Expected handover alert delivered to developer via Baileys');
  assert.match(devAlert.text, /Nana/);
});

test('BaileysWhatsAppClient defaults pairing code expiry to 5 minutes, passes qrTimeout, and expires cleanly', async () => {
  const prevTtl = process.env.PAIRING_CODE_TTL_MS;
  delete process.env.PAIRING_CODE_TTL_MS;

  try {
    const client = new BaileysWhatsAppClient({ authDir: '.auth-test-ttl', pairingPhoneNumber: '' });
    assert.equal(client.pairingCodeTtlMs, 5 * 60 * 1000);

    // Verify connectSocket passes qrTimeout: 300000 to makeWASocket
    let capturedSocketConfig = null;
    client.loadAuthState = async () => ({
      state: { creds: { registered: false } },
      saveCreds: () => {}
    });
    client.baileys = {
      makeWASocket: (cfg) => {
        capturedSocketConfig = cfg;
        return {
          ev: { on: () => {} },
          end: () => {},
          requestPairingCode: async () => 'ABCD1234'
        };
      },
      DisconnectReason: { loggedOut: 401 },
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
      Browsers: { ubuntu: (name) => ['Ubuntu', name, '1.0'] }
    };

    await client.connectSocket();
    assert.equal(capturedSocketConfig.qrTimeout, 5 * 60 * 1000);

    const before = Date.now();
    const code = await client.requestPairingCodeOnSocket(client.sock, '233200572859');
    assert.equal(code, 'ABCD-1234');

    const status = client.getConnectionStatus();
    assert.equal(status.pairingCode, 'ABCD-1234');
    assert.equal(status.pairingCodeTtlMs, 5 * 60 * 1000);
    assert.ok(status.pairingCodeExpiresAt);
    const expiryDelta = Date.parse(status.pairingCodeExpiresAt) - before;
    assert.ok(expiryDelta >= 5 * 60 * 1000 - 100 && expiryDelta <= 5 * 60 * 1000 + 2000);
    assert.ok(status.pairingCodeRemainingMs > 4 * 60 * 1000);

    await client.stop();
    assert.equal(client.getConnectionStatus().pairingCode, null);

    // Fast-expiring client verifies automatic expiration & status pruning
    const shortClient = new BaileysWhatsAppClient({
      authDir: '.auth-test-short-ttl',
      pairingPhoneNumber: '',
      pairingCodeTtlMs: 40
    });
    const shortSock = { requestPairingCode: async () => 'WXYZ5678' };
    await shortClient.requestPairingCodeOnSocket(shortSock, '233200572859');
    assert.equal(shortClient.getConnectionStatus().pairingCode, 'WXYZ-5678');

    await new Promise((resolve) => setTimeout(resolve, 75));
    const expiredStatus = shortClient.getConnectionStatus();
    assert.equal(expiredStatus.pairingCode, null);
    assert.equal(expiredStatus.pairingCodeExpiresAt, null);
    assert.equal(expiredStatus.pairingCodeRemainingMs, 0);
  } finally {
    if (prevTtl === undefined) delete process.env.PAIRING_CODE_TTL_MS;
    else process.env.PAIRING_CODE_TTL_MS = prevTtl;
  }
});

test('BaileysWhatsAppClient.sendImage sends validated https images and blocks unsafe SSRF URLs', async () => {
  const { sanitizeImageUrl } = require('../src/utils/sanitize');
  assert.equal(sanitizeImageUrl('https://images.unsplash.com/photo-123.jpg'), 'https://images.unsplash.com/photo-123.jpg');
  assert.equal(sanitizeImageUrl('http://example.com/pic.jpg'), null);
  assert.equal(sanitizeImageUrl('https://localhost/secret.png'), null);
  assert.equal(sanitizeImageUrl('https://127.0.0.1/secret.png'), null);
  assert.equal(sanitizeImageUrl('https://169.254.169.254/latest/meta-data/'), null);
  assert.equal(sanitizeImageUrl('https://192.168.1.10/img.jpg'), null);

  const sentPayloads = [];
  const client = new BaileysWhatsAppClient({ authDir: '.auth-test-img', pairingPhoneNumber: '' });
  client.connected = true;
  client.sock = {
    async sendMessage(jid, payload) {
      sentPayloads.push({ jid, payload });
      return { key: { id: 'baileys.img.1' } };
    }
  };

  const mockHttp = {
    async get() {
      return {
        headers: { 'content-type': 'image/jpeg' },
        data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
      };
    }
  };

  const res = await client.sendImage(
    '233241266117',
    'https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=800&q=80',
    'Classic Sneakers — GHS 350',
    { httpClient: mockHttp }
  );
  assert.equal(res.waMessageId, 'baileys.img.1');
  assert.equal(sentPayloads.length, 1);
  assert.ok(Buffer.isBuffer(sentPayloads[0].payload.image));
  assert.equal(sentPayloads[0].payload.caption, 'Classic Sneakers — GHS 350');
  assert.equal(sentPayloads[0].payload.mimetype, 'image/jpeg');

  await assert.rejects(
    () => client.sendImage('233241266117', 'http://127.0.0.1/admin.png', 'bad', { httpClient: mockHttp }),
    /Invalid or unsafe image URL/i
  );
});
