// Synced from redom AgentSnapshot.ts by scripts/sync-page-reader.mjs.
import { agentSelectOptions, agentCheckedState, } from "./AgentFormControls.js";
const SKIP = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "INPUT",
    "TEXTAREA",
    "SELECT",
    "OPTION",
]);
// 可交互叶子节点可以折叠子文本；region/main/tabindex 容器必须继续遍历。
const LEAF_ROLES = new Set([
    "button",
    "link",
    "textbox",
    "searchbox",
    "checkbox",
    "radio",
    "combobox",
    "option",
    "slider",
    "switch",
    "tab",
    "menuitem",
    "img",
    "canvas",
    "video",
    "audio",
    "progressbar",
]);
const compact = (text, max = 180) => text.replace(/\s+/g, " ").trim().slice(0, max);
/** 一组短分类标题和大量链接通常是快速导航，不当作文章目录。 */
function navigationHeading(element, access) {
    if (element.closest("nav,header,footer,[role=navigation]"))
        return true;
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 5; depth++, parent = parent.parentElement) {
        if (["BODY", "HTML"].includes(parent.tagName))
            break;
        const headings = Array.from(parent.querySelectorAll("h1,h2,h3,h4"));
        if (headings.length >= 4 &&
            parent.querySelectorAll("a").length >= headings.length * 2 &&
            headings.every((heading) => compact(access.text(heading)).length <= 8))
            return true;
    }
    return false;
}
/** 仅用标准语义区域，不依赖站点域名、class 或标题关键词。 */
function regionOf(element) {
    const secondary = element.closest("aside,nav,header,footer,[role=complementary],[role=navigation],[role=banner],[role=contentinfo]");
    if (secondary)
        return ({
            ASIDE: "complementary",
            NAV: "navigation",
            HEADER: "banner",
            FOOTER: "contentinfo",
        }[secondary.tagName] || secondary.getAttribute("role"));
    if (element.closest("main,article,[role=main]"))
        return "main";
    return undefined;
}
/** 只有局部容器中唯一标题的文字才可绑定，避免把邻近条目的摘要串进来。 */
function headingExcerpt(element, name, access) {
    let group = element.parentElement;
    for (let depth = 0; group && depth < 4; depth++, group = group.parentElement) {
        if (["BODY", "HTML"].includes(group.tagName))
            break;
        if (group.querySelectorAll("h1,h2,h3,h4,h5,h6").length !== 1)
            break;
        if (group.querySelector("[contenteditable]"))
            return undefined;
        const text = compact(access.text(group), 500);
        const excerpt = compact(text.startsWith(name) ? text.slice(name.length) : text, 260);
        if (excerpt && excerpt !== name && excerpt.length >= 20)
            return excerpt;
    }
    return undefined;
}
export function collectAgentSnapshot(documents, access, options = {}) {
    const offset = Math.max(0, Math.floor(options.offset || 0));
    const limit = Math.min(1000, Math.max(1, Math.floor(options.limit || 200)));
    const nodes = [];
    let seen = 0, visited = 0, textSequence = 0, stopped = false;
    const outline = [];
    const controls = [];
    const controlElements = new Set();
    const advertisementGroups = new WeakMap();
    const advertisement = (element) => {
        const group = element.closest("li,article,section,[role=listitem]") ||
            element.parentElement;
        if (!group || ["BODY", "HTML"].includes(group.tagName))
            return false;
        if (advertisementGroups.has(group))
            return advertisementGroups.get(group);
        const labels = [
            group,
            ...Array.from(group.querySelectorAll("span,label,[aria-label]")).slice(0, 150),
        ];
        const found = labels.some((label) => !access.excluded(label) &&
            /^(sponsored|advertisement|advertisements|广告|推广)$/i.test((label.getAttribute("aria-label") ||
                (!label.children.length ? access.text(label) : "")).trim()));
        advertisementGroups.set(group, found);
        return found;
    };
    const content = [];
    let heading;
    let busy = false;
    const append = (node) => {
        if (seen++ < offset)
            return;
        if (nodes.length === limit) {
            stopped = true;
            return;
        }
        nodes.push(node);
    };
    const walk = (element, frame, suppressText = false) => {
        if (stopped)
            return;
        if (++visited > 10000) {
            stopped = true;
            return;
        }
        if (access.excluded(element))
            return;
        const role = access.role(element);
        if (element.getAttribute("aria-busy") === "true" || role === "progressbar")
            busy = true;
        const editable = element.getAttribute("contenteditable") === "true";
        const actionable = LEAF_ROLES.has(role) || editable;
        if (role === "heading") {
            const name = compact(access.text(element), 240);
            if (name) {
                heading = `t${++textSequence}`;
                append({
                    id: heading,
                    role,
                    name,
                    frame,
                    region: regionOf(element),
                    ...(advertisement(element) ? { advertisement: true } : {}),
                });
            }
            // 标题下的链接仍要有可点击 ref，只有已输出的普通文本需要去重。
            for (const child of Array.from(element.children))
                walk(child, frame, true);
            return;
        }
        if (actionable) {
            // 零尺寸的 submit 等控件不能让模型当成可点击按钮；可见 label 会单独获得 ref。
            if (!access.canClick(element))
                return;
            const field = element;
            const record = {
                ref: access.reference(element),
                role,
                name: compact(access.label(element)),
                lastAgentEdit: access.lastAgentEdit?.(element),
                ...agentSelectOptions(element, (node) => access.excluded(node)),
                ...(agentCheckedState(element) !== undefined
                    ? { checked: agentCheckedState(element) }
                    : {}),
                ...(["textbox", "searchbox", "combobox"].includes(role) || editable || access.privateInput(element)
                    ? { valueRedacted: true }
                    : {}),
                frame,
                region: regionOf(element),
            };
            if (heading)
                record.context = [heading];
            if (advertisement(element))
                record.advertisement = true;
            if (field.disabled)
                record.disabled = true;
            if (["checkbox", "radio"].includes(field.type))
                record.checked = field.checked;
            if (element.hasAttribute("aria-expanded"))
                record.expanded = element.getAttribute("aria-expanded") === "true";
            if (["INPUT", "TEXTAREA"].includes(element.tagName))
                record.inputType =
                    element.getAttribute("type") || element.tagName.toLowerCase();
            if (element.tagName === "A" && element.hasAttribute("href"))
                record.hasUrl = true;
            if (["IMG", "VIDEO", "AUDIO", "CANVAS"].includes(element.tagName))
                record.hasSource = true;
            append(record);
            // 语义节点已包含可见名称；不再次输出其子文本，也不读取编辑器内容。
            return;
        }
        if (SKIP.has(element.tagName))
            return;
        const directText = compact(Array.from(element.childNodes)
            .filter((node) => node.nodeType === 3)
            .map((node) => node.nodeValue || "")
            .join(" "), 240);
        const controlLabel = element.tagName === "LABEL" &&
            (element.hasAttribute("for") ||
                element.querySelector("input,textarea,select,[contenteditable]"));
        if (directText && !controlLabel && !suppressText)
            append({
                id: `t${++textSequence}`,
                role: "text",
                name: directText,
                frame,
                region: regionOf(element),
                ...(heading ? { context: [heading] } : {}),
            });
        for (const child of Array.from(element.children))
            walk(child, frame, suppressText);
        if (element.shadowRoot)
            for (const child of Array.from(element.shadowRoot.children))
                walk(child, frame, suppressText);
    };
    documents.forEach((doc, frame) => {
        heading = undefined;
        let roots;
        try {
            roots = options.filter
                ? Array.from(doc.querySelectorAll(options.filter))
                : [doc.body || doc.documentElement];
        }
        catch {
            throw new Error("AGENT_INVALID_SNAPSHOT_FILTER");
        }
        const selected = new Set(roots);
        // 避免 main 与 main article 同时匹配时遍历同一个子树两次。
        roots = roots.filter((root) => {
            for (let parent = root.parentElement; parent; parent = parent.parentElement)
                if (selected.has(parent))
                    return false;
            return true;
        });
        // 目录和正文摘要独立于节点分页收集，避免大站通用导航耗尽前 200 个节点。
        for (const root of roots) {
            // 常用控件独立于原始节点分页，避免正文表单被前置导航挤掉。
            const candidates = [
                root,
                ...Array.from(root.querySelectorAll("input,textarea,select,button,[role=button],[role=textbox],[role=searchbox],[role=combobox]")),
            ];
            const rankRegion = (element) => regionOf(element) === "main" ? 0 : regionOf(element) ? 2 : 1;
            candidates.sort((a, b) => rankRegion(a) - rankRegion(b));
            for (const candidate of candidates) {
                if (controls.length >= 80)
                    break;
                if (controlElements.has(candidate) ||
                    access.excluded(candidate) ||
                    !access.canClick(candidate))
                    continue;
                const role = access.role(candidate);
                if (![
                    "textbox",
                    "searchbox",
                    "button",
                    "combobox",
                    "checkbox",
                    "radio",
                ].includes(role))
                    continue;
                controlElements.add(candidate);
                controls.push({
                    ref: access.reference(candidate),
                    role,
                    name: compact(access.label(candidate)),
                    lastAgentEdit: access.lastAgentEdit?.(candidate),
                    ...agentSelectOptions(candidate, (node) => access.excluded(node)),
                    ...(agentCheckedState(candidate) !== undefined
                        ? { checked: agentCheckedState(candidate) }
                        : {}),
                    ...(["textbox", "searchbox", "combobox"].includes(role) || access.privateInput(candidate)
                        ? { valueRedacted: true }
                        : {}),
                    ...(candidate.tagName === "INPUT"
                        ? { inputType: candidate.type }
                        : {}),
                    frame,
                    region: regionOf(candidate),
                    ...(["checkbox", "radio"].includes(candidate.type)
                        ? { checked: candidate.checked }
                        : {}),
                    ...(candidate.hasAttribute("aria-expanded")
                        ? { expanded: candidate.getAttribute("aria-expanded") === "true" }
                        : {}),
                    ...(["INPUT", "TEXTAREA"].includes(candidate.tagName)
                        ? {
                            inputType: candidate.getAttribute("type") ||
                                candidate.tagName.toLowerCase(),
                        }
                        : {}),
                    ...(candidate.disabled
                        ? { disabled: true }
                        : {}),
                });
            }
            const hierarchy = [];
            const headings = [
                ...(root.matches("h1,h2,h3,h4,h5,h6") ? [root] : []),
                ...Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6")),
            ];
            for (const candidate of headings.slice(0, 300)) {
                if (access.excluded(candidate) || navigationHeading(candidate, access))
                    continue;
                const name = compact(access.text(candidate), 180);
                if (!name)
                    continue;
                const anchor = candidate.querySelector("a[href],[role=link]");
                const level = Number(candidate.tagName.slice(1));
                while (hierarchy.length &&
                    hierarchy[hierarchy.length - 1].level >= level)
                    hierarchy.pop();
                const section = hierarchy[hierarchy.length - 1]?.name;
                hierarchy.push({ level, name });
                outline.push({
                    frame,
                    level,
                    section,
                    region: regionOf(candidate),
                    excerpt: headingExcerpt(candidate, name, access),
                    name,
                    order: outline.length,
                    ...(advertisement(candidate) ? { advertisement: true } : {}),
                    ...(anchor && !access.excluded(anchor) && access.canClick(anchor)
                        ? { ref: access.reference(anchor) }
                        : {}),
                });
            }
            for (const paragraph of Array.from(root.querySelectorAll("p"))) {
                if (content.length >= 12)
                    break;
                if (access.excluded(paragraph) ||
                    paragraph.closest("nav,header,footer,aside,[role=navigation],[contenteditable]"))
                    continue;
                const text = compact(access.text(paragraph), 300);
                if (text.length >= 80 &&
                    !paragraph.querySelector("input,textarea,select") &&
                    !content.includes(text))
                    content.push(text);
            }
        }
        roots.forEach((root) => walk(root, frame));
    });
    return {
        // scope: "#rbi-frame",
        title: compact(documents[0]?.title || "", 200),
        // 预览预算优先保留主体，但 order 始终记录 DOM 中的原始顺序。
        outline: [...outline]
            .sort((a, b) => Number(!!a.advertisement) - Number(!!b.advertisement) ||
            (a.region === "main" ? 0 : a.region ? 2 : 1) -
                (b.region === "main" ? 0 : b.region ? 2 : 1) ||
            a.order - b.order)
            .slice(0, 80)
            .sort((a, b) => a.order - b.order),
        controls,
        content,
        nodes,
        ...(busy ? { busy: true } : {}),
        truncated: stopped,
        offset,
        ...(stopped ? { nextOffset: offset + nodes.length } : {}),
        ...(options.filter ? { filter: options.filter } : {}),
    };
}
/** 模型上下文使用紧凑行，避免每个节点重复 JSON 字段名；文本 id 不能用于点击。 */
export function snapshotLine(node) {
    const flags = Object.entries(node)
        .filter(([key, value]) => value !== undefined &&
        ![
            "name",
            "role",
            "ref",
            "id",
            "context",
            "frame",
            "depth",
            "order",
        ].includes(key))
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(" ");
    const indent = typeof node.depth === "number"
        ? "  ".repeat(Math.min(20, Math.max(0, node.depth))) + "- "
        : "";
    return `${indent}${node.role.toUpperCase()} ${node.ref ? `ref=${node.ref}` : `id=${node.id}`} ${JSON.stringify(node.name)}${node.context?.length ? ` context=[${node.context.join(",")}]` : ""}${node.frame ? ` frame=${node.frame}` : ""}${flags ? " " + flags : ""}`;
}
