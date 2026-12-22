import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { ImageService } from './image.service.js';
import { PublicSiteResolver } from './public-resolver.js';
import { PublicSiteController } from './public-site.controller.js';
import { SiteController } from './site.controller.js';
import { SiteService } from './site.service.js';

@Module({
  imports: [AuthModule],
  controllers: [SiteController, PublicSiteController],
  providers: [SiteService, ImageService, PublicSiteResolver, AuthzService, PermissionGuard],
  exports: [ImageService, PublicSiteResolver],
})
export class WebsiteModule {}
