/**
 * Bridges Vercel Node (req, res) serverless handlers to our Web-Standard onRequest({ request, env }) functions.
 */
async function readRawBody(req) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return undefined;
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
}

export function toVercelHandler(onRequestFn) {
  return async function handler(req, res) {
    const proto = req.headers["x-forwarded-proto"] || "https";
    const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
    const fullUrl = `${proto}://${host}${req.url}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers || {})) {
      if (Array.isArray(v)) headers.set(k, v.join(", "));
      else if (v !== undefined) headers.set(k, String(v));
    }

    const body = await readRawBody(req);
    const request = new Request(fullUrl, {
      method: req.method,
      headers,
      body
    });

    const response = await onRequestFn({ request, env: process.env });
    res.status(response.status);
    response.headers.forEach((val, key) => res.setHeader(key, val));
    const text = await response.text();
    res.end(text);
  };
}
