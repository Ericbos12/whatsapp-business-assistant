const crypto = require('crypto');
const { DEFAULT_KNOWLEDGE_BASE } = require('../config/constants');
const { normalizePhone, cleanText, sanitizeStringArray } = require('../utils/sanitize');

/**
 * In-memory implementation matching PostgresStore's exact async interface.
 * Used for automated tests and optional STORAGE_MODE=memory local runs.
 */
class MemoryStore {
  constructor() {
    this.mode = 'memory';
    this.customers = new Map();
    this.conversations = new Map();
    this.messages = [];
    this.processedWebhooks = new Map();
    this.leads = new Map(); // keyed by conversationId
    this.handoverEvents = new Map();
    this.knowledgeBase = new Map();
    this.settings = new Map([
      ['global_automation_paused', false],
      ['business_name', 'Software Engineering & AI Solutions'],
      ['developer_title', 'Software Engineer & AI Solutions Developer']
    ]);

    for (const item of DEFAULT_KNOWLEDGE_BASE) {
      this.knowledgeBase.set(item.slug, {
        id: crypto.randomUUID(),
        ...item,
        updated_at: new Date().toISOString()
      });
    }
  }

  async close() {}
  async ping() {
    return true;
  }

  async claimWebhookMessageId(waMessageId) {
    if (!waMessageId) return true;
    if (this.processedWebhooks.has(waMessageId)) return false;
    this.processedWebhooks.set(waMessageId, new Date().toISOString());
    return true;
  }

  async upsertCustomer({ waId, phone, name }) {
    const cleanWaId = normalizePhone(waId || phone);
    const cleanPhone = normalizePhone(phone || waId);
    const cleanName = cleanText(name, 120) || null;
    const now = new Date().toISOString();

    for (const cu of this.customers.values()) {
      if (cu.wa_id === cleanWaId) {
        cu.phone = cleanPhone;
        if (!cu.name && cleanName) cu.name = cleanName;
        cu.last_seen_at = now;
        cu.updated_at = now;
        return { ...cu };
      }
    }

    const cu = {
      id: crypto.randomUUID(),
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

  async getCustomerById(customerId) {
    const cu = this.customers.get(customerId);
    return cu ? { ...cu } : null;
  }

  async getCustomerByWaId(waId) {
    const target = normalizePhone(waId);
    for (const cu of this.customers.values()) {
      if (cu.wa_id === target) return { ...cu };
    }
    return null;
  }

  async deleteCustomerData(customerId) {
    if (!this.customers.has(customerId)) return false;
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

  async getOrCreateConversation(customerId) {
    const existing = Array.from(this.conversations.values())
      .filter((c) => c.customer_id === customerId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
    if (existing) return { ...existing };

    const now = new Date().toISOString();
    const conv = {
      id: crypto.randomUUID(),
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

  async getConversationById(conversationId) {
    const conv = this.conversations.get(conversationId);
    if (!conv) return null;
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

  async updateConversation(conversationId, patch = {}) {
    const conv = this.conversations.get(conversationId);
    if (!conv) return null;
    Object.assign(conv, patch, { updated_at: new Date().toISOString() });
    return this.getConversationById(conversationId);
  }

  async listConversations({ status, needsHuman, limit = 50, offset = 0 } = {}) {
    let rows = Array.from(this.conversations.values()).map((c) => {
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

  async getLeadByConversationId(conversationId) {
    const lead = this.leads.get(conversationId);
    return lead ? { ...lead, features: [...(lead.features || [])] } : null;
  }

  async upsertLead(conversationId, customerId, patch = {}) {
    const existing = this.leads.get(conversationId);
    const now = new Date().toISOString();
    const mergedFeatures = sanitizeStringArray([
      ...(Array.isArray(existing?.features) ? existing.features : []),
      ...(Array.isArray(patch.features) ? patch.features : [])
    ]);

    const next = {
      id: existing?.id || crypto.randomUUID(),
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

  async listLeads({ status, limit = 100 } = {}) {
    let rows = Array.from(this.leads.values()).map((l) => {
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

  async updateLeadById(leadId, patch = {}) {
    for (const lead of this.leads.values()) {
      if (lead.id === leadId) {
        Object.assign(lead, patch, { updated_at: new Date().toISOString() });
        return { ...lead };
      }
    }
    return null;
  }

  async createHandoverEvent({
    conversationId,
    customerId,
    reason,
    notificationChannel = null,
    notificationConfirmed = false,
    notificationError = null
  }) {
    const ev = {
      id: crypto.randomUUID(),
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

  async listHandoverEvents({ onlyUnresolved = false } = {}) {
    let rows = Array.from(this.handoverEvents.values()).map((h) => {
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

  async resolveHandoverEvent(eventId) {
    const ev = this.handoverEvents.get(eventId);
    if (!ev) return null;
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

  async listKnowledgeBase({ activeOnly = false } = {}) {
    let rows = Array.from(this.knowledgeBase.values());
    if (activeOnly) rows = rows.filter((r) => r.is_active);
    rows.sort((a, b) => (a.sort_order - b.sort_order) || a.title.localeCompare(b.title));
    return rows.map((r) => ({ ...r }));
  }

  async upsertKnowledgeItem({ slug, category, title, content, is_active = true, sort_order = 50 }) {
    const cleanSlug = cleanText(slug, 100)
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-');
    const existing = this.knowledgeBase.get(cleanSlug);
    const item = {
      id: existing?.id || crypto.randomUUID(),
      slug: cleanSlug,
      category: cleanText(category, 40),
      title: cleanText(title, 160),
      content: cleanText(content, 4000),
      is_active: Boolean(is_active),
      sort_order: Number(sort_order) || 50,
      updated_at: new Date().toISOString()
    };
    this.knowledgeBase.set(cleanSlug, item);
    return { ...item };
  }

  async deleteKnowledgeItem(slug) {
    return this.knowledgeBase.delete(slug);
  }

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

  async getDashboardStats() {
    const conversations = Array.from(this.conversations.values());
    return {
      totalCustomers: this.customers.size,
      totalConversations: conversations.length,
      needsHumanAttention: conversations.filter(
        (c) => c.handover_requested || c.status === 'needs_human'
      ).length,
      totalLeads: this.leads.size,
      totalMessages: this.messages.length
    };
  }
}

module.exports = { MemoryStore };
