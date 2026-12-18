import { Router, Request, Response } from 'express';
import { SorobanRpc } from '@stellar/stellar-sdk';
import { SorobanService } from '../soroban';

const PAGE_SIZE = 100;
export const MAX_EVENT_REPLAY = 500;
export const MAX_PENDING_EVENTS = 100;
const POLL_INTERVAL_MS = 2_000;
const HEARTBEAT_INTERVAL_MS = 15_000;

export type EventRequest = Pick<
  SorobanRpc.Server.GetEventsRequest,
  'cursor' | 'startLedger' | 'limit'
>;
export type EventStreamSource = Pick<SorobanService, 'getEvents' | 'getLatestLedger'>;
export type EventRecord = SorobanRpc.Api.EventResponse;
export interface EventStreamResponse {
  status(code: number): EventStreamResponse;
  json(body: unknown): EventStreamResponse;
  set(headers: Record<string, string>): EventStreamResponse;
  write(chunk: string): boolean;
  end(): void;
  on(event: 'close', listener: () => void): EventStreamResponse;
  once(event: 'drain', listener: () => void): EventStreamResponse;
  removeListener(event: 'close' | 'drain', listener: () => void): EventStreamResponse;
}

export interface EventStreamOptions {
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  maxPendingEvents?: number;
}

const defaultOptions: Required<EventStreamOptions> = {
  pollIntervalMs: POLL_INTERVAL_MS,
  heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
  maxPendingEvents: MAX_PENDING_EVENTS,
};

function isValidCursor(cursor: string): boolean {
  return cursor.length <= 512 && !/[\r\n\0]/.test(cursor);
}

function isExpiredCursorError(error: unknown): boolean {
  return error instanceof Error && /cursor|paging.?token|event history/i.test(error.message);
}

function eventPayload(event: EventRecord): object {
  return {
    id: event.id,
    type: event.type,
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    txHash: event.txHash,
    inSuccessfulContractCall: event.inSuccessfulContractCall,
    contractId: event.contractId?.toString(),
    topics: event.topic.map((topic) => topic.toXDR('base64')),
    value: event.value.toXDR('base64'),
  };
}

function eventFrame(event: EventRecord): string {
  return `id: ${event.pagingToken}\nevent: contract\ndata: ${JSON.stringify(eventPayload(event))}\n\n`;
}

function refreshFrame(reason: string): string {
  return `event: refresh\ndata: ${JSON.stringify({ reason })}\n\n`;
}

interface EventRange {
  events: EventRecord[];
  latestLedger: number;
  exceedsBound: boolean;
}

async function readRange(
  source: EventStreamSource,
  cursor: string | undefined,
  startLedger: number | undefined,
): Promise<EventRange> {
  const events: EventRecord[] = [];
  const seen = new Set<string>();
  let nextCursor = cursor;
  let latestLedger = startLedger ?? 0;

  while (events.length <= MAX_EVENT_REPLAY) {
    const limit = Math.min(PAGE_SIZE, MAX_EVENT_REPLAY + 1 - events.length);
    const request: EventRequest = { limit };
    if (nextCursor) {
      request.cursor = nextCursor;
    } else if (startLedger !== undefined) {
      request.startLedger = startLedger;
    }

    const page = await source.getEvents(request);
    latestLedger = page.latestLedger;
    for (const event of page.events) {
      if (!seen.has(event.id)) {
        seen.add(event.id);
        events.push(event);
        if (events.length > MAX_EVENT_REPLAY) {
          return { events: [], latestLedger, exceedsBound: true };
        }
      }
    }

    if (page.events.length < limit) {
      break;
    }
    const lastEvent = page.events[page.events.length - 1];
    if (!lastEvent) {
      break;
    }
    nextCursor = lastEvent.pagingToken;
  }

  return { events, latestLedger, exceedsBound: false };
}

export function createEventsRouter(
  source: EventStreamSource = new SorobanService(),
  options: EventStreamOptions = {},
): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response) => {
    void startEventStream(req, res, source, options);
  });

  return router;
}

