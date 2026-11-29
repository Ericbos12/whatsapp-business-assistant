(() => {
  const state = {
    adminKey: localStorage.getItem('wa_admin_key') || '',
    globalPaused: false,
    activeConversationId: null,
    activeCustomerId: null,
    activeConvPaused: false
  };

  const els = {
    adminKeyInput: document.getElementById('adminKeyInput'),
    saveKeyBtn: document.getElementById('saveKeyBtn'),
    globalPauseBtn: document.getElementById('globalPauseBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    statusBanner: document.getElementById('statusBanner'),
    statCustomers: document.getElementById('statCustomers'),
    statConversations: document.getElementById('statConversations'),
    statNeedsHuman: document.getElementById('statNeedsHuman'),
    statLeads: document.getElementById('statLeads'),
    statMessages: document.getElementById('statMessages'),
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
    waStatusBadge: document.getElementById('waStatusBadge'),
    waStorageInfo: document.getElementById('waStorageInfo'),
    waPairingDisplay: document.getElementById('waPairingDisplay'),
    waPairForm: document.getElementById('waPairForm'),
    waPhoneInput: document.getElementById('waPhoneInput'),
    waResetBtn: document.getElementById('waResetBtn')
  };

  els.adminKeyInput.value = state.adminKey;

  function showBanner(msg, isError = false) {
    els.statusBanner.textContent = msg;
    els.statusBanner.classList.remove('hidden', 'error');
    if (isError) els.statusBanner.classList.add('error');
    setTimeout(() => els.statusBanner.classList.add('hidden'), 5000);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function api(path, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(state.adminKey ? { 'X-Admin-Key': state.adminKey } : {}),
      ...(options.headers || {})
    };
    const res = await fetch(`/api/admin${path}`, { ...options, headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    return res.json();
  }

  async function loadOverview() {
    const data = await api('/overview');
    els.statCustomers.textContent = data.stats.totalCustomers;
    els.statConversations.textContent = data.stats.totalConversations;
    els.statNeedsHuman.textContent = data.stats.needsHumanAttention;
    els.statLeads.textContent = data.stats.totalLeads;
    els.statMessages.textContent = data.stats.totalMessages;

    state.globalPaused = Boolean(data.settings.global_automation_paused);
    els.globalPauseBtn.textContent = state.globalPaused ? 'Resume All AI' : 'Pause All AI';

    const wa = data.whatsappStatus || {};
    els.waStatusBadge.textContent = wa.connected ? 'Connected' : (wa.state || 'Disconnected');
    els.waStatusBadge.className = `badge ${wa.connected ? '' : 'human'}`;
    els.waStorageInfo.textContent = `Provider: ${wa.provider || 'baileys'} • Session Storage: ${wa.authStorage || data.storageMode} • DB Mode: ${data.storageMode}`;
    if (wa.pairingPhone && !els.waPhoneInput.value) {
      els.waPhoneInput.value = wa.pairingPhone;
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
      els.conversationList.innerHTML = '<p class="muted">No conversations found yet.</p>';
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
      bubble.innerHTML = `
        <div>${escapeHtml(m.content)}</div>
        <span class="bubble-meta">${escapeHtml(m.sender_type)} • ${new Date(m.created_at).toLocaleString()}</span>
      `;
      els.messageThread.appendChild(bubble);
    }
    els.messageThread.scrollTop = els.messageThread.scrollHeight;
    loadConversations().catch(() => {});
  }

  async function loadLeads() {
    const data = await api('/leads');
    els.leadsTableBody.innerHTML = '';
    if (data.leads.length === 0) {
      els.leadsTableBody.innerHTML = '<tr><td colspan="5" class="muted">No project enquiries collected yet.</td></tr>';
      return;
    }

    for (const l of data.leads) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${escapeHtml(l.customer_name || 'Unknown')}</strong><br/><span class="muted">${escapeHtml(l.phone)}</span><br/><span class="muted">${escapeHtml(l.customer_email || '')}</span></td>
        <td>${escapeHtml(l.service_category || 'General')}<br/><span class="muted">${escapeHtml(l.project_type || '')}</span></td>
        <td>${escapeHtml(l.summary || l.purpose || l.business_problem || '')}</td>
        <td>${escapeHtml(l.timeline || 'TBD')}<br/><span class="muted">${escapeHtml(l.budget || 'Not specified')}</span></td>
        <td>
          <select data-lead-id="${escapeHtml(l.id)}">
            ${['new', 'discovering', 'qualified', 'handover_requested', 'contacted', 'closed']
              .map((s) => `<option value="${s}" ${l.status === s ? 'selected' : ''}>${s}</option>`)
              .join('')}
          </select>
        </td>
      `;
      const sel = tr.querySelector('select');
      sel.addEventListener('change', async () => {
        try {
          await api(`/leads/${l.id}`, { method: 'PATCH', body: JSON.stringify({ status: sel.value }) });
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

  async function refreshAll() {
    try {
      await Promise.all([loadOverview(), loadConversations(), loadLeads(), loadKnowledge()]);
    } catch (err) {
      showBanner(`Unable to load admin data: ${err.message}`, true);
    }
  }

  // Event wiring
  els.saveKeyBtn.addEventListener('click', () => {
    state.adminKey = els.adminKeyInput.value.trim();
    localStorage.setItem('wa_admin_key', state.adminKey);
    refreshAll();
  });

  els.refreshBtn.addEventListener('click', refreshAll);
  els.filterNeedsHuman.addEventListener('change', () => loadConversations().catch(() => {}));

  els.globalPauseBtn.addEventListener('click', async () => {
    try {
      await api('/settings/global-pause', {
        method: 'PUT',
        body: JSON.stringify({ paused: !state.globalPaused })
      });
      await loadOverview();
      showBanner(state.globalPaused ? 'Global AI automation paused.' : 'Global AI automation resumed.');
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
      state.activeConversationId = null;
      state.activeCustomerId = null;
      els.messageThread.innerHTML = '';
      els.convControls.style.display = 'none';
      els.manualReplyForm.classList.add('hidden');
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
      const res = await fetch('/api/admin/leads.csv', {
        headers: state.adminKey ? { 'X-Admin-Key': state.adminKey } : {}
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'leads.csv';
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

  els.waPairForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = els.waPhoneInput.value.trim();
    if (!phone) return showBanner('Enter your WhatsApp number with country code first.', true);
    try {
      showBanner('Requesting fresh 8-digit pairing code (takes ~3 seconds)...');
      const res = await api('/whatsapp/pair', {
        method: 'POST',
        body: JSON.stringify({ phone })
      });
      els.waPairingDisplay.textContent = `Pairing Code: ${res.pairingCode}`;
      els.waPairingDisplay.classList.remove('hidden');
      showBanner(`New pairing code generated: ${res.pairingCode}`);
      await loadOverview();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  els.waResetBtn.addEventListener('click', async () => {
    if (!confirm('Disconnect and clear the saved WhatsApp session?')) return;
    try {
      await api('/whatsapp/reset', { method: 'POST' });
      showBanner('WhatsApp session reset. You can now request a fresh pairing code.');
      await loadOverview();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.remove('hidden');
    });
  });

  refreshAll();
})();
