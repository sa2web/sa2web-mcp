// Synced from redom AgentContentExtraction.ts by scripts/sync-page-reader.mjs.
import { textContainerSeparator } from "./AgentInlineText.js";
/** Shared filtered text extraction for prose, collection reads and computation.
 * Existing editable values are excluded even when they are inside a record.
 */
export function extractFilteredText(root, excluded, budget) {
    let text = "";
    let previous;
    const visit = (node) => {
        if (++budget.visited > 24000 || text.length >= 120000) {
            budget.limited = true;
            return;
        }
        if (node.nodeType === 3) {
            const value = node.nodeValue || "";
            text += value ? textContainerSeparator(previous, node) + value : "";
            if (value.trim())
                previous = node;
            return;
        }
        if (node.nodeType !== 1)
            return;
        const element = node;
        if (excluded(element) ||
            element.matches("input,textarea,select,[contenteditable]:not([contenteditable=false])"))
            return;
        for (const child of [
            ...Array.from(element.childNodes),
            ...Array.from(element.shadowRoot?.childNodes || []),
        ]) {
            visit(child);
            if (budget.limited)
                break;
        }
        if (element.matches("p,div,section,article,h1,h2,h3,li,br"))
            text += "\n";
    };
    visit(root);
    return text.slice(0, 120000);
}
