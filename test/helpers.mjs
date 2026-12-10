import { createServer } from "node:http";

/** Start a local server. `routes` maps a path to [status, headers, body] or a handler. */
export async function serve(t, routes) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    const route = routes[req.url];
    if (typeof route === "function") return route(req, res);
    const [status, headers, body] = route ?? [404, { "content-type": "text/plain" }, "not found"];
    res.writeHead(status, headers);
    res.end(body);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, hits };
}
