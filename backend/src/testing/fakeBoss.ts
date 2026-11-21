import type { BossLike } from '../queue/boss.js';

/** Records what the queue asks pg-boss to do. `events` keeps the order. */
export function createFakeBoss({ sendResult = 'job_1' as string | null, failSend = false } = {}) {
  const events: string[] = [];
  const sent: Array<{ name: string; data: object | null | undefined; options: unknown }> = [];
  const notified: string[] = [];
  const boss: BossLike & { events: string[]; sent: typeof sent; notified: string[] } = {
    events,
    sent,
    notified,
    async send(name, data, options) {
      if (failSend) throw new Error('queue down');
      sent.push({ name, data, options });
      events.push(`send:${(data as { runId?: string })?.runId}`);
      return sendResult;
    },
    notifyWorker(workerId) {
      notified.push(workerId);
      events.push(`notify:${workerId}`);
    },
  };
  return boss;
}
