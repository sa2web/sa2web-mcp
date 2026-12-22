// Synced from redom AgentTextMatch.ts by scripts/sync-page-reader.mjs.
/**
 * Language-neutral text normalization for literal lookups and lexical ranking.
 *
 * Page labels arrive with presentation noise that is invisible to users:
 * full-width characters, non-breaking or zero-width spaces, soft hyphens,
 * typographic quotes/dashes and line breaks inside a label. A literal query
 * must still match them. Normalization never changes letters or word order;
 * looser comparisons (accents, term order) are exposed separately so callers
 * can report them as hints instead of silently treating them as matches.
 */
// Scripts written without spaces between words. Bigrams make them searchable
// without a dictionary; other scripts are split on Unicode word boundaries.
// Script_Extensions keeps shared marks such as the kana prolonged sound "ー"
// inside their run; shared punctuation still separates terms.
const UNSPACED_SCRIPTS = "\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}" +
    "\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}";
const UNSPACED = `(?:(?![\\p{P}\\p{S}\\s])[${UNSPACED_SCRIPTS}])`;
const UNSPACED_RUN = new RegExp(`^${UNSPACED}+$`, "u");
const TERM = new RegExp(`${UNSPACED}+|(?:(?!${UNSPACED})[\\p{L}\\p{M}\\p{N}_-])+`, "gu");
/** Case-folded, NFKC text with invisible formatting and spacing unified. */
export function normalizeAgentText(text) {
    return String(text ?? "")
        .normalize("NFKC")
        .toLocaleLowerCase()
        .replace(/[­​-‍⁠﻿]/g, "")
        .replace(/[‘’‚‛′]/g, "'")
        .replace(/[“”„‟″]/g, '"')
        .replace(/[‐-―−]/g, "-")
        .replace(/\s+/g, " ")
        .trim();
}
/** Removes Latin/Greek/Cyrillic combining accents only; other scripts keep their marks. */
export function foldAgentDiacritics(text) {
    return text.normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC");
}
/** Literal containment after presentation-only normalization. */
export function agentTextIncludes(haystack, needle) {
    return normalizeAgentText(haystack).includes(normalizeAgentText(needle));
}
/** Unicode-aware lexical terms: words for spaced scripts, bigrams otherwise. */
export function agentSearchTerms(text) {
    const terms = [];
    for (const run of normalizeAgentText(text).match(TERM) || []) {
        if (!UNSPACED_RUN.test(run) || run.length === 1) {
            terms.push(run);
            continue;
        }
        const characters = Array.from(run);
        for (let index = 0; index < characters.length - 1; index++)
            terms.push(characters[index] + characters[index + 1]);
    }
    return terms;
}
/**
 * Prepared comparison for one query. `matches` is the literal test; `near`
 * reports labels that differ only by accents or by term order/spacing. Near
 * labels are hints for a follow-up exact lookup, never substitute targets.
 */
export function agentTextMatcher(query) {
    const literal = normalizeAgentText(query);
    const folded = foldAgentDiacritics(literal);
    const terms = [...new Set(agentSearchTerms(literal).map(foldAgentDiacritics))];
    return {
        literal,
        matches: (label) => normalizeAgentText(label).includes(literal),
        near(label) {
            if (!literal)
                return false;
            const candidate = foldAgentDiacritics(normalizeAgentText(label));
            if (candidate.includes(folded))
                return true;
            if (terms.length < 2)
                return false;
            const labelTerms = new Set(agentSearchTerms(candidate));
            return terms.every((term) => labelTerms.has(term));
        },
    };
}
