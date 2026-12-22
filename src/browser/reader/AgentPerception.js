// Synced from redom AgentPerception.ts by scripts/sync-page-reader.mjs.
/**
 * Page perception tools: page_overview, page_snapshot, page_find, page_retrieve.
 *
 * All four render the same outline (see AgentOutline) so the model reads one
 * format everywhere. They differ only in what part of the page they show:
 *
 * - overview: the whole page (or a scope), fitted to a budget by summarizing
 *   low-value regions and long lists, each summary keeping an expandable ref;
 * - snapshot: one subtree in full, paginated by outline line;
 * - find: literal name/text/role matches, each with its record context and
 *   ancestry so identical controls ("Add to cart") are distinguishable;
 * - retrieve: content blocks ranked against a natural-language query
 *   (lexical BM25, plus embeddings when the host provides them).
 *
 * Results are JSON with an `outline` text field. Nothing here knows about any
 * particular website; scopes come from refs or user-supplied selectors.
 */
import { AgentOutlineBuilder, compactText, fitOutline, formatLines, outlineBreadcrumb, outlineLine, outlineLines, outlineNodes, outlineRecord, recordText, } from "./AgentOutline.js";
import { agentSearchTerms, agentTextMatcher, normalizeAgentText } from "./AgentTextMatch.js";
import { agentSelectorMalformed, outlineRefNotation, resolveAgentSelector } from "./AgentSelectors.js";
import { agentScrollState } from "./AgentScrollTarget.js";
import { collectionNumericFields } from "./AgentCollectionNumbers.js";
import { comparedColumns } from "./AgentComparison.js";
export const PERCEPTION_TOOLS = new Set(["page_overview", "page_snapshot", "page_find", "page_retrieve", "page_read"]);
const TOKEN_CHARS = 3.2;
const DEFAULT_OVERVIEW_CHARS = 9000;
const DEFAULT_SNAPSHOT_CHARS = 9000;
const ROLE_SYNONYMS = {
    textbox: ["textbox", "searchbox", "combobox"],
    input: ["textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton"],
    field: ["textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton"],
    searchbox: ["searchbox", "textbox"],
    select: ["combobox", "listbox"],
    dropdown: ["combobox", "listbox", "button"],
    button: ["button", "clickable", "menuitem", "tab", "summary"],
    link: ["link"],
    heading: ["heading"],
    item: ["item", "listitem", "row", "article"],
    listitem: ["item", "listitem"],
    row: ["row"],
    image: ["img"],
    img: ["img"],
    checkbox: ["checkbox", "switch", "menuitemcheckbox"],
    radio: ["radio", "menuitemradio"],
    tab: ["tab"],
    option: ["option", "menuitem"],
    menuitem: ["menuitem", "option"],
    text: ["text"],
};
const json = (value) => JSON.stringify(value);
const budgetChars = (tokenBudget, fallback) => typeof tokenBudget === "number" && tokenBudget > 0 ? Math.round(tokenBudget * TOKEN_CHARS) : fallback;
const baseRole = (role) => role.replace(/^heading\[\d\]\s*/, (match) => match.trim() === role ? "heading" : "").split(" ")[0] || role;
/**
 * Identity of the page the model is on: the mirror ref of the document's root element, plus its
 * title. A single-page app keeps the root across route changes but almost always retitles the
 * page, so a new title counts as navigation: refs observed on the previous route are not offered.
 */
