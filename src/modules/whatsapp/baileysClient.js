const fs = require('fs');
const path = require('path');
const axios = require('axios');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const { getEnv } = require('../../config/env');
const { normalizePhone, cleanText, sanitizeImageUrl } = require('../../utils/sanitize');
const { logger } = require('../../utils/logger');
const { usePostgresAuthState } = require('./pgAuthState');

function unwrapBaileysMessage(message) {
  let inner = message;
  for (let depth = 0; depth < 5 && inner && typeof inner === 'object'; depth += 1) {
    if (inner.ephemeralMessage?.message) {
      inner = inner.ephemeralMessage.message;
    } else if (inner.viewOnceMessage?.message) {
      inner = inner.viewOnceMessage.message;
    } else if (inner.viewOnceMessageV2?.message) {
      inner = inner.viewOnceMessageV2.message;
    } else if (inner.viewOnceMessageV2Extension?.message) {
      inner = inner.viewOnceMessageV2Extension.message;
    } else if (inner.editedMessage?.message) {
      inner = inner.editedMessage.message;
    } else {
      break;
    }
  }
  return inner;
}

/**
 * Normalizes a Baileys incoming message object into the same structure used by MessageProcessor.
 * Returns null for group chats, status broadcasts, newsletters, or outbound self messages.
 */
function parseBaileysMessage(msg) {
  if (!msg || !msg.key || !msg.message) return null;
  if (msg.key.fromMe) return null;

  const remoteJid = String(msg.key.remoteJid || '');
  if (
    !remoteJid ||
    remoteJid === 'status@broadcast' ||
    remoteJid.endsWith('@g.us') ||
    remoteJid.endsWith('@newsletter')
  ) {
    return null;
  }

  // Prefer remoteJidAlt (phone JID) when Baileys provides LID addressing
  const phoneJid =
    remoteJid.endsWith('@lid') && msg.key.remoteJidAlt ? String(msg.key.remoteJidAlt) : remoteJid;
  const from = normalizePhone(phoneJid.split('@')[0]);
  if (!from) return null;

  const inner = unwrapBaileysMessage(msg.message);
  if (!inner || typeof inner !== 'object') return null;

  const contextInfo =
    inner.extendedTextMessage?.contextInfo ||
    inner.imageMessage?.contextInfo ||
    inner.documentMessage?.contextInfo ||
    inner.audioMessage?.contextInfo ||
    inner.videoMessage?.contextInfo ||
    null;
  const isStatusReply = String(contextInfo?.remoteJid || '') === 'status@broadcast';

  const base = {
    waMessageId: msg.key.id || null,
    from,
    waId: from,
    replyJid: remoteJid,
    senderName: cleanText(msg.pushName || '', 120),
    timestamp: msg.messageTimestamp ? String(msg.messageTimestamp) : null,
    type: 'unknown',
    text: '',
    isStatusReply,
    interactiveId: null,
    media: null,
    sharedContacts: null,
    raw: msg
  };

  if (inner.conversation) {
    base.type = 'text';
    base.text = cleanText(inner.conversation, 4000);
  } else if (inner.extendedTextMessage?.text) {
    base.type = 'text';
    base.text = cleanText(inner.extendedTextMessage.text, 4000);
  } else if (inner.buttonsResponseMessage) {
    base.type = 'interactive';
    base.interactiveId = cleanText(inner.buttonsResponseMessage.selectedButtonId || '', 120);
    base.text = cleanText(
      inner.buttonsResponseMessage.selectedDisplayText || base.interactiveId,
      500
    );
  } else if (inner.listResponseMessage) {
    base.type = 'interactive';
    base.interactiveId = cleanText(
      inner.listResponseMessage.singleSelectReply?.selectedRowId || '',
      120
    );
    base.text = cleanText(inner.listResponseMessage.title || base.interactiveId, 500);
  } else if (inner.imageMessage) {
    base.type = 'image';
    base.text = cleanText(inner.imageMessage.caption || '', 2000);
    base.media = {
      kind: 'image',
      id: msg.key.id || null,
      mimeType: inner.imageMessage.mimetype || 'image/jpeg',
      caption: base.text,
      rawMessage: msg
    };
  } else if (inner.documentMessage || inner.documentWithCaptionMessage?.message?.documentMessage) {
    const doc =
      inner.documentMessage || inner.documentWithCaptionMessage.message.documentMessage;
    base.type = 'document';
    base.text = cleanText(doc.caption || '', 2000);
    base.media = {
      kind: 'document',
      id: msg.key.id || null,
      mimeType: doc.mimetype || 'application/octet-stream',
      filename: cleanText(doc.fileName || 'document', 240),
      caption: base.text,
      rawMessage: msg
    };
  } else if (inner.audioMessage) {
    base.type = 'audio';
    base.media = {
      kind: 'audio',
      id: msg.key.id || null,
      mimeType: inner.audioMessage.mimetype || 'audio/ogg',
      voice: Boolean(inner.audioMessage.ptt),
      rawMessage: msg
    };
  } else if (inner.contactMessage) {
    base.type = 'contacts';
    base.text = cleanText(inner.contactMessage.displayName || 'Shared contact', 500);
  } else if (inner.contactsArrayMessage) {
    base.type = 'contacts';
    const names = (inner.contactsArrayMessage.contacts || [])
      .map((c) => c.displayName)
      .filter(Boolean);
    base.text = cleanText(names.join('; ') || 'Shared contacts', 500);
  } else {
    return null;
  }

  return base;
}

