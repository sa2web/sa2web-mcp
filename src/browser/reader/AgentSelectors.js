// Synced from redom AgentSelectors.ts by scripts/sync-page-reader.mjs.
import { parseExtendedSelector, resolveSelectorNodes } from "./ExtendedSelector.js";
import { DEFAULT_AGENT_SELECTOR_ATTRIBUTES, normalizeAgentSelectorAttributes } from "./AgentSelectorAttributes.js";
let selectorAttributes = new Set(DEFAULT_AGENT_SELECTOR_ATTRIBUTES);
/** Replace, rather than accumulate, additions on every server config packet.
 * Invalid/absent configuration falls back to defaults, including on reconnect.
 * Both predicate validation and DOM projection must use this same policy. */
export function configureAgentSelectorAttributes(value) {
    let additions = [];
    try {
        additions = normalizeAgentSelectorAttributes(value);
    }
    catch { /* A malformed config must not retain the previous site's additions. */ }
    selectorAttributes = new Set([...DEFAULT_AGENT_SELECTOR_ATTRIBUTES, ...additions]);
    return additions;
}
/** The outline writes targets as `[ref=e12]`, which reads like a CSS attribute
 * selector. A selector that is exactly that notation names the outline ref.
 */
export function outlineRefNotation(value) {
    const match = value.trim().match(/^\[\s*ref\s*=\s*(?:"([^"\]]+)"|'([^'\]]+)'|([^\s"'\]]+))\s*\]$/);
    return match ? match[1] ?? match[2] ?? match[3] : undefined;
}
/** Whether a selector is malformed CSS/XPath, checked without evaluating it on the page. */
export function agentSelectorMalformed(value, doc) {
    try {
        const parsed = parseAgentSelector(value);
        if (parsed.xpath)
            doc.createExpression(parsed.selector, null);
        else
            doc.createDocumentFragment().querySelector(parsed.selector);
        return false;
    }
    catch (error) {
        return /AGENT_INVALID_SELECTOR|SyntaxError|valid/i.test(String(error?.message ?? error)) &&
            !/AGENT_SELECTOR_ATTRIBUTE_NOT_PUBLIC/.test(String(error?.message));
    }
}
/** Same syntax as Engine NodeUtils: CSS or xpath:..., then :nth(N) and/or :pN.
 * Querying is still local to Web's filtered DOM, never Engine page content.
 */
export function parseAgentSelector(value) {
    if (!value.trim() || value.length > 300)
        throw Error("AGENT_INVALID_SELECTOR");
    const parsed = parseExtendedSelector(value);
    const { selector, xpath, operations } = parsed;
    let parentLevels = 0;
    for (const operation of operations) {
        if (operation.kind === "parent")
            parentLevels += operation.level;
    }
    if (parentLevels > 32 || !selector.trim())
        throw Error("AGENT_INVALID_SELECTOR");
    const attributes = xpath
        ? selector.matchAll(/@([\w:-]+)/g)
        : selector.matchAll(/\[\s*([^\s~|^$*!=\]]+)/g);
    for (const match of attributes)
        if (!selectorAttributes.has(match[1].toLowerCase()))
            throw Error("AGENT_SELECTOR_ATTRIBUTE_NOT_PUBLIC");
    return parsed;
}
/** Match against a disposable public projection. XPath text predicates and CSS
 * predicates must not inspect hidden/private text or editable values, even if
 * the eventual result happens to be an otherwise visible ancestor.
 */
