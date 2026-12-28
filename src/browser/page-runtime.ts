import { AgentPerception } from "./reader/AgentPerception.js";
import { AgentPageReader } from "./reader/AgentPageReader.js";
import { collectAgentSnapshot } from "./reader/AgentSnapshot.js";
import { agentContentIsHidden } from "./reader/AgentVisibility.js";
import { agentPointerPosition, agentPointerTarget } from "./reader/AgentPointer.js";
import { isAgentEditable } from "./reader/AgentEditable.js";
import { resolveAgentSelector } from "./reader/AgentSelectors.js";
import { agentScrollTarget } from "./reader/AgentScrollTarget.js";
import { isAssociatedSearchSubmit, isSingleFieldEnterForm, relatedQueryGroup } from "./reader/AgentSearchTargets.js";
import { assertAgentFieldKey, canSendCanvasKey, dispatchAgentKey } from "./reader/AgentKeyboard.js";

/** Runs only inside the filtered RBI frame. Reuses DOM readers, never the Web app's Agent client. */
export class PageRuntime {
  private readonly access = {
    documents: () => this.documents(),
    element: (ref: unknown) => this.element(ref),
    excluded: (element: Element) => this.excluded(element),
    privateInput: (element: Element) => this.privateInput(element),
    reference: (element: Element) => this.reference(element),
    role: (element: Element) => this.role(element),
    label: (element: Element) => this.label(element),
    text: (element: Element) => this.text(element),
    canClick: (element: Element) => !!agentPointerTarget(element, node => this.excluded(node))
  };
  private readonly perception = new AgentPerception(this.access);
  private readonly reader = new AgentPageReader(this.access, undefined, undefined);
  private keyboardCanvas?: HTMLCanvasElement;
  private readonly clearOnPointer = () => this.resetKeyboardTarget();
  private readonly preparedFields = new WeakMap<Element, string>();

  documents(): Document[] {
    const documents: Document[] = [];
    const visit = (doc: Document) => {
      if (!doc.documentElement?.hasAttribute("ref")) return;
      documents.push(doc);
      for (const scope of this.scopes(doc)) {
        for (const frame of scope.querySelectorAll<HTMLIFrameElement>("iframe,frame")) {
          if (this.excluded(frame)) continue;
          try { if (frame.contentDocument) visit(frame.contentDocument); } catch { /* Same-origin mirror only. */ }
        }
      }
    };
    visit(document);
    if (!documents.length) throw new Error("AGENT_WEB_PAGE_NOT_READY");
    return documents;
  }

  private scopes(doc: Document): Array<Document | ShadowRoot> {
    const scopes: Array<Document | ShadowRoot> = [doc];
    for (const scope of scopes) {
      for (const element of scope.querySelectorAll("*")) {
        if (element.shadowRoot && !this.excluded(element)) scopes.push(element.shadowRoot);
      }
    }
    return scopes;
  }

  excluded(element: Element): boolean {
    if (!element.hasAttribute("ref") || element.matches("script,style,noscript,template")) return true;
    for (let current: Element | null = element; current;) {
      if (agentContentIsHidden(current)) return true;
      const root = current.getRootNode();
      current = root.nodeType === 11 ? (root as ShadowRoot).host : null;
    }
    return false;
  }

  private privateInput(element: Element): boolean {
    return element.getAttribute("type")?.toLowerCase() === "password" ||
      /password|one-time-code|cc-number/i.test(element.getAttribute("autocomplete") ?? "");
  }

  reference(element: Element): string {
    const ref = element.getAttribute("ref")?.trim();
    if (!ref) throw new Error("AGENT_REF_UNAVAILABLE");
    return ref;
  }

  element(ref: unknown): Element {
    if (typeof ref !== "string" || !ref) throw new Error("AGENT_STALE_REF_TAKE_SNAPSHOT");
    let match: Element | undefined;
    for (const doc of this.documents()) {
      for (const scope of this.scopes(doc)) {
        for (const candidate of scope.querySelectorAll(`[ref="${CSS.escape(ref)}"]`)) {
          if (this.excluded(candidate)) continue;
          if (match) throw new Error("AGENT_AMBIGUOUS_REF");
          match = candidate;
        }
      }
    }
    if (!match?.isConnected) throw new Error("AGENT_STALE_REF_TAKE_SNAPSHOT");
    return match;
  }

