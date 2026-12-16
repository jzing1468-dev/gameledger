import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT, 10) || 7784;
const HOST = process.env.HOST || '127.0.0.1';
const BACKEND_PORT = parseInt(process.env.BACKEND_PORT, 10) || 3003;
const AUTH_PORT = parseInt(process.env.AUTH_PORT, 10) || 7781;
const STATIC_DIR = path.resolve(__dirname, 'client', 'dist');
const MAX_BODY_BYTES = 1 * 1024 * 1024;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const BASE_SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function isInsideDir(baseDir, candidate) {
  const resolved = path.resolve(candidate);
  return resolved === baseDir || resolved.startsWith(baseDir + path.sep);
}

export function createProxyServer(opts = {}) {
  const backendPort = opts.backendPort || BACKEND_PORT;
  const staticDir = path.resolve(opts.staticDir || STATIC_DIR);

  return http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    } catch {
      res.writeHead(400, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Malformed request URL' }));
      return;
    }

    // Same-origin shared-auth proxy for Tailscale / LAN HTTP access:
    // GET /auth/login -> 127.0.0.1:7781/login
    // POST /api/auth/login -> 127.0.0.1:7781/api/auth/login (strips Domain/Secure on HTTP)
    if (
      (req.method === 'GET' && url.pathname === '/auth/login') ||
      (req.method === 'POST' && url.pathname === '/api/auth/login')
    ) {
      const targetPath = url.pathname === '/auth/login' ? '/login' + url.search : url.pathname + url.search;
      const forwardHeaders = { ...req.headers, host: `127.0.0.1:${AUTH_PORT}` };
      const remoteAddr = req.socket?.remoteAddress;
      if (remoteAddr) {
        forwardHeaders['x-forwarded-for'] = req.headers['x-forwarded-for']
          ? `${req.headers['x-forwarded-for']}, ${remoteAddr}`
          : remoteAddr;
      }

      const authReq = http.request(
        {
          hostname: '127.0.0.1',
          port: AUTH_PORT,
          path: targetPath,
          method: req.method,
          headers: forwardHeaders,
        },
        (authRes) => {
          const headers = { ...authRes.headers, 'cache-control': 'no-store' };
          const isHttps = req.headers['x-forwarded-proto'] === 'https';
          if (!isHttps && headers['set-cookie']) {
            const rawCookies = Array.isArray(headers['set-cookie'])
              ? headers['set-cookie']
              : [headers['set-cookie']];
            headers['set-cookie'] = rawCookies.map((c) =>
              c
                .replace(/;\s*Domain=[^;]*/gi, '')
                .replace(/;\s*Secure\b/gi, '')
            );
          }
          res.writeHead(authRes.statusCode, headers);
          authRes.pipe(res);
        }
      );

      authReq.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Shared auth service unavailable' }));
        }
      });
      req.pipe(authReq);
      return;
    }

    // API + SSE proxy: /api/... -> backend
    if (url.pathname.startsWith('/api/')) {
      const contentLength = parseInt(req.headers['content-length'] || '0', 10);
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        res.writeHead(413, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Request payload too large' }));
        req.resume();
        return;
      }

      const forwardHeaders = { ...req.headers, host: `127.0.0.1:${backendPort}` };
      const remoteAddr = req.socket?.remoteAddress;
      if (remoteAddr) {
        forwardHeaders['x-forwarded-for'] = req.headers['x-forwarded-for']
          ? `${req.headers['x-forwarded-for']}, ${remoteAddr}`
          : remoteAddr;
      }

      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: backendPort,
          path: url.pathname + url.search,
          method: req.method,
          headers: forwardHeaders,
        },
        (proxyRes) => {
          const isSse = (proxyRes.headers['content-type'] || '').includes('text/event-stream');
          const headers = { ...BASE_SECURITY_HEADERS, ...proxyRes.headers };
          if (isSse) {
            headers['cache-control'] = 'no-cache, no-transform';
            headers['x-accel-buffering'] = 'no';
          } else {
            headers['cache-control'] = 'no-store, no-cache, must-revalidate';
          }
          res.writeHead(proxyRes.statusCode, headers);
          proxyRes.pipe(res);
        }
      );

      let aborted = false;
      proxyReq.on('error', () => {
        if (aborted || res.headersSent) return;
        res.writeHead(502, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Backend unavailable' }));
      });

      let receivedBytes = 0;
      req.on('data', (chunk) => {
        receivedBytes += chunk.length;
        if (receivedBytes > MAX_BODY_BYTES) {
          aborted = true;
          proxyReq.destroy();
          if (!res.headersSent) {
            res.writeHead(413, { ...BASE_SECURITY_HEADERS, 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Request payload too large' }));
          }
          req.destroy();
          return;
        }
        if (!proxyReq.write(chunk)) req.pause();
      });
      proxyReq.on('drain', () => req.resume());
      req.on('end', () => {
        if (!aborted) proxyReq.end();
      });
      req.on('error', () => {
        aborted = true;
        proxyReq.destroy();
      });
      return;
    }

    // Static SPA files
    let relativePath;
    try {
      relativePath = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    } catch {
      res.writeHead(400, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
      res.end('Bad request');
      return;
    }

    let filePath = relativePath ? path.resolve(staticDir, relativePath) : path.join(staticDir, 'index.html');
    if (!isInsideDir(staticDir, filePath)) {
      res.writeHead(403, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    if (filePath.endsWith('.map')) {
      res.writeHead(404, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }

    try {
      if (!fs.statSync(filePath).isFile()) {
        filePath = path.join(staticDir, 'index.html');
      }
    } catch {
      filePath = path.join(staticDir, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeTypes[ext] || 'application/octet-stream';

    try {
      const content = fs.readFileSync(filePath);
      const headers = {
        ...BASE_SECURITY_HEADERS,
        'content-type': contentType,
        'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      };
      if (ext === '.html') {
        headers['content-security-policy'] = APP_CSP;
      }
      res.writeHead(200, headers);
      res.end(content);
    } catch {
      res.writeHead(404, { ...BASE_SECURITY_HEADERS, 'content-type': 'text/plain' });
      res.end('Not found');
    }
  });
}

const isDirectRun = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isDirectRun) {
  const server = createProxyServer();
  server.listen(PORT, HOST, () => {
    console.log(`GameLedger proxy running on http://${HOST}:${PORT}`);
    console.log(`  Static: / -> ${STATIC_DIR}`);
    console.log(`  API:    /api/ -> http://127.0.0.1:${BACKEND_PORT}/api/`);
  });
}
