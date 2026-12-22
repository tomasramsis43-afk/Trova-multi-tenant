import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { EInvoicingController } from './e-invoicing.controller.js';
import { EInvoicingService } from './e-invoicing.service.js';
import { EtaClient } from './eta/client.js';
import { EtaController } from './eta/eta.controller.js';
import { EtaService } from './eta/eta.service.js';
import { ZatcaOnboarding } from './onboarding.service.js';
import { ZatcaClient } from './zatca/client.js';

@Module({
  imports: [AuthModule, IntegrationsModule],
  controllers: [EInvoicingController, EtaController],
  providers: [
    EInvoicingService,
    ZatcaOnboarding,
    ZatcaClient,
    EtaService,
    EtaClient,
    AuthzService,
    PermissionGuard,
  ],
})
export class EInvoicingModule {}
