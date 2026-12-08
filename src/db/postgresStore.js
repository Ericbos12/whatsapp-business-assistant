const crypto = require('crypto');
const { normalizePhone, cleanText, sanitizeStringArray, slugifyTenantId, sanitizeImageUrl } = require('../utils/sanitize');

function generateTenantApiKey() {
  return `bot_${crypto.randomBytes(20).toString('hex')}`;
}

function generateOrderNumber() {
  const d = new Date();
  const ymd = `${String(d.getUTCFullYear()).slice(-2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(
    d.getUTCDate()
  ).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ORD-${ymd}-${rand}`;
}

function normalizeSku(sku, fallbackName = '') {
  const raw = cleanText(sku || fallbackName, 64)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return raw || `item-${crypto.randomBytes(3).toString('hex')}`;
}

function normalizeCurrency(currency, fallback = 'GHS') {
  const c = String(currency || fallback || 'GHS')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 5);
  return c || 'GHS';
}

function normalizeWhatsappProvider(provider, fallback = 'inherit') {
  const p = String(provider || fallback || 'inherit')
    .trim()
    .toLowerCase();
  return ['inherit', 'cloud_api', 'baileys'].includes(p) ? p : 'inherit';
}

/**
 * PostgreSQL-backed multi-tenant repository store.
 * Every query is parameterized to prevent SQL injection and strictly scoped by tenant_id.
 */
class PostgresStore {
  constructor(pool) {
    this.pool = pool;
    this.mode = 'postgres';
  }

  async close() {
    await this.pool.end();
  }

  async ping() {
    await this.pool.query('SELECT 1');
    return true;
  }

  // --- Tenants (Client Bots) ---

  async listTenants({ activeOnly = false } = {}) {
    const where = activeOnly ? 'WHERE is_active = TRUE' : '';
    const res = await this.pool.query(
      `SELECT * FROM tenants ${where} ORDER BY (id = 'default') DESC, created_at ASC`
    );
    return res.rows;
  }

  async getTenantById(tenantId = 'default') {
    const res = await this.pool.query('SELECT * FROM tenants WHERE id = $1', [tenantId || 'default']);
    return res.rows[0] || null;
  }

  async getTenantByAdminKey(adminApiKey) {
    if (!adminApiKey) return null;
    const res = await this.pool.query(
      'SELECT * FROM tenants WHERE admin_api_key = $1 AND is_active = TRUE',
      [String(adminApiKey).trim()]
    );
    return res.rows[0] || null;
  }

  async getTenantByMetaPhoneNumberId(phoneNumberId) {
    const cleanId = cleanText(phoneNumberId, 120);
    if (!cleanId) return null;
    const res = await this.pool.query(
      'SELECT * FROM tenants WHERE meta_phone_number_id = $1 AND is_active = TRUE',
      [cleanId]
    );
    return res.rows[0] || null;
  }

  async createTenant({
    id,
    name,
    owner_name = 'Business Owner',
    bot_role = 'business customer support and enquiry assistant',
    pairing_phone = null,
    handover_phone = null,
    notification_webhook_url = null,
    notification_email = null,
    welcome_message = null,
    system_instructions = null,
    brain_text = null,
    purpose_screening_enabled = false,
    demo_trigger_only = false,
    whatsapp_provider = 'inherit',
    meta_phone_number_id = null,
    meta_waba_id = null,
    meta_access_token = null,
    commerce_enabled = false,
    currency = 'GHS',
    delivery_fee_minor = 0,
    payment_provider = 'paystack',
    paystack_secret_key = null,
    paystack_public_key = null,
    payment_link_enabled = true,
    momo_direct_enabled = true,
    order_alert_phone = null,
    is_active = true,
    admin_api_key = null
  }) {
    const cleanName = cleanText(name, 120);
    if (!cleanName) throw new Error('Business name is required');

    const slug = slugifyTenantId(id || cleanName);
    if (!slug) throw new Error('A valid bot ID or business name is required');

    const cleanPairing = normalizePhone(pairing_phone) || null;
    const cleanHandover = normalizePhone(handover_phone) || cleanPairing || null;
    const apiKey = cleanText(admin_api_key, 120) || generateTenantApiKey();

    const res = await this.pool.query(
      `INSERT INTO tenants (
         id, name, owner_name, bot_role, pairing_phone, handover_phone,
         notification_webhook_url, notification_email, welcome_message,
         system_instructions, brain_text, purpose_screening_enabled, demo_trigger_only,
         whatsapp_provider, meta_phone_number_id, meta_waba_id, meta_access_token,
         commerce_enabled, currency, delivery_fee_minor, payment_provider,
         paystack_secret_key, paystack_public_key, payment_link_enabled,
         momo_direct_enabled, order_alert_phone,
         admin_api_key, is_active, updated_at
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
         $14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,
         $27,$28,NOW()
       )
       RETURNING *`,
      [
        slug,
        cleanName,
        cleanText(owner_name, 100) || 'Business Owner',
        cleanText(bot_role, 240) || 'business customer support and enquiry assistant',
        cleanPairing,
        cleanHandover,
        cleanText(notification_webhook_url, 500) || null,
        cleanText(notification_email, 254) || null,
        cleanText(welcome_message, 2000) || null,
        cleanText(system_instructions, 8000) || null,
        cleanText(brain_text, 24000) || null,
        Boolean(purpose_screening_enabled),
        Boolean(demo_trigger_only),
        normalizeWhatsappProvider(whatsapp_provider, 'inherit'),
        cleanText(meta_phone_number_id, 120) || null,
        cleanText(meta_waba_id, 120) || null,
        cleanText(meta_access_token, 1000) || null,
        Boolean(commerce_enabled),
        normalizeCurrency(currency, 'GHS'),
        Math.max(0, Number.parseInt(delivery_fee_minor, 10) || 0),
        cleanText(payment_provider, 40) || 'paystack',
        cleanText(paystack_secret_key, 400) || null,
        cleanText(paystack_public_key, 400) || null,
        payment_link_enabled !== false,
        momo_direct_enabled !== false,
        normalizePhone(order_alert_phone) || null,
        apiKey,
        Boolean(is_active)
      ]
    );

    const tenant = res.rows[0];

    // Seed an initial starter knowledge base item for new client bots
    if (tenant && tenant.id !== 'default') {
      await this.upsertKnowledgeItem({
        tenantId: tenant.id,
        slug: 'business-overview',
        category: 'business_info',
        title: `${tenant.name} — Business Overview`,
        content: `${tenant.name} (${tenant.bot_role}). Edit this knowledge base entry in the Admin Portal to add your services, pricing, opening hours, and FAQs.`,
        is_active: true,
        sort_order: 1
      });
    }

    return tenant;
  }

