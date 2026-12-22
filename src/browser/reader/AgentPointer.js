// Synced from redom AgentPointer.ts by scripts/sync-page-reader.mjs.
/** 解析真实可点击的本地镜像盒子；隐藏原生控件不能作为鼠标目标。 */
export function agentPointerTarget(element, excluded) {
    const candidates = [
        element,
        ...Array.from(element.querySelectorAll("*")).slice(0, 100),
    ];
    return candidates.find((candidate) => {
        if (excluded(candidate))
            return false;
        const rect = candidate.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    });
}
/** An inline link's union box may contain empty space between short lines.
 * Choose a real visible line box and verify local filtered-page hit testing.
 */
/** The page area a user sees: the viewport without its scrollbars. */
export function agentClientViewport(doc) {
    const view = doc.defaultView;
    const root = doc.documentElement;
    return {
        width: root?.clientWidth || view?.innerWidth || 0,
        height: root?.clientHeight || view?.innerHeight || 0,
    };
}
/** A click target is shown before it is clicked: off-screen (or under a scrollbar), or with its
 * center scrolled out of view, it needs scrolling into view first. */
export function agentNeedsScrollIntoView(element, excluded) {
    const rect = element.getBoundingClientRect();
    const { width, height } = agentClientViewport(element.ownerDocument);
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return x < 0 || y < 0 || x > width || y > height || !agentPointerPosition(element, excluded);
}
export function agentPointerPosition(element, excluded) {
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    if (!view)
        return undefined;
    const { width, height } = agentClientViewport(doc);
    const candidates = [element, ...Array.from(element.querySelectorAll("*")).slice(0, 100)];
    for (const target of candidates) {
        if (excluded(target))
            continue;
        for (const rect of Array.from(target.getClientRects())) {
            const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
            const right = Math.min(width, rect.right), bottom = Math.min(height, rect.bottom);
            if (right - left < 1 || bottom - top < 1)
                continue;
            const x = (left + right) / 2, y = (top + bottom) / 2;
            const root = target.getRootNode();
            const hit = typeof root.elementFromPoint === "function"
                ? root.elementFromPoint(x, y) : doc.elementFromPoint(x, y);
            if (hit && !excluded(hit) && (target === hit || target.contains(hit)))
                return { target, x, y };
        }
    }
    return undefined;
}
const CLICK_CONTROLS = [
    "a[href],button,input,textarea,select,summary,label,canvas,video,audio",
    "[contenteditable]:not([contenteditable=false])",
    "[role=button],[role=link],[role=tab],[role=menuitem]",
    "[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=option]",
    "[onclick],[tabindex]",
].join(",");
/** A direct native/accessible/custom control; layout wrappers are not controls. */
export function agentIsClickControl(element) {
    return element.matches(CLICK_CONTROLS) ||
        element.ownerDocument.defaultView?.getComputedStyle(element).cursor === "pointer";
}
/** Plain text/inline wrappers may be delegated JS click triggers without an
 * ARIA role, tabindex or pointer cursor. They are pointer targets, not editors.
 * Keep this narrow: never infer an action for a page region or a mixed form.
 */
export function agentIsTextClickTarget(element, excluded) {
    const inline = new Set(["SPAN", "STRONG", "EM", "B", "I", "SMALL", "BR"]);
    if (!inline.has(element.tagName) && !["DIV", "P"].includes(element.tagName))
        return false;
    let length = 0;
    let visited = 0;
    const inspect = (node, depth) => {
        if (excluded(node))
            return true;
        if (++visited > 16 || depth > 4 || node.children.length > 4)
            return false;
        for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === 3)
                length += (child.nodeValue || "").trim().length;
            else if (child.nodeType === 1) {
                const nested = child;
                if (!excluded(nested) && (!inline.has(nested.tagName) || !inspect(nested, depth + 1)))
                    return false;
            }
            if (length > 160)
                return false;
        }
        return true;
    };
    return inspect(element, 0) && length > 0;
}
/** The separate visible controls inside a region, outermost first in document order. */
export function agentClickCandidates(element, excluded) {
    const children = Array.from(element.querySelectorAll(CLICK_CONTROLS))
        .filter(node => !excluded(node) && agentIsClickControl(node) && !!agentPointerTarget(node, excluded));
    // Nested label/link wrappers represent one control, not separate candidates.
    return children.filter(node => !children.some(other => other !== node && other.contains(node)));
}
/** Resolve an unambiguous interaction, never the center of a layout container.
 * Custom controls remain usable through roles, focusability or pointer styling.
 */
