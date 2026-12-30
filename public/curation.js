(function () {
    const cfg = () => window.curationConfig || { isAdmin: false, labels: {} };

    function setStatus(message, isError) {
        const bar = document.getElementById('curation-status-bar');
        if (!bar) return;
        bar.textContent = message;
        bar.classList.toggle('is-error', Boolean(isError));
        bar.hidden = false;
        clearTimeout(window.__curationStatusTimer);
        window.__curationStatusTimer = setTimeout(() => {
            bar.hidden = true;
        }, 4000);
    }

    function updateRowWarning(row) {
        const en = row.querySelector('.cur-note-en');
        const fr = row.querySelector('.cur-note-fr');
        const warn = row.querySelector('.cur-warn');
        if (!en || !fr || !warn) return;
        const hasEn = en.value.trim().length > 0;
        const hasFr = fr.value.trim().length > 0;
        warn.hidden = hasEn === hasFr;
    }

    function updateLaneCounts() {
        ['nominations', 'shortlist', 'noise', 'pinned'].forEach(lane => {
            const list = document.getElementById(`list-${lane}`);
            const badge = document.getElementById(`count-${lane}`);
            if (!badge) return;
            const count = list ? list.querySelectorAll('.cur-row:not(.is-removed)').length : 0;
            badge.textContent = String(count);
        });

        const bulkBtn = document.getElementById('curation-bulk-ok-btn');
        if (bulkBtn) {
            const shortlistCount = document.querySelectorAll('#list-shortlist .cur-row:not(.is-removed)').length;
            bulkBtn.disabled = shortlistCount === 0;
        }
    }

    function removeRow(row) {
        row.classList.add('is-removed');
        row.style.opacity = '0';
        row.style.transform = 'translateX(12px)';
        setTimeout(() => {
            row.remove();
            updateLaneCounts();
        }, 180);
    }

    async function handleRowAction(row, action, btn) {
        const exhibitionId = row.dataset.exhibitionId;
        const lane = row.dataset.lane;
        const enInput = row.querySelector('.cur-note-en');
        const frInput = row.querySelector('.cur-note-fr');
        const editorialNoteEn = enInput ? enInput.value.trim() : '';
        const editorialNoteFr = frInput ? frInput.value.trim() : '';

        if (action === 'pin') {
            updateRowWarning(row);
        }

        const buttons = row.querySelectorAll('button');
        buttons.forEach(b => { b.disabled = true; });

        try {
            const res = await fetch('/admin/curation/action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ exhibitionId, action, editorialNoteEn, editorialNoteFr }),
            });
            const payload = await res.json();
            if (!res.ok || !payload.success) {
                throw new Error(payload.error || `HTTP ${res.status}`);
            }

            const pinCountEl = document.getElementById('curation-pin-count');
            if (pinCountEl && typeof payload.activePinCount === 'number') {
                pinCountEl.textContent = String(payload.activePinCount);
            }

            if (lane === 'pinned' && action === 'pin') {
                buttons.forEach(b => { b.disabled = false; });
                setStatus(cfg().labels.saved || 'Saved', false);
            } else {
                removeRow(row);
                if (action === 'snooze' && payload.snoozedUntil) {
                    const tpl = cfg().labels.snoozedUntil || 'Snoozed until {date}';
                    setStatus(tpl.replace('{date}', payload.snoozedUntil), false);
                } else {
                    setStatus(cfg().labels.saved || 'Saved', false);
                }
            }
        } catch (err) {
            buttons.forEach(b => { b.disabled = false; });
            setStatus(err.message || cfg().labels.error || 'Error', true);
            if (btn) btn.focus();
        }
    }

    async function handleDraftNomination(btn) {
        const exhibitionId = btn.dataset.id;
        const row = btn.closest('.cur-row');
        if (!exhibitionId || !row) return;

        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = cfg().labels.drafting || 'Drafting…';

        try {
            const res = await fetch('/admin/curation/draft-nomination', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ exhibitionId }),
            });
            const payload = await res.json();
            if (!res.ok || !payload.success) {
                throw new Error(payload.error || `HTTP ${res.status}`);
            }
            const enInput = row.querySelector('.cur-note-en');
            const frInput = row.querySelector('.cur-note-fr');
            if (enInput && payload.draftEn) enInput.value = payload.draftEn;
            if (frInput && payload.draftFr) frInput.value = payload.draftFr;
            updateRowWarning(row);
        } catch (err) {
            setStatus(err.message || cfg().labels.error || 'Error', true);
        } finally {
            btn.disabled = false;
            btn.textContent = original || cfg().labels.draftBtn || 'Draft EN/FR';
        }
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function renderUsers(users) {
        const list = document.getElementById('cur-users-list');
        if (!list) return;
        if (!users || users.length === 0) {
            list.innerHTML = `<p class="curation-empty">${escapeHtml(cfg().labels.noUsers || 'No users found.')}</p>`;
            return;
        }
        const placeholder = escapeHtml(cfg().labels.userNamePlaceholder || 'Display name');
        const saveLabel = escapeHtml(cfg().labels.saveBtn || 'Save');
        list.innerHTML = users.map(u => `
            <div class="cur-user-row" data-user-id="${u.id}">
                <div class="cur-user-email">
                    <strong>${escapeHtml(u.email)}</strong>
                    <span class="cur-muted">${escapeHtml((u.lang || 'en').toUpperCase())}</span>
                </div>
                <div class="cur-user-controls">
                    <input type="text" class="cur-user-name" value="${escapeHtml(u.name || '')}" maxlength="80" placeholder="${placeholder}">
                    <select class="cur-user-role">
                        <option value="user" ${u.role === 'user' ? 'selected' : ''}>user</option>
                        <option value="contributor" ${u.role === 'contributor' ? 'selected' : ''}>contributor</option>
                        <option value="co_curator" ${u.role === 'co_curator' ? 'selected' : ''}>co_curator</option>
                        <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>admin</option>
                    </select>
                    <button type="button" class="cur-btn cur-btn-pin cur-user-save">${saveLabel}</button>
                </div>
            </div>
        `).join('');
    }

    function wireCuration() {
        document.querySelectorAll('.cur-row').forEach(row => {
            updateRowWarning(row);
            row.querySelectorAll('.cur-note-en, .cur-note-fr').forEach(input => {
                input.addEventListener('input', () => updateRowWarning(row));
            });
            row.querySelectorAll('[data-action]').forEach(btn => {
                btn.addEventListener('click', () => handleRowAction(row, btn.dataset.action, btn));
            });
        });

        document.querySelectorAll('.cur-draft-btn').forEach(btn => {
            btn.addEventListener('click', () => handleDraftNomination(btn));
        });

        const bulkBtn = document.getElementById('curation-bulk-ok-btn');
        if (bulkBtn) {
            bulkBtn.addEventListener('click', async () => {
                const rows = Array.from(document.querySelectorAll('#list-shortlist .cur-row:not(.is-removed)'));
                const ids = rows.map(r => r.dataset.exhibitionId).filter(Boolean);
                if (ids.length === 0) return;

                bulkBtn.disabled = true;
                try {
                    const res = await fetch('/admin/curation/bulk-ok', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ exhibitionIds: ids }),
                    });
                    const payload = await res.json();
                    if (!res.ok || !payload.success) {
                        throw new Error(payload.error || `HTTP ${res.status}`);
                    }
                    rows.forEach(removeRow);
                    const tpl = cfg().labels.bulkOkDone || 'Marked {n} as OK';
                    setStatus(tpl.replace('{n}', String(payload.updatedCount ?? ids.length)), false);
                } catch (err) {
                    bulkBtn.disabled = false;
                    setStatus(err.message || cfg().labels.error || 'Error', true);
                }
            });
        }

        const prepBtn = document.getElementById('curation-run-prep-btn');
        if (prepBtn) {
            prepBtn.addEventListener('click', async () => {
                const original = prepBtn.textContent;
                prepBtn.disabled = true;
                prepBtn.textContent = cfg().labels.prepRunning || 'Running…';
                try {
                    const res = await fetch('/admin/curation/run-prep', { method: 'POST' });
                    const payload = await res.json();
                    if (!res.ok || !payload.success) {
                        throw new Error(payload.error || `HTTP ${res.status}`);
                    }
                    window.location.reload();
                } catch (err) {
                    prepBtn.disabled = false;
                    prepBtn.textContent = original || cfg().labels.prepBtn || 'Run AI Prep';
                    setStatus(err.message || cfg().labels.error || 'Error', true);
                }
            });
        }

        // Tabs (Queue / Users & Roles)
        document.querySelectorAll('.curation-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                const target = tab.dataset.tab;
                document.querySelectorAll('.curation-tab').forEach(t => {
                    const active = t.dataset.tab === target;
                    t.classList.toggle('active', active);
                    t.setAttribute('aria-selected', active ? 'true' : 'false');
                });
                const qPanel = document.getElementById('curation-panel-queue');
                const uPanel = document.getElementById('curation-panel-users');
                if (qPanel) qPanel.hidden = target !== 'queue';
                if (uPanel) uPanel.hidden = target !== 'users';
            });
        });

        // Users & Roles search + save (event delegation)
        const usersSearch = document.getElementById('cur-users-search');
        let searchTimer = null;
        if (usersSearch) {
            usersSearch.addEventListener('input', () => {
                clearTimeout(searchTimer);
                searchTimer = setTimeout(async () => {
                    try {
                        const res = await fetch(`/admin/curation/users?q=${encodeURIComponent(usersSearch.value.trim())}`);
                        const payload = await res.json();
                        if (res.ok && payload.success) {
                            renderUsers(payload.users);
                        }
                    } catch {
                        setStatus(cfg().labels.error || 'Error', true);
                    }
                }, 200);
            });
        }

        const usersList = document.getElementById('cur-users-list');
        if (usersList) {
            usersList.addEventListener('click', async e => {
                const btn = e.target.closest('.cur-user-save');
                if (!btn) return;
                const row = btn.closest('.cur-user-row');
                if (!row) return;
                const userId = row.dataset.userId;
                const nameInput = row.querySelector('.cur-user-name');
                const roleSelect = row.querySelector('.cur-user-role');
                btn.disabled = true;

                try {
                    const res = await fetch(`/admin/curation/users/${encodeURIComponent(userId)}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            role: roleSelect ? roleSelect.value : 'user',
                            displayName: nameInput ? nameInput.value : '',
                        }),
                    });
                    const payload = await res.json();
                    if (!res.ok || !payload.success) {
                        throw new Error(payload.error || `HTTP ${res.status}`);
                    }
                    setStatus(cfg().labels.userSaved || 'User updated', false);
                } catch (err) {
                    setStatus(err.message || cfg().labels.error || 'Error', true);
                } finally {
                    btn.disabled = false;
                }
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', wireCuration);
    } else {
        wireCuration();
    }
})();
