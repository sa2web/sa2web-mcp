// Synced from redom AgentOutline.ts by scripts/sync-page-reader.mjs.
/**
 * Generic page outline: one model-facing representation of the filtered page.
 *
 * Every observation tool (overview, snapshot, find, retrieve) renders the same
 * indented outline, so the model learns one format:
 *
 *   - main [ref=e14]
 *     - heading[1] "Laptops"
 *     - list "6 products" (6 items) [ref=e17]
 *       - item [ref=e18]
 *         - heading[3] "Zenith Pro 16"
 *         - text "32 GB RAM $1,899"
 *         - button "Add to cart" [ref=e23]
 *
 * Structure comes only from DOM/ARIA semantics and repeated sibling shapes,
 * never from site names, class vocabularies or task keywords. Hidden, private,
 * advertisement and editor-draft content is excluded the same way as all other
 * Agent reads; editable values are never serialized.
 */
import { agentSelectOptions, agentCheckedState } from "./AgentFormControls.js";
import { isAgentEditable } from "./AgentEditable.js";
import { textContainerSeparator } from "./AgentInlineText.js";
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "OPTION", "OPTGROUP", "HEAD", "META", "LINK", "BR", "WBR"]);
const INLINE_TAGS = new Set([
    "SPAN", "B", "STRONG", "I", "EM", "SMALL", "CODE", "ABBR", "TIME", "SUP", "SUB", "MARK",
    "U", "S", "Q", "CITE", "DFN", "KBD", "SAMP", "VAR", "BDI", "BDO", "DATA", "FONT", "LABEL", "INS", "DEL",
]);
const CONTROL_ROLES = new Set([
    "link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "tab",
    "menuitem", "menuitemcheckbox", "menuitemradio", "option", "slider", "spinbutton", "treeitem",
]);
const CONTROL_SELECTOR = [
    "a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary",
    "[contenteditable]:not([contenteditable=false])",
    ...[...CONTROL_ROLES].map((role) => `[role=${role}]`),
].join(",");
/** Fields: their names come from labels and their values stay private. A button-type input is a button named by its value. */
const EDITABLE = "input:not([type=button]):not([type=submit]):not([type=reset]):not([type=image]),textarea,select,[contenteditable]:not([contenteditable=false])";
/** Tag → implicit structural role for containers the generic role mapper leaves as "generic". */
const CONTAINER_TAGS = {
    MAIN: "main", NAV: "navigation", HEADER: "banner", FOOTER: "contentinfo", ASIDE: "complementary",
    FORM: "form", DIALOG: "dialog", TABLE: "table", ARTICLE: "article", SECTION: "section",
    FIELDSET: "group", DETAILS: "group", UL: "list", OL: "list", MENU: "list", DL: "list", LI: "item",
    FIGURE: "figure", BLOCKQUOTE: "blockquote", PRE: "code", IFRAME: "frame", FRAME: "frame",
};
const STRUCTURAL_ROLES = new Set([
    "main", "navigation", "banner", "contentinfo", "complementary", "form", "dialog", "alertdialog",
    "table", "grid", "treegrid", "article", "section", "region", "group", "list", "listbox", "menu",
    "menubar", "tablist", "tabpanel", "toolbar", "tree", "radiogroup", "search", "figure", "item",
    "listitem", "row", "blockquote", "code", "frame", "feed", "alert", "status", "log",
]);
/** Containers that always keep a ref so the model can scope reads to them. */
const ADDRESSABLE_ROLES = new Set([
    "main", "navigation", "banner", "contentinfo", "complementary", "form", "dialog", "alertdialog",
    "table", "grid", "article", "section", "region", "list", "listbox", "menu", "tablist", "tabpanel",
    "tree", "search", "feed", "item", "listitem", "row", "group", "radiogroup", "toolbar", "frame",
]);
const AD_LABEL = /^(advertisement|advertisements|sponsored|ad|ads|广告|推广|赞助)$/i;
const MAX_NAME = 160;
/** An unnamed picture at least this large (CSS px, both sides) is content, not an icon or avatar. */
const CONTENT_IMAGE_PX = 120;
/** Inside an unnamed link or button the picture is the control's content (an avatar, a thumbnail)
 *  from this size; smaller ones are icons. */
