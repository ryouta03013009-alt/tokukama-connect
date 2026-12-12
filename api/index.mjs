// Vercel serverless entry point.
// vercel.json rewrites /api/*, /healthz and /uploads/* to this function and
// passes the original path as ?__path=... because a rewrite may replace
// req.url with the destination (/api/index). Restore the original path so
// server/index.mjs routing sees /api/..., /healthz, /uploads/... as usual.
// Static files (dist) are served by Vercel directly and never reach here.
import { requestHandler } from '../server/index.mjs';

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const originalPath = url.searchParams.get('__path');
    if (originalPath && originalPath.startsWith('/')) {
      url.searchParams.delete('__path');
      const query = url.searchParams.toString();
      req.url = originalPath + (query ? `?${query}` : '');
    }
  } catch {
    // malformed URL: let requestHandler produce the error response
  }
  return requestHandler(req, res);
}
