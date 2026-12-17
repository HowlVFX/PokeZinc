'use strict';
// PixelDex API. Runs on the private Debian VM; the frontend's nginx (on EC2) forwards /api/* here.
const http = require('node:http');
const os = require('node:os');
const { createClient, GENERATIONS, MAX_ID } = require('./pokeapi');

function createServer(client = createClient()) {
  const startedAt = Date.now();

  function send(res, status, body, cacheSeconds = 0) {
    const json = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(json),
      'cache-control': cacheSeconds ? `public, max-age=${cacheSeconds}` : 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(res.req.method === 'HEAD' ? undefined : json);
  }

  function failed(res, err) {
    const status = err.status === 404 ? 404 : 502;
    if (status !== 404) console.error(new Date().toISOString(), err.message);
    send(res, status, { error: status === 404 ? 'Not found' : 'PokeAPI is not answering right now, try again shortly' });
  }

  async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      return send(res, 405, { error: 'Method not allowed' });
    }
    const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '') || '/';
    let m;

    if (path === '/' || path === '/api') {
      return send(res, 200, { name: 'pixeldex-api', endpoints: ['/api/health', '/api/generations', '/api/generations/:n', '/api/pokemon/:id'] });
    }
    if (path === '/api/health') {
      return send(res, 200, {
        ok: true,
        server: process.env.HC_SERVER || os.hostname(),
        platform: process.env.HC_PLATFORM || null,
        type: process.env.HC_TYPE || null,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        cached: client.cachedCount(),
      });
    }
    if (path === '/api/generations') return send(res, 200, GENERATIONS, 3600);

    if ((m = /^\/api\/generations\/(\d{1,2})$/.exec(path))) {
      const n = Number(m[1]);
      if (!GENERATIONS.some((g) => g.id === n)) return send(res, 404, { error: 'Unknown generation' });
      try {
        return send(res, 200, await client.generation(n), 86400);
      } catch (err) {
        return failed(res, err);
      }
    }
    if ((m = /^\/api\/pokemon\/(\d{1,4})$/.exec(path))) {
      const id = Number(m[1]);
      if (id < 1 || id > MAX_ID) return send(res, 404, { error: 'Unknown Pokemon' });
      try {
        return send(res, 200, await client.pokemon(id), 86400);
      } catch (err) {
        return failed(res, err);
      }
    }
    return send(res, 404, { error: 'Not found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: 'Internal error' });
      else res.end();
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const client = createClient();
  const server = createServer(client);
  server.listen(port, '0.0.0.0', () => {
    console.log(`PixelDex API listening on port ${port}`);
    // Warm up in the background so the first visitor doesn't wait; failures retry on demand.
    client.generation(1).then(
      () => console.log('Warm-up done: types and generation 1 cached'),
      (err) => console.warn('Warm-up skipped:', err.message),
    );
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { createServer };
