import http from "node:http";

// Simulate the ordinary Web menu and Engine preview. No Agent RPC is available.
const shell = `<html><body>
  OUTSIDE_SECRET
  <form onsubmit="event.preventDefault();window.navigated=this.querySelector('input').value">
    <input id="url-bar" data-sa-page-url="available" value="https://draft.example.test/">
  </form>
  <button id="btn-back">Back</button><button id="btn-forward">Forward</button><button id="btn-reload">Reload</button>
  <button id="browser-screenshot">Screenshot</button>
  <iframe id="rbi-frame" src="/mirror" style="width:1000px;height:900px"></iframe>
  <script>
    Object.defineProperty(window,"saBrowserMcp",{get(){throw Error("BUILTIN_MCP_MUST_NOT_BE_USED")}});
    window.captures = [];
    window.actions = [];
    const address = document.querySelector("#url-bar");
    window.committedUrl = "https://shop.example.test/products?id=2#details";
    window.urlReads = 0;
    window.setProtected = protectedPage => {
      address.dataset.saPageUrl = protectedPage ? "protected" : "available";
      window.dispatchEvent(new Event("sa-page-url-policy"));
    };
    address.addEventListener("sa-read-page-url", event => {
      window.urlReads++;
      event.detail.result = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (window.urlError) reject(Error(window.urlError));
          else resolve({ url: window.committedUrl });
        }, window.urlDelay ?? 0);
        event.detail.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      });
    });
    address.form.addEventListener("submit", () => {
      window.committedUrl = address.value;
      window.setProtected(address.value === "https://protected.example.test/");
    });
    for (const button of document.querySelectorAll('[id^=btn-]')) button.onclick = () => actions.push(button.id);
    document.querySelector("#browser-screenshot").onclick = () => {
      const dialog = document.createElement("dialog");
      dialog.id = "screenshot-dialog";
      dialog.innerHTML = '<form><input id="screenshot-selector"><button type=submit>Capture</button></form><a hidden download="screenshot.png"></a><div role="status"></div>';
      dialog.onclose = () => dialog.remove();
      dialog.querySelector("form").onsubmit = event => {
        event.preventDefault();
        const button = dialog.querySelector("button");
        button.disabled = true;
        const selector = dialog.querySelector("input").value;
        captures.push(selector);
        setTimeout(() => {
          if (!dialog.open) return;
          button.disabled = false;
          if (window.captureError) {
            dialog.querySelector("[role=status]").textContent = window.captureError;
            return;
          }
          const canvas = document.createElement("canvas");
          canvas.width = selector ? 38 : 160;
          canvas.height = 32;
          const download = dialog.querySelector("a");
          download.href = canvas.toDataURL();
          download.hidden = false;
        }, window.captureDelay ?? 20);
      };
      document.body.append(dialog);
      dialog.showModal();
    };
  </script></body></html>`;

export async function startMirror() {
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    if (request.url === "/mirror") {
      response.end(`<html ref="document"><head><title>Products</title><style>body{margin:10px}#scroller{height:70px;overflow:auto}#source,#destination{display:inline-block;padding:20px;margin:10px}</style></head><body ref="body">
        <main ref="main"><h1 ref="m_title">Products</h1><p ref="delivery">Standard delivery takes three days.</p>
        <form ref="form" onsubmit="event.preventDefault();window.submissions=(window.submissions||0)+1">
          <input ref="query" aria-label="Search" value="VALUE_SECRET"><button ref="submit" type="submit">Search</button>
        </form>
        <button ref="save" onclick="window.saved=(window.saved||0)+1">Save</button>
        <label ref="choice-label"><input ref="choice" type="checkbox">Subscribe</label>
        <select ref="select" aria-label="Shipping"><option ref="option-0">Standard</option><option ref="option-1">Express</option></select>
        <div ref="editor" contenteditable="true" aria-label="Notes">EDITOR_SECRET</div>
        <input ref="password" type="password" value="PASSWORD_SECRET"><p ref="private" data-sa-private>PRIVATE_SECRET</p><p ref="hidden" hidden>HIDDEN_SECRET</p>
        <ul ref="prices"><li ref="alpha"><span ref="a-name">Alpha</span><span ref="a-price">$10</span></li><li ref="beta"><span ref="b-name">Beta</span><span ref="b-price">$20</span></li><li ref="gamma"><span ref="c-name">Gamma</span><span ref="c-price">$15</span></li></ul>
        <canvas ref="chart" aria-label="Chart" width="20" height="20"></canvas>
        <div ref="scroller" id="scroller"><div ref="long" style="height:800px">Long content</div></div>
        <div ref="source" id="source">Source</div><div ref="destination" id="destination">Destination</div>
        <div ref="shadow-host" id="shadow-host"></div>
        <iframe ref="child-frame" src="/child"></iframe>
        </main><script>
          Object.defineProperty(window,'saBrowserMcp',{get(){throw Error('BUILTIN_MCP_MUST_NOT_BE_USED')}});
          document.querySelector('#shadow-host').attachShadow({mode:'open'}).innerHTML='<button ref="shadow-button">Shadow action</button>';
          window.mouseMoves=[];document.addEventListener('mousemove',e=>window.mouseMoves.push({x:e.clientX,y:e.clientY}));
          document.addEventListener('mousedown',()=>window.mouseDown=true);document.addEventListener('mouseup',()=>window.mouseDown=false);
        </script></body></html>`);
    } else if (request.url === "/child") {
      response.end('<html ref="child-doc"><body ref="child-body"><button ref="child-button" onclick="window.clicked=true">Child action</button></body></html>');
    } else response.end(shell);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
