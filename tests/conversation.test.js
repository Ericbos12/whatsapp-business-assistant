const test = require('node:test');
const assert = require('node:assert/strict');
const {
  WELCOME_MESSAGE,
  BUSINESS_CONFIRMED_MESSAGE,
  PERSONAL_HANDOVER_MESSAGE,
  PURPOSE_CLARIFICATION_MESSAGE,
  FALLBACK_CONFUSED_MESSAGE
} = require('../src/config/constants');
const { AIService } = require('../src/modules/ai/aiService');
const { startTestServer, buildTextWebhook } = require('./helpers');

test('Screens every new contact for business purpose vs something else and hands off non-business to Eric', async () => {
  const ctx = await startTestServer({
    env: { DEVELOPER_WHATSAPP_NUMBER: '233200572859' }
  });
  try {
    // 1. Personal contact texts casually -> asked if business purpose or something else
    const p1 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'ps-1', from: '233201000011', name: 'Kojo', body: 'Yo Eric where are you?' })
    );
    assert.equal(p1.status, 200);
    assert.equal(p1.json.results[0].replies[0], WELCOME_MESSAGE);
    assert.equal(p1.json.results[0].purposeStatus, 'pending');

    // 2. Contact replies "Something else" -> told Eric will reach out shortly, bot pauses, no fake lead created
    const p2 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'ps-2', from: '233201000011', name: 'Kojo', body: 'Something else, just personal' })
    );
    assert.equal(p2.status, 200);
    assert.equal(p2.json.results[0].replies[0], PERSONAL_HANDOVER_MESSAGE);
    assert.equal(p2.json.results[0].purposeStatus, 'personal');
    assert.equal(p2.json.results[0].handover.notificationConfirmed, true);

    // Follow-up personal message stays paused (no bot interruption)
    const p3 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'ps-3', from: '233201000011', name: 'Kojo', body: 'Call me when free' })
    );
    assert.equal(p3.json.results[0].paused, true);
    assert.equal(p3.json.results[0].replies.length, 0);

    // No business lead created for personal chat
    const leads = await ctx.db.listLeads();
    assert.equal(leads.length, 0);

    // 3. Unclear screening reply clarifies once, then routes to Eric on second non-business reply
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'ps-u1', from: '233201000012', name: 'Yaw', body: 'Hey' })
    );
    const u2 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'ps-u2', from: '233201000012', name: 'Yaw', body: 'Are you at home?' })
    );
    assert.equal(u2.json.results[0].replies[0], PURPOSE_CLARIFICATION_MESSAGE);
    assert.equal(u2.json.results[0].purposeStatus, 'reprompted');

    const u3 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'ps-u3', from: '233201000012', name: 'Yaw', body: 'Come outside' })
    );
    assert.equal(u3.json.results[0].replies[0], PERSONAL_HANDOVER_MESSAGE);
    assert.equal(u3.json.results[0].purposeStatus, 'personal');
  } finally {
    await ctx.close();
  }
});

test('Sends screening welcome once, confirms business purpose, and never repeats mid-conversation', async () => {
  const ctx = await startTestServer();
  try {
    const r1 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'm1', from: '233201000001', name: 'Sarah', body: 'Hi' })
    );
    assert.equal(r1.status, 200);
    assert.equal(r1.json.results[0].replies[0], WELCOME_MESSAGE);

    // Confirm business purpose
    const rBiz = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'm1b', from: '233201000001', name: 'Sarah', body: 'Business' })
    );
    assert.equal(rBiz.status, 200);
    assert.equal(rBiz.json.results[0].replies[0], BUSINESS_CONFIRMED_MESSAGE);

    // Follow-up greeting must NOT resend the long welcome message
    const r2 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'm2', from: '233201000001', name: 'Sarah', body: 'How are you?' })
    );
    assert.equal(r2.status, 200);
    assert.notEqual(r2.json.results[0].replies[0], WELCOME_MESSAGE);
    assert.match(r2.json.results[0].replies[0], /doing well/i);
  } finally {
    await ctx.close();
  }
});

