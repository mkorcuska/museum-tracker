(function () {
    const boot = window.searchBootstrap;
    if (!boot) return;

    const items = boot.items || [];
    const labels = boot.labels || {};
    const tagLabelById = new Map();
    for (const group of boot.tagGroups || []) {
        for (const tag of group.tags || []) {
            tagLabelById.set(tag.id, tag.label);
        }
    }
    const venueNameById = new Map((boot.venues || []).map(v => [v.id, v.name]));

    const state = {
        q: (boot.initialState && boot.initialState.q) || '',
        quickFilter: (boot.initialState && boot.initialState.filter) || '',
        venueId: (boot.initialState && boot.initialState.venue) || '',
        venueType: 'all', // 'all' | 'museums' | 'galleries'
        status: 'all', // 'all' | 'open' | 'upcoming'
        genre: (boot.initialState && boot.initialState.genre) || '',
        onlyFree: false,
        onlyMajor: false,
        onlyNew: false,
        onlyClosing: false,
        hideSeenIgnored: true,
        sort: (boot.initialState && boot.initialState.sortMode) || 'recommended',
        browsingAll: Boolean(boot.initialState && boot.initialState.browse),
    };

    // Hydrate boolean flags from quickFilter query param
    function applyQuickFilter(key) {
        state.quickFilter = key;
        state.onlyFree = key === 'free';
        state.onlyMajor = key === 'major';
        state.onlyNew = key === 'new';
        state.onlyClosing = key === 'closing';
        if (key === 'open') state.status = 'open';
        if (key === 'galleries') state.venueType = 'galleries';
        if (key === 'all') state.browsingAll = true;
    }

    if (state.quickFilter) {
        applyQuickFilter(state.quickFilter);
    }

    function normalize(str) {
        return String(str || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/['’‘]/g, "'")
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
    }

    function el(id) {
        return document.getElementById(id);
    }

    function hasActiveQueryOrFilter() {
        return Boolean(
            state.browsingAll ||
            state.q.trim() ||
            state.venueId ||
            state.venueType !== 'all' ||
            state.status !== 'all' ||
            state.genre ||
            state.onlyFree ||
            state.onlyMajor ||
            state.onlyNew ||
            state.onlyClosing ||
            !state.hideSeenIgnored
        );
    }

    function countActiveFilters() {
        let count = 0;
        if (state.venueId) count++;
        if (state.venueType !== 'all') count++;
        if (state.status !== 'all') count++;
        if (state.genre) count++;
        if (state.onlyFree) count++;
        if (state.onlyMajor) count++;
        if (state.onlyNew) count++;
        if (state.onlyClosing) count++;
        if (!state.hideSeenIgnored) count++;
        return count;
    }

    function syncUrl() {
        const params = new URLSearchParams();
        if (state.q.trim()) params.set('q', state.q.trim());
        if (state.genre) params.set('genre', state.genre);
        if (state.venueId) params.set('venue', state.venueId);
        if (state.quickFilter && state.quickFilter !== 'all') params.set('filter', state.quickFilter);
        if (state.sort !== 'recommended') params.set('sort', state.sort);
        if (state.browsingAll && !state.q.trim() && !state.genre && !state.venueId && !state.quickFilter) {
            params.set('browse', '1');
        }
        const qs = params.toString();
        const nextUrl = qs ? `/search?${qs}` : '/search';
        window.history.replaceState(null, '', nextUrl);
    }

    function getFilteredSorted() {
        const normQ = normalize(state.q);
        const filtered = items.filter(item => {
            if (state.hideSeenIgnored && (item.userPriority === 'Ignore' || item.userPriority === 'Seen')) {
                return false;
            }
            if (state.venueId && item.venueId !== state.venueId) return false;
            if (state.venueType === 'museums' && item.venueType === 'gallery') return false;
            if (state.venueType === 'galleries' && item.venueType !== 'gallery') return false;
            if (state.status === 'open' && !item.isOpen) return false;
            if (state.status === 'upcoming' && !item.isUpcoming) return false;
            if (state.genre && (!Array.isArray(item.tags) || !item.tags.includes(state.genre))) return false;
            if (state.onlyFree && !item.isFree) return false;
            if (state.onlyMajor && !(item.isHighValueVenue && item.venueType !== 'gallery')) return false;
            if (state.onlyNew && !item.isNew) return false;
            if (state.onlyClosing && !item.isClosingSoon) return false;
            if (normQ && !item.searchText.includes(normQ)) return false;
            return true;
        });

        filtered.sort((a, b) => {
            if (state.sort === 'az') return a.title.localeCompare(b.title);
            if (state.sort === 'newest') return b.startMs - a.startMs;
            if (state.sort === 'closing_soonest') {
                if (a.endDateEstimated !== b.endDateEstimated) return a.endDateEstimated ? 1 : -1;
                return a.endMs - b.endMs;
            }
            if (b.recommendedScore !== a.recommendedScore) return b.recommendedScore - a.recommendedScore;
            return a.endMs - b.endMs;
        });

        return filtered;
    }

    function buildRowNode(item) {
        const row = document.createElement('div');
        row.className = 'compact-row';
        row.dataset.exhibitionId = item.id;
        row.dataset.priority = item.userPriority || 'Unprioritized';

        const link = document.createElement('a');
        link.className = 'compact-row-link';
        link.href = `/?show=${encodeURIComponent(item.id)}`;
        link.addEventListener('click', e => {
            e.preventDefault();
            if (window.openDetailDrawer) window.openDetailDrawer(item.id);
        });

        const thumb = document.createElement('div');
        thumb.className = 'compact-thumb';
        thumb.style.background = item.placeholderGradient || '';
        if (item.coverUrl) {
            const img = document.createElement('img');
            img.src = item.coverUrl;
            img.alt = item.title;
            img.loading = 'lazy';
            img.onerror = function () { img.style.display = 'none'; };
            thumb.appendChild(img);
        }

        const info = document.createElement('div');
        info.className = 'compact-info';

        const title = document.createElement('div');
        title.className = 'compact-title';
        title.textContent = item.title;
        info.appendChild(title);

        const meta = document.createElement('div');
        meta.className = 'compact-meta';
        meta.textContent = item.arrondissement ? `${item.venueName} · ${item.arrondissement}` : item.venueName;
        info.appendChild(meta);

        const bottomMeta = document.createElement('div');
        bottomMeta.className = 'compact-bottom-line';

        const date = document.createElement('span');
        date.className = `compact-date${item.isClosingSoon ? ' is-urgent' : ''}`;
        date.textContent = item.dateText;
        bottomMeta.appendChild(date);

        if (item.pill && item.pill.text) {
            const pill = document.createElement('span');
            pill.className = `compact-pill d-pill-${item.pill.variant}`;
            pill.textContent = item.pill.text;
            bottomMeta.appendChild(pill);
        }

        if (item.userPriority === 'Seen') {
            const seenMark = document.createElement('span');
            seenMark.className = 'compact-seen-mark';
            seenMark.textContent = `✓ ${labels.seen || 'Seen'}`;
            bottomMeta.appendChild(seenMark);
        }

        info.appendChild(bottomMeta);
        link.appendChild(thumb);
        link.appendChild(info);

        const star = document.createElement('button');
        star.type = 'button';
        const isMustSee = item.userPriority === 'Must See';
        star.className = `compact-star-btn${isMustSee ? ' active' : ''}`;
        star.dataset.action = 'must-see';
        star.setAttribute('aria-pressed', isMustSee ? 'true' : 'false');
        star.setAttribute('aria-label', isMustSee ? (labels.onList || 'On List') : (labels.mustSee || 'List'));
        star.textContent = isMustSee ? '✓' : '+';
        star.addEventListener('click', () => {
            if (window.toggleMustSee) window.toggleMustSee(item.id, star);
        });

        row.appendChild(link);
        row.appendChild(star);
        return row;
    }

    function renderActiveChips() {
        const wrap = el('search-active-chips');
        if (!wrap) return;
        wrap.innerHTML = '';

        const chips = [];
        if (state.genre) chips.push({ label: tagLabelById.get(state.genre) || state.genre, clear: () => { state.genre = ''; } });
        if (state.venueId) chips.push({ label: venueNameById.get(state.venueId) || state.venueId, clear: () => { state.venueId = ''; } });
        if (state.onlyClosing) chips.push({ label: labels.closingSoon || 'Closing Soon', clear: () => { state.onlyClosing = false; state.quickFilter = ''; } });
        if (state.onlyNew) chips.push({ label: labels.newOpening || 'New & Opening', clear: () => { state.onlyNew = false; state.quickFilter = ''; } });
        if (state.onlyMajor) chips.push({ label: labels.topVenues || 'Top Venues', clear: () => { state.onlyMajor = false; state.quickFilter = ''; } });
        if (state.onlyFree) chips.push({ label: labels.free || 'Free', clear: () => { state.onlyFree = false; state.quickFilter = ''; } });
        if (state.venueType === 'galleries') chips.push({ label: labels.galleries || 'Galleries', clear: () => { state.venueType = 'all'; state.quickFilter = ''; } });
        if (state.venueType === 'museums') chips.push({ label: labels.museums || 'Museums', clear: () => { state.venueType = 'all'; } });
        if (state.status === 'open') chips.push({ label: labels.openNow || 'Open Now', clear: () => { state.status = 'all'; state.quickFilter = ''; } });
        if (state.status === 'upcoming') chips.push({ label: labels.upcoming || 'Upcoming', clear: () => { state.status = 'all'; } });

        if (chips.length === 0) {
            wrap.hidden = true;
            return;
        }

        for (const c of chips) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'filter-chip active';
            btn.textContent = `${c.label} ×`;
            btn.addEventListener('click', () => {
                c.clear();
                render();
            });
            wrap.appendChild(btn);
        }

        const clearAll = document.createElement('button');
        clearAll.type = 'button';
        clearAll.className = 'filter-chip';
        clearAll.textContent = labels.clearFilters || 'Clear filters';
        clearAll.addEventListener('click', resetAllFilters);
        wrap.appendChild(clearAll);

        wrap.hidden = false;
    }

    function render() {
        const clearBtn = el('search-clear-btn');
        if (clearBtn) clearBtn.hidden = !state.q;

        const sortEl = el('search-sort-select');
        if (sortEl) sortEl.value = state.sort;

        const showingResults = hasActiveQueryOrFilter();
        el('search-zero-state').hidden = showingResults;
        el('search-results-state').hidden = !showingResults;

        const badge = el('search-filter-badge');
        const activeFilterCount = countActiveFilters();
        if (badge) {
            badge.textContent = String(activeFilterCount);
            badge.hidden = activeFilterCount === 0;
        }

        syncUrl();
        if (!showingResults) return;

        renderActiveChips();
        const results = getFilteredSorted();
        el('search-count').textContent = (labels.resultsCount || '{n} exhibitions').replace('{n}', String(results.length));

        const list = el('search-results-list');
        const empty = el('search-empty');
        list.innerHTML = '';

        if (results.length === 0) {
            empty.hidden = false;
            return;
        }
        empty.hidden = true;
        const frag = document.createDocumentFragment();
        for (const item of results) {
            frag.appendChild(buildRowNode(item));
        }
        list.appendChild(frag);
    }

    function resetAllFilters() {
        state.q = '';
        state.quickFilter = '';
        state.venueId = '';
        state.venueType = 'all';
        state.status = 'all';
        state.genre = '';
        state.onlyFree = false;
        state.onlyMajor = false;
        state.onlyNew = false;
        state.onlyClosing = false;
        state.hideSeenIgnored = true;
        state.browsingAll = false;
        const input = el('search-input');
        if (input) input.value = '';
        render();
    }

    // Filter sheet controls
    let draft = null;

    function syncSheetUI() {
        if (!draft) return;
        el('filter-venue-select').value = draft.venueId;
        el('filter-hide-seen').checked = draft.hideSeenIgnored;

        el('filter-venue-type').querySelectorAll('.seg-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === draft.venueType);
        });
        el('filter-status').querySelectorAll('.seg-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === draft.status);
        });
        el('filter-genre-pills').querySelectorAll('.filter-chip').forEach(b => {
            b.classList.toggle('active', b.dataset.value === draft.genre);
        });
    }

    function openFilterSheet() {
        draft = {
            venueId: state.venueId,
            venueType: state.venueType,
            status: state.status,
            genre: state.genre,
            hideSeenIgnored: state.hideSeenIgnored,
        };
        syncSheetUI();
        const backdrop = el('filter-backdrop');
        const sheet = el('filter-sheet');
        backdrop.hidden = false;
        sheet.hidden = false;
        void sheet.offsetWidth;
        backdrop.classList.add('open');
        sheet.classList.add('open');
    }

    function closeFilterSheet() {
        const backdrop = el('filter-backdrop');
        const sheet = el('filter-sheet');
        backdrop.classList.remove('open');
        sheet.classList.remove('open');
        setTimeout(() => {
            if (!sheet.classList.contains('open')) {
                backdrop.hidden = true;
                sheet.hidden = true;
            }
        }, 220);
    }

    function init() {
        const input = el('search-input');
        if (input) {
            input.addEventListener('input', () => {
                state.q = input.value;
                render();
            });
            // Gentle auto-focus only on zero-query fresh tab visit on desktop
            if (!hasActiveQueryOrFilter() && window.innerWidth >= 640) {
                input.focus();
            }
        }

        el('search-clear-btn').addEventListener('click', () => {
            state.q = '';
            input.value = '';
            input.focus();
            render();
        });

        document.querySelectorAll('[data-quick-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                applyQuickFilter(btn.dataset.quickFilter);
                state.browsingAll = true;
                render();
            });
        });

        document.querySelectorAll('.search-genre-tile').forEach(btn => {
            btn.addEventListener('click', () => {
                state.genre = btn.dataset.genre || '';
                state.browsingAll = true;
                render();
            });
        });

        el('search-show-all-btn').addEventListener('click', () => {
            state.browsingAll = true;
            render();
        });

        el('search-sort-select').addEventListener('change', e => {
            state.sort = e.target.value;
            render();
        });

        el('search-empty-clear-btn').addEventListener('click', resetAllFilters);

        el('search-filter-btn').addEventListener('click', openFilterSheet);
        el('filter-backdrop').addEventListener('click', closeFilterSheet);
        el('filter-close-btn').addEventListener('click', closeFilterSheet);

        el('filter-venue-select').addEventListener('change', e => {
            if (draft) draft.venueId = e.target.value;
        });
        el('filter-hide-seen').addEventListener('change', e => {
            if (draft) draft.hideSeenIgnored = e.target.checked;
        });
        el('filter-venue-type').querySelectorAll('.seg-btn').forEach(b => {
            b.addEventListener('click', () => {
                if (!draft) return;
                draft.venueType = b.dataset.value;
                syncSheetUI();
            });
        });
        el('filter-status').querySelectorAll('.seg-btn').forEach(b => {
            b.addEventListener('click', () => {
                if (!draft) return;
                draft.status = b.dataset.value;
                syncSheetUI();
            });
        });
        el('filter-genre-pills').querySelectorAll('.filter-chip').forEach(b => {
            b.addEventListener('click', () => {
                if (!draft) return;
                draft.genre = draft.genre === b.dataset.value ? '' : b.dataset.value;
                syncSheetUI();
            });
        });

        el('filter-reset-btn').addEventListener('click', () => {
            draft = {
                venueId: '',
                venueType: 'all',
                status: 'all',
                genre: '',
                hideSeenIgnored: true,
            };
            syncSheetUI();
        });

        el('filter-apply-btn').addEventListener('click', () => {
            if (draft) {
                state.venueId = draft.venueId;
                state.venueType = draft.venueType;
                state.status = draft.status;
                state.genre = draft.genre;
                state.hideSeenIgnored = draft.hideSeenIgnored;
                state.quickFilter = '';
                state.onlyFree = false;
                state.onlyMajor = false;
                state.onlyNew = false;
                state.onlyClosing = false;
                state.browsingAll = true;
            }
            closeFilterSheet();
            render();
        });

        // Keep Search list live-synced when Detail Drawer or star button updates an exhibition
        window.addEventListener('seesome:exhibition-updated', e => {
            const d = e.detail;
            if (!d || !d.exhibitionId) return;
            const target = items.find(i => i.id === d.exhibitionId);
            if (!target) return;
            if (typeof d.priority === 'string') target.userPriority = d.priority;
            if ('reaction' in d) target.userReaction = d.reaction;
            if (typeof d.isEditorPick === 'boolean') target.isEditorPick = d.isEditorPick;
            if (hasActiveQueryOrFilter()) render();
        });

        render();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
