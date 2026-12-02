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
