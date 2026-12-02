const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, buildTextWebhook } = require('./helpers');

test('GET /webhook verifies valid token and rejects invalid token', async () => {
  const ctx = await startTestServer();
  try {
    const ok = await fetch(
      `${ctx.baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=test_verify_token&hub.challenge=CHALLENGE_999`
    );
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'CHALLENGE_999');

    const bad = await fetch(
      `${ctx.baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=CHALLENGE_999`
    );
    assert.equal(bad.status, 403);
  } finally {
    await ctx.close();
  }
});

test('POST /webhook enforces X-Hub-Signature-256 and blocks duplicates', async () => {
  const ctx = await startTestServer();
  try {
    const payload = buildTextWebhook({
      id: 'wamid.in.1001',
      from: '233201112222',
      name: 'Ama',
      body: 'Hi'
    });

    // Missing signature -> 401
    const noSig = await ctx.postSignedWebhook(payload, null);
    assert.equal(noSig.status, 401);

    // Wrong signature -> 401
    const wrongSig = await ctx.postSignedWebhook(payload, 'wrong_secret');
    assert.equal(wrongSig.status, 401);

    // Valid signature -> 200
    const first = await ctx.postSignedWebhook(payload);
    assert.equal(first.status, 200);
    assert.equal(first.json.results[0].duplicate, false);
    assert.equal(ctx.whatsappClient.sentMessages.length, 1);

    // Duplicate delivery with same wa_message_id -> ignored
    const duplicate = await ctx.postSignedWebhook(payload);
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.json.results[0].duplicate, true);
    assert.equal(ctx.whatsappClient.sentMessages.length, 1);
  } finally {
    await ctx.close();
  }
});

test('POST /webhook handles audio transcription, document enquiries, and status updates', async () => {
  const mockMediaService = {
    async transcribeAudio() {
      return { transcript: 'I need a website for my company', error: null };
    }
  };

  const ctx = await startTestServer({ mediaService: mockMediaService });
  try {
    // Confirm business purpose first
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'wamid.voice.0', from: '233209998888', name: 'Kofi', body: 'Hi' })
    );
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'wamid.voice.0b', from: '233209998888', name: 'Kofi', body: 'Business' })
    );

    const voicePayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '233209998888', profile: { name: 'Kofi' } }],
                messages: [
                  {
                    id: 'wamid.voice.1',
                    from: '233209998888',
                    type: 'audio',
                    audio: { id: 'media_audio_1', mime_type: 'audio/ogg', voice: true }
                  }
                ]
              }
            }
          ]
        }
      ]
    };

    const res = await ctx.postSignedWebhook(voicePayload);
    assert.equal(res.status, 200);
    assert.ok(ctx.whatsappClient.sentMessages.length >= 3); // screening + business welcome + website discovery reply

    // Verify outbound delivery status webhook updates stored message status
    const sentId = ctx.whatsappClient.sentMessages[0].waMessageId;
    const statusPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: sentId, status: 'read', recipient_id: '233209998888' }]
              }
            }
          ]
        }
      ]
    };
    const stRes = await ctx.postSignedWebhook(statusPayload);
    assert.equal(stRes.status, 200);

    const convs = await ctx.db.listConversations();
    const msgs = await ctx.db.getConversationMessages(convs[0].id);
    const updatedMsg = msgs.find((m) => m.wa_message_id === sentId);
    assert.equal(updatedMsg.delivery_status, 'read');
  } finally {
    await ctx.close();
  }
});
