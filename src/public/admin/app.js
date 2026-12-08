(() => {
  const state = {
    adminKey: localStorage.getItem('wa_admin_key') || '',
    role: 'master',
    activeTenantId: localStorage.getItem('wa_active_tenant') || 'default',
    activeTenant: null,
    tenants: [],
    globalPaused: false,
    activeConversationId: null,
    activeCustomerId: null,
    activeConvPaused: false,
    knowledgeCount: 0,
    productCount: 0
  };

  const els = {
    unlockScreen: document.getElementById('unlockScreen'),
    unlockForm: document.getElementById('unlockForm'),
    unlockKeyInput: document.getElementById('unlockKeyInput'),
    unlockError: document.getElementById('unlockError'),
    appShell: document.getElementById('appShell'),

    roleSubtitle: document.getElementById('roleSubtitle'),
    botSidebarList: document.getElementById('botSidebarList'),
    addBotBtn: document.getElementById('addBotBtn'),
    switchKeyBtn: document.getElementById('switchKeyBtn'),

    activeBotHeading: document.getElementById('activeBotHeading'),
    activeWaBadge: document.getElementById('activeWaBadge'),
    activeAiBadge: document.getElementById('activeAiBadge'),
    copyClientKeyBtn: document.getElementById('copyClientKeyBtn'),
    globalPauseBtn: document.getElementById('globalPauseBtn'),
    topDeleteBotBtn: document.getElementById('topDeleteBotBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    mainTabsNav: document.getElementById('mainTabsNav'),
    inboxAlertCount: document.getElementById('inboxAlertCount'),
    statusBanner: document.getElementById('statusBanner'),

    // Add New Bot View
    viewAddBot: document.getElementById('view-add-bot'),
    cancelAddBotBtn: document.getElementById('cancelAddBotBtn'),
    createBotForm: document.getElementById('createBotForm'),
    newBotName: document.getElementById('newBotName'),
    newBotOwner: document.getElementById('newBotOwner'),
    newBotPhone: document.getElementById('newBotPhone'),
    newBotBrain: document.getElementById('newBotBrain'),
    createBotSubmitBtn: document.getElementById('createBotSubmitBtn'),

    // Tab 1: Train Bot (One Box)
    trainBotForm: document.getElementById('trainBotForm'),
    brainTextInput: document.getElementById('brainTextInput'),
    trainBotName: document.getElementById('trainBotName'),
    trainBotOwner: document.getElementById('trainBotOwner'),
    trainScreening: document.getElementById('trainScreening'),
    trainDemoTriggerOnly: document.getElementById('trainDemoTriggerOnly'),
    trainSubmitBtn: document.getElementById('trainSubmitBtn'),
    deleteBotBtn: document.getElementById('deleteBotBtn'),
    activeWelcomePreview: document.getElementById('activeWelcomePreview'),
    builtCountsLine: document.getElementById('builtCountsLine'),
    quickAlertsForm: document.getElementById('quickAlertsForm'),
    quickHandoverPhone: document.getElementById('quickHandoverPhone'),
    quickAlertEmail: document.getElementById('quickAlertEmail'),
    mediaCountBadge: document.getElementById('mediaCountBadge'),
    mediaUploadForm: document.getElementById('mediaUploadForm'),
    mediaLabelInput: document.getElementById('mediaLabelInput'),
    mediaFileInput: document.getElementById('mediaFileInput'),
    mediaUploadBtn: document.getElementById('mediaUploadBtn'),
    mediaGrid: document.getElementById('mediaGrid'),

    // Tab 2: Chats & Orders & Leads
    countChats: document.getElementById('countChats'),
    countOrders: document.getElementById('countOrders'),
    countLeads: document.getElementById('countLeads'),
    filterNeedsHuman: document.getElementById('filterNeedsHuman'),
    conversationList: document.getElementById('conversationList'),
    activeConvTitle: document.getElementById('activeConvTitle'),
    activeConvMeta: document.getElementById('activeConvMeta'),
    activeConvSummary: document.getElementById('activeConvSummary'),
    convControls: document.getElementById('convControls'),
    togglePauseBtn: document.getElementById('togglePauseBtn'),
    deleteCustomerBtn: document.getElementById('deleteCustomerBtn'),
    messageThread: document.getElementById('messageThread'),
    manualReplyForm: document.getElementById('manualReplyForm'),
    manualReplyInput: document.getElementById('manualReplyInput'),
    ordersRevenueSummary: document.getElementById('ordersRevenueSummary'),
    orderStatusFilter: document.getElementById('orderStatusFilter'),
    ordersTableBody: document.getElementById('ordersTableBody'),
    leadsTableBody: document.getElementById('leadsTableBody'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),

    // Tab 3: Connect WhatsApp
    waCardTitle: document.getElementById('waCardTitle'),
    waStatusBadge: document.getElementById('waStatusBadge'),
    waPairingDisplay: document.getElementById('waPairingDisplay'),
    waPairingTimer: document.getElementById('waPairingTimer'),
    waPairForm: document.getElementById('waPairForm'),
    waPhoneInput: document.getElementById('waPhoneInput'),
    waResetBtn: document.getElementById('waResetBtn'),
    waDeleteBotBtn: document.getElementById('waDeleteBotBtn'),
    waStorageInfo: document.getElementById('waStorageInfo'),
    metaApiForm: document.getElementById('metaApiForm'),
    metaWebhookUrl: document.getElementById('metaWebhookUrl'),
    copyMetaWebhookBtn: document.getElementById('copyMetaWebhookBtn'),
    profWhatsappProvider: document.getElementById('profWhatsappProvider'),
    profMetaPhoneId: document.getElementById('profMetaPhoneId'),
    profMetaAccessToken: document.getElementById('profMetaAccessToken'),
    profMetaTokenStatus: document.getElementById('profMetaTokenStatus'),

    // Tab 4: Payments (Paystack)
    paymentsForm: document.getElementById('paymentsForm'),
    profCommerceEnabled: document.getElementById('profCommerceEnabled'),
    profPaystackSecret: document.getElementById('profPaystackSecret'),
    profPaystackSecretStatus: document.getElementById('profPaystackSecretStatus'),
    profPaystackPublic: document.getElementById('profPaystackPublic'),
    profCurrency: document.getElementById('profCurrency'),
    profDeliveryFee: document.getElementById('profDeliveryFee'),
    profOrderAlertPhone: document.getElementById('profOrderAlertPhone'),
    profPayLinkEnabled: document.getElementById('profPayLinkEnabled'),
    profMomoDirectEnabled: document.getElementById('profMomoDirectEnabled'),
    paystackWebhookUrl: document.getElementById('paystackWebhookUrl'),
    copyPaystackWebhookBtn: document.getElementById('copyPaystackWebhookBtn'),
    catalogCountBadge: document.getElementById('catalogCountBadge'),
    catalogList: document.getElementById('catalogList'),
    quickProductForm: document.getElementById('quickProductForm'),
    prodName: document.getElementById('prodName'),
    prodPrice: document.getElementById('prodPrice'),
    prodStock: document.getElementById('prodStock'),
    prodImageFile: document.getElementById('prodImageFile')
  };

  let bannerTimer = null;
  let pairingCountdownTimer = null;

  function renderPairingCode(code, expiresAt = null) {
    if (pairingCountdownTimer) {
      clearInterval(pairingCountdownTimer);
      pairingCountdownTimer = null;
    }
    if (!code) {
      els.waPairingDisplay.textContent = '';
      els.waPairingDisplay.classList.add('hidden');
      if (els.waPairingTimer) {
        els.waPairingTimer.textContent = '';
        els.waPairingTimer.classList.add('hidden');
        els.waPairingTimer.classList.remove('expired');
      }
      return;
    }

    els.waPairingDisplay.textContent = code;
    els.waPairingDisplay.classList.remove('hidden');

    if (!els.waPairingTimer || !expiresAt) {
      if (els.waPairingTimer) els.waPairingTimer.classList.add('hidden');
      return;
    }

    const expiryMs = Date.parse(expiresAt);
    if (!Number.isFinite(expiryMs)) {
      els.waPairingTimer.classList.add('hidden');
      return;
    }

    const tick = () => {
      const remainingSec = Math.max(0, Math.ceil((expiryMs - Date.now()) / 1000));
      if (remainingSec <= 0) {
        clearInterval(pairingCountdownTimer);
        pairingCountdownTimer = null;
        els.waPairingDisplay.classList.add('hidden');
        els.waPairingTimer.textContent =
          'Pairing code expired — click "Get 8-Digit Code" to generate a fresh code.';
        els.waPairingTimer.classList.add('expired');
        els.waPairingTimer.classList.remove('hidden');
        return;
      }
      const mins = Math.floor(remainingSec / 60);
      const secs = String(remainingSec % 60).padStart(2, '0');
      els.waPairingTimer.textContent = `Expires in ${mins}:${secs}`;
      els.waPairingTimer.classList.remove('expired', 'hidden');
    };

    tick();
    pairingCountdownTimer = setInterval(tick, 1000);
  }

  function showBanner(msg, isError = false) {
    els.statusBanner.textContent = msg;
    els.statusBanner.classList.remove('hidden', 'error');
    if (isError) els.statusBanner.classList.add('error');
    if (bannerTimer) clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => els.statusBanner.classList.add('hidden'), 6500);
  }

  function showUnlock(errorMsg = '') {
    els.appShell.classList.add('hidden');
    els.unlockScreen.classList.remove('hidden');
    els.unlockKeyInput.value = state.adminKey;
    if (errorMsg) {
      els.unlockError.textContent = errorMsg;
      els.unlockError.classList.remove('hidden');
    } else {
      els.unlockError.classList.add('hidden');
    }
    els.unlockKeyInput.focus();
  }

  function showApp() {
    els.unlockScreen.classList.add('hidden');
    els.appShell.classList.remove('hidden');
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMoney(minor, currency = 'GHS') {
    return `${String(currency || 'GHS').toUpperCase()} ${(Number(minor || 0) / 100).toFixed(2)}`;
  }

  async function prepareImageUpload(file) {
    if (!file) throw new Error('Please choose a JPEG or PNG image file.');
    const nameLower = String(file.name || '').toLowerCase();
    const validType =
      file.type === 'image/jpeg' ||
      file.type === 'image/png' ||
      /\.(jpe?g|png)$/i.test(nameLower);
    if (!validType) {
      throw new Error('Only JPEG (.jpg/.jpeg) and PNG (.png) images are allowed.');
    }

    const readAsDataUrl = (blob) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(blob);
      });

    // Small JPEG/PNG files upload directly without re-encoding
    if (file.size <= 900 * 1024 && (file.type === 'image/jpeg' || file.type === 'image/png')) {
      return readAsDataUrl(file);
    }

    // Resize & compress large phone photos client-side so they stay crisp and under 1.2 MB
    const rawDataUrl = await readAsDataUrl(file);
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 1200;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          const scale = maxSide / Math.max(width, height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const outMime = file.type === 'image/png' && file.size <= 1200 * 1024 ? 'image/png' : 'image/jpeg';
        resolve(canvas.toDataURL(outMime, 0.84));
      };
      img.onerror = () => reject(new Error('Could not decode image. Please select a valid JPEG or PNG file.'));
      img.src = rawDataUrl;
    });
  }

  async function api(path, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(state.adminKey ? { 'X-Admin-Key': state.adminKey } : {}),
      ...(state.role === 'master' && state.activeTenantId
        ? { 'X-Tenant-Id': state.activeTenantId }
        : {}),
      ...(options.headers || {})
    };
    const res = await fetch(`/api/admin${path}`, { ...options, headers });
    if (res.status === 401 || res.status === 403) {
      const err = await res.json().catch(() => ({ error: 'Invalid or missing Admin Access Key' }));
      const e = new Error(err.error || 'Unauthorized');
      e.authError = true;
      throw e;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    return res.json();
  }

  function switchMainTab(tabName) {
    els.viewAddBot.classList.add('hidden');
    els.mainTabsNav.classList.remove('hidden');
    document.querySelectorAll('.main-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.panel').forEach((p) => p.classList.add('hidden'));
    const target = document.getElementById(`tab-${tabName}`);
    if (target) target.classList.remove('hidden');
  }

  function switchSubtab(subName) {
    document.querySelectorAll('.subtab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.subtab === subName);
    });
    ['chats', 'orders', 'leads'].forEach((id) => {
      const el = document.getElementById(`subtab-${id}`);
      if (el) el.classList.toggle('hidden', id !== subName);
    });
  }

  function openAddBotView() {
    document.querySelectorAll('.panel').forEach((p) => p.classList.add('hidden'));
    els.mainTabsNav.classList.add('hidden');
    els.viewAddBot.classList.remove('hidden');
    els.newBotName.focus();
  }

  function clearActiveConversation() {
    state.activeConversationId = null;
    state.activeCustomerId = null;
    els.activeConvTitle.textContent = 'Select a chat';
    els.activeConvMeta.textContent = '';
    els.activeConvSummary.classList.add('hidden');
    els.convControls.style.display = 'none';
    els.manualReplyForm.classList.add('hidden');
    els.messageThread.innerHTML = '';
  }

  async function deleteNumberBot(tenant) {
    if (!tenant || tenant.id === 'default') return;
    const phone = tenant.whatsapp?.connectedPhone || tenant.pairing_phone || '';
    const label = phone ? `${tenant.name} (+${phone})` : tenant.name;
    if (
      !confirm(
        `Delete WhatsApp number "${label}"?\n\nThis will disconnect WhatsApp and permanently remove its bot settings, chats, and orders.`
      )
    ) {
      return;
    }
    try {
      await api(`/tenants/${encodeURIComponent(tenant.id)}`, { method: 'DELETE' });
      if (state.activeTenantId === tenant.id) {
        state.activeTenantId = 'default';
        localStorage.setItem('wa_active_tenant', 'default');
        clearActiveConversation();
        renderPairingCode(null);
      }
      showBanner(`Deleted "${label}".`);
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  }

  function renderBotSidebar() {
    els.botSidebarList.innerHTML = '';
    state.tenants.forEach((t, index) => {
      const wa = t.whatsapp || {};
      const connected = Boolean(wa.connected);
      const displayPhone = wa.connectedPhone || t.pairing_phone || t.handover_phone || 'Not linked yet';
      const canDelete = state.role === 'master' && t.id !== 'default';

      const row = document.createElement('div');
      row.className = 'bot-card-row';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `bot-card ${t.id === state.activeTenantId ? 'active' : ''}`;
      btn.innerHTML = `
        <div class="bot-card-top">
          <span>${index + 1}. ${escapeHtml(t.name)}</span>
          <span class="dot ${connected ? 'on' : 'off'}" title="${connected ? 'Connected' : 'Offline'}"></span>
        </div>
        <div class="bot-card-num">${connected ? '🟢 +' + escapeHtml(displayPhone) : '⚪ ' + escapeHtml(displayPhone)}</div>
      `;
      btn.addEventListener('click', async () => {
        state.activeTenantId = t.id;
        localStorage.setItem('wa_active_tenant', t.id);
        els.waPhoneInput.value = '';
        clearActiveConversation();
        switchMainTab('train');
        await refreshAll();
      });
      row.appendChild(btn);

      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'bot-card-del';
        delBtn.title = `Delete ${t.name}`;
        delBtn.setAttribute('aria-label', `Delete ${t.name}`);
        delBtn.textContent = '🗑';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteNumberBot(t);
        });
        row.appendChild(delBtn);
      }

      els.botSidebarList.appendChild(row);
    });
  }

  function buildInitialBrainDraft(tenant, knowledgeItems = []) {
    if (tenant?.brain_text && tenant.brain_text.trim()) {
      return tenant.brain_text;
    }
    const parts = [];
    if (tenant?.welcome_message) {
      parts.push(`Welcome message: ${tenant.welcome_message}`);
    }
    for (const item of knowledgeItems) {
      if (item.is_active === false) continue;
      parts.push(`${item.title}:\n${item.content}`);
    }
    if (parts.length === 0 && tenant?.bot_role) {
      parts.push(`${tenant.name} — ${tenant.bot_role}`);
    }
    return parts.join('\n\n');
  }

  function updateBuiltSummary() {
    const t = state.activeTenant;
    if (!t) return;
    els.activeWelcomePreview.textContent =
      t.welcome_message || 'Automatic default greeting (type "Welcome message: ..." in the box above to set your own).';
    const screeningLabel = t.demo_trigger_only
      ? 'Demo-Only Trigger: ON (silent until "demo")'
      : t.purpose_screening_enabled
        ? 'Screening: ON'
        : 'Screening: OFF';
    els.builtCountsLine.textContent = `Currently active: ${state.knowledgeCount} knowledge item(s) • ${state.productCount} priced item(s) • ${screeningLabel} • Bot ID: ${t.id}`;
  }

  async function loadSession() {
    const me = await api('/me');
    state.role = me.role || 'master';
    state.tenants = me.tenants || [];

    if (state.role === 'tenant') {
      state.activeTenantId = me.tenantId;
      els.addBotBtn.classList.add('hidden');
      els.copyClientKeyBtn.classList.add('hidden');
      els.roleSubtitle.textContent = 'Client Bot Studio';
    } else {
      const validIds = state.tenants.map((t) => t.id);
      if (!validIds.includes(state.activeTenantId)) {
        state.activeTenantId = validIds[0] || 'default';
      }
      localStorage.setItem('wa_active_tenant', state.activeTenantId);
      els.addBotBtn.classList.remove('hidden');
      els.copyClientKeyBtn.classList.remove('hidden');
      els.roleSubtitle.textContent = `${state.tenants.length} number${state.tenants.length === 1 ? '' : 's'} — click any to edit`;
    }

    renderBotSidebar();
  }

  async function loadOverviewAndBrain() {
    const [overview, kbData] = await Promise.all([api('/overview'), api('/knowledge')]);
    const tenant = overview.tenant || {};
    const kbItems = kbData.items || [];
    state.activeTenant = tenant;
    state.knowledgeCount = kbItems.length;

    els.activeBotHeading.textContent = tenant.name || state.activeTenantId;
    els.trainBotName.value = tenant.name || '';
    els.trainBotOwner.value = tenant.owner_name || '';
    els.trainScreening.checked = Boolean(tenant.purpose_screening_enabled);
    if (els.trainDemoTriggerOnly) {
      els.trainDemoTriggerOnly.checked = Boolean(tenant.demo_trigger_only);
    }
    els.brainTextInput.value = buildInitialBrainDraft(tenant, kbItems);

    els.quickHandoverPhone.value = tenant.handover_phone || '';
    els.quickAlertEmail.value = tenant.notification_email || '';

    const canDeleteActive = state.role === 'master' && tenant.id !== 'default';
    els.deleteBotBtn.classList.toggle('hidden', !canDeleteActive);
    if (els.topDeleteBotBtn) els.topDeleteBotBtn.classList.toggle('hidden', !canDeleteActive);
    if (els.waDeleteBotBtn) els.waDeleteBotBtn.classList.toggle('hidden', !canDeleteActive);

    // AI Pause status
    state.globalPaused = Boolean(overview.settings?.global_automation_paused);
    els.globalPauseBtn.textContent = state.globalPaused ? '▶ Resume AI' : '⏸ Pause AI';
    els.activeAiBadge.textContent = state.globalPaused ? 'AI Paused' : 'AI Active';
    els.activeAiBadge.className = state.globalPaused ? 'badge paused' : 'badge connected';

    // WhatsApp status
    const wa = overview.whatsappStatus || {};
    const waLabel = wa.connected
      ? `Connected${wa.connectedPhone ? ' +' + wa.connectedPhone : ''}`
      : (wa.state || 'Not Linked');
    els.activeWaBadge.textContent = waLabel;
    els.activeWaBadge.className = `badge ${wa.connected ? 'connected' : 'warn'}`;
    els.waCardTitle.textContent = `📱 Link WhatsApp — ${tenant.name || tenant.id}`;
    els.waStatusBadge.textContent = waLabel;
    els.waStatusBadge.className = `badge ${wa.connected ? 'connected' : 'warn'}`;
    els.waStorageInfo.textContent = `Mode: ${wa.provider || 'baileys'} • Storage: ${overview.storageMode}`;

    if ((wa.pairingPhone || tenant.pairing_phone) && !els.waPhoneInput.value) {
      els.waPhoneInput.value = wa.pairingPhone || tenant.pairing_phone || '';
    }
    if (wa.pairingCode && !wa.connected) {
      renderPairingCode(wa.pairingCode, wa.pairingCodeExpiresAt);
    } else {
      renderPairingCode(null);
    }

    // Meta Cloud API fields (optional collapsed section)
    const origin = window.location.origin;
    els.metaWebhookUrl.textContent = `${origin}/webhook`;
    els.profWhatsappProvider.value = tenant.whatsapp_provider || 'inherit';
    els.profMetaPhoneId.value = tenant.meta_phone_number_id || '';
    els.profMetaAccessToken.value = '';
    els.profMetaTokenStatus.textContent = tenant.has_meta_access_token ? '(saved)' : '';

    // Paystack Payment fields
    els.profCommerceEnabled.checked = Boolean(tenant.commerce_enabled);
    els.profPaystackSecret.value = '';
    els.profPaystackSecretStatus.textContent = tenant.has_paystack_secret_key ? '(saved)' : '';
    els.profPaystackPublic.value = tenant.paystack_public_key || '';
    els.profCurrency.value = tenant.currency || 'GHS';
    els.profDeliveryFee.value = (Number(tenant.delivery_fee_minor || 0) / 100).toFixed(2);
    els.profOrderAlertPhone.value = tenant.order_alert_phone || '';
    els.profPayLinkEnabled.checked = tenant.payment_link_enabled !== false;
    els.profMomoDirectEnabled.checked = tenant.momo_direct_enabled !== false;
    els.paystackWebhookUrl.textContent = `${origin}/webhooks/paystack/${tenant.id}`;

    // Counts
    const stats = overview.stats || {};
    els.countChats.textContent = String(stats.totalConversations ?? 0);
    els.countOrders.textContent = String(stats.totalOrders ?? 0);
    els.countLeads.textContent = String(stats.totalLeads ?? 0);
    els.ordersRevenueSummary.textContent = `Paid Orders: ${stats.paidOrders ?? 0} • Revenue: ${formatMoney(stats.paidRevenueMinor ?? 0, tenant.currency || 'GHS')}`;

    if ((stats.needsHumanAttention ?? 0) > 0) {
      els.inboxAlertCount.textContent = String(stats.needsHumanAttention);
      els.inboxAlertCount.classList.remove('hidden');
    } else {
      els.inboxAlertCount.classList.add('hidden');
    }

    updateBuiltSummary();
  }

  async function loadConversations() {
    const query = els.filterNeedsHuman.checked ? '?needsHuman=true' : '';
    const data = await api(`/conversations${query}`);
    els.conversationList.innerHTML = '';
    if (!data.conversations.length) {
      els.conversationList.innerHTML = '<p class="muted">No chats yet for this number.</p>';
      return;
    }
    for (const c of data.conversations) {
      const div = document.createElement('div');
      div.className = `list-item ${c.id === state.activeConversationId ? 'selected' : ''}`;
      const badges = [];
      if (c.handover_requested || c.status === 'needs_human') badges.push('<span class="badge warn">Needs Human</span>');
      if (c.automation_paused) badges.push('<span class="badge paused">Paused</span>');
      div.innerHTML = `
        <div class="list-item-head">
          <span>${escapeHtml(c.customer_name || c.phone)}</span>
          <span>${badges.join(' ')}</span>
        </div>
        <p class="muted">${escapeHtml(c.phone)}</p>
        <p class="muted">${escapeHtml((c.last_message_preview || '').slice(0, 85))}</p>
      `;
      div.addEventListener('click', () => openConversation(c.id));
      els.conversationList.appendChild(div);
    }
  }

  async function openConversation(id) {
    state.activeConversationId = id;
    const data = await api(`/conversations/${id}`);
    const c = data.conversation;
    state.activeCustomerId = c.customer_id;
    state.activeConvPaused = Boolean(c.automation_paused);

    els.activeConvTitle.textContent = c.customer_name || c.phone;
    els.activeConvMeta.textContent = [c.phone, c.status].filter(Boolean).join(' • ');
    els.convControls.style.display = 'flex';
    els.togglePauseBtn.textContent = state.activeConvPaused ? 'Resume AI' : 'Pause AI';
    els.manualReplyForm.classList.remove('hidden');

    if (c.summary || data.lead?.summary) {
      els.activeConvSummary.textContent = `Summary: ${data.lead?.summary || c.summary}`;
      els.activeConvSummary.classList.remove('hidden');
    } else {
      els.activeConvSummary.classList.add('hidden');
    }

    els.messageThread.innerHTML = '';
    for (const m of data.messages) {
      const bubble = document.createElement('div');
      const cls = m.sender_type === 'human_admin' ? 'human_admin' : m.direction;
      bubble.className = `bubble ${cls}`;
      const statusNote =
        m.direction === 'outbound' && m.delivery_status && m.delivery_status !== 'sent'
          ? ` • ⚠️ Not sent on WhatsApp (${m.delivery_status})`
          : m.message_type === 'image'
            ? ' • 📷 Photo'
            : '';
      bubble.innerHTML = `
        <div>${escapeHtml(m.content)}</div>
        <span class="bubble-meta">${escapeHtml(m.sender_type)} • ${escapeHtml(new Date(m.created_at).toLocaleString())}${escapeHtml(statusNote)}</span>
      `;
      els.messageThread.appendChild(bubble);
    }
    els.messageThread.scrollTop = els.messageThread.scrollHeight;
    await loadConversations();
  }

  async function loadOrders() {
    const statusFilter = els.orderStatusFilter.value;
    const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
    const data = await api(`/orders${qs}`);
    const orders = data.orders || [];
    els.ordersTableBody.innerHTML = '';
    if (!orders.length) {
      els.ordersTableBody.innerHTML = '<tr><td colspan="5" class="muted">No orders yet for this number.</td></tr>';
      return;
    }
    const statuses = ['draft', 'awaiting_payment', 'paid', 'preparing', 'out_for_delivery', 'completed', 'cancelled'];
    for (const o of orders) {
      const tr = document.createElement('tr');
      const itemsHtml = (o.items || []).map((it) => `${it.quantity}x ${escapeHtml(it.product_name)}`).join('<br />');
      const opts = statuses.map((s) => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s}</option>`).join('');
      const fulfill = o.fulfillment_type === 'pickup' ? 'Pickup' : `Delivery${o.delivery_address ? ': ' + escapeHtml(o.delivery_address) : ''}`;
      tr.innerHTML = `
        <td><strong>${escapeHtml(o.order_number)}</strong><br /><span class="muted">${new Date(o.created_at).toLocaleString()}</span></td>
        <td>${escapeHtml(o.customer_name || 'Customer')}<br /><span class="muted">${escapeHtml(o.customer_phone || '')}</span></td>
        <td>${itemsHtml || '—'}<br /><span class="muted">${fulfill}</span></td>
        <td><strong>${formatMoney(o.total_minor, o.currency)}</strong><br /><span class="badge ${o.payment_status === 'paid' ? 'connected' : ''}">${escapeHtml(o.payment_status)}</span></td>
        <td><select class="order-status-select">${opts}</select></td>
      `;
      tr.querySelector('.order-status-select').addEventListener('change', async (e) => {
        try {
          await api(`/orders/${encodeURIComponent(o.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: e.target.value, notifyCustomer: true })
          });
          showBanner(`Order ${o.order_number} marked "${e.target.value}" — customer notified on WhatsApp.`);
          await Promise.all([loadOrders(), loadOverviewAndBrain()]);
        } catch (err) {
          showBanner(err.message, true);
        }
      });
      els.ordersTableBody.appendChild(tr);
    }
  }

  async function loadLeads() {
    const data = await api('/leads');
    const leads = data.leads || [];
    els.leadsTableBody.innerHTML = '';
    if (!leads.length) {
      els.leadsTableBody.innerHTML = '<tr><td colspan="5" class="muted">No leads yet for this number.</td></tr>';
      return;
    }
    const statuses = ['new', 'discovering', 'qualified', 'handover_requested', 'contacted', 'closed'];
    for (const l of leads) {
      const tr = document.createElement('tr');
      const opts = statuses.map((s) => `<option value="${s}" ${l.status === s ? 'selected' : ''}>${s}</option>`).join('');
      tr.innerHTML = `
        <td><strong>${escapeHtml(l.customer_name || 'Unknown')}</strong><br /><span class="muted">${escapeHtml(l.phone || '')}</span></td>
        <td>${escapeHtml(l.service_category || '-')}</td>
        <td>${escapeHtml(l.summary || l.purpose || l.business_problem || '-')}</td>
        <td>${escapeHtml(l.budget || '-')} / ${escapeHtml(l.timeline || '-')}</td>
        <td><select class="lead-status-select">${opts}</select></td>
      `;
      tr.querySelector('.lead-status-select').addEventListener('change', async (e) => {
        try {
          await api(`/leads/${l.id}`, { method: 'PATCH', body: JSON.stringify({ status: e.target.value }) });
          showBanner('Lead status updated.');
        } catch (err) {
          showBanner(err.message, true);
        }
      });
      els.leadsTableBody.appendChild(tr);
    }
  }

  async function loadMedia() {
    if (!els.mediaGrid) return;
    const data = await api('/media');
    const items = data.media || [];
    if (els.mediaCountBadge) {
      els.mediaCountBadge.textContent = `${items.length} photo${items.length === 1 ? '' : 's'}`;
    }
    els.mediaGrid.innerHTML = '';
    if (!items.length) {
      els.mediaGrid.innerHTML =
        '<p class="muted" style="grid-column:1/-1;">No uploaded photos yet. Upload a JPEG or PNG above so your bot can send real product photos on WhatsApp.</p>';
      return;
    }
    for (const m of items) {
      const tile = document.createElement('div');
      tile.className = 'media-tile';
      const kb = Math.max(1, Math.round((Number(m.size_bytes) || 0) / 1024));
      tile.innerHTML = `
        <img src="${escapeHtml(m.url)}" alt="${escapeHtml(m.label)}" loading="lazy" />
        <div class="media-tile-foot">
          <span class="media-tile-label" title="${escapeHtml(m.label)}">${escapeHtml(m.label)}</span>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.35rem;">
            <span class="muted" style="font-size:0.72rem;">${kb} KB</span>
            <button type="button" class="btn btn-sm btn-danger" data-action="delete">Remove</button>
          </div>
        </div>
      `;
      tile.querySelector('[data-action="delete"]').addEventListener('click', async () => {
        try {
          await api(`/media/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
          showBanner(`Removed photo "${m.label}".`);
          await loadMedia();
        } catch (err) {
          showBanner(err.message, true);
        }
      });
      els.mediaGrid.appendChild(tile);
    }
  }

  async function loadCatalog() {
    const data = await api('/products');
    const items = data.products || [];
    state.productCount = items.length;
    els.catalogCountBadge.textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;
    els.catalogList.innerHTML = '';
    if (!items.length) {
      els.catalogList.innerHTML = '<p class="muted">No priced items yet. List items with prices in your Train Bot box (e.g. "Jollof Rice - GHS 60") or add one below.</p>';
      updateBuiltSummary();
      return;
    }
    for (const p of items) {
      const div = document.createElement('div');
      div.className = 'list-item';
      const stock = p.stock_quantity === null || p.stock_quantity === undefined ? 'Unlimited' : `${p.stock_quantity} left`;
      const thumbHtml =
        p.image_url && String(p.image_url).startsWith('/media/')
          ? `<img class="prod-thumb" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}" />`
          : '';
      const photoBadge = p.image_url ? ' • 📷 Photo attached' : '';
      div.innerHTML = `
        <div class="list-item-head">
          <span>${thumbHtml}${escapeHtml(p.name)} — <strong>${formatMoney(p.price_minor, p.currency)}</strong></span>
          <button type="button" class="btn btn-sm btn-danger" data-action="delete">Remove</button>
        </div>
        <p class="muted">Stock: ${stock}${photoBadge}</p>
      `;
      div.querySelector('[data-action="delete"]').addEventListener('click', async () => {
        try {
          await api(`/products/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
          showBanner(`Removed "${p.name}".`);
          await loadCatalog();
        } catch (err) {
          showBanner(err.message, true);
        }
      });
      els.catalogList.appendChild(div);
    }
    updateBuiltSummary();
  }

  async function refreshAll() {
    try {
      await loadSession();
      showApp();
      await Promise.all([
        loadOverviewAndBrain(),
        loadConversations(),
        loadOrders(),
        loadLeads(),
        loadCatalog(),
        loadMedia()
      ]);
    } catch (err) {
      if (err.authError) {
        showUnlock(state.adminKey ? err.message : '');
      } else {
        showApp();
        showBanner(err.message, true);
      }
    }
  }

  // --- Event Wiring ---

  els.unlockForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    state.adminKey = els.unlockKeyInput.value.trim();
    localStorage.setItem('wa_admin_key', state.adminKey);
    await refreshAll();
  });

  els.switchKeyBtn.addEventListener('click', () => showUnlock(''));

  document.querySelectorAll('.main-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchMainTab(btn.dataset.tab));
  });

  document.querySelectorAll('.subtab').forEach((btn) => {
    btn.addEventListener('click', () => switchSubtab(btn.dataset.subtab));
  });

  els.addBotBtn.addEventListener('click', openAddBotView);
  els.cancelAddBotBtn.addEventListener('click', () => switchMainTab('train'));
  els.refreshBtn.addEventListener('click', refreshAll);
  els.filterNeedsHuman.addEventListener('change', () => loadConversations().catch(() => {}));
  els.orderStatusFilter.addEventListener('change', () => loadOrders().catch(() => {}));

  // ONE-BOX SAVE & AUTO-BUILD!
  els.trainBotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const orig = els.trainSubmitBtn.textContent;
    els.trainSubmitBtn.disabled = true;
    els.trainSubmitBtn.textContent = '✨ Building Your Bot...';
    try {
      const res = await api('/train-bot', {
        method: 'POST',
        body: JSON.stringify({
          brain_text: els.brainTextInput.value.trim(),
          name: els.trainBotName.value.trim(),
          owner_name: els.trainBotOwner.value.trim(),
          purpose_screening_enabled: els.trainScreening.checked,
          demo_trigger_only: Boolean(els.trainDemoTriggerOnly?.checked)
        })
      });
      const s = res.summary || {};
      const prodNote = s.productsExtracted ? ` and ${s.productsExtracted} priced item(s)` : '';
      const providerNote = s.provider ? ` [${s.provider}]` : '';
      const pauseWarn = state.globalPaused
        ? ' ⚠️ AI is currently PAUSED for this number — click "▶ Resume AI" at the top right so it replies on WhatsApp!'
        : '';
      showBanner(
        `✅ Bot trained${providerNote}! Welcome message, ${s.knowledgeItemsUpdated || 0} knowledge item(s)${prodNote} updated.${pauseWarn}`,
        state.globalPaused
      );
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      els.trainSubmitBtn.disabled = false;
      els.trainSubmitBtn.textContent = orig;
    }
  });

  els.quickAlertsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/bot-profile', {
        method: 'PATCH',
        body: JSON.stringify({
          handover_phone: els.quickHandoverPhone.value.trim(),
          notification_email: els.quickAlertEmail.value.trim()
        })
      });
      showBanner('Owner alert contact saved.');
      await loadOverviewAndBrain();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  // Create New Number (One Box!)
  els.createBotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const orig = els.createBotSubmitBtn.textContent;
    els.createBotSubmitBtn.disabled = true;
    els.createBotSubmitBtn.textContent = '✨ Creating & Building Bot...';
    try {
      const res = await api('/tenants', {
        method: 'POST',
        body: JSON.stringify({
          name: els.newBotName.value.trim(),
          owner_name: els.newBotOwner.value.trim() || 'Business Owner',
          pairing_phone: els.newBotPhone.value.trim() || undefined,
          business_brief: els.newBotBrain.value.trim(),
          brain_text: els.newBotBrain.value.trim()
        })
      });
      const created = res.tenant;
      els.createBotForm.reset();
      state.activeTenantId = created.id;
      localStorage.setItem('wa_active_tenant', created.id);
      switchMainTab('connect');
      await refreshAll();
      showBanner(`✅ "${created.name}" created and built automatically! Link its WhatsApp number below.`);
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      els.createBotSubmitBtn.disabled = false;
      els.createBotSubmitBtn.textContent = orig;
    }
  });

  els.deleteBotBtn.addEventListener('click', () => deleteNumberBot(state.activeTenant));
  if (els.topDeleteBotBtn) {
    els.topDeleteBotBtn.addEventListener('click', () => deleteNumberBot(state.activeTenant));
  }
  if (els.waDeleteBotBtn) {
    els.waDeleteBotBtn.addEventListener('click', () => deleteNumberBot(state.activeTenant));
  }

  els.copyClientKeyBtn.addEventListener('click', async () => {
    const key = state.activeTenant?.admin_api_key || '';
    if (!key) return showBanner('No client key available for this bot.', true);
    try {
      await navigator.clipboard.writeText(key);
      showBanner(`Copied Client Access Key for "${state.activeTenant.name}".`);
    } catch {
      showBanner(`Client Key: ${key}`);
    }
  });

  els.globalPauseBtn.addEventListener('click', async () => {
    try {
      await api('/settings/global-pause', {
        method: 'PUT',
        body: JSON.stringify({ paused: !state.globalPaused })
      });
      await loadOverviewAndBrain();
      showBanner(state.globalPaused ? 'Bot AI paused.' : 'Bot AI resumed.');
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.togglePauseBtn.addEventListener('click', async () => {
    if (!state.activeConversationId) return;
    try {
      const action = state.activeConvPaused ? 'resume' : 'pause';
      await api(`/conversations/${state.activeConversationId}/${action}`, { method: 'POST' });
      await openConversation(state.activeConversationId);
      showBanner(`Chat AI ${action}d.`);
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.deleteCustomerBtn.addEventListener('click', async () => {
    if (!state.activeCustomerId) return;
    if (!confirm('Delete this customer and all their messages?')) return;
    try {
      await api(`/customers/${state.activeCustomerId}`, { method: 'DELETE' });
      clearActiveConversation();
      showBanner('Customer data deleted.');
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.manualReplyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = els.manualReplyInput.value.trim();
    if (!text || !state.activeConversationId) return;
    try {
      const res = await api(`/conversations/${state.activeConversationId}/reply`, {
        method: 'POST',
        body: JSON.stringify({ text })
      });
      els.manualReplyInput.value = '';
      await openConversation(state.activeConversationId);
      showBanner(res.warning ? `Saved (${res.warning})` : 'Reply sent on WhatsApp.');
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.exportCsvBtn.addEventListener('click', async () => {
    try {
      const headers = {
        ...(state.adminKey ? { 'X-Admin-Key': state.adminKey } : {}),
        ...(state.role === 'master' && state.activeTenantId ? { 'X-Tenant-Id': state.activeTenantId } : {})
      };
      const res = await fetch('/api/admin/leads.csv', { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `leads-${state.activeTenantId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showBanner(`CSV export failed: ${err.message}`, true);
    }
  });

  // Connect WhatsApp (Baileys Pairing Code)
  els.waPairForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = els.waPhoneInput.value.trim();
    if (!phone) return showBanner('Enter the WhatsApp number with country code first (e.g. 233200572859).', true);
    try {
      showBanner('Getting fresh 8-digit pairing code (~3 seconds)...');
      const res = await api('/whatsapp/pair', {
        method: 'POST',
        body: JSON.stringify({ phone })
      });
      renderPairingCode(res.pairingCode, res.expiresAt || res.whatsapp?.pairingCodeExpiresAt);
      const ttlMin = Math.round(((res.ttlMs || res.whatsapp?.pairingCodeTtlMs || 300000) / 60000) * 10) / 10;
      showBanner(`Pairing code ready: ${res.pairingCode} (valid for ${ttlMin} min)`);
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.waResetBtn.addEventListener('click', async () => {
    if (!confirm('Disconnect and reset the WhatsApp link for this number?')) return;
    try {
      await api('/whatsapp/reset', { method: 'POST' });
      renderPairingCode(null);
      showBanner('WhatsApp link reset. You can request a fresh pairing code now.');
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  // Optional Meta Cloud API save
  els.metaApiForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/bot-profile', {
        method: 'PATCH',
        body: JSON.stringify({
          whatsapp_provider: els.profWhatsappProvider.value,
          meta_phone_number_id: els.profMetaPhoneId.value.trim(),
          meta_access_token: els.profMetaAccessToken.value.trim() || undefined
        })
      });
      showBanner('Meta Cloud API settings saved.');
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  // Paystack Payment Settings save
  els.paymentsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/bot-profile', {
        method: 'PATCH',
        body: JSON.stringify({
          commerce_enabled: els.profCommerceEnabled.checked,
          paystack_secret_key: els.profPaystackSecret.value.trim() || undefined,
          paystack_public_key: els.profPaystackPublic.value.trim(),
          currency: els.profCurrency.value,
          delivery_fee: els.profDeliveryFee.value,
          order_alert_phone: els.profOrderAlertPhone.value.trim(),
          payment_link_enabled: els.profPayLinkEnabled.checked,
          momo_direct_enabled: els.profMomoDirectEnabled.checked
        })
      });
      showBanner('💳 Paystack payment settings saved!');
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  if (els.mediaUploadForm) {
    els.mediaUploadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = els.mediaFileInput?.files?.[0];
      const label = els.mediaLabelInput?.value?.trim() || file?.name?.replace(/\.[^.]+$/, '') || 'Product Photo';
      const orig = els.mediaUploadBtn.textContent;
      els.mediaUploadBtn.disabled = true;
      els.mediaUploadBtn.textContent = 'Uploading...';
      try {
        const dataUrl = await prepareImageUpload(file);
        await api('/media', {
          method: 'POST',
          body: JSON.stringify({ label, dataUrl })
        });
        els.mediaUploadForm.reset();
        showBanner(`📷 Uploaded photo "${label}"! The bot can now send it on WhatsApp.`);
        await loadMedia();
      } catch (err) {
        showBanner(err.message, true);
      } finally {
        els.mediaUploadBtn.disabled = false;
        els.mediaUploadBtn.textContent = orig;
      }
    });
  }

  els.quickProductForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      let uploadedUrl = null;
      const prodFile = els.prodImageFile?.files?.[0];
      if (prodFile) {
        const dataUrl = await prepareImageUpload(prodFile);
        const upRes = await api('/media', {
          method: 'POST',
          body: JSON.stringify({ label: els.prodName.value.trim(), dataUrl })
        });
        uploadedUrl = upRes.media?.url || null;
      }
      await api('/products', {
        method: 'POST',
        body: JSON.stringify({
          name: els.prodName.value.trim(),
          price: els.prodPrice.value,
          stock_quantity: els.prodStock.value === '' ? null : Number(els.prodStock.value),
          image_url: uploadedUrl,
          is_active: true
        })
      });
      els.quickProductForm.reset();
      showBanner(uploadedUrl ? 'Item & photo added.' : 'Item added.');
      await Promise.all([loadCatalog(), loadMedia()]);
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.copyMetaWebhookBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.metaWebhookUrl.textContent || '');
      showBanner('Copied Meta Webhook URL.');
    } catch {
      showBanner(els.metaWebhookUrl.textContent || '');
    }
  });

  els.copyPaystackWebhookBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.paystackWebhookUrl.textContent || '');
      showBanner('Copied Paystack Webhook URL.');
    } catch {
      showBanner(els.paystackWebhookUrl.textContent || '');
    }
  });

  refreshAll();
})();
