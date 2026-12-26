/**
 * Per-room Server-Sent Events (SSE) broadcast hub.
 */
export function createSseHub() {
  const rooms = new Map(); // roomCode -> Map<res, cleanup>

  function subscribe(roomCode, res) {
    const code = roomCode.toUpperCase();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ roomCode: code, ts: Date.now() })}\n\n`);

    if (!rooms.has(code)) rooms.set(code, new Map());
    const map = rooms.get(code);

    let cleaned = false;
    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        cleanup();
      }
    }, 25000);
    heartbeat.unref();

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      res.off('close', cleanup);
      res.off('error', cleanup);
      map.delete(res);
      if (map.size === 0) rooms.delete(code);
    };

    map.set(res, cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  function broadcast(roomCode, reason = 'updated') {
    const code = roomCode.toUpperCase();
    const map = rooms.get(code);
    if (!map || map.size === 0) return;
    const payload = `event: update\ndata: ${JSON.stringify({ reason, ts: Date.now() })}\n\n`;
    for (const [res, cleanup] of [...map.entries()]) {
      try {
        res.write(payload);
      } catch {
        cleanup();
      }
    }
  }

  function closeAll() {
    for (const map of [...rooms.values()]) {
      for (const [res, cleanup] of [...map.entries()]) {
        cleanup();
        try { res.end(); } catch { /* ignore */ }
      }
    }
    rooms.clear();
  }

  return { subscribe, broadcast, closeAll };
}
