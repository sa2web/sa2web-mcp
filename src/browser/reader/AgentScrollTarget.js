// Synced from redom AgentScrollTarget.ts by scripts/sync-page-reader.mjs.
/** Locate scroll ownership in the filtered Web mirror. Sending the document
 * root for every scroll leaves applications with an inner scrollport unchanged.
 * A scoped scroll prefers that region's own/ancestor scrollport; an unscoped
 * page scroll may choose the largest visible scrollport in the document.
 */
export function agentScrollTarget(doc, scope, x, y, excluded) {
    const root = doc.scrollingElement || doc.documentElement;
    const win = doc.defaultView;
    const scrollable = (element) => {
        if (excluded(element))
            return false;
        const style = win.getComputedStyle(element);
        return !!((x && element.scrollWidth > element.clientWidth + 1 &&
            (element === root || /auto|scroll/.test(style.overflowX))) ||
            (y && element.scrollHeight > element.clientHeight + 1 &&
                (element === root || /auto|scroll/.test(style.overflowY))));
    };
    for (let node = scope; node; node = node.parentElement || undefined)
        if (scrollable(node))
            return node;
    if (!scope && scrollable(root))
        return root;
    const visibleArea = (element) => {
        const rect = element.getBoundingClientRect();
        return Math.max(0, Math.min(rect.right, win.innerWidth) - Math.max(0, rect.left)) *
            Math.max(0, Math.min(rect.bottom, win.innerHeight) - Math.max(0, rect.top));
    };
    let chosen = scope || root;
    let largestArea = 0;
    // Bounded layout work, local to the requested scope. No hidden content is read.
    const searchRoot = scope || doc.body || doc.documentElement;
    for (const element of [searchRoot, ...Array.from(searchRoot.querySelectorAll("*")).slice(0, 6000)]) {
        if (!scrollable(element))
            continue;
        const area = visibleArea(element);
        if (area > largestArea) {
            chosen = element;
            largestArea = area;
        }
    }
    return chosen;
}
/** Compact layout facts from the filtered mirror, not a claim that more
 * records exist. This helps distinguish an unloaded target from a missing one.
 */
export function agentScrollState(doc, excluded) {
    const target = agentScrollTarget(doc, undefined, 0, 1, excluded);
    return {
        top: Math.round(target.scrollTop),
        viewportHeight: target.clientHeight,
        contentHeight: target.scrollHeight,
        canScrollUp: target.scrollTop > 1,
        canScrollDown: target.scrollTop + target.clientHeight < target.scrollHeight - 1,
    };
}
