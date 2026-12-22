// Synced from redom AgentTokenBudget.ts by scripts/sync-page-reader.mjs.
/** Tokenizer counts the actual serialized observation. Never infer token counts from character length. */
export async function fitObservationTokens(page, limit, counter, signal) {
    const fallback = (reason) => ({
        ...page,
        tokenUsage: { limit, exact: false, reason },
    });
    if (!counter)
        return fallback("TOKENIZER_UNAVAILABLE");
    // Leave space for tokenUsage metadata; character limits remain an independent hard bound.
    const available = Math.max(1, limit - 256);
    const candidate = (keep) => {
        if (keep >= page.nodes.length)
            return { ...page };
        const first = page.nodes[keep];
        return {
            ...page,
            nodes: page.nodes.slice(0, keep),
            truncated: true,
            ...(page.coverage ? {
                coverage: { ...page.coverage, complete: false },
            } : {}),
            truncationReasons: [
                ...new Set([...(page.truncationReasons || []), "tokens"]),
            ],
            nextOffset: first.order ?? keep,
            continuations: [
                { ref: first.ref || page.scopeRef, reason: "tokens" },
                ...(page.continuations || []),
            ].slice(0, 3),
        };
    };
    try {
        // Optional computed summaries must not consume the entire observation.
        // Measure every prefix in one tokenizer request; retain the largest that
        // leaves at least half the budget available for original page nodes.
        if (Array.isArray(page.numericColumns) && page.numericColumns.length) {
            const variants = page.numericColumns.map((_, index) => JSON.stringify({
                numericColumns: page.numericColumns.slice(0, index + 1),
            }));
            const measured = await counter(variants, signal);
            if (measured.exact && measured.counts) {
                let keep = 0;
                measured.counts.forEach((count, index) => {
                    if (count <= available / 2)
                        keep = index + 1;
                });
                if (keep < page.numericColumns.length) {
                    // A small budget must not erase the means to request computation.
                    // Preserve a compact column catalog before retaining detailed extrema.
                    const catalog = page.numericColumns.map((column) => ({
                        fieldPath: column.fieldPath,
                        prefix: column.prefix,
                        suffix: column.suffix,
                        compared: column.compared,
                        records: column.records,
                        ...(column.rankHint ? { rankHint: column.rankHint } : {}),
                    }));
                    const catalogCounts = await counter(catalog.map((_, index) => JSON.stringify({ numericColumns: catalog.slice(0, index + 1) })), signal);
                    let catalogKeep = 0;
                    if (catalogCounts.exact && catalogCounts.counts)
                        catalogCounts.counts.forEach((count, index) => {
                            if (count <= available / 2)
                                catalogKeep = index + 1;
                        });
                    page = {
                        ...page,
                        numericColumns: catalogKeep > keep
                            ? catalog.slice(0, catalogKeep)
                            : page.numericColumns.slice(0, keep),
                        numericColumnsOmitted: true,
                        numericScope: {
                            ...page.numericScope,
                            notice: "Detailed extrema were omitted for budget. Use page_rank with an observed fieldPath/prefix/suffix to compare the loaded collection, or increase the read budget. Returned text is a sample, not collection-wide ranking evidence.",
                        },
                    };
                }
            }
        }
        const fullCount = await counter([JSON.stringify(page)], signal);
        if (!fullCount.exact || !fullCount.counts)
            return fallback(fullCount.reason || "TOKENIZER_UNSUPPORTED");
        let modelId = fullCount.modelId;
        let fullTokens = fullCount.counts[0];
        if (fullTokens > available && page.table?.members?.length) {
            // The roster duplicates row identity for delivery auditing. It must not
            // displace the actual row values or leave a zero-progress continuation.
            page = {
                ...page,
                table: { ...page.table, members: undefined, membersTruncated: true },
            };
            const compactCount = await counter([JSON.stringify(page)], signal);
            if (!compactCount.exact || !compactCount.counts || compactCount.modelId !== modelId)
                return fallback("TOKENIZER_CHANGED_OR_UNAVAILABLE");
            fullTokens = compactCount.counts[0];
        }
        const finish = async (value, count) => {
            const output = {
                ...value,
                tokenUsage: {
                    limit,
                    exact: true,
                    modelId,
                    count,
                    countScope: "payloadWithoutUsage",
                    metadataReserve: 256,
                },
            };
            const measured = await counter([JSON.stringify(output)], signal);
            if (!measured.exact || !measured.counts || measured.modelId !== modelId)
                return fallback("TOKENIZER_CHANGED_OR_UNAVAILABLE");
            if (measured.counts[0] > limit)
                return {
                    ...candidate(0),
                    tokenUsage: {
                        limit,
                        exact: false,
                        reason: "BUDGET_TOO_SMALL_FOR_METADATA",
                    },
                };
            return output;
        };
        if (fullTokens > available && page.textPreview) {
            // A preview summarizes the same scoped content as the ordered nodes.
            // When both do not fit, preserve real nodes and their continuation over
            // duplicated preview prose; otherwise a tiny budget can return zero
            // nodes with nextOffset unchanged and make every later read repeat.
            const withoutPreview = { ...page, textPreviewOmitted: true };
            delete withoutPreview.textPreview;
            const compactCount = await counter([JSON.stringify(withoutPreview)], signal);
            if (!compactCount.exact || !compactCount.counts)
                return fallback(compactCount.reason || "TOKENIZER_UNSUPPORTED");
            page = withoutPreview;
            fullTokens = compactCount.counts[0];
            modelId = compactCount.modelId;
        }
        if (fullTokens <= available)
            return finish(page, fullTokens);
        // Batch alternatives to bound round trips; choose a prefix of original nodes, never rewritten text.
        let low = 0, high = page.nodes.length, best, bestCount = 0;
        for (let round = 0; round < 3; round++) {
            const sizes = [
                ...new Set([
                    low,
                    Math.floor(low + (high - low) / 4),
                    Math.floor(low + (high - low) / 2),
                    Math.floor(low + (3 * (high - low)) / 4),
                    high,
                ]),
            ];
            const pages = sizes.map(candidate);
            const result = await counter(pages.map((value) => JSON.stringify(value)), signal);
            if (!result.exact || !result.counts || result.modelId !== modelId)
                return fallback("TOKENIZER_CHANGED_OR_UNAVAILABLE");
            let nextHigh = high;
            for (let index = 0; index < sizes.length; index++) {
                if (result.counts[index] <= available) {
                    if (!best || sizes[index] >= low) {
                        best = pages[index];
                        bestCount = result.counts[index];
                        low = sizes[index];
                    }
                }
                else if (sizes[index] > low)
                    nextHigh = Math.min(nextHigh, sizes[index]);
            }
            high = nextHigh;
            if (high - low <= 1)
                break;
        }
        if (!best)
            return {
                ...candidate(0),
                tokenUsage: {
                    limit,
                    exact: false,
                    reason: "BUDGET_TOO_SMALL_FOR_METADATA",
                },
            };
        return finish(best, bestCount);
    }
    catch {
        if (signal?.aborted)
            throw Error("AGENT_CANCELLED");
        return fallback("TOKENIZER_UNAVAILABLE");
    }
}
