(function () {
    let prefsData = null;
    let activeTab = 'venues';
    let hasDirtyChanges = false;
    let savedScrollY = 0;

    function cfg() {
        return window.prefConfig || { isLoggedIn: false, labels: {} };
    }

    function el(id) {
        return document.getElementById(id);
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

    function showToast(msg, showLogin) {
        const toast = el('discover-toast');
        const textEl = el('discover-toast-text');
        const actionBtn = el('discover-toast-action');
        const linkEl = el('discover-toast-link');
        if (!toast || !textEl) return;
        textEl.textContent = msg;
        if (actionBtn) actionBtn.hidden = true;
        if (linkEl) linkEl.hidden = !showLogin;
        toast.hidden = false;
        void toast.offsetWidth;
        toast.classList.add('show');
        clearTimeout(window.__prefToastTimer);
        window.__prefToastTimer = setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => {
                if (!toast.classList.contains('show')) toast.hidden = true;
            }, 200);
        }, 3500);
    }

    function getCounts() {
        if (!prefsData) return { venues: 0, genres: 0 };
        const venues = (prefsData.allVenues || []).filter(v => v.isFavorite).length;
        const genres = (prefsData.tagGroups || []).reduce(
            (sum, g) => sum + (g.tags || []).filter(t => t.isSelected).length,
            0
        );
        return { venues, genres };
    }

    function updateSummary() {
        const sumEl = el('pref-summary');
        if (!sumEl) return;
        const { venues, genres } = getCounts();
        const template = cfg().labels.summary || '{v} venues · {g} genres';
        sumEl.textContent = template.replace('{v}', String(venues)).replace('{g}', String(genres));
    }

    function switchTab(tab) {
        activeTab = tab === 'genres' ? 'genres' : 'venues';
        document.querySelectorAll('[data-pref-tab]').forEach(btn => {
            const isActive = btn.dataset.prefTab === activeTab;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });
        if (prefsData) {
            el('pref-panel-venues').hidden = activeTab !== 'venues';
            el('pref-panel-genres').hidden = activeTab !== 'genres';
        }
    }

    function makeVenueTile(venue) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `pref-venue-tile${venue.isFavorite ? ' active' : ''}`;
        btn.dataset.venueId = venue.id;
        btn.setAttribute('aria-pressed', venue.isFavorite ? 'true' : 'false');

        const name = document.createElement('span');
        name.className = 'pref-venue-name';
        name.textContent = venue.name;
        btn.appendChild(name);

        const right = document.createElement('span');
        right.className = 'pref-venue-right';
        right.textContent = venue.isFavorite ? '♥' : (venue.activeCount > 0 ? String(venue.activeCount) : '+');
        btn.appendChild(right);

        btn.addEventListener('click', () => toggleVenue(venue));
        return btn;
    }

    function renderVenues() {
        if (!prefsData) return;
        const searchInput = el('pref-venue-search');
        const clearBtn = el('pref-venue-clear');
        const q = searchInput ? searchInput.value : '';
        const normQ = normalize(q);
        if (clearBtn) clearBtn.hidden = !q;

        const defaultWrap = el('pref-venues-default');
        const resultsWrap = el('pref-venues-search-results');

        if (normQ) {
            defaultWrap.hidden = true;
            resultsWrap.hidden = false;
            const list = el('pref-search-list');
            const empty = el('pref-venues-empty');
            list.innerHTML = '';

            const matches = (prefsData.allVenues || []).filter(v => normalize(v.name).includes(normQ));
            if (matches.length === 0) {
                empty.hidden = false;
                return;
            }
            empty.hidden = true;
            const frag = document.createDocumentFragment();
            for (const v of matches) frag.appendChild(makeVenueTile(v));
            list.appendChild(frag);
            return;
        }

        defaultWrap.hidden = false;
        resultsWrap.hidden = true;

        const otherFavWrap = el('pref-other-fav-wrap');
        const otherFavList = el('pref-other-fav-list');
        const curatedIds = new Set((prefsData.curatedVenues || []).map(v => v.id));
        const otherFavs = (prefsData.allVenues || []).filter(v => v.isFavorite && !curatedIds.has(v.id));

        if (otherFavs.length > 0) {
            otherFavList.innerHTML = '';
            for (const v of otherFavs) {
                const pill = document.createElement('button');
                pill.type = 'button';
                pill.className = 'pref-genre-pill active';
                pill.textContent = `♥ ${v.name}`;
                pill.addEventListener('click', () => toggleVenue(v));
                otherFavList.appendChild(pill);
            }
            otherFavWrap.hidden = false;
        } else {
            otherFavWrap.hidden = true;
        }

        const grid = el('pref-curated-grid');
        grid.innerHTML = '';
        const frag = document.createDocumentFragment();
        for (const v of prefsData.curatedVenues || []) frag.appendChild(makeVenueTile(v));
        grid.appendChild(frag);
    }

    function renderGenres() {
        if (!prefsData) return;
        const container = el('pref-genres-groups');
        container.innerHTML = '';

        for (const group of prefsData.tagGroups || []) {
            const section = document.createElement('div');
            section.className = 'pref-genre-group';

            const label = document.createElement('div');
            label.className = 'search-genre-group-label';
            label.textContent = group.label;
            section.appendChild(label);

            const wrap = document.createElement('div');
            wrap.className = 'pref-pill-wrap';
            for (const tag of group.tags || []) {
                const pill = document.createElement('button');
                pill.type = 'button';
                pill.className = `pref-genre-pill${tag.isSelected ? ' active' : ''}`;
                pill.dataset.tagId = tag.id;
                pill.setAttribute('aria-pressed', tag.isSelected ? 'true' : 'false');
                pill.textContent = tag.label;
                pill.addEventListener('click', () => toggleTag(tag));
                wrap.appendChild(pill);
            }
            section.appendChild(wrap);
            container.appendChild(section);
        }
    }

    async function toggleVenue(venue) {
        if (!cfg().isLoggedIn) {
            showToast(cfg().labels.loginRequired || 'Sign in to save your list', true);
            return;
        }
        const prev = venue.isFavorite;
        venue.isFavorite = !prev;
        renderVenues();
        updateSummary();

        try {
            const res = await fetch('/toggle-favorite-venue', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ venueId: venue.id, isFavorite: venue.isFavorite }),
            });
            if (res.status === 401) {
                venue.isFavorite = prev;
                renderVenues();
                updateSummary();
                showToast(cfg().labels.loginRequired || 'Sign in to save your list', true);
                return;
            }
            if (!res.ok) throw new Error('Failed');
            hasDirtyChanges = true;
        } catch {
            venue.isFavorite = prev;
            renderVenues();
            updateSummary();
            showToast(cfg().labels.error || 'Could not save your change', false);
        }
    }

    async function toggleTag(tag) {
        if (!cfg().isLoggedIn) {
            showToast(cfg().labels.loginRequired || 'Sign in to save your list', true);
            return;
        }
        const prev = tag.isSelected;
        tag.isSelected = !prev;
        renderGenres();
        updateSummary();

        try {
            const res = await fetch('/api/preferences/tag', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tag: tag.id, selected: tag.isSelected }),
            });
            if (res.status === 401) {
                tag.isSelected = prev;
                renderGenres();
                updateSummary();
                showToast(cfg().labels.loginRequired || 'Sign in to save your list', true);
                return;
            }
            if (!res.ok) throw new Error('Failed');
            hasDirtyChanges = true;
        } catch {
            tag.isSelected = prev;
            renderGenres();
            updateSummary();
            showToast(cfg().labels.error || 'Could not save your change', false);
        }
    }

    window.closePreferencesModal = function () {
        const backdrop = el('pref-backdrop');
        const modal = el('pref-modal');
        if (!backdrop || !modal || modal.hidden) return;

        backdrop.classList.remove('open');
        modal.classList.remove('open');
        document.body.classList.remove('drawer-open');

        setTimeout(() => {
            if (!modal.classList.contains('open')) {
                backdrop.hidden = true;
                modal.hidden = true;
            }
        }, 220);

        if (typeof savedScrollY === 'number') {
            window.scrollTo({ top: savedScrollY, behavior: 'instant' });
        }

        if (prefsData) {
            const { venues, genres } = getCounts();
            const selectedTags = [];
            for (const g of prefsData.tagGroups || []) {
                for (const t of g.tags || []) {
                    if (t.isSelected) selectedTags.push(t);
                }
            }
            window.dispatchEvent(new CustomEvent('seesome:preferences-updated', {
                detail: { venueCount: venues, genreCount: genres, selectedTags },
            }));
        }

        if (hasDirtyChanges && window.location.pathname === '/') {
            hasDirtyChanges = false;
            window.location.reload();
        }
    };

    window.openPreferencesModal = async function (initialTab) {
        const backdrop = el('pref-backdrop');
        const modal = el('pref-modal');
        if (!backdrop || !modal) return;

        if (modal.hidden) {
            savedScrollY = window.scrollY;
            document.body.classList.add('drawer-open');
        }

        switchTab(initialTab || 'venues');
        backdrop.hidden = false;
        modal.hidden = false;
        void modal.offsetWidth;
        backdrop.classList.add('open');
        modal.classList.add('open');

        if (prefsData) {
            renderVenues();
            renderGenres();
            updateSummary();
            el('pref-panel-venues').hidden = activeTab !== 'venues';
            el('pref-panel-genres').hidden = activeTab !== 'genres';
            return;
        }

        el('pref-loading').hidden = false;
        el('pref-error').hidden = true;
        el('pref-panel-venues').hidden = true;
        el('pref-panel-genres').hidden = true;

        try {
            const res = await fetch('/api/preferences');
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            prefsData = await res.json();
            el('pref-loading').hidden = true;
            renderVenues();
            renderGenres();
            updateSummary();
            el('pref-panel-venues').hidden = activeTab !== 'venues';
            el('pref-panel-genres').hidden = activeTab !== 'genres';
        } catch (err) {
            console.error('Failed to load preferences:', err);
            el('pref-loading').hidden = true;
            el('pref-error').hidden = false;
        }
    };

    function init() {
        const backdrop = el('pref-backdrop');
        const closeBtn = el('pref-close-btn');
        const doneBtn = el('pref-done-btn');
        if (backdrop) backdrop.addEventListener('click', window.closePreferencesModal);
        if (closeBtn) closeBtn.addEventListener('click', window.closePreferencesModal);
        if (doneBtn) doneBtn.addEventListener('click', window.closePreferencesModal);

        document.querySelectorAll('[data-pref-tab]').forEach(btn => {
            btn.addEventListener('click', () => switchTab(btn.dataset.prefTab));
        });

        const searchInput = el('pref-venue-search');
        const clearBtn = el('pref-venue-clear');
        if (searchInput) {
            searchInput.addEventListener('input', renderVenues);
        }
        if (clearBtn && searchInput) {
            clearBtn.addEventListener('click', () => {
                searchInput.value = '';
                searchInput.focus();
                renderVenues();
            });
        }

        document.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
                const modal = el('pref-modal');
                if (modal && !modal.hidden) window.closePreferencesModal();
            }
        });

        // Auto-open if navigated with #venues or #genres
        const hash = window.location.hash;
        if (hash === '#venues') {
            window.openPreferencesModal('venues');
        } else if (hash === '#genres') {
            window.openPreferencesModal('genres');
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
