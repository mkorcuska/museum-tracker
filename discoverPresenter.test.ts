import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import { join } from 'path';
import { Venue } from './types';
import {
    formatArrondissement,
    formatDateRange,
    formatReceptionLine,
    getSearchRowPill,
    presentDiscoverCard,
} from './discoverPresenter';
import { DiscoverCard, ScoringExhibition } from './scoring';
import { translations } from './translations';

const NOW = new Date('2026-12-30T12:00:00Z');
const tEn = (k: string) => translations.en[k] || k;

function daysFromNow(days: number): Date {
    return new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);
}

function makeCard(overrides: Partial<ScoringExhibition>, cardOverrides: Partial<DiscoverCard> = {}): DiscoverCard {
    const exhibition: ScoringExhibition = {
        id: '1',
        title: 'Test Exhibition',
        venueId: 'louvre',
        venueName: 'Musée du Louvre',
        isHighValueVenue: true,
        venueType: 'institution',
        tier: null,
        startDate: daysFromNow(-30),
        endDate: daysFromNow(60),
        coverUrl: 'https://cdn.paris.fr/img.jpg',
        tags: ['Photography'],
        isEditorPick: false,
        endDateEstimated: false,
        ...overrides,
    };
    return {
        exhibition,
        slotRole: 'standard',
        showSomethingDifferentPill: false,
        score: 5,
        ...cardOverrides,
    };
}

describe('Flagship venue list & normalized matching', () => {
    it('matches accented and double-spaced flagship names and excludes Pompidou and Vivienne', () => {
        const hvList = fs
            .readFileSync(join(process.cwd(), 'high-value-venues.txt'), 'utf-8')
            .split('\n')
            .map(l => l.trim())
            .filter(Boolean);

        const isHv = (name: string) => new Venue({ name, city: 'Paris' }, hvList).isHighValue;

        assert.equal(isHv('Musée des Arts décoratifs'), true);
        assert.equal(isHv('Musée des Arts Decoratifs'), true);
        assert.equal(isHv('Palais  Galliera - musée de la Mode de Paris'), true);
        assert.equal(isHv('Bourse de commerce - Pinault Collection'), true);
        assert.equal(isHv('Lafayette Anticipations'), true);
        assert.equal(isHv('Centre Pompidou'), false);
        assert.equal(isHv('Vivienne Art Galerie'), false);
    });
});

describe('discoverPresenter one-pill rule', () => {
    it('formats Paris arrondissements accurately', () => {
        assert.equal(formatArrondissement('75001'), '1er');
        assert.equal(formatArrondissement('75007'), '7e');
        assert.equal(formatArrondissement('75020'), '20e');
        assert.equal(formatArrondissement('92200'), null);
        assert.equal(formatArrondissement(null), null);
    });

    it('keeps only the Something different pill on wildcards and tints date line amber if closing soon', () => {
        const card = makeCard(
            { endDate: daysFromNow(5) },
            { slotRole: 'wildcard', showSomethingDifferentPill: true }
        );
        const presented = presentDiscoverCard(card, 'major_shows', 'en', tEn, 'https://example.org', '75001', NOW);
        assert.equal(presented.pill?.variant, 'wildcard');
        assert.equal(presented.pill?.text, 'Something different');
        assert.equal(presented.isUrgentDate, true);
        assert.ok(presented.dateText.startsWith('Ends '));
    });

    it('applies row-specific pill rules for Closing Soon, Under the Radar, Major Shows, and New & Opening', () => {
        const closing = presentDiscoverCard(
            makeCard({ endDate: daysFromNow(4) }),
            'closing_soon',
            'en',
            tEn,
            'https://example.org',
            '75007',
            NOW
        );
        assert.equal(closing.pill?.variant, 'urgent');
        assert.equal(closing.pill?.text, 'Closing in 4 days');

        const radar = presentDiscoverCard(
            makeCard({ isEditorPick: true, editorNote: 'Hidden gem' }),
            'under_the_radar',
            'en',
            tEn,
            'https://example.org',
            '75003',
            NOW
        );
        assert.equal(radar.pill, null);

        const major = presentDiscoverCard(
            makeCard({ endDate: daysFromNow(45) }),
            'major_shows',
            'en',
            tEn,
            'https://example.org',
            '75001',
            NOW
        );
        assert.equal(major.pill, null);

        const upcoming = presentDiscoverCard(
            makeCard({ startDate: daysFromNow(3) }),
            'new_and_opening',
            'en',
            tEn,
            'https://example.org',
            '75004',
            NOW
        );
        assert.equal(upcoming.pill?.variant, 'opening');

        const brandNew = presentDiscoverCard(
            makeCard({ startDate: daysFromNow(-4) }),
            'new_and_opening',
            'en',
            tEn,
            'https://example.org',
            '75004',
            NOW
        );
        assert.equal(brandNew.pill?.variant, 'new');
        assert.equal(brandNew.pill?.text, 'New');
    });

    it('enforces Search one-pill priority: Closing > Under the Radar > Major Show > New', () => {
        const allFour = makeCard({
            endDate: daysFromNow(5),
            isEditorPick: true,
            isHighValueVenue: true,
            startDate: daysFromNow(-2),
        }).exhibition;
        assert.equal(getSearchRowPill(allFour, NOW, tEn)?.variant, 'urgent');

        const radarMajorNew = makeCard({
            endDate: daysFromNow(40),
            isEditorPick: true,
            isHighValueVenue: true,
            startDate: daysFromNow(-2),
        }).exhibition;
        assert.equal(getSearchRowPill(radarMajorNew, NOW, tEn)?.variant, 'radar');

        const majorNew = makeCard({
            endDate: daysFromNow(40),
            isEditorPick: false,
            isHighValueVenue: true,
            startDate: daysFromNow(-2),
        }).exhibition;
        assert.equal(getSearchRowPill(majorNew, NOW, tEn)?.variant, 'major');

        const justNew = makeCard({
            endDate: daysFromNow(40),
            isEditorPick: false,
            isHighValueVenue: false,
            startDate: daysFromNow(-2),
        }).exhibition;
        assert.equal(getSearchRowPill(justNew, NOW, tEn)?.variant, 'new');

        const none = makeCard({
            endDate: daysFromNow(40),
            isEditorPick: false,
            isHighValueVenue: false,
            startDate: daysFromNow(-30),
        }).exhibition;
        assert.equal(getSearchRowPill(none, NOW, tEn), null);
    });

    it('formats date ranges and opening reception lines cleanly', () => {
        const range = formatDateRange(new Date('2026-10-12T10:00:00Z'), new Date('2027-01-15T10:00:00Z'), 'en');
        assert.ok(range.includes('–'));
        const rec = formatReceptionLine(
            new Date('2027-01-14T18:00:00Z'),
            new Date('2027-01-14T21:00:00Z'),
            'en',
            tEn
        );
        assert.ok(rec.startsWith('Opening reception '));
        assert.ok(rec.includes('–'));
    });
});
