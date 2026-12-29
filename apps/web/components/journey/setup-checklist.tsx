'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { readFlag, writeFlag } from '../../lib/device-flags';
import { api, ApiError } from '../../lib/api';
import { journeyOf, type SetupStepId } from '../../lib/journey';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Messages, useAction } from '../sales/common';
import { Dialog, Loading } from '../ui';
import { mayReceive } from './may-receive';
import { saleTax, type TaxCode } from './sale-tax';
import { StarterButton } from './starter-button';
import type { Setup } from './use-setup';
import { tr } from '../../lib/i18n';

// Opened by a click only, so their code waits for it.
const ProjectDialog = dynamic(
  () => import('../projects/project-dialog').then((m) => m.ProjectDialog),
  {
    ssr: false,
  },
);
const QuickCustomer = dynamic(() => import('./quick-customer').then((m) => m.QuickCustomer), {
  ssr: false,
  loading: () => <Loading />,
});
const QuickDish = dynamic(() => import('./quick-dish').then((m) => m.QuickDish), {
  ssr: false,
  loading: () => <Loading />,
});
const DrugDialog = dynamic(() => import('../pharmacy/drug-dialog').then((m) => m.DrugDialog), {
  ssr: false,
  loading: () => <Loading />,
});
const QuickItem = dynamic(() => import('./quick-item').then((m) => m.QuickItem), {
  ssr: false,
  loading: () => <Loading />,
});
const QuickPart = dynamic(() => import('./quick-part').then((m) => m.QuickPart), {
  ssr: false,
  loading: () => <Loading />,
});
const QuickProduct = dynamic(() => import('./quick-product').then((m) => m.QuickProduct), {
  ssr: false,
  loading: () => <Loading />,
});
const QuickReceive = dynamic(() => import('./quick-receive').then((m) => m.QuickReceive), {
  ssr: false,
});
const QuickStock = dynamic(() => import('./quick-stock').then((m) => m.QuickStock), {
  ssr: false,
  loading: () => <Loading />,
});
const QuickTables = dynamic(() => import('./quick-tables').then((m) => m.QuickTables), {
  ssr: false,
  loading: () => <Loading />,
});
const DoctorDialog = dynamic(() => import('../clinic/doctor-dialog').then((m) => m.DoctorDialog), {
  ssr: false,
  loading: () => <Loading />,
});
const PatientDialog = dynamic(
  () => import('../clinic/patient-dialog').then((m) => m.PatientDialog),
  { ssr: false, loading: () => <Loading /> },
);
const RepDialog = dynamic(() => import('../distribution/rep-dialog').then((m) => m.RepDialog), {
  ssr: false,
  loading: () => <Loading />,
});
const RouteDialog = dynamic(
  () => import('../distribution/route-dialog').then((m) => m.RouteDialog),
  { ssr: false, loading: () => <Loading /> },
);
const QuickShopOpen = dynamic(() => import('./quick-shop-open').then((m) => m.QuickShopOpen), {
  ssr: false,
  loading: () => <Loading />,
});
const QuickWebProduct = dynamic(
  () => import('./quick-web-product').then((m) => m.QuickWebProduct),
  {
    ssr: false,
    loading: () => <Loading />,
  },
);

