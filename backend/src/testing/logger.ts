import { Writable } from 'node:stream';
import { createLogger, type Logger } from '../logger.js';

/** A logger that writes nothing, for tests that don't look at logs. */
export const silentLogger: Logger = createLogger({ level: 'silent' });

/**
 * A logger that keeps every line it writes, parsed, so tests can assert on
 * what was logged.
 */
export function createTestLogger(): { logger: Logger; lines: Array<Record<string, any>> } { // any: log lines are free-form JSON
  const lines: Array<Record<string, any>> = []; // any: as above
  const destination = new Writable({
    write(chunk, encoding, callback) {
      for (const line of String(chunk).split('\n')) {
        if (line.trim()) lines.push(JSON.parse(line));
      }
      callback();
    },
  });
  return { logger: createLogger({ level: 'debug', destination }), lines };
}
