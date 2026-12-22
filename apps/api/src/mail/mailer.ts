import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Shown as the sender's name in front of the platform's own address. */
  fromName?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

export class MailError extends Error {
  constructor(readonly status: number) {
    super(`Mail provider answered ${status}`);
  }
}

/** `"Name" <address>` with the address taken from the configured sender. */
export function senderWithName(from: string, name: string): string {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from.trim();
  const clean = name.replace(/["<>\r\n\\]/g, ' ').trim();
  return clean ? `"${clean}" <${address}>` : from;
}

export abstract class Mailer {
  abstract send(message: MailMessage): Promise<void>;
}

/** Sends through Resend's HTTP API. Used whenever RESEND_API_KEY is set. */
@Injectable()
export class ResendMailer extends Mailer {
  constructor(@Inject(ENV) private readonly env: Env) {
    super();
  }

  async send(message: MailMessage): Promise<void> {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: message.fromName
          ? senderWithName(this.env.MAIL_FROM, message.fromName)
          : this.env.MAIL_FROM,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        ...(message.headers ? { headers: message.headers } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new MailError(res.status);
  }
}

/**
 * Development and test only: keeps messages in memory and logs that one was sent,
 * never the token itself. Production refuses to start without a real provider.
 */
@Injectable()
export class MemoryMailer extends Mailer {
  private readonly log = new Logger('MemoryMailer');
  readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    this.log.log(`Mail to ${message.to}: ${message.subject}`);
  }
}
