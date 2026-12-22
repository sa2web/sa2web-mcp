// Synced from redom AgentPageIndex.ts by scripts/sync-page-reader.mjs.
import { agentSearchTerms, normalizeAgentText } from "./AgentTextMatch.js";
const ACTIONS = new Set([
    "link",
    "button",
    "textbox",
    "searchbox",
    "combobox",
    "checkbox",
    "radio",
]);
// Unicode words for spaced scripts and bigrams for unspaced ones (CJK, Thai…),
// so lexical ranking works for every page language without a dictionary.
const terms = agentSearchTerms;
/** Build searchable text while keeping each node attached to its real ancestry. */
function createChunks(nodes, byRef, requestedRole) {
    const parents = new Set(nodes.map((node) => node.parentRef));
    const headingByParent = new Map();
    const children = new Map();
    for (const node of nodes) {
        if (!node.parentRef)
            continue;
        const siblings = children.get(node.parentRef) || [];
        siblings.push(node);
        children.set(node.parentRef, siblings);
    }
    // A role can identify a content container, not just a leaf/control. Build its
    // bounded search text from already-filtered descendants; never re-read raw DOM
    // or include every layout wrapper as another embedding of the same content.
    const containerText = (node) => {
        const parts = [];
        const pending = [...(children.get(node.ref) || [])].reverse();
        const seen = new Set([node.ref]);
        let length = 0;
        while (pending.length && seen.size < 256 && length < 1000) {
            const child = pending.pop();
            if (seen.has(child.ref))
                continue;
            seen.add(child.ref);
            const descendants = children.get(child.ref) || [];
            if (!descendants.length) {
                const text = (child.text || child.name || "").slice(0, 1000 - length);
                if (text) {
                    parts.push(text);
                    length += text.length + 1;
                }
            }
            else {
                pending.push(...descendants.slice().reverse());
            }
        }
        return parts.join(" ");
    };
    return nodes
        .filter((node) => {
        // Explicit role queries may address unnamed semantic containers. Other
        // queries keep the compact control/leaf index, with wrappers as context.
        if (node.role === requestedRole || node.recordRef === node.ref)
            return true;
        if (!node.name && !node.text)
            return false;
        return ACTIONS.has(node.role) || node.actionable === true ||
            node.role === "heading" || !parents.has(node.ref);
    })
        .map((node) => {
        const context = [];
        let parent = node.parentRef;
        const seen = new Set();
        const record = node.recordRef ? byRef.get(node.recordRef) : undefined;
        if (record && record.ref !== node.ref && record.name)
            context.push(record.name.slice(0, 240));
        while (parent && !seen.has(parent) && context.length < 6) {
            seen.add(parent);
            const ancestor = byRef.get(parent);
            if (!ancestor)
                break;
            if (ancestor.contextLabel && !context.includes(ancestor.contextLabel))
                context.unshift(ancestor.contextLabel);
            parent = ancestor.parentRef;
        }
        // Bind a heading only to its semantic siblings, not nearby page content.
        if (node.role === "heading")
            headingByParent.set(node.parentRef || "", node.name);
        const heading = headingByParent.get(node.parentRef || "");
        if (heading && heading !== node.name)
            context.push(heading);
        const labels = [...new Set(context)].slice(-6);
        const content = node.role === requestedRole && parents.has(node.ref)
            ? [node.text || node.name, containerText(node)].filter(Boolean).join(" ")
            : node.text || node.name;
        const text = [node.role, ...labels, node.domId || "",
            ...Object.values(node.attributes || {}), content]
            .join(" ")
            .slice(0, 1200);
        const tokens = terms(text);
        const termCounts = new Map();
        for (const term of tokens)
            termCounts.set(term, (termCounts.get(term) || 0) + 1);
        return { node, context: labels, text, tokens, termCounts };
    });
}
/** Apply a BM25-style lexical score before semantic ranking. */
function scoreLexically(chunks, query) {
    const queryTerms = [...new Set(terms(query))];
    const averageLength = chunks.reduce((sum, chunk) => sum + chunk.tokens.length, 0) /
        Math.max(1, chunks.length);
    const frequencies = new Map(queryTerms.map((term) => [
        term,
        chunks.filter((chunk) => chunk.termCounts.has(term)).length,
    ]));
    const normalizedQuery = normalizeAgentText(query);
    return chunks.map((chunk) => {
        let score = 0;
        for (const term of queryTerms) {
            const frequency = chunk.termCounts.get(term) || 0;
            const documentFrequency = frequencies.get(term) || 0;
            const idf = Math.log(1 +
                (chunks.length - documentFrequency + 0.5) / (documentFrequency + 0.5));
            const lengthNormalization = frequency +
                1.2 *
                    (0.25 + (0.75 * chunk.tokens.length) / Math.max(1, averageLength));
            score += (idf * frequency * 2.2) / lengthNormalization;
        }
        if (normalizeAgentText(chunk.text).includes(normalizedQuery))
            score += 3;
        return { ...chunk, lexical: score };
    });
}
/** Add a bounded ancestor path and only controls related to the selected node. */
function selectRelatedNodes(nodes, ranked, byRef) {
    const selected = new Set();
    for (const hit of ranked) {
        selected.add(hit.ref);
        let parent = byRef.get(hit.ref)?.parentRef;
        for (let depth = 0; parent && depth < 8; depth++) {
            selected.add(parent);
            parent = byRef.get(parent)?.parentRef;
        }
        const target = byRef.get(hit.ref);
        // Related controls share the real parent; nearby unrelated buttons are omitted.
        nodes
            .filter((node) => node.parentRef === target.parentRef &&
            (ACTIONS.has(node.role) || node.role === "heading"))
            .slice(0, 8)
            .forEach((node) => selected.add(node.ref));
        nodes
            .filter((node) => node.parentRef === hit.ref)
            .slice(0, 8)
            .forEach((node) => selected.add(node.ref));
    }
    // Keep a small number of descendant controls with each selected heading.
    const selectedHeadings = nodes.filter((node) => selected.has(node.ref) && node.role === "heading");
    for (const heading of selectedHeadings) {
        let controls = 0;
        for (const node of nodes) {
            if (!ACTIONS.has(node.role))
                continue;
            const path = [];
            let parent = node.parentRef;
            for (let depth = 0; parent && depth < 4; depth++) {
                if (parent === heading.ref) {
                    selected.add(node.ref);
                    path.forEach((ref) => selected.add(ref));
                    controls++;
                    break;
                }
                path.push(parent);
                parent = byRef.get(parent)?.parentRef;
            }
            if (controls >= 4)
                break;
        }
    }
    return selected;
}
const cosine = (left, right) => {
    if (left.length !== right.length)
        return 0;
    let dot = 0, a = 0, b = 0;
    left.forEach((value, index) => {
        dot += value * right[index];
        a += value * value;
        b += right[index] * right[index];
    });
    return a && b ? dot / Math.sqrt(a * b) : 0;
};
/** Ephemeral per-document retrieval. Only filtered PageReader nodes enter here.
 * Live refs are rebuilt on every read; vectors are reused only for unchanged text.
 */
