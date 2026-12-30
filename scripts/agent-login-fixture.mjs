import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

// The same tests can exercise a local sa_admin Vite build instead of this minimal login page.
const loginPage = `<!doctype html><body><script>
  const url = new URL(location.href);
  history.replaceState(null, "", "/agent/login");
  const did = localStorage.did ||= crypto.randomUUID();
  const credentials = url.hash ? { grant: url.hash.slice(7) } : Object.fromEntries(url.searchParams);
  fetch("/api/v1/agent/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ did, ...credentials })
  }).then(async response => {
    if (!response.ok) return;
    const session = await response.json();
    localStorage.accessToken = session.accessToken;
    localStorage.refreshToken = session.refreshToken;
    history.replaceState(null, "", "/app/index");
  });
</script></body>`;

async function servePage(path, response) {
  const dist = process.env.SA2_TEST_ADMIN_DIST;
  if (!dist) {
    response.writeHead(200, { "Content-Type": "text/html" }).end(path === "/agent/login" ? loginPage : "<body>Home</body>");
    return;
  }
  const asset = /^\/assets\/[\w.-]+$/.test(path);
  const mime = path.endsWith(".css") ? "text/css" : "application/javascript";
  const file = await readFile(join(dist, asset ? path : "index.html"));
  response.writeHead(200, { "Content-Type": asset ? mime : "text/html" }).end(file);
}

export async function startAgentSite(t, mode) {
  const id = randomUUID();
  const proof = randomBytes(32).toString("base64url");
  const grant = id + "." + randomBytes(32).toString("base64url");
  const clientId = randomUUID();
  const clientSecret = randomUUID();
  const sessions = new Set();
  const sensitive = [proof, grant, clientSecret];
  let boundDid;
  const state = {
    attempts: 0, successful: 0, denied: false, omitJwt: false, invalidBody: false,
    expireSession() { sessions.clear(); },
    containsSecret(text) { return sensitive.some(value => text.includes(value)); }
  };

  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://localhost").pathname;
    const cookies = new Set((request.headers.cookie || "").split("; "));
    const hasProof = cookies.has("sa_agent_" + id + "=" + proof);
    const loggedIn = !state.denied && (mode !== "DEVICE" || hasProof) &&
      [...sessions].some(jwt => cookies.has("JWT=" + jwt));
    const json = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    };
    response.setHeader("Content-Security-Policy", "default-src 'self' 'unsafe-inline' data: blob:; connect-src 'self'");
    if (path === "/") {
      if (!loggedIn) return response.writeHead(302, { Location: "/app/login" }).end();
      return response.writeHead(200, { "Content-Type": "text/html" })
        .end('<iframe id="rbi-frame" page-load="true" srcdoc="<p>Demo workspace</p>"></iframe>');
    }
    if (!path.startsWith("/api/")) {
      try {
        await servePage(path, response);
      } catch {
        response.writeHead(404).end();
      }
      return;
    }
    if (path === "/api/v1/agent/login" && request.method === "POST") {
      state.attempts++;
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      const matches = mode === "LEGACY"
        ? body.clientId === clientId && body.clientSecret === clientSecret && !body.grant
        : body.grant === grant && !body.clientSecret;
      if (!matches || !body.did || state.denied || (mode === "ONCE" && state.successful) ||
          (mode === "DEVICE" && boundDid && (body.did !== boundDid || !hasProof))) {
        return json(401, { code: "agent.grants.invalid" });
      }
      state.successful++;
      boundDid = body.did;
      const accessToken = randomUUID();
      const refreshToken = randomUUID();
      sensitive.push(accessToken, refreshToken);
      sessions.add(accessToken);
      const flags = "; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600";
      const setCookies = ["irrelevant=" + randomUUID() + flags];
      if (!state.omitJwt) setCookies.push("JWT=" + accessToken + flags);
      if (mode === "DEVICE") setCookies.push("sa_agent_" + id + "=" + proof + flags);
      response.setHeader("Set-Cookie", setCookies);
      if (state.invalidBody) return json(200, { message: "denied" });
      return json(200, { accessToken, refreshToken, user: { id: 1, type: "agent", username: "fixture" } });
    }
    if (path === "/api/v1/auth/systemInfo") return json(200, {});
    if (!loggedIn) return json(401, {});
    if (path === "/api/v1/auth/current") return json(200, { status: true, type: "agent", userId: "1" });
    if (path === "/api/v1/home/saas") return json(200, [{ saasList: [{ id: 7, saas: "fixture", name: "Demo", url: "https://example.test/" }] }]);
    if (path === "/api/v1/home/freebrowse") return json(200, { proxies: [] });
    if (path === "/api/v1/chat/agent/targets") return json(200, { users: [] });
    return json(200, []);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const suffix = mode === "LEGACY" ? "?" + new URLSearchParams({ clientId, clientSecret }) : "#grant=" + grant;
  return Object.assign(state, { url: origin + "/agent/login" + suffix });
}