const STEPS: Record<SetupStepId, { title: string; hint: string }> = {
  company: { title: 'بيانات شركتك', hint: 'الاسم والرقم الضريبي' },
  customer: { title: 'أول عميل', hint: 'يكفي الاسم والجوال' },
  project: { title: 'أول مشروع', hint: 'اسمه وقيمته وبنود العقد' },
  items: { title: 'الأصناف', hint: 'اسم وسعر، أو من ملف Excel' },
  till: { title: 'افتح الكاشير', hint: 'وبيع أول فاتورة' },
  recipe: { title: 'أول منتج', hint: 'المواد الخام وكمياتها' },
  materials: { title: 'رصيد المواد الخام', hint: 'الموجود في المستودع حاليًا' },
  menu: { title: 'قائمة الطعام', hint: 'أطباقك وأسعارها' },
  tables: { title: 'الطاولات', hint: 'عددها في الصالة' },
  device: { title: 'استلم أول جهاز', hint: 'العميل والجهاز والعطل' },
  parts: { title: 'قطع الغيار', hint: 'سعرها ورصيدك منها' },
  webProducts: { title: 'المنتجات', hint: 'الصورة والسعر والكمية' },
  delivery: { title: 'التوصيل والدفع', hint: 'ثم أرسل رابط متجرك إلى العملاء' },
  doctor: { title: 'أول طبيب', hint: 'القسم وسعر الكشف' },
  patient: { title: 'أول مريض', hint: 'يكفي الاسم والجوال' },
  rep: { title: 'أول مندوب', hint: 'اسمه، وتُنشأ سيارته تلقائيًا' },
  route: { title: 'أول خط سير', hint: 'أيامه وعملاؤه بالترتيب' },
  property: { title: 'أول عقار', hint: 'اسمه ووحداته' },
  lease: { title: 'أول عقد', hint: 'إيجار أو بيع لوحدة شاغرة' },
  rooms: { title: 'الغرف', hint: 'أنواعها وأسعارها وأرقامها' },
  booking: { title: 'أول حجز', hint: 'النزيل والغرفة والتواريخ' },
  group: { title: 'أول فصل أو دورة', hint: 'الاسم والرسوم وتاريخ البداية' },
  student: { title: 'أول تسجيل', hint: 'الطالب وولي الأمر والأقساط' },
  vehicle: { title: 'أول سيارة', hint: 'رقم اللوحة والعداد ومواعيد الورق' },
  driver: { title: 'أول سائق', hint: 'اسمه ورخصته' },
  trip: { title: 'أول رحلة', hint: 'العميل والمسار والسيارة والسعر' },
  rental: { title: 'أول حجز', hint: 'العميل والسيارة والتواريخ' },
};

/** What a line of business calls its own details. */
const COMPANY_TITLE: Record<string, string> = {
  factory: 'بيانات المصنع',
  workshop: 'بيانات الورشة',
  restaurant: 'بيانات المطعم',
  cafe: 'بيانات المقهى',
  field_service: 'بيانات المركز',
  ecommerce: 'بيانات المتجر',
  clinic: 'بيانات العيادة',
  hospital: 'بيانات المستشفى',
  distribution: 'بيانات الشركة',
  real_estate: 'بيانات المكتب',
  hotel: 'بيانات الفندق',
  school: 'بيانات المدرسة',
  training: 'بيانات المركز',
  transport: 'بيانات الشركة',
  car_rental: 'بيانات المكتب',
};
const SHOP_TITLE = 'بيانات المحل';

function companyTitle(sector: string | null | undefined): string {
  if (sector && Object.hasOwn(COMPANY_TITLE, sector)) return COMPANY_TITLE[sector]!;
  return journeyOf(sector)?.kind === 'retail' ? SHOP_TITLE : STEPS.company.title;
}

function left(n: number): string {
  if (n === 1) return tr('بقيت خطوة واحدة');
  if (n === 2) return tr('بقيت خطوتان');
  return tr('بقيت {n} خطوات', { n });
}

