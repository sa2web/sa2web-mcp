// Synced from redom AgentSearchTargets.ts by scripts/sync-page-reader.mjs.
const PAGE_BOUNDARY = 'body,html,main,nav,[role="main"],[role="navigation"]';
const QUERY_FIELDS = [
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"])',
    'textarea', 'select', '[contenteditable="true"]',
].join(',');
const QUERY_ACTIONS = 'a,button,input[type="submit"],input[type="button"],[role="button"]';
const MAX_GROUP_NODES = 80;
const MAX_GROUP_FIELDS = 6;
const MAX_ANCESTORS = 8;
function isSmallControlGroup(element) {
    return !element.matches(PAGE_BOUNDARY) &&
        element.querySelectorAll('*').length <= MAX_GROUP_NODES &&
        element.querySelectorAll(QUERY_FIELDS).length <= MAX_GROUP_FIELDS;
}
/** A native form with one text field and no separate action may submit on Enter.
 * This only provides guidance. Never submit the form from the structure alone.
 */
export function isSingleFieldEnterForm(field) {
    if (field.tagName !== "INPUT")
        return false;
    const input = field;
    const form = input.form;
    if (!form || !["text", "search"].includes(input.type) || form.querySelector(QUERY_ACTIONS))
        return false;
    return Array.from(form.elements).every(control => control === input || control.matches('input[type="hidden"]')) &&
        !Array.from(input.ownerDocument.querySelectorAll('input[type="image"]'))
            .some(control => control.form === form);
}
/** Search submits an associated query form, not arbitrary navigation.
 * Inspect only the filtered Web document. No labels, URLs or site-specific
 * selectors are used to infer which control belongs to the field.
 */
export function isAssociatedSearchSubmit(field, submit) {
    if (field === submit || field.ownerDocument !== submit.ownerDocument)
        return false;
    const fieldForm = field.form || field.closest('form');
    const submitForm = submit.form || submit.closest('form');
    if (fieldForm || submitForm)
        return !!fieldForm && fieldForm === submitForm;
    const searchRegion = field.closest('[role="search"]');
    if (searchRegion)
        return searchRegion === submit.closest('[role="search"]');
    // Custom query widgets may omit FORM. A shared page-level wrapper is not
    // evidence that a navigation/sorting link submits a nearby field.
    let container = field.parentElement;
    for (let level = 0; container && level < MAX_ANCESTORS; level++, container = container.parentElement) {
        if (!isSmallControlGroup(container))
            break;
        if (container.contains(submit))
            return true;
    }
    return false;
}
/** Smallest visible control group, using DOM structure rather than site labels.
 * This is association evidence only: the model still chooses the intended action.
 */
export function relatedQueryGroup(field, excluded) {
    const describe = (root) => ({
        root,
        fields: Array.from(root.querySelectorAll(QUERY_FIELDS)).filter(element => !excluded(element)),
        actions: Array.from(root.querySelectorAll(QUERY_ACTIONS))
            .filter(element => !excluded(element) && isAssociatedSearchSubmit(field, element))
            .slice(0, 6),
    });
    // A native form/search landmark is stronger association evidence than an
    // inner wrapper with a field accessory (clear, swap, show password, etc.).
    const declaredRoot = field.form || field.closest('form,[role="search"]');
    if (declaredRoot && isSmallControlGroup(declaredRoot)) {
        const group = describe(declaredRoot);
        if (group.fields.length && group.actions.length)
            return group;
    }
    let root = field.parentElement;
    for (let depth = 0; root && depth < MAX_ANCESTORS; depth++, root = root.parentElement) {
        if (!isSmallControlGroup(root))
            break;
        const group = describe(root);
        if (group.fields.length && group.actions.length)
            return group;
    }
    return null;
}
/** Recognize the same unambiguous submit boundary used by search().
 * This describes an action, not successful results or the user's intent.
 * A group with several competing actions needs an explicit search call.
 */
export function querySubmitFields(submit, excluded) {
    if (!submit.matches(QUERY_ACTIONS) || excluded(submit))
        return [];
    let root = submit.parentElement;
    for (let depth = 0; root && depth < MAX_ANCESTORS; depth++, root = root.parentElement) {
        if (!isSmallControlGroup(root))
            break;
        for (const field of Array.from(root.querySelectorAll(QUERY_FIELDS))) {
            if (excluded(field))
                continue;
            const group = relatedQueryGroup(field, excluded);
            if (group?.actions.length === 1 && group.actions[0] === submit)
                return group.fields;
        }
    }
    return [];
}
