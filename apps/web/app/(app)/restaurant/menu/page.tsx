'use client';

import { useState } from 'react';
import { BranchPicker } from '../../../../components/restaurant/branch-picker';
import {
  R,
  useBranch,
  useLive,
  type Menu,
  type MenuItem,
  type Named,
  type OptionGroup,
} from '../../../../components/restaurant/data';
import { CourseList } from '../../../../components/restaurant/course-list';
import { MenuItemDialog } from '../../../../components/restaurant/menu-item-dialog';
import { MenuItems } from '../../../../components/restaurant/menu-items';
import { NameList } from '../../../../components/restaurant/name-list';
import { OptionGroups } from '../../../../components/restaurant/option-groups';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

export default function RestaurantMenuPage() {
  const { access } = useSession();
  const settings = canCompany(access, 'restaurant.settings.manage');
  const { branches, branchId, choose, error: branchError } = useBranch();
  const menu = useLive(() => api<Menu>(`${R}/menu?branchId=${branchId}`), branchId);
  const stations = useLive(() => api<Named[]>(`${R}/stations`), settings ? 'stations' : null);
  const groups = useLive(
    () => api<OptionGroup[]>(`${R}/option-groups`),
    settings ? 'groups' : null,
  );
  const [editing, setEditing] = useState<{ item?: MenuItem; sectionId?: string } | null>(null);
  const error = branchError ?? menu.error ?? stations.error ?? groups.error;
  const changed = () => {
    menu.reload();
    groups.reload();
  };

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('قائمة الطعام')}</h1>
          <p>{tr('الأسعار من بطاقة الصنف كما كُتبت فيها. «نفد» يخص الفرع المختار ويُلغى يدويًا.')}</p>
        </div>
        <div className="t-row t-push">
          <BranchPicker branches={branches} value={branchId} onChange={choose} />
          {settings ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={!menu.data?.sections.length}
              onClick={() => setEditing({})}
            >
              {tr('إضافة صنف')}
            </button>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {!menu.data || !branchId ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <div className={settings ? 'rs-cols' : undefined}>
          <MenuItems
            menu={menu.data}
            branchId={branchId}
            onEdit={settings ? (item, sectionId) => setEditing({ item, sectionId }) : undefined}
            onChanged={menu.reload}
          />
          {settings ? (
            <div className="rs-side">
              <NameList
                title={tr('أقسام القائمة')}
                noun={tr('قسم', undefined, 'noun')}
                path="sections"
                items={menu.data.sections}
                onChanged={menu.reload}
              />
              <CourseList sections={menu.data.sections} onChanged={menu.reload} />
              <OptionGroups groups={groups.data ?? []} onChanged={changed} />
            </div>
          ) : null}
        </div>
      )}
      {editing && menu.data ? (
        <MenuItemDialog
          item={editing.item}
          sectionId={editing.sectionId}
          sections={menu.data.sections}
          stations={stations.data ?? []}
          groups={groups.data ?? []}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            menu.reload();
          }}
        />
      ) : null}
    </>
  );
}
