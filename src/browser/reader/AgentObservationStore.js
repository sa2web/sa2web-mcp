// Synced from redom AgentObservationStore.ts by scripts/sync-page-reader.mjs.
export class AgentObservationStore {
    constructor() {
        this.sequence = 0;
        this.views = new Map();
        this.cursors = new Map();
        this.flush = () => { };
    }
    dispose() {
        this.state?.dispose();
        this.state = undefined;
        this.document = undefined;
        this.views.clear();
        this.cursors.clear();
        this.flush = () => { };
    }
    attach(doc) {
        if (this.document === doc)
            return this.state;
        this.state?.dispose();
        this.views.clear();
        this.cursors.clear();
        this.document = doc;
        const win = doc.defaultView;
        if (!win?.MutationObserver)
            return (this.state = undefined);
        const scopes = new Map();
        const watched = new WeakSet();
        const contains = (ancestor, node) => {
            let current = node;
            while (current) {
                if (ancestor.contains(current))
                    return true;
                const tree = current.getRootNode();
                current = tree instanceof win.ShadowRoot ? tree.host : null;
            }
            return false;
        };
        const invalidateAll = () => {
            for (const scope of scopes.values())
                scope.dirty = true;
        };
        const apply = (records) => {
            for (const scope of scopes.values()) {
                if (records.some((record) => {
                    const target = record.target;
                    const element = target.nodeType === 1
                        ? target
                        : target.parentElement;
                    // Global styles can change visibility outside their DOM ancestry.
                    const globalStyle = element?.closest("style,link[rel=stylesheet],head");
                    return (globalStyle ||
                        contains(scope.root, target) ||
                        contains(target, scope.root));
                }))
                    scope.dirty = true;
            }
        };
        const observer = new win.MutationObserver(apply);
        observer.observe(doc, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
        });
        const events = [
            "input",
            "change",
            "focusin",
            "focusout",
            "scroll",
            "pointerover",
        ];
        events.forEach((event) => doc.addEventListener(event, invalidateAll, true));
        win.addEventListener("resize", invalidateAll);
        const state = {
            observer,
            scopes,
            watched,
            dispose: () => {
                observer.disconnect();
                events.forEach((event) => doc.removeEventListener(event, invalidateAll, true));
                win.removeEventListener("resize", invalidateAll);
            },
        };
        // Flush synchronous mutations before comparing a version, rather than
        // waiting for the MutationObserver microtask to run.
        this.flush = () => apply(observer.takeRecords());
        return (this.state = state);
    }
    /** Open shadow roots are separate mutation trees, even inside the Web mirror. */
    watchShadow(root) {
        if (this.document !== root.ownerDocument)
            return;
        const state = this.state;
        if (!state || state.watched.has(root))
            return;
        state.observer.observe(root, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
        });
        state.watched.add(root);
    }
    stamp(root, documentId, scopeRef, fingerprint, force = false) {
        const state = this.attach(root.ownerDocument);
        this.flush();
        if (!state)
            return `${documentId}:${scopeRef}:${++this.sequence}`;
        let scope = state.scopes.get(root);
        if (!scope) {
            scope = { root, revision: ++this.sequence, dirty: true };
            state.scopes.set(root, scope);
            while (state.scopes.size > 32)
                state.scopes.delete(state.scopes.keys().next().value);
        }
        if (scope.dirty || force) {
            const next = fingerprint?.();
            if (next === undefined || next !== scope.fingerprint)
                scope.revision = ++this.sequence;
            scope.fingerprint = next;
            scope.dirty = false;
        }
        return `${documentId}:${scopeRef}:${scope.revision}`;
    }
    cached(key, stamp) {
        const entry = this.views.get(key);
        return entry?.stamp === stamp && Date.now() - entry.createdAt <= 1500
            ? structuredClone(entry.value)
            : undefined;
    }
    remember(key, stamp, value) {
        this.views.delete(key);
        this.views.set(key, {
            stamp,
            value: structuredClone(value),
            createdAt: Date.now(),
        });
        while (this.views.size > 16)
            this.views.delete(this.views.keys().next().value);
    }
    continue(tool, args) {
        if (!args.cursor) {
            // Autonomous callers see ref/offset only. Resolve an issued continuation
            // here instead of asking a language model to copy opaque state tokens.
            if (Number(args.offset) > 0 && args.ref && !args.version) {
                const issued = [...this.cursors.entries()]
                    .reverse()
                    .find(([, cursor]) => cursor.tool === tool &&
                    cursor.offset === Number(args.offset) &&
                    cursor.options.ref === args.ref &&
                    ["selector", "scopeSelector", "memberRefs"].every(key => JSON.stringify(cursor.options[key]) === JSON.stringify(args[key])) &&
                    (tool !== "page_snapshot" || (cursor.options.depth ?? 6) === (args.depth ?? 6)));
                if (issued)
                    return this.continue(tool, { ...args, cursor: issued[0] });
            }
            return args;
        }
        const cursor = this.cursors.get(String(args.cursor));
        if (!cursor || cursor.tool !== tool) {
            if (!/^cursor-[0-9]+$/.test(String(args.cursor)))
                throw Error("AGENT_INVALID_CURSOR: cursor is not an element ref. For a fresh read, send only ref and tokenBudget; omit cursor and version. For continuation, copy the returned nextRead object exactly.");
            throw Error("AGENT_OBSERVATION_CHANGED: The continuation expired. Start a fresh ref read without cursor, version or offset.");
        }
        for (const key of ["ref", "scopeRef", "scopeSelector", "selector", "depth"]) {
            if (args[key] !== undefined && args[key] !== cursor.options[key])
                throw Error("AGENT_CURSOR_SCOPE_MISMATCH");
        }
        return {
            ...cursor.options,
            ...args,
            offset: cursor.offset,
            cursor: args.cursor,
        };
    }
    validate(cursor, stamp) {
        if (cursor && this.cursors.get(String(cursor))?.stamp !== stamp)
            throw Error("AGENT_OBSERVATION_CHANGED");
    }
    next(tool, args, stamp, offset) {
        const id = `cursor-${++this.sequence}`;
        const { cursor: _cursor, since: _since, ...options } = args;
        this.cursors.set(id, { tool, stamp, options, offset });
        while (this.cursors.size > 64)
            this.cursors.delete(this.cursors.keys().next().value);
        return id;
    }
}
