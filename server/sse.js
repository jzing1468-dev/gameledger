/**
 * Per-room Server-Sent Events (SSE) broadcast hub.
 */
export function createSseHub() {
  const rooms = new Map(); // roomCode -> Set<res>

  function subscribe(roomCode, res) {
    const code = roomCode.toUpperCase();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ roomCode: code, ts: Date.now() })}\n\n`);

    if (!rooms.has(code)) rooms.set(code, new Set());
    const set = rooms.get(code);
    set.add(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 25000);
    heartbeat.unref();

    const cleanup = () => {
      clearInterval(heartbeat);
      set.delete(res);
      if (set.size === 0) rooms.delete(code);
    };

    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  function broadcast(roomCode, reason = 'updated') {
    const code = roomCode.toUpperCase();
    const set = rooms.get(code);
    if (!set || set.size === 0) return;
    const payload = `event: update\ndata: ${JSON.stringify({ reason, ts: Date.now() })}\n\n`;
    for (const res of set) {
      try {
        res.write(payload);
      } catch {
        set.delete(res);
      }
    }
  }

  return { subscribe, broadcast };
}