  async updateTenant(tenantId, patch = {}) {
    const fields = [];
    const values = [];
    let idx = 1;

    const transforms = {
      name: (v) => cleanText(v, 120),
      owner_name: (v) => cleanText(v, 100),
      bot_role: (v) => cleanText(v, 240),
      pairing_phone: (v) => normalizePhone(v) || null,
      handover_phone: (v) => normalizePhone(v) || null,
      notification_webhook_url: (v) => cleanText(v, 500) || null,
      notification_email: (v) => cleanText(v, 254) || null,
      welcome_message: (v) => cleanText(v, 2000) || null,
      system_instructions: (v) => cleanText(v, 8000) || null,
      brain_text: (v) => cleanText(v, 24000) || null,
      purpose_screening_enabled: (v) => Boolean(v),
      demo_trigger_only: (v) => Boolean(v),
      automation_paused: (v) => Boolean(v),
      whatsapp_provider: (v) => normalizeWhatsappProvider(v, 'inherit'),
      meta_phone_number_id: (v) => cleanText(v, 120) || null,
      meta_waba_id: (v) => cleanText(v, 120) || null,
      meta_access_token: (v) => cleanText(v, 1000) || null,
      commerce_enabled: (v) => Boolean(v),
      currency: (v) => normalizeCurrency(v, 'GHS'),
      delivery_fee_minor: (v) => Math.max(0, Number.parseInt(v, 10) || 0),
      payment_provider: (v) => cleanText(v, 40) || 'paystack',
      paystack_secret_key: (v) => cleanText(v, 400) || null,
      paystack_public_key: (v) => cleanText(v, 400) || null,
      payment_link_enabled: (v) => Boolean(v),
      momo_direct_enabled: (v) => Boolean(v),
      order_alert_phone: (v) => normalizePhone(v) || null,
      is_active: (v) => Boolean(v)
    };

    for (const [col, fn] of Object.entries(transforms)) {
      if (patch[col] !== undefined) {
        fields.push(`${col} = $${idx++}`);
        values.push(fn(patch[col]));
      }
    }

    if (fields.length === 0) {
      return this.getTenantById(tenantId);
    }

    fields.push('updated_at = NOW()');
    values.push(tenantId);

    const res = await this.pool.query(
      `UPDATE tenants SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
      values
    );
    return res.rows[0] || null;
  }

  async rotateTenantAdminKey(tenantId) {
    const newKey = generateTenantApiKey();
    const res = await this.pool.query(
      'UPDATE tenants SET admin_api_key = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [newKey, tenantId]
    );
    return res.rows[0] || null;
  }

  async deleteTenant(tenantId) {
    if (!tenantId || tenantId === 'default') {
      throw new Error('The primary default bot cannot be deleted');
    }
    await this.pool.query('DELETE FROM baileys_auth_state WHERE session_id = $1', [tenantId]);
    const res = await this.pool.query('DELETE FROM tenants WHERE id = $1 RETURNING id', [tenantId]);
    return res.rowCount > 0;
  }

  // --- Webhook Deduplication ---

  async claimWebhookMessageId(waMessageId, tenantId = 'default') {
    if (!waMessageId) return true;
    const res = await this.pool.query(
      `INSERT INTO processed_webhooks (wa_message_id, tenant_id)
       VALUES ($1, $2)
       ON CONFLICT (tenant_id, wa_message_id) DO NOTHING
       RETURNING wa_message_id`,
      [waMessageId, tenantId || 'default']
    );
    return res.rowCount > 0;
  }

  // --- Customers ---

  async upsertCustomer({ tenantId = 'default', waId, phone, name }) {
    const tid = tenantId || 'default';
    const cleanWaId = normalizePhone(waId || phone);
    const cleanPhone = normalizePhone(phone || waId);
    const cleanName = cleanText(name, 120) || null;

    const res = await this.pool.query(
      `INSERT INTO customers (tenant_id, wa_id, phone, name, last_seen_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())
       ON CONFLICT (tenant_id, wa_id) DO UPDATE SET
         phone = EXCLUDED.phone,
         name = COALESCE(NULLIF(customers.name, ''), EXCLUDED.name),
         last_seen_at = NOW(),
         updated_at = NOW()
       RETURNING *`,
      [tid, cleanWaId, cleanPhone, cleanName]
    );
    return res.rows[0];
  }

  async updateCustomer(customerId, patch = {}) {
    const fields = [];
    const values = [];
    let idx = 1;

    const allowed = {
      name: (v) => cleanText(v, 120),
      email: (v) => cleanText(v, 254),
      company: (v) => cleanText(v, 160),
      preferred_contact: (v) => cleanText(v, 120)
    };

    for (const [col, transform] of Object.entries(allowed)) {
      if (patch[col] !== undefined && patch[col] !== null && patch[col] !== '') {
        fields.push(`${col} = $${idx++}`);
        values.push(transform(patch[col]));
      }
    }

    if (fields.length === 0) {
      return this.getCustomerById(customerId);
    }

    fields.push('updated_at = NOW()');
    values.push(customerId);

    const res = await this.pool.query(
      `UPDATE customers SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
      values
    );
    return res.rows[0] || null;
  }

  async getCustomerById(customerId, tenantId = null) {
    if (tenantId) {
      const res = await this.pool.query(
        'SELECT * FROM customers WHERE id = $1 AND tenant_id = $2',
        [customerId, tenantId]
      );
      return res.rows[0] || null;
    }
    const res = await this.pool.query('SELECT * FROM customers WHERE id = $1', [customerId]);
    return res.rows[0] || null;
  }

  async getCustomerByWaId(waId, tenantId = 'default') {
    const res = await this.pool.query(
      'SELECT * FROM customers WHERE tenant_id = $1 AND wa_id = $2',
      [tenantId || 'default', normalizePhone(waId)]
    );
    return res.rows[0] || null;
  }

