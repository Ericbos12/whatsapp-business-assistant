const crypto = require('crypto');
const { DEFAULT_KNOWLEDGE_BASE } = require('../config/constants');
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
 * In-memory multi-tenant implementation matching PostgresStore's exact async interface.
 * Used for automated tests and optional STORAGE_MODE=memory local runs.
 */
class MemoryStore {
  constructor() {
    this.mode = 'memory';
    this.tenants = new Map();
    this.customers = new Map();
    this.conversations = new Map();
    this.messages = [];
    this.processedWebhooks = new Map(); // keyed by `${tenantId}:${waMessageId}`
    this.leads = new Map(); // keyed by conversationId
    this.handoverEvents = new Map();
    this.knowledgeBase = new Map(); // keyed by `${tenantId}:${slug}`
    this.products = new Map(); // keyed by product.id
    this.orders = new Map(); // keyed by order.id
    this.orderItems = new Map(); // keyed by orderId -> array of items
    this.paymentEvents = new Map(); // keyed by provider_event_id
    this.media = new Map(); // keyed by media.id
    this.settings = new Map([
      ['global_automation_paused', false],
      ['business_name', 'Software Engineering & AI Solutions'],
      ['developer_title', 'Software Engineer & AI Solutions Developer']
    ]);

    const now = new Date().toISOString();
    this.tenants.set('default', {
      id: 'default',
      name: 'Software Engineering & AI Solutions',
      owner_name: 'Eric',
      bot_role: 'software engineer and IT solutions developer',
      pairing_phone: null,
      handover_phone: null,
      notification_webhook_url: null,
      notification_email: null,
      welcome_message: null,
      system_instructions: null,
      brain_text: null,
      purpose_screening_enabled: true,
      demo_trigger_only: false,
      automation_paused: false,
      whatsapp_provider: 'inherit',
      meta_phone_number_id: null,
      meta_waba_id: null,
      meta_access_token: null,
      commerce_enabled: false,
      currency: 'GHS',
      delivery_fee_minor: 0,
      payment_provider: 'paystack',
      paystack_secret_key: null,
      paystack_public_key: null,
      payment_link_enabled: true,
      momo_direct_enabled: true,
      order_alert_phone: null,
      admin_api_key: generateTenantApiKey(),
      is_active: true,
      created_at: now,
      updated_at: now
    });

    for (const item of DEFAULT_KNOWLEDGE_BASE) {
      this.knowledgeBase.set(`default:${item.slug}`, {
        id: crypto.randomUUID(),
        tenant_id: 'default',
        ...item,
        updated_at: now
      });
    }
  }

  async close() {}
  async ping() {
    return true;
  }

  // --- Tenants ---

  async listTenants({ activeOnly = false } = {}) {
    let rows = Array.from(this.tenants.values());
    if (activeOnly) rows = rows.filter((t) => t.is_active);
    rows.sort((a, b) => {
      if (a.id === 'default') return -1;
      if (b.id === 'default') return 1;
      return new Date(a.created_at) - new Date(b.created_at);
    });
    return rows.map((t) => ({ ...t }));
  }

  async getTenantById(tenantId = 'default') {
    const t = this.tenants.get(tenantId || 'default');
    return t ? { ...t } : null;
  }

  async getTenantByAdminKey(adminApiKey) {
    if (!adminApiKey) return null;
    const target = String(adminApiKey).trim();
    for (const t of this.tenants.values()) {
      if (t.is_active && t.admin_api_key === target) return { ...t };
    }
    return null;
  }

