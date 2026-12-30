import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { z } from 'zod';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import { BranchScoped, BranchShared, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, text, uuid } from '../restaurant/common.js';
import { AcademicsService } from './academics.service.js';
import { classesOf, requireClass } from './access.js';
import { settingsOf } from './family-rules.js';
import { FamilyService } from './family.service.js';
import { FeesService } from './fees.service.js';
import { MessagesService } from './messages.service.js';
import { RegistryService } from './registry.service.js';
import { TimetableService } from './timetable.service.js';

const money = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const positive = money.refine((v) => Number(v) > 0);
const mark = z.string().regex(/^\d{1,4}(\.\d{1,2})?$/);

const Group = {
  name: text(120),
  level: text(60).nullable().optional(),
  teacher: text(120).nullable().optional(),
  teacherId: uuid.nullable().optional(),
  fee: money,
  startsOn: DateOnly,
  endsOn: DateOnly.nullable().optional(),
  capacity: z.number().int().min(1).max(10000).nullable().optional(),
};
const Bus = {
  plate: text(20).nullable().optional(),
  driverPhone: text(30).nullable().optional(),
};
const Kind = z.enum(['class', 'bus']);
const GroupBody = z.strictObject({ ...Group, ...Bus, branchId: uuid, kind: Kind.optional() });
const GroupPatch = z.strictObject({ ...Group, ...Bus, isActive: z.boolean() }).partial();
const GroupsQuery = z.strictObject({ kind: Kind.optional() });
const Student = {
  name: text(160),
  customerId: uuid,
  idNumber: text(30).nullable().optional(),
  birthDate: DateOnly.nullable().optional(),
  notes: text(500).nullable().optional(),
};
const StudentBody = z.strictObject(Student);
const StudentPatch = z.strictObject({ ...Student, isActive: z.boolean() }).partial();
const StudentQuery = z.strictObject({ search: text(100).optional() });
const EnrollBody = z.strictObject({
  groupId: uuid,
  studentId: uuid,
  date: DateOnly.optional(),
  total: money.optional(),
  discount: money.optional(),
  count: z.number().int().min(0).max(600),
  frequencyMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
  firstDue: DateOnly.optional(),
  taxCodeId: uuid,
  notes: text(500).nullable().optional(),
});
const DueQuery = z.strictObject({ days: z.coerce.number().int().min(0).max(365).default(30) });
const WithdrawBody = z.strictObject({ date: DateOnly });
const CollectBody = z.strictObject({
  requestId: uuid,
  accountId: uuid,
  amount: positive,
  date: DateOnly.optional(),
});
const DayQuery = z.strictObject({ date: DateOnly.optional() });
const MarksBody = z.strictObject({
  date: DateOnly,
  marks: z
    .array(
      z.strictObject({
        enrollmentId: uuid,
        status: z.enum(['present', 'absent', 'late', 'excused']),
        /** What the sheet showed; a change by someone else since then is refused. */
        was: z.enum(['present', 'absent', 'late', 'excused']).nullable().optional(),
      }),
    )
    .min(1)
    .max(500)
    .refine((v) => new Set(v.map((m) => m.enrollmentId)).size === v.length),
});
const AssessmentBody = z.strictObject({
  title: text(120),
  subjectId: uuid.nullable().optional(),
  maxScore: mark.refine((v) => Number(v) > 0),
  date: DateOnly.optional(),
});
const ScoresBody = z.strictObject({
  scores: z
    .array(z.strictObject({ enrollmentId: uuid, score: mark.nullable() }))
    .min(1)
    .max(500)
    .refine((v) => new Set(v.map((m) => m.enrollmentId)).size === v.length),
});

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const PeriodBody = z.strictObject({
  subjectId: uuid,
  teacherId: uuid.nullable().optional(),
  weekday: z.number().int().min(0).max(6),
  starts: clockTime,
  ends: clockTime,
  room: text(60).nullable().optional(),
});
const SubjectBody = z.strictObject({ name: text(80) });
const SubjectPatch = z.strictObject({ name: text(80), isActive: z.boolean() }).partial();
const Teacher = { name: text(120), userId: uuid.nullable().optional() };
const TeacherBody = z.strictObject(Teacher);
const TeacherPatch = z.strictObject({ ...Teacher, isActive: z.boolean() }).partial();
const MessageBody = z.strictObject({
  customerId: uuid.nullable().optional(),
  groupId: uuid.nullable().optional(),
  body: text(1000),
});
const MessagesQuery = z.strictObject({ customerId: uuid.optional() });
const SettingsBody = z.strictObject({
  siblingDiscount: z
    .string()
    .regex(/^\d{1,3}(\.\d{1,2})?$/)
    .refine((v) => Number(v) <= 100),
  excellentFrom: z.number().int().min(1).max(100),
  veryGoodFrom: z.number().int().min(1).max(100),
  goodFrom: z.number().int().min(1).max(100),
  passFrom: z.number().int().min(1).max(100),
});
const PromoteBody = z.strictObject({
  targetGroupId: uuid,
  studentIds: z
    .array(uuid)
    .min(1)
    .max(200)
    .refine((v) => new Set(v).size === v.length),
  count: z.number().int().min(0).max(600),
  frequencyMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
  firstDue: DateOnly.optional(),
  taxCodeId: uuid,
  closeSource: z.boolean(),
});
const SiblingQuery = z.strictObject({ groupId: uuid, studentId: uuid });
const TimetableQuery = z.strictObject({ groupId: uuid.optional(), teacherId: uuid.optional() });

