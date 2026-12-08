const express = require('express');
const { createAdminAuthMiddleware } = require('../../middleware/adminAuth');
const { cleanText, parseUploadedImageData } = require('../../utils/sanitize');
const { getEnv } = require('../../config/env');
const { generateBotSetup } = require('../ai/botSetupGenerator');

function csvEscape(value) {
  const s = String(value ?? '').replace(/"/g, '""');
  return `"${s}"`;
}

function sanitizeTenantForResponse(tenant, { includeKey = false } = {}) {
  if (!tenant) return null;
  const copy = {
    ...tenant,
    has_meta_access_token: Boolean(tenant.meta_access_token),
    has_paystack_secret_key: Boolean(tenant.paystack_secret_key)
  };
  delete copy.meta_access_token;
  delete copy.paystack_secret_key;
  if (!includeKey) {
    delete copy.admin_api_key;
  }
  return copy;
}

function parsePriceMinorInput(body = {}) {
  if (body.price_minor !== undefined && body.price_minor !== null && body.price_minor !== '') {
    return Number.parseInt(body.price_minor, 10);
  }
  if (body.price !== undefined && body.price !== null && body.price !== '') {
    return Math.round(Number.parseFloat(body.price) * 100);
  }
  if (body.price_major !== undefined && body.price_major !== null && body.price_major !== '') {
    return Math.round(Number.parseFloat(body.price_major) * 100);
  }
  return NaN;
}

function createAdminRouter({
  db,
  whatsappClient,
  whatsappManager = null,
  orderService = null,
  paymentService = null
}) {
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
      let extractedProducts = [];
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
          purpose_screening_enabled: Boolean(body.purpose_screening_enabled),
          currency: body.currency || 'GHS'
        });
        botRole = botRole || gen.generated.bot_role;
        welcomeMessage = welcomeMessage || gen.generated.welcome_message;
        systemInstructions = gen.generated.system_instructions;
        knowledgeItems = gen.generated.knowledge_items;
        extractedProducts = Array.isArray(gen.generated.products) ? gen.generated.products : [];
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
        brain_text: body.brain_text || brief || null,
        purpose_screening_enabled: Boolean(body.purpose_screening_enabled),
        demo_trigger_only: Boolean(body.demo_trigger_only),
        whatsapp_provider: body.whatsapp_provider || 'inherit',
        meta_phone_number_id: body.meta_phone_number_id || null,
        meta_waba_id: body.meta_waba_id || null,
        meta_access_token: body.meta_access_token || null,
        commerce_enabled: Boolean(body.commerce_enabled),
        currency: body.currency || 'GHS',
        delivery_fee_minor:
          body.delivery_fee_minor !== undefined
            ? Number.parseInt(body.delivery_fee_minor, 10) || 0
            : body.delivery_fee !== undefined
              ? Math.round((Number.parseFloat(body.delivery_fee) || 0) * 100)
              : 0,
        payment_provider: body.payment_provider || 'paystack',
        paystack_secret_key: body.paystack_secret_key || null,
        paystack_public_key: body.paystack_public_key || null,
        payment_link_enabled: body.payment_link_enabled !== false,
        momo_direct_enabled: body.momo_direct_enabled !== false,
        order_alert_phone: body.order_alert_phone || null,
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

      let productsSeeded = 0;
      if (extractedProducts.length > 0 && typeof db.upsertProduct === 'function') {
        for (let i = 0; i < extractedProducts.length; i += 1) {
          const p = extractedProducts[i];
          if (!p?.name || !Number.isFinite(p?.price_minor) || p.price_minor <= 0) continue;
          await db.upsertProduct({
            tenantId: tenant.id,
            sku: p.sku,
            name: p.name,
            category: p.category || 'Menu / Services',
            description: p.description || null,
            price_minor: p.price_minor,
            currency: p.currency || tenant.currency || 'GHS',
            is_active: true,
            sort_order: (i + 1) * 10
          });
          productsSeeded += 1;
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
        productsSeeded,
        generatedWith
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.patch('/tenants/:tenantId', requireMaster, async (req, res, next) => {
    try {
      const body = { ...(req.body || {}) };
      if (body.delivery_fee !== undefined && body.delivery_fee_minor === undefined) {
        body.delivery_fee_minor = Math.round((Number.parseFloat(body.delivery_fee) || 0) * 100);
      }
      // Preserve saved secrets when empty string is sent from forms unless explicitly clearing
      if (body.meta_access_token === '') delete body.meta_access_token;
      if (body.paystack_secret_key === '') delete body.paystack_secret_key;

      const updated = await db.updateTenant(req.params.tenantId, body);
      if (!updated) return res.status(404).json({ error: 'Client bot not found' });

      if (whatsappManager) {
        if (updated.is_active) {
          if (typeof whatsappManager.refreshTenantClient === 'function') {
            await whatsappManager.refreshTenantClient(updated);
          } else {
            await whatsappManager.startTenant(updated);
          }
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
      if (/already assigned/i.test(err.message)) {
        return res.status(400).json({ error: err.message });
      }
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

  // Update the currently active bot's business profile, Meta Cloud API & Commerce/Paystack settings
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
        brain_text: body.brain_text,
        purpose_screening_enabled: body.purpose_screening_enabled,
        demo_trigger_only: body.demo_trigger_only,
        whatsapp_provider: body.whatsapp_provider,
        meta_phone_number_id: body.meta_phone_number_id,
        meta_waba_id: body.meta_waba_id,
        commerce_enabled: body.commerce_enabled,
        currency: body.currency,
        delivery_fee_minor:
          body.delivery_fee_minor !== undefined
            ? Number.parseInt(body.delivery_fee_minor, 10) || 0
            : body.delivery_fee !== undefined
              ? Math.round((Number.parseFloat(body.delivery_fee) || 0) * 100)
              : undefined,
        payment_provider: body.payment_provider,
        paystack_public_key: body.paystack_public_key,
        payment_link_enabled: body.payment_link_enabled,
        momo_direct_enabled: body.momo_direct_enabled,
        order_alert_phone: body.order_alert_phone
      };
      if (body.meta_access_token && String(body.meta_access_token).trim()) {
        allowedPatch.meta_access_token = body.meta_access_token;
      }
      if (body.paystack_secret_key && String(body.paystack_secret_key).trim()) {
        allowedPatch.paystack_secret_key = body.paystack_secret_key;
      }

      const updated = await db.updateTenant(tenantId, allowedPatch);
      if (!updated) return res.status(404).json({ error: 'Bot profile not found' });

      const connectionChanged =
        body.whatsapp_provider !== undefined ||
        body.meta_phone_number_id !== undefined ||
        (body.meta_access_token && String(body.meta_access_token).trim());

      if (connectionChanged && whatsappManager && typeof whatsappManager.refreshTenantClient === 'function') {
        await whatsappManager.refreshTenantClient(updated);
      }

      res.json({
        tenant: {
          ...sanitizeTenantForResponse(updated, { includeKey: req.adminAuth?.role === 'master' }),
          whatsapp: getStatusForTenant(updated.id)
        }
      });
    } catch (err) {
      if (/already assigned/i.test(err.message)) {
        return res.status(400).json({ error: err.message });
      }
      next(err);
    }
  });

  // One-Box Bot Trainer: takes a single plain-English box of everything about this bot and
  // automatically builds its Welcome Message, AI Instructions, Knowledge Base, and Priced Products.
  router.post('/train-bot', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const existing = await db.getTenantById(tenantId);
      if (!existing) return res.status(404).json({ error: 'Bot not found' });

      const body = req.body || {};
      const brainText = cleanText(body.brain_text ?? body.brief ?? '', 24000);
      if (!brainText) {
        return res.status(400).json({ error: 'Please type information about your business in the box first.' });
      }

      const nextName = cleanText(body.name, 120) || existing.name;
      const nextOwner = cleanText(body.owner_name, 100) || existing.owner_name;
      const nextScreening =
        body.purpose_screening_enabled !== undefined
          ? Boolean(body.purpose_screening_enabled)
          : Boolean(existing.purpose_screening_enabled);
      const nextDemoTriggerOnly =
        body.demo_trigger_only !== undefined
          ? Boolean(body.demo_trigger_only)
          : Boolean(existing.demo_trigger_only);

      const gen = await generateBotSetup({
        name: nextName,
        owner_name: nextOwner,
        brief: brainText,
        purpose_screening_enabled: nextScreening,
        currency: existing.currency || 'GHS'
      });

      const updated = await db.updateTenant(tenantId, {
        name: nextName,
        owner_name: nextOwner,
        bot_role: gen.generated.bot_role,
        welcome_message: gen.generated.welcome_message,
        system_instructions: gen.generated.system_instructions,
        brain_text: brainText,
        purpose_screening_enabled: nextScreening,
        demo_trigger_only: nextDemoTriggerOnly
      });

      const validCategories = new Set(['service', 'pricing', 'faq', 'policy', 'business_info']);
      const existingItems =
        typeof db.listKnowledgeBase === 'function'
          ? await db.listKnowledgeBase({ tenantId, activeOnly: false })
          : [];
      const newSlugs = new Set();
      let knowledgeItemsUpdated = 0;
      for (let i = 0; i < (gen.generated.knowledge_items || []).length; i += 1) {
        const item = gen.generated.knowledge_items[i];
        if (!cleanText(item?.title) || !cleanText(item?.content)) continue;
        const slug = item.slug || `item-${i + 1}`;
        newSlugs.add(slug);
        await db.upsertKnowledgeItem({
          tenantId,
          slug,
          category: validCategories.has(item.category) ? item.category : 'service',
          title: item.title,
          content: item.content,
          is_active: true,
          sort_order: (i + 1) * 10
        });
        knowledgeItemsUpdated += 1;
      }

      // Remove stale previous knowledge items so old training doesn't conflict with the new prompt
      if (knowledgeItemsUpdated > 0 && typeof db.deleteKnowledgeItem === 'function') {
        for (const oldItem of existingItems) {
          if (oldItem?.slug && !newSlugs.has(oldItem.slug)) {
            await db.deleteKnowledgeItem(oldItem.slug, tenantId);
          }
        }
      }

      let productsExtracted = 0;
      if (Array.isArray(gen.generated.products) && typeof db.upsertProduct === 'function') {
        for (let i = 0; i < gen.generated.products.length; i += 1) {
          const p = gen.generated.products[i];
          if (!p?.name || !Number.isFinite(p?.price_minor) || p.price_minor <= 0) continue;
          await db.upsertProduct({
            tenantId,
            sku: p.sku,
            name: p.name,
            category: p.category || 'Menu / Services',
            description: p.description || null,
            price_minor: p.price_minor,
            currency: p.currency || existing.currency || 'GHS',
            is_active: true,
            sort_order: (i + 1) * 10
          });
          productsExtracted += 1;
        }
      }

      res.json({
        tenant: {
          ...sanitizeTenantForResponse(updated, { includeKey: req.adminAuth?.role === 'master' }),
          whatsapp: getStatusForTenant(tenantId)
        },
        summary: {
          provider: gen.provider,
          welcome_message: updated.welcome_message,
          knowledgeItemsUpdated,
          productsExtracted
        }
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

      const status = getStatusForTenant(tenantId);
      res.json({
        tenantId,
        pairingCode: code,
        expiresAt: status.pairingCodeExpiresAt || null,
        ttlMs: status.pairingCodeTtlMs || null,
        whatsapp: status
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

  // --- Product Catalog (Scoped per Client Bot) ---

  router.get('/products', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const activeOnly = req.query.active === 'true';
      const products = await db.listProducts({ tenantId, activeOnly });
      res.json({ tenantId, products });
    } catch (err) {
      next(err);
    }
  });

  router.post('/products', async (req, res) => {
    try {
      const tenantId = resolveTenantId(req);
      const body = req.body || {};
      const priceMinor = parsePriceMinorInput(body);
      if (!cleanText(body.name) || !Number.isFinite(priceMinor) || priceMinor < 0) {
        return res.status(400).json({ error: 'Valid product name and non-negative price are required' });
      }
      const product = await db.upsertProduct({
        tenantId,
        sku: body.sku,
        name: body.name,
        description: body.description,
        category: body.category || 'General',
        price_minor: priceMinor,
        currency: body.currency,
        stock_quantity: body.stock_quantity,
        image_url: body.image_url,
        is_active: body.is_active !== false,
        sort_order: body.sort_order ?? 50
      });
      res.status(201).json({ product });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.put('/products/:id', async (req, res) => {
    try {
      const tenantId = resolveTenantId(req);
      const body = req.body || {};
      const priceMinor = parsePriceMinorInput(body);
      if (!cleanText(body.name) || !Number.isFinite(priceMinor) || priceMinor < 0) {
        return res.status(400).json({ error: 'Valid product name and non-negative price are required' });
      }
      const product = await db.upsertProduct({
        id: req.params.id,
        tenantId,
        sku: body.sku,
        name: body.name,
        description: body.description,
        category: body.category || 'General',
        price_minor: priceMinor,
        currency: body.currency,
        stock_quantity: body.stock_quantity,
        image_url: body.image_url,
        is_active: body.is_active !== false,
        sort_order: body.sort_order ?? 50
      });
      res.json({ product });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/products/:id', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const deleted = await db.deleteProduct(req.params.id, tenantId);
      if (!deleted) return res.status(404).json({ error: 'Product not found' });
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      next(err);
    }
  });

  // --- Uploaded Bot Photos (JPEG / PNG, strictly scoped per Client Bot) ---

  router.get('/media', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const items = typeof db.listMedia === 'function' ? await db.listMedia({ tenantId }) : [];
      res.json({ tenantId, media: items });
    } catch (err) {
      next(err);
    }
  });

  router.post('/media', async (req, res) => {
    try {
      const tenantId = resolveTenantId(req);
      if (typeof db.createMedia !== 'function') {
        return res.status(400).json({ error: 'Media storage is unavailable' });
      }
      const body = req.body || {};
      const label = cleanText(body.label || body.name || 'Product Photo', 120) || 'Product Photo';
      const parsed = parseUploadedImageData(body.dataUrl || body.data_base64 || body.image);
      const media = await db.createMedia({
        tenantId,
        label,
        mimeType: parsed.mimeType,
        sizeBytes: parsed.sizeBytes,
        dataBase64: parsed.base64
      });
      res.status(201).json({ media });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/media/:id', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      if (typeof db.deleteMedia !== 'function') {
        return res.status(404).json({ error: 'Media item not found' });
      }
      const deleted = await db.deleteMedia(req.params.id, tenantId);
      if (!deleted) return res.status(404).json({ error: 'Media item not found' });
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      next(err);
    }
  });

  // --- Orders Management & Fulfillment Updates (Scoped per Client Bot) ---

  router.get('/orders', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const status = req.query.status ? String(req.query.status).trim() : null;
      const paymentStatus = req.query.payment_status ? String(req.query.payment_status).trim() : null;
      const orders = await db.listOrders({ tenantId, status, paymentStatus, limit: 200 });
      res.json({ tenantId, orders });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const order = await db.getOrderById(req.params.id, tenantId);
      if (!order) return res.status(404).json({ error: 'Order not found' });
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/orders/:id', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      const body = req.body || {};
      const allowedStatuses = [
        'draft',
        'awaiting_payment',
        'paid',
        'preparing',
        'out_for_delivery',
        'completed',
        'cancelled'
      ];
      if (body.status && !allowedStatuses.includes(body.status)) {
        return res.status(400).json({ error: `Invalid order status. Allowed: ${allowedStatuses.join(', ')}` });
      }
      const patch = {};
      if (body.status !== undefined) patch.status = body.status;
      if (body.payment_status !== undefined) patch.payment_status = body.payment_status;
      if (body.delivery_address !== undefined) patch.delivery_address = body.delivery_address;
      if (body.customer_notes !== undefined) patch.customer_notes = body.customer_notes;
      if (body.status === 'paid' && !body.payment_status) {
        patch.payment_status = 'paid';
        patch.paid_at = new Date().toISOString();
      }

      const updated = await db.updateOrder(req.params.id, patch, tenantId);
      if (!updated) return res.status(404).json({ error: 'Order not found' });

      let customerNotification = { sent: false };
      if (body.status && body.notifyCustomer !== false && orderService) {
        const tenant = await db.getTenantById(tenantId);
        customerNotification = await orderService.notifyCustomerOrderStatusUpdate({
          tenant,
          order: updated
        });
      }

      res.json({ order: updated, customerNotification });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/payment-link', async (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req);
      if (!paymentService) {
        return res.status(503).json({ error: 'Payment service is unavailable' });
      }
      const [tenant, order] = await Promise.all([
        db.getTenantById(tenantId),
        db.getOrderById(req.params.id, tenantId)
      ]);
      if (!order) return res.status(404).json({ error: 'Order not found' });

      const customer = {
        id: order.customer_id,
        name: order.customer_name,
        phone: order.customer_phone,
        wa_id: order.customer_wa_id,
        email: order.customer_email
      };
      const result = await paymentService.createPaymentLink({ tenant, order, customer });

      let sentToCustomer = false;
      if (req.body?.sendWhatsApp !== false && order.customer_phone) {
        const client = getClientForTenant(tenantId);
        if (client?.isConfigured?.()) {
          const text = `💳 Payment link for order *${result.order.order_number}*: ${result.paymentUrl}`;
          if (typeof client.sendInteractiveCtaUrl === 'function') {
            await client.sendInteractiveCtaUrl(order.customer_phone, {
              headerText: `Order ${result.order.order_number}`,
              bodyText: `Please complete your payment for order *${result.order.order_number}* using the button below.`,
              buttonText: 'Pay Now',
              url: result.paymentUrl
            });
          } else {
            await client.sendText(order.customer_phone, text);
          }
          sentToCustomer = true;
        }
      }

      res.json({ ...result, sentToCustomer });
    } catch (err) {
      res.status(400).json({ error: err.message });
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