  text(root: Element): string {
    let result = "";
    let visited = 0;
    const visit = (node: Node) => {
      if (++visited > 2000 || result.length > 12000) return;
      if (node.nodeType === 3) { result += ` ${node.nodeValue ?? ""}`; return; }
      if (node.nodeType !== 1) return;
      const element = node as Element;
      if (this.excluded(element) || this.privateInput(element) ||
          element.matches("input,textarea,select,option,[contenteditable]:not([contenteditable=false])")) return;
      for (const child of [...element.childNodes, ...(element.shadowRoot?.childNodes ?? [])]) visit(child);
    };
    visit(root);
    return result.replace(/\s+/g, " ").trim().slice(0, 12000);
  }

  label(element: Element): string {
    const explicit = element.getAttribute("aria-label") || element.getAttribute("alt");
    if (explicit) return explicit.slice(0, 300);
    if (isAgentEditable(element) || element.matches("select")) {
      const labels = (element as HTMLInputElement).labels;
      return (labels ? [...labels].filter(label => !this.excluded(label)).map(label => this.text(label)).join(" ") : "") ||
        element.getAttribute("placeholder") || element.getAttribute("aria-placeholder") || "";
    }
    return this.text(element).slice(0, 300);
  }

  role(element: Element): string {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit;
    if (element.tagName === "INPUT") {
      const type = (element as HTMLInputElement).type;
      return ["checkbox", "radio"].includes(type) ? type : ["submit", "button", "reset"].includes(type) ? "button" : "textbox";
    }
    const roles: Record<string, string> = {
      A: "link", BUTTON: "button", TEXTAREA: "textbox", SELECT: "combobox", OPTION: "option",
      IMG: "img", CANVAS: "canvas", UL: "list", OL: "list", LI: "listitem",
      H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading"
    };
    return roles[element.tagName] ?? (isAgentEditable(element) ? "textbox" : "generic");
  }

  verifyName(element: Element, expected: unknown): void {
    if (typeof expected !== "string") return;
    const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
    const actual = normalize(this.label(element));
    const wanted = normalize(expected);
    if (actual !== wanted && !(wanted.endsWith("…") && actual.startsWith(wanted.slice(0, -1)))) {
      throw new Error("AGENT_TARGET_IDENTITY_MISMATCH");
    }
  }

  /** The isolated screenshot viewer renders only the main mirror. Resolve locally
   * first so a missing, ambiguous or private crop never becomes a viewport request. */
  screenshotTarget(args: Record<string, unknown>): Element {
    if (!document.documentElement.hasAttribute("ref") || !document.body) throw new Error("AGENT_WEB_PAGE_NOT_READY");
    let target: Element | undefined;
    if (typeof args.selector === "string") {
      const result = resolveAgentSelector(document.body, args.selector, this.access.excluded);
      if (result.limited || result.elements.size > 1) throw new Error("AGENT_SCREENSHOT_AMBIGUOUS");
      [target] = result.elements;
      if (target && document.querySelectorAll(`[ref="${CSS.escape(this.reference(target))}"]`).length !== 1) {
        throw new Error("AGENT_SCREENSHOT_AMBIGUOUS");
      }
    } else if (typeof args.ref === "string") {
      const matches = document.querySelectorAll(`[ref="${CSS.escape(args.ref)}"]`);
      if (matches.length > 1) throw new Error("AGENT_SCREENSHOT_AMBIGUOUS");
      target = matches[0];
    } else {
      return document.documentElement;
    }
    if (!target) throw new Error("AGENT_SCREENSHOT_TARGET_MISSING");
    if (this.excluded(target) || !target.getClientRects().length) throw new Error("AGENT_SCREENSHOT_TARGET_HIDDEN");
    return target;
  }

  resetKeyboardTarget(): void {
    this.keyboardCanvas?.ownerDocument.removeEventListener("pointerdown", this.clearOnPointer, true);
    this.keyboardCanvas = undefined;
  }

  rememberCanvas(element: Element): void {
    if (element.tagName !== "CANVAS" || !element.isConnected) return;
    this.resetKeyboardTarget();
    this.keyboardCanvas = element as HTMLCanvasElement;
    element.ownerDocument.addEventListener("pointerdown", this.clearOnPointer, { once: true, capture: true });
  }

  /** Check identity and dispatch in the same turn so a focus change cannot
   * redirect a shortcut to a different field or the outer Web toolbar. */
  pressCanvasKey(element: Element, key: string): void {
    const canvas = element as HTMLElement;
    if (!canvas.ownerDocument.hasFocus() || !canSendCanvasKey(canvas, this.keyboardCanvas) ||
        !agentPointerPosition(canvas, this.access.excluded)) {
      throw new Error("AGENT_CANVAS_FOCUS_REQUIRED");
    }
    dispatchAgentKey(canvas, key);
  }

