// Synced from redom AgentEditable.ts by scripts/sync-page-reader.mjs.
/** Whether the mirrored target accepts text; this never reads the field value. */
export function isAgentEditable(element) {
    const field = element;
    if (field.disabled || field.readOnly)
        return false;
    if (element.tagName === "TEXTAREA")
        return true;
    if (element.tagName === "INPUT")
        return ![
            "button",
            "submit",
            "reset",
            "checkbox",
            "radio",
            "file",
            "hidden",
            "image",
            "range",
            "color",
        ].includes(field.type);
    return element.isContentEditable;
}
