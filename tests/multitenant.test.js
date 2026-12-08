const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, MockWhatsAppClient } = require('./helpers');

test('Multi-tenant: create client bot, isolate conversations/KB/handover, and enforce scoped client auth', async () => {
  const ctx = await startTestServer({
    env: { DEVELOPER_WHATSAPP_NUMBER: '233200572859' }
  });
  const masterHeaders = {
    'X-Admin-Key': 'test_admin_key_123',
    'Content-Type': 'application/json'
  };

  try {
    // 1. Master admin creates a new client bot ("Glow Dental Clinic") with screening OFF
    const createRes = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({
        name: 'Glow Dental Clinic',
        owner_name: 'Dr. Mensah',
        bot_role: 'dental clinic offering cleanings, whitening, and braces',
        pairing_phone: '233249999000',
        handover_phone: '233249999001',
        purpose_screening_enabled: false
      })
    });
    assert.equal(createRes.status, 201);
    const { tenant: dental } = await createRes.json();
    assert.equal(dental.id, 'glow-dental-clinic');
    assert.ok(dental.admin_api_key.startsWith('bot_'));
    assert.equal(dental.purpose_screening_enabled, false);

    // Attach a mock WhatsApp client for the dental tenant
    const dentalWaClient = new MockWhatsAppClient();
    ctx.services.whatsappManager.setClient(dental.id, dentalWaClient);

    // 2. Scoped client key can manage ONLY its own bot and cannot access master routes or default bot
    const clientHeaders = {
      'X-Admin-Key': dental.admin_api_key,
      'Content-Type': 'application/json'
    };

    const meRes = await fetch(`${ctx.baseUrl}/api/admin/me`, { headers: clientHeaders });
    assert.equal(meRes.status, 200);
    const me = await meRes.json();
    assert.equal(me.role, 'tenant');
    assert.equal(me.tenantId, dental.id);
    assert.equal(me.tenants.length, 1);

    // Client key blocked from listing or creating tenants
    const forbiddenTenants = await fetch(`${ctx.baseUrl}/api/admin/tenants`, { headers: clientHeaders });
    assert.equal(forbiddenTenants.status, 403);

    // Client adds a service to its own Knowledge Base (even if passing X-Tenant-Id: default, forced to own tenant!)
    const kbRes = await fetch(`${ctx.baseUrl}/api/admin/knowledge/teeth-whitening`, {
      method: 'PUT',
      headers: { ...clientHeaders, 'X-Tenant-Id': 'default' },
      body: JSON.stringify({
        category: 'service',
        title: 'Teeth Whitening',
        content: 'Professional laser teeth whitening takes 45 minutes and starts at GHS 800.',
        is_active: true
      })
    });
    assert.equal(kbRes.status, 200);

    // Verify default tenant KB did NOT receive teeth-whitening
    const defaultKb = await (
      await fetch(`${ctx.baseUrl}/api/admin/knowledge`, {
        headers: { ...masterHeaders, 'X-Tenant-Id': 'default' }
      })
    ).json();
    assert.ok(!defaultKb.items.some((i) => i.slug === 'teeth-whitening'));

    // 3. Same customer phone messages BOTH default bot and dental bot -> fully isolated!
    const sharedCustomerPhone = '233245550000';

    // Default bot (screening ON) asks Business vs Something Else
    const defaultReply = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'mt-default-1',
      from: sharedCustomerPhone,
      waId: sharedCustomerPhone,
      senderName: 'Ama',
      type: 'text',
      text: 'Hi'
    });
    assert.equal(defaultReply.purposeStatus, 'pending');
    assert.match(defaultReply.replies[0], /business purposes/i);

    // Dental bot (screening OFF) immediately answers teeth whitening question from its own KB!
    const dentalReply = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: dental.id,
      waMessageId: 'mt-dental-1',
      from: sharedCustomerPhone,
      waId: sharedCustomerPhone,
      senderName: 'Ama',
      type: 'text',
      text: 'Do you do teeth whitening?'
    });
    assert.equal(dentalReply.duplicate, false);
    assert.match(dentalReply.replies[0], /GHS 800/);
    assert.match(dentalReply.replies[0], /Dr\. Mensah/);
    assert.doesNotMatch(dentalReply.replies[0], /Eric/i);
    assert.equal(dentalWaClient.sentMessages.length, 1);
    assert.equal(dentalWaClient.sentMessages[0].to, sharedCustomerPhone);

    // 4. Handover on dental bot notifies Dr. Mensah's handover_phone via dentalWaClient (NOT Eric!)
    const handoverReply = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: dental.id,
      waMessageId: 'mt-dental-2',
      from: sharedCustomerPhone,
      waId: sharedCustomerPhone,
      senderName: 'Ama',
      type: 'text',
      text: 'I want to speak with a human representative'
    });
    assert.equal(handoverReply.handover.notificationConfirmed, true);
    assert.equal(handoverReply.handover.channel, 'whatsapp');
    const dentalAlert = dentalWaClient.sentMessages.find((m) => m.to === '233249999001');
    assert.ok(dentalAlert, 'Expected handover alert delivered to dental handover_phone');
    assert.match(dentalAlert.body, /Glow Dental Clinic/);
    assert.ok(
      !ctx.whatsappClient.sentMessages.some((m) => m.to === '233200572859'),
      'Default bot developer should not receive dental bot alerts'
    );

    // 5. Client can see only its own conversation (1) and cannot read default bot's conversation
    const clientConvs = await (
      await fetch(`${ctx.baseUrl}/api/admin/conversations?tenantId=default`, { headers: clientHeaders })
    ).json();
    assert.equal(clientConvs.tenantId, dental.id);
    assert.equal(clientConvs.conversations.length, 1);

    const defaultConvs = await (
      await fetch(`${ctx.baseUrl}/api/admin/conversations`, {
        headers: { ...masterHeaders, 'X-Tenant-Id': 'default' }
      })
    ).json();
    const defaultConvId = defaultConvs.conversations[0].id;
    const crossTenantFetch = await fetch(`${ctx.baseUrl}/api/admin/conversations/${defaultConvId}`, {
      headers: clientHeaders
    });
    assert.equal(crossTenantFetch.status, 404);

    // 6. Client can update its own bot profile (e.g. turn on screening)
    const profRes = await fetch(`${ctx.baseUrl}/api/admin/bot-profile`, {
      method: 'PATCH',
      headers: clientHeaders,
      body: JSON.stringify({ purpose_screening_enabled: true })
    });
    assert.equal(profRes.status, 200);
    assert.equal((await profRes.json()).tenant.purpose_screening_enabled, true);

    // New customer on dental bot now gets dental-branded screening prompt
    const screenedReply = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: dental.id,
      waMessageId: 'mt-dental-3',
      from: '233245550099',
      waId: '233245550099',
      senderName: 'Kojo',
      type: 'text',
      text: 'Hello'
    });
    assert.equal(screenedReply.purposeStatus, 'pending');
    assert.match(screenedReply.replies[0], /Glow Dental Clinic/);
    assert.match(screenedReply.replies[0], /Dr\. Mensah/);

    // 7. Rotate client API key -> old key rejected, new key works
    const rotRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/${dental.id}/rotate-key`, {
      method: 'POST',
      headers: masterHeaders
    });
    assert.equal(rotRes.status, 200);
    const { tenant: rotated } = await rotRes.json();
    assert.notEqual(rotated.admin_api_key, dental.admin_api_key);

    const oldKeyRes = await fetch(`${ctx.baseUrl}/api/admin/overview`, { headers: clientHeaders });
    assert.equal(oldKeyRes.status, 401);

    const newKeyRes = await fetch(`${ctx.baseUrl}/api/admin/overview`, {
      headers: { 'X-Admin-Key': rotated.admin_api_key }
    });
    assert.equal(newKeyRes.status, 200);

    // 8. Cannot delete default bot, CAN delete client bot
    const delDefault = await fetch(`${ctx.baseUrl}/api/admin/tenants/default`, {
      method: 'DELETE',
      headers: masterHeaders
    });
    assert.equal(delDefault.status, 400);

    const delDental = await fetch(`${ctx.baseUrl}/api/admin/tenants/${dental.id}`, {
      method: 'DELETE',
      headers: masterHeaders
    });
    assert.equal(delDental.status, 200);
  } finally {
    await ctx.close();
  }
});

test('Multi-tenant AI Auto-Builder generates bot logic and seeds Knowledge Base from a brief description', async () => {
  const ctx = await startTestServer();
  const masterHeaders = {
    'X-Admin-Key': 'test_admin_key_123',
    'Content-Type': 'application/json'
  };

  try {
    // 1. Preview generated setup from just a short description
    const genRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/generate-setup`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({
        name: 'FreshBite Bakery',
        owner_name: 'Abena',
        brief: 'Artisan bakery in Osu selling custom birthday cakes, cupcakes, and meat pies. Open Tue-Sun 8am-7pm.',
        purpose_screening_enabled: false
      })
    });
    assert.equal(genRes.status, 200);
    const { generated } = await genRes.json();
    assert.ok(generated.bot_role.length > 5);
    assert.match(generated.welcome_message, /FreshBite Bakery/);
    assert.match(generated.system_instructions, /Abena/);
    assert.ok(Array.isArray(generated.knowledge_items) && generated.knowledge_items.length >= 3);

    // 2. One-click create with ONLY basic info + short brief automatically builds welcome, logic, and KB
    const createRes = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({
        name: 'FreshBite Bakery',
        owner_name: 'Abena',
        pairing_phone: '233240001122',
        business_brief:
          'Artisan bakery in Osu selling custom birthday cakes, cupcakes, and meat pies. Open Tue-Sun 8am-7pm.'
      })
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.tenant.id, 'freshbite-bakery');
    assert.ok(created.tenant.welcome_message.includes('FreshBite Bakery'));
    assert.ok(created.tenant.system_instructions.includes('Abena'));
    assert.ok(created.knowledgeItemsSeeded >= 3);

    // Verify KB items were saved in the tenant's Knowledge Base
    const kbRes = await fetch(`${ctx.baseUrl}/api/admin/knowledge`, {
      headers: { ...masterHeaders, 'X-Tenant-Id': 'freshbite-bakery' }
    });
    assert.equal(kbRes.status, 200);
    const { items } = await kbRes.json();
    assert.ok(items.length >= 3);
    assert.ok(items.some((it) => /Osu|cakes|bakery/i.test(it.content)));
  } finally {
    await ctx.close();
  }
});