  async getTenantByMetaPhoneNumberId(phoneNumberId) {
    const target = cleanText(phoneNumberId, 120);
    if (!target) return null;
    for (const t of this.tenants.values()) {
      if (t.is_active && t.meta_phone_number_id && String(t.meta_phone_number_id).trim() === target) {
        return { ...t };
      }
    }
    return null;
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
    if (this.tenants.has(slug)) {
      throw new Error(`A client bot with ID "${slug}" already exists`);
    }

    const cleanMetaPhoneId = cleanText(meta_phone_number_id, 120) || null;
    if (cleanMetaPhoneId) {
      for (const existing of this.tenants.values()) {
        if (existing.meta_phone_number_id === cleanMetaPhoneId) {
          throw new Error(`Meta Phone Number ID "${cleanMetaPhoneId}" is already assigned to another bot`);
        }
      }
    }

    const cleanPairing = normalizePhone(pairing_phone) || null;
    const cleanHandover = normalizePhone(handover_phone) || cleanPairing || null;
    const cleanOrderAlert = normalizePhone(order_alert_phone) || null;
    const now = new Date().toISOString();

    const tenant = {
      id: slug,
      name: cleanName,
      owner_name: cleanText(owner_name, 100) || 'Business Owner',
      bot_role: cleanText(bot_role, 240) || 'business customer support and enquiry assistant',
      pairing_phone: cleanPairing,
      handover_phone: cleanHandover,
      notification_webhook_url: cleanText(notification_webhook_url, 500) || null,
      notification_email: cleanText(notification_email, 254) || null,
      welcome_message: cleanText(welcome_message, 2000) || null,
      system_instructions: cleanText(system_instructions, 8000) || null,
      brain_text: cleanText(brain_text, 24000) || null,
      purpose_screening_enabled: Boolean(purpose_screening_enabled),
      demo_trigger_only: Boolean(demo_trigger_only),
      automation_paused: false,
      whatsapp_provider: normalizeWhatsappProvider(whatsapp_provider, 'inherit'),
      meta_phone_number_id: cleanMetaPhoneId,
      meta_waba_id: cleanText(meta_waba_id, 120) || null,
      meta_access_token: cleanText(meta_access_token, 1000) || null,
      commerce_enabled: Boolean(commerce_enabled),
      currency: normalizeCurrency(currency, 'GHS'),
      delivery_fee_minor: Math.max(0, Number.parseInt(delivery_fee_minor, 10) || 0),
      payment_provider: cleanText(payment_provider, 40) || 'paystack',
      paystack_secret_key: cleanText(paystack_secret_key, 400) || null,
      paystack_public_key: cleanText(paystack_public_key, 400) || null,
      payment_link_enabled: payment_link_enabled !== false,
      momo_direct_enabled: momo_direct_enabled !== false,
      order_alert_phone: cleanOrderAlert,
      admin_api_key: cleanText(admin_api_key, 120) || generateTenantApiKey(),
      is_active: Boolean(is_active),
      created_at: now,
      updated_at: now
    };
    this.tenants.set(slug, tenant);

    if (slug !== 'default') {
      await this.upsertKnowledgeItem({
        tenantId: slug,
        slug: 'business-overview',
        category: 'business_info',
        title: `${tenant.name} — Business Overview`,
        content: `${tenant.name} (${tenant.bot_role}). Edit this knowledge base entry in the Admin Portal to add your services, pricing, opening hours, and FAQs.`,
        is_active: true,
        sort_order: 1
      });
    }

    return { ...tenant };
  }

  async updateTenant(tenantId, patch = {}) {
    const tenant = this.tenants.get(tenantId);
    if (!tenant) return null;

    if (patch.name !== undefined) tenant.name = cleanText(patch.name, 120) || tenant.name;
    if (patch.owner_name !== undefined) tenant.owner_name = cleanText(patch.owner_name, 100) || tenant.owner_name;
    if (patch.bot_role !== undefined) tenant.bot_role = cleanText(patch.bot_role, 240) || tenant.bot_role;
    if (patch.pairing_phone !== undefined) tenant.pairing_phone = normalizePhone(patch.pairing_phone) || null;
    if (patch.handover_phone !== undefined) tenant.handover_phone = normalizePhone(patch.handover_phone) || null;
    if (patch.notification_webhook_url !== undefined) {
      tenant.notification_webhook_url = cleanText(patch.notification_webhook_url, 500) || null;
    }
    if (patch.notification_email !== undefined) {
      tenant.notification_email = cleanText(patch.notification_email, 254) || null;
    }
    if (patch.welcome_message !== undefined) tenant.welcome_message = cleanText(patch.welcome_message, 2000) || null;
    if (patch.system_instructions !== undefined) {
      tenant.system_instructions = cleanText(patch.system_instructions, 8000) || null;
    }
    if (patch.brain_text !== undefined) {
      tenant.brain_text = cleanText(patch.brain_text, 24000) || null;
    }
    if (patch.purpose_screening_enabled !== undefined) {
      tenant.purpose_screening_enabled = Boolean(patch.purpose_screening_enabled);
    }
    if (patch.demo_trigger_only !== undefined) {
      tenant.demo_trigger_only = Boolean(patch.demo_trigger_only);
    }
    if (patch.automation_paused !== undefined) {
      tenant.automation_paused = Boolean(patch.automation_paused);
    }
    if (patch.whatsapp_provider !== undefined) {
      tenant.whatsapp_provider = normalizeWhatsappProvider(patch.whatsapp_provider, 'inherit');
    }
    if (patch.meta_phone_number_id !== undefined) {
      const cleanId = cleanText(patch.meta_phone_number_id, 120) || null;
      if (cleanId) {
        for (const [id, existing] of this.tenants.entries()) {
          if (id !== tenantId && existing.meta_phone_number_id === cleanId) {
            throw new Error(`Meta Phone Number ID "${cleanId}" is already assigned to another bot`);
          }
        }
      }
      tenant.meta_phone_number_id = cleanId;
    }
    if (patch.meta_waba_id !== undefined) tenant.meta_waba_id = cleanText(patch.meta_waba_id, 120) || null;
    if (patch.meta_access_token !== undefined) {
      tenant.meta_access_token = cleanText(patch.meta_access_token, 1000) || null;
    }
    if (patch.commerce_enabled !== undefined) tenant.commerce_enabled = Boolean(patch.commerce_enabled);
    if (patch.currency !== undefined) tenant.currency = normalizeCurrency(patch.currency, tenant.currency || 'GHS');
    if (patch.delivery_fee_minor !== undefined) {
      tenant.delivery_fee_minor = Math.max(0, Number.parseInt(patch.delivery_fee_minor, 10) || 0);
    }
    if (patch.payment_provider !== undefined) {
      tenant.payment_provider = cleanText(patch.payment_provider, 40) || 'paystack';
    }
    if (patch.paystack_secret_key !== undefined) {
      tenant.paystack_secret_key = cleanText(patch.paystack_secret_key, 400) || null;
    }
    if (patch.paystack_public_key !== undefined) {
      tenant.paystack_public_key = cleanText(patch.paystack_public_key, 400) || null;
    }
    if (patch.payment_link_enabled !== undefined) tenant.payment_link_enabled = Boolean(patch.payment_link_enabled);
    if (patch.momo_direct_enabled !== undefined) tenant.momo_direct_enabled = Boolean(patch.momo_direct_enabled);
    if (patch.order_alert_phone !== undefined) {
      tenant.order_alert_phone = normalizePhone(patch.order_alert_phone) || null;
    }
    if (patch.is_active !== undefined) {
      tenant.is_active = Boolean(patch.is_active);
    }
    tenant.updated_at = new Date().toISOString();
    return { ...tenant };
  }

