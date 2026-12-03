const crypto = require('crypto');
const { DEFAULT_KNOWLEDGE_BASE } = require('../config/constants');
const { normalizePhone, cleanText, sanitizeStringArray, slugifyTenantId } = require('../utils/sanitize');

function generateTenantApiKey() {
  return `bot_${crypto.randomBytes(20).toString('hex')}`;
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
      purpose_screening_enabled: true,
      automation_paused: false,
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
    purpose_screening_enabled = false,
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

    const cleanPairing = normalizePhone(pairing_phone) || null;
    const cleanHandover = normalizePhone(handover_phone) || cleanPairing || null;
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
      system_instructions: cleanText(system_instructions, 4000) || null,
      purpose_screening_enabled: Boolean(purpose_screening_enabled),
      automation_paused: false,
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
      tenant.system_instructions = cleanText(patch.system_instructions, 4000) || null;
    }
    if (patch.purpose_screening_enabled !== undefined) {
      tenant.purpose_screening_enabled = Boolean(patch.purpose_screening_enabled);
    }
    if (patch.automation_paused !== undefined) {
      tenant.automation_paused = Boolean(patch.automation_paused);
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

    return {
      totalCustomers: customers.length,
      totalConversations: conversations.length,
      needsHumanAttention: conversations.filter(
        (c) => c.handover_requested || c.status === 'needs_human'
      ).length,
      totalLeads: leads.length,
      totalMessages: messages.length
    };
  }
}

module.exports = { MemoryStore };