test('Flyer DEMO mode fast-tracks DEMO past screening & unpauses chats while keeping normal screening for Hi', async () => {
  const ctx = await startTestServer();
  const masterHeaders = {
    'X-Admin-Key': 'test_admin_key_123',
    'Content-Type': 'application/json'
  };

  try {
    const createRes = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({
        id: 'eric',
        name: 'Software Engineering & AI Solutions (0247308419)',
        owner_name: 'Eric',
        pairing_phone: '233247308419',
        handover_phone: '233247308419',
        purpose_screening_enabled: true,
        system_instructions: '[DEMO_MODE]\nInteractive flyer demo enabled.'
      })
    });
    assert.equal(createRes.status, 201);

    const ericClient = new MockWhatsAppClient();
    ctx.services.whatsappManager.setClient('eric', ericClient);

    // 1. Normal contact sending "Hi" gets standard Business vs Something Else screening
    const normalRes = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'eric',
      waMessageId: 'demo-norm-1',
      from: '233240111222',
      waId: '233240111222',
      senderName: 'Kwame',
      type: 'text',
      text: 'Hi'
    });
    assert.equal(normalRes.purposeStatus, 'pending');
    assert.match(normalRes.replies[0], /business purposes/i);

    // Pause Kwame's chat (simulating an old personal conversation)
    await ctx.db.updateConversation(normalRes.conversationId, { automation_paused: true });

    // 2. Kwame later replies "DEMO" to Eric's flyer -> unpauses and launches Interactive Live Demo!
    const demoRes = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'eric',
      waMessageId: 'demo-trig-1',
      from: '233240111222',
      waId: '233240111222',
      senderName: 'Kwame',
      type: 'text',
      text: 'DEMO'
    });
    assert.equal(demoRes.demoStarted, true);
    assert.equal(demoRes.purposeStatus, 'business');
    assert.match(demoRes.replies[0], /Live WhatsApp AI Bot Demo/);
    assert.match(demoRes.replies[0], /Online Shop/);

    // 3. Kwame replies "1" -> enters Online Shop live demo
    const pick1 = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'eric',
      waMessageId: 'demo-pick-1',
      from: '233240111222',
      waId: '233240111222',
      senderName: 'Kwame',
      type: 'text',
      text: '1'
    });
    assert.match(pick1.replies[0], /StyleHub Boutique/);

    // 4. Kwame replies "I want one" -> transitions to Eric's lead capture without fixed price
    const wantOne = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'eric',
      waMessageId: 'demo-want-1',
      from: '233240111222',
      waId: '233240111222',
      senderName: 'Kwame',
      type: 'text',
      text: 'I want one'
    });
    assert.match(wantOne.replies[0], /business name/i);
    assert.doesNotMatch(wantOne.replies[0], /GHS\s*500|GHS\s*600/i);
  } finally {
    await ctx.close();
  }
});

