let handleRequestPromise;

export default async function handler(req, res) {
  try {
    handleRequestPromise ||= import('../server.js').then(mod => mod.handleRequest);
    const handleRequest = await handleRequestPromise;
    return await handleRequest(req, res);
  } catch (error) {
    handleRequestPromise = null;
    console.error('API handler error:', error);
    const message = error?.code === 'ERR_MODULE_NOT_FOUND'
      ? `Missing server module: ${error.message}`
      : 'The server could not finish that request.';
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: message }));
    }
  }
}