export function SetupChecklist({ setup, onChange }: { setup: Setup; onChange: () => void }) {
  const router = useRouter();
  const { access } = useSession();
  const [later, setLater] = useState(() => readFlag('setup-later', access.companyId));
  const [adding, setAdding] = useState<
    | 'customer'
    | 'project'
    | 'items'
    | 'recipe'
    | 'materials'
    | 'menu'
    | 'tables'
    | 'device'
    | 'parts'
    | 'webProducts'
    | 'delivery'
    | 'doctor'
    | 'patient'
    | 'rep'
    | 'route'
    | null
  >(null);
  const tax = useAction();
  // A pharmacy's first items are medicines, sold by batch with an expiry date.
  const pharmacy = access.company.sector === 'pharmacy' && access.modules.includes('pharmacy');
  const next = setup.steps.find((s) => !s.done);
  if (!next) return null;
  const count = setup.steps.filter((s) => !s.done).length;
  const keep = (on: boolean) => {
    writeFlag('setup-later', access.companyId, on);
    setLater(on);
  };

  if (later) {
    return (
      <p className="t-slim">
        <span>{left(count)}</span>
        <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={() => keep(false)}>
          {tr('أكملها')}
        </button>
      </p>
    );
  }

  const start = (id: SetupStepId) => {
    const label = tr('ابدأ');
    const button = (onClick: () => void) => (
      <button type="button" className="t-btn t-btn-primary" onClick={onClick}>
        {label}
      </button>
    );
    if (id === 'company') {
      return (
        <Link className="t-btn t-btn-primary" href="/settings/company">
          {label}
        </Link>
      );
    }
    // Both are made on the properties screen, where each unit has its own buttons.
    if (id === 'property' || id === 'lease') {
      const may =
        id === 'property'
          ? can(access, 'realestate.properties.manage')
          : can(access, 'realestate.leases.manage') || can(access, 'realestate.sales.manage');
      return may ? (
        <Link className="t-btn t-btn-primary" href="/realestate">
          {label}
        </Link>
      ) : null;
    }
    if (id === 'rooms' || id === 'booking') {
      const may =
        id === 'rooms'
          ? can(access, 'hotel.rooms.manage')
          : can(access, 'hotel.reservations.manage');
      return may ? (
        <Link className="t-btn t-btn-primary" href={id === 'rooms' ? '/hotel/rooms' : '/hotel'}>
          {label}
        </Link>
      ) : null;
    }
    if (id === 'group' || id === 'student') {
      const may =
        id === 'group' ? can(access, 'school.students.manage') : can(access, 'school.enroll');
      return may ? (
        <Link className="t-btn t-btn-primary" href="/school">
          {label}
        </Link>
      ) : null;
    }
    if (id === 'vehicle' || id === 'driver' || id === 'trip' || id === 'rental') {
      const [permission, href] = {
        vehicle: ['fleet.vehicles.manage', '/fleet/vehicles'],
        driver: ['fleet.vehicles.manage', '/fleet/drivers'],
        trip: ['fleet.trips.manage', '/fleet'],
        rental: ['fleet.rentals.manage', '/fleet/rentals'],
      }[id];
      // The screen behind the button is read with the matching view permission.
      return can(access, permission!) && can(access, permission!.replace('.manage', '.view')) ? (
        <Link className="t-btn t-btn-primary" href={href!}>
          {label}
        </Link>
      ) : null;
    }
    if (id === 'customer') {
      return canCompany(access, 'sales.customers.manage') ? button(() => setAdding(id)) : null;
    }
    if (id === 'items') {
      return setup.companyKnown && canCompany(access, 'inventory.items.manage')
        ? button(() => setAdding(id))
        : null;
    }
    if (id === 'menu') {
      // A dish takes its tax from the company's VAT number: never guessed.
      return setup.companyKnown &&
        can(access, 'sales.invoices.view') &&
        canCompany(access, 'restaurant.settings.manage') &&
        canCompany(access, 'inventory.items.manage')
        ? button(() => setAdding(id))
        : null;
    }
    if (id === 'device') {
      return mayReceive(access) ? button(() => setAdding(id)) : null;
    }
    if (id === 'parts') {
      return setup.companyKnown &&
        canCompany(access, 'inventory.items.manage') &&
        canCompany(access, 'inventory.adjustments.create') &&
        canCompany(access, 'inventory.adjustments.post')
        ? button(() => setAdding(id))
        : null;
    }
    if (id === 'webProducts') {
      return setup.companyKnown &&
        canCompany(access, 'inventory.items.manage') &&
        canCompany(access, 'shop.products.manage')
        ? button(() => setAdding(id))
        : null;
    }
    if (id === 'delivery') {
      return canCompany(access, 'shop.settings.manage') && canCompany(access, 'website.site.manage')
        ? button(() => setAdding(id))
        : null;
    }
    if (id === 'doctor') {
      return canCompany(access, 'clinic.setup.manage') ? button(() => setAdding(id)) : null;
    }
    if (id === 'patient') {
      return canCompany(access, 'clinic.patients.manage') ? button(() => setAdding(id)) : null;
    }
    if (id === 'rep' || id === 'route') {
      return canCompany(access, 'distribution.setup.manage') ? button(() => setAdding(id)) : null;
    }
    if (id === 'tables') {
      return can(access, 'restaurant.settings.manage') ? button(() => setAdding(id)) : null;
    }
    if (id === 'recipe') {
      return setup.companyKnown &&
        canCompany(access, 'manufacturing.recipes.manage') &&
        canCompany(access, 'inventory.items.manage')
        ? button(() => setAdding(id))
        : null;
    }
    if (id === 'materials') {
      return canCompany(access, 'inventory.stock.view') ? button(() => setAdding(id)) : null;
    }
    if (id === 'till') {
      return can(access, 'pos.sales.create') ? (
        <Link className="t-btn t-btn-primary" href="/pos">
          {label}
        </Link>
      ) : null;
    }
    if (!can(access, 'projects.projects.manage')) return null;
    return button(() => {
      if (setup.bareProject) router.push(`/projects/${setup.bareProject}?tab=billing`);
      else setAdding(id);
    });
  };

  // Which tax applies is known only once the company step is answered.
  const taxKnown = setup.companyKnown;
  const addTax = () =>
    void tax.run(async () => {
      const id = saleTax(await api<TaxCode[]>('/v1/sales/tax-codes'), setup.registered);
      if (!id) throw new ApiError(400, 'TAX_CODE_NOT_FOUND');
      for (const item of setup.untaxed) {
        await api(`/v1/inventory/items/${item}`, { method: 'PATCH', body: { saleTaxCodeId: id } });
      }
      onChange();
    });

  return (
    <section className="t-panel" aria-labelledby="h-setup">
      <div className="t-panel-b">
        <h2 id="h-setup">{left(count)}</h2>
        {setup.starterMissing ? <StarterButton onDone={onChange} /> : null}
        <Messages error={tax.error} />
        {taxKnown && setup.untaxed.length && canCompany(access, 'inventory.items.manage') ? (
          <p className="t-slim">
            <span>
              {tr('{n} أصناف بسعر وبدون ضريبة، فلا تظهر في الكاشير', { n: setup.untaxed.length })}
            </span>
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              disabled={tax.busy}
              onClick={addTax}
            >
              {tr('أضف الضريبة لها')}
            </button>
          </p>
        ) : null}
      </div>
      <ol className="t-rows">
        {setup.steps.map((s, i) => (
          <li key={s.id}>
            <span className={`t-step-dot${s.done ? ' is-done' : ''}`} aria-hidden="true">
              {s.done ? '✓' : i + 1}
            </span>
            <span className="t-grow">
              <b>
                {tr(s.id === 'company' ? companyTitle(access.company.sector) : STEPS[s.id].title)}
              </b>
              <small>{s.done ? tr('تم') : tr(STEPS[s.id].hint)}</small>
              {s.id === 'till' && can(access, 'pos.devices.manage') ? (
                <small>
                  <Link href="/pos-admin">
                    {tr('هل تقبل الدفع بالبطاقة؟ أضف طريقة الدفع من هنا')}
                  </Link>
                </small>
              ) : null}
              {s.id === 'company' && !s.done ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => {
                    writeFlag('no-vat', access.companyId, true);
                    onChange();
                  }}
                >
                  {tr('غير مسجلين في ضريبة القيمة المضافة')}
                </button>
              ) : null}
            </span>
            {s === next ? start(s.id) : null}
          </li>
        ))}
      </ol>
      <div className="t-panel-f">
        <button type="button" className="t-btn t-btn-ghost" onClick={() => keep(true)}>
          {tr('أكمل لاحقًا')}
        </button>
      </div>
      {adding === 'customer' ? (
        <Dialog
          title={tr('أول عميل')}
          onClose={() => setAdding(null)}
          footer={
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setAdding(null)}>
              {tr('إغلاق')}
            </button>
          }
        >
          <QuickCustomer
            onCancel={() => setAdding(null)}
            onCreated={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'items' && pharmacy ? (
        <DrugDialog
          onClose={() => setAdding(null)}
          onSaved={() => {
            setAdding(null);
            onChange();
          }}
        />
      ) : null}
      {adding === 'items' && !pharmacy ? (
        <Dialog
          title={tr('الأصناف')}
          onClose={() => {
            setAdding(null);
            onChange();
          }}
          footer={null}
        >
          <QuickItem
            registered={setup.registered}
            onClose={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'menu' ? (
        <Dialog
          wide
          title={tr('قائمة الطعام')}
          onClose={() => {
            setAdding(null);
            onChange();
          }}
          footer={null}
        >
          <QuickDish
            registered={setup.registered}
            onClose={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'device' ? <QuickReceive onClose={() => setAdding(null)} /> : null}
      {adding === 'parts' ? (
        <Dialog
          title={tr('قطع الغيار')}
          onClose={() => {
            setAdding(null);
            onChange();
          }}
          footer={null}
        >
          <QuickPart
            registered={setup.registered}
            onClose={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'doctor' ? (
        <DoctorDialog
          onClose={() => setAdding(null)}
          onSaved={() => {
            setAdding(null);
            onChange();
          }}
        />
      ) : null}
      {adding === 'patient' ? (
        <PatientDialog
          onClose={() => setAdding(null)}
          onSaved={() => {
            setAdding(null);
            onChange();
          }}
        />
      ) : null}
      {adding === 'rep' ? (
        <RepDialog
          onClose={() => setAdding(null)}
          onSaved={() => {
            setAdding(null);
            onChange();
          }}
        />
      ) : null}
      {adding === 'route' ? (
        <RouteDialog
          onClose={() => setAdding(null)}
          onSaved={() => {
            setAdding(null);
            onChange();
          }}
        />
      ) : null}
      {adding === 'webProducts' ? (
        <Dialog
          title={tr('منتج جديد')}
          onClose={() => {
            setAdding(null);
            onChange();
          }}
          footer={null}
        >
          <QuickWebProduct
            registered={setup.registered}
            onClose={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'delivery' ? (
        <Dialog
          title={tr('التوصيل والدفع')}
          onClose={() => {
            setAdding(null);
            onChange();
          }}
          footer={null}
        >
          <QuickShopOpen
            onClose={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'tables' ? (
        <Dialog
          title={tr('الطاولات')}
          onClose={() => {
            setAdding(null);
            onChange();
          }}
          footer={null}
        >
          <QuickTables
            onCancel={() => {
              setAdding(null);
              onChange();
            }}
            onDone={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'recipe' ? (
        <Dialog wide title={tr('أول منتج')} onClose={() => setAdding(null)} footer={null}>
          <QuickProduct
            registered={setup.registered}
            onCancel={() => setAdding(null)}
            onDone={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'materials' ? (
        <Dialog wide title={tr('رصيد المواد الخام')} onClose={() => setAdding(null)} footer={null}>
          <QuickStock
            onCancel={() => setAdding(null)}
            onDone={() => {
              setAdding(null);
              onChange();
            }}
          />
        </Dialog>
      ) : null}
      {adding === 'project' ? (
        <ProjectDialog
          onClose={() => setAdding(null)}
          onSaved={(id) => router.push(`/projects/${id}?tab=billing`)}
        />
      ) : null}
    </section>
  );
}