/** A class's fee is not for who only teaches. */
const seesFees = (req: AuthzRequest) =>
  ['school.fees.view', 'school.enroll', 'school.students.manage'].some((k) =>
    AuthzService.allows(req.grants!, k),
  );

@Controller('school')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('school')
export class SchoolController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: RegistryService,
    private readonly fees: FeesService,
    private readonly academics: AcademicsService,
    private readonly timetables: TimetableService,
    private readonly family: FamilyService,
    private readonly messaging: MessagesService,
  ) {}

  /** Runs for a class only if the member may open it. */
  private inClass<T>(req: AuthzRequest, groupId: string, fn: (tx: TenantTx) => Promise<T>) {
    return inTenant(this.prisma, req, async (tx) => {
      await requireClass(tx, req, groupId);
      return fn(tx);
    });
  }

  @Get('options')
  @RequireAnyPermission('school.students.manage', 'school.collect', 'school.enroll')
  @BranchScoped()
  options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    // Cash and bank accounts are for who takes money.
    const cashier = AuthzService.allows(req.grants!, 'school.collect');
    return inTenant(this.prisma, req, (tx) => this.fees.options(tx, scope, cashier));
  }

  @Get('groups')
  @RequirePermission('school.students.view')
  @BranchScoped()
  groups(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(GroupsQuery)) q: z.infer<typeof GroupsQuery>,
  ) {
    const scope = branchScope(req);
    const money = seesFees(req);
    return inTenant(this.prisma, req, async (tx) =>
      this.registry.groups(tx, ctxOf(req), scope, money, await classesOf(tx, req), q.kind),
    );
  }

  @Get('groups/:id')
  @RequirePermission('school.students.view')
  @BranchScoped()
  group(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const money = seesFees(req);
    // Who to phone about a route's riders.
    const contacts = AuthzService.allows(req.grants!, 'school.students.manage') || money;
    return this.inClass(req, id, (tx) => this.registry.group(tx, scope, id, money, contacts));
  }

  @Post('groups')
  @HttpCode(201)
  @RequirePermission('school.students.manage')
  @BranchScoped()
  createGroup(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(GroupBody)) body: z.infer<typeof GroupBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.registry.createGroup(tx, ctxOf(req), scope, body),
    );
  }

  @Patch('groups/:id')
  @RequirePermission('school.students.manage')
  @BranchScoped()
  async updateGroup(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(GroupPatch)) body: z.infer<typeof GroupPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.registry.updateGroup(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Get('students')
  @RequirePermission('school.students.view')
  @BranchShared()
  students(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(StudentQuery)) q: z.infer<typeof StudentQuery>,
  ) {
    const manage = AuthzService.allows(req.grants!, 'school.students.manage');
    return inTenant(this.prisma, req, async (tx) =>
      this.registry.students(tx, manage, await classesOf(tx, req), q.search),
    );
  }

  @Get('students/:id')
  @RequirePermission('school.students.view')
  @BranchScoped()
  student(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) =>
      this.academics.record(tx, scope, await classesOf(tx, req), id),
    );
  }

  @Post('students')
  @HttpCode(201)
  @RequirePermission('school.students.manage')
  createStudent(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(StudentBody)) body: z.infer<typeof StudentBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.registry.createStudent(tx, ctxOf(req), body));
  }

  @Patch('students/:id')
  @RequirePermission('school.students.manage')
  async updateStudent(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StudentPatch)) body: z.infer<typeof StudentPatch>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.registry.updateStudent(tx, ctxOf(req), id, body));
    return { id };
  }

  @Post('enrollments')
  @HttpCode(201)
  @RequirePermission('school.enroll')
  @BranchScoped()
  enroll(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(EnrollBody)) body: z.infer<typeof EnrollBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.fees.enroll(tx, ctxOf(req), scope, body));
  }

  @Get('enrollments/:id')
  @RequirePermission('school.fees.view')
  @BranchScoped()
  enrollment(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.fees.get(tx, scope, id));
  }

  @Post('enrollments/:id/withdraw')
  @HttpCode(200)
  @RequirePermission('school.enroll')
  @BranchScoped()
  withdraw(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(WithdrawBody)) body: z.infer<typeof WithdrawBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.fees.withdraw(tx, ctxOf(req), scope, id, body.date),
    );
  }

  @Get('due')
  @RequirePermission('school.fees.view')
  @BranchScoped()
  due(@Req() req: AuthzRequest, @Query(new ZodPipe(DueQuery)) q: z.infer<typeof DueQuery>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.fees.due(tx, ctxOf(req), scope, q.days));
  }

  @Get('report')
  @RequirePermission('school.fees.view')
  @BranchScoped()
  report(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.fees.report(tx, ctxOf(req), scope));
  }

  @Post('installments/:id/invoice')
  @HttpCode(200)
  @RequirePermission('school.collect')
  @BranchScoped()
  invoice(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.fees.invoiceOne(tx, ctxOf(req), scope, id));
  }

  @Post('installments/:id/collect')
  @HttpCode(201)
  @RequirePermission('school.collect')
  @BranchScoped()
  collect(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CollectBody)) body: z.infer<typeof CollectBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.fees.collect(tx, ctxOf(req), scope, id, body));
  }

  @Get('groups/:id/attendance')
  @RequirePermission('school.attendance')
  @BranchScoped()
  attendance(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>,
  ) {
    const scope = branchScope(req);
    return this.inClass(req, id, (tx) =>
      this.academics.attendance(tx, ctxOf(req), scope, id, q.date),
    );
  }

  @Put('groups/:id/attendance')
  @RequirePermission('school.attendance')
  @BranchScoped()
  async mark(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MarksBody)) body: z.infer<typeof MarksBody>,
  ) {
    const scope = branchScope(req);
    await this.inClass(req, id, (tx) =>
      this.academics.mark(tx, ctxOf(req), scope, id, body.date, body.marks),
    );
    return { id };
  }

  @Get('groups/:id/grades')
  @RequirePermission('school.attendance')
  @BranchScoped()
  grades(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return this.inClass(req, id, (tx) => this.academics.grades(tx, scope, id));
  }

  @Post('groups/:id/assessments')
  @HttpCode(201)
  @RequirePermission('school.attendance')
  @BranchScoped()
  assessment(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AssessmentBody)) body: z.infer<typeof AssessmentBody>,
  ) {
    const scope = branchScope(req);
    return this.inClass(req, id, (tx) =>
      this.academics.createAssessment(tx, ctxOf(req), scope, id, body),
    );
  }

  @Put('assessments/:id/scores')
  @RequirePermission('school.attendance')
  @BranchScoped()
  async scores(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ScoresBody)) body: z.infer<typeof ScoresBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, async (tx) => {
      const assessment = await tx.scAssessment.findUnique({
        where: { id },
        select: { groupId: true },
      });
      if (assessment) await requireClass(tx, req, assessment.groupId);
      await this.academics.score(tx, ctxOf(req), scope, id, body.scores);
    });
    return { id };
  }

  @Get('subjects')
  @RequirePermission('school.students.view')
  @BranchShared()
  subjects(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.timetables.subjects(tx));
  }

  @Post('subjects')
  @HttpCode(201)
  @RequirePermission('school.students.manage')
  createSubject(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SubjectBody)) body: z.infer<typeof SubjectBody>,
  ) {
    return inTenant(this.prisma, req, (tx) =>
      this.timetables.createSubject(tx, ctxOf(req), body.name),
    );
  }

  @Patch('subjects/:id')
  @RequirePermission('school.students.manage')
  async updateSubject(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SubjectPatch)) body: z.infer<typeof SubjectPatch>,
  ) {
    await inTenant(this.prisma, req, (tx) =>
      this.timetables.updateSubject(tx, ctxOf(req), id, body),
    );
    return { id };
  }

  @Get('teachers')
  @RequirePermission('school.students.view')
  @BranchShared()
  teachers(@Req() req: AuthzRequest) {
    const manage = AuthzService.allows(req.grants!, 'school.students.manage');
    return inTenant(this.prisma, req, (tx) => this.timetables.teachers(tx, ctxOf(req), manage));
  }

  @Post('teachers')
  @HttpCode(201)
  @RequirePermission('school.students.manage')
  createTeacher(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TeacherBody)) body: z.infer<typeof TeacherBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.timetables.createTeacher(tx, ctxOf(req), body));
  }

  @Patch('teachers/:id')
  @RequirePermission('school.students.manage')
  async updateTeacher(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TeacherPatch)) body: z.infer<typeof TeacherPatch>,
  ) {
    await inTenant(this.prisma, req, (tx) =>
      this.timetables.updateTeacher(tx, ctxOf(req), id, body),
    );
    return { id };
  }

  @Get('timetable')
  @RequirePermission('school.students.view')
  @BranchScoped()
  timetable(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(TimetableQuery)) q: z.infer<typeof TimetableQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) =>
      this.timetables.timetable(tx, scope, await classesOf(tx, req), q),
    );
  }

  @Post('groups/:id/periods')
  @HttpCode(201)
  @RequirePermission('school.students.manage')
  @BranchScoped()
  addPeriod(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PeriodBody)) body: z.infer<typeof PeriodBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.timetables.addPeriod(tx, ctxOf(req), scope, id, body),
    );
  }

  @Delete('periods/:id')
  @RequirePermission('school.students.manage')
  @BranchScoped()
  async removePeriod(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.timetables.removePeriod(tx, ctxOf(req), scope, id),
    );
    return { id };
  }

  @Get('settings')
  @RequirePermission('school.students.view')
  @BranchShared()
  settings(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => settingsOf(tx));
  }

  @Put('settings')
  @RequirePermission('school.students.manage')
  async saveSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.family.saveSettings(tx, ctxOf(req), body));
    return body;
  }

  @Get('sibling-discount')
  @RequirePermission('school.enroll')
  @BranchScoped()
  sibling(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SiblingQuery)) q: z.infer<typeof SiblingQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.fees.sibling(tx, scope, q.groupId, q.studentId));
  }

  @Post('groups/:id/promote')
  @HttpCode(200)
  @RequirePermission('school.enroll')
  @BranchScoped()
  promote(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PromoteBody)) body: z.infer<typeof PromoteBody>,
  ) {
    const scope = branchScope(req);
    // Switching the old class off is a change to the class itself.
    if (body.closeSource && !AuthzService.allows(req.grants!, 'school.students.manage')) {
      throw new ForbiddenException({ code: 'FORBIDDEN' });
    }
    return inTenant(this.prisma, req, (tx) => this.fees.promote(tx, ctxOf(req), scope, id, body));
  }

  @Get('guardians/:id')
  @RequirePermission('school.fees.view')
  @BranchScoped()
  guardian(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.family.statement(tx, scope, id));
  }

  @Get('certificates/:id')
  @RequirePermission('school.students.view')
  @BranchScoped()
  certificate(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      const enrollment = await tx.scEnrollment.findUnique({
        where: { id },
        select: { groupId: true, branchId: true },
      });
      if (!enrollment || !inBranchScope(scope, enrollment.branchId)) {
        throw new NotFoundException({ code: 'ENROLLMENT_NOT_FOUND' });
      }
      await requireClass(tx, req, enrollment.groupId);
      return this.family.certificate(tx, id);
    });
  }

  @Get('guardians/:id/portal')
  @RequirePermission('school.students.manage')
  @BranchScoped()
  portal(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.messaging.linkStatus(tx, scope, id));
  }

  @Post('guardians/:id/portal')
  @HttpCode(201)
  @RequirePermission('school.students.manage')
  @BranchScoped()
  createPortal(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.messaging.createLink(tx, ctxOf(req), scope, id));
  }

  @Delete('guardians/:id/portal')
  @RequirePermission('school.students.manage')
  @BranchScoped()
  async removePortal(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.messaging.revokeLink(tx, ctxOf(req), scope, id));
    return { id };
  }

  @Get('messages')
  @RequirePermission('school.students.manage')
  @BranchScoped()
  messages(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(MessagesQuery)) q: z.infer<typeof MessagesQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.messaging.list(tx, scope, q.customerId));
  }

  @Post('messages')
  @HttpCode(201)
  @RequirePermission('school.students.manage')
  @BranchScoped()
  sendMessage(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(MessageBody)) body: z.infer<typeof MessageBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.messaging.send(tx, ctxOf(req), scope, body));
  }

  @Post('messages/:id/read')
  @HttpCode(200)
  @RequirePermission('school.students.manage')
  @BranchScoped()
  async readMessage(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.messaging.markRead(tx, scope, id));
    return { id };
  }
}
