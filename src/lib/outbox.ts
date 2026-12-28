import { eq, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../db/index.js";
import { notificationJobs } from "../db/schema.js";
import { type EmailProvider, renderEmailTemplate } from "./email.js";

const RETRY_BACKOFF_SECONDS = [30, 120, 600, 1800, 7200] as const;
const OTP_TEMPLATES = new Set(["otp_verify", "otp_reset", "otp_change_email"]);

export interface EnqueueEmailInput {
  userId?: string | null;
  recipientEmail: string;
  template: string;
  payload: Record<string, unknown>;
  dedupeKey?: string;
}

export async function enqueueEmailJob(
  tx: Pick<Database, "insert">,
  input: EnqueueEmailInput,
): Promise<void> {
  await tx
    .insert(notificationJobs)
    .values({
      userId: input.userId ?? null,
      recipientEmail: input.recipientEmail.toLowerCase(),
      template: input.template,
      payload: input.payload,
      dedupeKey: input.dedupeKey ?? null,
      status: "pending",
      nextRunAt: new Date(),
    })
    .onConflictDoNothing({ target: notificationJobs.dedupeKey });
}

export interface WorkerHeartbeat {
  running: boolean;
  lastPollAt: Date | null;
  lastError: string | null;
}

export class OutboxWorker {
  private timer: NodeJS.Timeout | null = null;
  private activeBatch: Promise<number> | null = null;
  private stopped = false;
  private lastPollAt: Date | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly db: Database,
    private readonly emailProvider: EmailProvider,
    private readonly logger: FastifyBaseLogger,
    private readonly pollIntervalMs = 15_000,
  ) {}

  getHeartbeat(): WorkerHeartbeat {
    return {
      running: !this.stopped && this.timer !== null,
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
    };
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.triggerPoll();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.triggerPoll();
  }

  async stop(timeoutMs = 10_000): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeBatch) {
      await Promise.race([
        this.activeBatch.catch(() => 0),
        new Promise((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    }
  }

  async triggerPoll(): Promise<number> {
    if (this.stopped) return 0;
    if (this.activeBatch) return this.activeBatch;
    this.activeBatch = this.processBatch()
      .then((count) => {
        this.lastPollAt = new Date();
        this.lastError = null;
        return count;
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message.slice(0, 200) : "unknown error";
        this.lastError = msg;
        this.logger.error({ err }, "Outbox worker poll failed");
        return 0;
      })
      .finally(() => {
        this.activeBatch = null;
      });
    return this.activeBatch;
  }

  private async processBatch(limit = 10): Promise<number> {
    // Recover stale processing locks older than 5 minutes.
    await this.db.execute(sql`
      UPDATE notification_jobs
      SET status = 'failed', locked_at = NULL, next_run_at = now()
      WHERE status = 'processing' AND locked_at < now() - interval '5 minutes'
    `);

    const claimed = await this.db.execute<{
      id: string;
      recipient_email: string;
      template: string;
      payload: Record<string, unknown>;
      attempts: number;
      max_attempts: number;
    }>(sql`
      WITH next_jobs AS (
        SELECT id
        FROM notification_jobs
        WHERE status IN ('pending', 'failed') AND next_run_at <= now()
        ORDER BY next_run_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE notification_jobs j
      SET status = 'processing', locked_at = now(), attempts = j.attempts + 1
      FROM next_jobs
      WHERE j.id = next_jobs.id
      RETURNING j.id, j.recipient_email, j.template, j.payload, j.attempts, j.max_attempts
    `);

    for (const job of claimed.rows) {
      try {
        const rendered = renderEmailTemplate(job.template, job.payload);
        const result = await this.emailProvider.send({
          to: job.recipient_email,
          ...rendered,
        });

        // Scrub sensitive OTP codes immediately upon successful send.
        const scrubbedPayload = OTP_TEMPLATES.has(job.template) ? { redacted: true } : job.payload;

        await this.db
          .update(notificationJobs)
          .set({
            status: "sent",
            providerUsed: result.provider,
            payload: scrubbedPayload,
            sentAt: new Date(),
            lockedAt: null,
            lastError: null,
          })
          .where(eq(notificationJobs.id, job.id));
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message.slice(0, 380) : "email send failed";
        const isDead = job.attempts >= job.max_attempts;
        const backoffSec =
          RETRY_BACKOFF_SECONDS[Math.min(job.attempts - 1, RETRY_BACKOFF_SECONDS.length - 1)] ?? 7200;
        const nextRunAt = new Date(Date.now() + backoffSec * 1000);
        const scrubbedPayload =
          isDead && OTP_TEMPLATES.has(job.template) ? { redacted: true } : job.payload;

        await this.db
          .update(notificationJobs)
          .set({
            status: isDead ? "dead" : "failed",
            payload: scrubbedPayload,
            nextRunAt,
            lockedAt: null,
            lastError: errorMsg,
          })
          .where(eq(notificationJobs.id, job.id));
      }
    }

    return claimed.rows.length;
  }
}
