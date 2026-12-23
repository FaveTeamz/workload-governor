import type { Response } from 'express';

const activeStreams = new Set<Response>();
let draining = false;

export function registerEventStream(response: Response): (() => void) | null {
  if (draining) return null;

  activeStreams.add(response);
  let closed = false;
  const unregister = () => {
    if (closed) return;
    closed = true;
    activeStreams.delete(response);
  };
  response.on('close', unregister);
  return unregister;
}

/** Stop new streams and ask existing EventSource clients to reconnect. */
export function beginEventStreamDrain(retryMs = 5000): void {
  if (draining) return;
  draining = true;
  const retry = Math.max(1000, Math.min(Math.floor(retryMs), 30_000));

  for (const response of activeStreams) {
    if (response.writableEnded || response.destroyed) continue;
    response.write(`retry: ${retry}\nevent: server_shutdown\ndata: {"reconnect":true}\n\n`);
    response.end();
  }
  activeStreams.clear();
}

export function areEventStreamsDraining(): boolean {
  return draining;
}
