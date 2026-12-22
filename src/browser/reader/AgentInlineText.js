// Synced from redom AgentInlineText.ts by scripts/sync-page-reader.mjs.
/**
 * Text from distinct DOM containers must not become one token in a flat label.
 * No tag-name assumptions: structure defines the boundary, not span/b/em/etc.
 * Adjacent text nodes in the same container remain contiguous. Callers retain
 * responsibility for filtering hidden, private and editable content.
 */
export function textContainerSeparator(previous, current) {
    return previous && previous.parentNode !== current.parentNode ? " " : "";
}