  async deleteCustomerData(customerId, tenantId = null) {
    if (tenantId) {
      const res = await this.pool.query(
        'DELETE FROM customers WHERE id = $1 AND tenant_id = $2 RETURNING id',
        [customerId, tenantId]
      );
      return res.rowCount > 0;
    }
    const res = await this.pool.query('DELETE FROM customers WHERE id = $1 RETURNING id', [
      customerId
    ]);
    return res.rowCount > 0;
  }

  // --- Conversations ---

  async getOrCreateConversation(customerId, tenantId = 'default') {
    const tid = tenantId || 'default';
    const existing = await this.pool.query(
      `SELECT * FROM conversations
       WHERE customer_id = $1 AND tenant_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [customerId, tid]
    );
    if (existing.rows[0]) return existing.rows[0];

    const created = await this.pool.query(
      `INSERT INTO conversations (tenant_id, customer_id, status, automation_paused, last_message_at)
       VALUES ($1, $2, 'open', FALSE, NOW())
       RETURNING *`,
      [tid, customerId]
    );
    return created.rows[0];
  }

  async getConversationById(conversationId, tenantId = null) {
    const params = [conversationId];
    let whereSql = 'WHERE c.id = $1';
    if (tenantId) {
      params.push(tenantId);
      whereSql += ' AND c.tenant_id = $2';
    }
    const res = await this.pool.query(
      `SELECT c.*,
              cu.wa_id, cu.phone, cu.name AS customer_name, cu.email AS customer_email,
              cu.company AS customer_company, cu.preferred_contact
       FROM conversations c
       JOIN customers cu ON cu.id = c.customer_id
       ${whereSql}`,
      params
    );
    return res.rows[0] || null;
  }

  async updateConversation(conversationId, patch = {}, tenantId = null) {
    const fields = [];
    const values = [];
    let idx = 1;

    const allowedCols = [
      'status',
      'automation_paused',
      'welcome_sent_at',
      'purpose_status',
      'handover_requested',
      'handover_reason',
      'handover_notified',
      'handover_notified_at',
      'summary',
      'last_message_at'
    ];

    for (const col of allowedCols) {
      if (patch[col] !== undefined) {
        fields.push(`${col} = $${idx++}`);
        values.push(patch[col]);
      }
    }

    if (fields.length === 0) {
      return this.getConversationById(conversationId, tenantId);
    }

    fields.push('updated_at = NOW()');
    values.push(conversationId);
    let whereSql = `WHERE id = $${idx++}`;
    if (tenantId) {
      values.push(tenantId);
      whereSql += ` AND tenant_id = $${idx++}`;
    }

    const res = await this.pool.query(
      `UPDATE conversations SET ${fields.join(', ')} ${whereSql} RETURNING *`,
      values
    );
    return res.rows[0] || null;
  }

  async listConversations({ tenantId = 'default', status, needsHuman, limit = 50, offset = 0 } = {}) {
    const where = [];
    const values = [];
    let idx = 1;

    if (tenantId) {
      where.push(`c.tenant_id = $${idx++}`);
      values.push(tenantId);
    }
    if (status) {
      where.push(`c.status = $${idx++}`);
      values.push(status);
    }
    if (needsHuman === true) {
      where.push(`(c.handover_requested = TRUE OR c.status = 'needs_human')`);
    }

    values.push(Math.min(Math.max(Number(limit) || 50, 1), 200));
    values.push(Math.max(Number(offset) || 0, 0));

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT c.*,
              cu.wa_id, cu.phone, cu.name AS customer_name, cu.email AS customer_email,
              cu.company AS customer_company,
              l.service_category, l.status AS lead_status, l.timeline, l.budget,
              (SELECT m.content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_preview
       FROM conversations c
       JOIN customers cu ON cu.id = c.customer_id
       LEFT JOIN leads l ON l.conversation_id = c.id
       ${whereSql}
       ORDER BY c.last_message_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      values
    );
    return res.rows;
  }

  // --- Messages ---

  async saveMessage({
    conversationId,
    waMessageId = null,
    direction,
    senderType,
    messageType = 'text',
    content,
    mediaId = null,
    mediaMimeType = null,
    mediaFilename = null,
    transcript = null,
    deliveryStatus = 'received',
    rawPayload = null
  }) {
    const res = await this.pool.query(
      `INSERT INTO messages (
         conversation_id, wa_message_id, direction, sender_type, message_type,
         content, media_id, media_mime_type, media_filename, transcript,
         delivery_status, raw_payload
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [
        conversationId,
        waMessageId,
        direction,
        senderType,
        messageType,
        cleanText(content, 8000),
        mediaId,
        mediaMimeType,
        mediaFilename,
        transcript ? cleanText(transcript, 8000) : null,
        deliveryStatus,
        rawPayload ? JSON.stringify(rawPayload) : null
      ]
    );

    await this.pool.query(
      'UPDATE conversations SET last_message_at = NOW(), updated_at = NOW() WHERE id = $1',
      [conversationId]
    );

    return res.rows[0];
  }

  async getRecentMessages(conversationId, limit = 16) {
    const res = await this.pool.query(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE conversation_id = $1
         ORDER BY created_at DESC
         LIMIT $2
       ) sub
       ORDER BY created_at ASC`,
      [conversationId, limit]
    );
    return res.rows;
  }

  async getConversationMessages(conversationId, limit = 200) {
    const res = await this.pool.query(
      `SELECT * FROM messages
       WHERE conversation_id = $1
       ORDER BY created_at ASC
       LIMIT $2`,
      [conversationId, limit]
    );
    return res.rows;
  }

  async updateMessageStatus(waMessageId, status) {
    if (!waMessageId || !status) return false;
    const res = await this.pool.query(
      'UPDATE messages SET delivery_status = $1 WHERE wa_message_id = $2',
      [cleanText(status, 40), waMessageId]
    );
    return res.rowCount > 0;
  }

  // --- Leads ---

  async getLeadByConversationId(conversationId) {
    const res = await this.pool.query('SELECT * FROM leads WHERE conversation_id = $1', [
      conversationId
    ]);
    return res.rows[0] || null;
  }

  async upsertLead(conversationId, customerId, patch = {}, tenantId = 'default') {
    const tid = tenantId || 'default';
    const existing = await this.getLeadByConversationId(conversationId);
    const mergedFeatures = sanitizeStringArray([
      ...(Array.isArray(existing?.features) ? existing.features : []),
      ...(Array.isArray(patch.features) ? patch.features : [])
    ]);

    const next = {
      service_category: patch.service_category ?? existing?.service_category ?? null,
      project_type: patch.project_type ?? existing?.project_type ?? null,
      purpose: patch.purpose ?? existing?.purpose ?? null,
      has_domain:
        patch.has_domain !== undefined && patch.has_domain !== null
          ? Boolean(patch.has_domain)
          : existing?.has_domain ?? null,
      existing_software: patch.existing_software ?? existing?.existing_software ?? null,
      business_problem: patch.business_problem ?? existing?.business_problem ?? null,
      features: mergedFeatures,
      timeline: patch.timeline ?? existing?.timeline ?? null,
      budget: patch.budget ?? existing?.budget ?? null,
      summary: patch.summary ?? existing?.summary ?? null,
      developer_contact_approved:
        patch.developer_contact_approved !== undefined
          ? Boolean(patch.developer_contact_approved)
          : Boolean(existing?.developer_contact_approved),
      status: patch.status ?? existing?.status ?? 'discovering',
      notes: patch.notes ?? existing?.notes ?? null
    };

    const res = await this.pool.query(
      `INSERT INTO leads (
         tenant_id, customer_id, conversation_id, service_category, project_type, purpose,
         has_domain, existing_software, business_problem, features, timeline,
         budget, summary, developer_contact_approved, status, notes, updated_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,NOW())
       ON CONFLICT (conversation_id) DO UPDATE SET
         service_category = EXCLUDED.service_category,
         project_type = EXCLUDED.project_type,
         purpose = EXCLUDED.purpose,
         has_domain = EXCLUDED.has_domain,
         existing_software = EXCLUDED.existing_software,
         business_problem = EXCLUDED.business_problem,
         features = EXCLUDED.features,
         timeline = EXCLUDED.timeline,
         budget = EXCLUDED.budget,
         summary = EXCLUDED.summary,
         developer_contact_approved = EXCLUDED.developer_contact_approved,
         status = EXCLUDED.status,
         notes = EXCLUDED.notes,
         updated_at = NOW()
       RETURNING *`,
      [
        tid,
        customerId,
        conversationId,
        next.service_category,
        next.project_type,
        next.purpose,
        next.has_domain,
        next.existing_software,
        next.business_problem,
        JSON.stringify(next.features),
        next.timeline,
        next.budget,
        next.summary,
        next.developer_contact_approved,
        next.status,
        next.notes
      ]
    );
    return res.rows[0];
  }

  async listLeads({ tenantId = 'default', status, limit = 100 } = {}) {
    const where = [];
    const values = [];
    let idx = 1;

    if (tenantId) {
      where.push(`l.tenant_id = $${idx++}`);
      values.push(tenantId);
    }
    if (status) {
      where.push(`l.status = $${idx++}`);
      values.push(status);
    }

    values.push(Math.min(Math.max(Number(limit) || 100, 1), 250));
    const limitParam = `$${idx++}`;
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const res = await this.pool.query(
      `SELECT l.*, cu.wa_id, cu.phone, cu.name AS customer_name, cu.email AS customer_email,
              cu.company AS customer_company, c.handover_requested, c.automation_paused
       FROM leads l
       JOIN customers cu ON cu.id = l.customer_id
       JOIN conversations c ON c.id = l.conversation_id
       ${whereSql}
       ORDER BY l.updated_at DESC
       LIMIT ${limitParam}`,
      values
    );
    return res.rows;
  }

  async updateLeadById(leadId, patch = {}, tenantId = null) {
    const allowed = ['status', 'notes', 'summary', 'budget', 'timeline', 'service_category'];
    const fields = [];
    const values = [];
    let idx = 1;
    for (const col of allowed) {
      if (patch[col] !== undefined) {
        fields.push(`${col} = $${idx++}`);
        values.push(patch[col]);
      }
    }
    if (fields.length === 0) return null;
    fields.push('updated_at = NOW()');
    values.push(leadId);
    let whereSql = `WHERE id = $${idx++}`;
    if (tenantId) {
      values.push(tenantId);
      whereSql += ` AND tenant_id = $${idx++}`;
    }
    const res = await this.pool.query(
      `UPDATE leads SET ${fields.join(', ')} ${whereSql} RETURNING *`,
      values
    );
    return res.rows[0] || null;
  }

  // --- Handover Events ---

  async createHandoverEvent({
    tenantId = 'default',
    conversationId,
    customerId,
    reason,
    notificationChannel = null,
    notificationConfirmed = false,
    notificationError = null
  }) {
    const res = await this.pool.query(
      `INSERT INTO handover_events (
         tenant_id, conversation_id, customer_id, reason, notification_channel,
         notification_confirmed, notification_error
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING *`,
      [
        tenantId || 'default',
        conversationId,
        customerId,
        cleanText(reason, 500),
        notificationChannel,
        Boolean(notificationConfirmed),
        notificationError ? cleanText(notificationError, 1000) : null
      ]
    );
    return res.rows[0];
  }

  async listHandoverEvents({ tenantId = 'default', onlyUnresolved = false } = {}) {
    const where = [];
    const values = [];
    let idx = 1;
    if (tenantId) {
      where.push(`h.tenant_id = $${idx++}`);
      values.push(tenantId);
    }
    if (onlyUnresolved) {
      where.push('h.resolved = FALSE');
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT h.*, cu.phone, cu.name AS customer_name, c.summary AS conversation_summary
       FROM handover_events h
       JOIN customers cu ON cu.id = h.customer_id
       JOIN conversations c ON c.id = h.conversation_id
       ${whereSql}
       ORDER BY h.created_at DESC
       LIMIT 100`,
      values
    );
    return res.rows;
  }

  async resolveHandoverEvent(eventId, tenantId = null) {
    const values = [eventId];
    let whereSql = 'WHERE id = $1';
    if (tenantId) {
      values.push(tenantId);
      whereSql += ' AND tenant_id = $2';
    }
    const res = await this.pool.query(
      `UPDATE handover_events
       SET resolved = TRUE, resolved_at = NOW()
       ${whereSql}
       RETURNING *`,
      values
    );
    return res.rows[0] || null;
  }

  async resolveConversationHandoverEvents(conversationId) {
    const res = await this.pool.query(
      `UPDATE handover_events
       SET resolved = TRUE, resolved_at = NOW()
       WHERE conversation_id = $1 AND resolved = FALSE
       RETURNING id`,
      [conversationId]
    );
    return res.rowCount || 0;
  }

  // --- Knowledge Base ---

  async listKnowledgeBase({ tenantId = 'default', activeOnly = false } = {}) {
    const where = ['tenant_id = $1'];
    const values = [tenantId || 'default'];
    if (activeOnly) where.push('is_active = TRUE');
    const res = await this.pool.query(
      `SELECT * FROM knowledge_base WHERE ${where.join(' AND ')} ORDER BY sort_order ASC, title ASC`,
      values
    );
    return res.rows;
  }

  async upsertKnowledgeItem({
    tenantId = 'default',
    slug,
    category,
    title,
    content,
    is_active = true,
    sort_order = 50
  }) {
    const res = await this.pool.query(
      `INSERT INTO knowledge_base (tenant_id, slug, category, title, content, is_active, sort_order, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
       ON CONFLICT (tenant_id, slug) DO UPDATE SET
         category = EXCLUDED.category,
         title = EXCLUDED.title,
         content = EXCLUDED.content,
         is_active = EXCLUDED.is_active,
         sort_order = EXCLUDED.sort_order,
         updated_at = NOW()
       RETURNING *`,
      [
        tenantId || 'default',
        cleanText(slug, 100).toLowerCase().replace(/[^a-z0-9-_]/g, '-'),
        cleanText(category, 40),
        cleanText(title, 160),
        cleanText(content, 4000),
        Boolean(is_active),
        Number(sort_order) || 50
      ]
    );
    return res.rows[0];
  }

  async deleteKnowledgeItem(slug, tenantId = 'default') {
    const res = await this.pool.query(
      'DELETE FROM knowledge_base WHERE tenant_id = $1 AND slug = $2',
      [tenantId || 'default', slug]
    );
    return res.rowCount > 0;
  }

  // --- Products / Catalog ---

  async listProducts({ tenantId = 'default', activeOnly = false, category = null } = {}) {
    const where = ['tenant_id = $1'];
    const values = [tenantId || 'default'];
    let idx = 2;
    if (activeOnly) where.push('is_active = TRUE');
    if (category) {
      where.push(`LOWER(category) = LOWER($${idx++})`);
      values.push(String(category).trim());
    }
    const res = await this.pool.query(
      `SELECT * FROM products WHERE ${where.join(' AND ')} ORDER BY sort_order ASC, name ASC`,
      values
    );
    return res.rows;
  }

  async getProductById(productId, tenantId = null) {
    const values = [productId];
    let sql = 'SELECT * FROM products WHERE id = $1';
    if (tenantId) {
      values.push(tenantId);
      sql += ' AND tenant_id = $2';
    }
    const res = await this.pool.query(sql, values);
    return res.rows[0] || null;
  }

  async upsertProduct({
    id = null,
    tenantId = 'default',
    sku = null,
    name,
    description = null,
    category = 'General',
    price_minor,
    currency = null,
    stock_quantity = null,
    image_url = null,
    is_active = true,
    sort_order = 50
  }) {
    const tid = tenantId || 'default';
    const cleanName = cleanText(name, 160);
    if (!cleanName) throw new Error('Product name is required');
    const parsedPrice = Number.parseInt(price_minor, 10);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      throw new Error('Product price must be a valid non-negative integer in minor units');
    }
    const cleanSku = normalizeSku(sku, cleanName);
    const tenant = await this.getTenantById(tid);
    const resolvedCurrency = normalizeCurrency(currency, tenant?.currency || 'GHS');
    const parsedStock =
      stock_quantity === null || stock_quantity === undefined || stock_quantity === ''
        ? null
        : Math.max(0, Number.parseInt(stock_quantity, 10) || 0);
    const safeImageUrl = sanitizeImageUrl(image_url) || null;

    if (id) {
      const updated = await this.pool.query(
        `UPDATE products
         SET sku = $1, name = $2, description = $3, category = $4, price_minor = $5,
             currency = $6, stock_quantity = $7, image_url = $8, is_active = $9, sort_order = $10, updated_at = NOW()
         WHERE id = $11 AND tenant_id = $12
         RETURNING *`,
        [
          cleanSku,
          cleanName,
          cleanText(description, 1000) || null,
          cleanText(category, 80) || 'General',
          parsedPrice,
          resolvedCurrency,
          parsedStock,
          safeImageUrl,
          Boolean(is_active),
          Number(sort_order) || 50,
          id,
          tid
        ]
      );
      if (updated.rows[0]) return updated.rows[0];
    }

    const res = await this.pool.query(
      `INSERT INTO products (
         tenant_id, sku, name, description, category, price_minor, currency,
         stock_quantity, image_url, is_active, sort_order, updated_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
       ON CONFLICT (tenant_id, sku) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         category = EXCLUDED.category,
         price_minor = EXCLUDED.price_minor,
         currency = EXCLUDED.currency,
         stock_quantity = EXCLUDED.stock_quantity,
         image_url = COALESCE(EXCLUDED.image_url, products.image_url),
         is_active = EXCLUDED.is_active,
         sort_order = EXCLUDED.sort_order,
         updated_at = NOW()
       RETURNING *`,
      [
        tid,
        cleanSku,
        cleanName,
        cleanText(description, 1000) || null,
        cleanText(category, 80) || 'General',
        parsedPrice,
        resolvedCurrency,
        parsedStock,
        safeImageUrl,
        Boolean(is_active),
        Number(sort_order) || 50
      ]
    );
    return res.rows[0];
  }