test('One-Box custom AI demo prompt replaces stale KB, bypasses screening on "demo" status replies, and prioritizes brain_text', async () => {
  const ctx = await startTestServer();
  const masterHeaders = {
    'X-Admin-Key': 'test_admin_key_123',
    'Content-Type': 'application/json'
  };

  try {
    // 1. Create a client bot with screening enabled and an old stale knowledge item
    const createRes = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({
        id: 'commerce-demo-bot',
        name: 'Software Engineering & AI Solutionsx',
        owner_name: 'Michael',
        purpose_screening_enabled: true
      })
    });
    assert.equal(createRes.status, 201);

    await ctx.db.upsertKnowledgeItem({
      tenantId: 'commerce-demo-bot',
      slug: 'old-stale-entry',
      category: 'service',
      title: 'Old Stale Entry',
      content: 'This stale entry must be cleaned up when retraining.',
      is_active: true,
      sort_order: 1
    });

    // 2. Train the bot via One-Box with a custom AI prompt (same style as user's screenshot)
    const customPrompt = [
      'You are an AI WhatsApp Sales & Commerce Assistant running an interactive live demo for potential business clients.',
      '',
      '### TRIGGER & INITIAL RESPONSE',
      'When a user replies to a WhatsApp status with the word "demo" (case-insensitive, including variations like "Demo" or "DEMO"), immediately start the interactive shopping simulation.',
      '',
      'Your very first response MUST:',
      '1. Welcome them warmly to the live WhatsApp commerce bot demo.',
      '2. Briefly explain that they are about to experience how their own customers can browse, ask questions, and buy directly inside WhatsApp.',
      '3. Prompt them to choose a sample store category to test, or jump straight into browsing a default demo store.'
    ].join('\n');

    const trainRes = await fetch(`${ctx.baseUrl}/api/admin/train-bot`, {
      method: 'POST',
      headers: { ...masterHeaders, 'X-Tenant-Id': 'commerce-demo-bot' },
      body: JSON.stringify({
        brain_text: customPrompt,
        name: 'Software Engineering & AI Solutionsx',
        owner_name: 'Michael',
        purpose_screening_enabled: true
      })
    });
    assert.equal(trainRes.status, 200);
    const trained = await trainRes.json();
    assert.equal(trained.tenant.brain_text, customPrompt);
    assert.match(trained.tenant.system_instructions, /interactive shopping simulation/i);

    // Verify stale KB item was removed
    const kbItems = await ctx.db.listKnowledgeBase({ tenantId: 'commerce-demo-bot' });
    assert.equal(kbItems.some((k) => k.slug === 'old-stale-entry'), false);

    // 3. Intercept AI call to verify system prompt & status reply reach the AI directly
    let capturedPrompt = '';
    let capturedUserMsg = '';
    const originalGenerate = ctx.services.aiService.generateResponse.bind(ctx.services.aiService);
    ctx.services.aiService.generateResponse = async (params) => {
      const { buildSystemPrompt } = require('../src/modules/ai/promptBuilder');
      capturedPrompt = buildSystemPrompt(params);
      capturedUserMsg = params.userMessage;
      return {
        reply: 'Welcome to the Live WhatsApp Commerce Demo! Pick a sample store: 1) Fashion 2) Food 3) Gadgets',
        intent: 'whatsapp_chatbot',
        customer_updates: {},
        lead_updates: {},
        order_action: null,
        needs_handover: false,
        handover_reason: null,
        show_service_list: false,
        conversation_summary: 'Started custom live commerce demo.',
        provider: 'mock-ai'
      };
    };

    const botClient = new MockWhatsAppClient();
    ctx.services.whatsappManager.setClient('commerce-demo-bot', botClient);

    // Send "Demo" as a WhatsApp Status reply -> must bypass screening and run the custom prompt!
    const res1 = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'commerce-demo-bot',
      waMessageId: 'custom-demo-1',
      from: '233240999888',
      waId: '233240999888',
      senderName: 'Yaw',
      type: 'text',
      text: 'Demo',
      isStatusReply: true
    });

    assert.equal(res1.demoStarted, true);
    assert.equal(res1.purposeStatus, 'business');
    assert.match(res1.replies[0], /Live WhatsApp Commerce Demo/);
    assert.match(capturedPrompt, /OWNER'S DIRECT PROMPT, PERSONA & INSTRUCTIONS \(HIGHEST PRIORITY/);
    assert.match(capturedPrompt, /interactive shopping simulation/);
    assert.match(capturedUserMsg, /\[Customer replied to your WhatsApp Status\]: Demo/);

    // 4. Restore real AI/fallback and verify fallback also responds to "demo" cleanly if LLM is offline
    ctx.services.aiService.generateResponse = originalGenerate;
    const resFallback = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'commerce-demo-bot',
      waMessageId: 'custom-demo-2',
      from: '233240999777',
      waId: '233240999777',
      senderName: 'Akosua',
      type: 'text',
      text: 'DEMO'
    });
    assert.equal(resFallback.demoStarted, true);
    assert.match(resFallback.replies[0], /Live WhatsApp Commerce Bot Demo/i);

    // 5. Training the primary 'default' bot with custom brain_text also honors brain_text (not legacy hardcoded prompt)
    const defaultTrainRes = await fetch(`${ctx.baseUrl}/api/admin/train-bot`, {
      method: 'POST',
      headers: { ...masterHeaders, 'X-Tenant-Id': 'default' },
      body: JSON.stringify({
        brain_text: customPrompt,
        name: 'Software Engineering & AI Solutions',
        owner_name: 'Eric',
        purpose_screening_enabled: true
      })
    });
    assert.equal(defaultTrainRes.status, 200);
    const defaultDemoRes = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'default-custom-demo-1',
      from: '233240999666',
      waId: '233240999666',
      senderName: 'Kofi',
      type: 'text',
      text: 'demo'
    });
    assert.equal(defaultDemoRes.demoStarted, true);
    assert.match(defaultDemoRes.replies[0], /Live WhatsApp Commerce Bot Demo/i);

    // 6. Mid-demo photo request sends an actual WhatsApp image and stays in character
    const picRes = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'default-custom-demo-pic-1',
      from: '233240999666',
      waId: '233240999666',
      senderName: 'Kofi',
      type: 'text',
      text: '2 can i see a picture'
    });
    assert.match(picRes.replies[0], /sample product photo|sample cart/i);
    assert.doesNotMatch(picRes.replies[0], /Thanks for reaching out/i);
    const imgOut = ctx.whatsappClient.sentMessages.find((m) => m.kind === 'image');
    assert.ok(imgOut, 'Expected bot to send a real WhatsApp image message');
    assert.match(imgOut.imageUrl, /^https:\/\/images\.unsplash\.com\//);
  } finally {
    await ctx.close();
  }
});