test('Honesty on AI identity, pricing deferral, and progressive multi-turn website discovery', async () => {
  const ctx = await startTestServer();
  try {
    // Screening first
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'd0', from: '233202000002', name: 'David', body: 'Hello' })
    );
    // Turn 1: Ask if human (auto-confirms business)
    const t1 = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'd1', from: '233202000002', name: 'David', body: 'Are you a human?' })
    );
    const reply1 = t1.json.results[0].replies.join('\n');
    assert.match(reply1, /AI-powered virtual assistant/i);

    // Turn 2: Ask pricing with typo
    const t2 = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'd2',
        from: '233202000002',
        name: 'David',
        body: 'How much do you charge for a websit for my clinic?'
      })
    );
    const reply2 = t2.json.results[0].replies[0];
    assert.match(reply2, /requirements|complexity|quotation/i);
    assert.doesNotMatch(reply2, /\$\d+/); // Never invents a price

    // Turn 3: Share purpose + domain
    const t3 = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'd3',
        from: '233202000002',
        name: 'David',
        body: 'I want patients to book appointments online and I already have a domain name'
      })
    );
    assert.equal(t3.status, 200);

    // Turn 4: Share timeline & optional budget -> triggers project summary
    const t4 = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'd4',
        from: '233202000002',
        name: 'David',
        body: 'We want it completed in 3 weeks and our budget is around $1200'
      })
    );
    const summaryReply = t4.json.results[0].replies[0];
    assert.match(summaryReply, /summary of your project/i);
    assert.match(summaryReply, /developer/i);

    // Verify structured lead persisted in storage
    const leads = await ctx.db.listLeads();
    assert.equal(leads.length, 1);
    assert.equal(leads[0].service_category, 'website');
    assert.equal(leads[0].has_domain, true);
    assert.equal(leads[0].timeline, '3 weeks');
    assert.match(leads[0].budget, /1200/);
    assert.equal(leads[0].status, 'qualified');
  } finally {
    await ctx.close();
  }
});

test('Isolates conversation context across different WhatsApp users and handles unclear input', async () => {
  const ctx = await startTestServer();
  try {
    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'u1-1',
        from: '233203000003',
        name: 'User One',
        body: 'I need an e-commerce website'
      })
    );

    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'u2-1',
        from: '233204000004',
        name: 'User Two',
        body: 'Hi'
      })
    );

    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'u2-1b',
        from: '233204000004',
        name: 'User Two',
        body: '1'
      })
    );

    const unclear = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'u2-2',
        from: '233204000004',
        name: 'User Two',
        body: 'xzqplm???'
      })
    );
    assert.equal(unclear.json.results[0].replies[0], FALLBACK_CONFUSED_MESSAGE);

    const convs = await ctx.db.listConversations();
    assert.equal(convs.length, 2);
  } finally {
    await ctx.close();
  }
});

test('Recovers gracefully if external LLM provider fails', async () => {
  const failingAi = new AIService({
    providers: {
      openai: async () => {
        throw new Error('Upstream OpenAI 503');
      }
    }
  });

  const ctx = await startTestServer({
    aiService: failingAi,
    env: { AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test-simulated' }
  });

  try {
    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'fail-0',
        from: '233205000005',
        name: 'Grace',
        body: 'Hi'
      })
    );
    const res = await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'fail-1',
        from: '233205000005',
        name: 'Grace',
        body: 'Do you build AI chatbots?'
      })
    );
    assert.equal(res.status, 200);
    assert.match(res.json.results[0].replies.join('\n'), /AI chatbots/i);
  } finally {
    await ctx.close();
  }
});

