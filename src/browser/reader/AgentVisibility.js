// Synced from redom AgentVisibility.ts by scripts/sync-page-reader.mjs.
/** Readability in Web's filtered DOM is different from pointer visibility.
 * Off-screen content in a scrollable area remains readable; private, hidden and
 * irretrievably clipped content does not. This function never scrolls the page.
 */
export function agentContentIsHidden(element) {
    const layoutElement = element.matches("option,optgroup")
        ? element.closest("select") || element
        : element;
    let reachable;
    const reachableBounds = () => {
        if (!reachable) {
            const rect = layoutElement.getBoundingClientRect();
            reachable = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }
        return reachable;
    };
    let current = element;
    while (current) {
        if (current.matches('[hidden],[aria-hidden="true"],[data-sa-private],[data-private="true"]'))
            return true;
        const style = current.ownerDocument.defaultView?.getComputedStyle(current);
        if (style?.display === "none" || style?.visibility === "hidden" ||
            style?.opacity === "0" || style?.filter?.includes("blur("))
            return true;
        const clipsX = style && ["hidden", "clip"].includes(style.overflowX);
        const clipsY = style && ["hidden", "clip"].includes(style.overflowY);
        const isDocumentRoot = current === element.ownerDocument.body ||
            current === element.ownerDocument.documentElement;
        if ((clipsX || clipsY) && !isDocumentRoot) {
            const clip = current.getBoundingClientRect();
            const bounds = reachableBounds();
            if ((clipsX && (clip.width <= 0 || bounds.right <= clip.left || bounds.left >= clip.right)) ||
                (clipsY && (clip.height <= 0 || bounds.bottom <= clip.top || bounds.top >= clip.bottom)))
                return true;
        }
        // Once an inner scrollport can reveal the content, outer clipping must be
        // compared with that scrollport, not with the child's current off-screen box.
        // A zero-sized/hidden ancestor is still rejected by the checks above.
        const scrollsX = style && ["auto", "scroll", "overlay"].includes(style.overflowX) &&
            current.scrollWidth > current.clientWidth;
        const scrollsY = style && ["auto", "scroll", "overlay"].includes(style.overflowY) &&
            current.scrollHeight > current.clientHeight;
        if (scrollsX || scrollsY) {
            const viewport = current.getBoundingClientRect();
            if ((scrollsX && current.clientWidth <= 0) || (scrollsY && current.clientHeight <= 0))
                return true;
            const bounds = reachableBounds();
            if (scrollsX) {
                bounds.left = viewport.left;
                bounds.right = viewport.right;
            }
            if (scrollsY) {
                bounds.top = viewport.top;
                bounds.bottom = viewport.bottom;
            }
        }
        const root = current.getRootNode();
        current = current.parentElement || (root.host ?? null);
    }
    return false;
}
