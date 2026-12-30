import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadPreferencesData } from './catalog';
import { EXHIBITION_TAGS } from './tags';
import { translations } from './translations';

const tEn = (k: string) => translations.en[k] || k;

describe('loadPreferencesData', () => {
    it('returns curated Paris flagship venues (excluding Pompidou and Vivienne) and all 17 grouped tags', () => {
        const prefs = loadPreferencesData(undefined, 'en', tEn);

        assert.ok(prefs.curatedVenues.length >= 20, `Expected >= 20 curated venues, got ${prefs.curatedVenues.length}`);
        const curatedNames = prefs.curatedVenues.map(v => v.name);

        assert.equal(curatedNames.some(n => /pompidou/i.test(n)), false);
        assert.equal(curatedNames.some(n => /vivienne/i.test(n)), false);
        assert.equal(curatedNames.some(n => /arts décoratifs/i.test(n)), true);
        assert.equal(curatedNames.some(n => /lafayette anticipations/i.test(n)), true);
        assert.equal(curatedNames.some(n => /galliera/i.test(n)), true);

        // No double spaces in display venue names
        for (const v of prefs.allVenues) {
            assert.equal(v.name.includes('  '), false, `Venue name has double space: "${v.name}"`);
        }

        // All 17 canonical tags across 3 groups
        assert.equal(prefs.tagGroups.length, 3);
        const tags = prefs.tagGroups.flatMap(g => g.tags.map(t => t.id));
        assert.equal(tags.length, 17);
        assert.deepEqual(tags, [...EXHIBITION_TAGS]);
        assert.deepEqual(prefs.favoriteVenueIds, []);
        assert.deepEqual(prefs.favoriteTags, []);
    });
});