test('Handles negative domain reply, short Yes, and natural dates like "By 10th December" without looping', async () => {
  const ctx = await startTestServer();
  try {
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'nd-0', from: '233209111111', name: 'Eric', body: 'Hello' })
    );
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'nd-1', from: '233209111111', name: 'Eric', body: 'I need a personal portfolio website' })
    );
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'nd-2', from: '233209111111', name: 'Eric', body: 'To showcase my software engineering projects' })
    );
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'nd-3', from: '233209111111', name: 'Eric', body: "I don't have a domain name" })
    );

    const yesReply = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'nd-4', from: '233209111111', name: 'Eric', body: 'Yes' })
    );
    assert.match(yesReply.json.results[0].replies[0], /target date|timeframe|budget range/i);

    const dateReply = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'nd-5', from: '233209111111', name: 'Eric', body: 'By 10th December' })
    );
    assert.match(dateReply.json.results[0].replies[0], /summary of your project/i);

    const leads = await ctx.db.listLeads();
    assert.equal(leads[0].has_domain, false);
    assert.match(leads[0].timeline, /10th December/i);
  } finally {
    await ctx.close();
  }
});

test('Does not quote fixed WhatsApp chatbot prices by default, handles general IT & payments safely', async () => {
  const ctx = await startTestServer({
    env: { DEVELOPER_WHATSAPP_NUMBER: '233200572859' }
  });
  try {
    // 1. WhatsApp chatbot pricing defers to tailored quotation (never quotes GHS 500 / 600 / 100)
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'kb-0', from: '233209222222', name: 'Yaw', body: 'Hi' })
    );
    const priceRes = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'kb-1', from: '233209222222', name: 'Yaw', body: 'How much does a WhatsApp chatbot cost?' })
    );
    const priceText = priceRes.json.results[0].replies.join('\n');
    assert.doesNotMatch(priceText, /GHS\s*(500|600|100)/i);
    assert.doesNotMatch(priceText, /\b(500|600)\b/);
    assert.match(priceText, /tailored quotation|depends on/i);

    // 2. Explaining hosting / monthly payment does not quote fixed amounts
    const whyRes = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'kb-2', from: '233209222222', name: 'Yaw', body: 'Why is there a monthly payment?' })
    );
    assert.doesNotMatch(whyRes.json.results[0].replies[0], /GHS\s*(500|600|100)/i);
    assert.match(whyRes.json.results[0].replies[0], /hosting|24\/7/i);

    // 3. Updating KB pricing via Admin API still works dynamically if Eric ever sets prices later
    await fetch(`${ctx.baseUrl}/api/admin/knowledge/pricing-whatsapp-chatbot`, {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test_admin_key_123', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category: 'pricing',
        title: 'WhatsApp Chatbot Pricing',
        content: 'Initial Development Fee: GHS 700. Monthly Hosting & Maintenance Fee: GHS 150. First Month Total: GHS 850.',
        is_active: true
      })
    });
    const updatedPriceRes = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'kb-3', from: '233209222222', name: 'Yaw', body: 'Can you confirm the WhatsApp chatbot price again?' })
    );
    assert.match(updatedPriceRes.json.results[0].replies[0], /GHS 700/);
    assert.match(updatedPriceRes.json.results[0].replies[0], /GHS 150/);

    // 4. General IT enquiry never rejected
    await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'kb-4a', from: '233209333333', name: 'Esi', body: 'Hello' })
    );
    const itRes = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'kb-4', from: '233209333333', name: 'Esi', body: 'Do you provide IT support?' })
    );
    assert.match(itRes.json.results[0].replies.join('\n'), /various IT-related solutions/i);

    // 5. Payment request never invents MoMo/bank accounts and triggers developer handover
    const payRes = await ctx.postSignedWebhook(
      buildTextWebhook({ id: 'kb-5', from: '233209333333', name: 'Esi', body: 'How do I make payment?' })
    );
    assert.equal(payRes.json.results[0].handover.notificationConfirmed, true);
    assert.match(payRes.json.results[0].handover.customerReply, /official payment instructions/i);
  } finally {
    await ctx.close();
  }
});
