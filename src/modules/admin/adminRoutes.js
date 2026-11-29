const express = require('express');
const { adminAuthMiddleware } = require('../../middleware/adminAuth');
const { cleanText } = require('../../utils/sanitize');
const { getEnv } = require('../../config/env');

function csvEscape(value) {
  const s = String(value ?? '').replace(/"/g, '""');
  return `"${s}"`;
}

function createAdminRouter({ db, whatsappClient }) {
  const router = express.Router();

  // Protect all Admin API routes
  router.use(adminAuthMiddleware);

  // Dashboard overview stats + global settings
  router.get('/overview', async (_req, res, next) => {
    try {
      const [stats, settings, unresolvedHandovers] = await Promise.all([
        db.getDashboardStats(),
        db.getAllSettings(),
        db.listHandoverEvents({ onlyUnresolved: true })
      ]);
      res.json({
        stats,
        settings,
        unresolvedHandovers,
        storageMode: db.mode,
        whatsappConfigured: Boolean(whatsappClient?.isConfigured()),
        whatsappStatus:
          typeof whatsappClient?.getConnectionStatus === 'function'
            ? whatsappClient.getConnectionStatus()
            : { provider: 'cloud_api', connected: Boolean(whatsappClient?.isConfigured()) }
      });
    } catch (err) {
      next(err);
    }
  });

  // Live WhatsApp connection status & browser-driven pairing code (for 24/7 cloud hosting)
  router.get('/whatsapp/status', (_req, res) => {
    const status =
      typeof whatsappClient?.getConnectionStatus === 'function'
        ? whatsappClient.getConnectionStatus()
        : { provider: 'cloud_api', connected: Boolean(whatsappClient?.isConfigured()) };
    res.json({ whatsapp: status });
  });

  router.post('/whatsapp/pair', async (req, res, next) => {
    try {
      if (typeof whatsappClient?.requestNewPairingCode !== 'function') {
        return res.status(400).json({ error: 'Pairing codes are only used in Baileys mode' });
      }
      const phone = req.body?.phone;
      const code = await whatsappClient.requestNewPairingCode(phone);
      res.json({
        pairingCode: code,
        whatsapp: whatsappClient.getConnectionStatus()
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/whatsapp/reset', async (_req, res, next) => {
    try {
      if (typeof whatsappClient?.resetSession !== 'function') {
        return res.status(400).json({ error: 'Session reset is only used in Baileys mode' });
      }
      await whatsappClient.resetSession({ reconnect: true, autoPair: false });
      res.json({ reset: true, whatsapp: whatsappClient.getConnectionStatus() });
    } catch (err) {
      next(err);
    }
  });

  // List customer conversations
  router.get('/conversations', async (req, res, next) => {
    try {
      const status = req.query.status ? String(req.query.status) : undefined;
      const needsHuman = req.query.needsHuman === 'true' ? true : undefined;
      const limit = Number(req.query.limit) || 50;
      const offset = Number(req.query.offset) || 0;

      const conversations = await db.listConversations({ status, needsHuman, limit, offset });
      res.json({ conversations });
    } catch (err) {
      next(err);
    }
  });

  // Get single conversation with full message history and lead details
  router.get('/conversations/:id', async (req, res, next) => {
    try {
      const conversation = await db.getConversationById(req.params.id);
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

  // Pause automated responses for a conversation
  router.post('/conversations/:id/pause', async (req, res, next) => {
    try {
      const updated = await db.updateConversation(req.params.id, { automation_paused: true });
      if (!updated) return res.status(404).json({ error: 'Conversation not found' });
      res.json({ conversation: updated });
    } catch (err) {
      next(err);
    }
  });

  // Resume automated responses for a conversation
  router.post('/conversations/:id/resume', async (req, res, next) => {
    try {
      const updated = await db.updateConversation(req.params.id, {
        automation_paused: false,
        handover_requested: false,
        status: 'open'
      });
      if (!updated) return res.status(404).json({ error: 'Conversation not found' });
      res.json({ conversation: updated });
    } catch (err) {
      next(err);
    }
  });

  // Manual developer reply (automatically pauses bot automation for that conversation)
  router.post('/conversations/:id/reply', async (req, res, next) => {
    try {
      const text = cleanText(req.body?.text, 4000);
      if (!text) {
        return res.status(400).json({ error: 'Reply text is required' });
      }

      const conversation = await db.getConversationById(req.params.id);
      if (!conversation) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      let waMessageId = null;
      let deliveryStatus = 'logged_only';
      let deliveryWarning = null;

      if (whatsappClient?.isConfigured()) {
        try {
          const sent = await whatsappClient.sendText(conversation.phone, text);
          waMessageId = sent.waMessageId;
          deliveryStatus = 'sent';
        } catch (err) {
          deliveryStatus = 'failed';
          deliveryWarning = err.message;
        }
      } else {
        deliveryWarning = 'WhatsApp Cloud API credentials are not configured; reply saved in database only.';
      }

      await db.updateConversation(conversation.id, {
        automation_paused: true,
        status: 'open'
      });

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

  // Global automation pause/resume
  router.put('/settings/global-pause', async (req, res, next) => {
    try {
      const paused = Boolean(req.body?.paused);
      await db.setSetting('global_automation_paused', paused);
      res.json({ global_automation_paused: paused });
    } catch (err) {
      next(err);
    }
  });

  // List collected leads / project enquiries
  router.get('/leads', async (req, res, next) => {
    try {
      const status = req.query.status ? String(req.query.status) : undefined;
      const leads = await db.listLeads({ status, limit: Number(req.query.limit) || 100 });
      res.json({ leads });
    } catch (err) {
      next(err);
    }
  });

  // Export leads as CSV
  router.get('/leads.csv', async (_req, res, next) => {
    try {
      const leads = await db.listLeads({ limit: 250 });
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
      res.setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
      res.send(csv);
    } catch (err) {
      next(err);
    }
  });

  // Update lead status or developer notes
  router.patch('/leads/:id', async (req, res, next) => {
    try {
      const allowedStatuses = ['new', 'discovering', 'qualified', 'handover_requested', 'contacted', 'closed'];
      if (req.body?.status && !allowedStatuses.includes(req.body.status)) {
        return res.status(400).json({ error: `Invalid lead status. Allowed: ${allowedStatuses.join(', ')}` });
      }
      const updated = await db.updateLeadById(req.params.id, req.body || {});
      if (!updated) return res.status(404).json({ error: 'Lead not found' });
      res.json({ lead: updated });
    } catch (err) {
      next(err);
    }
  });

  // List & resolve handover alerts
  router.get('/handovers', async (req, res, next) => {
    try {
      const onlyUnresolved = req.query.unresolved === 'true';
      const handovers = await db.listHandoverEvents({ onlyUnresolved });
      res.json({ handovers });
    } catch (err) {
      next(err);
    }
  });

  router.post('/handovers/:id/resolve', async (req, res, next) => {
    try {
      const resolved = await db.resolveHandoverEvent(req.params.id);
      if (!resolved) return res.status(404).json({ error: 'Handover event not found' });
      res.json({ handover: resolved });
    } catch (err) {
      next(err);
    }
  });

  // Manage approved business knowledge base (services, pricing policy, FAQs)
  router.get('/knowledge', async (_req, res, next) => {
    try {
      const items = await db.listKnowledgeBase({ activeOnly: false });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.put('/knowledge/:slug', async (req, res, next) => {
    try {
      const { category, title, content, is_active = true, sort_order = 50 } = req.body || {};
      const validCategories = ['service', 'pricing', 'faq', 'policy', 'business_info'];
      if (!validCategories.includes(category)) {
        return res.status(400).json({ error: `Invalid category. Allowed: ${validCategories.join(', ')}` });
      }
      if (!cleanText(title) || !cleanText(content)) {
        return res.status(400).json({ error: 'Both title and content are required' });
      }

      const item = await db.upsertKnowledgeItem({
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
      const deleted = await db.deleteKnowledgeItem(req.params.slug);
      if (!deleted) return res.status(404).json({ error: 'Knowledge item not found' });
      res.json({ deleted: true, slug: req.params.slug });
    } catch (err) {
      next(err);
    }
  });

  // Privacy & Data Retention Controls
  router.delete('/customers/:id', async (req, res, next) => {
    try {
      const deleted = await db.deleteCustomerData(req.params.id);
      if (!deleted) return res.status(404).json({ error: 'Customer not found' });
      res.json({ deleted: true, customerId: req.params.id });
    } catch (err) {
      next(err);
    }
  });

  router.post('/retention/purge', async (req, res, next) => {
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
