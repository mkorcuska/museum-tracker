import { DiscoverCard, DiscoverRowId, ScoringExhibition, isClosingSoon } from './scoring';

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export type PillVariant = 'urgent' | 'new' | 'opening' | 'wildcard' | 'radar' | 'major';

export interface CardPill {
    text: string;
    variant: PillVariant;
}

export interface PresentedDiscoverCard {
    exhibition: ScoringExhibition;
    slotRole: DiscoverCard['slotRole'];
    pill: CardPill | null;
    dateText: string;
    isUrgentDate: boolean;
    arrondissement: string | null;
    url: string;
    placeholderGradient: string;
    isMustSee: boolean;
}

const PLACEHOLDER_GRADIENTS = [
    'linear-gradient(135deg, #6E5A4F 0%, #3E332D 100%)',
    'linear-gradient(135deg, #4F6358 0%, #2D3B34 100%)',
    'linear-gradient(135deg, #4A5A6A 0%, #2A3540 100%)',
    'linear-gradient(135deg, #7A5448 0%, #4A3028 100%)',
    'linear-gradient(135deg, #645B6E 0%, #393342 100%)',
    'linear-gradient(135deg, #73654B 0%, #423929 100%)',
];

export function pickPlaceholderGradient(id: string): string {
    let hash = 0;
    for (let i = 0; i < id.length; i++) {
        hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
    }
    return PLACEHOLDER_GRADIENTS[hash % PLACEHOLDER_GRADIENTS.length];
}

export function formatArrondissement(zipcode: string | null | undefined): string | null {
    if (!zipcode) return null;
    const match = zipcode.trim().match(/^750(0[1-9]|1[0-9]|20)$/);
    if (!match) return null;
    const num = Number.parseInt(match[1], 10);
    return num === 1 ? '1er' : `${num}e`;
}

function formatShortDate(date: Date, lang: 'en' | 'fr'): string {
    return date.toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-US', {
        day: 'numeric',
        month: 'short',
    });
}

function daysUntilEnd(endDate: Date, now: Date): number {
    const endDay = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.round((endDay.getTime() - nowDay.getTime()) / MS_PER_DAY));
}

function makeClosingPill(exhibition: ScoringExhibition, now: Date, t: (k: string) => string): CardPill {
    const days = daysUntilEnd(exhibition.endDate, now);
    if (days <= 0) return { text: t('badge_closing_today'), variant: 'urgent' };
    if (days === 1) return { text: t('badge_closing_tomorrow'), variant: 'urgent' };
    return { text: t('badge_closing_in_days').replace('{n}', String(days)), variant: 'urgent' };
}

/**
 * Enforces the one-pill rule and contextual date metadata from docs/DESIGN.md Section 5.
 */
export function presentDiscoverCard(
    card: DiscoverCard,
    rowId: DiscoverRowId,
    lang: 'en' | 'fr',
    t: (key: string) => string,
    url: string,
    zipcode: string | null | undefined,
    now: Date = new Date()
): PresentedDiscoverCard {
    const { exhibition, slotRole, showSomethingDifferentPill } = card;
    const closingSoon = isClosingSoon(exhibition, now, 21);
    const startShort = formatShortDate(exhibition.startDate, lang);
    const endShort = formatShortDate(exhibition.endDate, lang);
    const daysSinceStart = (now.getTime() - exhibition.startDate.getTime()) / MS_PER_DAY;

    let pill: CardPill | null = null;
    let dateText = t('date_through').replace('{date}', endShort);
    let isUrgentDate = false;

    if (showSomethingDifferentPill) {
        // Wildcard keeps its quiet pill; if closing soon, tint date line amber rather than stacking two pills
        pill = { text: t('badge_something_different'), variant: 'wildcard' };
        if (closingSoon) {
            dateText = t('date_ends').replace('{date}', endShort);
            isUrgentDate = true;
        }
    } else if (rowId === 'closing_soon') {
        pill = makeClosingPill(exhibition, now, t);
        dateText = t('date_through').replace('{date}', endShort);
    } else if (rowId === 'under_the_radar') {
        pill = null;
        dateText = t('date_through').replace('{date}', endShort);
    } else if (rowId === 'major_shows') {
        pill = closingSoon ? makeClosingPill(exhibition, now, t) : null;
        dateText = t('date_through').replace('{date}', endShort);
    } else if (rowId === 'new_and_opening' || rowId === 'at_the_galleries') {
        if (exhibition.startDate > now) {
            pill = { text: t('badge_opens').replace('{date}', startShort), variant: 'opening' };
            dateText = t('date_through').replace('{date}', endShort);
        } else if (daysSinceStart >= 0 && daysSinceStart <= 14) {
            pill = { text: t('badge_new'), variant: 'new' };
            dateText = `${t('date_opened').replace('{date}', startShort)} · ${t('date_through').replace('{date}', endShort)}`;
        } else {
            pill = null;
            dateText = t('date_through').replace('{date}', endShort);
        }
    }

    return {
        exhibition,
        slotRole,
        pill,
        dateText,
        isUrgentDate,
        arrondissement: formatArrondissement(zipcode),
        url: url || '#',
        placeholderGradient: pickPlaceholderGradient(exhibition.id),
        isMustSee: exhibition.userPriority === 'Must See',
    };
}

