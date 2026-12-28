import { exec } from './proc.ts';
import { NOTIFY } from './config.ts';

export function notify(title: string, message: string): void {
  if (!NOTIFY || process.platform !== 'darwin') return;
  const script = ['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"', 'end run'];
  exec('osascript', [...script.flatMap((l) => ['-e', l]), title, message], { timeoutMs: 10_000 }).catch(() => { /* a missed notification is not worth failing a ticket */ });
}
