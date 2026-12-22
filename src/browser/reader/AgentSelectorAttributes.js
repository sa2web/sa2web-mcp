// Synced from redom AgentSelectorAttributes.ts by scripts/sync-page-reader.mjs.
/** Common locator metadata. Site additions affect local matching only, not
 * which attributes the agent includes in model observations. */
export const DEFAULT_AGENT_SELECTOR_ATTRIBUTES = [
    "id", "class", "ref", "role", "type", "name", "placeholder", "title", "alt",
    "tabindex", "contenteditable", "disabled", "readonly", "multiple",
    "data-testid", "data-test", "data-qa", "data-spm", "aria-label", "aria-labelledby",
    "aria-describedby", "aria-haspopup", "aria-expanded", "aria-checked",
    "aria-selected", "aria-controls",
];
export const MAX_AGENT_SELECTOR_ATTRIBUTES = 64;
export const MAX_AGENT_SELECTOR_ATTRIBUTE_LENGTH = 80;
/** Validate the server-owned list, preserving order and removing duplicates.
 * Field values and executable HTML are never locator metadata. */
export function normalizeAgentSelectorAttributes(value) {
    if (value == null)
        return [];
    if (!Array.isArray(value) || value.length > MAX_AGENT_SELECTOR_ATTRIBUTES)
        throw Error("AGENT_INVALID_SELECTOR_ATTRIBUTES");
    const attributes = new Set();
    for (const item of value) {
        if (typeof item !== "string")
            throw Error("AGENT_INVALID_SELECTOR_ATTRIBUTES");
        const name = item.trim().toLowerCase();
        if (!/^[a-z_][a-z0-9_.:-]*$/.test(name) || name.length > MAX_AGENT_SELECTOR_ATTRIBUTE_LENGTH ||
            name === "value" || name === "srcdoc" || name.startsWith("on"))
            throw Error("AGENT_INVALID_SELECTOR_ATTRIBUTES");
        attributes.add(name);
    }
    return [...attributes];
}
