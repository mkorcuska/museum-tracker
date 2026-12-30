import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    isParisExhibition,
    isQfapListingUrl,
    sanitizeUrl,
    selectBestParisUrl,
} from './fetchExhibitions';

describe('isParisExhibition', () => {
    it('rejects false positives caused by the old "art" substring and non-exhibition events', () => {
        const rejected = [
            { title: 'Paris sport dimanches : Boxe Fit adultes / Boxe enfant au Parc Martin Luther King', qfap_tags: 'Sport' },
            { title: 'Requiem de Mozart & Boléro de Ravel', qfap_tags: 'Concert' },
            { title: "Dancing With Myself / Supersonic 80's Party", qfap_tags: 'Nuit' },
            { title: 'Atelier : Histoires textiles', qfap_tags: 'Expo' },
            { title: 'Spectacle : La Ferme des Animaux', qfap_tags: 'Expo;Théâtre' },
            { title: "Visite guidée de l'exposition Images de la rafle du « billet vert »", qfap_tags: 'Expo;Histoire' },
            { title: 'BOUM 1986 avec Thomas Jolly', qfap_tags: 'Expo;Nuit' },
            { title: 'Workshop de création collective avec Anne Corté', qfap_tags: 'Expo;Atelier' },
            { title: 'Grand entretien avec Grégoire Solotareff', qfap_tags: 'Expo;Littérature' },
            { title: 'Visite animée « Recevoir à la Française »', qfap_tags: 'Expo' },
            { title: 'Visites gustatives de l’expo « Semons nos résistances »', qfap_tags: 'Expo' },
            { title: 'Trois nocturnes exceptionnelles à la Bourse de Commerce', qfap_tags: 'Expo' },
            { title: 'Les baby visite du MAM', qfap_tags: 'Art contemporain;Enfants' },
        ];

        for (const record of rejected) {
            assert.equal(isParisExhibition(record), false, `Expected rejected: ${record.title}`);
        }
    });

    it('keeps real exhibitions including legitimate "atelier" venue/title exceptions and soirée performances', () => {
        const kept = [
            { title: 'Monet, peindre le temps', qfap_tags: 'Expo;Peinture' },
            { title: 'Vuillard. Théâtres intimes', qfap_tags: 'Expo;Peinture' },
            { title: 'Planète Océan, Immersion vers les profondeurs à l’Atelier Des Lumières', qfap_tags: 'Expo' },
            { title: 'Art Brut Ressourcé La « S » Grand Atelier', qfap_tags: 'Expo' },
            { title: 'Théâtre des Fleurs : exposition de portraits de fleurs monumentaux dans le Marais', qfap_tags: 'Art contemporain;Expo;Peinture' },
            { title: "Théâtre d'atelier, une exposition de Quentin Garel", qfap_tags: 'Art contemporain;Expo;Histoire' },
            { title: '« Métamorphoses, le cabaret ! », une soirée performance gratuite à la Galerie du 19M', qfap_tags: 'Expo;Loisirs;Théâtre' },
        ];

        for (const record of kept) {
            assert.equal(isParisExhibition(record), true, `Expected kept: ${record.title}`);
        }
    });
});

describe('Paris URL sanitization and selection', () => {
    it('sanitizes malformed repeated protocols and rejects non-http schemes', () => {
        assert.equal(sanitizeUrl('https://https://www.looloolook.com/'), 'https://www.looloolook.com/');
        assert.equal(sanitizeUrl('http://https://example.org/show'), 'https://example.org/show');
        assert.equal(sanitizeUrl('www.musee-orsay.fr/fr/expo'), 'https://www.musee-orsay.fr/fr/expo');
        assert.equal(sanitizeUrl('mailto:info@example.com'), '');
        assert.equal(sanitizeUrl('javascript:alert(1)'), '');
        assert.equal(sanitizeUrl(''), '');
    });

    it('distinguishes QFAP listing URLs from official museum subdomains', () => {
        assert.equal(isQfapListingUrl('https://www.paris.fr/evenements/monet-116716'), true);
        assert.equal(isQfapListingUrl('https://quefaire.paris.fr/12345'), true);
        assert.equal(isQfapListingUrl('https://www.carnavalet.paris.fr/expositions'), false);
        assert.equal(isQfapListingUrl('https://billetterie-parismusees.paris.fr/'), false);
        assert.equal(isQfapListingUrl('https://www.musee-orsay.fr/fr'), false);
    });

    it('prefers contact_url, then access_link, then address_url before falling back to record.url', () => {
        assert.equal(
            selectBestParisUrl({
                contact_url: 'https://https://www.looloolook.com/',
                access_link: 'https://ticketing.example.com/buy',
                url: 'https://www.paris.fr/evenements/show-1',
            }),
            'https://www.looloolook.com/'
        );

        assert.equal(
            selectBestParisUrl({
                contact_url: null,
                access_link: 'https://www.musee-orsay.fr/fr/programme/agenda/expositions/vuillard',
                url: 'https://www.paris.fr/evenements/show-2',
            }),
            'https://www.musee-orsay.fr/fr/programme/agenda/expositions/vuillard'
        );

        assert.equal(
            selectBestParisUrl({
                contact_url: 'https://www.carnavalet.paris.fr/expo',
                url: 'https://www.paris.fr/evenements/show-3',
            }),
            'https://www.carnavalet.paris.fr/expo'
        );

        assert.equal(
            selectBestParisUrl({
                contact_url: null,
                access_link: null,
                address_url: 'https://www.fondation-hcb.org/expositions',
                url: 'https://www.paris.fr/evenements/show-4',
            }),
            'https://www.fondation-hcb.org/expositions'
        );

        assert.equal(
            selectBestParisUrl({
                contact_url: null,
                access_link: null,
                address_url: null,
                url: 'https://www.paris.fr/evenements/only-qfap-5',
            }),
            'https://www.paris.fr/evenements/only-qfap-5'
        );
    });
});
