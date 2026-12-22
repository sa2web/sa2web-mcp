// Synced from redom AgentNodeMarkers.ts by scripts/sync-page-reader.mjs.
export function nodeMarkers(element, excluded) {
    const markers = [];
    let visited = 0;
    const visit = (node, depth) => {
        if (++visited > 48 || depth > 4 || markers.length >= 4 || excluded(node) ||
            node.matches('input,textarea,select,[contenteditable],script,style'))
            return;
        const text = Array.from(node.childNodes).filter(child => child.nodeType === 3)
            .map(child => child.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
        const label = (node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('alt') || '').trim();
        const classes = Array.from(node.classList).filter(token => /^[a-zA-Z0-9_:-]{1,32}$/.test(token)).slice(0, 6);
        if (label || (text && Array.from(text).length <= 8 && classes.length)) {
            const kind = /^[\uE000-\uF8FF]+$/u.test(text) ? "icon"
                : /^\d+$/u.test(text) ? "number" : "text";
            const marker = { kind, ...(text ? { text: Array.from(text).slice(0, 16).join('') } : {}),
                ...(label ? { label: Array.from(label).slice(0, 64).join('') } : {}),
                ...(classes.length ? { classes } : {}) };
            if (!markers.some(value => JSON.stringify(value) === JSON.stringify(marker)))
                markers.push(marker);
        }
        for (const child of Array.from(node.children))
            visit(child, depth + 1);
    };
    for (const child of Array.from(element.children))
        visit(child, 1);
    return markers;
}
