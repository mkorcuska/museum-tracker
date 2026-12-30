/**
 * Canonical 17-tag exhibition taxonomy from docs/DESIGN.md Section 8.
 * Stored as canonical English strings in SQLite (exhibitions.tags, user_favorite_tags.tag)
 * and translated for display via translations.ts (`tag_<tag>`).
 */

export const MEDIUM_SUBJECT_TAGS = [
    'Photography',
    'Sculpture & Installation',
    'Performance & Live Art',
    'Fashion & Textiles',
    'Design & Decorative Arts',
    'Architecture & Urbanism',
    'Cinema, Music & Pop Culture',
    'History & Society',
    'World Cultures',
    'Science & Nature',
] as const;

export const ERA_TAGS = [
    'Classical & Old Masters',
    'Modern Art',
    'Contemporary',
] as const;

export const STYLE_APPROACH_TAGS = [
    'Abstract',
    'Figurative & Realism',
    'Conceptual',
    'Immersive & Digital',
] as const;

export const EXHIBITION_TAGS = [
    ...MEDIUM_SUBJECT_TAGS,
    ...ERA_TAGS,
    ...STYLE_APPROACH_TAGS,
] as const;

export type ExhibitionTag = (typeof EXHIBITION_TAGS)[number];

export interface TagGroup {
    id: 'medium_subject' | 'era' | 'style_approach';
    translationKey: string;
    tags: readonly ExhibitionTag[];
}

export const TAG_GROUPS: readonly TagGroup[] = [
    {
        id: 'medium_subject',
        translationKey: 'tag_group_medium_subject',
        tags: MEDIUM_SUBJECT_TAGS,
    },
    {
        id: 'era',
        translationKey: 'tag_group_era',
        tags: ERA_TAGS,
    },
    {
        id: 'style_approach',
        translationKey: 'tag_group_style_approach',
        tags: STYLE_APPROACH_TAGS,
    },
];

export const MAX_TAGS_PER_EXHIBITION = 3;

const EXHIBITION_TAG_SET = new Set<string>(EXHIBITION_TAGS);

export function isExhibitionTag(value: unknown): value is ExhibitionTag {
    return typeof value === 'string' && EXHIBITION_TAG_SET.has(value);
}

export function tagTranslationKey(tag: ExhibitionTag): string {
    return `tag_${tag}`;
}

/**
 * Validates raw tag input (either an array or a JSON array string) against
 * the canonical 17-tag enum. Trims strings, drops unknown or non-string entries,
 * deduplicates while preserving order, and caps at MAX_TAGS_PER_EXHIBITION (3).
 */
export function validateTags(raw: unknown): ExhibitionTag[] {
    let parsed: unknown = raw;

    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return [];
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            return [];
        }
    }

    if (!Array.isArray(parsed)) return [];

    const seen = new Set<ExhibitionTag>();
    const valid: ExhibitionTag[] = [];

    for (const item of parsed) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!isExhibitionTag(trimmed)) continue;
        if (seen.has(trimmed)) continue;
        seen.add(trimmed);
        valid.push(trimmed);
        if (valid.length >= MAX_TAGS_PER_EXHIBITION) break;
    }

    return valid;
}

/**
 * Parses a SQLite JSON text column into validated canonical ExhibitionTag values.
 * Returns [] for NULL, empty strings, or malformed JSON.
 */
export function parseStoredTags(raw: string | null | undefined): ExhibitionTag[] {
    if (!raw) return [];
    return validateTags(raw);
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
    ndash: '–',
    mdash: '—',
    hellip: '…',
    laquo: '«',
    raquo: '»',
    eacute: 'é',
    egrave: 'è',
    ecirc: 'ê',
    euml: 'ë',
    Eacute: 'É',
    Egrave: 'È',
    Ecirc: 'Ê',
    agrave: 'à',
    acirc: 'â',
    Agrave: 'À',
    ccedil: 'ç',
    Ccedil: 'Ç',
    icirc: 'î',
    iuml: 'ï',
    ocirc: 'ô',
    oelig: 'œ',
    OElig: 'Œ',
    ugrave: 'ù',
    ucirc: 'û',
    uuml: 'ü',
};

function decodeHtmlEntities(input: string): string {
    return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        }
        if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        }
        return NAMED_HTML_ENTITIES[entity] ?? match;
    });
}

/**
 * Strips HTML markup, decodes common HTML entities (including French diacritics),
 * and collapses whitespace into a single clean text string.
 */
export function stripHtmlToText(html: string | null | undefined): string {
    if (!html) return '';
    const withSpaces = html
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section|article)>/gi, ' ')
        .replace(/<[^>]+>/g, '');
    return decodeHtmlEntities(withSpaces)
        .replace(/\s+/g, ' ')
        .trim();
}
