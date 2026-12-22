// Synced from redom AgentPageStructure.ts by scripts/sync-page-reader.mjs.
import { displayedTimeLabels } from "./AgentRecordTime.js";
const LINK = "a[href],[role=link]";
const HEADING = "h1,h2,h3,h4,h5,h6,[role=heading]";
const NON_RECORD_REGION = "nav,header,footer,form,[role=navigation],[role=menu],[role=menubar],[role=tablist]";
const DISCOVERY_SAMPLE = 128;
const MAX_CHILDREN = 12000;
/**
 * One structural vocabulary for overview, snapshot, find and retrieval.
 *
 * A collection contains records; a record may contain several action targets.
 * Class names are compared only for repeated structure, never interpreted as
 * business meaning. This view is short-lived: create a new instance for each
 * synchronous read so AJAX replacements and virtual lists cannot reuse stale
 * membership. It caches DOM relationships, not refs or model decisions.
 */
export class AgentPageStructure {
    constructor(access) {
        this.access = access;
        this.collections = new WeakMap();
        this.records = new WeakMap();
        this.scanLimited = false;
    }
    collection(element) {
        const cached = this.collections.get(element);
        if (cached !== undefined)
            return cached || undefined;
        const result = this.discoverCollection(element);
        this.collections.set(element, result || null);
        return result;
    }
    /** The nearest record inside the requested scope owns a nested action target. */
    record(element, boundary) {
        const cached = this.records.get(element);
        if (cached !== undefined)
            return cached || undefined;
        const path = [];
        let result;
        for (let current = element; current && current !== boundary;) {
            path.push(current);
            const parent = current.parentElement;
            if (!parent || !boundary.contains(parent))
                break;
            const items = this.collection(parent)?.items;
            const index = items?.indexOf(current) ?? -1;
            if (index >= 0) {
                result = { element: current, collection: parent, index };
                break;
            }
            const parentRecord = this.records.get(parent);
            if (parentRecord !== undefined) {
                result = parentRecord || undefined;
                break;
            }
            current = parent;
            if (path.length >= 64)
                break;
        }
        for (const node of path)
            this.records.set(node, result || null);
        return result;
    }
    /** Empty repeated siblings are loading evidence, never candidate records.
     * Share this between literal lookup and content reads; neither tool loads DOM.
     */
    slots(records) {
        const parents = new Map();
        for (const record of records) {
            const parent = record.parentElement;
            if (!parent)
                continue;
            const signatures = parents.get(parent) || new Set();
            signatures.add(this.signature(record));
            parents.set(parent, signatures);
        }
        const slots = [];
        for (const [parent, signatures] of parents) {
            if (parent.children.length > MAX_CHILDREN)
                this.scanLimited = true;
            for (const element of Array.from(parent.children).slice(0, MAX_CHILDREN)) {
                if (!signatures.has(this.signature(element)) || this.access.excluded(element))
                    continue;
                const rendered = !!this.access.text(element, 1).trim();
                const rect = element.getBoundingClientRect();
                slots.push({ element, rendered, collapsed: !rendered && (rect.width <= 0 || rect.height <= 0) });
            }
        }
        return slots;
    }
    signature(element) {
        return `${element.tagName}:${Array.from(element.classList).sort().join(" ")}`;
    }
    discoverCollection(element) {
        if (this.access.excluded(element) || element.closest(NON_RECORD_REGION))
            return;
        if (element.children.length > MAX_CHILDREN)
            this.scanLimited = true;
        const children = Array.from(element.children).slice(0, MAX_CHILDREN)
            .filter(child => !this.access.excluded(child) && this.access.text(child, 1000).trim());
        if (!children.length)
            return;
        // Native/ARIA lists already supply record boundaries. Do not require long
        // prose, a date, or three entries to preserve a two-item result list.
        if (element.matches("ul,ol,[role=list]")) {
            const items = children.filter(child => child.matches("li,[role=listitem]"));
            if (items.length && items.length >= children.length / 2)
                return { element, items };
        }
        if (children.length < 3)
            return;
        const signatures = new Map(children.map(child => [child, this.signature(child)]));
        const frequencies = new Map();
        for (const value of signatures.values())
            frequencies.set(value, (frequencies.get(value) || 0) + 1);
        const links = (child) => (child.matches(LINK) ? [child] : Array.from(child.querySelectorAll(LINK)))
            .filter(link => !this.access.excluded(link));
        const strong = children.slice(0, DISCOVERY_SAMPLE).filter(child => {
            const titles = Array.from(child.querySelectorAll(HEADING)).filter(title => !this.access.excluded(title));
            const text = this.access.text(child, 1000);
            const targets = links(child);
            if (!targets.length)
                return false;
            if (titles.length === 1) {
                const title = this.access.text(titles[0], 300);
                return title.length > 4 && text.length > title.length + 20;
            }
            if (titles.length || (frequencies.get(signatures.get(child)) || 0) < 3)
                return false;
            const names = targets.map(link => this.access.text(link, 200).trim());
            const separateField = Array.from(child.querySelectorAll("time,[datetime],p,span,dd"))
                .some(field => !field.closest(LINK) && !this.access.excluded(field) &&
                !!this.access.text(field, 120).trim());
            // Separate rendered fields (date, price, author, etc.) are structural
            // evidence, irrespective of language or whether a date parser knows them.
            // No field is interpreted as a ranking criterion here.
            return (text.length >= 60 && names.some(name => name.length >= 30)) ||
                ((separateField || displayedTimeLabels(text).length > 0) && names.some(name => name.length >= 4));
        });
        if (strong.length < 3)
            return;
        const memberSignatures = new Set(strong.map(child => signatures.get(child)));
        // Discovery thresholds decide whether a collection exists; they must not
        // discard a shorter sibling once its record structure has been established.
        const items = children.filter(child => strong.includes(child) ||
            (memberSignatures.has(signatures.get(child)) && links(child).length > 0));
        return items.length >= children.length / 2 ? { element, items } : undefined;
    }
}
