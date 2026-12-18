import { EventEmitter } from 'events';
import type { Response } from 'express';
import { beginEventStreamDrain, registerEventStream } from '../../src/services/event-streams';

describe('event stream drain handling', () => {
  it('sends a bounded reconnect hint and ends each active stream', () => {
    const chunks: string[] = [];
    let ended = false;
    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      write: (chunk: string) => chunks.push(chunk),
      end: () => { ended = true; },
    }) as unknown as Response;

    expect(registerEventStream(response)).toEqual(expect.any(Function));
    beginEventStreamDrain(100_000);

    expect(chunks).toEqual([
      'retry: 30000\nevent: server_shutdown\ndata: {"reconnect":true}\n\n',
    ]);
    expect(ended).toBe(true);
    expect(registerEventStream(response)).toBeNull();
  });
});
