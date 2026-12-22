// Synced from redom AgentCollectionNumbers.ts by scripts/sync-page-reader.mjs.
// Digits with an optional decimal point; commas only as complete thousands groups ("1,899").
const numericText = /^([^0-9+\-]{0,12})([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)([^0-9]{0,12})$/;
const numericValue = (digits) => Number(digits.replace(/,/g, ""));
export function collectionNumericFields(record, excluded, textOf) {
    const fields = [];
    const seen = new Set();
    for (const candidate of Array.from(record.querySelectorAll("*")).slice(0, 400)) {
        if (excluded(candidate))
            continue;
        let element = candidate;
        let raw = textOf(element).replace(/\s+/g, " ").trim();
        let match = numericText.exec(raw);
        if (!match)
            continue;
        // A number and its unit are often separate spans. Lift only while the
        // parent still contains exactly the same single number, never another field.
        while (element.parentElement && element.parentElement !== record) {
            const parent = element.parentElement;
            if (excluded(parent))
                break;
            const parentText = textOf(parent).replace(/\s+/g, " ").trim();
            const parentMatch = numericText.exec(parentText);
            if (!parentMatch || numericValue(parentMatch[2]) !== numericValue(match[2]))
                break;
            element = parent;
            raw = parentText;
            match = parentMatch;
        }
        if (seen.has(element))
            continue;
        seen.add(element);
        const path = [];
        for (let current = element; current !== record && current.parentElement; current = current.parentElement)
            path.unshift(Array.from(current.parentElement.children).indexOf(current));
        const value = numericValue(match[2]);
        // A bare number has no local field identity. Keep it in the original text,
        // but do not invent a comparable numeric column for it.
        if (!Number.isFinite(value) || (!match[1].trim() && !match[3].trim()))
            continue;
        fields.push({ path: path.join("/"), raw, value, prefix: match[1].trim(), suffix: match[3].trim() });
    }
    return fields;
}
export function summarizeCollectionNumbers(records) {
    const columns = new Map();
    for (const record of records) {
        for (const field of record.fields) {
            const key = JSON.stringify([field.path, field.prefix, field.suffix]);
            let column = columns.get(key);
            if (!column) {
                column = { path: field.path, prefix: field.prefix, suffix: field.suffix, items: [] };
                columns.set(key, column);
            }
            column.items.push({
                ref: record.ref, text: record.text.slice(0, 80),
                raw: field.raw, value: field.value,
            });
        }
    }
    const varies = (column) => new Set(column.items.map(item => item.value)).size > 1;
    return [...columns.values()]
        .filter(column => column.items.length >= 3 && column.items.length >= records.length * 0.8)
        .sort((a, b) => Number(varies(b)) - Number(varies(a)))
        .slice(0, 32)
        .map(column => {
        const ascending = [...column.items].sort((a, b) => a.value - b.value);
        const descending = [...column.items].sort((a, b) => b.value - a.value);
        return {
            fieldPath: column.path, prefix: column.prefix, suffix: column.suffix,
            compared: column.items.length, records: records.length,
            minimum: ascending[0].value, minimumCount: ascending.filter(item => item.value === ascending[0].value).length,
            maximum: descending[0].value, maximumCount: descending.filter(item => item.value === descending[0].value).length,
            ranking: "Individual records, not distinct values. Equal values retain source order. Top N means the first N record ranks, including equal values.",
            lowest: ascending.slice(0, 3).map((item, index) => ({ recordRank: index + 1, ...item })),
            highest: descending.slice(0, 3).map((item, index) => ({ recordRank: index + 1, ...item })),
        };
    });
}
// Numeric excerpts are read evidence, not actionable DOM handles. Keep the same
// evidence shape as text reads so citation validation cannot silently lose them.
export function numericEvidenceNodes(page) {
    if (!Array.isArray(page.numericColumns))
        return [];
    return page.numericColumns.flatMap(column => [...(column.lowest || []), ...(column.highest || [])])
        .filter(item => typeof item.ref === "string" && typeof item.text === "string")
        .map(item => ({ ref: item.ref, role: "listitem", name: item.text }));
}
/** A callable continuation, so models copy observed column identity instead of
 * constructing DOM paths from prose or treating a unit as a CSS selector.
 */
export function collectionRankHint(scopeRef, column) {
    return {
        tool: "page_rank",
        arguments: {
            ref: scopeRef,
            fieldPath: column.fieldPath,
            prefix: column.prefix,
            suffix: column.suffix,
        },
    };
}
