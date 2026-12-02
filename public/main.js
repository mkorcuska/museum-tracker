/**
 * Cycles through the available priorities for an exhibition and updates the server.
 * The sequence is: Unprioritized -> Must See -> Recommended -> Nice to See -> Ignore -> Attended -> Unprioritized
 * @param {Event} event - The click event.
 * @param {string} exhibitionId - The ID of the exhibition to update.
 * @param {HTMLElement} button - The button element that was clicked.
 */
async function cyclePriority(event, exhibitionId, button) {
    event.preventDefault();
    event.stopPropagation();

    const priorities = window.appConfig && window.appConfig.priorities;
    if (!priorities || priorities.length === 0) return;

    let currentPriority = button.dataset.current || 'Unprioritized';
    let currentIndex = priorities.findIndex(p => p.toLowerCase() === currentPriority.toLowerCase().trim());
    if (currentIndex === -1) currentIndex = 0;

    const nextIndex = (currentIndex + 1) % priorities.length;
    const newPriority = priorities[nextIndex];

    // --- UI Update (Optimistic) ---
    const oldClass = currentPriority.replace(/\s+/g, '-').toLowerCase();
    const newClass = newPriority.replace(/\s+/g, '-').toLowerCase();
    
    button.classList.remove(oldClass);
    button.classList.add(newClass);
    button.textContent = (window.appConfig && window.appConfig.translations && window.appConfig.translations[newPriority]) || newPriority;
    button.dataset.current = newPriority;

    const card = button.closest('.card');
    if (card) {
        card.dataset.priority = newPriority;
    }

    // --- Server Update ---
    try {
        const response = await fetch('/update-priority', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                exhibitionId: exhibitionId,
                priority: newPriority,
            }),
        });

        if (!response.ok) {
            throw new Error('Server responded with an error.');
        }
        console.log(`Priority for ${exhibitionId} updated to ${newPriority}`);

    } catch (error) {
        console.error('Failed to update priority:', error);
        // Revert UI on failure
        button.classList.remove(newClass);
        button.classList.add(oldClass);
        button.textContent = (window.appConfig && window.appConfig.translations && window.appConfig.translations[currentPriority]) || currentPriority;
        button.dataset.current = currentPriority;
        if (card) {
            card.dataset.priority = currentPriority;
        }
        alert('Could not save your preference. Please try again.');
    }
}

/**
 * Applies a filter to the exhibition cards and updates the UI.
 * @param {string} filterValue - The filter to apply ('All', 'Must See', 'New This Week', etc.)
 * @param {HTMLElement} buttonElement - The button that was clicked.
 */
function applyFilter(filterValue, buttonElement) {
    // Update active state of filter buttons
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    if (buttonElement) {
        buttonElement.classList.add('active');
    }

    let visibleCount = 0;
    document.querySelectorAll('.card').forEach(card => {
        let show = false;
        
        if (filterValue === 'All' || !filterValue) {
            show = true;
        } else if (filterValue === 'New This Week') {
            show = card.dataset.isNew === 'true';
        } else if (filterValue === 'Closing Soon') {
            show = card.dataset.isClosingSoon === 'true';
        } else if (filterValue === 'High Value') {
            show = card.dataset.isHighValue === 'true';
        } else if (filterValue === 'Free') {
            show = card.dataset.isFree === 'true';
        } else {
            show = card.dataset.priority === filterValue;
        }

        if (show) {
            card.style.display = '';
            // If it's a past exhibition, the .inactive CSS class might still hide it. Force it visible.
            if (card.classList.contains('inactive')) {
                card.style.display = 'flex';
            }
            visibleCount++;
        } else {
            card.style.display = 'none';
        }
    });

    // Update the total count text
    const countEl = document.getElementById('exhibition-count');
    if (countEl) countEl.textContent = visibleCount;

    // Manage the empty state UI
    const emptyState = document.getElementById('empty-state');
    if (emptyState) {
        emptyState.style.display = visibleCount === 0 ? 'block' : 'none';
        
        if (visibleCount === 0) {
            const isLoggedIn = window.appConfig && window.appConfig.isLoggedIn;
            const emptyGeneric = document.getElementById('empty-state-generic');
            const emptyLogin = document.getElementById('empty-state-login');
            
            if (emptyGeneric) emptyGeneric.style.display = isLoggedIn ? 'block' : 'none';
            if (emptyLogin) emptyLogin.style.display = isLoggedIn ? 'none' : 'block';
        }
    }
}

/**
 * Toggles the favorite status of a venue and updates the server.
 * @param {Event} event - The click event.
 * @param {HTMLElement} element - The heart icon element that was clicked.
 */
async function toggleVenueFavorite(event, element) {
    event.preventDefault();
    event.stopPropagation();

    const venueId = element.dataset.venueId;
    const isCurrentlyFavorite = element.dataset.isHighValue === 'true';
    const newFavoriteStatus = !isCurrentlyFavorite;

    // --- UI Update (Optimistic) ---
    document.querySelectorAll(`.venue-heart-btn[data-venue-id="${venueId}"]`).forEach(el => {
        el.dataset.isHighValue = newFavoriteStatus.toString();
        el.innerHTML = newFavoriteStatus ? '♥️' : '♡';
        el.style.color = newFavoriteStatus ? '#d73a49' : 'inherit';
    });

    // --- Server Update ---
    try {
        const response = await fetch('/toggle-favorite-venue', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venueId: venueId, isFavorite: newFavoriteStatus }),
        });

        if (!response.ok) throw new Error('Server responded with an error.');
        
        console.log(`Favorite status for venue ${venueId} updated to ${newFavoriteStatus}`);

    } catch (error) {
        console.error('Error toggling favorite venue:', error);
        // Revert UI on failure
        document.querySelectorAll(`.venue-heart-btn[data-venue-id="${venueId}"]`).forEach(el => {
            el.dataset.isHighValue = isCurrentlyFavorite.toString();
            el.innerHTML = isCurrentlyFavorite ? '♥️' : '♡';
            el.style.color = isCurrentlyFavorite ? '#d73a49' : 'inherit';
        });
        alert('Could not save your preference. Please try again.');
    }
}