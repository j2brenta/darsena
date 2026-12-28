import { EventEmitter } from 'node:events';
import { insert } from './db.ts';

/** Pushes changes to open browser pages. */
export const bus = new EventEmitter();
bus.setMaxListeners(0);
export const changed = (session: number): void => void bus.emit('push', { type: 'session', session });

export function addEvent(runId: number, session: number, kind: string, body: unknown): void {
  const ts = Date.now();
  const id = insert('events', { run: runId, ts, kind, body: JSON.stringify(body) });
  bus.emit('push', { type: 'event', session, run: runId, event: { id, ts, kind, body } });
}