  private fieldValue(element: Element): string {
    return "value" in element ? String(element.value) : element.textContent ?? "";
  }

  rememberEdit(element: Element): void {
    if (element.isConnected && !this.privateInput(element)) this.preparedFields.set(element, this.fieldValue(element));
  }

  private checkSearch(field: Element, args: Record<string, unknown>): void {
    if (isSingleFieldEnterForm(field)) throw new Error("AGENT_SEARCH_REQUIRES_ENTER");
    const submit = this.element(args.submitRef);
    if (!["button", "link"].includes(this.role(submit)) || submit.matches(":disabled,[aria-disabled=true]")) {
      throw new Error("AGENT_SEARCH_SUBMIT_REQUIRED");
    }
    if (!isAssociatedSearchSubmit(field, submit)) throw new Error("AGENT_SEARCH_SUBMIT_UNRELATED");
    const group = relatedQueryGroup(field, this.access.excluded);
    if (!group || group.fields.length <= 1 || !group.actions.includes(submit)) return;
    const prepared = group.fields.some(node => this.preparedFields.has(node) &&
      this.preparedFields.get(node) === this.fieldValue(node));
    if (args.text !== undefined || !prepared) throw new Error("AGENT_SEARCH_REQUIRES_PREPARED_FORM");
  }

  prepare(name: string, args: Record<string, unknown>): Element {
    if (name === "scroll" && !(args.intoView && args.ref)) {
      const scope = args.ref === undefined ? undefined : this.element(args.ref);
      return agentScrollTarget(scope?.ownerDocument ?? document, scope, Number(args.x) || 0, Number(args.y), this.access.excluded);
    }
    const element = this.element(args.ref);
    if (name === "scroll") return element;
    this.verifyName(element, args.expectedName);
    if (element.matches(":disabled,[aria-disabled=true]")) throw new Error("AGENT_CONTROL_DISABLED");
    if (name === "press_key") {
      if (element.tagName === "CANVAS") return element;
      this.resetKeyboardTarget();
      assertAgentFieldKey(String(args.key));
    }
    if (["input", "paste", "press_key", "search"].includes(name) &&
        (!isAgentEditable(element) || element.matches("[readonly]"))) throw new Error("AGENT_ELEMENT_NOT_EDITABLE");
    if (name === "drag") {
      const hasTarget = typeof args.toRef === "string";
      const hasOffset = args.dx !== undefined || args.dy !== undefined;
      if (hasTarget === hasOffset || args.toRef === args.ref || args.toExpectedName !== undefined && !hasTarget) {
        throw new Error("AGENT_INVALID_ARGUMENT");
      }
      const destination = hasTarget ? this.element(args.toRef) : undefined;
      if (destination) this.verifyName(destination, args.toExpectedName);
      for (const endpoint of [element, destination]) {
        for (let parent = endpoint, depth = 0; parent && depth < 6; parent = parent.parentElement ?? undefined, depth++) {
          if (/captcha|turnstile|验证码|人机验证|slide to verify|drag the slider/i.test(
            `${parent.id} ${parent.getAttribute("class")} ${this.label(parent)}`
          )) throw new Error("AGENT_HUMAN_VERIFICATION_REQUIRED");
        }
      }
    }
    if (name === "search") this.checkSearch(element, args);
    return element;
  }

  async read(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (name === "page_rank") return this.reader.observe(name, args);
    if (name.startsWith("page_")) return this.perception.execute(name, args);
    if (name === "snapshot") return collectAgentSnapshot(this.documents(), this.access, args);
    if (name === "dom") {
      let remaining = 1000;
      const simplify = (node: Node, depth: number): unknown => {
        if (--remaining < 0 || depth > 10) return undefined;
        if (node.nodeType === 3) return node.nodeValue?.trim().slice(0, 300);
        if (node.nodeType !== 1 || this.excluded(node as Element) || this.privateInput(node as Element)) return undefined;
        const element = node as Element;
        return {
          tag: element.tagName.toLowerCase(), ref: this.reference(element), role: this.role(element),
          name: this.label(element),
          children: isAgentEditable(element) || element.matches("input,textarea,select") ? undefined :
            [...element.childNodes, ...(element.shadowRoot?.childNodes ?? [])].map(child => simplify(child, depth + 1)).filter(Boolean)
        };
      };
      return { documents: this.documents().map(doc => simplify(doc.documentElement, 0)), truncated: remaining < 0 };
    }
    throw new Error("AGENT_UNKNOWN_TOOL");
  }
}

const state = window as unknown as Record<symbol, PageRuntime>;
state[Symbol.for("@sa2web/mcp/page-runtime")] ??= new PageRuntime();
