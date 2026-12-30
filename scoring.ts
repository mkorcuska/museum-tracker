import type { ExhibitionTag } from './tags';
import type { Exhibition, SeenReaction, VenueType } from './types';

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export const SCORING_CONFIG = {
    deltas: {
        favoriteVenue: 4,
        favoriteTag: 3,
        seenLovedVenue: 2,
        seenLovedTag: 2,
        mustSeeVenue: 1.5,
        mustSeeTag: 1.5,
        seenOkayVenue: 0,
        seenOkayTag: 0,
        seenSkipVenue: 0.5,
        seenSkipTag: 0.5,
        ignoreVenue: -0.25,
        ignoreTag: -0.5,
    },
    clamps: {
        venueMin: -2,
        venueMax: 6,
        tagMin: -3,
        tagMax: 6,
        tagSumMin: -5,
        tagSumMax: 7,
    },
    base: {
        highValueVenue: 3,
        editorPick: 3,
        hasImage: 1,
    },
    windows: {
        closingSoonDays: 21,
        newAndOpeningDays: 14,
        preOpeningWindowDays: 5,
        galleryUpcomingDays: 7,
    },
    nudges: {
        closingSoon: 1.5,
        freshness3d: 2,
        freshness7d: 1,
        searchFreshness14d: 1,
    },
    carousel: {
        defaultRowSize: 4 as 4 | 5,
        tier1GallerySoftCap: 2,
        wildcardMinPositiveSignals: 3,
    },
} as const;

export interface ScoringExhibition {
    id: string;
    title: string;
    venueId: string;
    venueName: string;
    isHighValueVenue: boolean;
    venueType: VenueType;
    tier: 1 | 2 | null;
    startDate: Date;
    endDate: Date;
    coverUrl?: string;
    tags: ExhibitionTag[];
    isEditorPick: boolean;
    editorNote?: string;
    vernissageStart?: Date;
    vernissageEnd?: Date;
    endDateEstimated: boolean;
    userPriority?: string;
    userReaction?: SeenReaction;
}

export interface UserInteractionSignal {
    exhibitionId: string;
    venueId: string;
    tags: readonly ExhibitionTag[];
    priority: 'Must See' | 'Seen' | 'Ignore';
    reaction?: SeenReaction;
}

export interface UserTasteProfile {
    userId?: number | string | null;
    favoriteVenueIds: Iterable<string>;
    favoriteTags: Iterable<ExhibitionTag>;
    interactions: readonly UserInteractionSignal[];
}

export interface AffinityMap {
    venueAffinity: Map<string, number>;
    tagAffinity: Map<ExhibitionTag, number>;
    positiveSignalCount: number;
    hasAnyAffinity: boolean;
    interactedVenueIds: Set<string>;
    favoriteVenueIds: Set<string>;
}

export type ScoreContext = 'major_shows' | 'new_and_opening' | 'search_recommended' | 'neutral';

export type DiscoverRowId =
    | 'closing_soon'
    | 'under_the_radar'
    | 'major_shows'
    | 'new_and_opening'
    | 'at_the_galleries';

export type SlotRole = 'standard' | 'top_match' | 'bridge' | 'wildcard';

export interface DiscoverCard {
    exhibition: ScoringExhibition;
    slotRole: SlotRole;
    showSomethingDifferentPill: boolean;
    score: number;
}

export interface DiscoverRow {
    id: DiscoverRowId;
    cards: DiscoverCard[];
}

export type SearchSortMode = 'recommended' | 'closing_soonest' | 'newest' | 'az';

export interface DiscoverOptions {
    now?: Date;
    rowSize?: 4 | 5;
    includeTier1InClosingSoon?: 'must_see_only' | 'all' | 'never';
}

/**
 * Adapts a catalog Exhibition instance into a ScoringExhibition.
 * Pass `baseIsHighValue` explicitly when `exhibition.venue.isHighValue` has been
 * overridden with a user's favorite-venue flag in catalog.ts.
 */
