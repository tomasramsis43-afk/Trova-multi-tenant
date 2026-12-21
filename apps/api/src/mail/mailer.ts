import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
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
        from: this.env.MAIL_FROM,
        to: [message.to],
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Mail provider answered ${res.status}`);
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
