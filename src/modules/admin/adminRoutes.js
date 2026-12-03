const express = require('express');
const { createAdminAuthMiddleware } = require('../../middleware/adminAuth');
const { cleanText } = require('../../utils/sanitize');
const { getEnv } = require('../../config/env');
const { generateBotSetup } = require('../ai/botSetupGenerator');

function csvEscape(value) {
  const s = String(value ?? '').replace(/"/g, '""');
  return `"${s}"`;
}

function sanitizeTenantForResponse(tenant, { includeKey = false } = {}) {
  if (!tenant) return null;
  const copy = { ...tenant };
  if (!includeKey) {
    delete copy.admin_api_key;
  }
  return copy;
}

function createAdminRouter({ db, whatsappClient, whatsappManager = null }) {
  const router = express.Router();

  // Protect all Admin API routes (supports Master Admin + Scoped Client Bot keys)
  router.use(createAdminAuthMiddleware({ db }));

  function resolveTenantId(req) {
    if (req.adminAuth?.role === 'tenant') {
      return req.adminAuth.tenantId;
    }
    const requested =
      req.query.tenantId || req.get('x-tenant-id') || req.body?.tenantId || 'default';
    return String(requested).trim() || 'default';
  }

  function requireMaster(req, res, next) {
    if (req.adminAuth?.role !== 'master') {
      return res.status(403).json({ error: 'Master admin access required for this action' });
    }
    return next();
  }

  function getClientForTenant(tenantId) {
    if (whatsappManager) return whatsappManager.getClient(tenantId);
    return tenantId === 'default' ? whatsappClient : null;
  }

  function getStatusForTenant(tenantId) {
    if (whatsappManager) return whatsappManager.getConnectionStatus(tenantId);
    if (tenantId === 'default' && typeof whatsappClient?.getConnectionStatus === 'function') {
      return { tenantId, ...whatsappClient.getConnectionStatus() };
    }
    const client = getClientForTenant(tenantId);
    return {
      provider: 'cloud_api',
      tenantId,
      connected: Boolean(client?.isConfigured?.()),
      state: client?.isConfigured?.() ? 'open' : 'disconnected'
    };
  }

  // --- Auth Session / Current Role & Accessible Bots ---

  router.get('/me', async (req, res, next) => {
    try {
      const isMaster = req.adminAuth?.role === 'master';
      const tenantId = resolveTenantId(req);

      if (isMaster) {
        const tenants = await db.listTenants();
        const enriched = tenants.map((t) => ({
          ...sanitizeTenantForResponse(t, { includeKey: true }),
          whatsapp: getStatusForTenant(t.id)
        }));
        const activeTenant = enriched.find((t) => t.id === tenantId) || enriched[0] || null;
        return res.json({
          role: 'master',
          tenantId: activeTenant?.id || 'default',
          activeTenant,
          tenants: enriched
        });
      }

      const tenant = await db.getTenantById(tenantId);
      const enriched = tenant
        ? { ...sanitizeTenantForResponse(tenant, { includeKey: false }), whatsapp: getStatusForTenant(tenant.id) }
        : null;
      return res.json({
        role: 'tenant',
        tenantId,
        activeTenant: enriched,
        tenants: enriched ? [enriched] : []
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Multi-Tenant Client Bot Management (Master Admin Only) ---

  router.get('/tenants', requireMaster, async (_req, res, next) => {
    try {
      const tenants = await db.listTenants();
      const enriched = await Promise.all(
        tenants.map(async (t) => ({
          ...sanitizeTenantForResponse(t, { includeKey: true }),
          whatsapp: getStatusForTenant(t.id),
          stats: await db.getDashboardStats(t.id)
        }))
      );
      res.json({ tenants: enriched });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tenants/generate-setup', requireMaster, async (req, res) => {
    try {
      const body = req.body || {};
      const result = await generateBotSetup({
        name: body.name,
        owner_name: body.owner_name,
        brief: body.brief || body.business_brief || body.bot_role || '',
        purpose_screening_enabled: Boolean(body.purpose_screening_enabled)
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/tenants', requireMaster, async (req, res, next) => {
    try {
      const body = req.body || {};
      const brief = cleanText(body.business_brief || body.brief || '', 2000);
      let botRole = body.bot_role;
      let welcomeMessage = body.welcome_message;
      let systemInstructions = body.system_instructions;
      let knowledgeItems = Array.isArray(body.knowledge_items) ? body.knowledge_items : [];
      let generatedWith = null;

      // Auto-generate complete bot logic & KB if a short brief is supplied without manual overrides
      if (
        (brief || !welcomeMessage) &&
        !systemInstructions &&
        knowledgeItems.length === 0 &&
        body.auto_generate !== false &&
        cleanText(body.name, 120)
      ) {
        const gen = await generateBotSetup({
          name: body.name,
          owner_name: body.owner_name,
          brief: brief || botRole || '',
          purpose_screening_enabled: Boolean(body.purpose_screening_enabled)
        });
        botRole = botRole || gen.generated.bot_role;
        welcomeMessage = welcomeMessage || gen.generated.welcome_message;
        systemInstructions = gen.generated.system_instructions;
        knowledgeItems = gen.generated.knowledge_items;
        generatedWith = gen.provider;
      }

      const tenant = await db.createTenant({
        id: body.id,
        name: body.name,
        owner_name: body.owner_name,
        bot_role: botRole,
        pairing_phone: body.pairing_phone,
        handover_phone: body.handover_phone,
        notification_webhook_url: body.notification_webhook_url,
        notification_email: body.notification_email,
        welcome_message: welcomeMessage,
        system_instructions: systemInstructions,
        purpose_screening_enabled: Boolean(body.purpose_screening_enabled),
        is_active: body.is_active !== false
      });

      // Seed generated or provided knowledge base items for this client bot
      const validCategories = new Set(['service', 'pricing', 'faq', 'policy', 'business_info']);
      let seededCount = 0;
      if (knowledgeItems.length > 0) {
        for (let i = 0; i < knowledgeItems.length; i += 1) {
          const item = knowledgeItems[i];
          if (!cleanText(item?.title) || !cleanText(item?.content)) continue;
          await db.upsertKnowledgeItem({
            tenantId: tenant.id,
            slug: item.slug || `item-${i + 1}`,
            category: validCategories.has(item.category) ? item.category : 'service',
            title: item.title,
            content: item.content,
            is_active: item.is_active !== false,
            sort_order: Number(item.sort_order) || (i + 1) * 10
          });
          seededCount += 1;
        }
      }

      if (whatsappManager && tenant.is_active) {
        await whatsappManager.startTenant(tenant);
      }

      res.status(201).json({
        tenant: {
          ...sanitizeTenantForResponse(tenant, { includeKey: true }),
          whatsapp: getStatusForTenant(tenant.id)
        },
        knowledgeItemsSeeded: seededCount,
        generatedWith
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.patch('/tenants/:tenantId', requireMaster, async (req, res, next) => {
    try {
      const updated = await db.updateTenant(req.params.tenantId, req.body || {});
      if (!updated) return res.status(404).json({ error: 'Client bot not found' });

      if (whatsappManager) {
        if (updated.is_active) {
          await whatsappManager.startTenant(updated);
        } else {
          await whatsappManager.stopTenant(updated.id, { clearAuth: false });
        }
      }

      res.json({
        tenant: {
          ...sanitizeTenantForResponse(updated, { includeKey: true }),
          whatsapp: getStatusForTenant(updated.id)
        }
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tenants/:tenantId/rotate-key', requireMaster, async (req, res, next) => {
    try {
      const updated = await db.rotateTenantAdminKey(req.params.tenantId);
      if (!updated) return res.status(404).json({ error: 'Client bot not found' });
      res.json({
        tenant: sanitizeTenantForResponse(updated, { includeKey: true })
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/tenants/:tenantId', requireMaster, async (req, res, next) => {
    try {
      const tid = req.params.tenantId;
      if (tid === 'default') {
        return res.status(400).json({ error: 'The primary default bot cannot be deleted' });
      }
      if (whatsappManager) {
        await whatsappManager.stopTenant(tid, { clearAuth: true });
      }
      const deleted = await db.deleteTenant(tid);
      if (!deleted) return res.status(404).json({ error: 'Client bot not found' });
      res.json({ deleted: true, tenantId: tid });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Update the currently active bot's business profile (allowed for both Master and Scoped Client)
  router.patch('/bot-profile', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const body = req.body || {};
      const allowedPatch = {
        name: body.name,
        owner_name: body.owner_name,
        bot_role: body.bot_role,
        handover_phone: body.handover_phone,
        notification_webhook_url: body.notification_webhook_url,
        notification_email: body.notification_email,
        welcome_message: body.welcome_message,
        system_instructions: body.system_instructions,
        purpose_screening_enabled: body.purpose_screening_enabled
      };
      const updated = await db.updateTenant(tenantId, allowedPatch);
      if (!updated) return res.status(404).json({ error: 'Bot profile not found' });

      res.json({
        tenant: sanitizeTenantForResponse(updated, { includeKey: req.adminAuth?.role === 'master' })
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Dashboard Overview & Global/Bot Settings ---

  router.get('/overview', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const isMaster = req.adminAuth?.role === 'master';
      const [stats, settings, unresolvedHandovers, tenant] = await Promise.all([
        db.getDashboardStats(tenantId),
        db.getAllSettings(),
        db.listHandoverEvents({ tenantId, onlyUnresolved: true }),
        db.getTenantById(tenantId)
      ]);
      if (!tenant) {
        return res.status(404).json({ error: `Client bot "${tenantId}" not found` });
      }

      const botPaused =
        tenantId === 'default'
          ? Boolean(settings.global_automation_paused) || Boolean(tenant.automation_paused)
          : Boolean(tenant.automation_paused);
      const waStatus = getStatusForTenant(tenantId);

      res.json({
        tenantId,
        role: req.adminAuth?.role || 'master',
        tenant: sanitizeTenantForResponse(tenant, { includeKey: isMaster }),
        stats,
        settings: {
          ...settings,
          global_automation_paused: botPaused
        },
        unresolvedHandovers,
        storageMode: db.mode,
        whatsappConfigured: Boolean(waStatus.connected),
        whatsappStatus: waStatus
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Live WhatsApp Connection Status & Pairing Code (Per Client Bot) ---

  router.get('/whatsapp/status', (req, res) => {
    const tenantId = resolveTenantId(req);
    res.json({ tenantId, whatsapp: getStatusForTenant(tenantId) });
  });

  router.post('/whatsapp/pair', async (req, res) => {
    try {
      const tenantId = resolveTenantId(req);
      const phone = req.body?.phone;
      let code;

      if (whatsappManager) {
        code = await whatsappManager.requestNewPairingCode(tenantId, phone);
      } else if (tenantId === 'default' && typeof whatsappClient?.requestNewPairingCode === 'function') {
        code = await whatsappClient.requestNewPairingCode(phone);
      } else {
        return res.status(400).json({ error: 'Pairing codes are only used in Baileys mode' });
      }

      res.json({
        tenantId,
        pairingCode: code,
        whatsapp: getStatusForTenant(tenantId)
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/whatsapp/reset', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      if (whatsappManager) {
        await whatsappManager.resetSession(tenantId, { reconnect: true, autoPair: false });
      } else if (tenantId === 'default' && typeof whatsappClient?.resetSession === 'function') {
        await whatsappClient.resetSession({ reconnect: true, autoPair: false });
      } else {
        return res.status(400).json({ error: 'Session reset is only used in Baileys mode' });
      }
      res.json({ tenantId, reset: true, whatsapp: getStatusForTenant(tenantId) });
    } catch (err) {
      next(err);
    }
  });

  // --- Conversations (Strictly Scoped per Client Bot) ---

  router.get('/conversations', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const status = req.query.status ? String(req.query.status) : undefined;
      const needsHuman = req.query.needsHuman === 'true' ? true : undefined;
      const limit = Number(req.query.limit) || 50;
      const offset = Number(req.query.offset) || 0;

      const conversations = await db.listConversations({
        tenantId,
        status,
        needsHuman,
        limit,
        offset
      });
      res.json({ tenantId, conversations });
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations/:id', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const conversation = await db.getConversationById(req.params.id, tenantId);
      if (!conversation) {
        return res.status(404).json({ error: 'Conversation not found' });
      }
      const [messages, lead] = await Promise.all([
        db.getConversationMessages(conversation.id, 300),
        db.getLeadByConversationId(conversation.id)
      ]);
      res.json({ conversation, messages, lead });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations/:id/pause', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const updated = await db.updateConversation(
        req.params.id,
        { automation_paused: true },
        tenantId
      );
      if (!updated) return res.status(404).json({ error: 'Conversation not found' });
      res.json({ conversation: updated });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations/:id/resume', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const updated = await db.updateConversation(
        req.params.id,
        {
          automation_paused: false,
          handover_requested: false,
          status: 'open'
        },
        tenantId
      );
      if (!updated) return res.status(404).json({ error: 'Conversation not found' });
      res.json({ conversation: updated });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations/:id/reply', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const text = cleanText(req.body?.text, 4000);
      if (!text) {
        return res.status(400).json({ error: 'Reply text is required' });
      }

      const conversation = await db.getConversationById(req.params.id, tenantId);
      if (!conversation) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      const client = getClientForTenant(tenantId);
      let waMessageId = null;
      let deliveryStatus = 'logged_only';
      let deliveryWarning = null;

      if (client?.isConfigured()) {
        try {
          const sent = await client.sendText(conversation.phone, text);
          waMessageId = sent.waMessageId;
          deliveryStatus = 'sent';
        } catch (err) {
          deliveryStatus = 'failed';
          deliveryWarning = err.message;
        }
      } else {
        deliveryWarning = 'WhatsApp session is not connected for this bot; reply saved in database only.';
      }

      await db.updateConversation(
        conversation.id,
        { automation_paused: true, status: 'open' },
        tenantId
      );

      const saved = await db.saveMessage({
        conversationId: conversation.id,
        waMessageId,
        direction: 'outbound',
        senderType: 'human_admin',
        messageType: 'text',
        content: text,
        deliveryStatus
      });

      res.status(201).json({
        message: saved,
        deliveryStatus,
        warning: deliveryWarning
      });
    } catch (err) {
      next(err);
    }
  });

  // Bot-level automation pause/resume
  router.put('/settings/global-pause', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const paused = Boolean(req.body?.paused);
      await db.updateTenant(tenantId, { automation_paused: paused });
      if (tenantId === 'default') {
        await db.setSetting('global_automation_paused', paused);
      }
      res.json({ tenantId, global_automation_paused: paused });
    } catch (err) {
      next(err);
    }
  });

  // --- Leads (Strictly Scoped per Client Bot) ---

  router.get('/leads', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const status = req.query.status ? String(req.query.status) : undefined;
      const leads = await db.listLeads({ tenantId, status, limit: Number(req.query.limit) || 100 });
      res.json({ tenantId, leads });
    } catch (err) {
      next(err);
    }
  });

  router.get('/leads.csv', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const leads = await db.listLeads({ tenantId, limit: 250 });
      const header = [
        'Lead ID',
        'Updated At',
        'Customer Name',
        'Phone',
        'Email',
        'Service Category',
        'Project Type',
        'Timeline',
        'Budget',
        'Status',
        'Summary'
      ];
      const rows = leads.map((l) =>
        [
          l.id,
          l.updated_at,
          l.customer_name || '',
          l.phone || '',
          l.customer_email || '',
          l.service_category || '',
          l.project_type || '',
          l.timeline || '',
          l.budget || '',
          l.status || '',
          l.summary || ''
        ]
          .map(csvEscape)
          .join(',')
      );
      const csv = [header.join(','), ...rows].join('\n') + '\n';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="leads-${tenantId}.csv"`);
      res.send(csv);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/leads/:id', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const allowedStatuses = ['new', 'discovering', 'qualified', 'handover_requested', 'contacted', 'closed'];
      if (req.body?.status && !allowedStatuses.includes(req.body.status)) {
        return res.status(400).json({ error: `Invalid lead status. Allowed: ${allowedStatuses.join(', ')}` });
      }
      const updated = await db.updateLeadById(req.params.id, req.body || {}, tenantId);
      if (!updated) return res.status(404).json({ error: 'Lead not found' });
      res.json({ lead: updated });
    } catch (err) {
      next(err);
    }
  });

  // --- Handover Alerts (Scoped per Client Bot) ---

  router.get('/handovers', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const onlyUnresolved = req.query.unresolved === 'true';
      const handovers = await db.listHandoverEvents({ tenantId, onlyUnresolved });
      res.json({ tenantId, handovers });
    } catch (err) {
      next(err);
    }
  });

  router.post('/handovers/:id/resolve', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const resolved = await db.resolveHandoverEvent(req.params.id, tenantId);
      if (!resolved) return res.status(404).json({ error: 'Handover event not found' });
      res.json({ handover: resolved });
    } catch (err) {
      next(err);
    }
  });

  // --- Knowledge Base (Scoped per Client Bot) ---

  router.get('/knowledge', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const items = await db.listKnowledgeBase({ tenantId, activeOnly: false });
      res.json({ tenantId, items });
    } catch (err) {
      next(err);
    }
  });

  router.put('/knowledge/:slug', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const { category, title, content, is_active = true, sort_order = 50 } = req.body || {};
      const validCategories = ['service', 'pricing', 'faq', 'policy', 'business_info'];
      if (!validCategories.includes(category)) {
        return res.status(400).json({ error: `Invalid category. Allowed: ${validCategories.join(', ')}` });
      }
      if (!cleanText(title) || !cleanText(content)) {
        return res.status(400).json({ error: 'Both title and content are required' });
      }

      const item = await db.upsertKnowledgeItem({
        tenantId,
        slug: req.params.slug,
        category,
        title,
        content,
        is_active,
        sort_order
      });
      res.json({ item });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/knowledge/:slug', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const deleted = await db.deleteKnowledgeItem(req.params.slug, tenantId);
      if (!deleted) return res.status(404).json({ error: 'Knowledge item not found' });
      res.json({ deleted: true, slug: req.params.slug });
    } catch (err) {
      next(err);
    }
  });

  // --- Privacy & Data Retention Controls ---

  router.delete('/customers/:id', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const deleted = await db.deleteCustomerData(req.params.id, tenantId);
      if (!deleted) return res.status(404).json({ error: 'Customer not found' });
      res.json({ deleted: true, customerId: req.params.id });
    } catch (err) {
      next(err);
    }
  });

  router.post('/retention/purge', requireMaster, async (req, res, next) => {
    try {
      const env = getEnv();
      const days = Number(req.body?.retentionDays) || env.dataRetentionDays;
      const result = await db.purgeExpiredData(days);
      res.json({ retentionDays: days, ...result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createAdminRouter };