export function toScoringExhibition(exhibition: Exhibition, baseIsHighValue?: boolean): ScoringExhibition {
    return {
        id: exhibition.id,
        title: exhibition.title,
        venueId: exhibition.venueId,
        venueName: exhibition.venueName,
        isHighValueVenue: baseIsHighValue ?? exhibition.venue.isHighValue,
        venueType: exhibition.venue.venueType,
        tier: exhibition.venue.tier,
        startDate: exhibition.startDate,
        endDate: exhibition.endDate,
        coverUrl: exhibition.coverUrl,
        tags: exhibition.tags,
        isEditorPick: exhibition.isEditorPick,
        editorNote: exhibition.editorNote,
        vernissageStart: exhibition.vernissageStart,
        vernissageEnd: exhibition.vernissageEnd,
        endDateEstimated: exhibition.endDateEstimated,
        userPriority: exhibition.priority,
        userReaction: exhibition.userReaction,
    };
}

export function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

function startOfDay(date: Date): Date {
    const copy = new Date(date);
    copy.setHours(0, 0, 0, 0);
    return copy;
}

/**
 * Returns the ISO-8601 week key for a date (e.g. "2026-W53").
 */
export function getIsoWeekKey(date: Date): string {
    const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    const weekNum = Math.ceil(((utc.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7);
    return `${utc.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

/**
 * Deterministic FNV-1a 32-bit hash normalized to [0, 1).
 * Used for weekly rotating tie-breakers and wildcard slots.
 */
export function weeklyTieBreaker(seed: string, exhibitionId: string): number {
    const input = `${seed}:${exhibitionId}`;
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) / 0x100000000;
}

function isTier1Gallery(exhibition: ScoringExhibition): boolean {
    return exhibition.venueType === 'gallery' && exhibition.tier === 1;
}

function isTier2Gallery(exhibition: ScoringExhibition): boolean {
    return exhibition.venueType === 'gallery' && exhibition.tier === 2;
}

/**
 * Returns true if the exhibition is actively running (not ended) and ends within
 * `maxDays` days from `now`. Estimated end dates never trigger urgency pills/rows.
 */
export function isClosingSoon(
    exhibition: ScoringExhibition,
    now: Date = new Date(),
    maxDays: number = SCORING_CONFIG.windows.closingSoonDays
): boolean {
    if (exhibition.endDateEstimated) return false;
    const todayStart = startOfDay(now);
    if (exhibition.endDate < todayStart) return false;
    const msUntilEnd = exhibition.endDate.getTime() - now.getTime();
    return msUntilEnd <= maxDays * MS_PER_DAY;
}

function isUpcomingWithin(date: Date | undefined, now: Date, days: number): boolean {
    if (!date) return false;
    const diffMs = date.getTime() - now.getTime();
    return diffMs >= 0 && diffMs <= days * MS_PER_DAY;
}

function addDelta<K>(map: Map<K, number>, key: K, delta: number): void {
    if (delta === 0) return;
    map.set(key, (map.get(key) ?? 0) + delta);
}

/**
 * Layer 1: Builds clamped venue & tag affinity maps from explicit picks and interactions.
 */
export function buildAffinityMap(profile: UserTasteProfile): AffinityMap {
    const venueRaw = new Map<string, number>();
    const tagRaw = new Map<ExhibitionTag, number>();
    const favoriteVenueIds = new Set<string>();
    const interactedVenueIds = new Set<string>();
    let positiveSignalCount = 0;

    for (const venueId of profile.favoriteVenueIds) {
        if (!venueId) continue;
        favoriteVenueIds.add(venueId);
        interactedVenueIds.add(venueId);
        addDelta(venueRaw, venueId, SCORING_CONFIG.deltas.favoriteVenue);
        positiveSignalCount++;
    }

    const seenFavoriteTags = new Set<ExhibitionTag>();
    for (const tag of profile.favoriteTags) {
        if (seenFavoriteTags.has(tag)) continue;
        seenFavoriteTags.add(tag);
        addDelta(tagRaw, tag, SCORING_CONFIG.deltas.favoriteTag);
        positiveSignalCount++;
    }

    for (const interaction of profile.interactions) {
        interactedVenueIds.add(interaction.venueId);
        let venueDelta = 0;
        let tagDelta = 0;

        if (interaction.priority === 'Must See') {
            venueDelta = SCORING_CONFIG.deltas.mustSeeVenue;
            tagDelta = SCORING_CONFIG.deltas.mustSeeTag;
            positiveSignalCount++;
        } else if (interaction.priority === 'Seen') {
            if (interaction.reaction === 'loved') {
                venueDelta = SCORING_CONFIG.deltas.seenLovedVenue;
                tagDelta = SCORING_CONFIG.deltas.seenLovedTag;
                positiveSignalCount++;
            } else if (interaction.reaction === 'okay') {
                venueDelta = SCORING_CONFIG.deltas.seenOkayVenue;
                tagDelta = SCORING_CONFIG.deltas.seenOkayTag;
            } else {
                // 'skip' (or legacy 'Seen' without reaction)
                venueDelta = SCORING_CONFIG.deltas.seenSkipVenue;
                tagDelta = SCORING_CONFIG.deltas.seenSkipTag;
                positiveSignalCount++;
            }
        } else if (interaction.priority === 'Ignore') {
            venueDelta = SCORING_CONFIG.deltas.ignoreVenue;
            tagDelta = SCORING_CONFIG.deltas.ignoreTag;
        }

        addDelta(venueRaw, interaction.venueId, venueDelta);
        for (const tag of interaction.tags) {
            addDelta(tagRaw, tag, tagDelta);
        }
    }

    const venueAffinity = new Map<string, number>();
    let hasAnyAffinity = false;
    for (const [venueId, raw] of venueRaw.entries()) {
        const clamped = clamp(raw, SCORING_CONFIG.clamps.venueMin, SCORING_CONFIG.clamps.venueMax);
        venueAffinity.set(venueId, clamped);
        if (clamped !== 0) hasAnyAffinity = true;
    }

    const tagAffinity = new Map<ExhibitionTag, number>();
    for (const [tag, raw] of tagRaw.entries()) {
        const clamped = clamp(raw, SCORING_CONFIG.clamps.tagMin, SCORING_CONFIG.clamps.tagMax);
        tagAffinity.set(tag, clamped);
        if (clamped !== 0) hasAnyAffinity = true;
    }

    return {
        venueAffinity,
        tagAffinity,
        positiveSignalCount,
        hasAnyAffinity,
        interactedVenueIds,
        favoriteVenueIds,
    };
}

/**
 * Layer 2: Computes the score of an exhibition for a user's affinity map and context.
 * score = Base + venueAffinity[V] + clamp(sum(tagAffinity[t]), -5, +7) + Context
 */
export function scoreExhibition(
    exhibition: ScoringExhibition,
    affinity: AffinityMap,
    context: ScoreContext = 'neutral',
    now: Date = new Date()
): number {
    const base =
        (exhibition.isHighValueVenue ? SCORING_CONFIG.base.highValueVenue : 0) +
        (exhibition.isEditorPick ? SCORING_CONFIG.base.editorPick : 0) +
        (exhibition.coverUrl ? SCORING_CONFIG.base.hasImage : 0);

    const venueScore = affinity.venueAffinity.get(exhibition.venueId) ?? 0;

    let rawTagSum = 0;
    for (const tag of exhibition.tags) {
        rawTagSum += affinity.tagAffinity.get(tag) ?? 0;
    }
    const tagScore = clamp(rawTagSum, SCORING_CONFIG.clamps.tagSumMin, SCORING_CONFIG.clamps.tagSumMax);

    let contextNudge = 0;
    const daysSinceStart = (now.getTime() - exhibition.startDate.getTime()) / MS_PER_DAY;
    const inPreOpening =
        (daysSinceStart < 0 && -daysSinceStart <= SCORING_CONFIG.windows.preOpeningWindowDays) ||
        isUpcomingWithin(exhibition.vernissageStart, now, SCORING_CONFIG.windows.preOpeningWindowDays);

    if (context === 'major_shows') {
        if (isClosingSoon(exhibition, now, SCORING_CONFIG.windows.closingSoonDays)) {
            contextNudge += SCORING_CONFIG.nudges.closingSoon;
        }
    } else if (context === 'new_and_opening') {
        if (inPreOpening || (daysSinceStart >= 0 && daysSinceStart <= 3)) {
            contextNudge += SCORING_CONFIG.nudges.freshness3d;
        } else if (daysSinceStart > 3 && daysSinceStart <= 7) {
            contextNudge += SCORING_CONFIG.nudges.freshness7d;
        }
    } else if (context === 'search_recommended') {
        if (isClosingSoon(exhibition, now, SCORING_CONFIG.windows.closingSoonDays)) {
            contextNudge += SCORING_CONFIG.nudges.closingSoon;
        }
        if (daysSinceStart >= 0 && daysSinceStart <= SCORING_CONFIG.windows.newAndOpeningDays) {
            contextNudge += SCORING_CONFIG.nudges.searchFreshness14d;
        }
    }

    return base + venueScore + tagScore + contextNudge;
}

interface ScoredCandidate {
    exhibition: ScoringExhibition;
    score: number;
    tieBreaker: number;
}

function compareScored(a: ScoredCandidate, b: ScoredCandidate): number {
    if (b.score !== a.score) return b.score - a.score;
    return b.tieBreaker - a.tieBreaker;
}

function primaryTagOf(exhibition: ScoringExhibition): ExhibitionTag | null {
    return exhibition.tags[0] ?? null;
}

function wouldExceedTagStreak(exhibition: ScoringExhibition, selected: readonly DiscoverCard[]): boolean {
    const tag = primaryTagOf(exhibition);
    if (!tag || selected.length < 2) return false;
    const prev1 = primaryTagOf(selected[selected.length - 1].exhibition);
    const prev2 = primaryTagOf(selected[selected.length - 2].exhibition);
    return prev1 === tag && prev2 === tag;
}

function isBridgeCandidate(exhibition: ScoringExhibition, affinity: AffinityMap): boolean {
    const hasPositiveTag = exhibition.tags.some(t => (affinity.tagAffinity.get(t) ?? 0) > 0);
    const isUnseenVenue = !affinity.interactedVenueIds.has(exhibition.venueId);
    if (hasPositiveTag && isUnseenVenue) return true;

    const isFavOrHighValue = affinity.favoriteVenueIds.has(exhibition.venueId) || exhibition.isHighValueVenue;
    const hasUntestedTag = exhibition.tags.some(t => (affinity.tagAffinity.get(t) ?? 0) === 0);
    const hasNegativeTag = exhibition.tags.some(t => (affinity.tagAffinity.get(t) ?? 0) < 0);
    return isFavOrHighValue && hasUntestedTag && !hasNegativeTag;
}

function isWildcardCandidate(exhibition: ScoringExhibition, affinity: AffinityMap): boolean {
    if (!exhibition.isHighValueVenue && !exhibition.isEditorPick) return false;
    if ((affinity.venueAffinity.get(exhibition.venueId) ?? 0) !== 0) return false;
    if (exhibition.tags.length === 0) return false;
    return exhibition.tags.every(t => (affinity.tagAffinity.get(t) ?? 0) === 0);
}

interface CarouselSelectionOptions {
    context: ScoreContext;
    rowSize: 4 | 5;
    fourCardFallback: 'bridge' | 'wildcard';
    seed: string;
    now: Date;
    tier1SoftCap?: number;
}

function selectPersonalizedCarousel(
    candidates: readonly ScoringExhibition[],
    affinity: AffinityMap,
    options: CarouselSelectionOptions
): DiscoverCard[] {
    const scored: ScoredCandidate[] = candidates
        .map(exhibition => ({
            exhibition,
            score: scoreExhibition(exhibition, affinity, options.context, options.now),
            tieBreaker: weeklyTieBreaker(options.seed, exhibition.id),
        }))
        .sort(compareScored);

    const selected: DiscoverCard[] = [];
    const usedIds = new Set<string>();
    const usedVenueIds = new Set<string>();
    let tier1Count = 0;

    const isAllowed = (candidate: ScoredCandidate, relaxTier1Cap: boolean): boolean => {
        if (usedIds.has(candidate.exhibition.id)) return false;
        if (usedVenueIds.has(candidate.exhibition.venueId)) return false;
        if (
            !relaxTier1Cap &&
            options.tier1SoftCap !== undefined &&
            isTier1Gallery(candidate.exhibition) &&
            tier1Count >= options.tier1SoftCap
        ) {
            return false;
        }
        return true;
    };

    const pushCandidate = (candidate: ScoredCandidate, role: SlotRole, showPill = false) => {
        usedIds.add(candidate.exhibition.id);
        usedVenueIds.add(candidate.exhibition.venueId);
        if (isTier1Gallery(candidate.exhibition)) tier1Count++;
        selected.push({
            exhibition: candidate.exhibition,
            slotRole: role,
            showSomethingDifferentPill: showPill,
            score: candidate.score,
        });
    };

    // Cold-start diversity: soft max 1 show per primary tag
    if (!affinity.hasAnyAffinity) {
        const usedPrimaryTags = new Set<ExhibitionTag>();

        for (const candidate of scored) {
            if (selected.length >= options.rowSize) break;
            if (!isAllowed(candidate, false)) continue;
            const pTag = primaryTagOf(candidate.exhibition);
            if (pTag && usedPrimaryTags.has(pTag)) continue;
            pushCandidate(candidate, 'standard', false);
            if (pTag) usedPrimaryTags.add(pTag);
        }
        // Relax primary tag uniqueness if needed
        for (const candidate of scored) {
            if (selected.length >= options.rowSize) break;
            if (!isAllowed(candidate, false)) continue;
            pushCandidate(candidate, 'standard', false);
        }
        // Relax Tier 1 soft cap only if still under rowSize
        for (const candidate of scored) {
            if (selected.length >= options.rowSize) break;
            if (!isAllowed(candidate, true)) continue;
            pushCandidate(candidate, 'standard', false);
        }
        return selected;
    }

    const recipe: SlotRole[] =
        options.rowSize === 4
            ? options.fourCardFallback === 'bridge'
                ? ['top_match', 'top_match', 'bridge', 'top_match']
                : ['top_match', 'top_match', 'wildcard', 'top_match']
            : ['top_match', 'top_match', 'bridge', 'top_match', 'wildcard'];

    const pickTopMatch = (): ScoredCandidate | undefined => {
        return (
            scored.find(c => isAllowed(c, false) && !wouldExceedTagStreak(c.exhibition, selected)) ??
            scored.find(c => isAllowed(c, false)) ??
            scored.find(c => isAllowed(c, true) && !wouldExceedTagStreak(c.exhibition, selected)) ??
            scored.find(c => isAllowed(c, true))
        );
    };

    const pickBridge = (): ScoredCandidate | undefined => {
        return (
            scored.find(c => isAllowed(c, false) && isBridgeCandidate(c.exhibition, affinity)) ??
            scored.find(c => isAllowed(c, true) && isBridgeCandidate(c.exhibition, affinity))
        );
    };

    const pickWildcard = (): ScoredCandidate | undefined => {
        const eligible = scored
            .filter(c => isAllowed(c, false) && isWildcardCandidate(c.exhibition, affinity))
            .sort((a, b) => b.tieBreaker - a.tieBreaker);
        if (eligible.length > 0) return eligible[0];

        const relaxed = scored
            .filter(c => isAllowed(c, true) && isWildcardCandidate(c.exhibition, affinity))
            .sort((a, b) => b.tieBreaker - a.tieBreaker);
        return relaxed[0];
    };

    const showWildcardPill = affinity.positiveSignalCount >= SCORING_CONFIG.carousel.wildcardMinPositiveSignals;

    for (const role of recipe) {
        if (role === 'bridge') {
            const bridge = pickBridge();
            if (bridge) {
                pushCandidate(bridge, 'bridge', false);
                continue;
            }
        } else if (role === 'wildcard') {
            const wildcard = pickWildcard();
            if (wildcard) {
                pushCandidate(wildcard, 'wildcard', showWildcardPill);
                continue;
            }
        }

        const fallback = pickTopMatch();
        if (fallback) {
            pushCandidate(fallback, 'top_match', false);
        }
    }

    return selected;
}

/**
 * Builds the 5 horizontal Discover carousels per docs/DESIGN.md Sections 4 & 10.
 */
export function buildDiscoverRows(
    exhibitions: readonly ScoringExhibition[],
    profile: UserTasteProfile,
    options: DiscoverOptions = {}
): DiscoverRow[] {
    const now = options.now ?? new Date();
    const rowSize = options.rowSize ?? SCORING_CONFIG.carousel.defaultRowSize;
    const includeTier1InClosingSoon = options.includeTier1InClosingSoon ?? 'must_see_only';
    const todayStart = startOfDay(now);
    const isoWeek = getIsoWeekKey(now);
    const userSeed = `${profile.userId ?? 'anon'}:${isoWeek}`;
    const affinity = buildAffinityMap(profile);

    // Exclude ended shows and shows marked Seen or Ignore
    const discoverable = exhibitions.filter(e => {
        if (e.endDate < todayStart) return false;
        if (e.userPriority === 'Seen' || e.userPriority === 'Ignore') return false;
        return true;
    });

    // Row 1: Closing Soon (<= 21 days, excluding estimated end dates)
    const closingSoonCandidates = discoverable.filter(e => {
        if (e.startDate > now) return false;
        if (!isClosingSoon(e, now, SCORING_CONFIG.windows.closingSoonDays)) return false;

        const isMustSee = e.userPriority === 'Must See';
        const isFavVenue = affinity.favoriteVenueIds.has(e.venueId);
        if (isMustSee || isFavVenue) return true;

        if (isTier1Gallery(e)) {
            return includeTier1InClosingSoon === 'all';
        }
        if (isTier2Gallery(e)) {
            return false;
        }
        return e.isHighValueVenue;
    });

    closingSoonCandidates.sort((a, b) => {
        const tierOf = (e: ScoringExhibition): number => {
            if (e.userPriority === 'Must See') return 0;
            if (affinity.favoriteVenueIds.has(e.venueId)) return 1;
            if (e.isHighValueVenue) return 2;
            return 3;
        };
        const tierDiff = tierOf(a) - tierOf(b);
        if (tierDiff !== 0) return tierDiff;
        const endDiff = a.endDate.getTime() - b.endDate.getTime();
        if (endDiff !== 0) return endDiff;
        return weeklyTieBreaker(userSeed, b.id) - weeklyTieBreaker(userSeed, a.id);
    });

    const closingSoonCards: DiscoverCard[] = closingSoonCandidates.slice(0, rowSize).map(exhibition => ({
        exhibition,
        slotRole: 'standard',
        showSomethingDifferentPill: false,
        score: scoreExhibition(exhibition, affinity, 'neutral', now),
    }));

    // Row 2: Under the Radar (completely unpersonalized manual editor picks)
    const underTheRadarCandidates = discoverable
        .filter(e => e.isEditorPick)
        .sort((a, b) => {
            const aActive = a.startDate <= now ? 0 : 1;
            const bActive = b.startDate <= now ? 0 : 1;
            if (aActive !== bActive) return aActive - bActive;
            const endDiff = a.endDate.getTime() - b.endDate.getTime();
            if (endDiff !== 0) return endDiff;
            return weeklyTieBreaker(isoWeek, b.id) - weeklyTieBreaker(isoWeek, a.id);
        });

    const underTheRadarCards: DiscoverCard[] = underTheRadarCandidates.slice(0, rowSize).map(exhibition => ({
        exhibition,
        slotRole: 'standard',
        showSomethingDifferentPill: false,
        score: 0,
    }));

    // Row 3: Major Shows (flagship museums/foundations)
    const majorShowCandidates = discoverable.filter(
        e => e.startDate <= now && e.venueType !== 'gallery' && e.isHighValueVenue
    );
    const majorShowsCards = selectPersonalizedCarousel(majorShowCandidates, affinity, {
        context: 'major_shows',
        rowSize,
        fourCardFallback: 'bridge',
        seed: userSeed,
        now,
    });

    // Row 4: New & Opening (institutions + Tier 1 galleries, soft cap ~2 Tier 1)
    const newAndOpeningCandidates = discoverable.filter(e => {
        if (e.venueType === 'gallery' && e.tier !== 1) return false;
        const daysSinceStart = (now.getTime() - e.startDate.getTime()) / MS_PER_DAY;
        const recentlyOpened = daysSinceStart >= 0 && daysSinceStart <= SCORING_CONFIG.windows.newAndOpeningDays;
        const openingSoon = daysSinceStart < 0 && -daysSinceStart <= SCORING_CONFIG.windows.preOpeningWindowDays;
        const vernissageSoon = isUpcomingWithin(e.vernissageStart, now, SCORING_CONFIG.windows.preOpeningWindowDays);
        return recentlyOpened || openingSoon || vernissageSoon;
    });
    const newAndOpeningCards = selectPersonalizedCarousel(newAndOpeningCandidates, affinity, {
        context: 'new_and_opening',
        rowSize,
        fourCardFallback: 'wildcard',
        seed: userSeed,
        now,
        tier1SoftCap: SCORING_CONFIG.carousel.tier1GallerySoftCap,
    });

    // Row 5: At the Galleries (Tier 2 galleries; upcoming opening/vernissage first, then newest)
    const galleryCandidates = discoverable
        .filter(e => {
            if (!isTier2Gallery(e)) return false;
            const daysSinceStart = (now.getTime() - e.startDate.getTime()) / MS_PER_DAY;
            const active = daysSinceStart >= 0;
            const openingSoon = daysSinceStart < 0 && -daysSinceStart <= SCORING_CONFIG.windows.galleryUpcomingDays;
            const vernissageSoon = isUpcomingWithin(e.vernissageStart, now, SCORING_CONFIG.windows.galleryUpcomingDays);
            return active || openingSoon || vernissageSoon;
        })
        .sort((a, b) => {
            const upcomingTime = (e: ScoringExhibition): number | null => {
                const times: number[] = [];
                if (e.startDate > now) times.push(e.startDate.getTime());
                if (e.vernissageStart && e.vernissageStart >= now) times.push(e.vernissageStart.getTime());
                return times.length > 0 ? Math.min(...times) : null;
            };
            const aUpcoming = upcomingTime(a);
            const bUpcoming = upcomingTime(b);
            if (aUpcoming !== null && bUpcoming !== null) return aUpcoming - bUpcoming;
            if (aUpcoming !== null) return -1;
            if (bUpcoming !== null) return 1;
            return b.startDate.getTime() - a.startDate.getTime();
        });

    const usedGalleryVenues = new Set<string>();
    const galleryCards: DiscoverCard[] = [];
    for (const exhibition of galleryCandidates) {
        if (galleryCards.length >= rowSize) break;
        if (usedGalleryVenues.has(exhibition.venueId)) continue;
        usedGalleryVenues.add(exhibition.venueId);
        galleryCards.push({
            exhibition,
            slotRole: 'standard',
            showSomethingDifferentPill: false,
            score: scoreExhibition(exhibition, affinity, 'neutral', now),
        });
    }

    return [
        { id: 'closing_soon', cards: closingSoonCards },
        { id: 'under_the_radar', cards: underTheRadarCards },
        { id: 'major_shows', cards: majorShowsCards },
        { id: 'new_and_opening', cards: newAndOpeningCards },
        { id: 'at_the_galleries', cards: galleryCards },
    ];
}

/**
 * Sorts exhibitions for Search / Browse All.
 */
export function sortSearchExhibitions(
    exhibitions: readonly ScoringExhibition[],
    profile: UserTasteProfile,
    sortMode: SearchSortMode,
    now: Date = new Date()
): ScoringExhibition[] {
    const list = [...exhibitions];
    if (sortMode === 'az') {
        return list.sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortMode === 'newest') {
        return list.sort((a, b) => b.startDate.getTime() - a.startDate.getTime());
    }
    if (sortMode === 'closing_soonest') {
        return list.sort((a, b) => {
            if (a.endDateEstimated !== b.endDateEstimated) {
                return a.endDateEstimated ? 1 : -1;
            }
            return a.endDate.getTime() - b.endDate.getTime();
        });
    }

    const affinity = buildAffinityMap(profile);
    const seed = `${profile.userId ?? 'anon'}:${getIsoWeekKey(now)}`;
    return list
        .map(exhibition => ({
            exhibition,
            score: scoreExhibition(exhibition, affinity, 'search_recommended', now),
            tieBreaker: weeklyTieBreaker(seed, exhibition.id),
        }))
        .sort(compareScored)
        .map(item => item.exhibition);
}
