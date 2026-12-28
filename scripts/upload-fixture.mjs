import { createServer } from "node:http";

// Match the registry and multipart POST used by Web's ChangeEventProcessor.
const mirror = `<html ref="doc"><body ref="body">
  <input type="file" id="allowed" ref="a" multiple>
  <input type="file" id="blocked" ref="b">
  <input type="file" id="invalid" ref="c">
  <input type="file" id="silent" ref="d">
  <input type="file" id="failed" ref="e">
  <script>
    window.__reg__ = { getWidAndCid: input => ({wid:"frame", cid:input.id}) };
    document.addEventListener("change", ({target}) => {
      if (target.id === "silent") return;
      const form = new FormData();
      for (const file of target.files) form.append("uploads[]", file, file.name);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/nav/local/upload/" + crypto.randomUUID() + "/win/frame/" + target.id);
      xhr.send(form);
    });
  </script></body></html>`;

export async function startUploadMirror() {
  const accepted = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(request.url === "/mirror" ? mirror : '<iframe id="rbi-frame" src="/mirror"></iframe>');
      return;
    }
    const cid = request.url.split("/").pop();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = new Response(Buffer.concat(chunks), { headers: request.headers });
    const form = await body.formData();
    response.setHeader("Content-Type", "application/json");
    if (cid === "blocked") {
      response.statusCode = 403;
      response.end(JSON.stringify({ state: "blocked", message: "__i18n:dlpUploadBlocked__" }));
    } else if (cid === "invalid") {
      response.end("unexpected response");
    } else if (cid === "failed") {
      response.statusCode = 500;
      response.end(JSON.stringify({ state: "success" }));
    } else if (cid === "allowed") {
      for (const file of form.getAll("uploads[]")) {
        accepted.push({ name: file.name, data: Buffer.from(await file.arrayBuffer()) });
      }
      response.end(JSON.stringify({ state: "success" }));
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, accepted, origin: "http://127.0.0.1:" + server.address().port };
}