export function projectAgentSelectorDocument(root, excluded) {
    const document = root.ownerDocument.implementation.createHTMLDocument("");
    const liveToClone = new Map();
    const cloneToLive = new Map();
    let visited = 0;
    let limited = false;
    const copy = (live, existing) => {
        if (excluded(live))
            return;
        if (++visited > 6000) {
            limited = true;
            return;
        }
        const clone = existing || document.createElement(live.tagName.toLowerCase());
        liveToClone.set(live, clone);
        cloneToLive.set(clone, live);
        for (const attribute of Array.from(live.attributes))
            if (selectorAttributes.has(attribute.name.toLowerCase()))
                clone.setAttribute(attribute.name, attribute.value);
        // Existing editor content is not selector input. Its public root remains
        // addressable so callers can find and fill it without reading its value.
        if (!live.matches('input,textarea,select,[contenteditable]:not([contenteditable=false])'))
            for (const child of Array.from(live.childNodes)) {
                if (child.nodeType === 3)
                    clone.append(document.createTextNode(child.nodeValue || ""));
                else if (child.nodeType === 1) {
                    const nested = copy(child);
                    if (nested)
                        clone.append(nested);
                }
            }
        return clone;
    };
    if (root.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
        // XPath cannot use a ShadowRoot as its context. Give this tree its own
        // document so absolute paths cannot select nodes outside the host.
        for (const child of Array.from(root.children)) {
            const clone = copy(child);
            if (clone)
                document.body.append(clone);
        }
    }
    else {
        copy(root.ownerDocument.body || root.ownerDocument.documentElement, document.body);
    }
    return { document, liveToClone, cloneToLive, limited };
}
export function resolveAgentSelector(root, value, excluded, projection = projectAgentSelectorDocument(root, excluded)) {
    const parsed = parseAgentSelector(value);
    const scope = projection.liveToClone.get(root);
    const elements = new Set();
    if (!scope)
        return { elements, limited: projection.limited };
    let matches;
    try {
        matches = resolveSelectorNodes(scope, parsed);
    }
    catch {
        throw Error("AGENT_INVALID_SELECTOR");
    }
    for (const match of matches) {
        const element = match?.nodeType === 1 ? match
            : match?.nodeType === 2 ? match.ownerElement : match?.parentElement;
        if (!element || !(element === scope || scope.contains(element)))
            continue;
        const live = projection.cloneToLive.get(element);
        if (live && !excluded(live))
            elements.add(live);
    }
    return { elements, limited: projection.limited };
}
/** Use one grammar for extraction, validation, binding and model masking.
 * Quoted contents may contain braces and CSS/XPath quotes without terminating
 * the marker. A fresh regex prevents state leaking between callers.
 */
function taskLocatorPattern() {
    return /\{\{\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|“(?:\\.|[^”\\])*”|‘(?:\\.|[^’\\])*’)\s*\}\}/g;
}
/** Both quote styles use JSON escapes; single-quoted strings additionally
 * allow escaped apostrophes. Never evaluate a locator as JavaScript.
 */
