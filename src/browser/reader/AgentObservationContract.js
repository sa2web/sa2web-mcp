// Synced from redom AgentObservationContract.ts by scripts/sync-page-reader.mjs.
const CONTRACTS = {
    page_overview: { selection: "map", offsetUnit: "none" },
    page_find: { selection: "matches", offsetUnit: "match" },
    page_snapshot: { selection: "subtree", offsetUnit: "node" },
    page_retrieve: { selection: "ranked", offsetUnit: "none" },
    page_read: { selection: "content", offsetUnit: "character" },
    page_rank: { selection: "ranked", offsetUnit: "none" },
};
export function observationDescriptor(tool, args, scopeRef) {
    const parameters = {};
    // Bind continuations to the resolved root, not a selector that may resolve
    // to another element later. Target selectors remain filters inside that root.
    if (scopeRef)
        parameters[["page_find", "page_retrieve", "page_overview"].includes(tool) ? "scopeRef" : "ref"] = scopeRef;
    for (const key of ["selector", "query", "role", "memberRefs", "fieldPath", "prefix", "suffix", "direction"])
        if (args[key] !== undefined && args[key] !== null && args[key] !== "")
            parameters[key] = args[key];
    if (tool === "page_snapshot")
        parameters.depth = args.depth ?? 6;
    return { tool, parameters, ...CONTRACTS[tool],
        ...(tool === "page_read" && Array.isArray(args.memberRefs) ? { offsetUnit: "record" } : {}),
    };
}
/** Older fixtures/legacy readers retain their own API fields. All new public
 * reads carry a descriptor; this fallback never invents a role or selector.
 */
export function descriptorOf(page) {
    if (Object.prototype.hasOwnProperty.call(CONTRACTS, page.observation?.tool))
        return page.observation;
    const tool = page.readTool ||
        (page.mode === "full" ? "page_snapshot" : page.mode === "retrieval" ? "page_retrieve" :
            page.coverage?.kind === "overview" ? "page_overview" : undefined);
    if (!tool || !Object.prototype.hasOwnProperty.call(CONTRACTS, tool))
        return;
    const descriptor = observationDescriptor(tool, {
        selector: page.matches?.selector || page.filter,
        query: page.matches?.query,
        role: page.matches?.requestedRole || page.matches?.role || page.matches?.tag,
        depth: page.coverage?.depth,
    }, page.scopeRef);
    return descriptor;
}
/** Only these three views have numeric paging. Ranking and previews never
 * acquire a fabricated DOM offset. Parameters are copied as a unit.
 */
export function observationContinuation(page, offset) {
    const descriptor = descriptorOf(page);
    if (!descriptor || descriptor.offsetUnit === "none")
        return;
    return {
        tool: descriptor.tool,
        arguments: {
            ...descriptor.parameters, offset,
            ...(descriptor.tool === "page_find" ? { limit: Math.min(50, Math.max(1, page.nodes?.length || 20)) } :
                { tokenBudget: page.tokenUsage?.limit || (descriptor.tool === "page_read" ? 6000 : 3000) }),
        },
    };
}
/** A complete match set is not a complete original collection, and a map or
 * relevance ranking is never exhaustive. Context clipping has its own layer:
 * it must not claim that the model received the complete tool result.
 */
export function observationCoverage(page, contextClipped = false) {
    const descriptor = descriptorOf(page);
    const selective = descriptor?.selection === "map" || descriptor?.selection === "ranked";
    const sourceComplete = !selective && page.coverage?.complete === true &&
        !page.truncated && !page.scanLimited && !page.nextRead && !page.continuations?.length;
    return {
        ...page.coverage,
        domain: "loaded-dom",
        ...(descriptor ? { selection: descriptor.selection, offsetUnit: descriptor.offsetUnit } : {}),
        complete: sourceComplete && !contextClipped,
        ...(contextClipped ? { sourceComplete, contextComplete: false } : {}),
        ...(page.coverage?.exhausted !== undefined && contextClipped ? { exhausted: false } : {}),
    };
}
/** Identity of a paginated find, excluding the page size. Exact selector/tag
 * filters matter just as much as literal text and semantic roles.
 */
export function findEnumerationKey(page) {
    const descriptor = descriptorOf(page);
    const parameters = descriptor?.parameters || {};
    return JSON.stringify([page.scopeRef || parameters.scopeRef || "",
        parameters.selector || page.matches?.selector || "",
        parameters.role || page.matches?.requestedRole || page.matches?.role || page.matches?.tag || "",
        parameters.query || page.matches?.query || ""]);
}
