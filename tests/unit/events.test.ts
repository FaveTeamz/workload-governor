import { nativeToScVal, SorobanRpc } from '@stellar/stellar-sdk';
import {
  EventRecord,
  EventStreamResponse,
  EventStreamSource,
  startEventStream,
} from '../../src/routes/contract-events';

class TestResponse implements EventStreamResponse {
  chunks: string[] = [];
  headers: Record<string, string> = {};
  statusCode = 200;
  body: unknown;
  ended = false;
  writeResults: boolean[] = [];
  private closeListener?: () => void;
  private drainListener?: () => void;

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(body: unknown): this {
    this.body = body;
    return this;
  }

  set(headers: Record<string, string>): this {
    this.headers = headers;
    return this;
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return this.writeResults.shift() ?? true;
  }

  end(): void {
    this.ended = true;
  }

  on(event: 'close', listener: () => void): this {
    if (event === 'close') {
      this.closeListener = listener;
    }
    return this;
  }

  once(event: 'drain', listener: () => void): this {
    if (event === 'drain') {
      this.drainListener = listener;
    }
    return this;
  }

  removeListener(event: 'close' | 'drain', listener: () => void): this {
    if (event === 'close' && this.closeListener === listener) {
      this.closeListener = undefined;
    }
    if (event === 'drain' && this.drainListener === listener) {
      this.drainListener = undefined;
    }
    return this;
  }

  close(): void {
    this.closeListener?.();
  }

  drain(): void {
    const listener = this.drainListener;
    this.drainListener = undefined;
    listener?.();
  }

  hasCloseListener(): boolean {
    return this.closeListener !== undefined;
  }

  hasDrainListener(): boolean {
    return this.drainListener !== undefined;
  }
}

function makeEvent(sequence: number): EventRecord {
  return {
    id: `event-${sequence}`,
    type: 'contract',
    ledger: sequence,
    ledgerClosedAt: '2026-12-18T00:00:00Z',
    pagingToken: `${sequence}-0`,
    inSuccessfulContractCall: true,
    txHash: `tx-${sequence}`,
    topic: [nativeToScVal(sequence, { type: 'u32' })],
    value: nativeToScVal(sequence, { type: 'u32' }),
  };
}

function eventSource(
  getEvents: EventStreamSource['getEvents'],
  sequence = 20,
): EventStreamSource {
  return {
    getLatestLedger: async () => ({
      id: 'ledger-hash',
      sequence,
      protocolVersion: '22',
    }),
    getEvents,
  };
}

describe('GET /api/events stream', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('replays records after Last-Event-ID in order with stable IDs', async () => {
    const records = [makeEvent(11), makeEvent(12)];
    const getEvents = jest.fn(async (request: Pick<
      SorobanRpc.Server.GetEventsRequest,
      'cursor' | 'startLedger' | 'limit'
    >) => {
      expect(request.cursor).toBe('10-0');
      return { latestLedger: 20, events: records };
    });
    const source = eventSource(getEvents);
    const response = new TestResponse();

    await startEventStream(
      { headers: { 'last-event-id': '10-0' } },
      response,
      source,
    );

    const body = response.chunks.join('');
    expect(body.indexOf('id: 11-0')).toBeLessThan(body.indexOf('id: 12-0'));
    expect(body).toContain('"id":"event-11"');
    expect(body).toContain('"id":"event-12"');
    expect(response.headers['Content-Type']).toBe('text/event-stream; charset=utf-8');
    response.close();
    expect(response.hasCloseListener()).toBe(false);
  });

  it('signals a full refresh for an expired cursor without assigning an event ID', async () => {
    jest.useFakeTimers();
    const source = eventSource(async () => {
      throw new Error('cursor expired');
    });
    const response = new TestResponse();

    await startEventStream(
      { headers: { 'last-event-id': 'old-cursor' } },
      response,
      source,
    );

    expect(response.chunks.join('')).toContain(
      'event: refresh\ndata: {"reason":"cursor_expired"}',
    );
    expect(response.chunks.join('')).not.toContain('id:');
    expect(response.ended).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('sends heartbeats without advancing the replay cursor and clears timers on close', async () => {
    jest.useFakeTimers();
    const source = eventSource(async () => ({
      latestLedger: 20,
      events: [makeEvent(20)],
    }));
    const response = new TestResponse();

    await startEventStream({ headers: {} }, response, source, {
      pollIntervalMs: 1_000,
      heartbeatIntervalMs: 5_000,
    });
    expect(response.chunks[0]).toContain('id: 20-0');

    await jest.advanceTimersByTimeAsync(5_000);
    expect(response.chunks[1]).toBe(': heartbeat\n\n');
    expect(response.chunks[1]).not.toContain('id:');

    response.close();
    expect(jest.getTimerCount()).toBe(0);
    expect(response.hasCloseListener()).toBe(false);
  });

  it('resumes queued events on drain for a healthy subscriber', async () => {
    jest.useFakeTimers();
    const source = eventSource(async () => ({
      latestLedger: 20,
      events: [makeEvent(18), makeEvent(19), makeEvent(20)],
    }));
    const response = new TestResponse();
    response.writeResults = [false];

    await startEventStream({ headers: {} }, response, source, {
      maxPendingEvents: 2,
    });
    expect(response.chunks).toHaveLength(1);

    response.drain();
    const body = response.chunks.join('');
    expect(body.indexOf('id: 18-0')).toBeLessThan(body.indexOf('id: 19-0'));
    expect(body.indexOf('id: 19-0')).toBeLessThan(body.indexOf('id: 20-0'));
    expect(response.ended).toBe(false);
    expect(response.hasDrainListener()).toBe(false);

    response.close();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('disconnects when the pending event queue exceeds its configured bound', async () => {
    jest.useFakeTimers();
    const source = eventSource(async () => ({
      latestLedger: 20,
      events: [makeEvent(17), makeEvent(18), makeEvent(19), makeEvent(20)],
    }));
    const response = new TestResponse();
    response.writeResults = [false];

    await startEventStream({ headers: {} }, response, source, {
      maxPendingEvents: 2,
    });

    expect(response.chunks).toHaveLength(1);
    expect(response.ended).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    expect(response.hasCloseListener()).toBe(false);
    expect(response.hasDrainListener()).toBe(false);
  });
});
