// Synced from redom AgentPageReader.ts by scripts/sync-page-reader.mjs.
import { observationDescriptor, observationCoverage } from "./AgentObservationContract.js";
import { AgentPageStructure } from "./AgentPageStructure.js";
import { displayedTimeLabels } from "./AgentRecordTime.js";
export { displayedTimeLabels } from "./AgentRecordTime.js";
import { nodeMarkers } from "./AgentNodeMarkers.js";
import { agentScrollState } from "./AgentScrollTarget.js";
import { resolveAgentSelector } from "./AgentSelectors.js";
import { agentIsTextClickTarget } from "./AgentPointer.js";
import { agentSelectOptions, agentCheckedState } from "./AgentFormControls.js";
import { extractTextPreview } from "./AgentTextPreview.js";
import { extractFilteredText } from "./AgentContentExtraction.js";
import { AgentObservationStore } from "./AgentObservationStore.js";
import { agentTextMatcher } from "./AgentTextMatch.js";
import { collectionNumericFields, summarizeCollectionNumbers, collectionRankHint, } from "./AgentCollectionNumbers.js";
import { textContainerSeparator } from "./AgentInlineText.js";
import { AgentPageIndex, } from "./AgentPageIndex.js";
import { isAssociatedSearchSubmit, relatedQueryGroup } from "./AgentSearchTargets.js";
import { isAgentEditable } from "./AgentEditable.js";
import { fitObservationTokens } from "./AgentTokenBudget.js";
const LANDMARK_SELECTOR = "main,nav,aside,header,footer,[role=main],[role=navigation],[role=complementary],[role=banner],[role=contentinfo]";
const OMIT = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "OPTION",
]);
const ACTIONS_FOR_RETRIEVAL = new Set([
    "link",
    "button",
    "textbox",
    "searchbox",
    "combobox",
    "checkbox",
    "radio",
]);
const EDITABLE = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
// WAI-ARIA roles whose accessible name is computed from their content.
const NAME_FROM_CONTENT_ROLES = new Set([
    "button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link",
    "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "row",
    "rowheader", "switch", "tab", "tooltip", "treeitem",
]);
const compact = (text, max = 160) => text.replace(/\s+/g, " ").trim().slice(0, max);
function commonAncestor(elements) {
    let ancestor = elements[0];
    while (ancestor && !elements.every((element) => ancestor.contains(element)))
        ancestor = ancestor.parentElement;
    return ancestor || elements[0].ownerDocument.documentElement;
}
/** 有界的只读页面视图。只能通过同一个已过滤 Web 访问器取数据，不提供 Engine 入口。 */
export class AgentPageReader {
    constructor(access, countTokens, embed) {
        this.access = access;
        this.countTokens = countTokens;
        this.observations = new AgentObservationStore();
        this.documentIds = new WeakMap();
        this.documentSequence = 0;
        this.versionSequence = 0;
        this.versions = new Map();
        this.editVersions = new WeakMap();
        this.activeDocument = "";
        this.retrievalIndex = new AgentPageIndex(embed);
    }
    dispose() {
        this.observations.dispose();
        this.versions.clear();
    }
    /** All public observation tools share versions, cache rules and cursor checks. */
    async observe(tool, request, signal) {
        if (signal?.aborted)
            throw Error("AGENT_CANCELLED");
        const { documents, documentId } = this.documents();
        const scoped = this.resolveReadScope(tool, request, documents[0]);
        if (scoped.feedback)
            return { ...scoped.feedback, documentId };
        const args = this.observations.continue(tool, scoped.args);
        const root = args.ref || args.scopeRef
            ? this.access.element(args.ref || args.scopeRef)
            : documents[0].body || documents[0].documentElement;
        if (this.excluded(root))
            throw Error("AGENT_SNAPSHOT_SCOPE_NOT_FOUND");
        const scopeRef = this.access.reference(root);
        const editEvidenceChanged = () => {
            const revision = this.access.refreshEditEvidence?.();
            if (revision === undefined)
                return false;
            const previous = this.editVersions.get(root);
            this.editVersions.set(root, revision);
            return previous !== revision;
        };
        // Global observations can include same-origin child documents, whose
        // mutations do not bubble to the main document observer.
        const spansDocuments = !args.ref && !args.scopeRef && documents.length > 1;
        // A member collection is versioned by its members, not by unrelated content
        // that happens to share their common ancestor (carousels, ads).
        const memberRefs = args.memberRefs;
        const fingerprint = () => memberRefs
            ? JSON.stringify(memberRefs.map((ref) => this.observationIdentity(this.access.element(ref))))
            : spansDocuments
                ? JSON.stringify(documents.map((doc) => this.observationIdentity(doc.body || doc.documentElement)))
                : this.observationIdentity(root);
        const stamp = this.observations.stamp(root, documentId, scopeRef, fingerprint, editEvidenceChanged() || spansDocuments);
        this.observations.validate(args.cursor, stamp);
        if (args.version && args.version !== stamp)
            throw Error("AGENT_OBSERVATION_CHANGED: version belongs to an unchanged continuation scope. For a fresh ref read, omit version and cursor; for continuation, copy nextRead exactly.");
        const { cursor: _cursor, version: _version, ...parameters } = args;
        const key = JSON.stringify([tool, parameters]);
        // Delta requests and semantic retrieval have their own baselines/indexes.
        const cacheable = !args.since && tool !== "page_retrieve";
        const cached = cacheable ? this.observations.cached(key, stamp) : undefined;
        if (cached)
            return { ...cached, ...(scoped.selection ? { scopeSelection: scoped.selection } : {}) };
        let value;
        if (tool === "page_overview")
            value = this.overview(args);
        else if (tool === "page_find")
            value = this.find(args);
        else if (tool === "page_read")
            value = await this.read(args, signal);
        else if (tool === "page_rank")
            value = await this.rank(args, signal);
        else if (tool === "page_snapshot")
            value = await this.snapshot(args, signal);
        else if (tool === "page_retrieve")
            value = await this.retrieve(args, signal);
        else
            throw Error("AGENT_UNKNOWN_TOOL");
        if (signal?.aborted)
            throw Error("AGENT_CANCELLED");
        const currentStamp = this.observations.stamp(root, documentId, scopeRef, fingerprint, editEvidenceChanged() || spansDocuments);
        // Retrieval revalidates selected candidates itself; an unrelated carousel
        // must not invalidate a stable returned target during embedding inference.
        if (this.documents().documentId !== documentId ||
            (tool !== "page_retrieve" && currentStamp !== stamp))
            throw Error("AGENT_OBSERVATION_CHANGED");
        value.observationVersion = currentStamp;
        const observedScope = value.scopeRef && value.scopeRef !== "selected-regions"
            ? value.scopeRef : spansDocuments ? undefined : scopeRef;
        value.observation = observationDescriptor(tool, parameters, observedScope);
        if (parameters.memberRefs && scoped.selection) {
            delete value.observation.parameters.memberRefs;
            value.observation.parameters.scopeSelector = scoped.selection.selector;
        }
        value.coverage = observationCoverage(value);
        if (typeof value.nextOffset === "number" &&
            ["page_read", "page_snapshot"].includes(tool)) {
            const cursor = this.observations.next(tool, parameters, stamp, value.nextOffset);
            value.nextTool = tool;
            value.nextRead = { cursor };
        }
        if (value.tokenUsage?.exact)
            value.tokenUsage.countScope = "payloadBeforeObservationMetadata";
        if (scoped.selection)
            value.scopeSelection = scoped.selection;
        if (tool === "page_snapshot")
            this.fitPublishedSnapshot(value, args, parameters, stamp);
        if (cacheable)
            this.observations.remember(key, stamp, value);
        return value;
    }
    /** Final transport metadata also consumes the caller's character budget.
     * Drop optional diagnostics before source nodes; keep the baseline and issued
     * continuation aligned if fitting removes source content.
     */
    fitPublishedSnapshot(value, args, parameters, stamp) {
        const limit = Math.min(48000, Math.max(1000, Math.floor(Number(args.maxChars) || (Number(args.tokenBudget) || 3000) * 4)));
        const fits = () => JSON.stringify(value).length <= limit;
        if (fits())
            return;
        delete value.tokenUsage;
        if (fits())
            return;
        delete value.scopeAncestors;
        if (value.scopeContext)
            value.scopeContext = {
                scopeKind: value.scopeContext.scopeKind, contentKind: value.scopeContext.contentKind,
            };
        if (fits())
            return;
        // A delta cannot be partly applied: a larger budget/full read is required.
        if (value.mode !== "full")
            throw Error("AGENT_OBSERVATION_BUDGET_TOO_SMALL");
        value.truncated = true;
        value.coverage = { ...value.coverage, complete: false };
        value.truncationReasons = [...new Set([...value.truncationReasons, "maxChars"])];
        while (!fits() && value.nodes.length) {
            const removed = value.nodes.pop();
            value.nextOffset = removed.order;
            value.continuations = [{ ref: removed.ref, reason: "maxChars" }];
            value.nextTool = "page_snapshot";
            value.nextRead = { cursor: this.observations.next("page_snapshot", parameters, stamp, value.nextOffset) };
        }
        if (!fits() || (!value.nodes.length && value.nextOffset <= (value.offset || 0)))
            throw Error("AGENT_OBSERVATION_BUDGET_TOO_SMALL");
        const baseline = this.versions.get(value.snapshotId);
        if (baseline)
            Object.assign(baseline, {
                nodes: value.nodes, truncated: true, truncationReasons: value.truncationReasons,
                continuations: value.continuations, nextOffset: value.nextOffset,
            });
    }
    /** Resolve a caller-supplied scope once, before any reader/cache/cursor runs.
     * Only this frame's filtered projection is queried. Continuations retain the
     * resolved ref, so a selector matching another element later cannot move them.
     */
    resolveReadScope(tool, request, document) {
        if (request.scopeSelector === undefined)
            return { args: request };
        if (typeof request.scopeSelector !== "string" || !request.scopeSelector.trim())
            throw Error("AGENT_INVALID_SELECTOR");
        // An issued cursor already owns its scope. Do not allow a new selector to
        // redirect it, even when the new selection currently resolves to that ref.
        if (request.cursor)
            throw Error("AGENT_CURSOR_SCOPE_MISMATCH");
        if (request.ref && request.scopeRef && request.ref !== request.scopeRef)
            throw Error("AGENT_INVALID_ARGUMENT");
        const selector = request.scopeSelector.trim();
        const root = request.ref || request.scopeRef
            ? this.access.element(request.ref || request.scopeRef)
            : document.body || document.documentElement;
        let matches = resolveAgentSelector(root, selector, element => this.excluded(element));
        // A selector naming the region around the ref (a user locator, the ref one part of it) holds for the ref itself.
        if (!matches.elements.size && !matches.limited && (request.ref || request.scopeRef) &&
            [...resolveAgentSelector(document.documentElement, selector, element => this.excluded(element)).elements].some(element => element.contains(root)))
            matches = { ...matches, elements: new Set([root]) };
        // Several matches name a collection. Reading all of them neither picks one
        // nor widens the scope; tools needing a single root still report ambiguity.
        if (tool === "page_read" && !matches.limited && matches.elements.size > 1) {
            const ref = this.access.reference(commonAncestor([...matches.elements]));
            const { scopeSelector: _selector, ref: _ref, scopeRef: _scopeRef, ...options } = request;
            return {
                args: { ...options, ref, memberRefs: [...matches.elements].map(element => this.access.reference(element)) },
                selection: { selector, ref, matched: matches.elements.size },
            };
        }
        if (matches.limited || matches.elements.size !== 1) {
            const candidates = Array.from(matches.elements).slice(0, 10).map(element => {
                const ref = this.access.reference(element);
                return {
                    ref, role: this.access.role(element), tag: element.tagName.toLowerCase(),
                    name: compact(this.safeText(element, 160), 160),
                    readHint: { tool: "page_overview", arguments: { scopeRef: ref } },
                };
            });
            return {
                args: request,
                feedback: {
                    error: matches.limited ? "AGENT_READ_SCOPE_SCAN_LIMIT"
                        : matches.elements.size ? "AGENT_READ_SCOPE_AMBIGUOUS" : "AGENT_READ_SCOPE_NOT_FOUND",
                    readTool: tool, title: compact(document.title, 200),
                    scopeSelection: { selector, matched: matches.elements.size, exact: !matches.limited },
                    regions: candidates, nodes: candidates,
                    truncated: matches.limited || matches.elements.size > candidates.length,
                    scanLimited: matches.limited,
                    ...(matches.elements.size > 1 && !matches.limited
                        ? { readHint: { tool: "page_read", arguments: { scopeSelector: selector } } } : {}),
                    scrollState: agentScrollState(document, element => this.excluded(element)),
                    instruction: matches.elements.size
                        ? "No content read or ranking was performed. Choose a candidate ref or follow readHint to read every match; never substitute the whole page for the requested scope."
                        : "The requested scope has no readable match in the currently loaded DOM. Repeating the same lookup cannot load it. Inspect an observed related heading/trigger; scroll to reveal lazy content or activate its entry when needed, then resolve the SAME locator again. Do not substitute an unrelated field or navigate elsewhere merely because this lookup missed.",
                },
            };
        }
        const ref = this.access.reference(matches.elements.values().next().value);
        const { scopeSelector: _selector, ref: _ref, scopeRef: _scopeRef, ...options } = request;
        const scopeKey = ["page_overview", "page_find", "page_retrieve"].includes(tool) ? "scopeRef" : "ref";
        return { args: { ...options, [scopeKey]: ref }, selection: { selector, ref } };
    }
    /**
     * Mutation records are only invalidation hints. Compare the filtered content
     * and control state, so an image/style animation cannot expire a text cursor.
     * This local fingerprint is never sent to the model and never reads values.
     */
    observationIdentity(root) {
        const parts = [];
        this.walk([root], (element) => {
            const editable = element.matches(EDITABLE);
            const text = editable
                ? ""
                : Array.from(element.childNodes)
                    .filter((node) => node.nodeType === 3)
                    .map((node) => node.nodeValue || "")
                    .join(" ");
            const attributes = [
                "role",
                "aria-label",
                "aria-expanded",
                "aria-checked",
                "aria-current",
                "aria-busy",
                "alt",
                "title",
                "id",
                "data-testid",
                "data-test",
                "data-qa",
                "href",
                "class"
            ].map((name) => element.getAttribute(name));
            const field = element;
            parts.push([
                this.access.reference(element),
                element.tagName,
                text,
                attributes,
                editable ? this.access.label(element) : "",
                this.access.lastAgentEdit?.(element),
                field.disabled === true,
                agentCheckedState(element),
                agentSelectOptions(element, (node) => this.access.excluded(node)),
            ]);
            return true;
        });
        return JSON.stringify(parts);
    }
    identity(doc) {
        let identity = this.documentIds.get(doc);
        // document.open/write can replace the root while reusing the Document object.
        // Such a reconstruction must invalidate old baselines and semantic indexes.
        if (!identity || identity.root !== doc.documentElement) {
            identity = {
                id: `doc-${++this.documentSequence}`,
                root: doc.documentElement,
            };
            this.documentIds.set(doc, identity);
        }
        return identity.id;
    }
    documents() {
        const documents = this.access.documents();
        // Auxiliary documents (often rotating ads) are not the main page's identity.
        // Explicit child scopes remain guarded by their live root references and scopeKey.
        const identity = this.identity(documents[0]);
        if (identity !== this.activeDocument) {
            this.versions.clear();
            this.activeDocument = identity;
        }
        return { documents, documentId: identity };
    }
    children(element) {
        return [
            ...Array.from(element.children),
            ...Array.from(element.shadowRoot?.children || []),
        ];
    }
    /** Only explicit, visible ad labels qualify; an article mentioning ads is ordinary content. */
    advertisement(element) {
        const marker = /^(advertisement|advertisements|sponsored|广告|推广)$/i;
        if (marker.test((element.getAttribute("aria-label") || "").trim()))
            return true;
        // Inspect only small local cards, never an entire article/section or the page body.
        if (!element.matches("li,[role=listitem],div,aside"))
            return false;
        if (element.children.length > 12)
            return false;
        const labels = Array.from(element.children).filter((child) => child.matches("span,label,[aria-label]"));
        const marked = labels.some((label) => !this.access.excluded(label) &&
            marker.test((label.getAttribute("aria-label") ||
                (label.children.length ? "" : label.textContent) ||
                "").trim()) &&
            // A marker must belong to this card, rather than a nested independent region.
            label.closest("li,[role=listitem],div,aside") === element);
        // Do not discard a large content region merely because one ad label is nearby.
        return (marked &&
            !element.querySelector("main,article,section,[role=main]") &&
            (element.textContent || "").length <= 600);
    }
    excluded(element) {
        if (element.shadowRoot)
            this.observations.watchShadow(element.shadowRoot);
        // 编辑器内容不作为模型读取来源；控件自身仍可以被定位。
        return (OMIT.has(element.tagName) ||
            this.access.excluded(element) ||
            this.advertisement(element) ||
            !!element.parentElement?.closest(EDITABLE));
    }
    safeText(element, maxLength = 300, omitMediaCounts = false, endAt) {
        let text = "", visited = 0;
        let previousText;
        let ended = false;
        const visit = (node) => {
            if (ended || text.length >= maxLength || ++visited > 2000)
                return;
            if (node.nodeType === 3) {
                const value = node.nodeValue || "";
                if (value) {
                    text += textContainerSeparator(previousText, node) + value;
                    if (value.trim())
                        previousText = node;
                }
                return;
            }
            if (node.nodeType !== 1)
                return;
            const child = node;
            if (this.excluded(child) || child.matches(EDITABLE))
                return;
            // Image galleries may add a separate "+1" counter to a linked card.
            // Ignore only media-only subtrees when deriving its alternative identity.
            if (omitMediaCounts && child !== element &&
                child.querySelector("img,picture,video,canvas") &&
                !child.querySelector("a[href],button,input,[role=button],[role=link]") &&
                /^[+＋]?\s*\d+$/.test(this.safeText(child, 100)))
                return;
            child.childNodes.forEach(visit);
            if (child === endAt)
                ended = true;
        };
        visit(element);
        return compact(text, maxLength);
    }
    safeName(element, role) {
        if (element.matches(EDITABLE))
            return compact(this.access.label(element));
        if (
        // An explicit name-from-content role (e.g. <li role="option">) is not a
        // container, whatever its tag; its visible text is its accessible name.
        !NAME_FROM_CONTENT_ROLES.has(role) &&
            element.matches("main,article,section,nav,aside,header,footer,form,ul,ol,li,[role=region],[role=list],[role=listitem],[role=group]"))
            return compact(element.getAttribute("aria-label") || "");
        if (role === "group")
            return compact(element.getAttribute("aria-label") || "");
        if (role !== "generic") {
            // Use only labels on the filtered element or visible, filtered label nodes.
            // Icon-only controls and image links otherwise lose their accessible names.
            const explicit = element.getAttribute("aria-label") || element.getAttribute("alt");
            if (explicit)
                return compact(explicit);
            const labels = (element.getAttribute("aria-labelledby") || "")
                .split(/\s+/)
                .filter(Boolean)
                .slice(0, 4);
            const labelled = labels
                .map((id) => element.ownerDocument.getElementById(id))
                .filter((label) => !!label && !this.excluded(label))
                .map((label) => this.safeText(label))
                .join(" ")
                .trim();
            if (labelled)
                return compact(labelled);
            if (role === "img")
                return compact(this.access.label(element));
            const text = this.safeText(element);
            if (text)
                return compact(text);
            const imageLabels = Array.from(element.querySelectorAll("img[alt]"))
                .slice(0, 3)
                .filter((image) => !this.excluded(image))
                .map((image) => image.getAttribute("alt") || "")
                .join(" ")
                .trim();
            return compact(imageLabels || element.getAttribute("title") || "");
        }
        return compact(Array.from(element.childNodes)
            .map((n) => (n.nodeType === 3 ? n.nodeValue || "" : " "))
            .join(""));
    }
    /** Use the same bounded, filtered name that observations expose to the model.
     * Click verification must not compare it with a different DOM text algorithm.
     */
    /** A readable ref for a text-preview container; "" when it has no identity yet. */
    previewSourceRef(element) {
        try {
            return this.excluded(element) ? "" : this.access.reference(element);
        }
        catch {
            return "";
        }
    }
    observedName(element) {
        return this.node(element, 0, undefined, true)?.name || "";
    }
    /** A linked card's title and body are separate labels. Build alternatives
     * only at complete text-block boundaries, using the same filtered traversal
     * as snapshots. Never infer a match from an arbitrary string prefix.
     */
    pointerContentNames(element) {
        if (!element.matches("a[href],[role=link]") ||
            element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby"))
            return [];
        const completeContent = this.safeText(element, 300, true);
        const names = new Set([completeContent]);
        const controls = "a[href],button,input,select,textarea,[role=link],[role=button],[onclick],[tabindex]";
        for (const block of Array.from(element.querySelectorAll("h1,h2,h3,h4,p,div,span,strong")).slice(0, 150)) {
            if (this.excluded(block) || block.children.length > 2)
                continue;
            let branch = block;
            while (branch.parentElement && branch.parentElement !== element)
                branch = branch.parentElement;
            // Headers with author links and independent controls cannot supply a
            // content-title boundary for opening the card.
            if (branch.matches(controls) || branch.querySelector(controls))
                continue;
            const label = this.safeText(block, 300);
            if (label.length < 4 || /^[+＋]?\s*\d+$/.test(label) ||
                block.querySelector("img,picture,video,canvas"))
                continue;
            const prefix = this.safeText(element, 300, true, block);
            const remaining = completeContent.slice(prefix.length).trim();
            // A separate numeric unit/quantity is content, not a body preview.
            const bodyPreview = /[\p{L}\p{P}\p{S}]/u.test(remaining) &&
                !/^[+＋]?\s*[\d.,]+$/.test(remaining);
            if (prefix.length < 300 && prefix.endsWith(label) && (!remaining || bodyPreview))
                names.add(prefix);
        }
        return [...names];
    }
    node(element, depth, parentRef, preserveStructure = false, record) {
        let role = this.access.role(element);
        // A record is not necessarily an interactive element. Preserve native link,
        // button and article roles; only unnamed wrappers acquire listitem semantics.
        const isRecord = record?.element === element;
        if (isRecord && role === "generic")
            role = "listitem";
        if (role === "generic" &&
            element.tagName === "DIV" &&
            Array.from(element.children)
                .slice(0, 24)
                .filter((child) => child.matches("p,h1,h2,h3,h4,h5,h6,ul,ol") && !this.excluded(child)).length >= 2)
            role = "group";
        const container = role === "group" ||
            element.matches("main,article,section,nav,aside,header,footer,form,[role=region]");
        const name = (isRecord && !ACTIONS_FOR_RETRIEVAL.has(role) ? compact(this.safeText(element, 240), 240) : this.safeName(element, role)) ||
            (role === "generic" && agentIsTextClickTarget(element, node => this.excluded(node))
                ? compact(this.safeText(element), 160)
                : "");
        // Detailed snapshots preserve layout ancestry and addressable containers.
        // Overview/find/retrieval still use the compact semantic representation.
        const structural = preserveStructure &&
            (this.children(element).length > 0 ||
                element.hasAttribute("id") ||
                element.matches("[data-testid],[data-test],[data-qa],[class]"));
        if (role === "generic" && !container && !name && !structural)
            return undefined;
        if ([
            "link",
            "button",
            "textbox",
            "searchbox",
            "combobox",
            "checkbox",
            "radio",
        ].includes(role) &&
            !this.access.canClick(element))
            return undefined;
        const field = element;
        const markers = ["link", "button", "listitem"].includes(role)
            ? nodeMarkers(element, node => this.excluded(node)) : [];
        const attributes = {};
        const truncatedAttributes = [];
        const attributePreview = (name, value) => {
            const characters = Array.from(value);
            if (characters.length > 32)
                truncatedAttributes.push(name);
            return characters.slice(0, 32).join("");
        };
        const permitted = {
            "aria-haspopup": [
                "true",
                "false",
                "menu",
                "listbox",
                "tree",
                "grid",
                "dialog",
            ],
            "aria-current": [
                "true",
                "false",
                "page",
                "step",
                "location",
                "date",
                "time",
            ],
            "aria-modal": ["true", "false"],
        };
        for (const [name, values] of Object.entries(permitted)) {
            const value = element.getAttribute(name);
            if (value && values.includes(value))
                attributes[name] = value;
        }
        // Semantic testing hooks are useful clues. Arbitrary data-* values may
        // contain business/private data and are deliberately not copied wholesale.
        for (const name of ["data-testid", "data-test", "data-qa", "class"]) {
            const value = element.getAttribute(name);
            if (value && /^[\p{L}\p{N}_.:-]{1,80}$/u.test(value))
                attributes[name] = attributePreview(name, value);
        }
        if (element.tagName === "INPUT" &&
            [
                "text",
                "password",
                "search",
                "email",
                "tel",
                "url",
                "number",
                "checkbox",
                "radio",
                "submit",
                "button",
                "reset",
            ].includes(field.type))
            attributes.type = field.type;
        const domId = /^[a-zA-Z][a-zA-Z0-9:_-]{0,79}$/.test(element.id)
            ? attributePreview("id", element.id)
            : undefined;
        return {
            tag: element.tagName.toLowerCase(),
            ...(domId ? { domId } : {}),
            ...(markers.length ? { markers } : {}),
            ...(truncatedAttributes.length ? { truncatedAttributes } : {}),
            ...(Object.keys(attributes).length ? { attributes } : {}),
            ref: this.access.reference(element),
            ...(record ? {
                recordRef: this.access.reference(record.element),
                ...(isRecord ? {
                    collectionRef: this.access.reference(record.collection),
                    recordIndex: record.index,
                    timeLabels: displayedTimeLabels(this.safeText(element, 1000)),
                } : {}),
            } : {}),
            role: container && role === "generic" ? element.tagName.toLowerCase() : role,
            name,
            depth,
            parentRef,
            ...(this.access.wasClicked?.(element) ? { previouslyClicked: true } : {}),
            ...(this.access.lastAgentEdit?.(element)
                ? { lastAgentEdit: this.access.lastAgentEdit(element) }
                : {}),
            ...(this.access.isActionable?.(element) ? { actionable: true } : {}),
            ...(role === "heading"
                ? {
                    level: Number(element.getAttribute("aria-level") || element.tagName.slice(1)) || 0,
                }
                : {}),
            ...(["textbox", "searchbox", "combobox"].includes(role)
                ? { editable: isAgentEditable(element) }
                : {}),
            ...(element.hasAttribute("aria-expanded")
                ? { expanded: element.getAttribute("aria-expanded") === "true" }
                : {}),
            ...(["checkbox", "radio"].includes(field.type)
                ? { checked: field.checked }
                : {}),
            // Readers omit editable values even for ordinary fields. Make that
            // omission explicit so a placeholder is not mistaken for an empty field.
            // Exact user-supplied edits are verified separately by input receipts.
            ...(element.matches(EDITABLE) || this.access.privateInput(element)
                ? { valueRedacted: true }
                : {}),
            ...agentSelectOptions(element, (node) => this.access.excluded(node)),
            ...(agentCheckedState(element) !== undefined
                ? { checked: agentCheckedState(element) }
                : {}),
            ...(field.disabled ? { disabled: true } : {}),
        };
    }
    /** 不读取输入值或嵌入的编辑器文本，文本拼接仍由既有隐私过滤器完成。 */
    walk(roots, visit, representation = "dom") {
        const semanticDepth = representation !== "dom";
        const structure = this.structure();
        let count = 0, scanLimited = false;
        const walk = (element, depth, parentRef, nesting = 0, boundary = element) => {
            if (++count > 12000 || nesting > 256) {
                scanLimited = true;
                return;
            }
            if (this.excluded(element))
                return;
            const ref = this.access.reference(element);
            const node = semanticDepth
                ? this.node(element, depth, parentRef, representation === "structure", structure.record(element, boundary))
                : undefined;
            if (!visit(element, depth, parentRef, node) || element.matches(EDITABLE))
                return;
            // Text-bearing descendants remain independent, even inside a named control.
            // Detailed snapshots count preserved layout nodes in depth; compact readers
            // skip those wrappers without inventing parent nodes.
            const nextDepth = depth + (semanticDepth ? (node ? 1 : 0) : 1);
            const nextParent = semanticDepth ? node?.ref || parentRef : ref;
            for (const child of this.children(element)) {
                if (scanLimited)
                    break;
                walk(child, nextDepth, nextParent, nesting + 1, boundary);
            }
        };
        for (const root of roots) {
            if (scanLimited)
                break;
            walk(root, 0);
        }
        return scanLimited || structure.scanLimited;
    }
    frames(documents) {
        return documents
            .slice(1)
            .filter((doc) => !this.excluded(doc.body || doc.documentElement))
            .map((doc) => ({
            ref: this.access.reference(doc.body || doc.documentElement),
            role: "frame",
            name: compact(doc.title, 60),
            documentId: this.identity(doc),
        }));
    }
    retrievalSource(scope) {
        const { documents, documentId } = this.documents();
        const nodes = [];
        const roots = (scope
            ? [scope]
            : documents.map((doc) => doc.body || doc.documentElement)).filter((root) => !this.excluded(root));
        const rootRefs = new Map();
        const depths = new Map();
        for (const root of roots) {
            const ref = this.access.reference(root);
            rootRefs.set(root.ownerDocument, ref);
            depths.set(ref, 0);
            nodes.push({
                ref,
                role: scope ? this.access.role(root) : "document",
                name: scope
                    ? compact(this.safeText(root, 120), 120)
                    : compact(root.ownerDocument.title, 120),
                depth: 0,
                order: nodes.length,
            });
        }
        const limited = this.walk(roots, (element, _depth, _parent, node) => {
            if (nodes.length >= 2000)
                return false;
            const rootRef = rootRefs.get(element.ownerDocument);
            if (node && node.ref !== rootRef) {
                const localHeading = element.matches("form,section,article,[role=region],[role=group]")
                    ? Array.from(element.children).find(child => child.matches("legend,h1,h2,h3,h4,h5,h6,[role=heading]") && !this.excluded(child))
                    : undefined;
                const parentRef = node.parentRef || rootRef;
                const depth = (depths.get(parentRef) || 0) + 1;
                depths.set(node.ref, depth);
                nodes.push({
                    ...node,
                    parentRef,
                    depth,
                    order: nodes.length,
                    contextLabel: compact(element.getAttribute("aria-label") ||
                        (localHeading ? this.safeText(localHeading) : ""), 120),
                    // Only leaf prose gets extended text; never read editable values or
                    // concatenate an entire container into every embedding chunk.
                    ...(!ACTIONS_FOR_RETRIEVAL.has(node.role) &&
                        !element.children.length
                        ? { text: this.safeText(element).slice(0, 1000) }
                        : {}),
                });
            }
            return true;
        }, "semantic");
        return {
            documentId,
            title: compact(documents[0].title, 200),
            nodes,
            scanLimited: limited || nodes.length >= 2000,
        };
    }
    async retrieve(args, signal) {
        const query = String(args.query || "").trim();
        if (!query || query.length > 300)
            throw new Error("AGENT_INVALID_ARGUMENT");
        const scope = args.scopeRef ? this.access.element(args.scopeRef) : undefined;
        const source = this.retrievalSource(scope);
        const result = await this.retrievalIndex.retrieve(source, query, typeof args.role === "string" ? args.role : undefined, Math.max(1, Math.min(8, Number(args.limit) || 5)), signal);
        // Recheck the filtered source after the embedding await. Navigation, AJAX
        // replacements and newly private nodes must not publish stale targets.
        const current = this.retrievalSource(scope);
        const currentNodes = new Map(current.nodes.map((node) => [node.ref, node]));
        const sourceNodes = new Map(source.nodes.map((node) => [node.ref, node]));
        const recordIdentity = (ref, nodes) => {
            const record = ref ? nodes.get(ref) : undefined;
            return record ? JSON.stringify([record.ref, record.name, record.parentRef, record.timeLabels]) : "";
        };
        if (current.documentId !== source.documentId ||
            current.title !== source.title)
            throw new Error("AGENT_RETRIEVAL_PAGE_CHANGED");
        const stableRefs = new Set(result.nodes
            .filter((node) => {
            const latest = currentNodes.get(node.ref);
            return (latest &&
                latest.name === node.name &&
                latest.role === node.role &&
                latest.parentRef === node.parentRef &&
                latest.recordRef === node.recordRef &&
                // Same-labelled actions are ranked using their record's context.
                // If that record changed during embedding, the action is stale even
                // when its button label and DOM ref survived the update.
                recordIdentity(node.recordRef, sourceNodes) === recordIdentity(latest.recordRef, currentNodes) &&
                (node.excerpt === undefined || latest.text === node.excerpt));
        })
            .map((node) => node.ref));
        // An unrelated carousel or sibling changing must not invalidate every hit.
        // Keep only unchanged candidates; rebuild ancestry from the filtered live
        // source, so neither stale labels nor newly private content are published.
        result.retrieval.candidates = result.retrieval.candidates.filter((candidate) => stableRefs.has(candidate.ref));
        if (result.retrieval.candidates.length === 0 && result.nodes.length > 0)
            throw new Error("AGENT_RETRIEVAL_PAGE_CHANGED");
        const selected = new Set(stableRefs);
        for (const ref of stableRefs) {
            let parent = currentNodes.get(ref)?.parentRef;
            const seen = new Set();
            while (parent && !seen.has(parent)) {
                seen.add(parent);
                selected.add(parent);
                parent = currentNodes.get(parent)?.parentRef;
            }
        }
        result.nodes = current.nodes
            .filter((node) => selected.has(node.ref))
            .map(({ text, contextLabel: _label, ...node }) => text && text !== node.name ? { ...node, excerpt: text } : node);
        const page = {
            // scope: "#rbi-frame",
            mode: "retrieval",
            overviewTruncated: true,
            documentId: source.documentId,
            title: source.title,
            scopeRef: scope ? this.access.reference(scope) : "retrieval-results",
            coverage: {
                kind: "ranked-candidates",
                complete: false,
                scopeRestricted: !!scope,
            },
            nodes: result.nodes,
            retrieval: result.retrieval,
            scanLimited: source.scanLimited,
            truncated: source.scanLimited,
            truncationReasons: source.scanLimited ? ["scanLimit"] : [],
            continuations: [
                {
                    ref: this.access.reference(scope || this.access.documents()[0].body),
                    reason: "readOtherRegions",
                },
            ],
        };
        const primary = result.retrieval.candidates[0]?.ref;
        const focusedPage = () => {
            const keep = new Set();
            let ref = primary;
            while (ref && !keep.has(ref)) {
                keep.add(ref);
                ref = result.nodes.find((node) => node.ref === ref)?.parentRef;
            }
            return {
                ...page,
                nodes: page.nodes.filter((node) => keep.has(node.ref)),
                retrieval: {
                    ...page.retrieval,
                    candidates: page.retrieval.candidates.slice(0, 1),
                },
                truncated: true,
                truncationReasons: [...page.truncationReasons, "candidateBudget"],
            };
        };
        // Tokens decide fitting when a tokenizer is available. The independent
        // character ceiling bounds memory and scales with the requested budget.
        const characterLimit = Math.min(48000, Math.max(6000, (Number(args.tokenBudget) || 3000) * 4));
        const initial = primary && JSON.stringify(page).length > characterLimit - 500 ? focusedPage() : page;
        let budgeted = await fitObservationTokens(initial, Number(args.tokenBudget) || 3000, this.countTokens, signal);
        if (primary && !budgeted.nodes.some((node) => node.ref === primary)) {
            // A prefix budget could otherwise keep earlier, lower-ranked siblings and
            // silently lose the best hit. Retry with that hit's actual ancestor path.
            budgeted = await fitObservationTokens(focusedPage(), Number(args.tokenBudget) || 3000, this.countTokens, signal);
        }
        // Character budget remains active even if the tokenizer is unavailable.
        while (JSON.stringify(budgeted).length > characterLimit && budgeted.nodes.length) {
            budgeted.nodes.pop();
            budgeted.truncated = true;
            if (!budgeted.truncationReasons.includes("maxChars"))
                budgeted.truncationReasons.push("maxChars");
        }
        if (budgeted.tokenUsage?.exact)
            budgeted.tokenUsage.countScope =
                "retrievalPayloadBeforeFinalReferencePruning";
        const refs = new Set(budgeted.nodes.map((node) => node.ref));
        budgeted.retrieval.candidates = budgeted.retrieval.candidates.filter((candidate) => refs.has(candidate.ref));
        // Tokenization is asynchronous too. Validate the bounded published nodes
        // after the last await, without letting unrelated animation invalidate the
        // entire document or exposing a node that became private in the meantime.
        if (this.documents().documentId !== source.documentId)
            throw Error("AGENT_RETRIEVAL_PAGE_CHANGED");
        const candidateNames = new Map(budgeted.retrieval.candidates.map(candidate => [candidate.ref, candidate.name]));
        const finalStructure = this.structure();
        for (const node of budgeted.nodes) {
            let element;
            try {
                element = this.access.element(node.ref);
            }
            catch {
                throw Error("AGENT_RETRIEVAL_PAGE_CHANGED");
            }
            if (this.excluded(element))
                throw Error("AGENT_RETRIEVAL_PAGE_CHANGED");
            if (candidateNames.has(node.ref)) {
                const record = finalStructure.record(element, scope || element.ownerDocument.body);
                const latest = this.node(element, node.depth, undefined, false, record);
                if (latest?.name !== candidateNames.get(node.ref) || latest?.recordRef !== node.recordRef)
                    throw Error("AGENT_RETRIEVAL_PAGE_CHANGED");
                if (record) {
                    const published = currentNodes.get(node.recordRef);
                    const currentRecord = this.node(record.element, 0, undefined, false, record);
                    if (currentRecord?.name !== published?.name ||
                        JSON.stringify(currentRecord?.timeLabels) !== JSON.stringify(published?.timeLabels))
                        throw Error("AGENT_RETRIEVAL_PAGE_CHANGED");
                }
            }
        }
        return budgeted;
    }
    /** A fresh structure view per read: caches never survive DOM mutations. */
    structure() {
        return new AgentPageStructure({
            excluded: element => this.excluded(element),
            text: (element, limit) => this.safeText(element, limit),
        });
    }
    collectionLoadingState(records) {
        const structure = this.structure();
        const slots = structure.slots(records);
        return {
            emptyRecordSlots: slots.filter(slot => !slot.rendered).length,
            recordSlots: slots.slice(0, 200).map(slot => ({
                ref: this.access.reference(slot.element), rendered: slot.rendered, collapsed: slot.collapsed,
            })),
            ...(slots.length > 200 || structure.scanLimited ? { recordSlotsTruncated: true } : {}),
        };
    }
    collectionItems(element) {
        return this.structure().collection(element)?.items;
    }
    /** Read a native HTML table as labelled row records instead of flattening
     * its cells into unrelated text. Column labels are essential context for
     * values such as times, fares, and availability. This applies to any table.
     */
    tableReadScope(element) {
        if (!element.matches("table,thead,tbody,tfoot,tr"))
            return;
        const table = element.closest("table");
        if (!table || table.tagName !== "TABLE")
            return;
        const candidates = element.matches("tr")
            ? [element]
            : Array.from(element.querySelectorAll("tr"));
        // Nested tables have their own columns. Counting their rows again in the
        // parent duplicates records and assigns the parent's headers to child cells.
        const rows = candidates.filter(row => row.closest("table") === table);
        if (!rows.length)
            return;
        const headerRow = Array.from(table.querySelectorAll("thead tr")).find((row) => row.closest("table") === table && !this.excluded(row)) || Array.from(table.querySelectorAll("tr")).find((row) => row.closest("table") === table && !this.excluded(row) &&
            row.querySelector(":scope > th, :scope > [role=columnheader]"));
        const headerCells = headerRow
            ? Array.from(headerRow.querySelectorAll(":scope > th, :scope > td, :scope > [role=columnheader]"))
            : [];
        const headers = headerCells.map((cell, index) => compact(this.safeText(cell, 120), 120) || `Column ${index + 1}`);
        const records = rows.filter((row) => row !== headerRow && !row.closest("thead") && !this.excluded(row));
        // An empty table is still useful evidence. Preserve its headers so the
        // agent can distinguish “no rows returned” from “the table was not read”.
        return headers.length || records.length ? { headers, rows: records } : undefined;
    }
    /** Locate repeated cards structurally, preserving fields in sibling columns.
     * A heading's nearest text parent may contain only its description; the whole
     * repeated item also carries metadata used for comparison. No site selectors.
     */
    collectionRegions(headings, boundary) {
        const checked = new Set();
        const structure = this.structure();
        const collections = [];
        for (const heading of headings) {
            for (let parent = heading.parentElement, depth = 0; parent && boundary.contains(parent) && depth < 7; parent = parent?.parentElement || null, depth++) {
                if (parent.matches("body,html,nav,header,footer,aside,form"))
                    break;
                if (checked.has(parent) || this.excluded(parent))
                    continue;
                checked.add(parent);
                const items = structure.collection(parent)?.items;
                if (!items)
                    continue;
                // Avoid a broad page section containing several independent lists.
                if (collections.some((group) => parent.contains(group.element)))
                    break;
                collections.push({ element: parent, items });
                break;
            }
            if (collections.length >= 4)
                break;
        }
        return collections.map(({ element, items }) => {
            const ref = this.access.reference(element);
            const preview = items.slice(0, 3).map((item) => ({
                ...this.node(item, 1, ref, true, { element: item, collection: element, index: items.indexOf(item) }),
                ref: this.access.reference(item),
                name: compact(this.safeText(item, 800), 800),
            }));
            // Nearby collection controls often precede an empty layout placeholder.
            // Keep their real refs so filtering/sorting does not require reading every
            // item first. This identifies adjacency, not the controls' business meaning.
            const nearbyControls = [];
            let nearbyText = "";
            for (let previous = element.previousElementSibling, distance = 0; previous && boundary.contains(previous) && distance < 3; previous = previous.previousElementSibling, distance++) {
                if (this.excluded(previous))
                    continue;
                const text = compact(this.safeText(previous), 240);
                if (!nearbyText && text)
                    nearbyText = text;
                const candidates = Array.from(previous.querySelectorAll("a[href],button,select,[role=button]"));
                if (candidates.length > 8)
                    continue;
                for (const control of candidates) {
                    if (this.excluded(control))
                        continue;
                    const node = this.node(control, 0);
                    if (node?.name && nearbyControls.length < 8)
                        nearbyControls.push(node);
                }
            }
            return {
                element,
                nearbyControls,
                region: {
                    ref,
                    role: "list",
                    name: this.collectionLabel(element, boundary) || "Repeated content cards",
                    itemCount: items.length,
                    itemCountExact: element.children.length <= 128,
                    nearbyText,
                    preview,
                    previewTruncated: items.length > preview.length,
                    readHint: { tool: "page_read", arguments: { ref } },
                },
            };
        });
    }
    /** Form instructions often sit beside the FORM rather than inside it.
     * Keep a bounded, filtered neighborhood instead of inferring a login state
     * from input controls alone. Never include editable values or raw image data.
     */
    interactionContext(element) {
        const dialog = element.closest("dialog,[role=dialog],[role=alertdialog],[aria-modal=true]");
        if (dialog && !this.excluded(dialog))
            return dialog;
        let context = element;
        for (let level = 0; level < 2; level++) {
            const parent = context.parentElement;
            if (!parent || parent.matches("body,html,main,article,nav,header,footer") ||
                this.excluded(parent))
                break;
            context = parent;
        }
        return context;
    }
    overview(args = {}) {
        const { documents, documentId } = this.documents();
        const main = documents[0];
        const root = args.scopeRef
            ? this.access.element(args.scopeRef)
            : main.body || main.documentElement;
        const local = !!args.scopeRef;
        const insideScope = (element) => root.contains(element);
        // Always offer a real main-document root, even when a site only marks a form or nav.
        const regions = [
            {
                ref: this.access.reference(root),
                role: local ? this.access.role(root) : "document",
                name: local ? this.safeName(root, this.access.role(root)) : compact(main.title, 80),
            },
        ];
        // A site's ordinary lists often carry useful structure without heading/landmark roles.
        // Sample their real links during the same bounded filtered walk, never by site selectors.
        const lists = new Map();
        const tables = new Map();
        const interactionRegions = new Map();
        const headings = [];
        const headingElements = [];
        const linkedCardSeeds = [];
        const compactCardSeeds = [];
        const contentRegions = new Map();
        const proseCandidates = [];
        const sampledProse = new Set();
        // Keep a small control preview independent of DOM depth and navigation links.
        const controls = [];
        const visualControls = [];
        const textTargets = [];
        let forms = 0, actionable = 0;
        const scanLimited = this.walk([root], (element) => {
            const role = this.access.role(element);
            // Delegated custom controls may use plain DIV text and no pointer/ARIA
            // hint. Keep a separate bounded sample; nested links/record metadata are
            // filtered after collection discovery. These are targets, not proof of
            // a click handler or a business action.
            if (role === "generic" && textTargets.length < 128 &&
                !element.closest("a,button,label,nav,header,footer,form,[role=navigation]") &&
                agentIsTextClickTarget(element, node => this.excluded(node))) {
                const node = this.node(element, 0);
                if (node?.name && node.name.length >= 4)
                    textTargets.push({ element, node });
            }
            if (role === "link" && (linkedCardSeeds.length < 128 || compactCardSeeds.length < 128) &&
                !element.closest("nav,header,footer,aside,form,[role=navigation]")) {
                const text = this.safeText(element, 100);
                // Short title links can have their timestamp beside them. Ancestor
                // validation in collectionItems decides whether this is a real list.
                if (text.length >= 60 && linkedCardSeeds.length < 128)
                    linkedCardSeeds.push(element);
                else if (text.length >= 4 && compactCardSeeds.length < 128)
                    compactCardSeeds.push(element);
            }
            const isDialog = element.matches("dialog,[role=dialog],[role=alertdialog],[aria-modal=true]");
            if ((isDialog || element.tagName === "FORM") && interactionRegions.size < 8) {
                const nearby = isDialog ? element : this.interactionContext(element);
                const context = insideScope(nearby) ? nearby : element;
                const contextRef = this.access.reference(context);
                const nearbyText = this.safeText(context, 600);
                interactionRegions.set(context, {
                    ref: contextRef,
                    role: isDialog || context.matches("dialog,[role=dialog],[role=alertdialog],[aria-modal=true]")
                        ? "dialog" : "region",
                    name: compact(context.getAttribute("aria-label") || nearbyText, 80),
                    nearbyText,
                    readHint: { tool: "page_snapshot", arguments: { ref: contextRef } },
                });
            }
            // Articles, manuals and product descriptions often use ordinary DIVs.
            // Sample dense prose as well as controls/lists; do not classify the page
            // from a search box that may also exist on a detail page.
            if (element.matches("p,div,blockquote,td") &&
                element.children.length <= 4 &&
                !element.closest("nav,aside,header,footer,form,[role=navigation],[role=complementary],[role=search]")) {
                const links = Array.from(element.querySelectorAll("a,button,input,textarea,select,[contenteditable]"))
                    .slice(0, 4)
                    .filter((child) => !this.excluded(child));
                if (links.length <= 1) {
                    // A paragraph is evidence, but its sibling paragraphs usually form
                    // the useful reading scope. Choose a nearby real container without
                    // guessing a site's classes or treating one paragraph as the article.
                    let readingScope = element;
                    for (let parent = element.parentElement, level = 0; parent && parent !== main.body && insideScope(parent) && level < 3; parent = parent.parentElement, level++) {
                        if (this.excluded(parent) ||
                            parent.matches("nav,aside,header,footer,form"))
                            break;
                        const paragraphs = Array.from(parent.querySelectorAll("p"))
                            .slice(0, 24)
                            .filter((paragraph) => !this.excluded(paragraph));
                        const controls = parent.querySelectorAll("a,button,input,textarea,select").length;
                        if (paragraphs.length >= 2 && controls <= paragraphs.length) {
                            readingScope = parent;
                            break;
                        }
                    }
                    const alreadySampled = sampledProse.has(readingScope);
                    sampledProse.add(readingScope);
                    const text = this.safeText(readingScope, 1000);
                    if (!alreadySampled && text.length >= 120) {
                        const score = text.length +
                            (text.match(/[。！？.!?]/g)?.length || 0) * 8 -
                            links.length * 80;
                        proseCandidates.push({ element: readingScope, text, score });
                        proseCandidates.sort((a, b) => b.score - a.score);
                        if (proseCandidates.length > 12)
                            proseCandidates.pop();
                    }
                }
            }
            if (element.matches("ul,ol,[role=list]") && lists.size < 128) {
                const sibling = element.previousElementSibling;
                const previous = sibling && insideScope(sibling) ? sibling : null;
                lists.set(element, {
                    ref: this.access.reference(element),
                    role: "list",
                    name: compact(element.getAttribute("aria-label") || "", 80),
                    nearbyText: previous && !this.excluded(previous)
                        ? compact(this.safeText(previous), 100)
                        : "",
                    preview: [],
                    linkCount: 0,
                });
            }
            if (element.matches("table") && tables.size < 4) {
                const tableRead = this.tableReadScope(element);
                if (tableRead) {
                    const ref = this.access.reference(element);
                    const header = compact(tableRead.headers.join(" | "), 200);
                    const preview = tableRead.rows.slice(0, 3).map((row) => ({
                        ...this.node(row, 1, ref),
                        ref: this.access.reference(row),
                        role: "row",
                        name: compact(this.safeText(row, 400), 400),
                    }));
                    tables.set(element, {
                        ref,
                        role: "table",
                        name: header || "Table",
                        itemCount: tableRead.rows.length,
                        itemCountExact: true,
                        preview,
                        previewTruncated: tableRead.rows.length > preview.length,
                        readHint: { tool: "page_read", arguments: { ref } },
                    });
                }
            }
            if (role === "link") {
                const list = element.closest("ul,ol,[role=list]");
                const group = list ? lists.get(list) : undefined;
                if (group) {
                    const link = this.node(element, 0);
                    if (link?.name) {
                        group.linkCount++;
                        if (group.preview.length < 3)
                            group.preview.push(link);
                    }
                }
            }
            if (element.tagName === "FORM")
                forms++;
            // Text retrieval misses visual controls whose name is just an entity
            // identifier. Preserve a small independent preview, not a guessed role
            // such as avatar/account. Hidden/private images never supply this hint.
            if (["link", "button", "menuitem"].includes(role) && visualControls.length < 8) {
                const containsImage = Array.from(element.querySelectorAll("img,svg,canvas"))
                    .some((image) => !this.excluded(image));
                if (containsImage || element.hasAttribute("aria-haspopup")) {
                    const control = this.node(element, 0);
                    if (control)
                        visualControls.push({ ...control, ...(containsImage ? { containsImage: true } : {}) });
                }
            }
            if ([
                "textbox",
                "searchbox",
                "button",
                "combobox",
                "checkbox",
                "radio",
            ].includes(role)) {
                const control = this.node(element, 0);
                if (control) {
                    controls.push(control);
                    const priority = (node) => ["textbox", "searchbox", "combobox"].includes(node.role) ? 0 : 1;
                    controls.sort((a, b) => priority(a) - priority(b));
                    if (controls.length > 12)
                        controls.pop();
                }
            }
            if ([
                "link",
                "button",
                "textbox",
                "searchbox",
                "checkbox",
                "radio",
                "combobox",
            ].includes(role) &&
                this.access.canClick(element))
                actionable++;
            if (element.matches(`${LANDMARK_SELECTOR},article,form,section[aria-label],[role=region]`)) {
                if (regions.length < 12)
                    regions.push({
                        ref: this.access.reference(element),
                        role: role === "generic" ? element.tagName.toLowerCase() : role,
                        name: compact(element.getAttribute("aria-label") || "", 80),
                    });
            }
            if (role === "heading") {
                if (headingElements.length < 128)
                    headingElements.push(element);
                const name = compact(this.safeText(element), 100);
                if (headings.length < 16)
                    headings.push({
                        ref: this.access.reference(element),
                        name,
                        level: Number(element.tagName.slice(1)) || 0,
                    });
                // Search results and articles commonly use DIV cards rather than
                // landmarks or lists. Expose a real bounded parent scope for headings,
                // so the planner can read nearby text without guessing site selectors.
                if (name.length >= 12 &&
                    contentRegions.size < 4 &&
                    !element.closest("nav,header,footer,[role=navigation]")) {
                    let parent = element.parentElement;
                    for (let distance = 0; parent && insideScope(parent) && distance < 5; distance++, parent = parent.parentElement) {
                        if (parent.matches("body,html,nav,header,footer"))
                            break;
                        if (this.excluded(parent))
                            break;
                        const text = this.safeText(parent);
                        if (text.length > name.length + 30) {
                            if (!contentRegions.has(parent))
                                contentRegions.set(parent, {
                                    ref: this.access.reference(parent),
                                    role: "region",
                                    name,
                                });
                            break;
                        }
                    }
                }
            }
            return true;
        });
        // Mirror URL 可能只是 about:blank；不能猜测远端地址或返回 query/hash 中的凭据。
        let url = null;
        try {
            const parsed = new URL(documents[0].URL);
            if (["http:", "https:"].includes(parsed.protocol))
                url = parsed.origin;
        }
        catch { }
        for (const control of visualControls) {
            const existing = controls.find((item) => item.ref === control.ref);
            if (existing)
                Object.assign(existing, control);
            else
                controls.push(control);
        }
        // Custom editors often use plain DIV/SPAN siblings for submit/cancel.
        // Keep their local controls visible even when they lack an ARIA role;
        // otherwise the overview exposes only the editor and unrelated navigation.
        let nearbyControlCount = 0;
        for (const document of documents) {
            for (const editor of Array.from(document.querySelectorAll(EDITABLE))) {
                if (nearbyControlCount >= 12)
                    break;
                if (!insideScope(editor) || this.excluded(editor) || !isAgentEditable(editor))
                    continue;
                let parent = editor.parentElement;
                for (let depth = 0; parent && depth < 8; depth++, parent = parent.parentElement) {
                    if (parent.matches('body,html,main,nav,[role="main"],[role="navigation"]') || !insideScope(parent))
                        break;
                    const descendants = Array.from(parent.querySelectorAll("*"));
                    if (descendants.length > 80)
                        break;
                    for (const candidate of descendants) {
                        if (candidate === editor || editor.contains(candidate) ||
                            this.excluded(candidate) || !isAssociatedSearchSubmit(editor, candidate) ||
                            !(this.access.canClick(candidate) || agentIsTextClickTarget(candidate, node => this.excluded(node))))
                            continue;
                        const control = this.node(candidate, 0);
                        if (nearbyControlCount < 12 && control?.actionable && control.name &&
                            !controls.some(existing => existing.ref === control.ref)) {
                            controls.push({ ...control, context: ["Near editable control"], parentRef: this.access.reference(parent) });
                            nearbyControlCount++;
                        }
                    }
                }
            }
        }
        // Preserve the relation between fields and local actions. Flat controls
        // otherwise confuse a header search with a separate multi-field query.
        const queryGroups = [];
        const queryRoots = new Set();
        for (const document of documents) {
            for (const editor of Array.from(document.querySelectorAll(EDITABLE))) {
                if (queryGroups.length >= 6)
                    break;
                if (!insideScope(editor) || this.excluded(editor) || !isAgentEditable(editor))
                    continue;
                const group = relatedQueryGroup(editor, element => this.excluded(element));
                if (!group || !insideScope(group.root) || queryRoots.has(group.root))
                    continue;
                queryRoots.add(group.root);
                const nodes = (elements) => elements.map(element => this.node(element, 0))
                    // node() omits non-observable controls with undefined. Filter before
                    // JSON serialization, which would turn array holes into null entries.
                    .filter((node) => node !== undefined);
                queryGroups.push({
                    ref: this.access.reference(group.root),
                    // Visible labels/help/validation text only; safeText never reads values.
                    context: this.safeText(group.root).slice(0, 500),
                    fields: nodes(group.fields),
                    actions: nodes(group.actions),
                });
            }
        }
        const collections = this.collectionRegions([...headingElements, ...linkedCardSeeds, ...compactCardSeeds], root)
            .filter(group => insideScope(group.element));
        for (const control of collections
            .flatMap((group) => group.nearbyControls)
            .slice(0, 12)) {
            if (insideScope(this.access.element(control.ref)) &&
                !controls.some((existing) => existing.ref === control.ref))
                controls.push(control);
        }
        const withinCollection = (element) => collections.some((group) => group.element.contains(element));
        const standaloneTextTargets = textTargets.filter(({ element }) => !withinCollection(element));
        const hasTextCursor = (element) => element.ownerDocument.defaultView?.getComputedStyle(element).cursor === "text";
        // Text-entry placeholders often have no editable/ARIA attribute until clicked.
        // Preserve their real DOM identity before incidental navigation/image controls
        // consume the overview budget. Cursor is only a discovery hint, not editability.
        const textEntryTargets = [];
        for (const { element, node } of standaloneTextTargets.filter(({ element }) => !standaloneTextTargets.some(other => other.element !== element && other.element.contains(element)))
            .sort((left, right) => Number(hasTextCursor(right.element)) - Number(hasTextCursor(left.element)))
            .slice(0, 12)) {
            if (controls.some(control => control.ref === node.ref))
                continue;
            const candidate = { ...node, context: ["Plain text target; inspect before acting"] };
            if (hasTextCursor(element))
                textEntryTargets.push(candidate);
            else
                controls.push(candidate);
        }
        controls.unshift(...textEntryTargets);
        regions.push(...[...contentRegions]
            .filter(([element]) => !withinCollection(element))
            .map(([, region]) => region), ...[...lists.values()]
            .filter((list) => list.preview.some((node) => node.name))
            // A portal often starts with dozens of tiny navigation lists. Sample
            // informational lists across the whole bounded scan, rather than taking
            // the first four DOM lists and hiding all actual content from the planner.
            .sort((left, right) => this.listInformation(right) - this.listInformation(left))
            .slice(0, 4)
            .map((list) => ({
            ...list,
            name: list.name || list.nearbyText,
            landmark: this.scopeLandmark(this.access.element(list.ref)),
            linkCountExact: !scanLimited,
            previewTruncated: list.linkCount > list.preview.length,
            readHint: {
                tool: "page_find",
                arguments: { scopeRef: list.ref, role: "link", limit: 50 },
            },
        })));
        const prose = [];
        const chosen = [];
        for (const candidate of proseCandidates) {
            if (withinCollection(candidate.element) ||
                collections.some((group) => candidate.element.contains(group.element)))
                continue;
            if (chosen.some((element) => element.contains(candidate.element) ||
                candidate.element.contains(element)))
                continue;
            chosen.push(candidate.element);
            const ref = this.access.reference(candidate.element);
            // DIV-based cards often have no heading/list semantics. Preserve a few
            // actual links alongside their text, so the only actionable candidates
            // are not unrelated navigation or carousel controls elsewhere on the page.
            const links = [];
            for (const element of Array.from(candidate.element.querySelectorAll("a[href],[role=link]")).slice(0, 200)) {
                if (this.excluded(element))
                    continue;
                const link = this.node(element, 1, ref);
                if (link?.name)
                    links.push(link);
                if (links.length === 3)
                    break;
            }
            prose.push({
                ref,
                role: "region",
                name: "Continuous text region (content candidate)",
                preview: [
                    {
                        ...this.node(candidate.element, 0),
                        ref,
                        role: "generic",
                        name: compact(candidate.text, 160),
                        excerpt: candidate.text,
                        depth: 0,
                    },
                    ...links,
                ],
                ...(links.length
                    ? {
                        readHint: {
                            tool: "page_find",
                            arguments: { scopeRef: ref, role: "link", limit: 50 },
                        },
                    }
                    : {}),
            });
            if (prose.length >= 3)
                break;
        }
        const orderedRegions = [
            regions[0],
            ...interactionRegions.values(),
            ...collections.map((group) => group.region),
            ...tables.values(),
            ...prose,
            ...regions.slice(1),
        ];
        // A form, landmark and inferred prose scope can identify the same element.
        // Publish one region per real ref, retaining the richest bounded metadata.
        const uniqueRegions = new Map();
        const observedRegionNames = new Map([...contentRegions.values(), ...regions]
            .filter(region => region.name)
            .map(region => [region.ref, region.name]));
        for (const region of orderedRegions) {
            const previous = uniqueRegions.get(region.ref);
            if (!previous)
                uniqueRegions.set(region.ref, region);
            else
                uniqueRegions.set(region.ref, {
                    ...region, ...previous,
                    name: observedRegionNames.get(region.ref) || previous.name || region.name,
                    ...(previous.preview?.length ? {} : region.preview ? { preview: region.preview } : {}),
                    ...(previous.readHint ? {} : region.readHint ? { readHint: region.readHint } : {}),
                });
        }
        const regionMap = [...uniqueRegions.values()];
        const frames = local ? [] : this.frames(documents);
        return {
            // scope: "#rbi-frame",
            documentId,
            ...(local ? { scopeRef: this.access.reference(root) } : {}),
            title: compact(documents[0].title, 200),
            url,
            urlRedacted: true,
            navigation: this.access.navigation?.(),
            scrollState: agentScrollState(main, element => this.excluded(element)),
            // Short unstructured labels/statistics may never form a heading or region.
            // Keep a bounded filtered lead, not an unfiltered body.innerText dump.
            textPreview: extractTextPreview(root, (element) => this.excluded(element), (element) => this.previewSourceRef(element)),
            regions: regionMap,
            frames: frames.slice(0, 8),
            framesTruncated: frames.length > 8,
            headings,
            controls,
            queryGroups,
            counts: { forms, actionable, exact: !scanLimited },
            scanLimited,
            overviewTruncated: true,
            // Keep the compatibility node list small; previews/read hints live only
            // in regions instead of being serialized twice for every observation.
            nodes: regionMap.map(({ ref, role, name }) => ({ ref, role, name })),
            coverage: { kind: "overview", complete: false, regionCount: regionMap.length },
            truncated: scanLimited,
        };
    }
    listInformation(list) {
        return list.preview.reduce((score, node) => score + Math.min(100, node.name.length), 0);
    }
    /** Preserve local structure when search results flatten the DOM tree. */
    matchAncestry(element, boundary) {
        const ancestry = [];
        // Keep observed structure, not a guessed category. A heading/navigation
        // link and a record link may have the same role in a flat find response.
        for (let parent = element.parentElement; parent && parent !== boundary && ancestry.length < 4; parent = parent.parentElement) {
            if (this.excluded(parent))
                break;
            const role = parent.getAttribute("role");
            ancestry.push({ tag: parent.tagName.toLowerCase(), ...(role ? { role: role.slice(0, 32) } : {}) });
        }
        return ancestry;
    }
    /** Locate a match's enclosing record without guessing its business meaning. */
    findContext(element, boundary, knownRecord) {
        // When the match is a record itself, do not group it into its enclosing
        // feed/list. Each article, row or list item remains one distinct record.
        const isRecord = element.matches("article,li,tr,[role=article],[role=listitem],[role=row]");
        const semanticContainer = isRecord ? element : element.parentElement?.closest("form,fieldset,section,article,li,tr,dialog,[role=dialog],[role=article],[role=listitem],[role=row],[role=region]");
        const repeatedContainer = isRecord ? undefined : this.repeatedRecordContainer(element, boundary);
        const semanticWithinScope = semanticContainer && (!boundary || boundary.contains(semanticContainer))
            ? semanticContainer : undefined;
        // A section may wrap the entire list. Prefer the repeated record inside
        // that section, otherwise every child action would share one timestamp.
        const container = knownRecord || (repeatedContainer && (!semanticWithinScope || semanticWithinScope.contains(repeatedContainer))
            ? repeatedContainer : semanticWithinScope);
        if (!container || this.excluded(container))
            return;
        const heading = Array.from(container.children).find((child) => child.matches("legend,h1,h2,h3,h4,h5,h6,[role=heading]") && !this.excluded(child));
        // A repeated record's heading alone omits sibling metadata such as its
        // displayed time or category. Keep a bounded record summary and extract
        // time labels before truncating it, so comparisons keep fields attached.
        const recordText = container.getAttribute("aria-label") || this.safeText(container, 1200);
        const name = compact(recordText || (heading ? this.safeText(heading) : ""), 360);
        const timeLabels = displayedTimeLabels(recordText);
        const ref = this.access.reference(container);
        return {
            ref,
            role: container.tagName.toLowerCase(),
            name,
            ...(timeLabels.length ? { timeLabels } : {}),
            readHint: {
                tool: "page_snapshot",
                arguments: { ref, depth: 4, tokenBudget: 3000 },
            },
        };
    }
    /** Plain DIV cards have no listitem role. Use repeated sibling structure,
     * never site class names, to keep a control attached to its actual record.
     * Tiny repeated action-bar cells are not records: require a substantial link.
     */
    repeatedRecordContainer(element, boundary) {
        const signature = (node) => `${node.tagName}:${Array.from(node.classList).sort().join(" ")}`;
        let candidate = element.parentElement;
        for (let depth = 0; candidate && depth < 8; depth++, candidate = candidate.parentElement) {
            if (candidate === boundary || candidate.matches("body,html"))
                break;
            if (boundary && !boundary.contains(candidate))
                break;
            const parent = candidate.parentElement;
            if (!parent || parent.children.length < 2 || parent.children.length > 128)
                continue;
            const key = signature(candidate);
            const siblings = Array.from(parent.children).filter(node => signature(node) === key && !this.excluded(node));
            if (siblings.length < 2)
                continue;
            const hasRecordLabel = Array.from(candidate.querySelectorAll("a,[role=link],h1,h2,h3,h4,[role=heading]"))
                .some(node => !this.excluded(node) && this.safeText(node, 80).length >= 24);
            if (hasRecordLabel)
                return candidate;
        }
    }
    /** An exact locator can identify a plain layout div, not an ARIA region.
     * Give that match its own bounded reading context without inventing a role.
     */
    selectorContext(element, node) {
        if (isAgentEditable(element) || !element.children.length ||
            !["generic", "group", "region", "list", "form"].includes(node.role))
            return;
        const ref = this.access.reference(element);
        return {
            ref,
            role: node.role,
            name: node.name || compact(this.safeText(element, 160), 160),
            readHint: {
                tool: "page_snapshot",
                arguments: { ref, depth: 4, tokenBudget: 3000 },
            },
        };
    }
    find(args) {
        const { documents, documentId } = this.documents();
        const roots = args.scopeRef
            ? [this.access.element(args.scopeRef)]
            : [documents[0].body || documents[0].documentElement];
        // Literal matching tolerates presentation-only differences (case, width,
        // invisible spacing, typographic punctuation), never different wording.
        const matcher = agentTextMatcher(args.query);
        const query = matcher.literal;
        const selector = typeof args.selector === "string" ? args.selector.trim() : "";
        // HTML tags and ARIA roles are different namespaces. Accept unambiguous
        // tag names as an explicit tag filter, while preserving real roles such as
        // link, article and button. Report the interpretation in the result.
        const tagFilter = ["div", "span", "a", "p", "input", "textarea", "select", "ul", "ol", "li"]
            .includes(String(args.role)) ? String(args.role) : undefined;
        const selected = selector
            ? resolveAgentSelector(roots[0], selector, element => this.excluded(element))
            : undefined;
        if (!query && !args.role && !selector)
            throw Error("AGENT_FIND_REQUIRES_QUERY_OR_ROLE");
        const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 10)));
        const offset = Math.max(0, Math.min(12000, Math.floor(Number(args.offset) || 0)));
        if (args.role === "frame" && !args.scopeRef && !selector) {
            const matches = this.frames(documents).filter((frame) => matcher.matches(frame.name));
            const more = matches.length > offset + limit;
            return {
                // scope: "#rbi-frame",
                documentId,
                title: compact(documents[0].title, 200),
                readTool: "page_find",
                offset,
                nodes: matches.slice(offset, offset + limit).map((frame, index) => ({
                    ...frame, order: offset + index,
                })),
                matches: {
                    role: "frame", query: String(args.query || ""),
                    returned: Math.min(limit, Math.max(0, matches.length - offset)),
                    matched: matches.length, exact: true,
                },
                ...(more ? {
                    nextOffset: offset + limit,
                    nextTool: "page_find",
                    nextRead: { ...args, offset: offset + limit, limit },
                } : {}),
                coverage: {
                    kind: "matches", complete: offset === 0 && !more,
                    exhausted: !more, scannedScopeComplete: true,
                },
                truncated: more,
                scanLimited: false,
            };
        }
        // Preserve the record boundary discovered by overview. A card may contain
        // several nested links; those are targets within one record, not new records.
        const scopeRecords = this.collectionItems(roots[0]) || [];
        const nodes = [];
        const contexts = new Map();
        // Records and action targets share the same page boundary. Otherwise later
        // pages can accidentally reuse the first records' timestamps and links.
        const candidateRecords = new Map();
        let more = false;
        let matchedCount = 0;
        let roleMatchedCount = 0;
        const availableRoles = new Map();
        // Labels equal to the query up to accents or term order. Reported only on
        // a miss, as names for an exact follow-up lookup, never as targets.
        const nearLabels = new Map();
        const walkLimited = this.walk(roots, (element, depth, parentRef, node) => {
            if (selected && !selected.elements.has(element))
                return true;
            // Explicit CSS can address custom containers without a semantic role.
            const matchesTag = !!tagFilter && element.tagName.toLowerCase() === tagFilter;
            if ((selector || matchesTag) && !node)
                node = this.node(element, depth, parentRef, true);
            // A tag/selector can address a custom control whose label is spread
            // over child spans. Use filtered text, never editable values.
            if (node && (matchesTag || selector) && node.role === "generic" && !element.matches(EDITABLE))
                node = { ...node, name: compact(this.safeText(element, 600), 600) || node.name };
            if (node)
                availableRoles.set(node.role, (availableRoles.get(node.role) || 0) + 1);
            const matchingOptions = query
                ? agentSelectOptions(element, (candidate) => this.access.excluded(candidate), query)
                : undefined;
            const matchesRole = !!node && (tagFilter ? matchesTag : (!args.role ||
                node.role === args.role ||
                (args.role === "listitem" && node.recordRef === node.ref) ||
                // Editable searchboxes/comboboxes accept the same input as textboxes.
                (args.role === "textbox" && node.editable === true &&
                    ["searchbox", "combobox"].includes(node.role))));
            // Count descendants separately: the trigger itself is not its popup.
            if (matchesRole && element !== roots[0])
                roleMatchedCount++;
            if (node && matchesRole &&
                (matcher.matches(node.name) || !!matchingOptions?.options.length)) {
                // A tag lookup should return the smallest matching text container,
                // not every enclosing DIV that repeats the descendant's same label.
                // Distinct sibling matches remain separate and keep their real refs.
                if (tagFilter && query && Array.from(element.querySelectorAll(tagFilter)).some(child => !this.excluded(child) && !child.matches(EDITABLE) && matcher.matches(this.safeText(child, 600))))
                    return true;
                matchedCount++;
                if (matchedCount <= offset)
                    return true;
                if (nodes.length < limit) {
                    const recordElement = node.recordRef ? this.access.element(node.recordRef) : undefined;
                    const context = this.findContext(element, roots[0], recordElement);
                    // Unnamed semantic containers still have readable record content.
                    // Use the privacy-filtered summary only when it describes this
                    // exact matched element, never an enclosing multi-record region.
                    if (!node.name && context?.ref === node.ref)
                        node = { ...node, name: context.name };
                    // A matched link can stand outside repeated cards (for example a
                    // lead item above a list). Keep it in the ordered candidate set;
                    // recognized card grouping is context, not a membership filter.
                    const recordContext = context?.ref !== this.access.reference(roots[0]) ? context : undefined;
                    const record = recordContext || { ref: node.ref, name: node.name, timeLabels: undefined };
                    if (!candidateRecords.has(record.ref)) {
                        const timeLabels = record.timeLabels || displayedTimeLabels(record.name);
                        candidateRecords.set(record.ref, {
                            recordRef: record.ref,
                            recordName: compact(record.name, 360),
                            ...(!recordContext ? { standalone: true } : {}),
                            targetRef: node.ref,
                            targetName: compact(node.name, 120),
                            ...(timeLabels.length ? { timeLabels } : {}),
                        });
                    }
                    const selectedContext = (selector ? this.selectorContext(element, node) : undefined)
                        || context;
                    if (selectedContext && contexts.size < 12)
                        contexts.set(selectedContext.ref, selectedContext);
                    // `context` is the repeated card rather than the small action link.
                    // Attach only raw displayed labels so a planner can compare records
                    // without guessing that a reply/update label is a creation date.
                    const timeLabels = selectedContext?.name
                        ? displayedTimeLabels(selectedContext.name)
                        : [];
                    nodes.push({
                        ...node,
                        ...(selector && selectedContext?.ref === node.ref && !node.name ? { name: selectedContext.name } : {}),
                        ...(selector ? { editable: isAgentEditable(element) } : {}),
                        // Match ordinals are deliberately independent of DOM depth/order.
                        order: matchedCount - 1,
                        ancestry: this.matchAncestry(element, roots[0]),
                        ...(selectedContext?.name ? { context: [selectedContext.name] } : {}),
                        ...(timeLabels.length ? { timeLabels } : {}),
                        ...(matchingOptions?.options.length ? matchingOptions : {}),
                        matchedBy: matchingOptions?.options.length
                            ? "option-label"
                            : query
                                ? "name-substring"
                                : "role",
                    });
                }
                else
                    more = true;
            }
            else if (node && matchesRole && query && node.name &&
                nearLabels.size < 5 && matcher.near(node.name)) {
                const name = compact(node.name, 160);
                nearLabels.set(name, { name, role: node.role });
            }
            return true;
        }, "semantic");
        const scanLimited = walkLimited || selected?.limited === true;
        const root = roots[0];
        const parent = args.scopeRef &&
            root !== root.ownerDocument.body &&
            root !== root.ownerDocument.documentElement
            ? root.parentElement
            : null;
        const parentRef = parent && !this.excluded(parent)
            ? this.access.reference(parent)
            : undefined;
        let readHint;
        if (!nodes.length && !scanLimited) {
            if (matchedCount > 0) {
                readHint = {
                    tool: "page_find",
                    arguments: { ...args, offset: 0, limit },
                    reason: "Matching targets exist before this offset. This page is exhausted, not empty. Offsets belong to the exact query, role and scope; copy nextRead without changing its scope.",
                };
            }
            else if (scopeRecords.length && args.scopeRef && !selector && args.role &&
                args.role !== "listitem" && roleMatchedCount === 0) {
                readHint = {
                    tool: "page_find",
                    arguments: { scopeRef: this.access.reference(root), role: "listitem", offset: 0, limit },
                    recovery: "collection-role-miss",
                    reason: "This observed scope contains repeated listitem records, not the requested role. Enumerate these records without a literal query, then check their content against the task. The scope and user criterion are unchanged.",
                };
            }
            else if (query && selected?.elements.size === 1 && selected.elements.has(root)) {
                readHint = {
                    tool: "page_find",
                    arguments: {
                        scopeRef: this.access.reference(root),
                        query: String(args.query),
                        offset: 0,
                        limit,
                    },
                    reason: args.role
                        ? "The target selector matched only the scope container itself, not its contents. Enumerate the requested role inside this scope without the literal query or redundant target selector."
                        : "The target selector matched only the scope container itself, not its contents. Search the same text inside this scope without the target selector.",
                    ...(args.role ? { recovery: "literal-query-miss" } : {}),
                };
            }
            else if (selected?.elements.size && args.role && roleMatchedCount === 0) {
                const { role: _role, ...withoutRole } = args;
                readHint = {
                    tool: "page_find",
                    arguments: { ...withoutRole, offset: 0, limit },
                    reason: "The exact selector matched elements, but the role/name filters returned no results. Retry the same selector without the assumed role; ordinary layout containers need not have an ARIA region role.",
                };
            }
            else if (selected?.elements.size && query) {
                const { query: _query, ...withoutQuery } = args;
                readHint = {
                    tool: "page_find",
                    arguments: { ...withoutQuery, offset: 0, limit },
                    reason: "The selector and role matched real elements, but their literal names did not contain the query. Enumerate these matched targets without query, then inspect their record context; ranking criteria are not literal control labels.",
                    recovery: "literal-query-miss",
                };
            }
            else if (args.role && query && roleMatchedCount === 0) {
                readHint = {
                    tool: "page_find",
                    arguments: {
                        query: String(args.query),
                        ...(args.scopeRef ? { role: args.role } : {}),
                        limit,
                    },
                    reason: args.scopeRef
                        ? "This scope has no target with the requested role. Search the current page with the same query and role; popups may be siblings."
                        : "No target has the requested role. Search the same name without a role filter; semantic roles may differ.",
                };
            }
            else if (args.role && query) {
                readHint = {
                    tool: "page_find",
                    arguments: {
                        ...(args.scopeRef ? { scopeRef: args.scopeRef } : {}),
                        role: args.role, limit,
                    },
                    reason: "No child name matched this literal query. Omit query to list targets; a section name need not occur in each item.",
                    recovery: "literal-query-miss",
                };
            }
            else if (args.role && parentRef) {
                readHint = {
                    tool: "page_snapshot",
                    arguments: { ref: parentRef, depth: 3, tokenBudget: 3000 },
                    reason: "The selected element has no matching descendants. A heading or label may not contain its surrounding list. Inspect this real parent scope.",
                };
            }
        }
        const loading = this.collectionLoadingState([...candidateRecords.values()]
            .filter(record => !record.standalone)
            .map(record => this.access.element(record.recordRef)));
        return {
            // scope: "#rbi-frame",
            documentId,
            title: compact(documents[0].title, 200),
            readTool: "page_find",
            offset,
            scrollState: agentScrollState(documents[0], element => this.excluded(element)),
            ...(more ? {
                nextOffset: offset + nodes.length,
                nextTool: "page_find",
                nextRead: { ...args, offset: offset + nodes.length, limit },
            } : {}),
            coverage: {
                domain: "loaded-dom",
                kind: "matches", complete: offset === 0 && !more && !scanLimited,
                exhausted: !more && !scanLimited, scannedScopeComplete: !scanLimited,
            },
            regions: [...contexts.values()],
            ...(candidateRecords.size > 0
                ? {
                    candidateRecords: [...candidateRecords.values()],
                    candidateRecordsTruncated: more || scanLimited,
                    ...loading,
                    candidateRecordsNote: "Matched targets in observed order, with enclosing record context when available; standalone matches are retained. Compare each record's own fields; virtualized or unloaded records are not included.",
                }
                : {}),
            scopeRef: roots.length === 1 ? this.access.reference(roots[0]) : undefined,
            matches: {
                role: tagFilter ? undefined : args.role,
                ...(tagFilter ? { tag: tagFilter, requestedRole: args.role,
                    filterInterpretation: "The supplied HTML tag is matched by tag name, not as an ARIA role." } : {}),
                query,
                ...(query ? {
                    orderBasis: "literal-query-matches-only",
                    filterNotice: "The query filters literal element names, not item categories. Complete/first matches are not the complete/first entries of the original collection. For original list order, omit query within the observed collection and inspect each record.",
                } : {}),
                ...(selector ? { selector, selectorMatched: selected?.elements.size } : {}),
                returned: nodes.length,
                matched: matchedCount,
                ...(!more && !scanLimited ? {
                    continuationNote: "The loaded DOM matches end here. offset only skips these existing matches; page_find never scrolls or loads records. If the task needs more items, use scroll on the collection and observe again. Do not increase offset or restart the same enumeration to load more.",
                } : {}),
                exact: !scanLimited,
                // A missing role is an observation, not permission to invent a target.
                // Return the actual vocabulary of this scope so the next lookup can be
                // corrected without rereading the same DOM or interpreting task words.
                ...(!matchedCount ? { availableRoles: [...availableRoles]
                        .sort((a, b) => b[1] - a[1]).slice(0, 12)
                        .map(([role, count]) => ({ role, count })) } : {}),
                outcome: nodes.length
                    ? "matched"
                    : scanLimited
                        ? "scan-incomplete"
                        : matchedCount > 0
                            ? "offset-exhausted"
                            : "no-match-in-scope",
                ...(!matchedCount && nearLabels.size
                    ? {
                        nearLabels: [...nearLabels.values()],
                        nearLabelsNote: "Not matches: these labels contain the query terms with different accents, order or spacing. If one is the intended item, look it up by its exact label; otherwise refine the query.",
                    }
                    : {}),
            },
            ...(args.scopeRef
                ? {
                    scopeContext: {
                        tag: root.tagName.toLowerCase(),
                        role: this.access.role(root),
                        parentRef,
                        landmark: this.scopeLandmark(root),
                    },
                }
                : {}),
            ...(readHint ? { readHint } : {}),
            nodes,
            truncated: more || scanLimited,
            scanLimited,
        };
    }
    /** Read the same filtered DOM as snapshots, without serializing layout and
     * action attributes. Character offsets belong to this real container only.
     */
    /** Local headings identify a read region independently of the document title.
     * Inspect only nearby filtered DOM; no website-specific selectors are needed.
     */
    /** Native landmarks and their ARIA equivalents have the same meaning. Keep
     * a nested list's surrounding role so navigation links are not mistaken for
     * main-content records merely because both use role=list.
     */
    scopeLandmark(root) {
        const element = root.closest(LANDMARK_SELECTOR);
        if (!element || this.excluded(element))
            return;
        const nativeRoles = {
            MAIN: "main", NAV: "navigation", ASIDE: "complementary",
            HEADER: "banner", FOOTER: "contentinfo",
        };
        return { ref: this.access.reference(element),
            role: element.getAttribute("role") || nativeRoles[element.tagName] };
    }
    /** Retain a list's observed label even when a layout wrapper separates it
     * from its heading. No class names or business words identify its meaning.
     */
    collectionLabel(element, boundary) {
        const explicit = element.getAttribute("aria-label");
        if (explicit)
            return compact(explicit, 160);
        for (let container = element, depth = 0; container && depth < 3 && container !== boundary && !container.matches("body,html,main"); container = container.parentElement, depth++) {
            for (let sibling = container.previousElementSibling, distance = 0; sibling && distance < 3; sibling = sibling.previousElementSibling, distance++) {
                if (boundary && !boundary.contains(sibling))
                    break;
                if (this.excluded(sibling))
                    continue;
                if (this.collectionItems(sibling))
                    break;
                // A preceding form/control group is a separate region, not a list label.
                // Do not search past it and borrow text from an unrelated earlier block.
                const independentContent = "form,main,article,nav,aside,input,textarea,select,button,[contenteditable=true]";
                if (sibling.matches(independentContent) || sibling.querySelector(independentContent))
                    break;
                // A preceding linked card/announcement is another item. Only an
                // explicit heading may legitimately label the list through a link.
                if (!sibling.matches("h1,h2,h3,h4,h5,h6,[role=heading]") &&
                    (sibling.matches("a,[role=link]") || sibling.querySelector("a,[role=link]")))
                    break;
                const text = compact(this.safeText(sibling, 161), 161);
                if (text && text.length <= 160)
                    return text;
            }
            if (container.matches("section,article,aside,nav,header,footer,form,[role=region],[role=dialog]"))
                break;
        }
        return "";
    }
    readScopeContext(root) {
        const headings = [];
        let container = root;
        for (let level = 0; container && level < 5; level++, container = container.parentElement) {
            if (container.matches("body,html"))
                break;
            const candidates = container.matches("h1,h2,h3,h4,h5,h6,[role=heading]")
                ? [container]
                : Array.from(container.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")).slice(0, 12);
            // An ancestor's following recommendation title does not label this read.
            const local = container === root
                ? candidates
                : candidates.filter((heading) => !!(heading.compareDocumentPosition(root) &
                    Node.DOCUMENT_POSITION_FOLLOWING));
            for (const heading of container === root ? local : local.slice(-3)) {
                if (this.excluded(heading))
                    continue;
                const name = compact(this.safeText(heading), 200);
                if (name && !headings.includes(name))
                    headings.push(name);
                if (headings.length === 3)
                    break;
            }
            if (headings.length)
                break;
        }
        const documentRoot = root.ownerDocument.body || root.ownerDocument.documentElement;
        const parent = root === documentRoot ? null : root.parentElement;
        const record = this.structure().record(root, documentRoot);
        return {
            ...(record?.element === root ? { scopeKind: "record", recordRef: this.access.reference(root),
                collectionRef: this.access.reference(record.collection) } : {}),
            ...(record ? { recordContext: {
                    recordRef: this.access.reference(record.element),
                    name: compact(this.safeText(record.element, 400), 400),
                    collectionRef: this.access.reference(record.collection),
                    collectionLabel: this.collectionLabel(record.collection),
                    notice: "This is one member of the identified collection. The document title does not identify this record. Its text may describe a different item or a comment, not the opened page's main body.",
                } } : {}),
            tag: root.tagName.toLowerCase(), headings,
            landmark: this.scopeLandmark(root),
            // A span/div inside a control is still its label, not a separate prose
            // region. Use containment semantics instead of site classes or text.
            ...(root.closest("a,button,label,h1,h2,h3,h4,h5,h6,[role=heading],[role=link],[role=button]")
                ? { scopeKind: "label", contentNotice: "This read contains the selected control/heading label, not the linked destination or surrounding content. Read its containing region, or open the observed link when the task requires its destination." }
                : {}),
            isDocumentScope: root === documentRoot,
            parentRef: parent && !this.excluded(parent) ? this.access.reference(parent) : undefined,
            documentRef: !this.excluded(documentRoot) ? this.access.reference(documentRoot) : undefined,
            notice: "This response reads only scopeRef. When truncated=false, this scope is complete, not necessarily the entire document. If required information is outside it, use a broader observed scope instead of repeating this read.",
        };
    }
    /** Classify from filtered structure, independently of task/site vocabulary.
     * Link-dense labels are collection evidence, even when text chunking below
     * represents them as paragraphs. Genuine unlinked prose remains source text.
     */
    readContentKind(root, text) {
        const context = this.readScopeContext(root);
        if (context.scopeKind === "label")
            return "label";
        if (this.tableReadScope(root))
            return "collection";
        if (this.collectionItems(root))
            return "collection";
        // Mirrored anchors can have their href removed while retaining link
        // semantics. Count the same links that the Web reader exposes to the model.
        const links = Array.from(root.querySelectorAll("a,[role=link]"))
            .filter((link) => !this.excluded(link) && this.access.role(link) === "link").slice(0, 800);
        const linkedLength = links.reduce((total, link) => total + this.safeText(link, 600).length, 0);
        let proseLength = 0;
        for (const paragraph of Array.from(root.querySelectorAll("p")).slice(0, 80)) {
            if (this.excluded(paragraph))
                continue;
            const labelLength = Array.from(paragraph.querySelectorAll("a[href],[role=link]"))
                .filter((link) => !this.excluded(link))
                .reduce((total, link) => total + this.safeText(link, 600).length, 0);
            const unlinked = Math.max(0, this.safeText(paragraph, 1600).length - labelLength);
            if (unlinked >= 40)
                proseLength += unlinked;
            if (proseLength >= 160)
                break;
        }
        const textLength = text.replace(/\s+/g, " ").trim().length;
        // A wrapper around one linked headline is still a label, not the linked
        // article's body. This also covers list items with a small badge/prefix.
        if (links.length === 1 && proseLength === 0 && linkedLength >= textLength * 0.6)
            return "label";
        if (context.scopeKind === "record")
            return "record";
        // Density is not provenance. A short source beside long recommendations
        // is a mixed scope, not proof that this is a listing or that its body is absent.
        return links.length >= 3 && proseLength < 160 && linkedLength >= textLength * 0.6
            ? "mixed" : "prose";
    }
    async read(args, signal) {
        if (args.memberRefs)
            return this.readMembers(args, signal);
        const { documents, documentId } = this.documents();
        const root = this.access.element(args.ref);
        if (this.excluded(root) || root.matches(EDITABLE))
            throw Error("AGENT_SNAPSHOT_SCOPE_NOT_FOUND");
        let text = "";
        const textBudget = { visited: 0, limited: false };
        let scanLimited = false;
        const offset = Math.max(0, Math.min(120000, Math.floor(Number(args.offset) || 0)));
        const scopeRef = this.access.reference(root);
        const nodes = [];
        let end;
        let textLength;
        const numericRecords = [];
        const tableScope = this.tableReadScope(root);
        if (tableScope) {
            // Pair each cell with its header and keep rows intact across pagination.
            let position = 0;
            end = offset;
            for (const row of tableScope.rows) {
                if (this.excluded(row))
                    continue;
                const cells = Array.from(row.querySelectorAll(":scope > th, :scope > td, :scope > [role=cell], :scope > [role=gridcell]")).filter((cell) => !this.excluded(cell));
                let columnIndex = 0;
                const fields = cells.map((cell) => {
                    const value = compact(this.safeText(cell, 1000), 1000);
                    const span = Math.max(1, Number(cell.colSpan) || 1);
                    const labels = tableScope.headers
                        .slice(columnIndex, columnIndex + span)
                        .filter(Boolean);
                    const label = labels.length
                        ? labels.join(" / ")
                        : `Column ${columnIndex + 1}`;
                    columnIndex += span;
                    if (!value)
                        return "";
                    return `${label}: ${value}`;
                }).filter(Boolean);
                const recordText = fields.join(" | ");
                const start = position;
                position += recordText.length + 1;
                if (recordText && position > offset && start < offset + 24000) {
                    const rowRef = this.access.reference(row);
                    for (let from = Math.max(start, offset); from < position && from < offset + 24000; from += 1800) {
                        const until = Math.min(position, from + 1800, offset + 24000);
                        nodes.push({
                            ref: rowRef,
                            role: "row",
                            name: recordText.slice(from - start, Math.min(until - start, recordText.length)),
                            depth: 0,
                            order: from,
                            ...(recordText.length > 1800
                                ? { context: [recordText.slice(0, 160)] }
                                : {}),
                        });
                        end = until;
                    }
                }
                if (position >= 120000) {
                    scanLimited = true;
                    break;
                }
            }
            textLength = position;
        }
        else if (this.collectionItems(root)) {
            // Keep each repeated record intact. Arbitrary text chunks can separate a
            // title from its sibling fields and attach them to the next record in the
            // model's answer. Character offsets still support the existing paginator.
            let position = 0;
            end = offset;
            for (const item of this.collectionItems(root)) {
                if (this.excluded(item))
                    continue;
                text = extractFilteredText(item, (element) => this.excluded(element), textBudget);
                scanLimited = textBudget.limited;
                const recordText = compact(text, 120000);
                const start = position;
                position += recordText.length;
                if (recordText)
                    numericRecords.push({
                        ref: `text:${scopeRef}:${start}`,
                        text: recordText,
                        fields: collectionNumericFields(item, (element) => this.excluded(element), (element) => this.safeText(element, 80)),
                    });
                if (recordText && position > offset && start < offset + 24000) {
                    const recordRef = this.access.reference(item);
                    // Oversized records still need bounded continuations, with their
                    // identity retained on every segment instead of mixing adjacent items.
                    for (let from = Math.max(start, offset); from < position && from < offset + 24000; from += 1800) {
                        const until = Math.min(position, from + 1800, offset + 24000);
                        nodes.push({
                            ref: `text:${scopeRef}:${from}`,
                            role: "listitem",
                            name: recordText.slice(from - start, until - start),
                            depth: 0,
                            order: from,
                            parentRef: recordRef,
                            recordRef,
                            collectionRef: scopeRef,
                            timeLabels: displayedTimeLabels(recordText),
                            ...(recordText.length > 1800
                                ? { context: [recordText.slice(0, 120)] }
                                : {}),
                        });
                        end = until;
                    }
                }
                if (scanLimited || position >= 120000) {
                    scanLimited = true;
                    break;
                }
            }
            textLength = position;
        }
        else {
            text = extractFilteredText(root, (element) => this.excluded(element), textBudget);
            scanLimited = textBudget.limited;
            text = text
                .replace(/[ \t]+/g, " ")
                .replace(/\n{3,}/g, "\n\n")
                .trim()
                .slice(0, 120000);
            textLength = text.length;
            end = Math.min(textLength, offset + 24000);
            for (let start = offset; start < end; start += 600) {
                nodes.push({
                    ref: `text:${scopeRef}:${start}`,
                    role: "paragraph",
                    name: text.slice(start, Math.min(start + 600, end)),
                    depth: 0,
                    order: start,
                });
            }
        }
        const scopeContext = { ...this.readScopeContext(root), contentKind: this.readContentKind(root, text) };
        const collectionItems = this.collectionItems(root);
        const loading = collectionItems ? this.collectionLoadingState(collectionItems) : undefined;
        // A heading can label a link without being the link itself. Preserve its
        // actual activation target so source recovery does not require guessing a
        // ref or repeatedly reading the same label. Inspect the filtered DOM only.
        const recoveryControls = scopeContext.contentKind === "label" || scopeContext.contentKind === "collection"
            ? [...new Set([
                    root.closest("a[href],[role=link],button,[role=button]"),
                    ...Array.from(root.querySelectorAll("a[href],[role=link],button,[role=button]")),
                ])]
                .filter((element) => !!element && !this.excluded(element))
                .slice(0, 3)
                .map((element) => this.node(element, 0))
                .filter((node) => !!node && node.actionable === true)
            : [];
        const limit = Math.min(12000, Math.max(1500, Number(args.tokenBudget) || 6000));
        const output = await fitObservationTokens({
            // scope: "#rbi-frame",
            documentId,
            scopeRef,
            readTool: "page_read",
            offset,
            title: compact(documents[0].title, 200),
            scrollState: agentScrollState(documents[0], element => this.excluded(element)),
            ...(loading || {}),
            scopeContext: !/[\p{L}\p{N}]/u.test(text) && text.trim() ? {
                ...scopeContext,
                contentNotice: "The returned source text is literal punctuation/symbols, not an empty or failed load. This scope has been read. Do not repeat it expecting prose. Inspect the observed parent scope for images or other content if required, or report the actual source limitation. Never invent missing details.",
            } : scopeContext,
            ...(recoveryControls.length ? { controls: recoveryControls } : {}),
            // The prefix preserves short field groups that flat prose cannot express.
            // On continuation pages keep only the requested text, not a repeated prefix.
            ...(offset === 0 && !tableScope
                ? { textPreview: extractTextPreview(root, (element) => this.excluded(element), (element) => this.previewSourceRef(element)) }
                : {}),
            ...(tableScope
                ? {
                    table: {
                        columns: tableScope.headers.slice(0, 32),
                        rows: tableScope.rows.length,
                        // A compact row roster lets delivery review compare membership
                        // without finding each identifier inside repeated cell labels.
                        // These are observed labels, not a classification of relevance.
                        members: tableScope.rows.slice(0, 100).map(row => {
                            const cell = Array.from(row.cells).find(cell => !this.excluded(cell));
                            const label = cell && Array.from(cell.querySelectorAll('a,[role=rowheader],strong'))
                                .find(node => !this.excluded(node) && this.safeText(node, 80).trim());
                            return { ref: this.access.reference(row), label: compact(this.safeText(label || cell || row, 80), 80) };
                        }),
                        membersTruncated: tableScope.rows.length > 100,
                        complete: offset === 0 && !scanLimited && end >= textLength,
                    },
                }
                : {}),
            nodes,
            ...(numericRecords.length
                ? {
                    numericColumns: summarizeCollectionNumbers(numericRecords).map(column => ({
                        ...column,
                        rankHint: collectionRankHint(scopeRef, column),
                    })),
                    numericScope: {
                        records: numericRecords.length,
                        complete: !scanLimited,
                        notice: "At most 32 explicitly labelled/unit-bearing numeric columns with 3 lowest/highest excerpts each. Same DOM column and literal unit only; no unit conversion. Check compared/records coverage and tied counts. Ranking covers this loaded collection, not unseen result pages.",
                    },
                }
                : {}),
            truncated: end < textLength || scanLimited,
            scanLimited,
            nextOffset: end < textLength ? end : undefined,
            truncationReasons: scanLimited
                ? ["scanLimit"]
                : end < textLength
                    ? ["characters"]
                    : [],
            continuations: [],
        }, limit, this.countTokens, signal);
        // Token fitting may add a text chunk as continuation; only the real root
        // is a readable DOM scope. Evidence-only text refs never resolve to elements.
        output.continuations = output.continuations.map((item) => ({
            ...item,
            ref: scopeRef,
        }));
        // Token fitting can truncate records after the structural read completed.
        // Keep table-level completeness in sync with the actual returned rows.
        if (tableScope && output.truncated && output.table)
            output.table.complete = false;
        // Same contract as page_snapshot's subtree coverage: this read scope, not
        // the whole document, was returned in full from offset 0 without clipping.
        return {
            ...output,
            coverage: {
                kind: "read-scope",
                complete: offset === 0 && !output.truncated && !output.scanLimited &&
                    !output.continuations.length,
            },
        };
    }
    /** One node per selector match in document order. Offsets count members, so a
     * continuation never splits a record the way a character offset would. */
    async readMembers(args, signal) {
        const { documents, documentId } = this.documents();
        const memberRefs = args.memberRefs;
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        const nodes = [];
        let characters = 0, next = offset;
        for (; next < memberRefs.length && characters < 24000; next++) {
            const element = this.access.element(memberRefs[next]);
            if (this.excluded(element) || element.matches(EDITABLE))
                continue;
            const name = compact(this.safeText(element, 4000), 4000);
            if (!name)
                continue;
            characters += name.length;
            nodes.push({ ref: memberRefs[next], role: "listitem", name, depth: 0, order: next });
        }
        const output = await fitObservationTokens({
            documentId,
            scopeRef: this.access.reference(this.access.element(args.ref)),
            readTool: "page_read",
            offset,
            title: compact(documents[0].title, 200),
            scrollState: agentScrollState(documents[0], element => this.excluded(element)),
            scopeContext: { contentKind: "collection" },
            nodes,
            truncated: next < memberRefs.length,
            scanLimited: false,
            nextOffset: next < memberRefs.length ? next : undefined,
            truncationReasons: next < memberRefs.length ? ["characters"] : [],
            continuations: [],
        }, 
        // tokenBudget sizes prose reads. A list is only useful whole.
        12000, this.countTokens, signal);
        return {
            ...output,
            coverage: {
                kind: "read-scope",
                complete: offset === 0 && !output.truncated,
            },
        };
    }
    /** Deterministic ranking over a user/model-selected numeric column. */
    async rank(args, signal) {
        const { documents, documentId } = this.documents();
        const root = this.access.element(args.ref);
        if (this.excluded(root) || !this.collectionItems(root))
            throw Error("AGENT_COLLECTION_REQUIRED");
        const budget = { visited: 0, limited: false };
        const records = [];
        const availableColumns = new Map();
        let count = 0;
        let length = 0;
        for (const element of Array.from(root.children)) {
            if (this.excluded(element))
                continue;
            const text = compact(extractFilteredText(element, (node) => this.excluded(node), budget), 120000);
            if (!text)
                continue;
            count++;
            length += text.length;
            const fields = collectionNumericFields(element, (node) => this.excluded(node), (node) => this.safeText(node, 80));
            for (const field of fields) {
                const key = JSON.stringify([field.path, field.prefix, field.suffix]);
                const column = availableColumns.get(key) || {
                    fieldPath: field.path,
                    prefix: field.prefix,
                    suffix: field.suffix,
                    compared: 0,
                };
                column.compared++;
                availableColumns.set(key, column);
            }
            const field = fields.find((field) => field.path === args.fieldPath &&
                field.prefix === String(args.prefix || "") &&
                field.suffix === String(args.suffix || ""));
            if (field)
                records.push({
                    element,
                    text,
                    value: field.value,
                    raw: field.raw,
                    sourceOrder: count,
                });
            if (budget.limited || length >= 120000) {
                budget.limited = true;
                break;
            }
        }
        if (!records.length) {
            const scopeRef = this.access.reference(root);
            return {
                error: "AGENT_NUMERIC_COLUMN_NOT_FOUND",
                documentId,
                scopeRef,
                numericColumns: [...availableColumns.values()].slice(0, 32).map(column => ({
                    ...column,
                    records: count,
                    rankHint: collectionRankHint(scopeRef, column),
                })),
                scanLimited: budget.limited,
                instruction: "No ranking was produced and no page action was executed. Copy the desired observed column's rankHint.arguments exactly, then set direction and limit. Do not guess fieldPath. Ranking compares the loaded collection; it does not click a sorting control or navigate.",
            };
        }
        const direction = args.direction === "desc" ? -1 : 1;
        records.sort((a, b) => direction * (a.value - b.value) || a.sourceOrder - b.sourceOrder);
        const limit = Math.max(1, Math.min(10, Number(args.limit) || 3));
        const nodes = records.slice(0, limit).map((record, index) => ({
            ref: this.access.reference(record.element),
            role: "listitem",
            depth: 0,
            name: compact(record.text, 1600),
            recordRank: index + 1,
            value: record.value,
            raw: record.raw,
            sourceOrder: record.sourceOrder,
            textTruncated: record.text.length > 1600,
        }));
        return fitObservationTokens({
            documentId,
            title: compact(documents[0].title, 200),
            scopeRef: this.access.reference(root),
            readTool: "page_rank",
            scopeContext: { contentKind: "collection" },
            ranking: {
                fieldPath: args.fieldPath,
                prefix: args.prefix || "",
                suffix: args.suffix || "",
                direction: args.direction || "asc",
                compared: records.length,
                records: count,
                complete: !budget.limited && records.length === count,
                scope: "loaded-collection",
                tieRule: "equal values retain source order",
            },
            nodes,
            truncated: false,
            scanLimited: budget.limited,
            truncationReasons: [],
            continuations: [],
        }, Math.min(12000, Math.max(1500, Number(args.tokenBudget) || 3000)), this.countTokens, signal);
    }
    async snapshot(args, signal) {
        const { documents, documentId } = this.documents();
        const scopeRoot = args.ref ? this.access.element(args.ref) : documents[0].body || documents[0].documentElement;
        if (this.excluded(scopeRoot))
            throw Error("AGENT_SNAPSHOT_SCOPE_NOT_FOUND");
        let roots = [scopeRoot];
        if (args.selector) {
            // Apply the same public projection and ordered suffixes as page_find.
            // A missing indexed target must not expand the read to its whole parent.
            const matches = resolveAgentSelector(scopeRoot, String(args.selector), node => this.excluded(node));
            if (matches.limited)
                throw Error("AGENT_READ_SCOPE_SCAN_LIMIT");
            roots = Array.from(matches.elements);
        }
        if (!roots.length)
            throw Error("AGENT_SNAPSHOT_SCOPE_NOT_FOUND");
        const selected = new Set(roots);
        roots = roots.filter((root) => {
            for (let p = root.parentElement; p; p = p.parentElement)
                if (selected.has(p))
                    return false;
            return true;
        });
        const depth = Math.min(20, Math.max(0, Math.floor(Number(args.depth ?? 6))));
        const maxChars = Math.min(48000, Math.max(1000, Math.floor(Number(args.maxChars) || (Number(args.tokenBudget) || 3000) * 4)));
        const offset = Math.max(0, Math.min(12000, Math.floor(Number(args.offset) || 0)));
        const scopeRef = roots.length === 1 ? this.access.reference(roots[0]) : "selected-regions";
        const version = {
            snapshotId: `snapshot-${++this.versionSequence}`,
            documentId,
            scopeKey: JSON.stringify([
                documentId,
                roots.map((root) => this.access.reference(root)),
                depth,
                offset,
            ]),
            scopeRef,
            title: compact(documents[0].title, 200),
            nodes: [],
            truncated: false,
            truncationReasons: [],
            continuations: [],
            scanLimited: false,
            offset,
        };
        const readContext = roots.length === 1 ? this.readScopeContext(roots[0]) : undefined;
        const scopeContext = readContext ? {
            tag: readContext.tag, scopeKind: readContext.scopeKind,
            contentKind: this.readContentKind(roots[0], this.safeText(roots[0], 120000)),
            isDocumentScope: readContext.isDocumentScope,
            parentRef: readContext.parentRef,
            documentRef: readContext.documentRef,
            recordRef: readContext.recordRef,
            collectionRef: readContext.collectionRef,
        } : undefined;
        const snapshotItems = roots.length === 1 ? this.collectionItems(roots[0]) : undefined;
        const snapshotLoading = snapshotItems ? this.collectionLoadingState(snapshotItems) : undefined;
        const full = () => ({
            ...(snapshotLoading || {}),
            // Include shared metadata before fitting the payload, so maxChars and
            // tokenBudget also cover the continuation contract.
            observation: observationDescriptor("page_snapshot", args, roots.length === 1 ? scopeRef : undefined),
            mode: "full",
            ...version,
            ...(scopeContext ? { scopeContext: maxChars < 2400
                    ? { scopeKind: scopeContext.scopeKind, contentKind: scopeContext.contentKind }
                    : scopeContext } : {}),
            ...(scopeAncestors.length ? { scopeAncestors } : {}),
            coverage: {
                kind: "subtree",
                domain: "loaded-dom",
                selection: "subtree",
                offsetUnit: "node",
                complete: offset === 0 && !version.truncated && !version.scanLimited,
                depth,
                offset,
            },
            scopeKey: undefined,
        });
        const scopeAncestors = [];
        const visitedAncestors = new Map();
        const continuation = (ref, reason) => {
            version.truncated = true;
            if (!version.truncationReasons.includes(reason))
                version.truncationReasons.push(reason);
            if (version.continuations.length < 3 &&
                !version.continuations.some((item) => item.ref === ref))
                version.continuations.push({ ref, reason });
        };
        let ordinal = 0;
        version.scanLimited = this.walk(roots, (element, level, _parentRef, node) => {
            // Region selection belongs to overview/find/retrieve, not this reader.
            // Keep navigation, footer and repeated siblings in their actual order;
            // only explicit depth/size/token limits may truncate a selected scope.
            if (node &&
                level >= depth &&
                this.children(element).some((child) => !this.excluded(child))) {
                node.expandable = true;
                continuation(this.access.reference(element), "depth");
            }
            if (node) {
                node.order = ordinal++;
                visitedAncestors.set(node.ref, node);
                if (node.order < offset || version.nextOffset !== undefined)
                    return level < depth;
                if (version.nodes.length === 0 && offset > 0 && maxChars >= 2400) {
                    let parent = node.parentRef;
                    while (parent && scopeAncestors.length < 8) {
                        const ancestor = visitedAncestors.get(parent);
                        if (!ancestor)
                            break;
                        scopeAncestors.unshift({
                            ref: ancestor.ref, parentRef: ancestor.parentRef,
                            role: ancestor.role, name: ancestor.name.slice(0, 100), depth: ancestor.depth,
                        });
                        parent = ancestor.parentRef;
                    }
                }
                version.nodes.push(node);
                // 预留增量/重同步元数据与继续展开引用空间，预算覆盖整个返回 JSON。
                if (JSON.stringify(full()).length > maxChars - 250) {
                    version.nodes.pop();
                    version.nextOffset = node.order;
                    continuation(this.access.reference(element), "maxChars");
                    return level < depth;
                }
            }
            return !node || level < depth;
        }, "structure");
        if (version.scanLimited)
            continuation(scopeRef, "scanLimit");
        const tokenBudget = Math.min(12000, Math.max(1500, Math.floor(Number(args.tokenBudget) || 3000)));
        const budgeted = await fitObservationTokens(full(), tokenBudget, this.countTokens, signal);
        // Store the budgeted scope as the baseline; incomplete observations never generate removals.
        version.nodes = budgeted.nodes;
        version.truncated = budgeted.truncated;
        version.truncationReasons = budgeted.truncationReasons;
        version.continuations = budgeted.continuations;
        version.nextOffset = budgeted.nextOffset;
        const tokenUsage = budgeted.tokenUsage;
        const base = typeof args.since === "string"
            ? this.versions.get(args.since)
            : undefined;
        this.versions.set(version.snapshotId, version);
        while (this.versions.size > 8)
            this.versions.delete(this.versions.keys().next().value);
        let response = { ...full(), tokenUsage };
        if (args.since) {
            const compatible = base &&
                base.scopeKey === version.scopeKey &&
                !base.truncated &&
                !version.truncated;
            if (compatible) {
                const before = new Map(base.nodes.map((node) => [node.ref, node]));
                const after = new Map(version.nodes.map((node) => [node.ref, node]));
                const added = version.nodes.filter((node) => !before.has(node.ref));
                const updated = version.nodes.filter((node) => before.has(node.ref) &&
                    JSON.stringify(before.get(node.ref)) !== JSON.stringify(node));
                const removed = base.nodes
                    .filter((node) => !after.has(node.ref))
                    .map((node) => node.ref);
                const delta = {
                    observation: full().observation,
                    coverage: full().coverage,
                    mode: "delta",
                    snapshotId: version.snapshotId,
                    baseSnapshotId: base.snapshotId,
                    documentId,
                    scopeRef,
                    title: version.title,
                    changed: !!(added.length ||
                        updated.length ||
                        removed.length ||
                        base.title !== version.title),
                    added,
                    updated,
                    removed,
                    truncated: false,
                    fullTokenUsage: tokenUsage,
                };
                // A delta has a different envelope from a full view: count its own payload.
                if (JSON.stringify(delta).length <= maxChars && this.countTokens) {
                    try {
                        const measured = await this.countTokens([JSON.stringify(delta)], signal);
                        const usage = measured.exact && measured.counts
                            ? {
                                limit: tokenBudget,
                                exact: true,
                                modelId: measured.modelId,
                                count: measured.counts[0],
                                countScope: "payloadWithoutUsage",
                            }
                            : {
                                limit: tokenBudget,
                                exact: false,
                                reason: measured.reason || "TOKENIZER_UNAVAILABLE",
                            };
                        const output = { ...delta, tokenUsage: usage };
                        if (!measured.exact && JSON.stringify(output).length <= maxChars)
                            return output;
                        const verified = await this.countTokens([JSON.stringify(output)], signal);
                        if (JSON.stringify(output).length <= maxChars &&
                            verified.exact &&
                            verified.modelId === measured.modelId &&
                            verified.counts &&
                            verified.counts[0] <= tokenBudget)
                            return output;
                    }
                    catch {
                        if (signal?.aborted)
                            throw Error("AGENT_CANCELLED");
                    }
                }
                else if (!this.countTokens) {
                    const output = {
                        ...delta,
                        tokenUsage: {
                            limit: tokenBudget,
                            exact: false,
                            reason: "TOKENIZER_UNAVAILABLE",
                        },
                    };
                    if (JSON.stringify(output).length <= maxChars)
                        return output;
                }
                response = {
                    ...full(),
                    tokenUsage,
                    resync: true,
                    resyncReason: "deltaBudget",
                };
            }
            else
                response = {
                    ...full(),
                    tokenUsage,
                    resync: true,
                    resyncReason: !base
                        ? "baselineExpired"
                        : base.scopeKey !== version.scopeKey
                            ? "scopeChanged"
                            : "incompleteBaseline",
                };
        }
        if (response.resync) {
            // Resync metadata is part of the payload and must be included in the exact count.
            delete response.tokenUsage;
            response = await fitObservationTokens(response, tokenBudget, this.countTokens, signal);
            version.nodes = response.nodes;
            version.truncated = Boolean(response.truncated);
            version.truncationReasons = response.truncationReasons;
            version.continuations =
                response.continuations;
            version.nextOffset = response.nextOffset;
        }
        // Enforce the final envelope too: optional metadata must not evade maxChars.
        if (JSON.stringify(response).length > maxChars) {
            delete response.tokenUsage;
            const nodes = response.nodes;
            response.truncated = true;
            if (response.coverage)
                response.coverage = { ...response.coverage, complete: false };
            response.truncationReasons = [
                ...new Set([...response.truncationReasons, "maxChars"]),
            ];
            while (JSON.stringify(response).length > maxChars - 350 && nodes.length) {
                const removed = nodes.pop();
                response.nextOffset = removed.order;
                response.continuations = [{ ref: removed.ref, reason: "maxChars" }];
            }
            response = await fitObservationTokens(response, tokenBudget, this.countTokens, signal);
            if (JSON.stringify(response).length > maxChars)
                throw Error("AGENT_OBSERVATION_BUDGET_TOO_SMALL");
            version.nodes = response.nodes;
            version.truncated = true;
            version.truncationReasons = response.truncationReasons;
            version.continuations =
                response.continuations;
            version.nextOffset = response.nextOffset;
        }
        return response;
    }
}