/**
 * Search / Browse All one-pill priority from docs/DESIGN.md Section 5:
 * Closing in Xd > Under the Radar > Major Show > New / Opens.
 */
export function getSearchRowPill(
    exhibition: ScoringExhibition,
    now: Date,
    t: (key: string) => string
): CardPill | null {
    if (exhibition.startDate <= now && isClosingSoon(exhibition, now, 21)) {
        return makeClosingPill(exhibition, now, t);
    }
    if (exhibition.isEditorPick) {
        return { text: t('pill_under_the_radar'), variant: 'radar' };
    }
    if (exhibition.isHighValueVenue && exhibition.venueType !== 'gallery') {
        return { text: t('pill_major_show'), variant: 'major' };
    }
    const daysSinceStart = (now.getTime() - exhibition.startDate.getTime()) / MS_PER_DAY;
    if (exhibition.startDate > now && -daysSinceStart <= 5) {
        return { text: t('badge_opens').replace('{date}', formatShortDate(exhibition.startDate, 'en')), variant: 'opening' };
    }
    if (daysSinceStart >= 0 && daysSinceStart <= 14) {
        return { text: t('badge_new'), variant: 'new' };
    }
    return null;
}

export function getSearchRowPillLocalized(
    exhibition: ScoringExhibition,
    now: Date,
    lang: 'en' | 'fr',
    t: (key: string) => string
): CardPill | null {
    if (exhibition.startDate <= now && isClosingSoon(exhibition, now, 21)) {
        return makeClosingPill(exhibition, now, t);
    }
    if (exhibition.isEditorPick) {
        return { text: t('pill_under_the_radar'), variant: 'radar' };
    }
    if (exhibition.isHighValueVenue && exhibition.venueType !== 'gallery') {
        return { text: t('pill_major_show'), variant: 'major' };
    }
    const daysSinceStart = (now.getTime() - exhibition.startDate.getTime()) / MS_PER_DAY;
    if (exhibition.startDate > now && -daysSinceStart <= 5) {
        return { text: t('badge_opens').replace('{date}', formatShortDate(exhibition.startDate, lang)), variant: 'opening' };
    }
    if (daysSinceStart >= 0 && daysSinceStart <= 14) {
        return { text: t('badge_new'), variant: 'new' };
    }
    return null;
}

export function formatDateRange(startDate: Date, endDate: Date, lang: 'en' | 'fr'): string {
    const start = formatShortDate(startDate, lang);
    const end = formatShortDate(endDate, lang);
    return `${start} – ${end}`;
}

export function formatReceptionLine(
    start: Date,
    end: Date | undefined,
    lang: 'en' | 'fr',
    t: (key: string) => string
): string {
    const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
    const dayStr = start.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
    const timeOpts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false };
    const startTime = start.toLocaleTimeString(locale, timeOpts);
    const endTime = end ? end.toLocaleTimeString(locale, timeOpts) : '';
    const range = endTime ? `${startTime}–${endTime}` : startTime;
    return `${t('drawer_opening_reception')} ${dayStr} ${range}`;
}