/**
 * Parses a manual outbound message sent by the WhatsApp account owner (Eric) from their own phone/WhatsApp Web.
 * Used to record owner replies in the conversation history so the bot can detect when a discussion is settled.
 * Returns null for inbound messages, groups, status broadcasts, newsletters, or empty/unsupported payloads.
 */
function parseBaileysOwnerMessage(msg) {
  if (!msg || !msg.key || !msg.message) return null;
  if (!msg.key.fromMe) return null;

  const remoteJid = String(msg.key.remoteJid || '');
  if (
    !remoteJid ||
    remoteJid === 'status@broadcast' ||
    remoteJid.endsWith('@g.us') ||
    remoteJid.endsWith('@newsletter')
  ) {
    return null;
  }

  const phoneJid =
    remoteJid.endsWith('@lid') && msg.key.remoteJidAlt ? String(msg.key.remoteJidAlt) : remoteJid;
  const to = normalizePhone(phoneJid.split('@')[0]);
  if (!to) return null;

  let inner = msg.message;
  if (inner.ephemeralMessage?.message) {
    inner = inner.ephemeralMessage.message;
  }

  let text = '';
  let type = 'text';
  if (inner.conversation) {
    text = cleanText(inner.conversation, 4000);
  } else if (inner.extendedTextMessage?.text) {
    text = cleanText(inner.extendedTextMessage.text, 4000);
  } else if (inner.imageMessage) {
    type = 'image';
    text = cleanText(inner.imageMessage.caption || '[Owner sent an image]', 2000);
  } else if (inner.documentMessage || inner.documentWithCaptionMessage?.message?.documentMessage) {
    const doc = inner.documentMessage || inner.documentWithCaptionMessage.message.documentMessage;
    type = 'document';
    text = cleanText(doc.caption || `[Owner sent document "${doc.fileName || 'document'}"]`, 2000);
  } else if (inner.audioMessage) {
    type = 'audio';
    text = '[Owner sent a voice/audio message]';
  } else {
    return null;
  }

  if (!text) return null;

  return {
    waMessageId: msg.key.id || null,
    to,
    waId: to,
    remoteJid,
    timestamp: msg.messageTimestamp ? String(msg.messageTimestamp) : null,
    type,
    text,
    raw: msg
  };
}

