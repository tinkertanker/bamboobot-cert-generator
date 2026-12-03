import type { EmailResult } from '@/lib/email/types';

export function getSendTimeoutMs(): number {
  const configured = Number.parseInt(process.env.EMAIL_PROVIDER_SEND_TIMEOUT_MS || '', 10);
  if (!Number.isSafeInteger(configured) || configured <= 0) return 30_000;
  return Math.min(configured, 120_000);
}

export function getMaxPendingSends(): number {
  const configured = Number.parseInt(process.env.MAX_PENDING_EMAIL_PROVIDER_SENDS || '', 10);
  if (!Number.isSafeInteger(configured) || configured <= 0) return 8;
  return Math.min(configured, 100);
}

/**
 * Serialises one provider's Node sends. Callers past the pending cap, or still
 * waiting when the send timeout fires, get PROVIDER_BUSY instead of a send.
 */
export class SerialSendQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  constructor(private readonly provider: EmailResult['provider']) {}

  async run(send: (signal: AbortSignal) => Promise<EmailResult>): Promise<EmailResult> {
    if (this.pending >= getMaxPendingSends()) {
      return { id: '', success: false, error: 'PROVIDER_BUSY: retry shortly', provider: this.provider };
    }
    this.pending += 1;
    const previous = this.tail;
    let release!: () => void;
    const current = new Promise<void>(resolve => {
      release = resolve;
    });
    this.tail = previous.then(
      () => current,
      () => current
    );
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), getSendTimeoutMs());
    timeout.unref?.();
    try {
      const acquired = await Promise.race([
        previous.then(
          () => true,
          () => true
        ),
        new Promise<boolean>(resolve => {
          controller.signal.addEventListener('abort', () => resolve(false), { once: true });
        })
      ]);
      if (!acquired) {
        return { id: '', success: false, error: 'PROVIDER_BUSY: timed out waiting to send', provider: this.provider };
      }
      return await send(controller.signal);
    } finally {
      clearTimeout(timeout);
      release();
      this.pending -= 1;
    }
  }
}
