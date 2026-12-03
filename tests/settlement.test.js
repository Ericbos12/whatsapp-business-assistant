const test = require('node:test');
const assert = require('node:assert/strict');
const { WELCOME_MESSAGE } = require('../src/config/constants');
const {
  BaileysWhatsAppClient,
  parseBaileysMessage,
  parseBaileysOwnerMessage
} = require('../src/modules/whatsapp/baileysClient');
const { MemoryStore } = require('../src/db/memoryStore');
const { createApp } = require('../src/app');

function createBaileysHarness() {
  process.env.NODE_ENV = 'test';
  process.env.AI_PROVIDER = 'fallback';
  process.env.DEVELOPER_WHATSAPP_NUMBER = '233200572859';
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const sent = [];
  const client = new BaileysWhatsAppClient({ authDir: '.auth-test', pairingPhoneNumber: '' });
  client.connected = true;
  client.sock = {
    user: { id: '233200572859:1@s.whatsapp.net' },
    async sendMessage(jid, payload) {
      const id = `baileys.out.${sent.length + 1}`;
      sent.push({ jid, text: payload.text, id });
      return { key: { id } };
    }
  };

  const db = new MemoryStore();
  const { services } = createApp({ db, whatsappClient: client });
  return { sent, client, db, services };
}

test('Auto-resumes silently after Eric and customer settle, then greets customer on their next message', async () => {
  const { sent, db, services } = createBaileysHarness();
  const customerJid = '233245000001@s.whatsapp.net';

  // 1. Customer starts chat & chooses "Something Else" -> handed over to Eric (paused)
  await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's1-in-1' },
      pushName: 'Kofi',
      message: { conversation: 'Hi' }
    })
  );
  await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's1-in-2' },
      pushName: 'Kofi',
      message: { conversation: '2' }
    })
  );

  let convs = await db.listConversations();
  assert.equal(convs[0].automation_paused, true);

  // 2. Eric chats manually with Kofi (still active — asking a question)
  const ownerQ = parseBaileysOwnerMessage({
    key: { remoteJid: customerJid, fromMe: true, id: 's1-own-1' },
    message: { conversation: 'Hey Kofi, what document do you need me to send?' }
  });
  await services.messageProcessor.processOwnerMessage(ownerQ);

  // Kofi answers Eric's question -> bot MUST stay paused and NOT interrupt!
  const sentBeforeMid = sent.length;
  const midRes = await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's1-in-3' },
      pushName: 'Kofi',
      message: { conversation: 'The project PDF from yesterday please' }
    })
  );
  assert.equal(midRes.paused, true);
  assert.equal(sent.length, sentBeforeMid);

  // 3. Eric sends it and wraps up: everything is sorted
  await services.messageProcessor.processOwnerMessage(
    parseBaileysOwnerMessage({
      key: { remoteJid: customerJid, fromMe: true, id: 's1-own-2' },
      message: { conversation: 'Sent! Glad everything is all sorted, take care!' }
    })
  );

  // 4. Kofi replies "Thanks Eric, bye!" -> bot stays politely silent AND auto-resumes for next time
  const sentBeforeThanks = sent.length;
  const thanksRes = await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's1-in-4' },
      pushName: 'Kofi',
      message: { conversation: 'Thanks Eric, bye!' }
    })
  );
  assert.equal(thanksRes.settled, true);
  assert.equal(thanksRes.autoResumed, true);
  assert.equal(thanksRes.replies.length, 0);
  assert.equal(sent.length, sentBeforeThanks);

  convs = await db.listConversations();
  assert.equal(convs[0].automation_paused, false);
  const unresolved = await db.listHandoverEvents({ onlyUnresolved: true });
  assert.equal(unresolved.length, 0);

  // 5. Later that same day, Kofi texts "Hi" -> bot immediately responds with screening prompt!
  const nextDayRes = await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's1-in-5' },
      pushName: 'Kofi',
      message: { conversation: 'Hi' }
    })
  );
  assert.equal(nextDayRes.replies[0], WELCOME_MESSAGE);
  assert.equal(nextDayRes.purposeStatus, 'pending');
});

test('Auto-resumes and replies immediately when owner sent the final closing message and customer returns later', async () => {
  const { db, services } = createBaileysHarness();
  const customerJid = '233245000002@s.whatsapp.net';

  // Handover triggered
  await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's2-in-1' },
      pushName: 'Ama',
      message: { conversation: 'Hello' }
    })
  );
  await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's2-in-2' },
      pushName: 'Ama',
      message: { conversation: 'I want to speak to the developer' }
    })
  );

  // Eric resolves and closes out the discussion
  await services.messageProcessor.processOwnerMessage(
    parseBaileysOwnerMessage({
      key: { remoteJid: customerJid, fromMe: true, id: 's2-own-1' },
      message: { conversation: "You're welcome Ama! Glad everything is sorted. Reach out anytime." }
    })
  );

  // Later, Ama texts "Hi" -> bot sees discussion was settled by Eric, auto-resumes & replies immediately!
  const freshRes = await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's2-in-3' },
      pushName: 'Ama',
      message: { conversation: 'Hi' }
    })
  );
  assert.equal(freshRes.replies[0], WELCOME_MESSAGE);
  assert.equal(freshRes.purposeStatus, 'pending');
  const convs = await db.listConversations();
  assert.equal(convs[0].automation_paused, false);
});

test('Auto-resumes paused conversation after inactivity threshold even without closing keywords', async () => {
  const { db, services } = createBaileysHarness();
  const customerJid = '233245000003@s.whatsapp.net';

  await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's3-in-1' },
      pushName: 'Yaw',
      message: { conversation: 'Hi' }
    })
  );
  await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's3-in-2' },
      pushName: 'Yaw',
      message: { conversation: '2' }
    })
  );

  // Simulate 14 hours of silence
  const convs = await db.listConversations();
  const fourteenHoursAgo = new Date(Date.now() - 14 * 3600 * 1000).toISOString();
  await db.updateConversation(convs[0].id, { last_message_at: fourteenHoursAgo });

  // Yaw texts "Good morning" the next day -> auto-resumes and sends screening prompt
  const nextRes = await services.messageProcessor.processIncomingMessage(
    parseBaileysMessage({
      key: { remoteJid: customerJid, fromMe: false, id: 's3-in-3' },
      pushName: 'Yaw',
      message: { conversation: 'Good morning' }
    })
  );
  assert.equal(nextRes.replies[0], WELCOME_MESSAGE);
  assert.equal(nextRes.purposeStatus, 'pending');
});

test('Baileys ignores bot-sent messages and random unknown contacts when tracking manual owner replies', async () => {
  const { client, db, services } = createBaileysHarness();

  // Bot sends a message -> must be recognized as bot-sent, NOT manual owner reply
  const out = await client.sendText('233245000009', 'Hello from bot');
  assert.equal(
    client.isBotSentMessage(
      { key: { id: out.waMessageId, remoteJid: '233245000009@s.whatsapp.net', fromMe: true } },
      'Hello from bot'
    ),
    true
  );

  // Owner manually texts a random contact with no existing conversation -> ignored, no customer created
  const res = await services.messageProcessor.processOwnerMessage(
    parseBaileysOwnerMessage({
      key: { remoteJid: '233249999999@s.whatsapp.net', fromMe: true, id: 'own-random-1' },
      message: { conversation: 'Hey mom, on my way home' }
    })
  );
  assert.equal(res.ignored, true);
  assert.equal((await db.listConversations()).length, 0);
});