test('Direct JPEG/PNG upload sends uploaded photo on WhatsApp and Demo Trigger-Only stays silent for friends/family', async () => {
  const ctx = await startTestServer();
  const masterHeaders = {
    'X-Admin-Key': 'test_admin_key_123',
    'Content-Type': 'application/json'
  };

  try {
    // 1. Upload a valid 1x1 PNG file (no external URL!)
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
    const uploadRes = await fetch(`${ctx.baseUrl}/api/admin/media`, {
      method: 'POST',
      headers: { ...masterHeaders, 'X-Tenant-Id': 'default' },
      body: JSON.stringify({
        label: 'Classic Red Sneakers',
        dataUrl: `data:image/png;base64,${tinyPngBase64}`
      })
    });
    assert.equal(uploadRes.status, 201);
    const { media } = await uploadRes.json();
    assert.equal(media.mime_type, 'image/png');
    assert.match(media.url, /^\/media\/[0-9a-f-]+$/i);

    // Reject non-image spoofed payload
    const badRes = await fetch(`${ctx.baseUrl}/api/admin/media`, {
      method: 'POST',
      headers: { ...masterHeaders, 'X-Tenant-Id': 'default' },
      body: JSON.stringify({
        label: 'Fake SVG',
        dataUrl: `data:image/png;base64,${Buffer.from('<svg></svg>').toString('base64')}`
      })
    });
    assert.equal(badRes.status, 400);

    // Served cleanly with image/png and nosniff
    const fetchMedia = await fetch(`${ctx.baseUrl}${media.url}`);
    assert.equal(fetchMedia.status, 200);
    assert.equal(fetchMedia.headers.get('content-type'), 'image/png');
    assert.equal(fetchMedia.headers.get('x-content-type-options'), 'nosniff');

    // 2. Enable Demo Trigger-Only mode on default bot
    const trainRes = await fetch(`${ctx.baseUrl}/api/admin/train-bot`, {
      method: 'POST',
      headers: { ...masterHeaders, 'X-Tenant-Id': 'default' },
      body: JSON.stringify({
        brain_text: 'You are an AI WhatsApp commerce bot running an interactive live demo. Trigger: "demo".',
        name: 'Software Engineering & AI Solutions',
        owner_name: 'Eric',
        purpose_screening_enabled: true,
        demo_trigger_only: true
      })
    });
    assert.equal(trainRes.status, 200);
    assert.equal((await trainRes.json()).tenant.demo_trigger_only, true);

    // 3. Friends & family ("Yooo", "Call me") stay 100% SILENT!
    const friend1 = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'friend-yooo-1',
      from: '233240001111',
      waId: '233240001111',
      senderName: 'Biology',
      type: 'text',
      text: 'Yooo'
    });
    assert.equal(friend1.ignored, true);
    assert.equal(friend1.replies.length, 0);

    const friend2 = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'friend-call-2',
      from: '233240001111',
      waId: '233240001111',
      senderName: 'Biology',
      type: 'text',
      text: 'Call me'
    });
    assert.equal(friend2.ignored, true);
    assert.equal(friend2.replies.length, 0);

    // 4. Prospect who actually sends "demo" activates the demo and receives the uploaded PNG photo!
    const demoStart = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'prospect-demo-1',
      from: '233240002222',
      waId: '233240002222',
      senderName: 'Prospect',
      type: 'text',
      text: 'demo'
    });
    assert.equal(demoStart.demoStarted, true);
    assert.equal(demoStart.purposeStatus, 'demo');

    const askPic = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'prospect-pic-2',
      from: '233240002222',
      waId: '233240002222',
      senderName: 'Prospect',
      type: 'text',
      text: 'can I see a picture of the sneakers?'
    });
    assert.match(askPic.replies[0], /Classic Red Sneakers/i);
    const uploadedImgSent = ctx.whatsappClient.sentMessages.find(
      (m) => m.kind === 'image' && m.to === '233240002222'
    );
    assert.ok(uploadedImgSent, 'Expected uploaded PNG photo to be sent on WhatsApp');
    assert.ok(uploadedImgSent.imageUrl.endsWith(media.url));
  } finally {
    await ctx.close();
  }
});