  async rotateTenantAdminKey(tenantId) {
    const tenant = this.tenants.get(tenantId);
    if (!tenant) return null;
    tenant.admin_api_key = generateTenantApiKey();
    tenant.updated_at = new Date().toISOString();
    return { ...tenant };
  }

  async deleteTenant(tenantId) {
    if (!tenantId || tenantId === 'default') {
      throw new Error('The primary default bot cannot be deleted');
    }
    if (!this.tenants.has(tenantId)) return false;
    this.tenants.delete(tenantId);

    for (const [id, cu] of this.customers.entries()) {
      if (cu.tenant_id === tenantId) this.customers.delete(id);
    }
    const convIds = new Set();
    for (const [id, conv] of this.conversations.entries()) {
      if (conv.tenant_id === tenantId) {
        convIds.add(id);
        this.conversations.delete(id);
        this.leads.delete(id);
      }
    }
    this.messages = this.messages.filter((m) => !convIds.has(m.conversation_id));
    for (const [id, ev] of this.handoverEvents.entries()) {
      if (ev.tenant_id === tenantId) this.handoverEvents.delete(id);
    }
    for (const key of Array.from(this.knowledgeBase.keys())) {
      if (key.startsWith(`${tenantId}:`)) this.knowledgeBase.delete(key);
    }
    for (const key of Array.from(this.processedWebhooks.keys())) {
      if (key.startsWith(`${tenantId}:`)) this.processedWebhooks.delete(key);
    }
    for (const [id, prod] of this.products.entries()) {
      if (prod.tenant_id === tenantId) this.products.delete(id);
    }
    for (const [id, ord] of this.orders.entries()) {
      if (ord.tenant_id === tenantId) {
        this.orders.delete(id);
        this.orderItems.delete(id);
      }
    }
    for (const [id, ev] of this.paymentEvents.entries()) {
      if (ev.tenant_id === tenantId) this.paymentEvents.delete(id);
    }
    for (const [id, media] of this.media.entries()) {
      if (media.tenant_id === tenantId) this.media.delete(id);
    }
    return true;
  }

  // --- Webhook Deduplication ---

  async claimWebhookMessageId(waMessageId, tenantId = 'default') {
    if (!waMessageId) return true;
    const key = `${tenantId || 'default'}:${waMessageId}`;
    if (this.processedWebhooks.has(key)) return false;
    this.processedWebhooks.set(key, new Date().toISOString());
    return true;
  }

  // --- Customers ---

  async upsertCustomer({ tenantId = 'default', waId, phone, name }) {
    const tid = tenantId || 'default';
    const cleanWaId = normalizePhone(waId || phone);
    const cleanPhone = normalizePhone(phone || waId);
    const cleanName = cleanText(name, 120) || null;
    const now = new Date().toISOString();

    for (const cu of this.customers.values()) {
      if (cu.tenant_id === tid && cu.wa_id === cleanWaId) {
        cu.phone = cleanPhone;
        if (!cu.name && cleanName) cu.name = cleanName;
        cu.last_seen_at = now;
        cu.updated_at = now;
        return { ...cu };
      }
    }

    const cu = {
      id: crypto.randomUUID(),
      tenant_id: tid,
      wa_id: cleanWaId,
      phone: cleanPhone,
      name: cleanName,
      email: null,
      company: null,
      preferred_contact: null,
      first_seen_at: now,
      last_seen_at: now,
      created_at: now,
      updated_at: now
    };
    this.customers.set(cu.id, cu);
    return { ...cu };
  }

  async updateCustomer(customerId, patch = {}) {
    const cu = this.customers.get(customerId);
    if (!cu) return null;
    if (patch.name) cu.name = cleanText(patch.name, 120);
    if (patch.email) cu.email = cleanText(patch.email, 254);
    if (patch.company) cu.company = cleanText(patch.company, 160);
    if (patch.preferred_contact) cu.preferred_contact = cleanText(patch.preferred_contact, 120);
    cu.updated_at = new Date().toISOString();
    return { ...cu };
  }

  async getCustomerById(customerId, tenantId = null) {
    const cu = this.customers.get(customerId);
    if (!cu) return null;
    if (tenantId && cu.tenant_id !== tenantId) return null;
    return { ...cu };
  }