export class AgentPageIndex {
    constructor(embed) {
        this.embed = embed;
        this.documentId = "";
        this.vectors = new Map();
        this.queries = new Map();
        this.embeddingIdentity = "";
        this.unavailableUntil = 0;
    }
    async retrieve(source, query, role, limit, signal) {
        if (source.documentId !== this.documentId) {
            this.documentId = source.documentId;
            this.vectors.clear();
            this.queries.clear();
            this.embeddingIdentity = "";
        }
        const byRef = new Map(source.nodes.map((node) => [node.ref, node]));
        // Build page-local chunks and refresh the text cache before ranking.
        const chunks = createChunks(source.nodes, byRef, role);
        const activeTexts = new Set(chunks.map((chunk) => chunk.text));
        for (const text of this.vectors.keys())
            if (!activeTexts.has(text))
                this.vectors.delete(text);
        // First rank by exact words and phrases; semantic retrieval supplements it.
        const lexical = scoreLexically(chunks, query);
        const eligible = lexical.filter((chunk) => !role || chunk.node.role === role ||
            (role === "listitem" && chunk.node.recordRef === chunk.node.ref));
        const lexicalRanked = eligible
            .filter((chunk) => chunk.lexical > 0)
            .sort((a, b) => b.lexical - a.lexical);
        let semanticReason = this.embed
            ? "EMBEDDING_COOLDOWN"
            : "EMBEDDING_UNSUPPORTED";
        let embeddedNow = 0;
        if (this.embed && Date.now() >= this.unavailableUntil) {
            // Prioritize lexical candidates, then sample the page across its full extent.
            // Bounded incremental work avoids embedding thousands of nodes on every turn.
            const diverse = Array.from({ length: Math.min(256, eligible.length) }, (_, index) => eligible[Math.floor((index * eligible.length) / Math.min(256, eligible.length))]);
            const wanted = [
                ...new Set([
                    ...lexicalRanked.slice(0, 24).map((chunk) => chunk.text),
                    ...diverse.map((chunk) => chunk.text),
                ]),
            ]
                .slice(0, 256)
                .filter((text) => !this.vectors.has(text))
                .slice(0, 63);
            const input = [...(!this.queries.has(query) ? [query] : []), ...wanted];
            semanticReason = "";
            for (let offset = 0; offset < input.length; offset += 32) {
                if (signal?.aborted)
                    throw new Error("AGENT_CANCELLED");
                let result;
                try {
                    result = await this.embed(input.slice(offset, offset + 32), signal);
                }
                catch (cause) {
                    if (signal?.aborted)
                        throw cause;
                    result = { available: false, reason: "EMBEDDING_UNAVAILABLE" };
                }
                if (!result.available ||
                    !result.vectors ||
                    result.vectors.length !== input.slice(offset, offset + 32).length) {
                    semanticReason = result.reason || "EMBEDDING_INVALID_RESPONSE";
                    this.unavailableUntil = Date.now() + 30000;
                    break;
                }
                const dimension = result.vectors[0]?.length;
                if (!dimension ||
                    result.vectors.some((vector) => vector.length !== dimension ||
                        vector.some((value) => !Number.isFinite(value)))) {
                    semanticReason = "EMBEDDING_INVALID_RESPONSE";
                    this.unavailableUntil = Date.now() + 30000;
                    break;
                }
                const identity = `${result.modelId || "configured"}:${dimension}`;
                if (identity !== this.embeddingIdentity) {
                    this.vectors.clear();
                    this.queries.clear();
                    this.embeddingIdentity = identity;
                }
                input.slice(offset, offset + 32).forEach((text, index) => {
                    if (text === query)
                        this.queries.set(text, result.vectors[index]);
                    if (activeTexts.has(text)) {
                        this.vectors.set(text, result.vectors[index]);
                        embeddedNow++;
                    }
                });
            }
        }
        // Keep both caches bounded. They are never persisted or shared across pages.
        while (this.vectors.size > 256)
            this.vectors.delete(this.vectors.keys().next().value);
        while (this.queries.size > 8)
            this.queries.delete(this.queries.keys().next().value);
        const queryVector = this.queries.get(query);
        const semanticRanked = queryVector
            ? eligible
                .map((chunk) => ({
                ...chunk,
                semantic: this.vectors.has(chunk.text)
                    ? cosine(queryVector, this.vectors.get(chunk.text))
                    : 0,
            }))
                .filter((chunk) => chunk.semantic > 0)
                .sort((a, b) => b.semantic - a.semantic)
            : [];
        const lexicalPositions = new Map(lexicalRanked.map((chunk, index) => [chunk.node.ref, index]));
        const semanticPositions = new Map(semanticRanked.map((chunk, index) => [chunk.node.ref, index]));
        // Small standalone numerals usually express a requested count, not an
        // entity ID. Never boost arbitrary titles containing the digit as a substring.
        const identifiers = (query.toLocaleLowerCase().match(/[a-z0-9_-]*\d[a-z0-9_-]*/g) || []).filter((value) => /[a-z_-]/.test(value) ? value.length >= 2 : value.length >= 4);
        const identifierPatterns = identifiers.map((value) => new RegExp(`(?:^|[^a-z0-9_-])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^a-z0-9_-])`, "i"));
        const scored = eligible
            .map((chunk) => {
            const lex = lexicalPositions.get(chunk.node.ref), sem = semanticPositions.get(chunk.node.ref);
            // RRF combines ranks, not incompatible raw BM25/cosine scales.
            const exactEntity = identifierPatterns.some((pattern) => pattern.test(chunk.node.text || chunk.node.name));
            const score = (lex === undefined ? 0 : 1 / (60 + lex + 1)) +
                (sem === undefined ? 0 : 1 / (60 + sem + 1)) +
                (exactEntity ? 0.04 : 0);
            return {
                ref: chunk.node.ref,
                role: chunk.node.role,
                score,
                lexicalScore: chunk.lexical,
                semanticScore: semanticRanked.find((value) => value.node.ref === chunk.node.ref)?.semantic,
                exactEntity,
                name: chunk.node.name,
                ...(chunk.node.recordRef ? { recordRef: chunk.node.recordRef } : {}),
                ...(chunk.node.collectionRef ? { collectionRef: chunk.node.collectionRef } : {}),
                ...(chunk.context.length ? { context: chunk.context } : {}),
            };
        })
            .filter((chunk) => chunk.score > 0)
            .sort((a, b) => b.score - a.score);
        // Heading/link/text wrappers can describe the very same control. Collapse
        // only identical names on one ancestor path; same-named sibling records or
        // fields in different forms remain independent candidates.
        const ranked = [];
        const isAncestor = (ancestor, descendant) => {
            const seen = new Set();
            let parent = byRef.get(descendant)?.parentRef;
            while (parent && !seen.has(parent)) {
                if (parent === ancestor)
                    return true;
                seen.add(parent);
                parent = byRef.get(parent)?.parentRef;
            }
            return false;
        };
        for (const candidate of scored) {
            const duplicate = ranked.findIndex(existing => existing.name.trim() === candidate.name.trim() &&
                (isAncestor(existing.ref, candidate.ref) || isAncestor(candidate.ref, existing.ref)));
            if (duplicate >= 0) {
                if (ACTIONS.has(candidate.role) && !ACTIONS.has(ranked[duplicate].role))
                    ranked[duplicate] = candidate;
                continue;
            }
            if (ranked.length < limit)
                ranked.push(candidate);
        }
        // Return matches with a small amount of real DOM context for action planning.
        const selected = selectRelatedNodes(source.nodes, ranked, byRef);
        return {
            nodes: source.nodes
                .filter((node) => selected.has(node.ref))
                .map(({ text, contextLabel: _label, ...node }) => text && text !== node.name ? { ...node, excerpt: text } : node),
            retrieval: {
                query,
                role,
                candidates: ranked,
                method: semanticRanked.length ? "hybrid" : "lexical-structure",
                embeddingModel: this.embeddingIdentity || undefined,
                semanticReason: semanticReason || undefined,
                indexedBlocks: chunks.length,
                embeddedBlocks: chunks.filter((chunk) => this.vectors.has(chunk.text))
                    .length,
                embeddedNow,
                semanticCoveragePartial: chunks.some((chunk) => !this.vectors.has(chunk.text)),
                note: "Relevance does not prove popularity, ranking or action success. Candidate refs are valid only for the current document.",
            },
        };
    }
}
