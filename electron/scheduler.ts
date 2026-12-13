import parser from 'cron-parser';
import type { CronConfig } from '../shared/types';
import type { AppDatabase } from './db';
import type { AgyEngine } from './agy';

export class CronScheduler {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private db: AppDatabase,
    private engine: AgyEngine
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 15_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  computeNextRun(expression: string, fromDate = new Date()): number | null {
    try {
      const interval = parser.parseExpression(expression, { currentDate: fromDate });
      return interval.next().getTime();
    } catch {
      return null;
    }
  }

  validateExpression(expression: string): { valid: boolean; nextRunAt: number | null; error?: string } {
    try {
      const interval = parser.parseExpression(expression);
      return { valid: true, nextRunAt: interval.next().getTime() };
    } catch (err) {
      return { valid: false, nextRunAt: null, error: (err as Error).message };
    }
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    const jobs = this.db.listEnabledCrons();

    for (const job of jobs) {
      if (!job.nextRunAt || job.nextRunAt > now) continue;

      const scheduledAt = job.nextRunAt;
      const nextRunAt = this.computeNextRun(job.expression, new Date(now + 1000));

      const claimed = this.db.claimCronSlot(job.sessionId, scheduledAt);
      if (!claimed) {
        this.db.upsertCron({ ...job, nextRunAt });
        continue;
      }

      const busy = this.engine.getRunState(job.sessionId) !== 'idle' || this.engine.getQueue(job.sessionId).length > 0;
      if (busy && job.skipIfBusy) {
        this.db.upsertCron({
          ...job,
          nextRunAt,
          lastError: '이전 실행이 진행 중이어서 이번 회차를 건너뛰었습니다.'
        });
        continue;
      }

      try {
        this.db.upsertCron({
          ...job,
          lastRunAt: now,
          nextRunAt,
          lastError: null
        });
        await this.engine.sendMessage(job.sessionId, job.prompt, [], {
          source: 'cron',
          notify: job.notify
        });
      } catch (err) {
        this.db.upsertCron({
          ...job,
          nextRunAt,
          lastError: (err as Error).message
        });
      }
    }
  }
}