const CONTROL_IMAGE_PX = 32;
const MAX_TEXT = 400;
export const compactText = (text, max) => {
    const value = text.replace(/\s+/g, " ").trim();
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};
const quote = (text) => JSON.stringify(text);
const normalizeLabel = (text) => text.replace(/[\s:：*]+/g, " ").trim().toLowerCase();
/** Builds the outline tree for one root using only filtered, visible content. */
export class AgentOutlineBuilder {
    constructor(access, options = {}) {
        this.access = access;
        this.visits = 0;
        this.scanLimited = false;
        this.maxVisits = options.maxVisits ?? 20000;
        this.textLimit = options.textLimit ?? MAX_TEXT;
    }
    get limited() {
        return this.scanLimited;
    }
    build(root) {
        // A table scope keeps its rows as records, so readers page it by row as the overview's hint says.
        const role = this.role(root);
        if (role === "table" || role === "grid" || role === "treegrid") {
            const holder = { role: "document", name: "", states: [], children: [] };
            this.visitTable(root, holder, role);
            if (holder.children.length === 1 && holder.children[0].element === root) {
                const table = holder.children[0];
                table.parent = undefined;
                return table;
            }
        }
        const documentRoot = root === root.ownerDocument.documentElement || root === root.ownerDocument.body;
        const containerRole = this.containerRole(root);
        if (!documentRoot && !containerRole) {
            // A scoped control or inferred collection has the same identity as when
            // encountered in the page tree. It must not become an entire document,
            // nor may an editable root expose its value through walkChildren.
            const scope = { role: "group", name: "", states: [], children: [] };
            this.visitElement(root, scope, false);
            this.normalize(scope);
            const only = scope.children[0];
            if (scope.children.length === 1 && only.element === root) {
                only.parent = undefined;
                return only;
            }
            scope.element = root;
            scope.ref = this.ref(root);
            return scope;
        }
        const rootRole = containerRole || (documentRoot ? "document" : "group");
        const rootNode = {
            element: root, ref: this.ref(root), role: rootRole,
            name: this.containerName(root, rootRole), states: [], children: [],
        };
        this.walkChildren(root, rootNode);
        this.normalize(rootNode);
        return rootNode;
    }
    /** Several separate elements (a multi-match locator) as one list of records, in document order. */
    buildMembers(elements, label) {
        const rootNode = { role: "list", name: "", states: [label], children: [] };
        for (const element of elements) {
            const before = rootNode.children.length;
            this.visitElement(element, rootNode, true);
            // A member that renders as several nodes (a transparent wrapper) is grouped as one record.
            const added = rootNode.children.splice(before);
            if (added.length === 1) {
                added[0].record = true;
                rootNode.children.push(added[0]);
            }
            else if (added.length) {
                const group = { element, ref: this.ref(element), role: "item", name: "", states: [], children: added, parent: rootNode, record: true };
                for (const child of added)
                    child.parent = group;
                rootNode.children.push(group);
            }
        }
        this.normalize(rootNode);
        return rootNode;
    }
    /** The name the outline shows for a control element. Identity checks compare against exactly this. */
    displayName(element) {
        return this.isContainerControl(element)
            ? compactText(element.getAttribute("aria-label") || this.firstHeading(element), MAX_NAME)
            : this.controlName(element);
    }
    /** A large clickable card, or a control wrapping other controls, is shown as a container. */
    isContainerControl(element) {
        if (element.matches(EDITABLE))
            return false;
        if (Array.from(element.querySelectorAll(CONTROL_SELECTOR)).some((child) => !this.access.excluded(child)))
            return true;
        return this.text(element, 400).length > 200 && !!element.querySelector("p,div,h1,h2,h3,h4,h5,h6,li");
    }
    /** The accessible name of a simple control. */
    controlName(element) {
        if (element.matches(EDITABLE))
            return compactText(this.access.label(element), MAX_NAME);
        const explicit = element.getAttribute("aria-label") || this.labelledBy(element);
        if (explicit)
            return compactText(explicit, MAX_NAME);
        if (element.tagName === "INPUT") {
            const input = element;
            if (["submit", "button", "reset"].includes(input.type))
                return compactText(input.value || input.type, MAX_NAME);
            if (input.type === "image")
                return compactText(input.alt || "image", MAX_NAME);
        }
        if (element.tagName === "IMG")
            return compactText(element.getAttribute("alt") || element.getAttribute("title") || "", MAX_NAME);
        const text = this.text(element, 600);
        // Icon fonts use private-use glyphs. They must not hide a descendant's
        // accessible label, but ordinary visible text keeps its existing precedence.
        const meaningfulText = text.replace(/[\p{Co}\p{Cf}\s]/gu, "");
        if (meaningfulText)
            return compactText(text, MAX_NAME);
        // Name from content: skip decorative images with an empty alt.
        const labeled = Array.from(element.querySelectorAll("img[alt],[aria-label]"))
            .find((node) => !this.access.excluded(node) && (node.getAttribute("aria-label") || node.getAttribute("alt") || "").trim());
        const labeledName = labeled?.getAttribute("aria-label") || labeled?.getAttribute("alt");
        if (labeledName)
            return compactText(labeledName, MAX_NAME);
        return compactText(element.getAttribute("title") || text, MAX_NAME);
    }
    ref(element) {
        try {
            return this.access.reference(element);
        }
        catch {
            return undefined;
        }
    }
    role(element) {
        const explicit = (element.getAttribute("role") || "").trim().split(/\s+/)[0];
        if (explicit && explicit !== "presentation" && explicit !== "none" && explicit !== "generic")
            return explicit;
        const mapped = this.access.role(element);
        if (mapped && mapped !== "generic")
            return mapped === "listitem" ? "item" : mapped;
        return CONTAINER_TAGS[element.tagName] || "generic";
    }
    containerRole(element) {
        const role = this.role(element);
        if (role === "section" && !this.containerName(element, role))
            return undefined;
        return STRUCTURAL_ROLES.has(role) ? role : undefined;
    }
    labelledBy(element) {
        const ids = (element.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean).slice(0, 4);
        return ids
            .map((id) => element.ownerDocument.getElementById(id))
            .filter((node) => !!node && !this.access.excluded(node))
            .map((node) => this.text(node, 200))
            .join(" ")
            .trim();
    }
    containerName(element, role) {
        const explicit = element.getAttribute("aria-label") || this.labelledBy(element);
        if (explicit)
            return compactText(explicit, MAX_NAME);
        if (role === "table") {
            const caption = element.caption;
            if (caption && !this.access.excluded(caption))
                return compactText(this.text(caption, 200), MAX_NAME);
        }
        if (role === "group" && element.tagName === "FIELDSET") {
            const legend = element.querySelector(":scope > legend");
            if (legend && !this.access.excluded(legend))
                return compactText(this.text(legend, 200), MAX_NAME);
        }
        if (role === "dialog" || role === "alertdialog" || role === "region" || role === "section") {
            const heading = element.querySelector("h1,h2,h3,h4,h5,h6,[role=heading]");
            if (heading && !this.access.excluded(heading))
                return compactText(this.text(heading, 200), MAX_NAME);
        }
        return "";
    }
    /** Filtered visible text; editor contents, private inputs and hidden nodes are skipped. */
    text(element, max = MAX_TEXT) {
        let text = "";
        let visited = 0;
        let previousText;
        const visit = (node) => {
            if (text.length >= max || ++visited > 3000)
                return;
            if (node.nodeType === 3) {
                const value = node.nodeValue || "";
                if (value) {
                    text += textContainerSeparator(previousText, node) + value;
                    if (value.trim())
                        previousText = node;
                }
                return;
            }
            if (node.nodeType !== 1)
                return;
            const child = node;
            if (child !== element && (SKIP_TAGS.has(child.tagName) || this.access.excluded(child))) {
                if (child.tagName === "BR")
                    text += " ";
                return;
            }
            if (child !== element && child.matches(EDITABLE))
                return;
            if (child.tagName === "IMG") {
                const alt = child.getAttribute("alt");
                if (alt)
                    text += ` ${alt} `;
                return;
            }
            const block = !INLINE_TAGS.has(child.tagName) && child.tagName !== "A";
            if (block)
                text += " ";
            child.childNodes.forEach(visit);
            if (child.shadowRoot)
                child.shadowRoot.childNodes.forEach(visit);
            if (block)
                text += " ";
        };
        visit(element);
        return text.replace(/\s+/g, " ").trim().slice(0, max);
    }
    advertisement(element) {
        if (AD_LABEL.test((element.getAttribute("aria-label") || "").trim()))
            return true;
        if (!element.matches("li,[role=listitem],div,aside") || element.children.length > 12)
            return false;
        const marked = Array.from(element.children).some((child) => child.matches("span,label,small,[aria-label]") &&
            AD_LABEL.test((child.getAttribute("aria-label") || (child.children.length ? "" : child.textContent) || "").trim()));
        return marked && !element.querySelector("main,article,section,[role=main]") && (element.textContent || "").length <= 600;
    }
    isControl(element) {
        if (element.matches(CONTROL_SELECTOR)) {
            if (element.tagName === "A" && !element.hasAttribute("href") && !element.getAttribute("role"))
                return false;
            return true;
        }
        if (element.hasAttribute("onclick"))
            return true;
        const tabindex = element.getAttribute("tabindex");
        if (tabindex !== null && Number(tabindex) >= 0 && !this.containerRole(element))
            return true;
        // Custom controls in mirrored pages often carry only pointer styling. The
        // cursor inherits, so only the outermost pointer element is the control.
        const view = element.ownerDocument.defaultView;
        if (!view || INLINE_TAGS.has(element.tagName) && element.tagName === "LABEL")
            return false;
        const cursor = view.getComputedStyle(element).cursor;
        if (cursor !== "pointer")
            return false;
        const parent = element.parentElement;
        return !parent || view.getComputedStyle(parent).cursor !== "pointer";
    }
    /** The shortest name among other links to the same address, for a picture-only link. */
    sameTargetName(element) {
        const href = element.getAttribute("href");
        if (element.tagName !== "A" || !href || href.startsWith("#") || href.startsWith("javascript:"))
            return "";
        const names = Array.from(element.ownerDocument.querySelectorAll("a[href]"))
            .filter((link) => link !== element && link.getAttribute("href") === href && !this.access.excluded(link))
            .map((link) => this.controlName(link)).filter(Boolean).sort((a, b) => a.length - b.length);
        return names[0] ?? "";
    }
    contentSized(element, size = CONTENT_IMAGE_PX) {
        const rect = element.getBoundingClientRect();
        return rect.width >= size && rect.height >= size;
    }
    viewportOf(element) {
        const view = element.ownerDocument.defaultView;
        if (!view || element.ownerDocument !== element.ownerDocument.defaultView?.document)
            return undefined;
        const rect = element.getBoundingClientRect();
        if (!rect.width && !rect.height)
            return undefined;
        if (rect.bottom <= 0)
            return -1;
        if (rect.top >= view.innerHeight)
            return 1;
        return 0;
    }
    states(element, role) {
        const states = [];
        const input = element;
        if (element.tagName === "INPUT" && !["checkbox", "radio", "submit", "button", "reset", "image"].includes(input.type) && input.type !== "text")
            states.push(`type=${input.type}`);
        if (element.matches(EDITABLE) || this.access.privateInput(element)) {
            const placeholder = element.getAttribute("placeholder") || element.getAttribute("aria-placeholder");
            if (placeholder && placeholder !== this.access.label(element))
                states.push(`placeholder=${quote(compactText(placeholder, 60))}`);
            const edit = this.access.lastAgentEdit?.(element);
            if (edit === "unchanged")
                states.push("filled-by-agent");
            else if (edit === "changed")
                states.push("changed-since-agent-edit");
            if (element.required || element.getAttribute("aria-required") === "true")
                states.push("required");
            if (element.readOnly)
                states.push("readonly");
            if (!isAgentEditable(element) && element.tagName !== "SELECT" && !["checkbox", "radio"].includes(input.type))
                states.push("not-editable");
        }
        const checked = agentCheckedState(element);
        if (checked === true)
            states.push("checked");
        else if (checked === "mixed")
            states.push("mixed");
        else if (checked === false && ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role))
            states.push("unchecked");
        if (element.disabled || element.getAttribute("aria-disabled") === "true")
            states.push("disabled");
        const expanded = element.getAttribute("aria-expanded");
        if (expanded === "true")
            states.push("expanded");
        else if (expanded === "false")
            states.push("collapsed");
        if (element.getAttribute("aria-selected") === "true")
            states.push("selected");
        const current = element.getAttribute("aria-current");
        if (current && current !== "false")
            states.push("current");
        if (element.getAttribute("aria-pressed") === "true")
            states.push("pressed");
        const popup = element.getAttribute("aria-haspopup");
        if (popup && popup !== "false")
            states.push(`opens-${popup === "true" ? "menu" : popup}`);
        if (this.access.wasClicked?.(element))
            states.push("clicked-before");
        if (element.tagName === "SELECT") {
            const info = agentSelectOptions(element, (node) => this.access.excluded(node));
            if (info) {
                const shown = info.options.slice(0, 25).map((option) => `${option.index}:${quote(compactText(option.label, 60))}${option.selected ? "*" : ""}${option.disabled ? "(disabled)" : ""}`);
                const more = info.options.length - shown.length + (info.optionsTruncated ? 1 : 0);
                states.push(`options=[${shown.join(", ")}${more > 0 ? ", …" : ""}]${info.multiple ? " multiple" : ""}`);
            }
        }
        return states;
    }
    visitAllowed() {
        if (++this.visits > this.maxVisits) {
            this.scanLimited = true;
            return false;
        }
        return true;
    }
    /** Append the outline nodes for an element's children (light DOM, shadow DOM and same-origin frames). */
    walkChildren(element, parent) {
        const before = parent.children.length;
        let run = "";
        let previousWasElement = false;
        const append = (value, fromElement) => {
            if (!value)
                return;
            // Text from distinct DOM containers is never glued into one token.
            if ((fromElement || previousWasElement) && run && !/\s$/.test(run) && !/^\s/.test(value))
                run += " ";
            run += value;
            previousWasElement = fromElement;
        };
        const flush = () => {
            const text = run.replace(/\s+/g, " ").trim();
            run = "";
            previousWasElement = false;
            // Short punctuation runs are separators ("·", "|", "--"); longer ones are content.
            if (text && (/[\p{L}\p{N}\p{S}]/u.test(text) || text.length >= 4))
                parent.children.push({ role: "text", name: compactText(text, this.textLimit), states: [], children: [], parent });
        };
        const nodes = [...Array.from(element.childNodes), ...Array.from(element.shadowRoot?.childNodes || [])];
        if (element.tagName === "IFRAME" || element.tagName === "FRAME") {
            try {
                const body = element.contentDocument?.body;
                if (body)
                    nodes.push(body);
            }
            catch {
                /* Cross-origin frames stay opaque. */
            }
        }
        const signatures = this.siblingSignatures(element);
        for (const node of nodes) {
            if (node.nodeType === 3) {
                append(node.nodeValue || "", false);
                continue;
            }
            if (node.nodeType !== 1)
                continue;
            const child = node;
            if (child.tagName === "BR") {
                run += " ";
                continue;
            }
            if (SKIP_TAGS.has(child.tagName) || !this.visitAllowed())
                continue;
            if (this.access.excluded(child) || this.advertisement(child))
                continue;
            // Inline, non-interactive formatting stays inside the current text run.
            if (INLINE_TAGS.has(child.tagName) && !this.isControl(child) && !child.getAttribute("role") &&
                !child.querySelector(`${CONTROL_SELECTOR},img,svg,iframe,ul,ol,table,p,div,h1,h2,h3,h4,h5,h6`)) {
                append(this.text(child, Math.max(2000, this.textLimit)), true);
                continue;
            }
            flush();
            const signature = this.signature(child);
            const repeated = !!signature && (signatures.get(signature) || 0) >= 3;
            this.visitElement(child, parent, repeated);
        }
        flush();
        // Text that is the whole content of a transparent wrapper keeps that element,
        // so lookups can address it (short text blocks are valid pointer targets).
        const added = parent.children.length - before;
        const only = parent.children[parent.children.length - 1];
        if (added === 1 && only.role === "text" && !only.element && parent.element !== element) {
            only.element = element;
            only.ref = this.ref(element);
        }
    }
    /** Sibling elements of one shape are separate items (a sortable list, tags); each keeps its own ref. */
    sameShapeSiblings(first, second) {
        if (!first || !second || first === second || first.parentElement !== second.parentElement)
            return false;
        const shape = this.signature(first);
        return !!shape && shape === this.signature(second);
    }
    /** Count element children by tag/class shape, used to detect repeated records generically. */
    siblingSignatures(element) {
        const counts = new Map();
        const children = Array.from(element.children);
        if (children.length < 3)
            return counts;
        for (const child of children.slice(0, 2000)) {
            const key = this.signature(child);
            if (key)
                counts.set(key, (counts.get(key) || 0) + 1);
        }
        return counts;
    }
    signature(element) {
        const classes = Array.from(element.classList).filter((name) => !/\d{2,}|active|selected|current|first|last|odd|even/i.test(name)).sort().join(".");
        if (classes)
            return `${element.tagName}.${classes}`;
        // Bare tags (plain DIV layouts) only repeat when their content has the same shape;
        // empty placeholders never form records.
        const first = Array.from(element.children).slice(0, 2).map((child) => child.tagName).join(",");
        if (!first && !element.textContent?.trim())
            return "";
        return `${element.tagName}|${first}`;
    }
    visitElement(element, parent, repeated) {
        const role = this.role(element);
        const ref = this.ref(element);
        if (element.tagName === "IMG" || role === "img" || element.tagName === "SVG" || element.tagName === "svg") {
            const name = element.getAttribute("alt") || element.getAttribute("aria-label") || element.getAttribute("title") || "";
            if (name.trim() && !this.isControl(element))
                parent.children.push({ element, ref, role: "img", name: compactText(name, MAX_NAME), states: [], children: [], parent });
            else if (this.isControl(element) && ref)
                parent.children.push({ element, ref, role: role === "img" ? "button" : role, name: compactText(name, MAX_NAME), states: [], children: [], parent, control: true });
            // A large picture without a text alternative (a post or notice posted as an image) holds
            // content no text read can show; listing it lets the model read it with ocr.
            else if (element.tagName === "IMG" && ref && this.contentSized(element))
                parent.children.push({ element, ref, role: "img", name: "", states: [], children: [], parent, picture: true });
            return;
        }
        if (element.tagName === "CANVAS" || element.tagName === "VIDEO" || element.tagName === "AUDIO") {
            parent.children.push({ element, ref, role: element.tagName.toLowerCase(), name: compactText(element.getAttribute("aria-label") || element.getAttribute("title") || "", MAX_NAME), states: [], children: [], parent, control: true });
            return;
        }
        if (role === "heading") {
            const level = Number(element.getAttribute("aria-level") || element.tagName.slice(1)) || 2;
            const node = { element, ref, role: `heading[${level}]`, name: compactText(this.text(element, 300), 300), states: [], children: [], parent, viewport: this.viewportOf(element) };
            const controls = Array.from(element.querySelectorAll(CONTROL_SELECTOR)).filter((child) => !this.access.excluded(child));
            if (controls.length === 1 && compactText(this.text(controls[0], 300), 300) === node.name) {
                // "heading → link" with identical text renders as one actionable line.
                node.element = controls[0];
                node.ref = this.ref(controls[0]);
                node.role = `heading[${level}] ${this.role(controls[0])}`;
                node.control = true;
                node.states = this.states(controls[0], this.role(controls[0]));
            }
            else if (controls.length) {
                this.walkChildren(element, node);
                node.children = node.children.filter((child) => child.role !== "text");
            }
            if (node.name || node.children.length)
                parent.children.push(node);
            return;
        }
        if (this.isControl(element)) {
            if (this.isContainerControl(element)) {
                const node = {
                    element, ref, role: CONTROL_ROLES.has(role) ? role : "clickable", control: true, record: repeated,
                    name: this.displayName(element),
                    states: this.states(element, role), children: [], parent, viewport: this.viewportOf(element),
                };
                this.walkChildren(element, node);
                parent.children.push(node);
                return;
            }
            const controlRole = CONTROL_ROLES.has(role) ? role : element.tagName === "SUMMARY" ? "button" : "clickable";
            const name = this.controlName(element);
            if (!name && !element.matches(EDITABLE) && !ref)
                return;
            const node = {
                element, ref, role: controlRole, name, states: this.states(element, controlRole), children: [], parent,
                control: true, record: repeated, viewport: this.viewportOf(element),
            };
            // An unnamed control is often a picture's zoom wrapper or an avatar link: keep the picture
            // visible inside it, so image tools can address it. A link to the same address as a named
            // link (a user's avatar beside their name) shows whose picture it is.
            if (!name)
                for (const image of Array.from(element.querySelectorAll("img:not([alt]),img[alt='']"))) {
                    const imageRef = this.ref(image);
                    if (imageRef && this.contentSized(image, CONTROL_IMAGE_PX))
                        node.children.push({ element: image, ref: imageRef, role: "img", name: this.sameTargetName(element), states: [], children: [], parent: node, picture: true });
                }
            parent.children.push(node);
            return;
        }
        if (role === "table" || role === "grid" || role === "treegrid") {
            this.visitTable(element, parent, role);
            return;
        }
        const containerRole = this.containerRole(element);
        const isRecord = repeated && this.hasMeaningfulContent(element);
        if (containerRole || isRecord) {
            const nodeRole = containerRole && containerRole !== "group" ? containerRole : isRecord ? "item" : containerRole;
            const node = {
                element, ref, role: nodeRole, name: this.containerName(element, nodeRole), states: [], children: [], parent,
                record: isRecord || nodeRole === "item" || nodeRole === "listitem" || nodeRole === "row" || nodeRole === "article",
                viewport: this.viewportOf(element),
            };
            if (element.getAttribute("aria-modal") === "true" || element.tagName === "DIALOG")
                node.states.push("modal");
            this.walkChildren(element, node);
            if (nodeRole === "list") {
                const items = node.children.filter((child) => child.record).length;
                if (items)
                    node.states.push(`${items} items`);
            }
            parent.children.push(node);
            return;
        }
        // A generic wrapper of repeated records (a card grid, a feed) is an implicit
        // list: keep it addressable so long collections can be paged by ref.
        const signatures = this.siblingSignatures(element);
        const repeatedChildren = Math.max(0, ...signatures.values());
        if (repeatedChildren >= 3) {
            const node = { element, ref, role: "list", name: "", states: [], children: [], parent, viewport: this.viewportOf(element) };
            this.walkChildren(element, node);
            const items = node.children.filter((child) => child.record).length;
            if (items >= 3) {
                node.states.push(`${items} items`);
                parent.children.push(node);
                return;
            }
            for (const child of node.children)
                child.parent = parent;
            parent.children.push(...node.children);
            return;
        }
        // Generic wrapper: transparent. Its children belong to the parent outline node.
        this.walkChildren(element, parent);
    }
    firstHeading(element) {
        const heading = Array.from(element.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading],strong,b"))
            .find((node) => !this.access.excluded(node) && this.text(node, 10));
        // Over-long text is cut with "…", so a reader can tell the name is a prefix.
        return heading ? compactText(this.text(heading, 201), 200) : compactText(this.text(element, 121), 120);
    }
    hasMeaningfulContent(element) {
        return element.children.length > 0 && this.text(element, 20).length > 0;
    }
    visitTable(element, parent, role) {
        const table = {
            element, ref: this.ref(element), role, name: this.containerName(element, "table"), states: [], children: [], parent,
            viewport: this.viewportOf(element),
        };
        const rows = Array.from(element.querySelectorAll("tr,[role=row]"))
            .filter((row) => (row.closest("table,[role=table],[role=grid],[role=treegrid]") === element) && !this.access.excluded(row));
        let columns = 0;
        const spans = new Map();
        for (const row of rows) {
            if (!this.visitAllowed())
                break;
            const cells = Array.from(row.children).filter((cell) => cell.matches("td,th,[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]") && !this.access.excluded(cell));
            columns = Math.max(columns, cells.length);
            const rowNode = { element: row, ref: this.ref(row), role: "row", name: "", states: [], children: [], parent: table, record: true };
            const parts = cells.map((cell) => {
                const controls = Array.from(cell.querySelectorAll(CONTROL_SELECTOR)).filter((node) => !this.access.excluded(node));
                const text = compactText(this.text(cell, 300), 120);
                // A cell's own label can say what its short text means ("13" → "first class, 13 left").
                const own = compactText(cell.getAttribute("aria-label") || "", 120);
                if (!controls.length && own && own !== text)
                    return quote(!text || own.includes(text) ? own : `${text} · ${own}`);
                if (!controls.length)
                    return text ? quote(text) : "\"\"";
                const rendered = controls.slice(0, 4).map((control) => {
                    const controlRole = this.role(control);
                    const ref = this.ref(control);
                    const states = this.states(control, controlRole);
                    return `${CONTROL_ROLES.has(controlRole) ? controlRole : "clickable"} ${quote(this.controlName(control))}${states.length ? ` ${states.join(" ")}` : ""}${ref ? ` [ref=${ref}]` : ""}`;
                });
                const controlText = controls.map((control) => this.text(control, 300)).join(" ").trim();
                const extra = text && compactText(controlText, 120) !== text ? `${quote(text)} ` : "";
                return extra + rendered.join(" ");
            });
            if (!parts.some((part) => part !== "\"\""))
                continue;
            if (cells.some((cell) => cell.matches("th,[role=columnheader]")) && cells.every((cell) => cell.matches("th,[role=columnheader],td:empty")))
                rowNode.role = "header-row";
            rowNode.cells = parts.join(" | ");
            spans.set(rowNode, { parts, widths: cells.map((cell) => Math.max(1, Number(cell.getAttribute("colspan")) || 1)) });
            table.children.push(rowNode);
        }
        // A data cell spanning several header columns shifts every later column: group the header
        // cells it spans into one, so the n-th header names the n-th cell of each row.
        const header = table.children.find((row) => row.role === "header-row");
        const layout = table.children.find((row) => row.role === "row" && spans.get(row).widths.some((width) => width > 1));
        const headerSpans = header && spans.get(header);
        if (headerSpans && layout && headerSpans.widths.every((width) => width === 1)) {
            const widths = spans.get(layout).widths;
            if (widths.reduce((sum, width) => sum + width, 0) === headerSpans.parts.length) {
                let at = 0;
                header.cells = widths.map((width) => headerSpans.parts.slice(at, at += width).join(" · ")).join(" | ");
                columns = widths.length;
            }
        }
        // A table without rows (layout or ARIA-less) falls back to the generic walk.
        if (!table.children.length) {
            this.walkChildren(element, parent);
            return;
        }
        const bodyRows = table.children.filter((row) => row.role === "row").length;
        table.states.push(`${bodyRows} rows × ${columns} columns`);
        parent.children.push(table);
    }
    /** Collapse noise: duplicate text, single-child unnamed wrappers, empty containers. */
    normalize(node) {
        for (const child of node.children)
            this.normalize(child);
        const seen = new Set();
        node.children = node.children.filter((child) => {
            if (child.role === "text") {
                // Text identical to the container/heading name or an adjacent sibling adds nothing.
                if (child.name === node.name)
                    return false;
                const key = child.name;
                if (seen.has(key) && key.length < 40)
                    return false;
                seen.add(key);
            }
            if (!child.control && !child.cells && child.role !== "text" && child.role !== "img" && !child.role.startsWith("heading") &&
                !child.children.length && !child.name)
                return false;
            return true;
        });
        // Adjacent short text fragments (label/value pairs, spec lines) read better as one line.
        // Items of a plain-div list stay separate and addressable; they never merge with neighbours.
        for (const child of node.children)
            if (child.role === "text" && child.ref &&
                node.children.some((other) => other !== child && other.role === "text" && this.sameShapeSiblings(child.element, other.element)))
                child.item = true;
        const merged = [];
        for (const child of node.children) {
            const previous = merged[merged.length - 1];
            if (child.role === "text" && previous?.role === "text" && previous.name.length + child.name.length < 160 &&
                child.name.length < 80 && !child.item && !previous.item) {
                previous.name = `${previous.name} · ${child.name}`;
                continue;
            }
            merged.push(child);
        }
        // A visible label immediately before its own control repeats the control's name.
        node.children = merged.filter((child, index) => {
            const next = merged[index + 1];
            return !(child.role === "text" && next?.control && next.name &&
                normalizeLabel(next.name).includes(normalizeLabel(child.name)) && child.name.length <= next.name.length + 2);
        });
        // A record whose only content is one control is represented by that control.
        node.children = node.children.map((child) => {
            if (child.record && !child.control && !child.name && child.children.length === 1 && child.children[0].control &&
                !child.children[0].children.length) {
                const only = child.children[0];
                only.parent = node;
                only.record = true;
                return only;
            }
            return child;
        });
        // Hoist the only child of an unnamed, non-addressable structural wrapper.
        node.children = node.children.flatMap((child) => {
            if (!child.control && !child.name && !child.record && child.children.length === 1 &&
                !ADDRESSABLE_ROLES.has(child.role) && child.role !== "text") {
                const only = child.children[0];
                only.parent = node;
                return [only];
            }
            return [child];
        });
    }
}
/** Render one node as a single outline line (without indentation). */
export function outlineLine(node) {
    const parts = [node.role];
    if (node.role === "text")
        return `text ${quote(node.name)}${node.item && node.ref ? ` [ref=${node.ref}]` : ""}`;
    if (node.name)
        parts.push(quote(node.name));
    if (node.states.length)
        parts.push(node.states.map((state) => /^\d/.test(state) ? `(${state})` : state).join(" "));
    if (node.cells)
        parts.push(`: ${node.cells}`);
    if (node.ref && (node.control || ADDRESSABLE_ROLES.has(node.role) || node.record || node.role.startsWith("heading") || node.picture))
        parts.push(`[ref=${node.ref}]`);
    return parts.join(" ").replace(" : ", ": ");
}
/** Flatten the outline into indented lines. */
export function outlineLines(root, includeRoot = true) {
    const lines = [];
    const visit = (node, depth) => {
        lines.push({ depth, text: outlineLine(node), node });
        for (const child of node.children)
            visit(child, depth + 1);
    };
    if (includeRoot)
        visit(root, 0);
    else
        for (const child of root.children)
            visit(child, 0);
    return lines;
}
export const formatLines = (lines) => lines.map((line) => `${"  ".repeat(line.depth)}- ${line.text}`).join("\n");
const subtreeSize = (node) => node.children.reduce((size, child) => size + subtreeSize(child), 1);
const subtreeChars = (node, depth = 0) => node.children.reduce((size, child) => size + subtreeChars(child, depth + 1), outlineLine(node).length + depth * 2 + 3);
/** Less important regions are summarized first when a page does not fit. */
const COLLAPSE_PRIORITY = {
    contentinfo: 0, complementary: 1, navigation: 2, banner: 3, frame: 3,
};
/**
 * Fit an outline into a character budget without losing structure:
 * 1. shorten long text lines, 2. show only the first items of long repeated
 * lists, 3. summarize whole low-priority regions (footer, sidebars, nav)
 * and then the largest remaining regions. Every summarized region keeps its
 * ref and a hint to expand it. Interactive controls in the viewport survive
 * the longest.
 */