const DEFAULT_PAIRING_CODE_TTL_MS = 5 * 60 * 1000;

/**
 * Baileys-backed WhatsApp client with PostgreSQL session persistence (for 24/7 cloud hosting)
 * and browser-accessible pairing status / pairing-code generation via Admin Portal.
 */
class BaileysWhatsAppClient {
  constructor({
    db = null,
    sessionId = 'default',
    authDir = null,
    pairingPhoneNumber = null,
    handoverPhone = null,
    pairingCodeTtlMs = null
  } = {}) {
    const env = getEnv();
    this.db = db;
    this.sessionId = sessionId || 'default';
    const baseAuthDir = path.resolve(process.cwd(), authDir || env.baileysAuthDir || '.auth');
    this.authDir = this.sessionId === 'default' ? baseAuthDir : path.join(baseAuthDir, this.sessionId);
    const defaultPairing = this.sessionId === 'default' ? env.pairingPhoneNumber || '' : '';
    this.pairingPhoneNumber = normalizePhone(
      pairingPhoneNumber !== null && pairingPhoneNumber !== undefined ? pairingPhoneNumber : defaultPairing
    );
    const rawTtl =
      pairingCodeTtlMs !== null && pairingCodeTtlMs !== undefined
        ? Number(pairingCodeTtlMs)
        : env.pairingCodeTtlMs;
    this.pairingCodeTtlMs =
      Number.isFinite(rawTtl) && rawTtl > 0 ? rawTtl : DEFAULT_PAIRING_CODE_TTL_MS;
    this.handoverPhone = normalizePhone(handoverPhone || '');
    this.sock = null;
    this.connected = false;
    this.connectionState = 'disconnected';
    this.authStorageType = db?.mode === 'postgres' ? 'postgres' : 'filesystem';
    this.lastPairingCode = null;
    this.lastPairingPhone = null;
    this.lastPairingCodeAt = null;
    this.lastPairingCodeExpiresAt = null;
    this.pairingExpiryTimer = null;
    this.lastQr = null;
    this.stopping = false;
    this.reconnectTimer = null;
    this.pairingRequested = false;
    this.jidByPhone = new Map();
    this.botSentMessageIds = new Map();
    this.recentBotOutbounds = [];
    this.baileys = null;
    this.onIncomingMessage = null;
    this.onOwnerMessage = null;
    this.clearAuthFn = null;
  }

  isConfigured() {
    return Boolean(this.sock && this.connected);
  }