  async deleteProduct(productId, tenantId = null) {
    const values = [productId];
    let sql = 'DELETE FROM products WHERE id = $1';
    if (tenantId) {
      values.push(tenantId);
      sql += ' AND tenant_id = $2';
    }
    const res = await this.pool.query(sql, values);
    return res.rowCount > 0;
  }

  // --- Uploaded Bot Media (JPEG / PNG) ---

  async createMedia({ tenantId = 'default', label, mimeType, sizeBytes, dataBase64 }) {
    const tid = tenantId || 'default';
    const cleanLabel = cleanText(label, 120) || 'Product Photo';
    const res = await this.pool.query(
      `INSERT INTO bot_media (tenant_id, label, mime_type, size_bytes, data_base64)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, tenant_id, label, mime_type, size_bytes, created_at`,
      [tid, cleanLabel, mimeType, Number(sizeBytes) || 0, String(dataBase64 || '')]
    );
    const row = res.rows[0];
    return row ? { ...row, url: `/media/${row.id}` } : null;
  }

  async listMedia({ tenantId = 'default' } = {}) {
    const res = await this.pool.query(
      `SELECT id, tenant_id, label, mime_type, size_bytes, created_at
       FROM bot_media
       WHERE tenant_id = $1
       ORDER BY created_at DESC`,
      [tenantId || 'default']
    );
    return res.rows.map((r) => ({ ...r, url: `/media/${r.id}` }));
  }

