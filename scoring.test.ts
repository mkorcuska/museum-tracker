import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    ScoringExhibition,
    UserTasteProfile,
    buildAffinityMap,
    buildDiscoverRows,
    clamp,
    getIsoWeekKey,
    isClosingSoon,
    scoreExhibition,
    sortSearchExhibitions,
} from './scoring';

const NOW = new Date('2026-12-30T12:00:00Z');

function daysFromNow(days: number): Date {
    return new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);
}

function makeExpo(overrides: Partial<ScoringExhibition> & { id: string }): ScoringExhibition {
    return {
        title: `Show ${overrides.id}`,
        venueId: `venue-${overrides.id}`,
        venueName: `Venue ${overrides.id}`,
        isHighValueVenue: false,
        venueType: 'institution',
        tier: null,
        startDate: daysFromNow(-30),
        endDate: daysFromNow(60),
        coverUrl: 'https://cdn.paris.fr/example.jpg',
        tags: ['Contemporary'],
        isEditorPick: false,
        endDateEstimated: false,
        ...overrides,
    };
}

function emptyProfile(userId: string = 'u1'): UserTasteProfile {
    return {
        userId,
        favoriteVenueIds: [],
        favoriteTags: [],
        interactions: [],
    };
}

describe('Layer 1 affinity map & Layer 2 scoring', () => {
    it('reproduces the exact worked sanity check from docs/DESIGN.md Section 10', () => {
        const profile: UserTasteProfile = {
            userId: 'sanity',
            favoriteVenueIds: ['jeu-de-paume'],
            favoriteTags: ['Photography', 'Modern Art'],
            interactions: [
                { exhibitionId: 'ign-1', venueId: 'other-1', tags: ['Immersive & Digital'], priority: 'Ignore' },
                { exhibitionId: 'ign-2', venueId: 'other-2', tags: ['Immersive & Digital'], priority: 'Ignore' },
                { exhibitionId: 'ign-3', venueId: 'other-3', tags: ['Immersive & Digital'], priority: 'Ignore' },
                { exhibitionId: 'ign-4', venueId: 'other-4', tags: ['Abstract'], priority: 'Ignore' },
                { exhibitionId: 'ign-5', venueId: 'other-5', tags: ['Abstract'], priority: 'Ignore' },
            ],
        };

        const affinity = buildAffinityMap(profile);

        assert.equal(affinity.venueAffinity.get('jeu-de-paume'), 4);
        assert.equal(affinity.tagAffinity.get('Photography'), 3);
        assert.equal(affinity.tagAffinity.get('Modern Art'), 3);
        assert.equal(affinity.tagAffinity.get('Immersive & Digital'), -1.5);
        assert.equal(affinity.tagAffinity.get('Abstract'), -1.0);
        assert.equal(affinity.positiveSignalCount, 3);

        const jeuDePaume = makeExpo({
            id: 'jdp',
            venueId: 'jeu-de-paume',
            isHighValueVenue: true,
            tags: ['Photography', 'History & Society'],
        });
        const orsay = makeExpo({
            id: 'orsay',
            venueId: 'musee-orsay',
            isHighValueVenue: true,
            tags: ['Modern Art'],
        });
        const pompidou = makeExpo({
            id: 'pompidou',
            venueId: 'pompidou',
            isHighValueVenue: true,
            tags: ['Modern Art', 'Abstract'],
        });
        const hcb = makeExpo({
            id: 'hcb',
            venueId: 'fondation-hcb',
            isHighValueVenue: false,
            tags: ['Photography'],
        });
        const louvre = makeExpo({
            id: 'louvre',
            venueId: 'louvre',
            isHighValueVenue: true,
            tags: ['Classical & Old Masters'],
        });
        const atelier = makeExpo({
            id: 'atelier',
            venueId: 'atelier-lumieres',
            isHighValueVenue: false,
            tags: ['Immersive & Digital', 'Modern Art'],
        });

        assert.equal(scoreExhibition(jeuDePaume, affinity, 'neutral', NOW), 11.0);
        assert.equal(scoreExhibition(orsay, affinity, 'neutral', NOW), 7.0);
        assert.equal(scoreExhibition(pompidou, affinity, 'neutral', NOW), 6.0);
        assert.equal(scoreExhibition(hcb, affinity, 'neutral', NOW), 4.0);
        assert.equal(scoreExhibition(louvre, affinity, 'neutral', NOW), 4.0);
        assert.equal(scoreExhibition(atelier, affinity, 'neutral', NOW), 2.5);
    });

    it('applies all signal deltas and enforces venue, tag, and tagSum clamps', () => {
        const profile: UserTasteProfile = {
            userId: 'clamps',
            favoriteVenueIds: ['fav-venue'],
            favoriteTags: ['Photography', 'Modern Art'],
            interactions: [
                { exhibitionId: '1', venueId: 'fav-venue', tags: ['Photography'], priority: 'Seen', reaction: 'loved' },
                { exhibitionId: '2', venueId: 'fav-venue', tags: ['Photography'], priority: 'Must See' },
                { exhibitionId: '3', venueId: 'v-okay', tags: ['Sculpture & Installation'], priority: 'Seen', reaction: 'okay' },
                { exhibitionId: '4', venueId: 'v-skip', tags: ['World Cultures'], priority: 'Seen', reaction: 'skip' },
                ...Array.from({ length: 10 }, (_, i) => ({
                    exhibitionId: `ign-${i}`,
                    venueId: 'hated-venue',
                    tags: ['Abstract', 'Conceptual'] as const,
                    priority: 'Ignore' as const,
                })),
            ],
        };

        const affinity = buildAffinityMap(profile);

        assert.equal(affinity.venueAffinity.get('fav-venue'), 6); // 4 + 2 + 1.5 -> clamped at +6
        assert.equal(affinity.tagAffinity.get('Photography'), 6); // 3 + 2 + 1.5 -> clamped at +6
        assert.equal(affinity.venueAffinity.get('v-okay') ?? 0, 0);
        assert.equal(affinity.venueAffinity.get('v-skip'), 0.5);
        assert.equal(affinity.tagAffinity.get('World Cultures'), 0.5);
        assert.equal(affinity.venueAffinity.get('hated-venue'), -2); // -2.5 -> clamped at -2
        assert.equal(affinity.tagAffinity.get('Abstract'), -3); // -5 -> clamped at -3
        assert.equal(affinity.tagAffinity.get('Conceptual'), -3);

        // tagSum clamp: -3 + -3 = -6 -> clamped to -5
        const veryNegative = makeExpo({ id: 'neg', coverUrl: undefined, tags: ['Abstract', 'Conceptual'] });
        assert.equal(scoreExhibition(veryNegative, affinity, 'neutral', NOW), -5);

        // tagSum clamp: +6 + +3 = +9 -> clamped to +7
        const veryPositive = makeExpo({ id: 'pos', coverUrl: undefined, tags: ['Photography', 'Modern Art'] });
        assert.equal(scoreExhibition(veryPositive, affinity, 'neutral', NOW), 7);

        assert.equal(clamp(10, -2, 6), 6);
    });

    it('applies context nudges and suppresses urgency for estimated end dates', () => {
        const affinity = buildAffinityMap(emptyProfile());
        const closing = makeExpo({ id: 'closing', endDate: daysFromNow(10), coverUrl: undefined, tags: [] });
        const estimated = makeExpo({ id: 'est', endDate: daysFromNow(10), endDateEstimated: true, coverUrl: undefined, tags: [] });
        const opened2d = makeExpo({ id: 'new2', startDate: daysFromNow(-2), coverUrl: undefined, tags: [] });
        const opened5d = makeExpo({ id: 'new5', startDate: daysFromNow(-5), coverUrl: undefined, tags: [] });
        const opened10d = makeExpo({ id: 'new10', startDate: daysFromNow(-10), coverUrl: undefined, tags: [] });

        assert.equal(isClosingSoon(closing, NOW), true);
        assert.equal(isClosingSoon(estimated, NOW), false);
        assert.equal(scoreExhibition(closing, affinity, 'major_shows', NOW), 1.5);
        assert.equal(scoreExhibition(estimated, affinity, 'major_shows', NOW), 0);
        assert.equal(scoreExhibition(opened2d, affinity, 'new_and_opening', NOW), 2);
        assert.equal(scoreExhibition(opened5d, affinity, 'new_and_opening', NOW), 1);
        assert.equal(scoreExhibition(opened10d, affinity, 'new_and_opening', NOW), 0);
        assert.equal(scoreExhibition(opened10d, affinity, 'search_recommended', NOW), 1);
    });
});