  async getCustomerByWaId(waId, tenantId = 'default') {
    const tid = tenantId || 'default';
    const target = normalizePhone(waId);
    for (const cu of this.customers.values()) {
      if (cu.tenant_id === tid && cu.wa_id === target) return { ...cu };
    }
    return null;
  }

  async deleteCustomerData(customerId, tenantId = null) {
    const cu = this.customers.get(customerId);
    if (!cu) return false;
    if (tenantId && cu.tenant_id !== tenantId) return false;
    this.customers.delete(customerId);
    const convIds = [];
    for (const [id, conv] of this.conversations.entries()) {
      if (conv.customer_id === customerId) {
        convIds.push(id);
        this.conversations.delete(id);
        this.leads.delete(id);
      }
    }
    this.messages = this.messages.filter((m) => !convIds.includes(m.conversation_id));
    for (const [id, ev] of this.handoverEvents.entries()) {
      if (ev.customer_id === customerId) this.handoverEvents.delete(id);
    }
    return true;
  }

  // --- Conversations ---

  async getOrCreateConversation(customerId, tenantId = 'default') {
    const tid = tenantId || 'default';
    const existing = Array.from(this.conversations.values())
      .filter((c) => c.customer_id === customerId && c.tenant_id === tid)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
    if (existing) return { ...existing };

    const now = new Date().toISOString();
    const conv = {
      id: crypto.randomUUID(),
      tenant_id: tid,
      customer_id: customerId,
      status: 'open',
      automation_paused: false,
      welcome_sent_at: null,
      purpose_status: null,
      handover_requested: false,
      handover_reason: null,
      handover_notified: false,
      handover_notified_at: null,
      summary: null,
      last_message_at: now,
      created_at: now,
      updated_at: now
    };
    this.conversations.set(conv.id, conv);
    return { ...conv };
  }

  async getConversationById(conversationId, tenantId = null) {
    const conv = this.conversations.get(conversationId);
    if (!conv) return null;
    if (tenantId && conv.tenant_id !== tenantId) return null;
    const cu = this.customers.get(conv.customer_id) || {};
    return {
      ...conv,
      wa_id: cu.wa_id,
      phone: cu.phone,
      customer_name: cu.name,
      customer_email: cu.email,
      customer_company: cu.company,
      preferred_contact: cu.preferred_contact
    };
  }

  async updateConversation(conversationId, patch = {}, tenantId = null) {
    const conv = this.conversations.get(conversationId);
    if (!conv) return null;
    if (tenantId && conv.tenant_id !== tenantId) return null;
    Object.assign(conv, patch, { updated_at: new Date().toISOString() });
    return this.getConversationById(conversationId, tenantId);
  }

