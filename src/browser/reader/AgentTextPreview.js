// Synced from redom AgentTextPreview.ts by scripts/sync-page-reader.mjs.
export function extractTextPreview(root, excluded, reference) {
    let remainingChars = 700;
    let remainingParts = 80;
    let visited = 0;
    let truncated = false;
    const visit = (element, depth) => {
        if (excluded(element) ||
            element.matches("input,textarea,select,[contenteditable]:not([contenteditable=false])"))
            return undefined;
        if (++visited > 2000 || depth > 48) {
            truncated = true;
            return undefined;
        }
        const parts = [];
        const owners = [];
        let adjacentText = "";
        const flushText = () => {
            const text = adjacentText.replace(/\s+/g, " ").trim();
            adjacentText = "";
            if (!text)
                return;
            if (remainingChars <= 0 || remainingParts <= 0) {
                truncated = true;
                return;
            }
            const kept = text.slice(0, remainingChars);
            truncated || (truncated = kept.length < text.length);
            remainingChars -= kept.length;
            remainingParts--;
            parts.push(kept);
            owners.push(undefined);
        };
        for (const child of [
            ...Array.from(element.childNodes),
            ...Array.from(element.shadowRoot?.childNodes || []),
        ]) {
            if (child.nodeType === 3) {
                adjacentText += child.nodeValue || "";
            }
            else if (child.nodeType === 1) {
                flushText();
                if (remainingChars <= 0 || remainingParts <= 0 || visited >= 2000) {
                    truncated = true;
                    break;
                }
                const childGroup = visit(child, depth + 1);
                if (childGroup !== undefined) {
                    parts.push(childGroup.group);
                    owners.push(childGroup.owner);
                }
            }
        }
        flushText();
        if (parts.length === 0)
            return undefined;
        // A single-child wrapper is transparent: its child owns the group.
        if (parts.length === 1)
            return { group: parts[0], owner: owners[0] || element };
        topOwners.set(parts, owners);
        return { group: parts, owner: element };
    };
    const topOwners = new WeakMap();
    const rootGroup = visit(root, 0);
    const group = rootGroup?.group;
    const groups = group === undefined ? [] : Array.isArray(group) ? group : [group];
    const owners = Array.isArray(group) ? topOwners.get(group) || [] : [rootGroup?.owner];
    const sources = [];
    const sourceRef = (owner) => {
        let source = owner || rootGroup?.owner;
        let ref = source && reference ? reference(source) : "";
        while (source && !ref && source !== root) {
            source = source.parentElement || undefined;
            ref = source && reference ? reference(source) : "";
        }
        return ref;
    };
    if (reference) {
        // A top-level layout group may contain both sidebar and main content.
        // Expose bounded child scopes too, so the model can read the useful branch
        // without treating an unrelated collection as the only available source.
        const addSource = (value, owner, path, parentRef = "") => {
            if (sources.length >= 16)
                return;
            const ref = sourceRef(owner);
            if (ref && (path.length === 1 || ref !== parentRef))
                sources.push({ group: path[0], ref, ...(path.length > 1 ? { path } : {}) });
            if (!Array.isArray(value) || path.length >= 3)
                return;
            const children = topOwners.get(value) || [];
            value.forEach((child, index) => {
                if (Array.isArray(child))
                    addSource(child, children[index], [...path, index], ref);
            });
        };
        // Keep every top-level source first; nested paths cannot crowd them out.
        owners.forEach((owner, index) => {
            const ref = sourceRef(owner);
            if (ref && sources.length < 16)
                sources.push({ group: index, ref });
        });
        groups.forEach((value, index) => {
            if (!Array.isArray(value))
                return;
            const children = topOwners.get(value) || [];
            value.forEach((child, childIndex) => {
                if (Array.isArray(child))
                    addSource(child, children[childIndex], [index, childIndex], sourceRef(owners[index]));
            });
        });
    }
    return { groups, truncated, ...(sources.length ? { sources } : {}) };
}