describe('buildDiscoverRows', () => {
    it('orders Closing Soon by Must See > favorite > highValue > soonest and excludes estimated/Seen/Ignore/>21d', () => {
        const profile: UserTasteProfile = {
            userId: 'u1',
            favoriteVenueIds: ['fav'],
            favoriteTags: [],
            interactions: [],
        };

        const shows = [
            makeExpo({ id: 'hv-sooner', isHighValueVenue: true, endDate: daysFromNow(3) }),
            makeExpo({ id: 'fav-later', venueId: 'fav', endDate: daysFromNow(15) }),
            makeExpo({ id: 'must-latest', userPriority: 'Must See', endDate: daysFromNow(20) }),
            makeExpo({ id: 'est', isHighValueVenue: true, endDate: daysFromNow(2), endDateEstimated: true }),
            makeExpo({ id: 'seen', isHighValueVenue: true, endDate: daysFromNow(1), userPriority: 'Seen' }),
            makeExpo({ id: 'ignored', isHighValueVenue: true, endDate: daysFromNow(1), userPriority: 'Ignore' }),
            makeExpo({ id: 'too-far', isHighValueVenue: true, endDate: daysFromNow(25) }),
            makeExpo({ id: 'tier1', venueType: 'gallery', tier: 1, endDate: daysFromNow(2) }),
        ];

        const rows = buildDiscoverRows(shows, profile, { now: NOW });
        const closing = rows.find(r => r.id === 'closing_soon')!;
        assert.deepEqual(closing.cards.map(c => c.exhibition.id), ['must-latest', 'fav-later', 'hv-sooner']);
    });

    it('keeps Under the Radar unpersonalized while still hiding Seen and Ignore', () => {
        const profile: UserTasteProfile = {
            userId: 'u1',
            favoriteVenueIds: ['later-pick'],
            favoriteTags: ['Photography'],
            interactions: [
                ...Array.from({ length: 4 }, (_, i) => ({
                    exhibitionId: `ign-${i}`,
                    venueId: `neg-${i}`,
                    tags: ['Abstract'] as const,
                    priority: 'Ignore' as const,
                })),
            ],
        };

        const shows = [
            makeExpo({ id: 'sooner-abstract', isEditorPick: true, tags: ['Abstract'], endDate: daysFromNow(10) }),
            makeExpo({ id: 'later-pick', venueId: 'later-pick', isEditorPick: true, tags: ['Photography'], endDate: daysFromNow(40) }),
            makeExpo({ id: 'seen-pick', isEditorPick: true, endDate: daysFromNow(5), userPriority: 'Seen' }),
            makeExpo({ id: 'ignored-pick', isEditorPick: true, endDate: daysFromNow(5), userPriority: 'Ignore' }),
        ];

        const rows = buildDiscoverRows(shows, profile, { now: NOW });
        const radar = rows.find(r => r.id === 'under_the_radar')!;
        assert.deepEqual(radar.cards.map(c => c.exhibition.id), ['sooner-abstract', 'later-pick']);
    });

    it('builds Major Shows with Bridge at slot 3, Wildcard at slot 5, max 1 per venue, and never picks ignored genres as wildcards', () => {
        const profile: UserTasteProfile = {
            userId: 'u-discovery',
            favoriteVenueIds: ['v-fav'],
            favoriteTags: ['Photography', 'Modern Art'],
            interactions: [
                { exhibitionId: 'seen-fav', venueId: 'v-fav', tags: ['Photography'], priority: 'Seen', reaction: 'loved' },
                { exhibitionId: 'ign-abs', venueId: 'v-other', tags: ['Abstract'], priority: 'Ignore' },
                { exhibitionId: 'int-2', venueId: 'v-2', tags: ['Modern Art'], priority: 'Seen', reaction: 'okay' },
                { exhibitionId: 'int-4', venueId: 'v-4', tags: ['Modern Art'], priority: 'Seen', reaction: 'okay' },
            ],
        };

        const shows = [
            makeExpo({ id: 'fav-1', venueId: 'v-fav', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'fav-dup', venueId: 'v-fav', isHighValueVenue: true, tags: ['Photography', 'Modern Art'] }),
            makeExpo({ id: 'top-2', venueId: 'v-2', isHighValueVenue: true, tags: ['Modern Art', 'Photography'] }),
            makeExpo({ id: 'bridge', venueId: 'v-unseen', isHighValueVenue: true, tags: ['Photography', 'History & Society'] }),
            makeExpo({ id: 'top-4', venueId: 'v-4', isHighValueVenue: true, tags: ['Modern Art'] }),
            makeExpo({ id: 'ignored-genre', venueId: 'v-abs', isHighValueVenue: true, tags: ['Abstract'] }),
            makeExpo({ id: 'wildcard-ok', venueId: 'v-wild', isHighValueVenue: true, tags: ['Classical & Old Masters'] }),
        ];

        const rows = buildDiscoverRows(shows, profile, { now: NOW, rowSize: 5 });
        const major = rows.find(r => r.id === 'major_shows')!;
        assert.equal(major.cards.length, 5);
        assert.equal(new Set(major.cards.map(c => c.exhibition.venueId)).size, 5);
        assert.equal(major.cards[2].slotRole, 'bridge');
        assert.equal(major.cards[4].slotRole, 'wildcard');
        assert.equal(major.cards[4].exhibition.id, 'wildcard-ok');
        assert.equal(major.cards[4].showSomethingDifferentPill, true);
    });

    it('uses 4-card fallbacks (Bridge in Major Shows, Wildcard in New & Opening) and gates Wildcard pill at >= 3 positive signals', () => {
        const lowSignalProfile: UserTasteProfile = {
            userId: 'u-low',
            favoriteVenueIds: [],
            favoriteTags: ['Photography'], // only 1 positive signal
            interactions: [],
        };

        const majorPool = [
            makeExpo({ id: 'm1', venueId: 'v1', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'm2', venueId: 'v2', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'm3', venueId: 'v3', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'm4', venueId: 'v4', isHighValueVenue: true, tags: ['Classical & Old Masters'] }),
        ];
        const newPool = [
            makeExpo({ id: 'n1', venueId: 'nv1', isHighValueVenue: true, startDate: daysFromNow(-1), tags: ['Photography'] }),
            makeExpo({ id: 'n2', venueId: 'nv2', isHighValueVenue: true, startDate: daysFromNow(-2), tags: ['Photography'] }),
            makeExpo({ id: 'n3', venueId: 'nv3', isHighValueVenue: true, startDate: daysFromNow(-3), tags: ['History & Society'] }),
            makeExpo({ id: 'n4', venueId: 'nv4', isHighValueVenue: true, startDate: daysFromNow(-4), tags: ['Photography'] }),
        ];

        const rows = buildDiscoverRows([...majorPool, ...newPool], lowSignalProfile, { now: NOW, rowSize: 4 });
        const major = rows.find(r => r.id === 'major_shows')!;
        const fresh = rows.find(r => r.id === 'new_and_opening')!;

        assert.equal(major.cards[2].slotRole, 'bridge');
        assert.equal(fresh.cards[2].slotRole, 'wildcard');
        assert.equal(fresh.cards[2].showSomethingDifferentPill, false);
    });

    it('caps Tier 1 galleries softly in New & Opening and routes Tier 2 galleries to At the Galleries', () => {
        const shows = [
            makeExpo({ id: 't1-a', venueType: 'gallery', tier: 1, isHighValueVenue: true, startDate: daysFromNow(-1), tags: ['Contemporary'] }),
            makeExpo({ id: 't1-b', venueType: 'gallery', tier: 1, isHighValueVenue: true, startDate: daysFromNow(-1), tags: ['Abstract'] }),
            makeExpo({ id: 't1-c', venueType: 'gallery', tier: 1, isHighValueVenue: true, startDate: daysFromNow(-1), tags: ['Sculpture & Installation'] }),
            makeExpo({ id: 'inst-1', venueType: 'institution', startDate: daysFromNow(-2), tags: ['Photography'] }),
            makeExpo({ id: 'inst-2', venueType: 'institution', startDate: daysFromNow(-3), tags: ['Modern Art'] }),
            makeExpo({ id: 'inst-3', venueType: 'institution', startDate: daysFromNow(3), tags: ['History & Society'] }), // pre-opening
            makeExpo({ id: 't2-ongoing', venueType: 'gallery', tier: 2, startDate: daysFromNow(-20), tags: ['Contemporary'] }),
            makeExpo({ id: 't2-vernissage', venueType: 'gallery', tier: 2, startDate: daysFromNow(-1), vernissageStart: daysFromNow(2), tags: ['Photography'] }),
            makeExpo({ id: 't2-opening', venueType: 'gallery', tier: 2, startDate: daysFromNow(4), tags: ['Abstract'] }),
        ];

        const rows = buildDiscoverRows(shows, emptyProfile(), { now: NOW, rowSize: 5 });
        const fresh = rows.find(r => r.id === 'new_and_opening')!;
        const galleries = rows.find(r => r.id === 'at_the_galleries')!;

        const tier1InFresh = fresh.cards.filter(c => c.exhibition.venueType === 'gallery' && c.exhibition.tier === 1);
        assert.ok(tier1InFresh.length <= 2, `Expected <= 2 Tier 1 galleries, got ${tier1InFresh.length}`);
        assert.equal(fresh.cards.some(c => c.exhibition.tier === 2), false);
        assert.deepEqual(galleries.cards.map(c => c.exhibition.id), ['t2-vernissage', 't2-opening', 't2-ongoing']);
    });

    it('enforces cold-start primary tag diversity and rotates wildcards across ISO weeks', () => {
        const coldShows = [
            makeExpo({ id: 'p1', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'p2', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'p3', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'm1', isHighValueVenue: true, tags: ['Modern Art'] }),
            makeExpo({ id: 'h1', isHighValueVenue: true, tags: ['History & Society'] }),
            makeExpo({ id: 's1', isHighValueVenue: true, tags: ['Sculpture & Installation'] }),
            makeExpo({ id: 'c1', isHighValueVenue: true, tags: ['Classical & Old Masters'] }),
        ];

        const coldRows = buildDiscoverRows(coldShows, emptyProfile(), { now: NOW, rowSize: 5 });
        const coldMajor = coldRows.find(r => r.id === 'major_shows')!;
        const primaryTags = coldMajor.cards.map(c => c.exhibition.tags[0]);
        assert.equal(new Set(primaryTags).size, 5);
        assert.equal(coldMajor.cards.some(c => c.showSomethingDifferentPill), false);

        // Weekly rotation check
        const profile: UserTasteProfile = {
            userId: 'u-rot',
            favoriteVenueIds: ['fav1', 'fav2'],
            favoriteTags: ['Photography'],
            interactions: [],
        };
        const wildcardPool = [
            makeExpo({ id: 'f1', venueId: 'fav1', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'f2', venueId: 'fav2', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'f3', venueId: 'v3', isHighValueVenue: true, tags: ['Photography'] }),
            makeExpo({ id: 'f4', venueId: 'v4', isHighValueVenue: true, tags: ['Photography'] }),
            ...Array.from({ length: 12 }, (_, i) =>
                makeExpo({ id: `wc-${i}`, venueId: `wcv-${i}`, isHighValueVenue: true, tags: ['Science & Nature'] })
            ),
        ];

        const chosenAcrossWeeks = new Set<string>();
        const weeks = new Set<string>();
        for (let w = 0; w < 8; w++) {
            const weekDate = new Date(NOW.getTime() + w * 7 * 24 * 60 * 60 * 1000);
            weeks.add(getIsoWeekKey(weekDate));
            const r = buildDiscoverRows(wildcardPool, profile, { now: weekDate, rowSize: 5 });
            const wc = r.find(x => x.id === 'major_shows')!.cards[4];
            if (wc) chosenAcrossWeeks.add(wc.exhibition.id);
        }
        assert.ok(weeks.size >= 8);
        assert.ok(chosenAcrossWeeks.size > 1, 'Expected wildcard to rotate across ISO weeks');
    });
});

