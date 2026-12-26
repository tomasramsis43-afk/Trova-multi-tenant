import { Module } from '@nestjs/common';
import { RateLimiter } from '../common/rate-limiter.js';
import { CompaniesController } from '../companies/companies.controller.js';
import { ENV, type Env } from '../config/env.js';
import { Mailer, MemoryMailer, ResendMailer } from '../mail/mailer.js';
import { AccountController } from './account.controller.js';
import { AuthController } from './auth.controller.js';
import { GoogleClient } from './google.client.js';
import { GoogleController } from './google.controller.js';
import { MfaService } from './mfa.service.js';
import { AuthService } from './auth.service.js';
import { PasswordService } from './password.service.js';
import { SessionGuard } from './session.guard.js';

@Module({
  controllers: [AuthController, GoogleController, AccountController, CompaniesController],
  providers: [
    AuthService,
    PasswordService,
    MfaService,
    GoogleClient,
    SessionGuard,
    RateLimiter,
    MemoryMailer,
    ResendMailer,
    {
      provide: Mailer,
      inject: [ENV, ResendMailer, MemoryMailer],
      useFactory: (env: Env, resend: ResendMailer, memory: MemoryMailer) =>
        env.RESEND_API_KEY ? resend : memory,
    },
  ],
  exports: [AuthService, PasswordService, SessionGuard, Mailer, RateLimiter],
})
export class AuthModule {}
