const test = require('node:test');
const assert = require('node:assert/strict');
const { runMigrations } = require('../src/db/migrate');
const { PostgresStore } = require('../src/db/postgresStore');
const { startTestServer, buildTextWebhook } = require('./helpers');

test('Admin API enforces authentication and supports full management workflows', async () => {
  const ctx = await startTestServer();
  const authHeaders = {
    'X-Admin-Key': 'test_admin_key_123',
    'Content-Type': 'application/json'
  };

  try {
    // 1. Unauthorized blocked
    const unauth = await fetch(`${ctx.baseUrl}/api/admin/overview`);
    assert.equal(unauth.status, 401);

    // Seed a conversation & lead (initial screening + business enquiry)
    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'adm-0',
        from: '233208000008',
        name: 'Michael',
        body: 'Hi'
      })
    );
    await ctx.postSignedWebhook(
      buildTextWebhook({
        id: 'adm-1',
        from: '233208000008',
        name: 'Michael',
        body: 'Business - I need a school management system'
      })
    );

    // 2. Overview & conversations list
    const overviewRes = await fetch(`${ctx.baseUrl}/api/admin/overview`, { headers: authHeaders });
    assert.equal(overviewRes.status, 200);
    const overview = await overviewRes.json();
    assert.equal(overview.stats.totalCustomers, 1);
    assert.equal(overview.stats.totalLeads, 1);

    const convsRes = await fetch(`${ctx.baseUrl}/api/admin/conversations`, { headers: authHeaders });
    const { conversations } = await convsRes.json();
    assert.equal(conversations.length, 1);
    const convId = conversations[0].id;
    const customerId = conversations[0].customer_id;

    // 3. Manual developer reply sends via WhatsApp and pauses automation
    const replyRes = await fetch(`${ctx.baseUrl}/api/admin/conversations/${convId}/reply`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: 'Hi Michael, this is Eric. Happy to discuss your school system!' })
    });
    assert.equal(replyRes.status, 201);
    const replyBody = await replyRes.json();
    assert.equal(replyBody.message.sender_type, 'human_admin');

    const convDetail = await (
      await fetch(`${ctx.baseUrl}/api/admin/conversations/${convId}`, { headers: authHeaders })
    ).json();
    assert.equal(convDetail.conversation.automation_paused, true);

    // 4. Resume automation
    const resumeRes = await fetch(`${ctx.baseUrl}/api/admin/conversations/${convId}/resume`, {
      method: 'POST',
      headers: authHeaders
    });
    assert.equal(resumeRes.status, 200);
    assert.equal((await resumeRes.json()).conversation.automation_paused, false);

    // 5. Update approved knowledge base
    const kbRes = await fetch(`${ctx.baseUrl}/api/admin/knowledge/service-mobile-apps`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        category: 'service',
        title: 'Mobile App Consultation',
        content: 'We advise on cross-platform mobile and web application architecture.',
        is_active: true
      })
    });
    assert.equal(kbRes.status, 200);

    // 6. Export leads CSV
    const csvRes = await fetch(`${ctx.baseUrl}/api/admin/leads.csv`, { headers: authHeaders });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /Michael/);

    // 7. Customer privacy deletion removes customer, conversation, messages & lead
    const delRes = await fetch(`${ctx.baseUrl}/api/admin/customers/${customerId}`, {
      method: 'DELETE',
      headers: authHeaders
    });
    assert.equal(delRes.status, 200);

    const afterOverview = await (
      await fetch(`${ctx.baseUrl}/api/admin/overview`, { headers: authHeaders })
    ).json();
    assert.equal(afterOverview.stats.totalCustomers, 0);
    assert.equal(afterOverview.stats.totalLeads, 0);
  } finally {
    await ctx.close();
  }
});

test('SQL migration runner and PostgresStore execute parameterized SQL queries cleanly', async () => {
  const executed = [];
  const fakeClient = {
    async query(sql, params) {
      executed.push({ sql: sql.trim().slice(0, 60), params });
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const fakePool = {
    async query(sql, params) {
      executed.push({ sql: sql.trim().slice(0, 60), params });
      if (sql.includes('SELECT filename FROM schema_migrations')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('RETURNING wa_message_id')) {
        return { rows: [{ wa_message_id: params[0] }], rowCount: 1 };
      }
      return { rows: [{ count: 0 }], rowCount: 1 };
    },
    async connect() {
      return fakeClient;
    },
    async end() {}
  };

  const applied = await runMigrations(fakePool);
  assert.deepEqual(applied, [
    '001_initial_schema.sql',
    '002_seed_knowledge_base.sql',
    '003_baileys_auth_state.sql',
    '004_updated_business_knowledge.sql',
    '005_conversation_purpose_screening.sql',
    '006_remove_fixed_chatbot_pricing.sql',
    '007_multi_tenant.sql',
    '008_orders_payments_meta.sql',
    '009_bot_brain_text.sql',
    '010_product_image_url.sql',
    '011_bot_media.sql'
  ]);

  const pgStore = new PostgresStore(fakePool);
  const claimed = await pgStore.claimWebhookMessageId('wamid.pg.1');
  assert.equal(claimed, true);
  assert.ok(executed.some((q) => q.sql.includes('INSERT INTO processed_webhooks')));
});

test('Security hardening: blocks sensitive file probes, minimizes /health, and sets no-index/no-store headers', async () => {
  const ctx = await startTestServer();
  try {
    // 1. /health returns ONLY { status: 'ok' } with no internal stats or config leak
    const healthRes = await fetch(`${ctx.baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.match(healthRes.headers.get('x-robots-tag') || '', /noindex/i);
    const healthJson = await healthRes.json();
    assert.deepEqual(healthJson, { status: 'ok' });

    // 2. robots.txt disallows crawlers
    const robotsRes = await fetch(`${ctx.baseUrl}/robots.txt`);
    assert.equal(robotsRes.status, 200);
    assert.match(await robotsRes.text(), /Disallow:\s*\//);

    // 3. Direct probes for sensitive files and path traversal are rejected with 404
    const sensitivePaths = [
      '/.env',
      '/.env.example',
      '/package.json',
      '/src/index.js',
      '/migrations/001_initial_schema.sql',
      '/.git/config',
      '/admin/.env',
      '/admin/../../.env'
    ];
    for (const p of sensitivePaths) {
      const r = await fetch(`${ctx.baseUrl}${p}`);
      assert.equal(r.status, 404, `Expected 404 for ${p}, got ${r.status}`);
    }

    // 4. Admin API sets Cache-Control: no-store and locks out brute-force attempts (429)
    let lastStatus = 0;
    for (let i = 0; i < 16; i += 1) {
      const r = await fetch(`${ctx.baseUrl}/api/admin/overview`, {
        headers: { 'X-Admin-Key': `wrong_key_${i}` }
      });
      lastStatus = r.status;
      if (i === 0) {
        assert.equal(r.status, 401);
        assert.match(r.headers.get('cache-control') || '', /no-store/i);
      }
    }
    assert.equal(lastStatus, 429, 'Expected 429 rate limit lockout after repeated failed admin logins');
  } finally {
    await ctx.close();
  }
});