export function fitOutline(root, budget, options = {}) {
    const includeRoot = options.includeRoot ?? true;
    const collapsed = [];
    const render = () => formatLines(outlineLines(root, includeRoot));
    let text = render();
    if (text.length <= budget)
        return { text, truncated: false, collapsed };
    // 1. Long text lines.
    const shorten = (node, max) => {
        if (node.role === "text" && node.name.length > max)
            node.name = compactText(node.name, max);
        if (node.cells && node.cells.length > max * 3)
            node.cells = compactText(node.cells, max * 3);
        node.children.forEach((child) => shorten(child, max));
    };
    for (const max of [200, 120]) {
        shorten(root, max);
        text = render();
        if (text.length <= budget)
            return { text, truncated: true, collapsed };
    }
    // 2. Long repeated lists keep their first items.
    const lists = [];
    const findLists = (node) => {
        if (node.children.filter((child) => child.record || child.role === "row" || child.role === "item").length > 3)
            lists.push(node);
        node.children.forEach(findLists);
    };
    findLists(root);
    const listTotals = new Map();
    for (const keep of [12, 8, 5, 3, 2]) {
        let changed = false;
        for (const list of lists) {
            const items = list.children.filter((child) => child.record || child.role === "row" || child.role === "item");
            if (items.length <= keep)
                continue;
            const drop = new Set(items.slice(keep));
            // An earlier pass may already have hidden items: count against the whole list.
            const total = listTotals.get(list) ?? items.length;
            listTotals.set(list, total);
            const hidden = total - keep;
            list.children = list.children.filter((child) => !drop.has(child));
            const summary = {
                role: "more", name: "", states: [], children: [], parent: list,
                cells: undefined,
            };
            summary.role = `… ${hidden} more ${list.role === "table" ? "rows" : "items"}${list.ref ? ` (page_snapshot scopeRef=${list.ref} offset=${keep})` : ""}`;
            list.children = list.children.filter((child) => !child.role.startsWith("… "));
            list.children.push(summary);
            if (list.ref) {
                const existing = collapsed.find((entry) => entry.ref === list.ref);
                if (existing)
                    existing.hidden = Math.max(existing.hidden, hidden);
                else
                    collapsed.push({ ref: list.ref, role: list.role, name: list.name, hidden });
            }
            changed = true;
        }
        if (!changed)
            continue;
        text = render();
        if (text.length <= budget)
            return { text, truncated: true, collapsed };
    }
    // 3. Summarize regions: low-priority landmarks first, then the largest off-screen regions.
    const candidates = [];
    const findRegions = (node, depth) => {
        for (const child of node.children) {
            if (child.children.length && child.ref)
                candidates.push(child);
            if (depth < 6)
                findRegions(child, depth + 1);
        }
    };
    findRegions(root, 0);
    const priority = (node) => COLLAPSE_PRIORITY[node.role] ?? (node.viewport === 0 ? 6 : 4);
    candidates.sort((a, b) => priority(a) - priority(b) || subtreeChars(b) - subtreeChars(a));
    for (const region of candidates) {
        if (text.length <= budget)
            break;
        if (!region.children.length || !isAttached(region, root))
            continue;
        const hidden = subtreeSize(region) - 1;
        const headingNames = region.children.filter((child) => child.role.startsWith("heading")).slice(0, 3).map((child) => child.name);
        region.children = [{
                role: `… ${hidden} lines collapsed${headingNames.length ? ` (headings: ${headingNames.map(quote).join(", ")})` : ""} (page_snapshot scopeRef=${region.ref})`,
                name: "", states: [], children: [], parent: region,
            }];
        collapsed.push({ ref: region.ref, role: region.role, name: region.name, hidden });
        text = render();
    }
    if (text.length <= budget)
        return { text, truncated: true, collapsed };
    // 4. Hard cut at a line boundary.
    const cut = text.lastIndexOf("\n", budget - 60);
    return { text: `${text.slice(0, Math.max(0, cut))}\n- … (outline cut at budget; use page_snapshot with a scopeRef above)`, truncated: true, collapsed };
}
function isAttached(node, root) {
    for (let current = node; current; current = current.parent)
        if (current === root)
            return true;
    return false;
}
/** Ancestor path such as `main > list "Results" > item "Kubernetes…"`. */
export function outlineBreadcrumb(node, stop, maxParts = 4) {
    const parts = [];
    for (let current = node.parent; current && current !== stop && parts.length < maxParts; current = current.parent) {
        if (current.role === "document")
            break;
        if (!current.name && !current.record && !ADDRESSABLE_ROLES.has(current.role))
            continue;
        const label = current.name || (current.record ? recordLabel(current) : "");
        parts.unshift(`${current.role}${label ? ` ${quote(compactText(label, 60))}` : ""}${current.ref ? ` [ref=${current.ref}]` : ""}`);
    }
    return parts.join(" > ");
}
/** A short identifying label for an unnamed record: its first heading or first line. */
export function recordLabel(node) {
    for (const current of outlineNodes(node)) {
        if (current === node)
            continue;
        if (current.role.startsWith("heading") && current.name)
            return compactText(current.name, 60);
    }
    const first = node.children.find((child) => child.name || child.cells);
    return compactText(first?.name || first?.cells?.replace(/\[ref=[^\]]+\]/g, "") || "", 60);
}
/** Plain text of a subtree, used for record context and retrieval. */
export function recordText(node, max = 600) {
    const parts = [];
    let length = 0;
    const visit = (current) => {
        if (length >= max)
            return;
        const value = current.cells ? current.cells.replace(/\[ref=[^\]]+\]/g, "") : current.name;
        if (value) {
            parts.push(value);
            length += value.length + 1;
        }
        current.children.forEach(visit);
    };
    visit(node);
    return parts.join(" ").replace(/\s+/g, " ").slice(0, max);
}
/** Nearest enclosing record (card, list item, row, article). */
export function outlineRecord(node) {
    for (let current = node.parent; current; current = current.parent)
        if (current.record)
            return current;
    return undefined;
}
/** Depth-first iteration over the outline. */
export function* outlineNodes(root) {
    yield root;
    for (const child of root.children)
        yield* outlineNodes(child);
}