  async listConversations({ tenantId = 'default', status, needsHuman, limit = 50, offset = 0 } = {}) {
    let rows = Array.from(this.conversations.values());
    if (tenantId) rows = rows.filter((c) => c.tenant_id === tenantId);

    rows = rows.map((c) => {
      const cu = this.customers.get(c.customer_id) || {};
      const lead = this.leads.get(c.id) || {};
      const convMsgs = this.messages.filter((m) => m.conversation_id === c.id);
      const lastMsg = convMsgs[convMsgs.length - 1];
      return {
        ...c,
        wa_id: cu.wa_id,
        phone: cu.phone,
        customer_name: cu.name,
        customer_email: cu.email,
        customer_company: cu.company,
        service_category: lead.service_category || null,
        lead_status: lead.status || null,
        timeline: lead.timeline || null,
        budget: lead.budget || null,
        last_message_preview: lastMsg ? lastMsg.content : null
      };
    });

    if (status) rows = rows.filter((r) => r.status === status);
    if (needsHuman === true) {
      rows = rows.filter((r) => r.handover_requested || r.status === 'needs_human');
    }

    rows.sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at));
    return rows.slice(offset, offset + limit);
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
    const now = new Date().toISOString();
    const msg = {
      id: crypto.randomUUID(),
      conversation_id: conversationId,
      wa_message_id: waMessageId,
      direction,
      sender_type: senderType,
      message_type: messageType,
      content: cleanText(content, 8000),
      media_id: mediaId,
      media_mime_type: mediaMimeType,
      media_filename: mediaFilename,
      transcript: transcript ? cleanText(transcript, 8000) : null,
      delivery_status: deliveryStatus,
      raw_payload: rawPayload,
      created_at: now
    };
    this.messages.push(msg);

    const conv = this.conversations.get(conversationId);
    if (conv) {
      conv.last_message_at = now;
      conv.updated_at = now;
    }
    return { ...msg };
  }

  async getRecentMessages(conversationId, limit = 16) {
    return this.messages
      .filter((m) => m.conversation_id === conversationId)
      .slice(-limit)
      .map((m) => ({ ...m }));
  }

  async getConversationMessages(conversationId, limit = 200) {
    return this.messages
      .filter((m) => m.conversation_id === conversationId)
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }

  async updateMessageStatus(waMessageId, status) {
    const msg = this.messages.find((m) => m.wa_message_id === waMessageId);
    if (!msg) return false;
    msg.delivery_status = cleanText(status, 40);
    return true;
  }

  // --- Leads ---

  async getLeadByConversationId(conversationId) {
    const lead = this.leads.get(conversationId);
    return lead ? { ...lead, features: [...(lead.features || [])] } : null;
  }

  async upsertLead(conversationId, customerId, patch = {}, tenantId = 'default') {
    const tid = tenantId || 'default';
    const existing = this.leads.get(conversationId);
    const now = new Date().toISOString();
    const mergedFeatures = sanitizeStringArray([
      ...(Array.isArray(existing?.features) ? existing.features : []),
      ...(Array.isArray(patch.features) ? patch.features : [])
    ]);

    const next = {
      id: existing?.id || crypto.randomUUID(),
      tenant_id: existing?.tenant_id || tid,
      customer_id: customerId,
      conversation_id: conversationId,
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
      notes: patch.notes ?? existing?.notes ?? null,
      created_at: existing?.created_at || now,
      updated_at: now
    };
    this.leads.set(conversationId, next);
    return { ...next, features: [...next.features] };
  }

  async listLeads({ tenantId = 'default', status, limit = 100 } = {}) {
    let rows = Array.from(this.leads.values());
    if (tenantId) rows = rows.filter((l) => l.tenant_id === tenantId);

    rows = rows.map((l) => {
      const cu = this.customers.get(l.customer_id) || {};
      const c = this.conversations.get(l.conversation_id) || {};
      return {
        ...l,
        wa_id: cu.wa_id,
        phone: cu.phone,
        customer_name: cu.name,
        customer_email: cu.email,
        customer_company: cu.company,
        handover_requested: Boolean(c.handover_requested),
        automation_paused: Boolean(c.automation_paused)
      };
    });
    if (status) rows = rows.filter((r) => r.status === status);
    rows.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    return rows.slice(0, limit);
  }

  async updateLeadById(leadId, patch = {}, tenantId = null) {
    for (const lead of this.leads.values()) {
      if (lead.id === leadId && (!tenantId || lead.tenant_id === tenantId)) {
        Object.assign(lead, patch, { updated_at: new Date().toISOString() });
        return { ...lead };
      }
    }
    return null;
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
    const ev = {
      id: crypto.randomUUID(),
      tenant_id: tenantId || 'default',
      conversation_id: conversationId,
      customer_id: customerId,
      reason: cleanText(reason, 500),
      notification_channel: notificationChannel,
      notification_confirmed: Boolean(notificationConfirmed),
      notification_error: notificationError ? cleanText(notificationError, 1000) : null,
      resolved: false,
      resolved_at: null,
      created_at: new Date().toISOString()
    };
    this.handoverEvents.set(ev.id, ev);
    return { ...ev };
  }

  async listHandoverEvents({ tenantId = 'default', onlyUnresolved = false } = {}) {
    let rows = Array.from(this.handoverEvents.values());
    if (tenantId) rows = rows.filter((h) => h.tenant_id === tenantId);

    rows = rows.map((h) => {
      const cu = this.customers.get(h.customer_id) || {};
      const c = this.conversations.get(h.conversation_id) || {};
      return {
        ...h,
        phone: cu.phone,
        customer_name: cu.name,
        conversation_summary: c.summary
      };
    });
    if (onlyUnresolved) rows = rows.filter((r) => !r.resolved);
    rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return rows;
  }

  async resolveHandoverEvent(eventId, tenantId = null) {
    const ev = this.handoverEvents.get(eventId);
    if (!ev) return null;
    if (tenantId && ev.tenant_id !== tenantId) return null;
    ev.resolved = true;
    ev.resolved_at = new Date().toISOString();
    return { ...ev };
  }

  async resolveConversationHandoverEvents(conversationId) {
    let count = 0;
    const now = new Date().toISOString();
    for (const ev of this.handoverEvents.values()) {
      if (ev.conversation_id === conversationId && !ev.resolved) {
        ev.resolved = true;
        ev.resolved_at = now;
        count += 1;
      }
    }
    return count;
  }

  // --- Knowledge Base ---

  async listKnowledgeBase({ tenantId = 'default', activeOnly = false } = {}) {
    const tid = tenantId || 'default';
    let rows = Array.from(this.knowledgeBase.values()).filter((r) => r.tenant_id === tid);
    if (activeOnly) rows = rows.filter((r) => r.is_active);
    rows.sort((a, b) => (a.sort_order - b.sort_order) || a.title.localeCompare(b.title));
    return rows.map((r) => ({ ...r }));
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
    const tid = tenantId || 'default';
    const cleanSlug = cleanText(slug, 100)
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-');
    const mapKey = `${tid}:${cleanSlug}`;
    const existing = this.knowledgeBase.get(mapKey);
    const item = {
      id: existing?.id || crypto.randomUUID(),
      tenant_id: tid,
      slug: cleanSlug,
      category: cleanText(category, 40),
      title: cleanText(title, 160),
      content: cleanText(content, 4000),
      is_active: Boolean(is_active),
      sort_order: Number(sort_order) || 50,
      updated_at: new Date().toISOString()
    };
    this.knowledgeBase.set(mapKey, item);
    return { ...item };
  }

  async deleteKnowledgeItem(slug, tenantId = 'default') {
    return this.knowledgeBase.delete(`${tenantId || 'default'}:${slug}`);
  }

  // --- Products / Catalog ---

  async listProducts({ tenantId = 'default', activeOnly = false, category = null } = {}) {
    const tid = tenantId || 'default';
    let rows = Array.from(this.products.values()).filter((p) => p.tenant_id === tid);
    if (activeOnly) rows = rows.filter((p) => p.is_active);
    if (category) {
      const catLower = String(category).trim().toLowerCase();
      rows = rows.filter((p) => String(p.category || '').toLowerCase() === catLower);
    }
    rows.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    return rows.map((p) => ({ ...p }));
  }

  async getProductById(productId, tenantId = null) {
    const prod = this.products.get(productId);
    if (!prod) return null;
    if (tenantId && prod.tenant_id !== tenantId) return null;
    return { ...prod };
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
    const tenant = this.tenants.get(tid);
    const resolvedCurrency = normalizeCurrency(currency, tenant?.currency || 'GHS');
    const parsedStock =
      stock_quantity === null || stock_quantity === undefined || stock_quantity === ''
        ? null
        : Math.max(0, Number.parseInt(stock_quantity, 10) || 0);

    let existing = id ? this.products.get(id) : null;
    if (existing && existing.tenant_id !== tid) existing = null;
    if (!existing) {
      for (const p of this.products.values()) {
        if (p.tenant_id === tid && p.sku === cleanSku) {
          existing = p;
          break;
        }
      }
    }

    const now = new Date().toISOString();
    const product = {
      id: existing?.id || crypto.randomUUID(),
      tenant_id: tid,
      sku: cleanSku,
      name: cleanName,
      description: cleanText(description, 1000) || null,
      category: cleanText(category, 80) || 'General',
      price_minor: parsedPrice,
      currency: resolvedCurrency,
      stock_quantity: parsedStock,
      image_url: sanitizeImageUrl(image_url) || null,
      is_active: Boolean(is_active),
      sort_order: Number(sort_order) || 50,
      created_at: existing?.created_at || now,
      updated_at: now
    };
    this.products.set(product.id, product);
    return { ...product };
  }

  async deleteProduct(productId, tenantId = null) {
    const existing = this.products.get(productId);
    if (!existing) return false;
    if (tenantId && existing.tenant_id !== tenantId) return false;
    this.products.delete(productId);
    return true;
  }

  // --- Uploaded Bot Media (JPEG / PNG) ---

  async createMedia({ tenantId = 'default', label, mimeType, sizeBytes, dataBase64 }) {
    const tid = tenantId || 'default';
    const cleanLabel = cleanText(label, 120) || 'Product Photo';
    const item = {
      id: crypto.randomUUID(),
      tenant_id: tid,
      label: cleanLabel,
      mime_type: mimeType,
      size_bytes: Number(sizeBytes) || 0,
      data_base64: String(dataBase64 || ''),
      created_at: new Date().toISOString()
    };
    this.media.set(item.id, item);
    return {
      id: item.id,
      tenant_id: item.tenant_id,
      label: item.label,
      mime_type: item.mime_type,
      size_bytes: item.size_bytes,
      url: `/media/${item.id}`,
      created_at: item.created_at
    };
  }

  async listMedia({ tenantId = 'default' } = {}) {
    const tid = tenantId || 'default';
    return Array.from(this.media.values())
      .filter((m) => m.tenant_id === tid)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map((m) => ({
        id: m.id,
        tenant_id: m.tenant_id,
        label: m.label,
        mime_type: m.mime_type,
        size_bytes: m.size_bytes,
        url: `/media/${m.id}`,
        created_at: m.created_at
      }));
  }

  async getMediaById(mediaId, tenantId = null) {
    const item = this.media.get(mediaId);
    if (!item) return null;
    if (tenantId && item.tenant_id !== tenantId) return null;
    return { ...item, url: `/media/${item.id}` };
  }

  async deleteMedia(mediaId, tenantId = null) {
    const item = this.media.get(mediaId);
    if (!item) return false;
    if (tenantId && item.tenant_id !== tenantId) return false;
    return this.media.delete(mediaId);
  }

  async decrementProductStock(productId, quantity = 1) {
    const prod = this.products.get(productId);
    if (!prod || prod.stock_quantity === null || prod.stock_quantity === undefined) return prod ? { ...prod } : null;
    const qty = Math.max(1, Number.parseInt(quantity, 10) || 1);
    prod.stock_quantity = Math.max(0, prod.stock_quantity - qty);
    prod.updated_at = new Date().toISOString();
    return { ...prod };
  }

  // --- Orders & Order Items ---

  hydrateOrder(order) {
    if (!order) return null;
    const customer = this.customers.get(order.customer_id);
    const items = (this.orderItems.get(order.id) || []).map((i) => ({ ...i }));
    return {
      ...order,
      customer_name: customer?.name || null,
      customer_phone: customer?.phone || null,
      customer_wa_id: customer?.wa_id || null,
      customer_email: customer?.email || null,
      items
    };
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
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const normalizedItems = items.map((it) => {
      const qty = Math.max(1, Number.parseInt(it.quantity, 10) || 1);
      const unit = Math.max(0, Number.parseInt(it.unit_price_minor, 10) || 0);
      return {
        id: crypto.randomUUID(),
        order_id: id,
        product_id: it.product_id || null,
        sku: cleanText(it.sku, 64) || null,
        product_name: cleanText(it.product_name, 160) || 'Item',
        unit_price_minor: unit,
        quantity: qty,
        line_total_minor: unit * qty,
        created_at: now
      };
    });
    const subtotal = normalizedItems.reduce((sum, it) => sum + it.line_total_minor, 0);
    const fulfillment = fulfillment_type === 'pickup' ? 'pickup' : 'delivery';
    const deliveryFee = fulfillment === 'pickup' ? 0 : Math.max(0, Number.parseInt(delivery_fee_minor, 10) || 0);

    const order = {
      id,
      order_number: generateOrderNumber(),
      tenant_id: tid,
      customer_id: customerId,
      conversation_id: conversationId,
      status: 'draft',
      payment_status: 'unpaid',
      payment_provider: null,
      payment_method: null,
      payment_reference: null,
      payment_url: null,
      momo_phone: null,
      momo_provider: null,
      currency: normalizeCurrency(currency, 'GHS'),
      subtotal_minor: subtotal,
      delivery_fee_minor: deliveryFee,
      total_minor: subtotal + deliveryFee,
      fulfillment_type: fulfillment,
      delivery_address: cleanText(delivery_address, 500) || null,
      customer_notes: cleanText(customer_notes, 1000) || null,
      paid_at: null,
      created_at: now,
      updated_at: now
    };
    this.orders.set(id, order);
    this.orderItems.set(id, normalizedItems);
    return this.hydrateOrder(order);
  }

  async replaceOrderItems(orderId, items = [], { delivery_fee_minor = undefined } = {}) {
    const order = this.orders.get(orderId);
    if (!order) return null;
    const now = new Date().toISOString();
    const normalizedItems = items.map((it) => {
      const qty = Math.max(1, Number.parseInt(it.quantity, 10) || 1);
      const unit = Math.max(0, Number.parseInt(it.unit_price_minor, 10) || 0);
      return {
        id: crypto.randomUUID(),
        order_id: orderId,
        product_id: it.product_id || null,
        sku: cleanText(it.sku, 64) || null,
        product_name: cleanText(it.product_name, 160) || 'Item',
        unit_price_minor: unit,
        quantity: qty,
        line_total_minor: unit * qty,
        created_at: now
      };
    });
    this.orderItems.set(orderId, normalizedItems);
    order.subtotal_minor = normalizedItems.reduce((sum, it) => sum + it.line_total_minor, 0);
    if (delivery_fee_minor !== undefined) {
      order.delivery_fee_minor =
        order.fulfillment_type === 'pickup' ? 0 : Math.max(0, Number.parseInt(delivery_fee_minor, 10) || 0);
    }
    order.total_minor = order.subtotal_minor + order.delivery_fee_minor;
    order.updated_at = now;
    return this.hydrateOrder(order);
  }

  async getOrderById(orderId, tenantId = null) {
    const ord = this.orders.get(orderId);
    if (!ord) return null;
    if (tenantId && ord.tenant_id !== tenantId) return null;
    return this.hydrateOrder(ord);
  }

  async getOrderByNumber(orderNumber, tenantId = null) {
    const target = String(orderNumber || '').trim().toUpperCase();
    for (const ord of this.orders.values()) {
      if (ord.order_number.toUpperCase() === target && (!tenantId || ord.tenant_id === tenantId)) {
        return this.hydrateOrder(ord);
      }
    }
    return null;
  }

  async getOrderByPaymentReference(reference) {
    const target = String(reference || '').trim();
    if (!target) return null;
    for (const ord of this.orders.values()) {
      if (ord.payment_reference === target) return this.hydrateOrder(ord);
    }
    return null;
  }

  async getActiveOrderForConversation(conversationId, tenantId = 'default') {
    const activeStatuses = new Set(['draft', 'awaiting_payment']);
    const matches = Array.from(this.orders.values())
      .filter(
        (o) =>
          o.conversation_id === conversationId &&
          o.tenant_id === (tenantId || 'default') &&
          activeStatuses.has(o.status)
      )
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    return matches[0] ? this.hydrateOrder(matches[0]) : null;
  }

  async getLatestOrderForCustomer(customerId, tenantId = 'default') {
    const matches = Array.from(this.orders.values())
      .filter((o) => o.customer_id === customerId && o.tenant_id === (tenantId || 'default'))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return matches[0] ? this.hydrateOrder(matches[0]) : null;
  }

  async listOrders({ tenantId = 'default', status = null, paymentStatus = null, limit = 100 } = {}) {
    const tid = tenantId || 'default';
    let rows = Array.from(this.orders.values()).filter((o) => o.tenant_id === tid);
    if (status) rows = rows.filter((o) => o.status === status);
    if (paymentStatus) rows = rows.filter((o) => o.payment_status === paymentStatus);
    rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return rows.slice(0, limit).map((o) => this.hydrateOrder(o));
  }

  async updateOrder(orderId, patch = {}, tenantId = null) {
    const order = this.orders.get(orderId);
    if (!order) return null;
    if (tenantId && order.tenant_id !== tenantId) return null;

    if (patch.status !== undefined) order.status = patch.status;
    if (patch.payment_status !== undefined) order.payment_status = patch.payment_status;
    if (patch.payment_provider !== undefined) order.payment_provider = patch.payment_provider;
    if (patch.payment_method !== undefined) order.payment_method = patch.payment_method;
    if (patch.payment_reference !== undefined) order.payment_reference = patch.payment_reference;
    if (patch.payment_url !== undefined) order.payment_url = patch.payment_url;
    if (patch.momo_phone !== undefined) order.momo_phone = normalizePhone(patch.momo_phone) || null;
    if (patch.momo_provider !== undefined) order.momo_provider = cleanText(patch.momo_provider, 20) || null;
    if (patch.fulfillment_type !== undefined) {
      order.fulfillment_type = patch.fulfillment_type === 'pickup' ? 'pickup' : 'delivery';
      if (order.fulfillment_type === 'pickup') {
        order.delivery_fee_minor = 0;
      }
    }
    if (patch.delivery_address !== undefined) order.delivery_address = cleanText(patch.delivery_address, 500) || null;
    if (patch.delivery_fee_minor !== undefined) {
      order.delivery_fee_minor =
        order.fulfillment_type === 'pickup' ? 0 : Math.max(0, Number.parseInt(patch.delivery_fee_minor, 10) || 0);
    }
    if (patch.customer_notes !== undefined) order.customer_notes = cleanText(patch.customer_notes, 1000) || null;
    if (patch.paid_at !== undefined) order.paid_at = patch.paid_at;

    order.total_minor = order.subtotal_minor + order.delivery_fee_minor;
    order.updated_at = new Date().toISOString();
    return this.hydrateOrder(order);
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
    if (this.paymentEvents.has(key)) {
      return { inserted: false, event: { ...this.paymentEvents.get(key) } };
    }
    const ev = {
      id: crypto.randomUUID(),
      tenant_id: tenantId || 'default',
      order_id: orderId,
      provider: cleanText(provider, 40),
      provider_event_id: key,
      event_type: cleanText(eventType, 80),
      reference: cleanText(reference, 120) || null,
      amount_minor: amountMinor !== null && amountMinor !== undefined ? Number.parseInt(amountMinor, 10) : null,
      currency: currency ? normalizeCurrency(currency) : null,
      status: cleanText(status, 40) || null,
      raw_payload: rawPayload,
      created_at: new Date().toISOString()
    };
    this.paymentEvents.set(key, ev);
    return { inserted: true, event: { ...ev } };
  }

  // --- Assistant Settings ---

  async getSetting(key, fallback = null) {
    return this.settings.has(key) ? this.settings.get(key) : fallback;
  }

  async setSetting(key, value) {
    this.settings.set(key, value);
    return { key, value, updated_at: new Date().toISOString() };
  }

  async getAllSettings() {
    return Object.fromEntries(this.settings.entries());
  }

  // --- Data Retention & Stats ---

  async purgeExpiredData(retentionDays = 90) {
    const cutoff = Date.now() - Math.max(Number(retentionDays) || 90, 1) * 86400000;
    const beforeMsgs = this.messages.length;
    this.messages = this.messages.filter((m) => new Date(m.created_at).getTime() >= cutoff);

    let deletedProcessedWebhooks = 0;
    for (const [id, ts] of this.processedWebhooks.entries()) {
      if (new Date(ts).getTime() < cutoff) {
        this.processedWebhooks.delete(id);
        deletedProcessedWebhooks += 1;
      }
    }
    return {
      deletedMessages: beforeMsgs - this.messages.length,
      deletedProcessedWebhooks
    };
  }

  async getDashboardStats(tenantId = 'default') {
    const customers = tenantId
      ? Array.from(this.customers.values()).filter((c) => c.tenant_id === tenantId)
      : Array.from(this.customers.values());
    const conversations = tenantId
      ? Array.from(this.conversations.values()).filter((c) => c.tenant_id === tenantId)
      : Array.from(this.conversations.values());
    const convIds = new Set(conversations.map((c) => c.id));
    const leads = tenantId
      ? Array.from(this.leads.values()).filter((l) => l.tenant_id === tenantId)
      : Array.from(this.leads.values());
    const messages = tenantId
      ? this.messages.filter((m) => convIds.has(m.conversation_id))
      : this.messages;

    const orders = tenantId
      ? Array.from(this.orders.values()).filter((o) => o.tenant_id === tenantId)
      : Array.from(this.orders.values());
    const paidOrders = orders.filter((o) => o.payment_status === 'paid');
    const paidRevenueMinor = paidOrders.reduce((sum, o) => sum + (Number(o.total_minor) || 0), 0);

    return {
      totalCustomers: customers.length,
      totalConversations: conversations.length,
      needsHumanAttention: conversations.filter(
        (c) => c.handover_requested || c.status === 'needs_human'
      ).length,
      totalLeads: leads.length,
      totalMessages: messages.length,
      totalOrders: orders.length,
      paidOrders: paidOrders.length,
      paidRevenueMinor
    };
  }
}

module.exports = { MemoryStore };