export async function startEventStream(
  req: Pick<Request, 'headers'>,
  res: EventStreamResponse,
  source: EventStreamSource,
  options: EventStreamOptions = {},
): Promise<void> {
  const header = req.headers['last-event-id'];
  const cursor = typeof header === 'string' && header.length > 0 ? header : undefined;

  if (cursor && !isValidCursor(cursor)) {
    sendRefresh(res, 'invalid_cursor');
    return;
  }

  let range: EventRange;
  try {
    const startLedger = cursor ? undefined : (await source.getLatestLedger()).sequence;
    range = await readRange(source, cursor, startLedger);
  } catch (error) {
    if (cursor && isExpiredCursorError(error)) {
      sendRefresh(res, 'cursor_expired');
      return;
    }
    res.status(503).json({ error: 'Unable to retrieve contract events' });
    return;
  }

  if (range.exceedsBound) {
    sendRefresh(res, 'replay_limit_exceeded');
    return;
  }

  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let closed = false;
  let polling = false;
  let backpressured = false;
  const timers: {
    poll?: ReturnType<typeof setInterval>;
    heartbeat?: ReturnType<typeof setInterval>;
  } = {};
  let drainListener: (() => void) | undefined;
  const pendingEvents: EventRecord[] = [];
  let scanLedger = Math.max(1, range.latestLedger - 1);
  const configured = { ...defaultOptions, ...options };
  const seen = new Set<string>();
  const seenOrder: string[] = [];

  const remember = (eventId: string): boolean => {
    if (seen.has(eventId)) {
      return false;
    }
    seen.add(eventId);
    seenOrder.push(eventId);
    if (seenOrder.length > MAX_EVENT_REPLAY) {
      const expiredId = seenOrder.shift();
      if (expiredId) {
        seen.delete(expiredId);
      }
    }
    return true;
  };

  const cleanup = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    if (timers.poll) {
      clearInterval(timers.poll);
    }
    if (timers.heartbeat) {
      clearInterval(timers.heartbeat);
    }
    if (drainListener) {
      res.removeListener('drain', drainListener);
      drainListener = undefined;
    }
    res.removeListener('close', cleanup);
  };

  const sendFullRefresh = (reason: string): void => {
    if (!closed) {
      res.write(refreshFrame(reason));
      res.end();
      cleanup();
    }
  };

  const flushPendingEvents = (): void => {
    while (!closed && !backpressured && pendingEvents.length > 0) {
      const event = pendingEvents.shift();
      if (event) {
        writeFrame(eventFrame(event));
      }
    }
  };

  const waitForDrain = (): void => {
    if (drainListener) {
      return;
    }
    drainListener = () => {
      if (drainListener) {
        res.removeListener('drain', drainListener);
        drainListener = undefined;
      }
      if (!closed) {
        backpressured = false;
        flushPendingEvents();
      }
    };
    res.once('drain', drainListener);
  };

  const writeFrame = (frame: string): void => {
    if (!res.write(frame)) {
      backpressured = true;
      waitForDrain();
    }
  };

  const disconnectSlowSubscriber = (): void => {
    res.end();
    cleanup();
  };

  const poll = async (): Promise<void> => {
    if (closed || polling || backpressured) {
      return;
    }
    polling = true;
    try {
      const liveRange = await readRange(source, undefined, scanLedger);
      if (liveRange.exceedsBound) {
        sendFullRefresh('replay_limit_exceeded');
        return;
      }
      scanLedger = Math.max(scanLedger, liveRange.latestLedger - 1);
      for (const event of liveRange.events) {
        enqueueEvent(event);
      }
    } catch (error) {
      if (isExpiredCursorError(error)) {
        sendFullRefresh('cursor_expired');
      } else {
        console.error('SSE event polling failed', error);
        res.end();
        cleanup();
      }
    } finally {
      polling = false;
    }
  };

  const enqueueEvent = (event: EventRecord): void => {
    if (closed || !remember(event.id)) {
      return;
    }
    if (backpressured) {
      if (pendingEvents.length >= configured.maxPendingEvents) {
        disconnectSlowSubscriber();
      } else {
        pendingEvents.push(event);
      }
      return;
    }
    writeFrame(eventFrame(event));
  };

  const writeEvent = (event: EventRecord): void => {
    enqueueEvent(event);
  };

  res.on('close', cleanup);
  for (const event of range.events) {
    writeEvent(event);
  }
  if (closed) {
    return;
  }

  timers.poll = setInterval(() => {
    void poll();
  }, configured.pollIntervalMs);
  timers.heartbeat = setInterval(() => {
    if (!closed && !backpressured) {
      writeFrame(': heartbeat\n\n');
    }
  }, configured.heartbeatIntervalMs);
}

function sendRefresh(res: EventStreamResponse, reason: string): void {
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(refreshFrame(reason));
  res.end();
}

export default createEventsRouter();
