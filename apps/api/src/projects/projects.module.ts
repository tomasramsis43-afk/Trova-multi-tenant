import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { TasksController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';
import { TimeController } from './time.controller.js';
import { TimeService } from './time.service.js';

@Module({
  imports: [AuthModule],
  // Order matters: `projects/time` must be matched before `projects/:id`.
  controllers: [TasksController, TimeController, ProjectsController],
  providers: [ProjectsService, TasksService, TimeService, AuthzService, PermissionGuard],
})
export class ProjectsModule {}