  /**
   * Waits briefly for an active reconnect/handshake to finish so replies aren't dropped
   * during a 2-4 second WhatsApp Web reconnect hiccup.
   */
  async waitUntilReady(timeoutMs = 8000) {
    if (this.isConfigured()) return true;
    if (this.stopping || this.connectionState === 'logged_out' || this.connectionState === 'disconnected') {
      return false;
    }
    const deadline = Date.now() + Math.max(500, timeoutMs);
    while (Date.now() < deadline) {
      if (this.isConfigured()) return true;
      if (this.stopping || this.connectionState === 'logged_out') return false;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return this.isConfigured();
  }

  getConnectedPhone() {
    const rawId = this.sock?.user?.id || '';
    return normalizePhone(rawId.split(':')[0].split('@')[0]) || null;
  }

  clearPairingCodeState() {
    if (this.pairingExpiryTimer) {
      clearTimeout(this.pairingExpiryTimer);
      this.pairingExpiryTimer = null;
    }
    this.lastPairingCode = null;
    this.lastPairingCodeAt = null;
    this.lastPairingCodeExpiresAt = null;
  }

  pruneExpiredPairingCode() {
    if (!this.lastPairingCode || !this.lastPairingCodeExpiresAt) return;
    const expiresMs = Date.parse(this.lastPairingCodeExpiresAt);
    if (!Number.isFinite(expiresMs) || Date.now() >= expiresMs) {
      this.clearPairingCodeState();
    }
  }

  getConnectionStatus() {
    this.pruneExpiredPairingCode();
    const activeCode = this.connected ? null : this.lastPairingCode;
    const expiresAt = activeCode ? this.lastPairingCodeExpiresAt : null;
    const remainingMs =
      activeCode && expiresAt ? Math.max(0, Date.parse(expiresAt) - Date.now()) : 0;

    return {
      provider: 'baileys',
      sessionId: this.sessionId,
      tenantId: this.sessionId,
      connected: this.connected,
      connectedPhone: this.connected ? this.getConnectedPhone() : null,
      state: this.connectionState,
      authStorage: this.authStorageType,
      pairingCode: activeCode,
      pairingPhone: this.lastPairingPhone || this.pairingPhoneNumber || null,
      pairingCodeAt: activeCode ? this.lastPairingCodeAt : null,
      pairingCodeExpiresAt: expiresAt,
      pairingCodeTtlMs: this.pairingCodeTtlMs,
      pairingCodeRemainingMs: remainingMs,
      hasQr: Boolean(!this.connected && this.lastQr)
    };
  }

  resolveJid(toPhone) {
    const clean = normalizePhone(toPhone);
    if (this.jidByPhone.has(clean)) {
      return this.jidByPhone.get(clean);
    }
    return `${clean}@s.whatsapp.net`;
  }

  async start(onIncomingMessage, { onOwnerMessage = null } = {}) {
    this.onIncomingMessage = onIncomingMessage;
    this.onOwnerMessage = onOwnerMessage;
    this.stopping = false;
    this.baileys = await import('@whiskeysockets/baileys');
    await this.connectSocket();
  }

  pruneBotSentTracking() {
    const cutoff = Date.now() - 5 * 60 * 1000;
    for (const [id, ts] of this.botSentMessageIds.entries()) {
      if (ts < cutoff) this.botSentMessageIds.delete(id);
    }
    const recentCutoff = Date.now() - 15 * 1000;
    this.recentBotOutbounds = this.recentBotOutbounds.filter((item) => item.ts >= recentCutoff);
  }

  isBotSentMessage(rawMsg, parsedText = '') {
    this.pruneBotSentTracking();
    const id = rawMsg?.key?.id;
    if (id && this.botSentMessageIds.has(id)) {
      return true;
    }
    const remoteJid = String(rawMsg?.key?.remoteJid || '');
    const cleanBody = cleanText(parsedText, 4096);
    if (!cleanBody) return false;
    return this.recentBotOutbounds.some(
      (item) => item.jid === remoteJid && item.text === cleanBody
    );
  }

  isSelfChat(remoteJid, normalizedTarget) {
    const env = getEnv();
    const fallbackSelf = this.sessionId === 'default' ? env.developerWhatsappNumber : this.handoverPhone;
    const selfPhone = normalizePhone(
      (this.sock?.user?.id || '').split(':')[0].split('@')[0] ||
        this.pairingPhoneNumber ||
        fallbackSelf
    );
    const selfLid = normalizePhone((this.sock?.user?.lid || '').split(':')[0].split('@')[0]);
    const targetNum = normalizePhone(normalizedTarget || String(remoteJid || '').split('@')[0]);
    if (!targetNum) return false;
    return Boolean((selfPhone && targetNum === selfPhone) || (selfLid && targetNum === selfLid));
  }

  async loadAuthState() {
    if (this.db?.mode === 'postgres' && this.db.pool) {
      this.authStorageType = 'postgres';
      const pgAuth = await usePostgresAuthState(this.db.pool, this.baileys, this.sessionId);
      this.clearAuthFn = pgAuth.clearAll;
      return { state: pgAuth.state, saveCreds: pgAuth.saveCreds };
    }

    this.authStorageType = 'filesystem';
    if (!fs.existsSync(this.authDir)) {
      fs.mkdirSync(this.authDir, { recursive: true });
    }
    this.clearAuthFn = async () => {
      if (fs.existsSync(this.authDir)) {
        fs.rmSync(this.authDir, { recursive: true, force: true });
      }
    };
    return this.baileys.useMultiFileAuthState(this.authDir);
  }

  async connectSocket() {
    const {
      makeWASocket: namedMakeWASocket,
      default: defaultMakeWASocket,
      DisconnectReason,
      fetchLatestBaileysVersion,
      Browsers
    } = this.baileys;
    const makeWASocket = namedMakeWASocket || defaultMakeWASocket;

    this.connectionState = 'connecting';
    const { state, saveCreds } = await this.loadAuthState();

    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      version = undefined;
    }

    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      qrTimeout: this.pairingCodeTtlMs
    });

    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);

    // Optional automatic Pairing Code when PAIRING_PHONE_NUMBER is set and not yet registered
    if (this.pairingPhoneNumber && !state.creds.registered && !this.pairingRequested) {
      this.pairingRequested = true;
      setTimeout(async () => {
        try {
          await this.requestPairingCodeOnSocket(sock, this.pairingPhoneNumber);
        } catch (err) {
          logger.error({ err: err.message }, 'Failed to request WhatsApp pairing code');
          this.pairingRequested = false;
        }
      }, 2500);
    }

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.lastQr = qr;
        if (!this.pairingPhoneNumber) {
          console.log('\nScan this QR code in WhatsApp -> Linked Devices -> Link a Device:');
          qrcode.generate(qr, { small: true });
        }
      }

      if (connection === 'open') {
        this.connected = true;
        this.connectionState = 'open';
        this.pairingRequested = false;
        this.clearPairingCodeState();
        this.lastQr = null;
        logger.info(
          { sessionId: this.sessionId, authStorage: this.authStorageType },
          'Connected to WhatsApp via Baileys'
        );
        console.log(`[${this.sessionId}] WhatsApp connected and ready to assist customers!`);
      } else if (connection === 'close') {
        this.connected = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        if (this.stopping) return;

        if (loggedOut) {
          this.connectionState = 'logged_out';
          logger.warn('WhatsApp session logged out; reset session from Admin UI to re-link');
          console.log('WhatsApp session logged out. Reset session from Admin UI or clear auth to link again.');
          return;
        }

        this.connectionState = 'reconnecting';
        logger.warn({ statusCode }, 'WhatsApp disconnected; reconnecting in 4s');
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          this.connectSocket().catch((err) => {
            logger.error({ err: err.message }, 'Baileys reconnect failed');
          });
        }, 4000);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' || !Array.isArray(messages)) return;

      for (const rawMsg of messages) {
        try {
          if (rawMsg?.key?.fromMe) {
            const ownerMsg = parseBaileysOwnerMessage(rawMsg);
            if (
              ownerMsg &&
              !this.isBotSentMessage(rawMsg, ownerMsg.text) &&
              !this.isSelfChat(ownerMsg.remoteJid, ownerMsg.to) &&
              typeof this.onOwnerMessage === 'function'
            ) {
              if (ownerMsg.remoteJid) {
                this.jidByPhone.set(ownerMsg.to, ownerMsg.remoteJid);
              }
              await this.onOwnerMessage({ ...ownerMsg, tenantId: this.sessionId });
            }
            continue;
          }

          const parsed = parseBaileysMessage(rawMsg);
          if (!parsed) continue;

          if (parsed.replyJid) {
            this.jidByPhone.set(parsed.from, parsed.replyJid);
          }

          if (typeof this.onIncomingMessage === 'function') {
            await this.onIncomingMessage({ ...parsed, tenantId: this.sessionId });
          }
        } catch (err) {
          logger.error({ err: err.message }, 'Error handling incoming Baileys message');
        }
      }
    });
  }

  async requestPairingCodeOnSocket(sock, phoneNumber) {
    const clean = normalizePhone(phoneNumber);
    if (!clean || clean.length < 8) {
      throw new Error('Provide a valid WhatsApp phone number with country code (digits only, e.g. 233200572859)');
    }
    const code = await sock.requestPairingCode(clean);
    const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
    const now = Date.now();
    const expiresAt = now + this.pairingCodeTtlMs;
    this.clearPairingCodeState();
    this.lastPairingCode = formatted;
    this.lastPairingPhone = clean;
    this.lastPairingCodeAt = new Date(now).toISOString();
    this.lastPairingCodeExpiresAt = new Date(expiresAt).toISOString();

    this.pairingExpiryTimer = setTimeout(() => {
      if (!this.connected) {
        logger.info(
          { sessionId: this.sessionId, phone: clean, ttlMs: this.pairingCodeTtlMs },
          'WhatsApp pairing code expired'
        );
        this.clearPairingCodeState();
      }
    }, this.pairingCodeTtlMs);
    if (typeof this.pairingExpiryTimer.unref === 'function') {
      this.pairingExpiryTimer.unref();
    }

    const minutesLabel = (this.pairingCodeTtlMs / 60000).toFixed(
      this.pairingCodeTtlMs % 60000 === 0 ? 0 : 1
    );
    console.log('\n==============================================================');
    console.log(`WHATSAPP PAIRING CODE FOR +${clean}: ${formatted}`);
    console.log(`Valid for ${minutesLabel} minute(s) (until ${this.lastPairingCodeExpiresAt})`);
    console.log('WhatsApp -> Linked Devices -> Link a Device -> Link with phone number');
    console.log('==============================================================\n');
    return formatted;
  }

  /**
   * Resets any stale unlinked session and generates a brand-new 8-digit pairing code on demand
   * (callable directly from the Admin Portal in the cloud).
   */
  async requestNewPairingCode(phoneNumber) {
    const clean = normalizePhone(phoneNumber || this.pairingPhoneNumber);
    if (!clean || clean.length < 8) {
      throw new Error('Provide a valid phone number with country code (e.g. 233200572859)');
    }
    if (!this.baileys) {
      this.baileys = await import('@whiskeysockets/baileys');
    }

    this.pairingPhoneNumber = clean;
    this.pairingRequested = true; // prevent duplicate timer
    await this.resetSession({ reconnect: true, autoPair: false });

    // Wait briefly for the new socket handshake before requesting pairing code
    await new Promise((resolve) => setTimeout(resolve, 2500));
    if (!this.sock) {
      throw new Error('WhatsApp socket failed to initialize');
    }
    return this.requestPairingCodeOnSocket(this.sock, clean);
  }

  async resetSession({ reconnect = true, autoPair = false } = {}) {
    clearTimeout(this.reconnectTimer);
    this.stopping = true;
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {}
      this.sock = null;
    }
    this.connected = false;
    this.clearPairingCodeState();
    this.lastQr = null;

    if (typeof this.clearAuthFn === 'function') {
      await this.clearAuthFn();
    } else if (fs.existsSync(this.authDir)) {
      fs.rmSync(this.authDir, { recursive: true, force: true });
    }

    this.stopping = false;
    this.pairingRequested = !autoPair;
    if (reconnect) {
      await this.connectSocket();
    }
  }

  async sendText(toPhone, body) {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp Baileys connection is not open yet');
    }
    const jid = this.resolveJid(toPhone);
    const cleanBody = cleanText(body, 4096);
    this.pruneBotSentTracking();
    this.recentBotOutbounds.push({ jid, text: cleanBody, ts: Date.now() });
    const sent = await this.sock.sendMessage(jid, { text: cleanBody });
    if (sent?.key?.id) {
      this.botSentMessageIds.set(sent.key.id, Date.now());
    }
    return { waMessageId: sent?.key?.id || null, raw: sent };
  }

  async sendImage(toPhone, imageUrl, caption = '', { httpClient = axios } = {}) {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp Baileys connection is not open yet');
    }
    const safeUrl = sanitizeImageUrl(imageUrl);
    if (!safeUrl) {
      throw new Error('Invalid or unsafe image URL (only public https:// URLs are allowed)');
    }

    const res = await httpClient.get(safeUrl, {
      responseType: 'arraybuffer',
      timeout: 12000,
      maxContentLength: 5 * 1024 * 1024,
      maxBodyLength: 5 * 1024 * 1024,
      headers: { Accept: 'image/*' }
    });

    const contentType = String(res.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/')) {
      throw new Error(`URL did not return an image (got ${contentType})`);
    }

    const buffer = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data);
    if (!buffer.length || buffer.length > 5 * 1024 * 1024) {
      throw new Error('Image payload is empty or exceeds the 5MB limit');
    }

    return this.sendImageBuffer(toPhone, buffer, contentType || 'image/jpeg', caption);
  }

  async sendImageBuffer(toPhone, buffer, mimeType = 'image/jpeg', caption = '') {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp Baileys connection is not open yet');
    }
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 5 * 1024 * 1024) {
      throw new Error('Image buffer is empty or exceeds the 5MB limit');
    }

    const jid = this.resolveJid(toPhone);
    const cleanCaption = cleanText(caption, 1024);
    this.pruneBotSentTracking();
    if (cleanCaption) {
      this.recentBotOutbounds.push({ jid, text: cleanCaption, ts: Date.now() });
    }
    const sent = await this.sock.sendMessage(jid, {
      image: buffer,
      caption: cleanCaption || undefined,
      mimetype: mimeType || 'image/jpeg'
    });
    if (sent?.key?.id) {
      this.botSentMessageIds.set(sent.key.id, Date.now());
    }
    return { waMessageId: sent?.key?.id || null, raw: sent };
  }

  async sendInteractiveButtons(toPhone, bodyText, buttons = []) {
    const safeButtons = buttons.slice(0, 3);
    if (safeButtons.length === 0) {
      return this.sendText(toPhone, bodyText);
    }
    const optionsBlock = safeButtons
      .map((b, i) => `${i + 1}. ${cleanText(b.title, 40)}`)
      .join('\n');
    const composed = `${cleanText(bodyText, 3500)}\n\nQuick options (reply with a number or write your message):\n${optionsBlock}`;
    return this.sendText(toPhone, composed);
  }

  async sendInteractiveList(toPhone, { bodyText, sections = [] }) {
    const lines = [cleanText(bodyText, 2500)];
    let idx = 1;
    for (const sec of sections) {
      if (sec.title) lines.push(`\n*${cleanText(sec.title, 60)}*`);
      for (const row of sec.rows || []) {
        const desc = row.description ? ` — ${cleanText(row.description, 100)}` : '';
        lines.push(`${idx}. *${cleanText(row.title, 40)}*${desc}`);
        idx += 1;
      }
    }
    return this.sendText(toPhone, lines.join('\n'));
  }

  async markRead() {}

  async sendTyping(toPhone) {
    if (!this.isConfigured() || typeof this.sock?.sendPresenceUpdate !== 'function') return;
    try {
      const jid = this.resolveJid(toPhone);
      await this.sock.sendPresenceUpdate('composing', jid);
    } catch {}
  }

  async downloadBaileysMediaBuffer(rawMessage) {
    if (!this.baileys?.downloadMediaMessage || !rawMessage) {
      throw new Error('Baileys media download unavailable');
    }
    const buffer = await this.baileys.downloadMediaMessage(
      rawMessage,
      'buffer',
      {},
      {
        logger: pino({ level: 'silent' }),
        reuploadRequest: this.sock?.updateMediaMessage
      }
    );
    return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    this.clearPairingCodeState();
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {}
      this.sock = null;
      this.connected = false;
      this.connectionState = 'disconnected';
    }
  }
}

module.exports = {
  BaileysWhatsAppClient,
  parseBaileysMessage,
  parseBaileysOwnerMessage
};