describe('sortSearchExhibitions', () => {
    it('supports recommended, closing_soonest, newest, and az sorting', () => {
        const profile: UserTasteProfile = {
            userId: 's1',
            favoriteVenueIds: [],
            favoriteTags: ['Photography'],
            interactions: [],
        };

        const shows = [
            makeExpo({ id: 'b', title: 'Beta', startDate: daysFromNow(-20), endDate: daysFromNow(10), tags: ['Contemporary'] }),
            makeExpo({ id: 'c', title: 'Charlie', startDate: daysFromNow(-2), endDate: daysFromNow(5), endDateEstimated: true, tags: ['Contemporary'] }),
            makeExpo({ id: 'a', title: 'Alpha', startDate: daysFromNow(-5), endDate: daysFromNow(30), isHighValueVenue: true, tags: ['Photography'] }),
        ];

        assert.deepEqual(sortSearchExhibitions(shows, profile, 'az', NOW).map(e => e.id), ['a', 'b', 'c']);
        assert.deepEqual(sortSearchExhibitions(shows, profile, 'newest', NOW).map(e => e.id), ['c', 'a', 'b']);
        assert.deepEqual(sortSearchExhibitions(shows, profile, 'closing_soonest', NOW).map(e => e.id), ['b', 'a', 'c']);
        assert.deepEqual(sortSearchExhibitions(shows, profile, 'recommended', NOW).map(e => e.id)[0], 'a');
    });
});
