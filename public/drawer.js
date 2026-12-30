(function () {
    const cache = new Map();
    let currentDetail = null;
    let currentFromWildcard = false;
    let savedScrollY = 0;

    function cfg() {
        return window.drawerConfig || { isLoggedIn: false, isAdmin: false, labels: {} };
    }

    function el(id) {
        return document.getElementById(id);
    }

    function showToastFallback(message, options) {
        const toast = el('discover-toast');
        const textEl = el('discover-toast-text');
        const actionBtn = el('discover-toast-action');
        const linkEl = el('discover-toast-link');
        if (!toast || !textEl) return;
        textEl.textContent = message;
        if (actionBtn) {
            if (options && options.actionLabel && typeof options.onAction === 'function') {
                actionBtn.textContent = options.actionLabel;
                actionBtn.hidden = false;
                actionBtn.onclick = function () {
                    toast.classList.remove('show');
                    toast.hidden = true;
                    options.onAction();
                };
            } else {
                actionBtn.hidden = true;
                actionBtn.onclick = null;
            }
        }
        if (linkEl) {
            linkEl.hidden = !(options && options.showLoginLink);
        }
        toast.hidden = false;
        void toast.offsetWidth;
        toast.classList.add('show');
        clearTimeout(window.__drawerToastTimer);
        window.__drawerToastTimer = setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => {
                if (!toast.classList.contains('show')) toast.hidden = true;
            }, 200);
        }, (options && options.durationMs) || 3500);
    }

    function updateBadge(count) {
        const badge = el('nav-mylist-badge');
        if (!badge || typeof count !== 'number') return;
        badge.textContent = String(count);
        badge.classList.toggle('hidden', count <= 0);
    }

    function emitUpdate(detail) {
        window.dispatchEvent(new CustomEvent('seesome:exhibition-updated', { detail }));
    }

    function renderFooterState() {
        if (!currentDetail) return;
        const labels = cfg().labels;
        const isMustSee = currentDetail.userPriority === 'Must See';
        const isSeen = currentDetail.userPriority === 'Seen';

        const mustBtn = el('detail-must-see-btn');
        const mustIcon = el('detail-must-see-icon');
        const mustLabel = el('detail-must-see-label');
        if (mustBtn && mustLabel) {
            mustBtn.classList.toggle('active', isMustSee);
            mustBtn.setAttribute('aria-pressed', isMustSee ? 'true' : 'false');
            if (mustIcon) mustIcon.textContent = isMustSee ? '✓' : '+';
            mustLabel.textContent = isMustSee ? (labels.onList || 'On List') : (labels.mustSee || 'List');
        }

        const seenBtn = el('detail-seen-btn');
        const seenLabel = el('detail-seen-label');
        if (seenBtn && seenLabel) {
            seenBtn.classList.toggle('is-seen', isSeen);
            seenLabel.textContent = isSeen && currentDetail.userReaction
                ? (labels[currentDetail.userReaction] || labels.seen || 'Seen')
                : (labels.seen || 'Seen');
        }

        const seenBar = el('detail-seen-bar');
        const seenPrompt = el('detail-seen-prompt');
        if (seenBar) {
            seenBar.hidden = true;
            if (seenPrompt) {
                seenPrompt.textContent = isSeen ? (labels.seenChange || 'Your rating') : (labels.seenPrompt || 'How was it?');
            }
            seenBar.querySelectorAll('.d-seen-choice').forEach(btn => {
                btn.classList.toggle('is-selected', isSeen && btn.dataset.reaction === currentDetail.userReaction);
            });
        }
    }

    function renderFavVenue() {
        if (!currentDetail) return;
        const labels = cfg().labels;
        const favBtn = el('detail-fav-venue-btn');
        const favIcon = el('detail-fav-icon');
        const favLabel = el('detail-fav-label');
        const isFav = Boolean(currentDetail.isFavoriteVenue);
        if (favBtn) {
            favBtn.classList.toggle('active', isFav);
            favBtn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
        }
        if (favIcon) favIcon.textContent = isFav ? '♥' : '♡';
        if (favLabel) favLabel.textContent = isFav ? (labels.favoritedVenue || 'Favorite venue') : (labels.favoriteVenue || 'Favorite venue');
    }

    function renderDetail(data) {
        const labels = cfg().labels;
        currentDetail = data;

        const hero = el('detail-hero');
        const img = el('detail-img');
        if (hero) hero.style.background = data.placeholderGradient || '';
        if (img) {
            if (data.coverUrl) {
                img.src = data.coverUrl;
                img.alt = data.title;
                img.hidden = false;
                img.onerror = function () { img.hidden = true; };
            } else {
                img.src = '';
                img.hidden = true;
            }
        }

        const titleEl = el('detail-title');
        if (titleEl) titleEl.textContent = data.title;

        const venueLink = el('detail-venue-link');
        if (venueLink) {
            venueLink.textContent = data.venueName;
            venueLink.href = `/search?venue=${encodeURIComponent(data.venueId)}`;
        }
        renderFavVenue();

        const datesEl = el('detail-dates');
        if (datesEl) datesEl.textContent = data.dateRangeText;

        const closingPill = el('detail-closing-pill');
        if (closingPill) {
            if (data.isClosingSoon && data.closingText) {
                closingPill.textContent = data.closingText;
                closingPill.hidden = false;
            } else {
                closingPill.hidden = true;
            }
        }

        const freePill = el('detail-free-pill');
        if (freePill) freePill.hidden = !data.isFree;

        const editorBox = el('detail-editor-box');
        const editorNote = el('detail-editor-note');
        if (editorBox && editorNote) {
            if (data.isEditorPick) {
                editorNote.textContent = data.editorNote || '';
                editorNote.hidden = !data.editorNote;
                editorBox.hidden = false;
            } else {
                editorBox.hidden = true;
            }
        }

        const receptionEl = el('detail-reception');
        if (receptionEl) {
            if (data.receptionLine) {
                receptionEl.textContent = data.receptionLine;
                receptionEl.hidden = false;
            } else {
                receptionEl.hidden = true;
            }
        }

        const tagsWrap = el('detail-tags');
        if (tagsWrap) {
            tagsWrap.innerHTML = '';
            const hasTags = Array.isArray(data.tags) && data.tags.length > 0;
            if (currentFromWildcard) {
                const wc = document.createElement('span');
                wc.className = 'detail-tag-pill is-wildcard';
                wc.textContent = labels.somethingDifferent || 'Something different';
                tagsWrap.appendChild(wc);
            }
            if (hasTags) {
                for (const tag of data.tags) {
                    const link = document.createElement('a');
                    link.className = 'detail-tag-pill';
                    link.href = `/search?genre=${encodeURIComponent(tag.id)}`;
                    link.textContent = tag.label;
                    tagsWrap.appendChild(link);
                }
            }
            tagsWrap.hidden = !currentFromWildcard && !hasTags;
        }

        const descWrap = el('detail-desc-wrap');
        const descEl = el('detail-desc');
        const readMoreBtn = el('detail-read-more');
        if (descWrap && descEl && readMoreBtn) {
            if (data.description) {
                descEl.textContent = data.description;
                descEl.classList.add('is-clamped');
                descWrap.hidden = false;
                readMoreBtn.textContent = labels.readMore || 'Read more';
                readMoreBtn.hidden = data.description.length < 220;
            } else {
                descWrap.hidden = true;
            }
        }

        const locationEl = el('detail-location');
        if (locationEl) {
            const parts = [data.address, data.arrondissement].filter(Boolean);
            if (parts.length > 0) {
                locationEl.textContent = parts.join(' · ');
                locationEl.hidden = false;
            } else {
                locationEl.hidden = true;
            }
        }

        const dirLink = el('detail-directions-link');
        if (dirLink) dirLink.href = data.directionsUrl || '#';

        const offLink = el('detail-official-link');
        if (offLink) {
            if (data.officialUrl) {
                offLink.href = data.officialUrl;
                offLink.hidden = false;
            } else {
                offLink.hidden = true;
            }
        }

        const curatePanel = el('detail-curate-panel');
        const curateToggle = el('detail-curate-toggle');
        const curatePin = el('detail-curate-pin');
        if (curatePanel) curatePanel.hidden = true;
        if (curateToggle) {
            curateToggle.classList.remove('active');
            curateToggle.setAttribute('aria-expanded', 'false');
        }
        const curateNoteEn = el('detail-curate-note-en');
        const curateNoteFr = el('detail-curate-note-fr');
        const curateWarn = el('detail-curate-warn');
        if (curatePin) curatePin.checked = Boolean(data.isEditorPick);
        if (curateNoteEn) curateNoteEn.value = data.editorialNoteEn || '';
        if (curateNoteFr) curateNoteFr.value = data.editorialNoteFr || '';
        if (curateWarn) {
            const missingOne = Boolean(data.isEditorPick) && !(
                curateNoteEn && curateNoteEn.value.trim() && curateNoteFr && curateNoteFr.value.trim()
            );
            curateWarn.hidden = !missingOne;
        }

        renderFooterState();

        el('detail-loading').hidden = true;
        el('detail-error').hidden = true;
        el('detail-content').hidden = false;
        el('detail-footer').hidden = false;
    }

    function openDrawerShell() {
        const backdrop = el('detail-backdrop');
        const drawer = el('detail-drawer');
        if (!backdrop || !drawer) return;

        if (drawer.hidden) {
            savedScrollY = window.scrollY;
            document.body.classList.add('drawer-open');
        }

        backdrop.hidden = false;
        drawer.hidden = false;
        void drawer.offsetWidth;
        backdrop.classList.add('open');
        drawer.classList.add('open');
    }

    window.closeDetailDrawer = function () {
        const backdrop = el('detail-backdrop');
        const drawer = el('detail-drawer');
        if (!backdrop || !drawer || drawer.hidden) return;

        backdrop.classList.remove('open');
        drawer.classList.remove('open');
        document.body.classList.remove('drawer-open');

        setTimeout(() => {
            if (!drawer.classList.contains('open')) {
                backdrop.hidden = true;
                drawer.hidden = true;
            }
        }, 240);

        if (typeof savedScrollY === 'number') {
            window.scrollTo({ top: savedScrollY, behavior: 'instant' });
        }
    };

    window.openDetailDrawer = async function (exhibitionId, opts) {
        currentFromWildcard = Boolean(opts && opts.fromWildcard);
        openDrawerShell();

        const scrollBox = el('detail-scroll');
        if (scrollBox) scrollBox.scrollTop = 0;

        if (cache.has(exhibitionId)) {
            renderDetail(cache.get(exhibitionId));
            return;
        }

        el('detail-content').hidden = true;
        el('detail-footer').hidden = true;
        el('detail-error').hidden = true;
        el('detail-loading').hidden = false;

        try {
            const res = await fetch(`/api/exhibition/${encodeURIComponent(exhibitionId)}`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            cache.set(exhibitionId, data);
            renderDetail(data);
        } catch (err) {
            console.error('Failed to load exhibition detail:', err);
            el('detail-loading').hidden = true;
            el('detail-error').hidden = false;
        }
    };

    async function postPriority(exhibitionId, priority, reaction) {
        const res = await fetch('/update-priority', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ exhibitionId, priority, reaction }),
        });
        let payload = null;
        try { payload = await res.json(); } catch { payload = null; }
        if (res.status === 401 || (payload && payload.requiresAuth)) {
            showToastFallback(cfg().labels.loginRequired || 'Sign in to save your list', { showLoginLink: true });
            return { ok: false, requiresAuth: true };
        }
        if (!res.ok || !payload || !payload.success) {
            return { ok: false, requiresAuth: false };
        }
        return { ok: true, payload };
    }

    function wireControls() {
        const backdrop = el('detail-backdrop');
        const closeBtn = el('detail-close-btn');
        if (backdrop) backdrop.addEventListener('click', window.closeDetailDrawer);
        if (closeBtn) closeBtn.addEventListener('click', window.closeDetailDrawer);

        document.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
                const drawer = el('detail-drawer');
                if (drawer && !drawer.hidden) window.closeDetailDrawer();
            }
        });

        const shareBtn = el('detail-share-btn');
        if (shareBtn) {
            shareBtn.addEventListener('click', async () => {
                if (!currentDetail) return;
                const shareUrl = `${window.location.origin}/?show=${encodeURIComponent(currentDetail.id)}`;
                if (navigator.share) {
                    try {
                        await navigator.share({
                            title: currentDetail.title,
                            text: `${currentDetail.title} — ${currentDetail.venueName}`,
                            url: shareUrl,
                        });
                        return;
                    } catch {
                        // User canceled or unsupported — fall through cleanly
                    }
                }
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    try {
                        await navigator.clipboard.writeText(shareUrl);
                        showToastFallback(cfg().labels.linkCopied || 'Link copied');
                    } catch {
                        showToastFallback(shareUrl);
                    }
                } else {
                    showToastFallback(shareUrl);
                }
            });
        }

        const readMoreBtn = el('detail-read-more');
        if (readMoreBtn) {
            readMoreBtn.addEventListener('click', () => {
                const descEl = el('detail-desc');
                if (!descEl) return;
                const clamped = descEl.classList.toggle('is-clamped');
                readMoreBtn.textContent = clamped ? (cfg().labels.readMore || 'Read more') : (cfg().labels.showLess || 'Show less');
            });
        }

        const favBtn = el('detail-fav-venue-btn');
        if (favBtn) {
            favBtn.addEventListener('click', async () => {
                if (!currentDetail) return;
                if (!cfg().isLoggedIn) {
                    showToastFallback(cfg().labels.loginRequired || 'Sign in to save your list', { showLoginLink: true });
                    return;
                }
                const nextFav = !currentDetail.isFavoriteVenue;
                currentDetail.isFavoriteVenue = nextFav;
                renderFavVenue();

                try {
                    const res = await fetch('/toggle-favorite-venue', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ venueId: currentDetail.venueId, isFavorite: nextFav }),
                    });
                    if (!res.ok) throw new Error('Failed');
                    // Invalidate cached entries sharing this venue
                    for (const [k, v] of cache.entries()) {
                        if (v.venueId === currentDetail.venueId) v.isFavoriteVenue = nextFav;
                        cache.set(k, v);
                    }
                } catch {
                    currentDetail.isFavoriteVenue = !nextFav;
                    renderFavVenue();
                    showToastFallback(cfg().labels.error || 'Could not save your change');
                }
            });
        }

        const mustBtn = el('detail-must-see-btn');
        if (mustBtn) {
            mustBtn.addEventListener('click', async () => {
                if (!currentDetail) return;
                if (!cfg().isLoggedIn) {
                    showToastFallback(cfg().labels.loginRequired || 'Sign in to save your list', { showLoginLink: true });
                    return;
                }
                const prev = currentDetail.userPriority;
                const next = prev === 'Must See' ? 'Unprioritized' : 'Must See';
                currentDetail.userPriority = next;
                currentDetail.userReaction = null;
                renderFooterState();

                const result = await postPriority(currentDetail.id, next);
                if (!result.ok) {
                    currentDetail.userPriority = prev;
                    renderFooterState();
                    if (!result.requiresAuth) showToastFallback(cfg().labels.error || 'Could not save your change');
                    return;
                }
                cache.set(currentDetail.id, currentDetail);
                updateBadge(result.payload.mustSeeCount);
                emitUpdate({ exhibitionId: currentDetail.id, priority: next, reaction: null });
            });
        }

        const seenBtn = el('detail-seen-btn');
        if (seenBtn) {
            seenBtn.addEventListener('click', () => {
                if (!currentDetail) return;
                if (!cfg().isLoggedIn) {
                    showToastFallback(cfg().labels.loginRequired || 'Sign in to save your list', { showLoginLink: true });
                    return;
                }
                const seenBar = el('detail-seen-bar');
                if (seenBar) seenBar.hidden = !seenBar.hidden;
            });
        }

        const seenBar = el('detail-seen-bar');
        if (seenBar) {
            seenBar.querySelectorAll('.d-seen-choice').forEach(btn => {
                btn.addEventListener('click', async () => {
                    if (!currentDetail) return;
                    const reaction = btn.dataset.reaction || 'skip';
                    const prevPriority = currentDetail.userPriority;
                    const prevReaction = currentDetail.userReaction;
                    currentDetail.userPriority = 'Seen';
                    currentDetail.userReaction = reaction;
                    renderFooterState();

                    const result = await postPriority(currentDetail.id, 'Seen', reaction);
                    if (!result.ok) {
                        currentDetail.userPriority = prevPriority;
                        currentDetail.userReaction = prevReaction;
                        renderFooterState();
                        if (!result.requiresAuth) showToastFallback(cfg().labels.error || 'Could not save your change');
                        return;
                    }
                    cache.set(currentDetail.id, currentDetail);
                    updateBadge(result.payload.mustSeeCount);
                    emitUpdate({ exhibitionId: currentDetail.id, priority: 'Seen', reaction });
                    window.closeDetailDrawer();
                });
            });
        }

        const ignoreBtn = el('detail-ignore-btn');
        if (ignoreBtn) {
            ignoreBtn.addEventListener('click', async () => {
                if (!currentDetail) return;
                if (!cfg().isLoggedIn) {
                    showToastFallback(cfg().labels.loginRequired || 'Sign in to save your list', { showLoginLink: true });
                    return;
                }
                const targetId = currentDetail.id;
                const prevPriority = currentDetail.userPriority || 'Unprioritized';
                currentDetail.userPriority = 'Ignore';
                currentDetail.userReaction = null;

                const result = await postPriority(targetId, 'Ignore');
                if (!result.ok) {
                    currentDetail.userPriority = prevPriority;
                    if (!result.requiresAuth) showToastFallback(cfg().labels.error || 'Could not save your change');
                    return;
                }
                cache.set(targetId, currentDetail);
                updateBadge(result.payload.mustSeeCount);
                emitUpdate({ exhibitionId: targetId, priority: 'Ignore', reaction: null });
                window.closeDetailDrawer();

                showToastFallback(cfg().labels.hidden || 'Hidden', {
                    actionLabel: cfg().labels.undo || 'Undo',
                    durationMs: 3500,
                    onAction: async function () {
                        const undoRes = await postPriority(targetId, prevPriority);
                        if (undoRes.ok) {
                            const cached = cache.get(targetId);
                            if (cached) {
                                cached.userPriority = prevPriority;
                                cache.set(targetId, cached);
                            }
                            updateBadge(undoRes.payload.mustSeeCount);
                            emitUpdate({ exhibitionId: targetId, priority: prevPriority, reaction: null });
                        }
                    },
                });
            });
        }

        const curateToggle = el('detail-curate-toggle');
        const curatePanel = el('detail-curate-panel');
        if (curateToggle && curatePanel) {
            curateToggle.addEventListener('click', () => {
                const opening = curatePanel.hidden;
                curatePanel.hidden = !opening;
                curateToggle.classList.toggle('active', opening);
                curateToggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
            });
        }

        const curateSave = el('detail-curate-save');
        const updateCurateWarn = () => {
            const pinEl = el('detail-curate-pin');
            const enEl = el('detail-curate-note-en');
            const frEl = el('detail-curate-note-fr');
            const warnEl = el('detail-curate-warn');
            if (!warnEl) return;
            const missingOne = Boolean(pinEl && pinEl.checked) && !(
                enEl && enEl.value.trim() && frEl && frEl.value.trim()
            );
            warnEl.hidden = !missingOne;
        };
        ['detail-curate-pin', 'detail-curate-note-en', 'detail-curate-note-fr'].forEach(id => {
            const field = el(id);
            if (field) {
                field.addEventListener('input', updateCurateWarn);
                field.addEventListener('change', updateCurateWarn);
            }
        });
        if (curateSave) {
            curateSave.addEventListener('click', async () => {
                if (!currentDetail) return;
                const pinEl = el('detail-curate-pin');
                const noteEnEl = el('detail-curate-note-en');
                const noteFrEl = el('detail-curate-note-fr');
                const isEditorPick = Boolean(pinEl && pinEl.checked);
                const editorialNoteEn = noteEnEl ? noteEnEl.value.trim() : '';
                const editorialNoteFr = noteFrEl ? noteFrEl.value.trim() : '';

                try {
                    const res = await fetch('/admin/curate', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            exhibitionId: currentDetail.id,
                            isEditorPick,
                            editorialNoteEn,
                            editorialNoteFr,
                        }),
                    });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    const saved = await res.json();
                    currentDetail.isEditorPick = Boolean(saved.isEditorPick);
                    currentDetail.editorNote = saved.editorNote || null;
                    currentDetail.editorialNoteEn = saved.editorialNoteEn || null;
                    currentDetail.editorialNoteFr = saved.editorialNoteFr || null;
                    cache.set(currentDetail.id, currentDetail);
                    renderDetail(currentDetail);
                    emitUpdate({
                        exhibitionId: currentDetail.id,
                        isEditorPick: currentDetail.isEditorPick,
                        editorNote: currentDetail.editorNote,
                    });
                    showToastFallback(cfg().labels.curateSaved || 'Curation saved', { durationMs: 2500 });
                } catch {
                    showToastFallback(cfg().labels.error || 'Could not save your change');
                }
            });
        }

        // Sync external card updates back into drawer cache
        window.addEventListener('seesome:exhibition-updated', e => {
            const d = e.detail;
            if (!d || !d.exhibitionId) return;
            const cached = cache.get(d.exhibitionId);
            if (cached) {
                if (typeof d.priority === 'string') cached.userPriority = d.priority;
                if ('reaction' in d) cached.userReaction = d.reaction;
                cache.set(d.exhibitionId, cached);
            }
        });

        // Open drawer automatically if linked via ?show=<id>
        const params = new URLSearchParams(window.location.search);
        const showId = params.get('show');
        if (showId) {
            window.openDetailDrawer(showId);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', wireControls);
    } else {
        wireControls();
    }
})();
