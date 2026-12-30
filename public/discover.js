(function () {
    const seenTimers = new Map();
    let toastTimer = null;

    function getConfig() {
        return window.discoverConfig || { isLoggedIn: false, labels: {} };
    }

    function updateMyListBadge(count) {
        const badge = document.getElementById('nav-mylist-badge');
        if (!badge || typeof count !== 'number') return;
        badge.textContent = String(count);
        badge.classList.toggle('hidden', count <= 0);
    }

    function showToast(message, options) {
        const toast = document.getElementById('discover-toast');
        const textEl = document.getElementById('discover-toast-text');
        const actionBtn = document.getElementById('discover-toast-action');
        const linkEl = document.getElementById('discover-toast-link');
        if (!toast || !textEl) return;

        if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = null;
        }

        textEl.textContent = message;

        if (actionBtn) {
            if (options && options.actionLabel && typeof options.onAction === 'function') {
                actionBtn.textContent = options.actionLabel;
                actionBtn.hidden = false;
                actionBtn.onclick = function () {
                    hideToast();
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
        // Force reflow so transition animates smoothly
        void toast.offsetWidth;
        toast.classList.add('show');

        const durationMs = (options && options.durationMs) || 3500;
        toastTimer = setTimeout(hideToast, durationMs);
    }

    function hideToast() {
        const toast = document.getElementById('discover-toast');
        if (!toast) return;
        toast.classList.remove('show');
        setTimeout(() => {
            if (!toast.classList.contains('show')) {
                toast.hidden = true;
            }
        }, 200);
    }

    function promptLogin() {
        const labels = getConfig().labels || {};
        showToast(labels.loginRequired || 'Sign in to save your list', {
            showLoginLink: true,
            durationMs: 4000,
        });
    }

    function getMatchingCards(exhibitionId) {
        return Array.from(
            document.querySelectorAll(`[data-exhibition-id="${CSS.escape(exhibitionId)}"]`)
        );
    }

    function setCardMustSeeUI(card, isMustSee) {
        const labels = getConfig().labels || {};
        card.dataset.priority = isMustSee ? 'Must See' : 'Unprioritized';

        const btn = card.querySelector('[data-action="must-see"]');
        if (!btn) return;
        btn.classList.toggle('active', isMustSee);
        btn.setAttribute('aria-pressed', isMustSee ? 'true' : 'false');

        const iconEl = btn.querySelector('.d-btn-star');
        if (iconEl) {
            iconEl.textContent = isMustSee ? '✓' : '+';
        }

        const labelEl = btn.querySelector('.d-btn-label');
        if (labelEl) {
            labelEl.textContent = isMustSee
                ? (labels.onList || 'On List')
                : (labels.mustSee || 'List');
        } else {
            btn.textContent = isMustSee ? '✓' : '+';
            btn.setAttribute('aria-label', isMustSee
                ? (labels.onList || 'On List')
                : (labels.mustSee || 'List'));
        }
    }

    function collapseCards(cards) {
        cards.forEach(card => {
            card.classList.add('is-collapsing');
            setTimeout(() => {
                card.classList.add('is-collapsed');
            }, 220);
        });
    }

    function restoreCards(cards) {
        cards.forEach(card => {
            card.classList.remove('is-collapsed');
            void card.offsetWidth;
            card.classList.remove('is-collapsing');
        });
    }

    async function postPriority(exhibitionId, priority, reaction) {
        const response = await fetch('/update-priority', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ exhibitionId, priority, reaction }),
        });

        let payload = null;
        try {
            payload = await response.json();
        } catch {
            payload = null;
        }

        if (response.status === 401 || (payload && payload.requiresAuth)) {
            promptLogin();
            return { ok: false, requiresAuth: true };
        }
        if (!response.ok || !payload || !payload.success) {
            return { ok: false, requiresAuth: false };
        }
        return { ok: true, payload };
    }

    window.toggleMustSee = async function (exhibitionId, button) {
        if (!getConfig().isLoggedIn) {
            promptLogin();
            return;
        }

        const cards = getMatchingCards(exhibitionId);
        const currentlyMustSee = button.classList.contains('active');
        const nextIsMustSee = !currentlyMustSee;
        const nextPriority = nextIsMustSee ? 'Must See' : 'Unprioritized';

        // Optimistic update in place — preserve exact scroll position
        cards.forEach(card => setCardMustSeeUI(card, nextIsMustSee));

        const result = await postPriority(exhibitionId, nextPriority);
        if (!result.ok) {
            cards.forEach(card => setCardMustSeeUI(card, currentlyMustSee));
            if (!result.requiresAuth) {
                showToast((getConfig().labels && getConfig().labels.error) || 'Could not save your change');
            }
            return;
        }

        if (result.payload && typeof result.payload.mustSeeCount === 'number') {
            updateMyListBadge(result.payload.mustSeeCount);
        }
    };

    window.openSeenPrompt = function (exhibitionId, button) {
        if (!getConfig().isLoggedIn) {
            promptLogin();
            return;
        }

        const card = button.closest('.d-card');
        if (!card) return;

        const actions = card.querySelector('.d-card-actions');
        const seenBar = card.querySelector('.d-seen-bar');
        if (!actions || !seenBar) return;

        actions.hidden = true;
        seenBar.hidden = false;

        if (seenTimers.has(exhibitionId)) {
            clearTimeout(seenTimers.get(exhibitionId));
        }

        const timer = setTimeout(() => {
            window.submitSeen(exhibitionId, 'skip');
        }, 4000);
        seenTimers.set(exhibitionId, timer);
    };

    window.submitSeen = async function (exhibitionId, reaction) {
        if (seenTimers.has(exhibitionId)) {
            clearTimeout(seenTimers.get(exhibitionId));
            seenTimers.delete(exhibitionId);
        }

        const cards = getMatchingCards(exhibitionId);
        const prevPriority = (cards[0] && cards[0].dataset.priority) || 'Unprioritized';

        // Hide the card cleanly from Discover
        collapseCards(cards);

        const result = await postPriority(exhibitionId, 'Seen', reaction);
        if (!result.ok) {
            restoreCards(cards);
            cards.forEach(card => {
                const actions = card.querySelector('.d-card-actions');
                const seenBar = card.querySelector('.d-seen-bar');
                if (actions) actions.hidden = false;
                if (seenBar) seenBar.hidden = true;
                setCardMustSeeUI(card, prevPriority === 'Must See');
            });
            if (!result.requiresAuth) {
                showToast((getConfig().labels && getConfig().labels.error) || 'Could not save your change');
            }
            return;
        }

        if (result.payload && typeof result.payload.mustSeeCount === 'number') {
            updateMyListBadge(result.payload.mustSeeCount);
        }
    };

    window.ignoreExhibition = async function (exhibitionId) {
        if (!getConfig().isLoggedIn) {
            promptLogin();
            return;
        }

        const labels = getConfig().labels || {};
        const cards = getMatchingCards(exhibitionId);
        const prevPriority = (cards[0] && cards[0].dataset.priority) || 'Unprioritized';

        collapseCards(cards);

        const result = await postPriority(exhibitionId, 'Ignore');
        if (!result.ok) {
            restoreCards(cards);
            if (!result.requiresAuth) {
                showToast(labels.error || 'Could not save your change');
            }
            return;
        }

        if (result.payload && typeof result.payload.mustSeeCount === 'number') {
            updateMyListBadge(result.payload.mustSeeCount);
        }

        showToast(labels.hidden || 'Hidden', {
            actionLabel: labels.undo || 'Undo',
            durationMs: 3500,
            onAction: async function () {
                restoreCards(cards);
                const undoResult = await postPriority(exhibitionId, prevPriority);
                if (undoResult.ok && undoResult.payload && typeof undoResult.payload.mustSeeCount === 'number') {
                    updateMyListBadge(undoResult.payload.mustSeeCount);
                }
            },
        });
    };

    window.addEventListener('seesome:exhibition-updated', function (e) {
        const d = e.detail;
        if (!d || !d.exhibitionId || typeof d.priority !== 'string') return;
        const cards = getMatchingCards(d.exhibitionId);
        if (cards.length === 0) return;

        if (d.priority === 'Seen' || d.priority === 'Ignore') {
            collapseCards(cards);
        } else {
            restoreCards(cards);
            cards.forEach(card => setCardMustSeeUI(card, d.priority === 'Must See'));
        }
    });
})();
