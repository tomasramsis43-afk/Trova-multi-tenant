'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { Alert, Dialog, SelectField } from '../ui';
import { CandidateSearch } from './candidate-search';
import {
  R,
  useRun,
  type Candidate,
  type MenuItem,
  type MenuSection,
  type Named,
  type OptionGroup,
} from './data';
import { tr } from '../../lib/i18n';

/** Adds an item to the menu, or changes its section, station and option groups. */
export function MenuItemDialog({
  item,
  sectionId: current,
  sections,
  stations,
  groups,
  onDone,
  onClose,
}: {
  /** Left out when adding. */
  item?: MenuItem;
  sectionId?: string;
  sections: MenuSection[];
  stations: Named[];
  groups: OptionGroup[];
  onDone: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Candidate | null>(null);
  const [sectionId, setSectionId] = useState(current ?? sections[0]?.id ?? '');
  const [stationId, setStationId] = useState(item?.stationId ?? '');
  const [groupIds, setGroupIds] = useState<string[]>(item?.groupIds ?? []);
  const { busy, error, run } = useRun();

  const save = () =>
    run(async () => {
      const body = { sectionId, stationId: stationId || null, groupIds };
      if (item) await api(`${R}/menu-items/${item.id}`, { method: 'PATCH', body });
      else {
        await api(`${R}/menu-items`, {
          method: 'POST',
          body: {
            itemId: picked!.id,
            sectionId,
            ...(stationId ? { stationId } : {}),
            groupIds,
          },
        });
      }
      onDone();
    });
  const remove = () =>
    run(async () => {
      await api(`${R}/menu-items/${item!.id}`, { method: 'DELETE' });
      onDone();
    });

  return (
    <Dialog
      wide
      title={item ? item.name : picked ? picked.name : tr('إضافة صنف للقائمة')}
      onClose={onClose}
      footer={
        <>
          {item ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => void remove()}
            >
              {tr('إزالة من القائمة')}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !sectionId || (!item && !picked)}
            onClick={() => void save()}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!item && !picked ? (
        <CandidateSearch onPick={setPicked} />
      ) : (
        <>
          <SelectField
            label={tr('القسم', undefined, 'menu')}
            value={sectionId}
            onChange={(e) => setSectionId(e.target.value)}
          >
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('محطة المطبخ')}
            value={stationId}
            onChange={(e) => setStationId(e.target.value)}
          >
            <option value="">{tr('بدون محطة (يُعتبر جاهزًا عند الإرسال)')}</option>
            {stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>
          {groups.length ? (
            <fieldset className="rs-group">
              <legend>{tr('مجموعات الخيارات')}</legend>
              {groups.map((g) => (
                <label className="t-check" key={g.id}>
                  <input
                    type="checkbox"
                    checked={groupIds.includes(g.id)}
                    onChange={(e) =>
                      setGroupIds((ids) =>
                        e.target.checked ? [...ids, g.id] : ids.filter((x) => x !== g.id),
                      )
                    }
                  />
                  {g.name}
                </label>
              ))}
            </fieldset>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
