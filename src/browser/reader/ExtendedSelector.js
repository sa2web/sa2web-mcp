// Synced from redom ExtendedSelector.ts by scripts/sync-page-reader.mjs.
export function parseExtendedSelector(value) {
    let query = value.trim();
    const operations = [];
    // Strip only trailing extensions. Native :nth-child(), attribute values
    // and XPath predicates belong to the browser's selector engine.
    while (query) {
        const nth = query.match(/:nth\(\s*(\d+)\s*\)$/);
        if (nth) {
            const position = Number(nth[1]);
            operations.push({ kind: 'nth', position: Number.isSafeInteger(position) ? position : 0 });
            query = query.slice(0, -nth[0].length).trimEnd();
            continue;
        }
        const parent = query.match(/:p(\d+)?$/);
        if (!parent)
            break;
        const level = Number(parent[1] ?? 1);
        if (!Number.isSafeInteger(level))
            throw Error('AGENT_INVALID_SELECTOR');
        operations.push({ kind: 'parent', level });
        query = query.slice(0, -parent[0].length).trimEnd();
    }
    const xpath = query.startsWith('xpath:');
    return { selector: xpath ? query.slice(6) : query, xpath, operations: operations.reverse() };
}
/** Include the scope when it matches, but never count XPath hits outside it. */
function queryNodes(root, parsed) {
    const scope = root.nodeType === Node.ELEMENT_NODE ? root : undefined;
    if (!parsed.xpath) {
        const matches = Array.from(root.querySelectorAll(parsed.selector));
        if (scope?.matches(parsed.selector))
            matches.unshift(scope);
        return matches;
    }
    const doc = scope ? scope.ownerDocument : root;
    const result = doc.evaluate(parsed.selector, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    const nodes = [];
    for (let i = 0; i < result.snapshotLength; i++) {
        const node = result.snapshotItem(i);
        if (!node)
            continue;
        const owner = node.nodeType === Node.ATTRIBUTE_NODE ? node.ownerElement : node;
        if (!scope || scope.contains(owner))
            nodes.push(node);
    }
    return nodes;
}
export function resolveSelectorNodes(root, parsed) {
    return applySelectorOperations(root, queryNodes(root, parsed), parsed.operations);
}
/** Positions are one-based across the whole list, including across parents.
 * Preserve duplicates: two siblings may both map to the same parent before :nth().
 */
export function applySelectorOperations(root, nodes, operations) {
    for (const operation of operations) {
        if (!nodes.length)
            break;
        if (operation.kind === 'nth') {
            const selected = nodes[operation.position - 1];
            nodes = selected ? [selected] : [];
            continue;
        }
        for (let i = 0; i < operation.level && nodes.length; i++) {
            nodes = nodes.flatMap(node => node !== root && node.parentNode ? [node.parentNode] : []);
        }
    }
    return nodes;
}
// Cache syntax only. A navigation or a live DOM update can reorder the matches.
const parsedSelectors = new Map();
const maxCachedSelectors = 256;
export function findElements(doc, selector) {
    if (!doc || doc.nodeType !== Node.DOCUMENT_NODE)
        throw Error('please pass a document object.');
    let parsed = parsedSelectors.get(selector);
    if (!parsed) {
        parsed = parseExtendedSelector(selector);
        if (parsedSelectors.size >= maxCachedSelectors)
            parsedSelectors.clear();
        parsedSelectors.set(selector, parsed);
    }
    return resolveSelectorNodes(doc, parsed);
}
export function findElement(doc, selector) {
    return findElements(doc, selector)[0] ?? null;
}
