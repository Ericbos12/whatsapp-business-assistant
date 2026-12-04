(() => {
  const PAGE_META = {
    conversations: {
      title: 'Conversations',
      subtitle: 'Monitor live WhatsApp chats, reply manually, and pause or resume AI per chat.'
    },
    welcome: {
      title: 'Welcome Message & AI Setup',
      subtitle: 'Customize your bot’s first-time greeting, preview it on WhatsApp, and tune AI instructions.'
    },
    orders: {
      title: 'Orders & Payments',
      subtitle: 'Track paid & pending orders and update delivery statuses with automatic WhatsApp alerts.'
    },
    catalog: {
      title: 'Product Catalog',
      subtitle: 'Add products, prices, and stock quantities so customers can browse and order in WhatsApp.'
    },
    leads: {
      title: 'Leads & Enquiries',
      subtitle: 'Review captured project requirements, update lead statuses, and export to CSV.'
    },
    knowledge: {
      title: 'Knowledge Base',
      subtitle: 'Manage approved services, pricing policies, and FAQs the AI uses to answer customers.'
    },
    whatsapp: {
      title: 'WhatsApp & Paystack Connections',
      subtitle: 'Link WhatsApp (Baileys or Official Meta Cloud API) and configure Paystack payments.'
    },
    clients: {
      title: 'Client Bots',
      subtitle: 'Create, manage, and isolate multiple client WhatsApp bots from one dashboard.'
    }
  };

  const DEFAULT_PRIMARY_WELCOME = `Hello! 👋 Welcome!

Thank you for reaching out.

I'm Eric's AI-powered virtual assistant. Are you messaging for *business purposes* (such as WhatsApp chatbots, websites, custom software, AI, or IT solutions), or is it for *something else*?

If it's for something else, just let me know and Eric will reach out to you shortly.`;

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
    generatedKnowledgeItems: []
  };

  const els = {
    portalTitle: document.getElementById('portalTitle'),
    portalSubtitle: document.getElementById('portalSubtitle'),
    pageHeading: document.getElementById('pageHeading'),
    pageSubheading: document.getElementById('pageSubheading'),
    tenantSwitcherBox: document.getElementById('tenantSwitcherBox'),
    tenantSelect: document.getElementById('tenantSelect'),
    roleBadge: document.getElementById('roleBadge'),
    adminKeyInput: document.getElementById('adminKeyInput'),
    saveKeyBtn: document.getElementById('saveKeyBtn'),
    globalPauseBtn: document.getElementById('globalPauseBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    statusBanner: document.getElementById('statusBanner'),
    sidebarWaBadge: document.getElementById('sidebarWaBadge'),
    sidebarAiBadge: document.getElementById('sidebarAiBadge'),
    navNeedsHumanPill: document.getElementById('navNeedsHumanPill'),
    navOrdersPill: document.getElementById('navOrdersPill'),
    navGroupAgency: document.getElementById('navGroupAgency'),
    navClientCountPill: document.getElementById('navClientCountPill'),
    tabBtnClients: document.getElementById('tabBtnClients'),

    // KPI Stats
    statCustomers: document.getElementById('statCustomers'),
    statConversations: document.getElementById('statConversations'),
    statNeedsHuman: document.getElementById('statNeedsHuman'),
    statOrders: document.getElementById('statOrders'),
    statRevenue: document.getElementById('statRevenue'),
    statLeads: document.getElementById('statLeads'),

    // Conversations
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

    // Welcome & AI Setup
    profileTenantIdBadge: document.getElementById('profileTenantIdBadge'),
    welcomeBehaviorForm: document.getElementById('welcomeBehaviorForm'),
    profWelcome: document.getElementById('profWelcome'),
    loadDefaultWelcomeBtn: document.getElementById('loadDefaultWelcomeBtn'),
    clearWelcomeBtn: document.getElementById('clearWelcomeBtn'),
    profScreening: document.getElementById('profScreening'),
    profName: document.getElementById('profName'),
    profOwner: document.getElementById('profOwner'),
    profRole: document.getElementById('profRole'),
    profInstructions: document.getElementById('profInstructions'),
    profHandoverPhone: document.getElementById('profHandoverPhone'),
    profOrderAlertPhone: document.getElementById('profOrderAlertPhone'),
    profEmail: document.getElementById('profEmail'),
    profWebhook: document.getElementById('profWebhook'),
    welcomeModeBadge: document.getElementById('welcomeModeBadge'),
    waPreviewAvatar: document.getElementById('waPreviewAvatar'),
    waPreviewName: document.getElementById('waPreviewName'),
    waPreviewWelcomeText: document.getElementById('waPreviewWelcomeText'),
    waPreviewButtons: document.getElementById('waPreviewButtons'),

    // Orders & Catalog
    ordersRevenueSummary: document.getElementById('ordersRevenueSummary'),
    orderStatusFilter: document.getElementById('orderStatusFilter'),
    ordersTableBody: document.getElementById('ordersTableBody'),
    catalogCountBadge: document.getElementById('catalogCountBadge'),
    catalogList: document.getElementById('catalogList'),
    productForm: document.getElementById('productForm'),
    prodId: document.getElementById('prodId'),
    prodName: document.getElementById('prodName'),
    prodSku: document.getElementById('prodSku'),
    prodPrice: document.getElementById('prodPrice'),
    prodCategory: document.getElementById('prodCategory'),
    prodStock: document.getElementById('prodStock'),
    prodActive: document.getElementById('prodActive'),
    prodDesc: document.getElementById('prodDesc'),
    prodResetBtn: document.getElementById('prodResetBtn'),

    // Leads & KB
    leadsTableBody: document.getElementById('leadsTableBody'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    knowledgeList: document.getElementById('knowledgeList'),
    kbForm: document.getElementById('kbForm'),
    kbSlug: document.getElementById('kbSlug'),
    kbCategory: document.getElementById('kbCategory'),
    kbTitle: document.getElementById('kbTitle'),
    kbContent: document.getElementById('kbContent'),
    kbActive: document.getElementById('kbActive'),
    kbResetBtn: document.getElementById('kbResetBtn'),

    // WhatsApp & Paystack Connections
    waCardTitle: document.getElementById('waCardTitle'),
    waStatusBadge: document.getElementById('waStatusBadge'),
    waStorageInfo: document.getElementById('waStorageInfo'),
    waPairingDisplay: document.getElementById('waPairingDisplay'),
    waPairForm: document.getElementById('waPairForm'),
    waPhoneInput: document.getElementById('waPhoneInput'),
    waResetBtn: document.getElementById('waResetBtn'),
    connectionsPaymentsForm: document.getElementById('connectionsPaymentsForm'),
    metaWebhookUrl: document.getElementById('metaWebhookUrl'),
    copyMetaWebhookBtn: document.getElementById('copyMetaWebhookBtn'),
    paystackWebhookUrl: document.getElementById('paystackWebhookUrl'),
    copyPaystackWebhookBtn: document.getElementById('copyPaystackWebhookBtn'),
    profWhatsappProvider: document.getElementById('profWhatsappProvider'),
    profMetaPhoneId: document.getElementById('profMetaPhoneId'),
    profMetaWabaId: document.getElementById('profMetaWabaId'),
    profMetaAccessToken: document.getElementById('profMetaAccessToken'),
    profMetaTokenStatus: document.getElementById('profMetaTokenStatus'),
    profCommerceEnabled: document.getElementById('profCommerceEnabled'),
    profCurrency: document.getElementById('profCurrency'),
    profDeliveryFee: document.getElementById('profDeliveryFee'),
    profPaystackSecret: document.getElementById('profPaystackSecret'),
    profPaystackSecretStatus: document.getElementById('profPaystackSecretStatus'),
    profPaystackPublic: document.getElementById('profPaystackPublic'),
    profPayLinkEnabled: document.getElementById('profPayLinkEnabled'),
    profMomoDirectEnabled: document.getElementById('profMomoDirectEnabled'),

    // Client Bots (Master)
    clientCountBadge: document.getElementById('clientCountBadge'),
    newClientKeyBox: document.getElementById('newClientKeyBox'),
    tenantsList: document.getElementById('tenantsList'),
    createTenantForm: document.getElementById('createTenantForm'),
    newTenantName: document.getElementById('newTenantName'),
    newTenantId: document.getElementById('newTenantId'),
    newTenantOwner: document.getElementById('newTenantOwner'),
    newTenantPairingPhone: document.getElementById('newTenantPairingPhone'),
    newTenantBrief: document.getElementById('newTenantBrief'),
    newTenantRole: document.getElementById('newTenantRole'),
    newTenantHandoverPhone: document.getElementById('newTenantHandoverPhone'),
    newTenantWelcome: document.getElementById('newTenantWelcome'),
    newTenantInstructions: document.getElementById('newTenantInstructions'),
    newTenantScreening: document.getElementById('newTenantScreening'),
    generateSetupBtn: document.getElementById('generateSetupBtn'),
    createTenantSubmitBtn: document.getElementById('createTenantSubmitBtn'),
    createTenantResetBtn: document.getElementById('createTenantResetBtn'),
    advancedClientOptions: document.getElementById('advancedClientOptions'),
    generatedKbPreview: document.getElementById('generatedKbPreview')
  };

  els.adminKeyInput.value = state.adminKey;

  let bannerTimer = null;
  function showBanner(msg, isError = false) {
    els.statusBanner.textContent = msg;
    els.statusBanner.classList.remove('hidden', 'error');
    if (isError) els.statusBanner.classList.add('error');
    if (bannerTimer) clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => els.statusBanner.classList.add('hidden'), 6000);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatWhatsappMarkdown(text) {
    return escapeHtml(text).replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>');
  }

  function formatMoney(minor, currency = 'GHS') {
    return `${String(currency || 'GHS').toUpperCase()} ${(Number(minor || 0) / 100).toFixed(2)}`;
  }

  function computeAutomaticWelcome() {
    const id = state.activeTenant?.id || state.activeTenantId || 'default';
    if (id === 'default') return DEFAULT_PRIMARY_WELCOME;
    const name = els.profName.value.trim() || state.activeTenant?.name || 'Our Business';
    const owner = els.profOwner.value.trim() || state.activeTenant?.owner_name || 'our team';
    if (els.profScreening.checked) {
      return `Hello! 👋 Welcome to *${name}*!\n\nI'm ${name}'s AI-powered virtual assistant. Are you messaging for *business purposes*, or is it for *something else*?\n\nIf it's for something else, just let me know and ${owner} will reach out to you shortly.`;
    }
    return `Hello! 👋 Welcome to *${name}*! I'm the AI virtual assistant here to help you with any questions, bookings, or enquiries. How can I assist you today?`;
  }

  function renderWelcomePreview() {
    const custom = els.profWelcome.value.trim();
    const effective = custom || computeAutomaticWelcome();
    const businessName = els.profName.value.trim() || state.activeTenant?.name || 'Your Business Bot';

    els.waPreviewName.textContent = businessName;
    els.waPreviewAvatar.textContent = (businessName[0] || 'B').toUpperCase();
    els.waPreviewWelcomeText.innerHTML = formatWhatsappMarkdown(effective);

    els.welcomeModeBadge.textContent = custom ? 'Custom Greeting' : 'Automatic Default';
    els.welcomeModeBadge.className = custom ? 'badge connected' : 'badge';

    const buttons = [];
    if (els.profScreening.checked) {
      buttons.push('For Business', 'Something Else');
    } else if (els.profCommerceEnabled.checked) {
      buttons.push('Browse Menu', 'Track My Order');
    }
    els.waPreviewButtons.innerHTML = buttons
      .map((label) => `<span class="wa-mock-btn">${escapeHtml(label)}</span>`)
      .join('');
  }

  function switchTab(tabName) {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.panel').forEach((p) => p.classList.add('hidden'));
    const target = document.getElementById(`tab-${tabName}`);
    if (target) target.classList.remove('hidden');

    const meta = PAGE_META[tabName] || PAGE_META.conversations;
    els.pageHeading.textContent = meta.title;
    els.pageSubheading.textContent = meta.subtitle;
    localStorage.setItem('wa_active_tab', tabName);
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
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    return res.json();
  }

  function clearActiveConversationView() {
    state.activeConversationId = null;
    state.activeCustomerId = null;
    els.activeConvTitle.textContent = 'Select a conversation';
    els.activeConvMeta.textContent = '';
    els.activeConvSummary.classList.add('hidden');
    els.convControls.style.display = 'none';
    els.manualReplyForm.classList.add('hidden');
    els.messageThread.innerHTML = '';
  }

  function populateProfileForm(tenant) {
    if (!tenant) return;
    state.activeTenant = tenant;
    els.profileTenantIdBadge.textContent = tenant.id;
    els.profName.value = tenant.name || '';
    els.profOwner.value = tenant.owner_name || '';
    els.profRole.value = tenant.bot_role || '';
    els.profHandoverPhone.value = tenant.handover_phone || '';
    els.profOrderAlertPhone.value = tenant.order_alert_phone || '';
    els.profEmail.value = tenant.notification_email || '';
    els.profWebhook.value = tenant.notification_webhook_url || '';
    els.profWelcome.value = tenant.welcome_message || '';
    els.profInstructions.value = tenant.system_instructions || '';
    els.profScreening.checked = Boolean(tenant.purpose_screening_enabled);

    els.profWhatsappProvider.value = tenant.whatsapp_provider || 'inherit';
    els.profMetaPhoneId.value = tenant.meta_phone_number_id || '';
    els.profMetaWabaId.value = tenant.meta_waba_id || '';
    els.profMetaAccessToken.value = '';
    els.profMetaTokenStatus.textContent = tenant.has_meta_access_token ? '(saved)' : '(not set)';

    els.profCommerceEnabled.checked = Boolean(tenant.commerce_enabled);
    els.profCurrency.value = tenant.currency || 'GHS';
    els.profDeliveryFee.value = ((Number(tenant.delivery_fee_minor || 0)) / 100).toFixed(2);
    els.profPaystackSecret.value = '';
    els.profPaystackSecretStatus.textContent = tenant.has_paystack_secret_key ? '(saved)' : '(not set)';
    els.profPaystackPublic.value = tenant.paystack_public_key || '';
    els.profPayLinkEnabled.checked = tenant.payment_link_enabled !== false;
    els.profMomoDirectEnabled.checked = tenant.momo_direct_enabled !== false;

    const origin = window.location.origin;
    els.metaWebhookUrl.textContent = `${origin}/webhook`;
    els.paystackWebhookUrl.textContent = `${origin}/webhooks/paystack/${tenant.id}`;

    renderWelcomePreview();
  }

  async function loadSession() {
    const me = await api('/me');
    state.role = me.role || 'master';
    state.tenants = me.tenants || [];

    if (state.role === 'tenant') {
      state.activeTenantId = me.tenantId;
      els.tenantSwitcherBox.classList.add('hidden');
      els.navGroupAgency.classList.add('hidden');
      els.portalTitle.textContent = me.activeTenant?.name || 'WhatsApp Assistant';
      els.portalSubtitle.textContent = 'Client Bot Dashboard';
      if (!document.getElementById('tab-clients').classList.contains('hidden')) {
        switchTab('conversations');
      }
    } else {
      const validIds = state.tenants.map((t) => t.id);
      if (!validIds.includes(state.activeTenantId)) {
        state.activeTenantId = validIds[0] || 'default';
      }
      localStorage.setItem('wa_active_tenant', state.activeTenantId);

      els.tenantSwitcherBox.classList.remove('hidden');
      els.navGroupAgency.classList.remove('hidden');
      els.roleBadge.textContent = 'Master';
      els.roleBadge.className = 'badge master';
      els.navClientCountPill.textContent = String(state.tenants.length);

      els.tenantSelect.innerHTML = state.tenants
        .map((t) => {
          const statusDot = t.whatsapp?.connected ? '🟢' : '⚪';
          return `<option value="${escapeHtml(t.id)}" ${t.id === state.activeTenantId ? 'selected' : ''}>${statusDot} ${escapeHtml(t.name)}</option>`;
        })
        .join('');

      const active = state.tenants.find((t) => t.id === state.activeTenantId) || state.tenants[0];
      els.portalTitle.textContent = active ? active.name : 'WhatsApp Assistant';
      els.portalSubtitle.textContent = `Bot ID: ${state.activeTenantId}`;
    }
  }

  async function loadTenantsList() {
    if (state.role !== 'master') return;
    const data = await api('/tenants');
    const tenants = data.tenants || [];
    els.clientCountBadge.textContent = `${tenants.length} bot${tenants.length === 1 ? '' : 's'}`;
    els.navClientCountPill.textContent = String(tenants.length);
    els.tenantsList.innerHTML = '';

    for (const t of tenants) {
      const wa = t.whatsapp || {};
      const div = document.createElement('div');
      div.className = `list-item ${t.id === state.activeTenantId ? 'selected' : ''}`;
      const connectedBadge = wa.connected
        ? `<span class="badge connected">Connected${wa.connectedPhone ? ' +' + escapeHtml(wa.connectedPhone) : ''}</span>`
        : `<span class="badge disconnected">${escapeHtml(wa.state || 'Disconnected')}</span>`;
      const commerceBadge = t.commerce_enabled ? '<span class="badge connected">Orders ON</span>' : '';
      const pausedBadge = t.automation_paused ? '<span class="badge paused">Paused</span>' : '';

      div.innerHTML = `
        <div class="list-item-head">
          <span>${escapeHtml(t.name)} <span class="muted">(${escapeHtml(t.id)})</span></span>
          <span>${connectedBadge} ${commerceBadge} ${pausedBadge}</span>
        </div>
        <p class="muted">Owner: ${escapeHtml(t.owner_name || 'N/A')} • Customers: ${t.stats?.totalCustomers ?? 0} • Paid Orders: ${t.stats?.paidOrders ?? 0}</p>
        <p class="muted key-line">Client Key: <code>${escapeHtml(t.admin_api_key || '')}</code></p>
        <div class="inline-actions" style="margin-top:0.55rem;">
          <button type="button" class="btn btn-sm btn-primary" data-action="select">Manage</button>
          <button type="button" class="btn btn-sm" data-action="welcome">Edit Welcome</button>
          <button type="button" class="btn btn-sm" data-action="link">WhatsApp &amp; Pay</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="copy-key">Copy Key</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="rotate-key">Rotate</button>
          ${t.id !== 'default' ? '<button type="button" class="btn btn-sm btn-danger" data-action="delete">Delete</button>' : ''}
        </div>
      `;

      div.querySelector('[data-action="select"]').addEventListener('click', async () => {
        await selectTenant(t.id);
        switchTab('conversations');
      });

      div.querySelector('[data-action="welcome"]').addEventListener('click', async () => {
        await selectTenant(t.id);
        switchTab('welcome');
      });

      div.querySelector('[data-action="link"]').addEventListener('click', async () => {
        await selectTenant(t.id);
        switchTab('whatsapp');
      });

      div.querySelector('[data-action="copy-key"]').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(t.admin_api_key || '');
          showBanner(`Copied scoped Admin Key for "${t.name}".`);
        } catch {
          showBanner(`Client key for ${t.name}: ${t.admin_api_key}`);
        }
      });

      div.querySelector('[data-action="rotate-key"]').addEventListener('click', async () => {
        if (!confirm(`Generate a new Client Admin Key for "${t.name}"? Their previous key will stop working.`)) return;
        try {
          const res = await api(`/tenants/${encodeURIComponent(t.id)}/rotate-key`, { method: 'POST' });
          els.newClientKeyBox.textContent = `New Client Key for ${t.name}: ${res.tenant.admin_api_key}`;
          els.newClientKeyBox.classList.remove('hidden');
          showBanner(`Rotated Client Admin Key for "${t.name}".`);
          await loadTenantsList();
        } catch (err) {
          showBanner(err.message, true);
        }
      });

      const delBtn = div.querySelector('[data-action="delete"]');
      if (delBtn) {
        delBtn.addEventListener('click', async () => {
          if (!confirm(`Permanently disconnect and delete "${t.name}" (${t.id}) and all its chats/leads/orders?`)) return;
          try {
            await api(`/tenants/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
            if (state.activeTenantId === t.id) {
              state.activeTenantId = 'default';
              localStorage.setItem('wa_active_tenant', 'default');
            }
            showBanner(`Client bot "${t.name}" deleted.`);
            await refreshAll();
          } catch (err) {
            showBanner(err.message, true);
          }
        });
      }

      els.tenantsList.appendChild(div);
    }
  }

  async function selectTenant(tenantId) {
    state.activeTenantId = tenantId;
    localStorage.setItem('wa_active_tenant', tenantId);
    els.waPhoneInput.value = '';
    clearActiveConversationView();
    await refreshAll();
  }

  async function loadOverview() {
    const data = await api('/overview');
    const tenant = data.tenant || {};
    const activeCurrency = tenant.currency || 'GHS';

    els.statCustomers.textContent = data.stats.totalCustomers;
    els.statConversations.textContent = data.stats.totalConversations;
    els.statNeedsHuman.textContent = data.stats.needsHumanAttention;
    els.statOrders.textContent = data.stats.paidOrders ?? 0;
    els.statRevenue.textContent = formatMoney(data.stats.paidRevenueMinor ?? 0, activeCurrency);
    els.statLeads.textContent = data.stats.totalLeads;

    els.ordersRevenueSummary.textContent = `Total Orders: ${data.stats.totalOrders ?? 0} • Paid: ${data.stats.paidOrders ?? 0} • Revenue: ${formatMoney(data.stats.paidRevenueMinor ?? 0, activeCurrency)}`;

    // Sidebar live badge pills
    if (data.stats.needsHumanAttention > 0) {
      els.navNeedsHumanPill.textContent = String(data.stats.needsHumanAttention);
      els.navNeedsHumanPill.classList.remove('hidden');
    } else {
      els.navNeedsHumanPill.classList.add('hidden');
    }
    if ((data.stats.paidOrders ?? 0) > 0) {
      els.navOrdersPill.textContent = String(data.stats.paidOrders);
      els.navOrdersPill.classList.remove('hidden');
    } else {
      els.navOrdersPill.classList.add('hidden');
    }

    state.globalPaused = Boolean(data.settings.global_automation_paused);
    els.globalPauseBtn.textContent = state.globalPaused ? '▶ Resume Bot AI' : '⏸ Pause Bot AI';
    els.sidebarAiBadge.textContent = state.globalPaused ? 'Paused' : 'Active';
    els.sidebarAiBadge.className = state.globalPaused ? 'badge paused' : 'badge connected';

    populateProfileForm(tenant);

    const wa = data.whatsappStatus || {};
    els.waCardTitle.textContent = `WhatsApp Direct Link — ${tenant.name || state.activeTenantId}`;
    els.waStatusBadge.textContent = wa.connected
      ? `Connected${wa.connectedPhone ? ' (+' + wa.connectedPhone + ')' : ''}`
      : (wa.state || 'Disconnected');
    els.waStatusBadge.className = `badge ${wa.connected ? 'connected' : 'disconnected'}`;
    els.sidebarWaBadge.textContent = wa.connected ? 'Connected' : 'Offline';
    els.sidebarWaBadge.className = `badge ${wa.connected ? 'connected' : 'disconnected'}`;

    els.waStorageInfo.textContent = `Bot ID: ${state.activeTenantId} • Provider: ${wa.provider || 'baileys'} • Session Storage: ${wa.authStorage || data.storageMode} • DB Mode: ${data.storageMode}`;

    if ((wa.pairingPhone || tenant.pairing_phone) && !els.waPhoneInput.value) {
      els.waPhoneInput.value = wa.pairingPhone || tenant.pairing_phone || '';
    }
    if (wa.pairingCode && !wa.connected) {
      els.waPairingDisplay.textContent = `Active Pairing Code for +${wa.pairingPhone || ''}: ${wa.pairingCode}`;
      els.waPairingDisplay.classList.remove('hidden');
    } else {
      els.waPairingDisplay.classList.add('hidden');
    }
  }

  async function loadConversations() {
    const query = els.filterNeedsHuman.checked ? '?needsHuman=true' : '';
    const data = await api(`/conversations${query}`);
    els.conversationList.innerHTML = '';

    if (data.conversations.length === 0) {
      els.conversationList.innerHTML = '<p class="muted">No conversations found for this bot yet.</p>';
      return;
    }

    for (const c of data.conversations) {
      const div = document.createElement('div');
      div.className = `list-item ${c.id === state.activeConversationId ? 'selected' : ''}`;
      const badges = [];
      if (c.handover_requested || c.status === 'needs_human') {
        badges.push('<span class="badge human">Needs Human</span>');
      }
      if (c.automation_paused) {
        badges.push('<span class="badge paused">Paused</span>');
      }
      div.innerHTML = `
        <div class="list-item-head">
          <span>${escapeHtml(c.customer_name || c.phone)}</span>
          <span>${badges.join(' ')}</span>
        </div>
        <p class="muted">${escapeHtml(c.phone)} ${c.service_category ? '• ' + escapeHtml(c.service_category) : ''}</p>
        <p class="muted">${escapeHtml((c.last_message_preview || '').slice(0, 90))}</p>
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
    els.activeConvMeta.textContent = [c.phone, c.customer_email, c.status].filter(Boolean).join(' • ');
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
      const ts = new Date(m.created_at).toLocaleString();
      bubble.innerHTML = `
        <div>${escapeHtml(m.content)}</div>
        <span class="bubble-meta">${escapeHtml(m.sender_type)} • ${escapeHtml(m.message_type)} • ${escapeHtml(ts)}</span>
      `;
      els.messageThread.appendChild(bubble);
    }
    els.messageThread.scrollTop = els.messageThread.scrollHeight;
    await loadConversations();
  }

  async function loadLeads() {
    const data = await api('/leads');
    els.leadsTableBody.innerHTML = '';
    if (data.leads.length === 0) {
      els.leadsTableBody.innerHTML = '<tr><td colspan="5" class="muted">No leads collected yet for this bot.</td></tr>';
      return;
    }

    const statuses = ['new', 'discovering', 'qualified', 'handover_requested', 'contacted', 'closed'];
    for (const l of data.leads) {
      const tr = document.createElement('tr');
      const opts = statuses
        .map((s) => `<option value="${s}" ${l.status === s ? 'selected' : ''}>${s}</option>`)
        .join('');
      tr.innerHTML = `
        <td><strong>${escapeHtml(l.customer_name || 'Unknown')}</strong><br /><span class="muted">${escapeHtml(l.phone || '')}</span></td>
        <td>${escapeHtml(l.service_category || '-')}<br /><span class="muted">${escapeHtml(l.project_type || '')}</span></td>
        <td>${escapeHtml(l.summary || l.purpose || l.business_problem || '-')}</td>
        <td>${escapeHtml(l.timeline || '-')}<br /><span class="muted">${escapeHtml(l.budget || '')}</span></td>
        <td><select class="lead-status-select">${opts}</select></td>
      `;
      tr.querySelector('.lead-status-select').addEventListener('change', async (e) => {
        try {
          await api(`/leads/${l.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: e.target.value })
          });
          showBanner('Lead status updated.');
        } catch (err) {
          showBanner(err.message, true);
        }
      });
      els.leadsTableBody.appendChild(tr);
    }
  }

  async function loadKnowledge() {
    const data = await api('/knowledge');
    els.knowledgeList.innerHTML = '';
    if (data.items.length === 0) {
      els.knowledgeList.innerHTML = '<p class="muted">No knowledge base items configured yet for this bot.</p>';
      return;
    }
    for (const item of data.items) {
      const div = document.createElement('div');
      div.className = 'list-item';
      div.innerHTML = `
        <div class="list-item-head">
          <span>${escapeHtml(item.title)}</span>
          <span class="badge">${escapeHtml(item.category)}</span>
        </div>
        <p class="muted">${escapeHtml(item.slug)} • ${item.is_active ? 'Active' : 'Disabled'}</p>
        <p class="muted">${escapeHtml(item.content.slice(0, 140))}</p>
      `;
      div.addEventListener('click', () => {
        els.kbSlug.value = item.slug;
        els.kbCategory.value = item.category;
        els.kbTitle.value = item.title;
        els.kbContent.value = item.content;
        els.kbActive.checked = Boolean(item.is_active);
      });
      els.knowledgeList.appendChild(div);
    }
  }

  async function loadCatalog() {
    const data = await api('/products');
    const items = data.products || [];
    els.catalogCountBadge.textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;
    els.catalogList.innerHTML = '';
    if (items.length === 0) {
      els.catalogList.innerHTML = '<p class="muted">No products added yet. Add items on the right so customers can browse and order via WhatsApp.</p>';
      return;
    }
    for (const p of items) {
      const div = document.createElement('div');
      div.className = 'list-item';
      const stockLabel =
        p.stock_quantity === null || p.stock_quantity === undefined ? 'Unlimited' : `${p.stock_quantity} in stock`;
      div.innerHTML = `
        <div class="list-item-head">
          <span><strong>${escapeHtml(p.name)}</strong> (${formatMoney(p.price_minor, p.currency)})</span>
          <span class="badge">${escapeHtml(p.category || 'General')}</span>
        </div>
        <p class="muted">SKU: ${escapeHtml(p.sku)} • ${stockLabel} • ${p.is_active ? 'Active' : 'Hidden'}</p>
        ${p.description ? `<p class="muted">${escapeHtml(p.description)}</p>` : ''}
        <div class="inline-actions" style="margin-top:0.45rem;">
          <button type="button" class="btn btn-sm" data-action="edit">Edit</button>
          <button type="button" class="btn btn-sm btn-danger" data-action="delete">Delete</button>
        </div>
      `;
      div.querySelector('[data-action="edit"]').addEventListener('click', () => {
        els.prodId.value = p.id;
        els.prodName.value = p.name;
        els.prodSku.value = p.sku || '';
        els.prodPrice.value = (Number(p.price_minor || 0) / 100).toFixed(2);
        els.prodCategory.value = p.category || 'General';
        els.prodStock.value = p.stock_quantity ?? '';
        els.prodActive.checked = Boolean(p.is_active);
        els.prodDesc.value = p.description || '';
      });
      div.querySelector('[data-action="delete"]').addEventListener('click', async () => {
        if (!confirm(`Delete "${p.name}" from the catalog?`)) return;
        try {
          await api(`/products/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
          showBanner(`Deleted "${p.name}".`);
          await loadCatalog();
        } catch (err) {
          showBanner(err.message, true);
        }
      });
      els.catalogList.appendChild(div);
    }
  }

  async function loadOrders() {
    const statusFilter = els.orderStatusFilter.value;
    const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
    const data = await api(`/orders${qs}`);
    const orders = data.orders || [];
    els.ordersTableBody.innerHTML = '';
    if (orders.length === 0) {
      els.ordersTableBody.innerHTML = '<tr><td colspan="5" class="muted">No orders yet for this bot.</td></tr>';
      return;
    }
    const statuses = ['draft', 'awaiting_payment', 'paid', 'preparing', 'out_for_delivery', 'completed', 'cancelled'];
    for (const o of orders) {
      const tr = document.createElement('tr');
      const itemsHtml = (o.items || [])
        .map((it) => `${it.quantity}x ${escapeHtml(it.product_name)}`)
        .join('<br />');
      const opts = statuses
        .map((s) => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s}</option>`)
        .join('');
      const fulfill =
        o.fulfillment_type === 'pickup'
          ? 'Pickup'
          : `Delivery${o.delivery_address ? `: ${escapeHtml(o.delivery_address)}` : ''}`;
      tr.innerHTML = `
        <td><strong>${escapeHtml(o.order_number)}</strong><br /><span class="muted">${new Date(o.created_at).toLocaleString()}</span></td>
        <td>${escapeHtml(o.customer_name || 'Customer')}<br /><span class="muted">${escapeHtml(o.customer_phone || '')}</span></td>
        <td>${itemsHtml || '<span class="muted">—</span>'}<br /><span class="muted">${fulfill}</span></td>
        <td><strong>${formatMoney(o.total_minor, o.currency)}</strong><br /><span class="badge ${o.payment_status === 'paid' ? 'connected' : ''}">${escapeHtml(o.payment_status)}</span>${o.payment_method ? `<br /><span class="muted">${escapeHtml(o.payment_method)}</span>` : ''}</td>
        <td><select class="order-status-select">${opts}</select></td>
      `;
      tr.querySelector('.order-status-select').addEventListener('change', async (e) => {
        try {
          await api(`/orders/${encodeURIComponent(o.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: e.target.value, notifyCustomer: true })
          });
          showBanner(`Order ${o.order_number} updated to "${e.target.value}" and customer notified.`);
          await Promise.all([loadOrders(), loadOverview()]);
        } catch (err) {
          showBanner(err.message, true);
        }
      });
      els.ordersTableBody.appendChild(tr);
    }
  }

  async function refreshAll() {
    try {
      await loadSession();
      const tasks = [
        loadOverview(),
        loadConversations(),
        loadOrders(),
        loadCatalog(),
        loadLeads(),
        loadKnowledge()
      ];
      if (state.role === 'master') {
        tasks.push(loadTenantsList());
      }
      await Promise.all(tasks);
    } catch (err) {
      showBanner(`Unable to load admin data: ${err.message}`, true);
    }
  }

  // --- Event Listeners ---

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('.stat-card[data-jump]').forEach((card) => {
    card.addEventListener('click', () => switchTab(card.dataset.jump));
  });

  els.saveKeyBtn.addEventListener('click', () => {
    state.adminKey = els.adminKeyInput.value.trim();
    localStorage.setItem('wa_admin_key', state.adminKey);
    clearActiveConversationView();
    refreshAll();
  });

  els.tenantSelect.addEventListener('change', () => selectTenant(els.tenantSelect.value));
  els.refreshBtn.addEventListener('click', refreshAll);
  els.filterNeedsHuman.addEventListener('change', () => loadConversations().catch(() => {}));
  els.orderStatusFilter.addEventListener('change', () => loadOrders().catch(() => {}));

  // Live preview updates as user types welcome message
  [els.profWelcome, els.profName, els.profOwner, els.profScreening, els.profCommerceEnabled].forEach((el) => {
    el.addEventListener('input', renderWelcomePreview);
    el.addEventListener('change', renderWelcomePreview);
  });

  els.loadDefaultWelcomeBtn.addEventListener('click', () => {
    els.profWelcome.value = computeAutomaticWelcome();
    renderWelcomePreview();
    els.profWelcome.focus();
  });

  els.clearWelcomeBtn.addEventListener('click', () => {
    els.profWelcome.value = '';
    renderWelcomePreview();
    showBanner('Editor cleared—click Save to revert to the automatic default welcome message.');
  });

  // Save Welcome Message & Bot Setup
  els.welcomeBehaviorForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/bot-profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: els.profName.value.trim(),
          owner_name: els.profOwner.value.trim(),
          bot_role: els.profRole.value.trim(),
          welcome_message: els.profWelcome.value.trim(),
          system_instructions: els.profInstructions.value.trim(),
          purpose_screening_enabled: els.profScreening.checked,
          handover_phone: els.profHandoverPhone.value.trim(),
          order_alert_phone: els.profOrderAlertPhone.value.trim(),
          notification_email: els.profEmail.value.trim(),
          notification_webhook_url: els.profWebhook.value.trim()
        })
      });
      showBanner('Welcome message & bot setup saved live!');
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  // Save WhatsApp Cloud API & Paystack Payment Settings
  els.connectionsPaymentsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/bot-profile', {
        method: 'PATCH',
        body: JSON.stringify({
          whatsapp_provider: els.profWhatsappProvider.value,
          meta_phone_number_id: els.profMetaPhoneId.value.trim(),
          meta_waba_id: els.profMetaWabaId.value.trim(),
          meta_access_token: els.profMetaAccessToken.value.trim() || undefined,
          commerce_enabled: els.profCommerceEnabled.checked,
          currency: els.profCurrency.value,
          delivery_fee: els.profDeliveryFee.value,
          paystack_secret_key: els.profPaystackSecret.value.trim() || undefined,
          paystack_public_key: els.profPaystackPublic.value.trim(),
          payment_link_enabled: els.profPayLinkEnabled.checked,
          momo_direct_enabled: els.profMomoDirectEnabled.checked
        })
      });
      showBanner('WhatsApp & Paystack payment settings saved!');
      await refreshAll();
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

  // AI Auto-Builder & Client Bot Creation
  function renderGeneratedKbPreview(items = []) {
    if (!items || items.length === 0) {
      els.generatedKbPreview.innerHTML = '';
      els.generatedKbPreview.classList.add('hidden');
      return;
    }
    const listHtml = items
      .map(
        (it) =>
          `<div style="margin-top:0.35rem;"><strong>[${escapeHtml(it.category)}] ${escapeHtml(it.title)}</strong>: ${escapeHtml(it.content)}</div>`
      )
      .join('');
    els.generatedKbPreview.innerHTML = `<strong>Auto-Generated Knowledge Base (${items.length} items):</strong>${listHtml}`;
    els.generatedKbPreview.classList.remove('hidden');
  }

  els.generateSetupBtn.addEventListener('click', async () => {
    const name = els.newTenantName.value.trim();
    const owner = els.newTenantOwner.value.trim();
    const brief = els.newTenantBrief.value.trim();
    if (!name) return showBanner('Enter the Business Name first.', true);

    const originalText = els.generateSetupBtn.textContent;
    els.generateSetupBtn.disabled = true;
    els.generateSetupBtn.textContent = 'Generating logic with AI...';
    try {
      const res = await api('/tenants/generate-setup', {
        method: 'POST',
        body: JSON.stringify({
          name,
          owner_name: owner || 'Business Owner',
          brief,
          purpose_screening_enabled: els.newTenantScreening.checked
        })
      });
      const g = res.generated;
      els.newTenantRole.value = g.bot_role || '';
      els.newTenantWelcome.value = g.welcome_message || '';
      els.newTenantInstructions.value = g.system_instructions || '';
      state.generatedKnowledgeItems = Array.isArray(g.knowledge_items) ? g.knowledge_items : [];
      renderGeneratedKbPreview(state.generatedKnowledgeItems);
      els.advancedClientOptions.open = true;
      showBanner(`Generated welcome message, AI logic & ${state.generatedKnowledgeItems.length} Knowledge Base items (${res.provider}).`);
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      els.generateSetupBtn.disabled = false;
      els.generateSetupBtn.textContent = originalText;
    }
  });

  els.createTenantResetBtn.addEventListener('click', () => {
    state.generatedKnowledgeItems = [];
    renderGeneratedKbPreview([]);
    els.advancedClientOptions.open = false;
  });

  els.createTenantForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const origBtn = els.createTenantSubmitBtn.textContent;
    els.createTenantSubmitBtn.disabled = true;
    els.createTenantSubmitBtn.textContent = 'Building & Creating Bot...';
    try {
      const payload = {
        name: els.newTenantName.value.trim(),
        id: els.newTenantId.value.trim() || undefined,
        owner_name: els.newTenantOwner.value.trim(),
        pairing_phone: els.newTenantPairingPhone.value.trim() || undefined,
        business_brief: els.newTenantBrief.value.trim() || undefined,
        bot_role: els.newTenantRole.value.trim() || undefined,
        handover_phone: els.newTenantHandoverPhone.value.trim() || undefined,
        welcome_message: els.newTenantWelcome.value.trim() || undefined,
        system_instructions: els.newTenantInstructions.value.trim() || undefined,
        knowledge_items: state.generatedKnowledgeItems.length > 0 ? state.generatedKnowledgeItems : undefined,
        purpose_screening_enabled: els.newTenantScreening.checked
      };
      const res = await api('/tenants', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      const created = res.tenant;
      els.createTenantForm.reset();
      state.generatedKnowledgeItems = [];
      renderGeneratedKbPreview([]);
      els.advancedClientOptions.open = false;
      const kbNote = res.knowledgeItemsSeeded ? ` • ${res.knowledgeItemsSeeded} KB items created` : '';
      els.newClientKeyBox.textContent = `Created "${created.name}" (${created.id})${kbNote}! Scoped Client Admin Key: ${created.admin_api_key}`;
      els.newClientKeyBox.classList.remove('hidden');
      showBanner(`Client bot "${created.name}" created! Customize its Welcome Message or link WhatsApp anytime.`);
      await selectTenant(created.id);
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      els.createTenantSubmitBtn.disabled = false;
      els.createTenantSubmitBtn.textContent = origBtn;
    }
  });

  els.globalPauseBtn.addEventListener('click', async () => {
    try {
      await api('/settings/global-pause', {
        method: 'PUT',
        body: JSON.stringify({ paused: !state.globalPaused })
      });
      await loadOverview();
      if (state.role === 'master') await loadTenantsList();
      showBanner(state.globalPaused ? 'Bot AI automation paused.' : 'Bot AI automation resumed.');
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
      showBanner(`Conversation automation ${action}d.`);
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.deleteCustomerBtn.addEventListener('click', async () => {
    if (!state.activeCustomerId) return;
    if (!confirm('Permanently delete this customer and all their conversation/lead data?')) return;
    try {
      await api(`/customers/${state.activeCustomerId}`, { method: 'DELETE' });
      clearActiveConversationView();
      showBanner('Customer data permanently deleted.');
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
      showBanner(res.warning ? `Saved (${res.warning})` : 'Reply sent to customer via WhatsApp.');
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.exportCsvBtn.addEventListener('click', async () => {
    try {
      const headers = {
        ...(state.adminKey ? { 'X-Admin-Key': state.adminKey } : {}),
        ...(state.role === 'master' && state.activeTenantId
          ? { 'X-Tenant-Id': state.activeTenantId }
          : {})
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

  els.kbForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const slug = els.kbSlug.value.trim();
      await api(`/knowledge/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        body: JSON.stringify({
          category: els.kbCategory.value,
          title: els.kbTitle.value.trim(),
          content: els.kbContent.value.trim(),
          is_active: els.kbActive.checked
        })
      });
      showBanner('Knowledge base item saved.');
      await loadKnowledge();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.kbResetBtn.addEventListener('click', () => els.kbForm.reset());

  els.productForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const id = els.prodId.value.trim();
      const payload = {
        name: els.prodName.value.trim(),
        sku: els.prodSku.value.trim() || undefined,
        price: els.prodPrice.value,
        category: els.prodCategory.value.trim() || 'General',
        stock_quantity: els.prodStock.value === '' ? null : Number(els.prodStock.value),
        is_active: els.prodActive.checked,
        description: els.prodDesc.value.trim()
      };
      if (id) {
        await api(`/products/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
      } else {
        await api('/products', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }
      els.productForm.reset();
      els.prodId.value = '';
      showBanner('Product saved to catalog.');
      await loadCatalog();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.prodResetBtn.addEventListener('click', () => {
    els.productForm.reset();
    els.prodId.value = '';
  });

  els.waPairForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = els.waPhoneInput.value.trim();
    if (!phone) return showBanner('Enter the WhatsApp number with country code first.', true);
    try {
      showBanner(`Requesting fresh 8-digit pairing code for "${state.activeTenantId}" (~3 seconds)...`);
      const res = await api('/whatsapp/pair', {
        method: 'POST',
        body: JSON.stringify({ phone })
      });
      els.waPairingDisplay.textContent = `Pairing Code for ${state.activeTenantId} (+${phone}): ${res.pairingCode}`;
      els.waPairingDisplay.classList.remove('hidden');
      showBanner(`New pairing code generated: ${res.pairingCode}`);
      await loadOverview();
      if (state.role === 'master') await loadTenantsList();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.waResetBtn.addEventListener('click', async () => {
    if (!confirm(`Disconnect and clear the saved WhatsApp session for "${state.activeTenantId}"?`)) return;
    try {
      await api('/whatsapp/reset', { method: 'POST' });
      showBanner('WhatsApp session reset. You can now request a fresh pairing code.');
      await loadOverview();
      if (state.role === 'master') await loadTenantsList();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  // Restore last visited tab (defaulting to conversations)
  const savedTab = localStorage.getItem('wa_active_tab');
  if (savedTab && PAGE_META[savedTab]) {
    switchTab(savedTab);
  }

  refreshAll();
})();
