import { Module } from '@nestjs/common';
import { RateLimiter } from '../common/rate-limiter.js';
import { CompaniesController } from '../companies/companies.controller.js';
import { ENV, type Env } from '../config/env.js';
import { Mailer, MemoryMailer, ResendMailer } from '../mail/mailer.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { PasswordService } from './password.service.js';
import { SessionGuard } from './session.guard.js';

@Module({
  controllers: [AuthController, CompaniesController],
  providers: [
    AuthService,
    PasswordService,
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
  exports: [AuthService, SessionGuard],
})
export class AuthModule {}