export function agentClickTarget(element, excluded) {
    const interactive = (node) => !excluded(node) && agentIsClickControl(node);
    const ancestors = [];
    for (let current = element; current; current = current.parentElement) {
        if (excluded(current))
            return undefined;
        if (current.matches(CLICK_CONTROLS))
            return current;
        ancestors.push(current);
        if (current === element.ownerDocument.body)
            break;
    }
    // Prefer a native/ARIA control over cursor styling inherited by its text span.
    const custom = ancestors.find(node => interactive(node));
    if (custom)
        return custom;
    const outermost = agentClickCandidates(element, excluded);
    if (outermost.length === 1)
        return outermost[0];
    return !outermost.length && agentIsTextClickTarget(element, excluded)
        ? element
        : undefined;
}
/** A control may display a primary label plus an inline annotation. Accept an
 * entire observed inline label belonging to that same control, never a substring
 * or a descendant with its own independent interaction.
 */
export function agentClickNameMatches(element, expected, observedName, excluded, contentNames, textOf, isCard) {
    // CJK controls often space characters for visual alignment. Ignore that
    // formatting, but preserve word boundaries in other scripts ("Log in" must
    // not become "Login") and never accept a short partial label.
    const normalize = (text) => text.replace(/\s+/g, " ").trim()
        .replace(/(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])/g, "");
    const wanted = normalize(expected);
    // Observations shorten very long labels with a trailing "…"; such a name is a prefix.
    const shortened = /…$/.test(wanted) && wanted.length > 21 ? wanted.slice(0, -1).trimEnd() : "";
    const same = (name) => {
        const actual = normalize(name);
        return actual === wanted || (!!shortened && actual.startsWith(shortened));
    };
    if (same(observedName(element)))
        return true;
    // Observations join adjacent text fragments with " · "; a copied line names each whole fragment.
    if (wanted.includes(" · ") && wanted.split(" · ").some(part => normalize(part) === normalize(observedName(element))))
        return true;
    if (wanted && contentNames?.(element).some(same))
        return true;
    // A card is commonly named by its leading label (author or title), which must end at a word or
    // punctuation boundary of the card's name. Simple controls still need their full name, so
    // "Delete" never matches "Delete all".
    if (wanted && isCard?.(element)) {
        // Keep spaces here: they are the boundary between a CJK label and what follows it.
        const spaced = (text) => text.replace(/\s+/g, " ").trim();
        const label = spaced(expected);
        const leading = (name) => {
            const actual = spaced(name);
            return actual.startsWith(label) && /^(?:$|[\s\p{P}\p{S}])/u.test(actual.slice(label.length));
        };
        if ([observedName(element), ...(contentNames?.(element) || [])].some(leading))
            return true;
    }
    // A long verbatim excerpt of the target's own text identifies it, unless a control inside
    // the target also contains the excerpt: a wrapper of several items never matches one item.
    const excerpt = shortened || wanted;
    if (textOf && excerpt.length >= 20) {
        const contains = (node) => normalize(textOf(node)).includes(excerpt);
        // An inner control carrying (nearly) all of the target's text is the same item in a shell.
        const own = normalize(textOf(element)).length;
        if (contains(element) &&
            !Array.from(element.querySelectorAll(CLICK_CONTROLS)).some((child) => !excluded(child) && contains(child) && normalize(textOf(child)).length < own * 0.9))
            return true;
    }
    if (!wanted || (!agentIsClickControl(element) && !agentIsTextClickTarget(element, excluded)))
        return false;
    const inline = 'span,strong,em,b,i,small';
    const labels = Array.from(element.querySelectorAll(inline)).slice(0, 16);
    return labels.some(label => {
        for (let current = label; current && current !== element; current = current.parentElement) {
            if (!current.matches(inline) || current.matches(CLICK_CONTROLS) || excluded(current))
                return false;
        }
        return normalize(observedName(label)) === wanted;
    });
}
/** A large linked card can contain an independently handled image preview.
 * Prefer its own text label over the card's geometric center. Keep the selected
 * link identity; this only chooses a descendant on which native input lands.
 */
export function agentLinkTextPointerTarget(element, excluded) {
    if (!element.matches("a[href],[role=link]") ||
        !element.querySelector("img,video,canvas,picture"))
        return element;
    let best = element;
    let bestLength = 0;
    for (const candidate of Array.from(element.querySelectorAll("*")).slice(0, 150)) {
        if (candidate.children.length || excluded(candidate))
            continue;
        const textLength = (candidate.textContent || "").trim().length;
        if (!textLength || textLength <= bestLength)
            continue;
        let belongsToLink = true;
        for (let parent = candidate; parent && parent !== element; parent = parent.parentElement) {
            if (excluded(parent) || parent.matches(CLICK_CONTROLS)) {
                belongsToLink = false;
                break;
            }
        }
        if (belongsToLink && agentPointerTarget(candidate, excluded)) {
            best = candidate;
            bestLength = textLength;
        }
    }
    return best;
}