function documentIdentity(access, doc) {
    let root;
    try {
        root = `doc-${access.reference(doc.documentElement)}`;
    }
    catch {
        return "doc-unknown";
    }
    const title = (doc.title || "").replace(/\s+/g, " ").trim();
    if (!title)
        return root;
    let hash = 0;
    for (let index = 0; index < title.length; index++)
        hash = (Math.imul(hash, 31) + title.charCodeAt(index)) | 0;
    return `${root}-${(hash >>> 0).toString(36)}`;
}
export class AgentPerception {
    constructor(access, embed) {
        this.access = access;
        this.embed = embed;
        this.embeddingCache = new Map();
        this.embeddingUnavailable = false;
    }
    async execute(name, args, signal) {
        try {
            const { args: scopeArgs, note } = this.ignoreRedundantSelector(args);
            const result = await this.dispatch(name, scopeArgs, signal);
            if (note)
                result.notes = [note, ...(Array.isArray(result.notes) ? result.notes : [])];
            return result;
        }
        catch (error) {
            const message = error.message || String(error);
            if (/AGENT_CANCELLED/.test(message))
                throw error;
            const code = message.match(/\bAGENT_[A-Z0-9_]+\b/)?.[0] || "AGENT_OBSERVATION_FAILED";
            return { error: code, tool: name, message: this.errorHint(code) };
        }
    }
    async dispatch(name, args, signal) {
        if (name === "page_overview")
            return this.overview(args);
        if (name === "page_snapshot")
            return this.snapshot(args);
        if (name === "page_read")
            return this.snapshot(args, true);
        if (name === "page_find")
            return this.find(args);
        if (name === "page_retrieve")
            return await this.retrieve(args, signal);
        throw new Error("AGENT_TOOL_NOT_FOUND");
    }
    /**
     * A scopeRef already fixes the scope. A malformed scopeSelector beside it (often outline text
     * such as "list (9 items)" put into a slot the model had to fill) is dropped with a note
     * instead of failing the read. Alone, a malformed selector is still an error.
     */
    ignoreRedundantSelector(args) {
        const selector = typeof args.scopeSelector === "string" ? args.scopeSelector.trim() : "";
        if (!selector || typeof args.scopeRef !== "string" || !args.scopeRef || outlineRefNotation(selector) !== undefined || this.isRef(selector))
            return { args };
        if (!agentSelectorMalformed(selector, this.mainDocument()))
            return { args };
        const { scopeSelector: _ignored, ...rest } = args;
        return { args: rest, note: `scopeSelector ${json(selector)} is not valid CSS or xpath: and was ignored; the scope is scopeRef=${args.scopeRef}.` };
    }
    errorHint(code) {
        if (code === "AGENT_STALE_REF_TAKE_SNAPSHOT")
            return "The ref no longer exists in the current page (the page changed or the ref came from an earlier page). Use a ref from the latest page outline.";
        if (code === "AGENT_READ_SCOPE_NOT_FOUND")
            return "scopeSelector matched nothing inside the scope (scopeRef, or the whole page without one).";
        if (code === "AGENT_INVALID_SELECTOR" || code === "AGENT_INVALID_LOCATOR_SYNTAX")
            return "The selector is not valid CSS or xpath:. To observe an element from the outline, pass its ref as scopeRef instead of a selector.";
        if (code === "AGENT_SELECTOR_ATTRIBUTE_NOT_PUBLIC")
            return "The selector tests an attribute that is not public. Select by element, class or public attributes, or pass an outline ref as scopeRef.";
        if (code === "AGENT_READ_SCOPE_SCAN_LIMIT")
            return "The selector scan hit its limit. Use a narrower scopeRef or selector.";
        if (code === "AGENT_RETRIEVAL_PAGE_CHANGED")
            return "The page kept changing while results were ranked. Observe the current page, then retry.";
        return "The page could not be observed. Try again or observe a different scope.";
    }
    /** Header shared by every observation: page identity and scroll position. */
    header(doc) {
        const scroll = agentScrollState(doc, (element) => this.access.excluded(element));
        return {
            documentId: documentIdentity(this.access, doc),
            title: compactText(doc.title || "", 200),
            scroll: scroll
                ? { top: Math.round(scroll.top), viewportHeight: Math.round(scroll.viewportHeight), contentHeight: Math.round(scroll.contentHeight), canScrollUp: scroll.canScrollUp, canScrollDown: scroll.canScrollDown }
                : undefined,
        };
    }
    mainDocument() {
        const [doc] = this.access.documents();
        if (!doc)
            throw new Error("AGENT_WEB_PAGE_NOT_READY");
        return doc;
    }
    /** Resolve ref / scopeRef / scopeSelector into one root element. */
    /**
     * The observed region: a ref, a scopeSelector inside it, or the whole page.
     * A selector matching several elements (a user locator for repeated items)
     * becomes one list of those members, in document order, without their surroundings.
     */
    scoped(args, textLimit) {
        const doc = this.mainDocument();
        const ref = args.scopeRef;
        const base = ref !== undefined && ref !== null && ref !== "" ? this.access.element(ref) : doc.body || doc.documentElement;
        const selector = typeof args.scopeSelector === "string" ? args.scopeSelector.trim() : "";
        if (!selector)
            return { root: base, ...this.outline(base, textLimit) };
        const matches = this.select(base, selector);
        // Keep outermost matches only; nested matches are already inside their ancestor.
        const elements = [...matches.elements].filter((element, _, all) => !all.some((other) => other !== element && other.contains(element)));
        // A selector naming the region around scopeRef (a user locator, scopeRef one part of it) holds for scopeRef itself.
        const page = doc.body || doc.documentElement;
        if (!elements.length && !matches.limited && base !== page && [...this.select(page, selector).elements].some((element) => element.contains(base)))
            return { root: base, ...this.outline(base, textLimit) };
        if (!elements.length)
            throw new Error(matches.limited ? "AGENT_READ_SCOPE_SCAN_LIMIT" : "AGENT_READ_SCOPE_NOT_FOUND");
        if (elements.length === 1)
            return { root: elements[0], ...this.outline(elements[0], textLimit) };
        elements.sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
        const builder = new AgentOutlineBuilder(this.access, { textLimit });
        const tree = builder.buildMembers(elements.slice(0, 2000), `${elements.length} matches of ${json(selector)}`);
        return { root: base, tree, limited: builder.limited || elements.length > 2000, members: elements.length };
    }
    /** Elements a selector names inside `base`. The outline's own `[ref=…]` notation, or a bare ref that
     * is not a selector matching anything, names that ref. */
    select(base, selector) {
        let ref = outlineRefNotation(selector);
        if (ref === undefined) {
            // A selector that is invalid or matches nothing may be a bare ref copied from the outline ("e12").
            const bare = selector.trim();
            try {
                const matches = resolveAgentSelector(base, selector, (node) => this.access.excluded(node));
                if (matches.elements.size || !this.isRef(bare))
                    return matches;
            }
            catch (error) {
                if (!/AGENT_INVALID_SELECTOR/.test(error.message) || !this.isRef(bare))
                    throw error;
            }
            ref = bare;
        }
        const element = this.access.element(ref);
        return { elements: new Set(element === base || base.contains(element) ? [element] : []), limited: false };
    }
    isRef(value) {
        try {
            this.access.element(value);
            return true;
        }
        catch {
            return false;
        }
    }
    enclosingText(element, stop, own) {
        const builder = new AgentOutlineBuilder(this.access);
        let current = element.parentElement;
        for (let depth = 0; current && depth < 4; depth++, current = current.parentElement) {
            if (current === stop || current.contains(stop))
                break;
            const text = compactText(builder.text(current, 400), 400);
            if (text.length > own.length + 5)
                return text.length <= 300 ? text : "";
        }
        return "";
    }
    /** The name an element shows in the outline, so actions can verify what the model saw. */
    observedName(element) {
        return new AgentOutlineBuilder(this.access).displayName(element);
    }
    /** Whether the outline shows this control as a card (it wraps other controls or long content). */
    isCard(element) {
        return new AgentOutlineBuilder(this.access).isContainerControl(element);
    }
    /** The element's own visible text (bounded), for identity by a verbatim excerpt. */
    observedText(element) {
        return new AgentOutlineBuilder(this.access).text(element, 2000);
    }
    safeRef(element) {
        try {
            return this.access.reference(element);
        }
        catch {
            return undefined;
        }
    }
    outline(root, textLimit) {
        const builder = new AgentOutlineBuilder(this.access, { textLimit });
        const tree = builder.build(root);
        return { tree, limited: builder.limited, builder };
    }
    overview(args) {
        const doc = this.mainDocument();
        const { root, tree, limited, members } = this.scoped(args);
        const scoped = !!members || root !== (doc.body || doc.documentElement);
        const notes = [];
        const dialogs = [...outlineNodes(tree)].filter((node) => (node.role === "dialog" || node.role === "alertdialog") && node.states.includes("modal"));
        if (dialogs.length && !scoped) {
            // A modal dialog is what the user currently sees; show it first and in full.
            const dialog = dialogs[dialogs.length - 1];
            notes.push(`A modal dialog is open (ref=${dialog.ref}). Interact with it or close it first.`);
            if (dialog.parent)
                dialog.parent.children = dialog.parent.children.filter((child) => child !== dialog);
            tree.children.unshift(dialog);
            dialog.parent = tree;
        }
        const fit = fitOutline(tree, budgetChars(args.tokenBudget, DEFAULT_OVERVIEW_CHARS), { includeRoot: scoped });
        if (limited)
            notes.push("The page is very large; only its first part was scanned. Use page_find or page_retrieve to locate other content.");
        if (fit.collapsed.length)
            notes.push("Regions marked '… collapsed' or '… more items' are summarized; expand them with page_snapshot using the scopeRef shown.");
        return {
            ...this.header(doc),
            tool: "page_overview",
            ...(scoped && !members ? { scopeRef: this.safeRef(root) } : {}),
            outline: fit.text,
            truncated: fit.truncated || limited,
            ...(notes.length ? { notes } : {}),
        };
    }
    /**
     * Number columns of every list or table with at least three records, for host-side comparison.
     * Read from the whole page: an overview fitted to a budget collapses long lists.
     */
    numericLists() {
        const doc = this.mainDocument();
        const { tree } = this.outline(doc.body || doc.documentElement);
        const lists = [];
        const hidden = new Map();
        for (const node of outlineNodes(tree)) {
            const records = node.children.filter((child) => child.element && child.role !== "header-row" && (child.record || child.role === "row"));
            const ref = node.ref;
            if (records.length < 3 || !ref)
                continue;
            const columns = comparedColumns(records.map((record) => {
                const root = record.element;
                // The outline already dropped excluded subtrees; the DOM walk must skip the same ones.
                const excluded = (element) => {
                    if (element === root)
                        return false;
                    let known = hidden.get(element);
                    if (known === undefined) {
                        known = this.access.excluded(element) || (!!element.parentElement && excluded(element.parentElement));
                        hidden.set(element, known);
                    }
                    return known;
                };
                const parts = [...outlineNodes(record)].filter(part => part !== record && !!part.name);
                const named = parts.find(part => part.role.startsWith("heading") || part.role === "rowheader") || parts.find(part => part.role === "link");
                const label = named?.name || recordText(record, 100);
                // A name that ends in a number ("Model 15") identifies the record; it is not a quantity.
                const fields = collectionNumericFields(root, excluded, (element) => (element.textContent || "").slice(0, 80))
                    .filter((field) => field.raw !== label.replace(/\s+/g, " ").trim());
                return { label, fields };
            }));
            if (columns.length)
                lists.push({ ref, records: records.length, columns });
            if (lists.length >= 6)
                break;
        }
        return lists;
    }
    /** A subtree in full, paged by outline line. As page_read, prose is never shortened. */
    snapshot(args, reading = false) {
        const doc = this.mainDocument();
        const textLimit = reading ? 20000 : 1200;
        let scope = this.scoped(args, textLimit);
        if (reading && args.scopeRef == null && !args.scopeSelector) {
            // Reading "the page" means its main content when the page declares one.
            const mains = Array.from(doc.querySelectorAll("main,[role=main]")).filter((element) => !this.access.excluded(element));
            if (mains.length === 1)
                scope = { root: mains[0], ...this.outline(mains[0], textLimit) };
        }
        const { root, tree, limited, members } = scope;
        const lines = outlineLines(tree, true);
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        const maxDepth = typeof args.depth === "number" ? Math.max(0, Math.floor(args.depth)) : undefined;
        const visible = lines.filter((line) => maxDepth === undefined || line.depth <= maxDepth);
        const budget = Math.min(48000, budgetChars(args.tokenBudget, reading ? 12000 : DEFAULT_SNAPSHOT_CHARS));
        // On a list, offsets count items (as overview's "offset=N" hints do) and pages end
        // on item boundaries; elsewhere they count outline lines.
        const items = tree.children.filter((child) => child.record || child.role === "row");
        const itemMode = items.length >= 2;
        const itemIndex = new Map(items.map((item, index) => [item, index]));
        const lineItems = visible.map((line) => {
            let node = line.node;
            while (node && node.parent !== tree)
                node = node.parent;
            return node ? itemIndex.get(node) ?? -1 : -1;
        });
        const itemOf = (index) => lineItems[index] ?? -1;
        const firstLineOf = (item) => lineItems.indexOf(item);
        let start = Math.min(offset, visible.length);
        if (itemMode && offset)
            start = offset < items.length ? Math.max(0, firstLineOf(offset)) : visible.length;
        const output = [];
        let size = 0;
        let end = start;
        // Show the path to a continuation so the model keeps its bearings.
        const context = [];
        if (start > 0 && visible[start]) {
            for (let parent = visible[start].node.parent; parent && parent !== tree; parent = parent.parent)
                context.unshift({ depth: 0, text: outlineLine(parent) });
            context.unshift({ depth: 0, text: outlineLine(tree) });
            context.forEach((line, index) => (line.depth = index));
        }
        for (; end < visible.length; end++) {
            const line = visible[end];
            const length = line.text.length + line.depth * 2 + 3;
            if (size + length > budget && output.length)
                break;
            // A single line larger than the whole budget is shown shortened rather than dropped.
            output.push(length > budget ? { ...line, text: compactText(line.text, budget - line.depth * 2 - 40) } : line);
            size += Math.min(length, budget);
        }
        let nextOffset;
        const notes = [];
        if (end < visible.length) {
            nextOffset = end;
            if (itemMode) {
                const cut = itemOf(end);
                const cutStart = cut >= 0 ? firstLineOf(cut) : end;
                // The page's first item: if it alone overflows, it is shown partially rather than deferred forever.
                const firstItem = lineItems.slice(start, end).find((item) => item >= 0);
                if (cut < 0)
                    nextOffset = Math.max(offset + 1, items.findIndex((_, index) => firstLineOf(index) >= end));
                else if (firstItem !== undefined && cut > firstItem && cutStart > start) {
                    // Never split an item across pages: it starts the next page instead.
                    output.splice(cutStart - start);
                    end = cutStart;
                    nextOffset = cut;
                }
                else {
                    nextOffset = cut + 1;
                    const ref = items[cut].ref;
                    notes.push(`Item ${cut} is too long to show in full here${ref ? `; read it with page_read scopeRef=${ref}` : ""}.`);
                }
                if (nextOffset < 0 || nextOffset >= items.length)
                    nextOffset = undefined;
            }
        }
        const depthShift = start > 0 && visible[start] ? context.length - visible[start].depth : 0;
        const text = formatLines([
            ...context,
            ...output.map((line) => ({ depth: Math.max(0, line.depth + depthShift), text: line.text })),
        ]);
        // depth only makes a result incomplete when it actually hid deeper lines.
        const hidden = lines.length - visible.length;
        if (hidden)
            notes.push(`${hidden} deeper outline lines are hidden by depth=${maxDepth}; omit depth to include them.`);
        const complete = start === 0 && nextOffset === undefined && end >= visible.length && !limited && !hidden;
        const ref = members ? undefined : this.safeRef(root);
        const tool = reading ? "page_read" : "page_snapshot";
        const scopeArgs = members ? { scopeSelector: args.scopeSelector, ...(args.scopeRef ? { scopeRef: args.scopeRef } : {}) } : ref ? { scopeRef: ref } : undefined;
        if (limited)
            notes.push("The region is very large; only its first part was scanned.");
        // A later page is never complete by itself; say plainly that the scope ends here.
        if (start > 0 && nextOffset === undefined && end >= visible.length && !limited)
            notes.push("This is the last page: nothing follows it. Earlier pages held the rest of this scope.");
        return {
            ...this.header(doc),
            tool,
            ...(ref ? { scopeRef: ref } : {}),
            outline: text,
            ...(itemMode ? { items: { from: Math.min(offset, items.length), to: nextOffset ?? items.length, total: items.length } } : { lines: { from: start, to: end, total: visible.length } }),
            complete,
            ...(nextOffset !== undefined && scopeArgs ? { nextRead: { tool, arguments: { ...scopeArgs, offset: nextOffset, ...(maxDepth !== undefined ? { depth: maxDepth } : {}) } } } : {}),
            ...(notes.length ? { notes } : {}),
        };
    }
    find(args) {
        const doc = this.mainDocument();
        const { root, tree, members } = this.scoped(args);
        const query = typeof args.query === "string" ? args.query.trim() : "";
        const roleQuery = typeof args.role === "string" ? args.role.trim().toLowerCase() : "";
        const roles = roleQuery ? ROLE_SYNONYMS[roleQuery] || [roleQuery] : undefined;
        const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 15)));
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        let selected;
        if (typeof args.selector === "string" && args.selector.trim()) {
            selected = new Set(this.select(root, args.selector).elements);
        }
        const matcher = query ? agentTextMatcher(query) : undefined;
        const roleMatches = (node) => {
            if (!roles)
                return true;
            const role = baseRole(node.role);
            const extra = node.role.split(" ").slice(1);
            return roles.includes(role) || extra.some((part) => roles.includes(part));
        };
        const candidates = [...outlineNodes(tree)].filter((node) => node !== tree && !node.role.startsWith("… "));
        const inSelection = (node) => !selected || (!!node.element && [...selected].some((element) => element === node.element || element.contains(node.element)));
        // Rows match on their cells; native selects also match on their option labels.
        const label = (node) => [node.name, node.cells, ...node.states.filter((state) => state.startsWith("options="))]
            .filter(Boolean).join(" ");
        let matches = candidates.filter((node) => roleMatches(node) && inSelection(node) && (!matcher || matcher.matches(label(node))));
        // Prefer the most specific match: drop containers whose match comes only from a matching child.
        if (matcher)
            matches = matches.filter((node) => !matches.some((other) => other !== node && other.parent === node && !node.control));
        if (selected && !query && !roles) {
            // A selector alone names elements; one that renders transparently (a plain
            // wrapper) is reported with its own sub-outline so it can still be scoped and read.
            const byElement = new Map(candidates.filter((node) => node.element).map((node) => [node.element, node]));
            matches = [...selected].filter((element) => element.isConnected).map((element) => {
                const node = byElement.get(element);
                if (node)
                    return node;
                const sub = this.outline(element).tree;
                sub.ref ?? (sub.ref = this.safeRef(element));
                // An unnamed wrapper is shown as a group so its ref is visible and usable as a scope.
                if (sub.role === "document")
                    sub.role = "group";
                return sub;
            });
        }
        const near = matcher && !matches.length
            ? candidates.filter((node) => roleMatches(node) && inSelection(node) && matcher.near(label(node))).slice(0, 5)
            : [];
        const similar = query && !matches.length && !near.length ? this.similar(candidates.filter(roleMatches), query, 5) : [];
        const page = matches.slice(offset, offset + limit);
        const describe = (node) => {
            // A matched text block shows its element's ref so it can be clicked, scoped or read.
            const textRef = node.role === "text" && node.ref && !outlineLine(node).includes("[ref=") ? ` [ref=${node.ref}]` : "";
            const lines = [`- ${outlineLine(node)}${textRef}`];
            const path = outlineBreadcrumb(node, !members && root === (doc.body || doc.documentElement) ? undefined : tree);
            if (path)
                lines.push(`  in: ${path}`);
            const record = outlineRecord(node);
            if (record && (node.control || node.role === "text")) {
                const context = compactText(recordText(record, 300), 200);
                if (context && context !== node.name)
                    lines.push(`  record: ${JSON.stringify(context)}`);
            }
            else if (node.control && node.element) {
                // Without a detected record, the nearest enclosing element with more text
                // tells same-named controls apart (e.g. two "Reply" links in two rows).
                const context = this.enclosingText(node.element, root, node.name);
                if (context)
                    lines.push(`  context: ${JSON.stringify(context)}`);
            }
            if (node.children.length && !node.control) {
                const body = formatLines(outlineLines(node, false).slice(0, 8).map((line) => ({ ...line, depth: line.depth + 1 })));
                if (body)
                    lines.push(body);
            }
            return lines.join("\n");
        };
        const outline = page.length
            ? page.map(describe).join("\n")
            : [
                `No element matches${query ? ` text ${json(query)}` : ""}${roleQuery ? ` with role ${json(roleQuery)}` : ""}${args.selector ? ` selector ${json(args.selector)}` : ""}.`,
                ...(near.length ? ["Labels that differ only by accents or word order:", ...near.map(describe)] : []),
                ...(similar.length ? ["Closest labels (not exact matches):", ...similar.map(describe)] : []),
            ].join("\n");
        // A scoped miss may just mean the scope was too narrow (e.g. a popup trigger instead of the popup).
        const scoped = ["scopeRef", "scopeSelector"].some((key) => typeof args[key] === "string" && args[key]);
        if (!matches.length && scoped && (query || roles || selected)) {
            const broader = { ...args, ref: undefined, scopeRef: undefined, scopeSelector: undefined, offset: undefined };
            const wider = this.find(broader);
            if (wider.total) {
                return {
                    ...this.header(doc),
                    tool: "page_find",
                    outline: `No match inside the requested scope; ${wider.total} match(es) elsewhere on the page:\n${wider.outline}`,
                    total: 0,
                    shown: { from: 0, to: 0 },
                    nextRead: { tool: "page_find", arguments: Object.fromEntries(Object.entries(broader).filter(([, value]) => value !== undefined)) },
                    hint: "The scope was too narrow; the matches above are outside it.",
                };
            }
        }
        return {
            ...this.header(doc),
            tool: "page_find",
            outline,
            total: matches.length,
            shown: { from: offset, to: offset + page.length },
            ...(offset + page.length < matches.length
                ? { nextRead: { tool: "page_find", arguments: { ...args, offset: offset + page.length } } }
                : {}),
            ...(!matches.length ? { hint: "page_find matches literal text. Try a shorter or different word, drop the role filter, use page_retrieve for meaning-based search, or scroll if the content may load later." } : {}),
        };
    }
    /** Term-overlap ranking used when a literal lookup misses. */
    similar(nodes, query, limit) {
        const terms = new Set(agentSearchTerms(query));
        if (!terms.size)
            return [];
        return nodes
            .filter((node) => node.name || node.cells)
            .map((node) => {
            const labelTerms = agentSearchTerms(`${node.name} ${node.cells || ""}`);
            const hits = new Set(labelTerms.filter((term) => terms.has(term))).size;
            return { node, score: hits / terms.size + (node.control ? 0.05 : 0) };
        })
            .filter((entry) => entry.score >= 0.3)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map((entry) => entry.node);
    }
    async retrieve(args, signal, attempt = 0) {
        const doc = this.mainDocument();
        const { root, tree } = this.scoped(args);
        const fingerprint = (node) => `${doc.title}\n${formatLines(outlineLines(node, true))}`;
        const before = fingerprint(tree);
        const query = String(args.query || "").trim();
        const limit = Math.min(8, Math.max(1, Math.floor(Number(args.limit) || 5)));
        const roleQuery = typeof args.role === "string" ? args.role.trim().toLowerCase() : "";
        const roles = roleQuery ? ROLE_SYNONYMS[roleQuery] || [roleQuery] : undefined;
        const blocks = this.blocks(tree).filter((block) => !roles || roles.includes(baseRole(block.node.role)) ||
            [...outlineNodes(block.node)].some((node) => roles.includes(baseRole(node.role))));
        if (!blocks.length || !query) {
            return { ...this.header(doc), tool: "page_retrieve", outline: "No readable content blocks in this scope.", total: 0 };
        }
        const scores = this.lexicalScores(blocks.map((block) => block.text), query);
        const semantic = await this.semanticScores(blocks.map((block) => block.text), query, signal);
        // Embedding is asynchronous: never publish refs or text of a page that changed meanwhile.
        if (semantic && (!root.isConnected || fingerprint(this.scoped(args).tree) !== before)) {
            if (attempt < 1)
                return this.retrieve(args, signal, attempt + 1);
            throw new Error("AGENT_RETRIEVAL_PAGE_CHANGED");
        }
        // With a role filter, blocks of that role outrank containers that merely include one.
        const ownRole = (block) => !roles || roles.includes(baseRole(block.node.role));
        const combined = blocks.map((block, index) => ({
            block,
            score: (semantic ? 0.55 * semantic[index] + 0.45 * scores[index] : scores[index]) * (ownRole(block) ? 1 : 0.85),
        }));
        // Near-ties go to the more specific (shorter) block.
        combined.sort((a, b) => Math.abs(b.score - a.score) > 0.01 ? b.score - a.score : a.block.text.length - b.block.text.length);
        const chosen = [];
        for (const entry of combined) {
            if (chosen.length >= limit || entry.score <= 0)
                break;
            // Skip blocks nested in (or containing) an already chosen block.
            if (chosen.some((other) => contains(other.block.node, entry.block.node) || contains(entry.block.node, other.block.node)))
                continue;
            chosen.push(entry);
        }
        const perBlock = Math.max(600, Math.floor(budgetChars(args.tokenBudget, 7000) / Math.max(1, chosen.length)));
        const outline = chosen.length
            ? chosen.map((entry, index) => {
                const path = outlineBreadcrumb(entry.block.node);
                const body = fitOutline(entry.block.node, perBlock).text;
                return `#${index + 1}${path ? ` in: ${path}` : ""}\n${body}`;
            }).join("\n")
            : `Nothing on this page clearly relates to ${json(query)}. Try page_overview, scrolling, or a different query.`;
        return {
            ...this.header(doc),
            tool: "page_retrieve",
            query,
            method: semantic ? "hybrid" : "lexical",
            outline,
            total: chosen.length,
            note: "Results are ranked by relevance; they are not an exhaustive list. Read or snapshot the chosen block for complete content.",
        };
    }
    /** Content blocks: records, sections, paragraphs and controls, each with its heading context. */
    blocks(tree) {
        const blocks = [];
        const visit = (node, heading) => {
            let currentHeading = heading;
            for (const child of node.children) {
                if (child.role.startsWith("heading"))
                    currentHeading = child.name;
                const size = child.children.length;
                const isBlock = child.record || child.control || child.role === "text" || child.role.startsWith("heading") ||
                    (size > 0 && size <= 40 && !!child.ref);
                if (isBlock) {
                    const own = recordText(child, 2400);
                    // Very large regions are not "blocks"; their children are ranked instead.
                    if (own && own.length < 2400)
                        blocks.push({ node: child, text: `${currentHeading && !own.startsWith(currentHeading) ? `${currentHeading}: ` : ""}${own}` });
                }
                if (child.children.length)
                    visit(child, currentHeading);
            }
        };
        visit(tree, tree.name);
        return blocks.slice(0, 3000);
    }
    /** BM25 over Unicode-aware terms (words or CJK bigrams), normalized to [0, 1]. */
    lexicalScores(texts, query) {
        const queryTerms = [...new Set(agentSearchTerms(query))];
        if (!queryTerms.length)
            return texts.map(() => 0);
        const docs = texts.map((text) => agentSearchTerms(text));
        const average = docs.reduce((sum, terms) => sum + terms.length, 0) / Math.max(1, docs.length);
        const frequency = new Map();
        for (const terms of docs)
            for (const term of new Set(terms))
                frequency.set(term, (frequency.get(term) || 0) + 1);
        const literal = normalizeAgentText(query);
        const raw = docs.map((terms, index) => {
            const counts = new Map();
            for (const term of terms)
                counts.set(term, (counts.get(term) || 0) + 1);
            let score = 0;
            for (const term of queryTerms) {
                let tf = counts.get(term) || 0;
                let df = frequency.get(term) || 0;
                if (!tf && term.length >= 4) {
                    // Inflected forms (laptop/laptops, configure/configuration) share a prefix.
                    for (const [candidate, count] of counts)
                        if (candidate.length >= 4 && (candidate.startsWith(term) || term.startsWith(candidate)) &&
                            Math.min(candidate.length, term.length) / Math.max(candidate.length, term.length) >= 0.6) {
                            tf += count * 0.7;
                            df = Math.max(df, frequency.get(candidate) || 0);
                        }
                }
                if (!tf)
                    continue;
                const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
                score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * terms.length / Math.max(1, average)));
            }
            if (literal.length > 2 && normalizeAgentText(texts[index]).includes(literal))
                score *= 1.5;
            return score;
        });
        const max = Math.max(...raw, 0);
        return raw.map((score) => (max > 0 ? score / max : 0));
    }
    async semanticScores(texts, query, signal) {
        if (!this.embed || this.embeddingUnavailable)
            return undefined;
        const limitText = (text) => text.slice(0, 1500);
        const wanted = [...new Set([query, ...texts.slice(0, 400)].map(limitText))].filter((text) => !this.embeddingCache.has(text));
        try {
            for (let index = 0; index < wanted.length; index += 32) {
                const batch = wanted.slice(index, index + 32);
                const result = await this.embed(batch, signal);
                if (!result.available || !result.vectors || result.vectors.length !== batch.length) {
                    this.embeddingUnavailable = !result.available;
                    return undefined;
                }
                batch.forEach((text, position) => this.embeddingCache.set(text, result.vectors[position]));
            }
        }
        catch (error) {
            if (/AGENT_CANCELLED/.test(String(error?.message)))
                throw error;
            return undefined;
        }
        if (this.embeddingCache.size > 5000)
            this.embeddingCache.clear();
        const queryVector = this.embeddingCache.get(limitText(query));
        if (!queryVector)
            return undefined;
        const similarities = texts.map((text) => {
            const vector = this.embeddingCache.get(limitText(text));
            return vector ? cosine(queryVector, vector) : 0;
        });
        const max = Math.max(...similarities);
        const min = Math.min(...similarities);
        return similarities.map((value) => (max > min ? (value - min) / (max - min) : 0));
    }
}
function contains(ancestor, node) {
    for (let current = node.parent; current; current = current.parent)
        if (current === ancestor)
            return true;
    return false;
}
function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
        dot += a[index] * b[index];
        na += a[index] * a[index];
        nb += b[index] * b[index];
    }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