function decodeTaskLocator(encoded) {
    // IMEs often replace the marker's surrounding quotes. Normalize only that
    // delimiter; preserve every character inside the CSS/XPath expression.
    if (encoded.startsWith('“') || encoded.startsWith('‘')) {
        const content = encoded.slice(1, -1);
        return JSON.parse(`"${content.replace(/\\.|"/g, part => part === '"' ? '\\"' : part)}"`);
    }
    if (encoded.startsWith('"'))
        return JSON.parse(encoded);
    const jsonContent = encoded.slice(1, -1).replace(/\\.|"/g, part => part === "\\'" ? "'" : part === '"' ? '\\"' : part);
    return JSON.parse(`"${jsonContent}"`);
}
/** Explicit markers: {{"selector"}} or {{'selector'}}. Plain prose, URLs,
 * classes and model-invented selectors are never treated as locators. */
export function explicitTaskSelectors(task) {
    const selectors = new Set();
    for (const match of task.matchAll(taskLocatorPattern())) {
        try {
            const value = decodeTaskLocator(match[1]);
            if (typeof value !== "string")
                continue;
            parseAgentSelector(value);
            selectors.add(value.trim());
        }
        catch { /* Invalid or non-public locators are not executed. */ }
    }
    return [...selectors];
}
/** Reject a malformed reserved marker instead of leaking its raw selector to
 * the model as ordinary prose. */
export function validateTaskLocatorSyntax(task) {
    const marker = taskLocatorPattern();
    for (const match of task.matchAll(marker)) {
        let selector;
        try {
            selector = decodeTaskLocator(match[1]);
        }
        catch {
            throw Error("AGENT_INVALID_LOCATOR_SYNTAX");
        }
        parseAgentSelector(selector);
    }
    const remaining = task.replace(marker, "");
    // Old saved tasks must not silently lose their target/scope constraints.
    // Reject the former quoted marker without treating it as a supported alias.
    const legacyMarker = /\[\[\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*\]\]/;
    if (remaining.includes("{{") || remaining.includes("}}") || legacyMarker.test(remaining))
        throw Error("AGENT_INVALID_LOCATOR_SYNTAX");
}
/** Keep the user's natural-language purpose beside each task-local locator ID.
 * The selector itself remains private to the Web resolver; nearby prose is
 * what makes an ID such as `locator-2` meaningful to a model. */
export function taskLocatorBindings(task) {
    const selectors = explicitTaskSelectors(task);
    const markers = [...task.matchAll(taskLocatorPattern())];
    const bindings = new Map();
    const separators = /[，,。；;\n]/g;
    for (const [markerIndex, marker] of markers.entries()) {
        let selector;
        try {
            selector = decodeTaskLocator(marker[1]);
        }
        catch {
            continue;
        }
        if (typeof selector !== "string")
            continue;
        const normalizedSelector = selector.trim();
        const locatorId = selectors.indexOf(normalizedSelector) + 1;
        if (!locatorId || bindings.has(normalizedSelector))
            continue;
        const markerStart = marker.index ?? 0;
        const previous = markers[markerIndex - 1];
        const precedingStart = previous
            ? (previous.index ?? 0) + previous[0].length
            : 0;
        const preceding = task.slice(precedingStart, markerStart);
        const precedingSeparators = [...preceding.matchAll(separators)];
        const clauseStart = precedingSeparators.at(-1)?.index;
        const purpose = preceding.slice(clauseStart === undefined ? 0 : clauseStart + 1)
            .replace(/\s+/g, " ")
            .trim();
        bindings.set(normalizedSelector, {
            locatorId,
            purpose: purpose.slice(-160) || `Locator ${locatorId}`,
        });
    }
    return selectors.map((selector, index) => bindings.get(selector) || { locatorId: index + 1, purpose: `Locator ${index + 1}` });
}
export function agentLocatorMarker(selector) {
    return `{{${JSON.stringify(selector)}}}`;
}
/** Planner uses stable task-local identifiers; the real locator stays local. */
export function plannerLocatorTask(task) {
    const selectors = explicitTaskSelectors(task);
    const text = task.replace(taskLocatorPattern(), (marker, encoded) => {
        try {
            const index = selectors.indexOf(decodeTaskLocator(encoded).trim());
            return index < 0 ? marker : `[locator-${index + 1}]`;
        }
        catch {
            return marker;
        }
    });
    return { text, selectors };
}
export function restorePlannerLocators(text, selectors) {
    return text.replace(/\[locator-(\d+)\]/g, (marker, index) => {
        const selector = selectors[Number(index) - 1];
        // Model output is JSON text, so insert the JSON-escaped marker contents.
        return selector === undefined ? marker : JSON.stringify(agentLocatorMarker(selector)).slice(1, -1);
    });
}
/** Model-facing task text carries current refs, never an executable selector. */
export function renderTaskLocators(task, activeSelector, refs = [], resolved = false, taskSelectors = explicitTaskSelectors(task), stageResults = new Map()) {
    return task.replace(taskLocatorPattern(), (marker, encoded) => {
        try {
            const selector = decodeTaskLocator(encoded).trim();
            const index = taskSelectors.indexOf(selector) + 1;
            if (!index)
                return "[unrecognized locator]";
            const stageResult = stageResults.get(selector);
            if (stageResult) {
                if (!stageResult.resolved)
                    return `[locator ${index}: lookup unavailable]`;
                if (stageResult.collection)
                    return `[locator ${index}: choose its record from candidateRecords; reveal if unavailable, then use its fresh child target]`;
                // The contract defines what the task means, so a partial list of refs
                // must never read as the whole collection.
                const matched = stageResult.matched ?? 0;
                if (!stageResult.refs.length)
                    return matched ? `[locator ${index}: ${matched} matches]` : `[locator ${index}: no current match]`;
                const subset = matched > stageResult.refs.length
                    ? `first ${stageResult.refs.length} of ${matched} matches: ` : "";
                return `[locator ${index}: ${subset}${stageResult.refs.map(ref => `ref=${ref}`).join(", ")}]`;
            }
            if (selector !== activeSelector)
                return `[locator ${index}: resolve at its stage]`;
            if (!resolved)
                return `[locator ${index}: lookup unavailable]`;
            return refs.length
                ? `[locator ${index}: ${refs.map(ref => `ref=${ref}`).join(", ")}]`
                : `[locator ${index}: no current match]`;
        }
        catch {
            return marker;
        }
    });
}
export function explicitTaskSelector(task) {
    return explicitTaskSelectors(task)[0];
}