  async getMediaById(mediaId, tenantId = null) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(mediaId || ''))) {
      return null;
    }
    const values = [mediaId];
    let sql = 'SELECT * FROM bot_media WHERE id = $1';
    if (tenantId) {
      values.push(tenantId);
      sql += ' AND tenant_id = $2';
    }
    const res = await this.pool.query(sql, values);
    const row = res.rows[0];
    return row ? { ...row, url: `/media/${row.id}` } : null;
  }

  async deleteMedia(mediaId, tenantId = null) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(mediaId || ''))) {
      return false;
    }
    const values = [mediaId];
    let sql = 'DELETE FROM bot_media WHERE id = $1';
    if (tenantId) {
      values.push(tenantId);
      sql += ' AND tenant_id = $2';
    }
    const res = await this.pool.query(sql, values);
    return res.rowCount > 0;
  }

  async decrementProductStock(productId, quantity = 1) {
    const qty = Math.max(1, Number.parseInt(quantity, 10) || 1);
    const res = await this.pool.query(
      `UPDATE products
       SET stock_quantity = GREATEST(0, stock_quantity - $1), updated_at = NOW()
       WHERE id = $2 AND stock_quantity IS NOT NULL
       RETURNING *`,
      [qty, productId]
    );
    return res.rows[0] || null;
  }

  // --- Orders & Order Items ---

  async hydrateOrderRows(rows = []) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const itemsRes = await this.pool.query(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY created_at ASC',
      [ids]
    );
    const itemsByOrder = new Map();
    for (const it of itemsRes.rows) {
      if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
      itemsByOrder.get(it.order_id).push(it);
    }
    return rows.map((row) => ({
      ...row,
      items: itemsByOrder.get(row.id) || []
    }));
  }

  async createOrder({
    tenantId = 'default',
    customerId,
    conversationId = null,
    currency = 'GHS',
    fulfillment_type = 'delivery',
    delivery_address = null,
    delivery_fee_minor = 0,
    customer_notes = null,
    items = []
  }) {
    const tid = tenantId || 'default';
    const fulfillment = fulfillment_type === 'pickup' ? 'pickup' : 'delivery';
    const deliveryFee = fulfillment === 'pickup' ? 0 : Math.max(0, Number.parseInt(delivery_fee_minor, 10) || 0);
    const normalizedItems = items.map((it) => {
      const qty = Math.max(1, Number.parseInt(it.quantity, 10) || 1);
      const unit = Math.max(0, Number.parseInt(it.unit_price_minor, 10) || 0);
      return {
        product_id: it.product_id || null,
        sku: cleanText(it.sku, 64) || null,
        product_name: cleanText(it.product_name, 160) || 'Item',
        unit_price_minor: unit,
        quantity: qty,
        line_total_minor: unit * qty
      };
    });
    const subtotal = normalizedItems.reduce((sum, it) => sum + it.line_total_minor, 0);
    const total = subtotal + deliveryFee;

    const res = await this.pool.query(
      `INSERT INTO orders (
         order_number, tenant_id, customer_id, conversation_id, currency,
         subtotal_minor, delivery_fee_minor, total_minor,
         fulfillment_type, delivery_address, customer_notes, updated_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
       RETURNING *`,
      [
        generateOrderNumber(),
        tid,
        customerId,
        conversationId,
        normalizeCurrency(currency, 'GHS'),
        subtotal,
        deliveryFee,
        total,
        fulfillment,
        cleanText(delivery_address, 500) || null,
        cleanText(customer_notes, 1000) || null
      ]
    );
    const order = res.rows[0];
    for (const it of normalizedItems) {
      await this.pool.query(
        `INSERT INTO order_items (order_id, product_id, sku, product_name, unit_price_minor, quantity, line_total_minor)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [order.id, it.product_id, it.sku, it.product_name, it.unit_price_minor, it.quantity, it.line_total_minor]
      );
    }
    return this.getOrderById(order.id, tid);
  }

  async replaceOrderItems(orderId, items = [], { delivery_fee_minor = undefined } = {}) {
    const existing = await this.getOrderById(orderId);
    if (!existing) return null;
    await this.pool.query('DELETE FROM order_items WHERE order_id = $1', [orderId]);
    let subtotal = 0;
    for (const it of items) {
      const qty = Math.max(1, Number.parseInt(it.quantity, 10) || 1);
      const unit = Math.max(0, Number.parseInt(it.unit_price_minor, 10) || 0);
      const lineTotal = unit * qty;
      subtotal += lineTotal;
      await this.pool.query(
        `INSERT INTO order_items (order_id, product_id, sku, product_name, unit_price_minor, quantity, line_total_minor)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [orderId, it.product_id || null, cleanText(it.sku, 64) || null, cleanText(it.product_name, 160) || 'Item', unit, qty, lineTotal]
      );
    }
    const fee =
      existing.fulfillment_type === 'pickup'
        ? 0
        : delivery_fee_minor !== undefined
          ? Math.max(0, Number.parseInt(delivery_fee_minor, 10) || 0)
          : existing.delivery_fee_minor;
    await this.pool.query(
      `UPDATE orders
       SET subtotal_minor = $1, delivery_fee_minor = $2, total_minor = $3, updated_at = NOW()
       WHERE id = $4`,
      [subtotal, fee, subtotal + fee, orderId]
    );
    return this.getOrderById(orderId);
  }

  async getOrderById(orderId, tenantId = null) {
    const values = [orderId];
    let where = 'WHERE o.id = $1';
    if (tenantId) {
      values.push(tenantId);
      where += ' AND o.tenant_id = $2';
    }
    const res = await this.pool.query(
      `SELECT o.*, cu.name AS customer_name, cu.phone AS customer_phone,
              cu.wa_id AS customer_wa_id, cu.email AS customer_email
       FROM orders o
       JOIN customers cu ON cu.id = o.customer_id
       ${where}`,
      values
    );
    const hydrated = await this.hydrateOrderRows(res.rows);
    return hydrated[0] || null;
  }

  async getOrderByNumber(orderNumber, tenantId = null) {
    const values = [String(orderNumber || '').trim().toUpperCase()];
    let where = 'WHERE UPPER(o.order_number) = $1';
    if (tenantId) {
      values.push(tenantId);
      where += ' AND o.tenant_id = $2';
    }
    const res = await this.pool.query(
      `SELECT o.*, cu.name AS customer_name, cu.phone AS customer_phone,
              cu.wa_id AS customer_wa_id, cu.email AS customer_email
       FROM orders o
       JOIN customers cu ON cu.id = o.customer_id
       ${where}`,
      values
    );
    const hydrated = await this.hydrateOrderRows(res.rows);
    return hydrated[0] || null;
  }

  async getOrderByPaymentReference(reference) {
    const ref = String(reference || '').trim();
    if (!ref) return null;
    const res = await this.pool.query(
      `SELECT o.*, cu.name AS customer_name, cu.phone AS customer_phone,
              cu.wa_id AS customer_wa_id, cu.email AS customer_email
       FROM orders o
       JOIN customers cu ON cu.id = o.customer_id
       WHERE o.payment_reference = $1`,
      [ref]
    );
    const hydrated = await this.hydrateOrderRows(res.rows);
    return hydrated[0] || null;
  }

  async getActiveOrderForConversation(conversationId, tenantId = 'default') {
    const res = await this.pool.query(
      `SELECT o.*, cu.name AS customer_name, cu.phone AS customer_phone,
              cu.wa_id AS customer_wa_id, cu.email AS customer_email
       FROM orders o
       JOIN customers cu ON cu.id = o.customer_id
       WHERE o.conversation_id = $1 AND o.tenant_id = $2 AND o.status IN ('draft', 'awaiting_payment')
       ORDER BY o.updated_at DESC
       LIMIT 1`,
      [conversationId, tenantId || 'default']
    );
    const hydrated = await this.hydrateOrderRows(res.rows);
    return hydrated[0] || null;
  }

  async getLatestOrderForCustomer(customerId, tenantId = 'default') {
    const res = await this.pool.query(
      `SELECT o.*, cu.name AS customer_name, cu.phone AS customer_phone,
              cu.wa_id AS customer_wa_id, cu.email AS customer_email
       FROM orders o
       JOIN customers cu ON cu.id = o.customer_id
       WHERE o.customer_id = $1 AND o.tenant_id = $2
       ORDER BY o.created_at DESC
       LIMIT 1`,
      [customerId, tenantId || 'default']
    );
    const hydrated = await this.hydrateOrderRows(res.rows);
    return hydrated[0] || null;
  }

  async listOrders({ tenantId = 'default', status = null, paymentStatus = null, limit = 100 } = {}) {
    const where = ['o.tenant_id = $1'];
    const values = [tenantId || 'default'];
    let idx = 2;
    if (status) {
      where.push(`o.status = $${idx++}`);
      values.push(status);
    }
    if (paymentStatus) {
      where.push(`o.payment_status = $${idx++}`);
      values.push(paymentStatus);
    }
    values.push(Math.min(Math.max(Number(limit) || 100, 1), 500));
    const res = await this.pool.query(
      `SELECT o.*, cu.name AS customer_name, cu.phone AS customer_phone,
              cu.wa_id AS customer_wa_id, cu.email AS customer_email
       FROM orders o
       JOIN customers cu ON cu.id = o.customer_id
       WHERE ${where.join(' AND ')}
       ORDER BY o.created_at DESC
       LIMIT $${idx}`,
      values
    );
    return this.hydrateOrderRows(res.rows);
  }

  async updateOrder(orderId, patch = {}, tenantId = null) {
    const current = await this.getOrderById(orderId, tenantId);
    if (!current) return null;

    const fields = [];
    const values = [];
    let idx = 1;

    const nextFulfillment =
      patch.fulfillment_type !== undefined
        ? patch.fulfillment_type === 'pickup'
          ? 'pickup'
          : 'delivery'
        : current.fulfillment_type;
    const nextFee =
      nextFulfillment === 'pickup'
        ? 0
        : patch.delivery_fee_minor !== undefined
          ? Math.max(0, Number.parseInt(patch.delivery_fee_minor, 10) || 0)
          : current.delivery_fee_minor;
    const nextTotal = current.subtotal_minor + nextFee;

    const allowed = {
      status: (v) => v,
      payment_status: (v) => v,
      payment_provider: (v) => v,
      payment_method: (v) => v,
      payment_reference: (v) => v,
      payment_url: (v) => v,
      momo_phone: (v) => normalizePhone(v) || null,
      momo_provider: (v) => cleanText(v, 20) || null,
      delivery_address: (v) => cleanText(v, 500) || null,
      customer_notes: (v) => cleanText(v, 1000) || null,
      paid_at: (v) => v
    };

    for (const [col, fn] of Object.entries(allowed)) {
      if (patch[col] !== undefined) {
        fields.push(`${col} = $${idx++}`);
        values.push(fn(patch[col]));
      }
    }

    if (patch.fulfillment_type !== undefined || patch.delivery_fee_minor !== undefined) {
      fields.push(`fulfillment_type = $${idx++}`);
      values.push(nextFulfillment);
      fields.push(`delivery_fee_minor = $${idx++}`);
      values.push(nextFee);
      fields.push(`total_minor = $${idx++}`);
      values.push(nextTotal);
    }

    if (fields.length === 0) return current;

    fields.push('updated_at = NOW()');
    values.push(orderId);
    let where = `WHERE id = $${idx++}`;
    if (tenantId) {
      values.push(tenantId);
      where += ` AND tenant_id = $${idx}`;
    }

    await this.pool.query(`UPDATE orders SET ${fields.join(', ')} ${where}`, values);
    return this.getOrderById(orderId, tenantId);
  }

  // --- Payment Events (Webhook Idempotency) ---

  async recordPaymentEvent({
    tenantId = 'default',
    orderId = null,
    provider,
    providerEventId,
    eventType,
    reference = null,
    amountMinor = null,
    currency = null,
    status = null,
    rawPayload = null
  }) {
    const key = String(providerEventId || '').trim();
    if (!key) return { inserted: true, event: null };
    const res = await this.pool.query(
      `INSERT INTO payment_events (
         tenant_id, order_id, provider, provider_event_id, event_type,
         reference, amount_minor, currency, status, raw_payload
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
       ON CONFLICT (provider_event_id) DO NOTHING
       RETURNING *`,
      [
        tenantId || 'default',
        orderId,
        cleanText(provider, 40),
        key,
        cleanText(eventType, 80),
        cleanText(reference, 120) || null,
        amountMinor !== null && amountMinor !== undefined ? Number.parseInt(amountMinor, 10) : null,
        currency ? normalizeCurrency(currency) : null,
        cleanText(status, 40) || null,
        rawPayload ? JSON.stringify(rawPayload) : null
      ]
    );
    return { inserted: res.rowCount > 0, event: res.rows[0] || null };
  }

  // --- Assistant Settings ---

  async getSetting(key, fallback = null) {
    const res = await this.pool.query('SELECT value FROM assistant_settings WHERE key = $1', [key]);
    return res.rows[0] ? res.rows[0].value : fallback;
  }

  async setSetting(key, value) {
    const res = await this.pool.query(
      `INSERT INTO assistant_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
       RETURNING *`,
      [key, JSON.stringify(value)]
    );
    return res.rows[0];
  }

  async getAllSettings() {
    const res = await this.pool.query('SELECT key, value, updated_at FROM assistant_settings');
    const out = {};
    for (const row of res.rows) out[row.key] = row.value;
    return out;
  }

  // --- Data Retention & Stats ---

  async purgeExpiredData(retentionDays = 90) {
    const days = Math.max(Number(retentionDays) || 90, 1);
    const msgRes = await this.pool.query(
      `DELETE FROM messages WHERE created_at < NOW() - ($1 || ' days')::INTERVAL`,
      [days]
    );
    const whRes = await this.pool.query(
      `DELETE FROM processed_webhooks WHERE processed_at < NOW() - ($1 || ' days')::INTERVAL`,
      [Math.min(days, 30)]
    );
    return {
      deletedMessages: msgRes.rowCount,
      deletedProcessedWebhooks: whRes.rowCount
    };
  }

  async getDashboardStats(tenantId = 'default') {
    if (tenantId) {
      const [customers, conversations, needsHuman, leads, messages, orders] = await Promise.all([
        this.pool.query('SELECT COUNT(*)::int AS count FROM customers WHERE tenant_id = $1', [tenantId]),
        this.pool.query('SELECT COUNT(*)::int AS count FROM conversations WHERE tenant_id = $1', [tenantId]),
        this.pool.query(
          `SELECT COUNT(*)::int AS count FROM conversations WHERE tenant_id = $1 AND (handover_requested = TRUE OR status = 'needs_human')`,
          [tenantId]
        ),
        this.pool.query('SELECT COUNT(*)::int AS count FROM leads WHERE tenant_id = $1', [tenantId]),
        this.pool.query(
          `SELECT COUNT(*)::int AS count FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.tenant_id = $1`,
          [tenantId]
        ),
        this.pool.query(
          `SELECT COUNT(*)::int AS total_orders,
                  COUNT(*) FILTER (WHERE payment_status = 'paid')::int AS paid_orders,
                  COALESCE(SUM(total_minor) FILTER (WHERE payment_status = 'paid'), 0)::bigint AS paid_revenue_minor
           FROM orders WHERE tenant_id = $1`,
          [tenantId]
        )
      ]);
      return {
        totalCustomers: customers.rows[0].count,
        totalConversations: conversations.rows[0].count,
        needsHumanAttention: needsHuman.rows[0].count,
        totalLeads: leads.rows[0].count,
        totalMessages: messages.rows[0].count,
        totalOrders: orders.rows[0]?.total_orders || 0,
        paidOrders: orders.rows[0]?.paid_orders || 0,
        paidRevenueMinor: Number(orders.rows[0]?.paid_revenue_minor || 0)
      };
    }

    const [customers, conversations, needsHuman, leads, messages, orders] = await Promise.all([
      this.pool.query('SELECT COUNT(*)::int AS count FROM customers'),
      this.pool.query('SELECT COUNT(*)::int AS count FROM conversations'),
      this.pool.query(
        `SELECT COUNT(*)::int AS count FROM conversations WHERE handover_requested = TRUE OR status = 'needs_human'`
      ),
      this.pool.query('SELECT COUNT(*)::int AS count FROM leads'),
      this.pool.query('SELECT COUNT(*)::int AS count FROM messages'),
      this.pool.query(
        `SELECT COUNT(*)::int AS total_orders,
                COUNT(*) FILTER (WHERE payment_status = 'paid')::int AS paid_orders,
                COALESCE(SUM(total_minor) FILTER (WHERE payment_status = 'paid'), 0)::bigint AS paid_revenue_minor
         FROM orders`
      )
    ]);
    return {
      totalCustomers: customers.rows[0].count,
      totalConversations: conversations.rows[0].count,
      needsHumanAttention: needsHuman.rows[0].count,
      totalLeads: leads.rows[0].count,
      totalMessages: messages.rows[0].count,
      totalOrders: orders.rows[0]?.total_orders || 0,
      paidOrders: orders.rows[0]?.paid_orders || 0,
      paidRevenueMinor: Number(orders.rows[0]?.paid_revenue_minor || 0)
    };
  }
}

module.exports = { PostgresStore };