test('Customized default bot does not leak hardcoded software-dev quick options or developer handover labels', async () => {
  const ctx = await startTestServer({
    env: { DEVELOPER_WHATSAPP_NUMBER: '233200572859' }
  });
  const masterHeaders = {
    'X-Admin-Key': 'test_admin_key_123',
    'Content-Type': 'application/json'
  };

  try {
    // Customize the built-in default tenant to a food business (like Adwoa's Food)
    const patchRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/default`, {
      method: 'PATCH',
      headers: masterHeaders,
      body: JSON.stringify({
        name: "Adwoa's Food",
        owner_name: 'Adwoa',
        welcome_message: "Akwaaba! Welcome to Adwoa's Food. We are ready to take your delicious order today. How can we help you?",
        purpose_screening_enabled: false,
        commerce_enabled: false
      })
    });
    assert.equal(patchRes.status, 200);

    // 1. Greeting should send plain welcome text with NO hardcoded WhatsApp Chatbot / Website Development / Talk to Developer buttons
    const hiRes = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'adwoa-hi-1',
      from: '233247308419',
      waId: '233247308419',
      senderName: 'Customer',
      type: 'text',
      text: 'Hi'
    });
    assert.match(hiRes.replies[0], /Adwoa's Food/);
    const greetingSent = ctx.whatsappClient.sentMessages.find((m) => m.to === '233247308419');
    assert.equal(greetingSent.kind, 'text');
    assert.equal(greetingSent.buttons, undefined);

    // 2. Handover should reference Adwoa, not "the developer"
    const handoverRes = await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'adwoa-human-2',
      from: '233247308419',
      waId: '233247308419',
      senderName: 'Customer',
      type: 'text',
      text: 'I want to talk to a human representative'
    });
    assert.match(handoverRes.replies[0], /Adwoa/i);
    assert.doesNotMatch(handoverRes.replies[0], /the developer/i);

    // 3. When commerce_enabled is true on a customized default bot, greeting shows commerce buttons instead of dev buttons
    const commercePatch = await fetch(`${ctx.baseUrl}/api/admin/tenants/default`, {
      method: 'PATCH',
      headers: masterHeaders,
      body: JSON.stringify({ commerce_enabled: true })
    });
    assert.equal(commercePatch.status, 200);

    await ctx.services.messageProcessor.processIncomingMessage({
      tenantId: 'default',
      waMessageId: 'adwoa-hi-3',
      from: '233247308420',
      waId: '233247308420',
      senderName: 'Customer 2',
      type: 'text',
      text: 'Hello'
    });
    const commerceGreeting = ctx.whatsappClient.sentMessages.find((m) => m.to === '233247308420');
    assert.equal(commerceGreeting.kind, 'buttons');
    const titles = (commerceGreeting.buttons || []).map((b) => b.title);
    assert.deepEqual(titles, ['Browse Menu', 'Track My Order']);
  } finally {
    await ctx.close();
  }
});
