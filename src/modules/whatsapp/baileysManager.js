const { BaileysWhatsAppClient } = require('./baileysClient');
const { WhatsAppClient } = require('./whatsappClient');
const { getEnv } = require('../../config/env');
const { logger } = require('../../utils/logger');

function tenantUsesCloudApi(tenant) {
  const pref = String(tenant?.whatsapp_provider || 'inherit').trim().toLowerCase();
  if (pref === 'cloud_api') return true;
  if (pref === 'baileys') return false;
  if (tenant?.meta_phone_number_id) return true;
  return getEnv().whatsappProvider === 'cloud_api';
}

/**
 * Multi-tenant WhatsApp session manager supporting both:
 *  - Official Meta WhatsApp Cloud API (per-tenant Phone Number ID + Access Token)
 *  - Baileys direct WhatsApp Web sessions (isolated per tenant_id)
 */
class BaileysSessionManager {
  constructor({ db, defaultClient = null, clientFactory = null, autoStartSockets = true } = {}) {
    this.db = db;
    this.clients = new Map();
    this.defaultClient = defaultClient;
    this.autoStartSockets = autoStartSockets;
    this.hasCustomFactory = Boolean(clientFactory);
    this.clientFactory =
      clientFactory ||
      ((tenant) => {
        if (tenantUsesCloudApi(tenant)) {
          return new WhatsAppClient({
            phoneNumberId: tenant.meta_phone_number_id || null,
            accessToken: tenant.meta_access_token || null
          });
        }
        return new BaileysWhatsAppClient({
          db: this.db,
          sessionId: tenant.id,
          pairingPhoneNumber: tenant.pairing_phone || (tenant.id === 'default' ? null : ''),
          handoverPhone: tenant.handover_phone || null
        });
      });
    this.onIncomingMessage = null;
    this.onOwnerMessage = null;

    if (defaultClient) {
      this.clients.set('default', defaultClient);
    }
  }

  setHandlers({ onIncomingMessage, onOwnerMessage = null } = {}) {
    this.onIncomingMessage = onIncomingMessage;
    this.onOwnerMessage = onOwnerMessage;
  }

  getClient(tenantId = 'default') {
    const tid = tenantId || 'default';
    return this.clients.get(tid) || (tid === 'default' ? this.defaultClient : null);
  }

  setClient(tenantId, client) {
    this.clients.set(tenantId || 'default', client);
  }

  isConfigured(tenantId = 'default') {
    const client = this.getClient(tenantId);
    return Boolean(client && typeof client.isConfigured === 'function' && client.isConfigured());
  }

  getConnectionStatus(tenantId = 'default') {
    const tid = tenantId || 'default';
    const client = this.getClient(tid);
    if (!client) {
      return {
        provider: 'baileys',
        sessionId: tid,
        tenantId: tid,
        connected: false,
        connectedPhone: null,
        state: 'disconnected',
        authStorage: this.db?.mode === 'postgres' ? 'postgres' : 'filesystem',
        pairingCode: null,
        pairingPhone: null,
        pairingCodeAt: null,
        pairingCodeExpiresAt: null,
        pairingCodeTtlMs: getEnv().pairingCodeTtlMs,
        pairingCodeRemainingMs: 0,
        hasQr: false
      };
    }
    if (typeof client.getConnectionStatus === 'function') {
      return { tenantId: tid, ...client.getConnectionStatus() };
    }
    return {
      provider: 'cloud_api',
      tenantId: tid,
      connected: Boolean(client.isConfigured?.()),
      state: client.isConfigured?.() ? 'open' : 'disconnected'
    };
  }

  getAllStatuses() {
    const out = {};
    for (const tid of this.clients.keys()) {
      out[tid] = this.getConnectionStatus(tid);
    }
    return out;
  }

  async ensureClient(tenantOrId) {
    const tenant =
      typeof tenantOrId === 'string'
        ? (await this.db.getTenantById(tenantOrId)) || { id: tenantOrId }
        : tenantOrId;
    const tid = tenant?.id || 'default';

    let client = this.clients.get(tid);
    if (!client) {
      client = this.clientFactory(tenant);
      this.clients.set(tid, client);
    }
    return client;
  }

