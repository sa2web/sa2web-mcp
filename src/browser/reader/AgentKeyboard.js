// Synced from redom AgentKeyboard.ts by scripts/sync-page-reader.mjs.
import { AGENT_CANVAS_KEY_CODES, AGENT_KEY_CODES } from "../../tools/web-agent-catalog.js";
export function assertAgentFieldKey(key) {
    if (!Object.prototype.hasOwnProperty.call(AGENT_KEY_CODES, key))
        throw new Error("AGENT_INVALID_ARGUMENT");
}
/** Most canvases lack tabindex. After an actual click they leave focus on
 * the document body. Never redirect a shortcut to a different control.
 */
export function canSendCanvasKey(canvas, lastClicked) {
    const doc = canvas.ownerDocument;
    return canvas === lastClicked && canvas.tagName === "CANVAS" && canvas.isConnected &&
        !canvas.isContentEditable && doc.designMode !== "on" &&
        (doc.activeElement === canvas || doc.activeElement === doc.body);
}
/** Reuse KeyEventProcessor and its authenticated Engine transport. Synthetic
 * events intentionally have no local default action: the Engine performs the
 * native key press and mirrors its result, preventing duplicate submissions.
 */
export function dispatchAgentKey(target, key) {
    const codes = target.tagName === "CANVAS" ? AGENT_CANVAS_KEY_CODES : AGENT_KEY_CODES;
    if (!Object.prototype.hasOwnProperty.call(codes, key))
        throw new Error("AGENT_INVALID_ARGUMENT");
    const view = target.ownerDocument.defaultView;
    if (!view || !target.isConnected)
        throw new Error("AGENT_STALE_REF_TAKE_SNAPSHOT");
    let code = key;
    if (/^[a-z]$/.test(key))
        code = "Key" + key.toUpperCase();
    if (/^[0-9]$/.test(key))
        code = "Digit" + key;
    const init = {
        key: key === "Space" ? " " : key, code, keyCode: codes[key], which: codes[key],
        bubbles: true, cancelable: true, composed: true, repeat: false,
    };
    for (const type of ["keydown", "keyup"]) {
        target.dispatchEvent(new view.KeyboardEvent(type, init));
    }
}
