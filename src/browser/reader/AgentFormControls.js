// Synced from redom AgentFormControls.ts by scripts/sync-page-reader.mjs.
import { agentTextIncludes } from "./AgentTextMatch.js";
export function agentCheckedState(element) {
    if (element.tagName === "INPUT" &&
        ["checkbox", "radio"].includes(element.type))
        return element.indeterminate
            ? "mixed"
            : element.checked;
    if (["checkbox", "radio", "switch"].includes(element.getAttribute("role") || "")) {
        const state = element.getAttribute("aria-checked");
        return state === "mixed"
            ? "mixed"
            : state === "true"
                ? true
                : state === "false"
                    ? false
                    : undefined;
    }
    return undefined;
}
export function agentSelectOptions(element, excluded, query = "") {
    if (element.tagName !== "SELECT")
        return undefined;
    const select = element;
    const options = [];
    let matches = 0;
    Array.from(select.options).forEach((option, index) => {
        if (excluded(option))
            return;
        const label = (option.label || option.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
        if (query && !agentTextIncludes(label, query))
            return;
        matches++;
        if (options.length < 50)
            options.push({
                index,
                label: label.slice(0, 180),
                selected: option.selected,
                disabled: option.disabled || !!option.closest("optgroup[disabled]"),
            });
    });
    return {
        options,
        optionsTruncated: matches > options.length,
        multiple: select.multiple,
    };
}
/** Older HTML often uses bare text next to a radio/checkbox instead of a label.
 * Read only the adjacent text run, stopping at a control/block boundary. Never
 * infer from an input value or from a whole surrounding form.
 */
export function adjacentChoiceLabel(element, excluded) {
    if (element.tagName !== "INPUT" ||
        !["radio", "checkbox"].includes(element.type))
        return "";
    const parts = [];
    for (let node = element.nextSibling, count = 0; node && count < 8; node = node.nextSibling, count++) {
        if (node.nodeType === 3) {
            parts.push(node.nodeValue || "");
            continue;
        }
        if (node.nodeType !== 1)
            continue;
        const next = node;
        if (excluded(next) ||
            next.children.length ||
            !next.matches("span,b,strong,em,i,small"))
            break;
        parts.push(next.textContent || "");
    }
    return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 180);
}
// Per HTML, only these input types expose selectionStart/setRangeText.
// email, number, date and similar types throw on the selection API.
const SELECTABLE_INPUT_TYPES = new Set(["text", "search", "url", "tel", "password"]);
const selectable = (field) => field.tagName === "TEXTAREA" || SELECTABLE_INPUT_TYPES.has(field.type);
/** The value range an edit replaces: the live selection when the type has one. */
export function agentEditRange(field, replace) {
    if (selectable(field) && field.selectionStart !== null)
        return { start: field.selectionStart, end: field.selectionEnd ?? field.selectionStart };
    const length = field.value.length;
    return replace ? { start: 0, end: length } : { start: length, end: length };
}
/** Writes text into a range for every input type, without the selection API where unsupported. */
export function agentWriteFieldRange(field, text, start, end) {
    if (selectable(field)) {
        field.setRangeText(text, start, end, "end");
        return;
    }
    const next = field.value.slice(0, start) + text + field.value.slice(end);
    // The prototype setter keeps framework value trackers in sync with the edit.
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
    if (setter)
        setter.call(field, next);
    else
        field.value = next;
}
