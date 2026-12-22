// Synced from redom AgentComparison.ts by scripts/sync-page-reader.mjs.
/** Corrections allowed before a contradictory answer ends the run incomplete. */
export const MAX_COMPARISON_REFUSALS = 2;
/** Earlier pages whose results stay listed. */
const EARLIER_PAGES = 3;
const MAX_LISTS = 6;
const MAX_COLUMNS = 4;
const MAX_ENTRIES = 300;
const LABEL_CHARS = 100;
/** A record name shorter than this is too common a string to look for in an answer. */
const LABEL_MATCH_MIN_CHARS = 8;
/** Columns of one list: the same position and unit in at least 3 and 80% of its records, with differing values. */
export function comparedColumns(records) {
    const columns = new Map();
    for (const record of records.slice(0, MAX_ENTRIES)) {
        for (const field of record.fields) {
            const key = JSON.stringify([field.path, field.prefix, field.suffix]);
            let column = columns.get(key);
            if (!column)
                columns.set(key, column = { path: field.path, prefix: field.prefix, suffix: field.suffix, entries: [] });
            column.entries.push({ label: record.label.replace(/\s+/g, " ").trim().slice(0, LABEL_CHARS), raw: field.raw, value: field.value });
        }
    }
    return [...columns.values()]
        .filter((column) => column.entries.length >= 3 && column.entries.length >= records.length * 0.8 &&
        new Set(column.entries.map((entry) => entry.value)).size > 1)
        .slice(0, MAX_COLUMNS);
}
/** Lists as a page_overview result reports them; anything malformed is dropped. */
export function parseComparedLists(value) {
    if (!Array.isArray(value))
        return [];
    const lists = [];
    for (const item of value.slice(0, MAX_LISTS)) {
        if (!item || typeof item.ref !== "string" || !Array.isArray(item.columns))
            continue;
        const columns = [];
        for (const column of item.columns.slice(0, MAX_COLUMNS)) {
            if (!column || !Array.isArray(column.entries))
                continue;
            const entries = column.entries.slice(0, MAX_ENTRIES).filter((entry) => entry && typeof entry.label === "string" && typeof entry.raw === "string" && Number.isFinite(entry.value));
            if (entries.length >= 3)
                columns.push({ ...(typeof column.path === "string" ? { path: column.path } : {}), prefix: String(column.prefix || ""), suffix: String(column.suffix || ""), entries });
        }
        if (columns.length)
            lists.push({ ref: item.ref, records: Number(item.records) || columns[0].entries.length, columns });
    }
    return lists;
}
export function validComparison(value) {
    const plan = value;
    if (!plan || typeof plan !== "object" || (plan.order !== "lowest" && plan.order !== "highest"))
        return undefined;
    const count = Number.isInteger(plan.count) ? Math.min(10, Math.max(1, plan.count)) : 1;
    return { by: String(plan.by || "").replace(/\s+/g, " ").trim().slice(0, 80), order: plan.order, count };
}
/** The first `count` records in the asked order, plus every record tied with the last of them. */
export function pickCompared(column, plan) {
    const sign = plan.order === "lowest" ? 1 : -1;
    // Array.sort is stable: equal values keep page order.
    const sorted = [...column.entries].sort((a, b) => sign * (a.value - b.value));
    const picked = sorted.slice(0, plan.count);
    const last = picked[picked.length - 1];
    for (const entry of sorted.slice(plan.count)) {
        if (entry.value !== last.value || picked.length >= plan.count + 5)
            break;
        picked.push(entry);
    }
    return picked;
}
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
/** Text beside a number, without the spacing, brackets and emphasis marks an answer may add. */
const tidy = (text) => text.replace(/[\s()[\]:;,.*_]/g, "").toLowerCase();
const plain = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();
/** Values of this column that the answer cites with the column's unit beside the number. */
function citedValues(answer, column) {
    const prefix = tidy(column.prefix);
    const suffix = tidy(column.suffix);
    const cited = new Set();
    if (!prefix && !suffix)
        return cited;
    const values = new Set(column.entries.map((entry) => entry.value));
    for (const match of answer.matchAll(NUMBER)) {
        const value = Number(match[0].replace(/,/g, ""));
        if (!values.has(value))
            continue;
        const start = match.index;
        const before = tidy(answer.slice(Math.max(0, start - 24), start));
        const after = tidy(answer.slice(start + match[0].length, start + match[0].length + 24));
        if ((prefix && before.endsWith(prefix)) || (suffix && after.startsWith(suffix)))
            cited.add(value);
    }
    return cited;
}
const describe = (entries) => entries.map((entry, index) => `${entries.length > 1 ? `${index + 1}. ` : ""}${entry.raw} ${JSON.stringify(entry.label)}`).join("; ");
export class AgentComparison {
    candidates() {
        return (this.current?.lists ?? []).flatMap(list => list.columns.map((column, index) => ({
            id: JSON.stringify([list.ref, column.path ?? index, column.prefix, column.suffix]), list, column,
        })));
    }
    /** The model binds task meaning to an observed column; arithmetic stays deterministic.
     * No vocabulary, currency conversion, site selector or default DOM position chooses it. */
    selectionRequest() {
        const candidates = this.candidates();
        if (!candidates.length || this.selected !== undefined)
            return undefined;
        return candidates.map((item, index) => ({ id: `column-${index}`, listRef: item.list.ref,
            prefix: item.column.prefix, suffix: item.column.suffix,
            samples: item.column.entries.slice(0, 2).map(entry => ({ record: entry.label, raw: entry.raw })),
        }));
    }
    selectColumn(value) {
        if (value === null) {
            this.selected = null;
            return true;
        }
        if (typeof value !== "string" || !/^column-\d+$/.test(value))
            return false;
        const candidate = this.candidates()[Number(value.slice(7))];
        if (!candidate)
            return false;
        this.selected = candidate.id;
        return true;
    }
    selectedLists() {
        const candidates = this.candidates();
        const chosen = this.selected === undefined && candidates.length === 1 ? candidates[0]
            : candidates.find(candidate => candidate.id === this.selected);
        return chosen ? [{ ...chosen.list, columns: [chosen.column] }] : [];
    }
    constructor(plan, maxRefusals = MAX_COMPARISON_REFUSALS) {
        this.plan = plan;
        this.maxRefusals = maxRefusals;
        /** One summary per earlier document, newest last. */
        this.earlier = [];
        this.refusals = 0;
        this.selectionKey = "";
    }
    get exhausted() { return this.refusals > this.maxRefusals; }
    get asked() {
        return `${this.plan.order}${this.plan.by ? ` ${this.plan.by}` : ""}, ${this.plan.count} record${this.plan.count === 1 ? "" : "s"}`;
    }
    lines(lists, withRefs) {
        return lists.flatMap((list) => list.columns.map((column) => {
            const picked = pickCompared(column, this.plan);
            const ties = picked.length > this.plan.count ? ` (${picked.length} records, the last ones tie)` : "";
            return `- list${withRefs ? ` [ref=${list.ref}]` : ""} (${column.entries.length} of ${list.records} records compared): ${this.plan.order}${ties} ${describe(picked)}`;
        }));
    }
    /** The lists of the page as now observed. A document seen again replaces its earlier result. */
    observe(page, lists) {
        if (this.current && this.current.documentId !== page.documentId && this.selectedLists().length) {
            const text = `- page ${JSON.stringify(this.current.title.slice(0, 80))}: ${this.lines(this.selectedLists(), false).slice(0, 2).map((line) => line.slice(2)).join(" | ")}`;
            this.earlier = [...this.earlier.filter((entry) => entry.documentId !== this.current.documentId), { documentId: this.current.documentId, text }].slice(-EARLIER_PAGES);
        }
        this.earlier = this.earlier.filter((entry) => entry.documentId !== page.documentId);
        this.current = { documentId: page.documentId, title: page.title, lists: [...lists] };
        const key = JSON.stringify([page.documentId, this.candidates().map(candidate => candidate.id)]);
        if (key !== this.selectionKey) {
            this.selectionKey = key;
            this.selected = undefined;
        }
    }
    /** Context section: what the task compares and the exact result for each list. */
    section() {
        const selected = this.selectedLists();
        const now = selected.length ? this.lines(selected, true) : ["- no list with an unambiguously selected comparable number column on the current page. Read the desired quantity before comparing; unrelated columns are not task results."];
        return [
            "## Computed comparison (exact, computed by the host from the page: copy the record from here, do not compare the numbers yourself)",
            `The task asks for: ${this.asked}.`,
            "Current page:",
            ...now,
            ...(this.earlier.length ? ["Earlier pages (a list that continues over several pages is ranked page by page; compare these results):", ...this.earlier.map((entry) => entry.text)] : []),
        ].join("\n");
    }
    /**
     * Why a proposed answer contradicts the comparison on the current page, else undefined.
     * A list contradicts when the answer cites values (or names records) of one of its columns
     * without the computed ones. Exhaustion never makes a contradiction valid.
     */
    mismatch(answer) {
        if (!this.current)
            return undefined;
        const text = plain(answer);
        for (const list of this.selectedLists()) {
            let wrong;
            let agrees = false;
            for (const column of list.columns) {
                const picked = pickCompared(column, this.plan).slice(0, this.plan.count);
                const cited = citedValues(answer, column);
                if (cited.size) {
                    if (picked.every((entry) => cited.has(entry.value)))
                        agrees = true;
                    else
                        wrong ?? (wrong = { picked, cited: column.entries.filter((entry) => cited.has(entry.value)).map((entry) => entry.raw).slice(0, 3) });
                    continue;
                }
                // No value cited. With a single column the records the answer names say which were picked.
                if (list.columns.length !== 1)
                    continue;
                const named = (entry) => entry.label.length >= LABEL_MATCH_MIN_CHARS && text.includes(plain(entry.label));
                if (picked.some(named))
                    agrees = true;
                else {
                    const others = column.entries.filter(named);
                    if (others.length)
                        wrong = { picked, cited: others.map((entry) => JSON.stringify(entry.label)).slice(0, 3) };
                }
            }
            if (wrong && !agrees) {
                this.refusals++;
                return `The answer does not match the computed comparison (${this.asked}). In list [ref=${list.ref}] on the current page the ${this.plan.order} is ${describe(wrong.picked)}, but the answer gives ${[...new Set(wrong.cited)].join(", ")}. Answer with the computed record${wrong.picked.length === 1 ? "" : "s"}. If the task compares a different list or quantity, read that one first and say so in the answer.`;
            }
        }
        return undefined;
    }
}
