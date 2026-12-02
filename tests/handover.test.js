const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, buildTextWebhook } = require('./helpers');

test('Human handover confirms notification ONLY when developer channel succeeds and pauses bot', async () => {
  const ctx = await startTestServer({
    env: { DEVELOPER_WHATSAPP_NUMBER: '233200572859' }
  });

  try {
    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'ho-0',
        from: '233206000006',
        name: 'Kwame',
        body: 'Hi'
      })
    );

    const res = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'ho-1',
        from: '233206000006',
        name: 'Kwame',
        body: 'I want to speak to the developer directly'
      })
    );
    assert.equal(res.status, 200);
    assert.equal(res.json.results[0].handover.notificationConfirmed, true);
    assert.equal(res.json.results[0].handover.channel, 'whatsapp');

    // Developer received a real alert message
    const devAlert = ctx.whatsappClient.sentMessages.find((m) => m.to === '233200572859');
    assert.ok(devAlert, 'Expected developer WhatsApp alert to be sent');
    assert.match(devAlert.body, /Kwame/);

    // Customer reply confirms notification
    const customerReply = res.json.results[0].handover.customerReply;
    assert.match(customerReply, /notified the developer/i);

    // Subsequent message from customer must NOT trigger automated reply while paused
    const countBefore = ctx.whatsappClient.sentMessages.length;
    const nextMsg = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'ho-2',
        from: '233206000006',
        name: 'Kwame',
        body: 'My email is kwame@example.com'
      })
    );
    assert.equal(nextMsg.json.results[0].paused, true);
    assert.equal(ctx.whatsappClient.sentMessages.length, countBefore);
  } finally {
    await ctx.close();
  }
});

test('Human handover never falsely claims developer was notified if no notification channel succeeded', async () => {
  // No DEVELOPER_WHATSAPP_NUMBER, no webhook, no SMTP configured
  const ctx = await startTestServer();

  try {
    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'ho-fail-0',
        from: '233207000007',
        name: 'Abena',
        body: 'Hello'
      })
    );

    const res = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'ho-fail-1',
        from: '233207000007',
        name: 'Abena',
        body: 'Can I talk to a human?'
      })
    );
    assert.equal(res.status, 200);
    assert.equal(res.json.results[0].handover.notificationConfirmed, false);

    const customerReply = res.json.results[0].handover.customerReply;
    assert.doesNotMatch(customerReply, /I've notified the developer/i);
    assert.match(customerReply, /review queue/i);

    const events = await ctx.db.listHandoverEvents({ onlyUnresolved: true });
    assert.equal(events.length, 1);
    assert.equal(events[0].notification_confirmed, false);
  } finally {
    await ctx.close();
  }
});