  async refreshTenantClient(tenantOrId) {
    const tenant =
      typeof tenantOrId === 'string' ? await this.db.getTenantById(tenantOrId) : tenantOrId;
    if (!tenant) return null;
    if (this.hasCustomFactory && this.clients.has(tenant.id)) {
      return this.clients.get(tenant.id);
    }
    const existing = this.clients.get(tenant.id);
    if (existing && typeof existing.stop === 'function' && tenantUsesCloudApi(tenant)) {
      try {
        await existing.stop();
      } catch (err) {
        logger.warn({ tenantId: tenant.id, err: err.message }, 'Error stopping Baileys client on provider switch');
      }
    }
    if (tenantUsesCloudApi(tenant)) {
      const nextClient = new WhatsAppClient({
        phoneNumberId: tenant.meta_phone_number_id || null,
        accessToken: tenant.meta_access_token || null
      });
      this.clients.set(tenant.id, nextClient);
      return nextClient;
    }
    return this.startTenant(tenant);
  }

  async startTenant(tenantOrId) {
    const tenant =
      typeof tenantOrId === 'string' ? await this.db.getTenantById(tenantOrId) : tenantOrId;
    if (!tenant || tenant.is_active === false) return null;

    const client = await this.ensureClient(tenant);
    if (tenantUsesCloudApi(tenant) || !this.autoStartSockets || typeof client.start !== 'function') {
      return client;
    }

    if (client.connectionState === 'disconnected' || !client.sock) {
      try {
        await client.start(
          async (incoming) => {
            if (typeof this.onIncomingMessage === 'function') {
              await this.onIncomingMessage({ ...incoming, tenantId: tenant.id });
            }
          },
          {
            onOwnerMessage: async (ownerMsg) => {
              if (typeof this.onOwnerMessage === 'function') {
                await this.onOwnerMessage({ ...ownerMsg, tenantId: tenant.id });
              }
            }
          }
        );
      } catch (err) {
        logger.error({ tenantId: tenant.id, err: err.message }, 'Failed to start tenant Baileys socket');
      }
    }
    return client;
  }

  async startAll() {
    const onlyRaw = String(process.env.BAILEYS_ONLY_TENANTS || '').trim();
    const onlySet = onlyRaw
      ? new Set(onlyRaw.split(',').map((s) => s.trim()).filter(Boolean))
      : null;

    const tenants = await this.db.listTenants({ activeOnly: true });
    for (const tenant of tenants) {
      if (onlySet && !onlySet.has(tenant.id)) continue;
      await this.startTenant(tenant);
    }
  }

  async requestNewPairingCode(tenantId, phoneNumber) {
    const tid = tenantId || 'default';
    const tenant = await this.db.getTenantById(tid);
    if (!tenant) {
      throw new Error(`Client bot "${tid}" not found`);
    }

    const client = await this.ensureClient(tenant);
    if (typeof client.requestNewPairingCode !== 'function') {
      throw new Error('Pairing codes are only used in Baileys mode');
    }

    // Bind handlers in case this client was newly instantiated
    client.onIncomingMessage = async (incoming) => {
      if (typeof this.onIncomingMessage === 'function') {
        await this.onIncomingMessage({ ...incoming, tenantId: tid });
      }
    };
    client.onOwnerMessage = async (ownerMsg) => {
      if (typeof this.onOwnerMessage === 'function') {
        await this.onOwnerMessage({ ...ownerMsg, tenantId: tid });
      }
    };

    const code = await client.requestNewPairingCode(phoneNumber || tenant.pairing_phone);
    if (phoneNumber) {
      await this.db.updateTenant(tid, { pairing_phone: phoneNumber });
    }
    return code;
  }

  async resetSession(tenantId, { reconnect = true, autoPair = false } = {}) {
    const tid = tenantId || 'default';
    const client = await this.ensureClient(tid);
    if (typeof client.resetSession !== 'function') {
      throw new Error('Session reset is only used in Baileys mode');
    }
    await client.resetSession({ reconnect, autoPair });
    return this.getConnectionStatus(tid);
  }

  async stopTenant(tenantId, { clearAuth = false } = {}) {
    const tid = tenantId || 'default';
    const client = this.clients.get(tid);
    if (!client) return;
    try {
      if (clearAuth && typeof client.resetSession === 'function') {
        await client.resetSession({ reconnect: false, autoPair: false });
      } else if (typeof client.stop === 'function') {
        await client.stop();
      }
    } catch (err) {
      logger.warn({ tenantId: tid, err: err.message }, 'Error stopping tenant Baileys client');
    }
    this.clients.delete(tid);
  }

  async stopAll() {
    const ids = Array.from(this.clients.keys());
    for (const tid of ids) {
      await this.stopTenant(tid, { clearAuth: false });
    }
  }
}

module.exports = { BaileysSessionManager };
