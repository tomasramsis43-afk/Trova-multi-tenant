'use client';

import { useState } from 'react';
import { tr } from '../../lib/i18n';

const ACTIVITIES = [
  {
    name: 'متجر تجزئة أو جملة',
    tone: 'blue',
    line: 'بِع من الكاشير، واعرف ما نقص من الرف وما كسبته اليوم.',
    sections: ['اليوم', 'البيع', 'الأصناف', 'المشتريات', 'الماليات'],
  },
  {
    name: 'مطعم أو مقهى',
    tone: 'peach',
    line: 'يصل الطلب من الطاولة إلى المطبخ، وتُخصم المكونات من المخزون.',
    sections: ['اليوم', 'الطاولات', 'المطبخ', 'قائمة الطعام', 'الماليات'],
  },
  {
    name: 'مقاولات',
    tone: 'violet',
    line: 'كل مشروع بمستخلصاته ومصروفاته وربحه.',
    sections: ['اليوم', 'المشاريع', 'المستخلصات', 'المشتريات', 'الماليات'],
  },
  {
    name: 'مصنع أو ورشة',
    tone: 'blue',
    line: 'اعرف المواد الخام الناقصة قبل أن تبدأ، وتكلفة ما أنتجته بعد أن تنتهي.',
    sections: ['اليوم', 'الطلبيات', 'الإنتاج', 'المواد الخام', 'الماليات'],
  },
  {
    name: 'صيانة',
    tone: 'peach',
    line: 'من استلام الجهاز حتى تسليمه بفاتورته.',
    sections: ['اليوم', 'الأوامر', 'الأجهزة', 'قطع الغيار', 'الماليات'],
  },
  {
    name: 'متجر إلكتروني',
    tone: 'violet',
    line: 'متجرك وطلباتك ومخزونك في مكان واحد.',
    sections: ['اليوم', 'الطلبات', 'المنتجات', 'المتجر', 'الماليات'],
  },
] as const;

export function ActivityPicker() {
  const [picked, setPicked] = useState(0);
  return (
    <div className="hp-picker">
      <div className="hp-jobs">
        {ACTIVITIES.map((activity, i) => (
          <button
            key={activity.name}
            type="button"
            className="hp-job"
            aria-pressed={i === picked}
            onClick={() => setPicked(i)}
          >
            {tr(activity.name)}
          </button>
        ))}
      </div>
      {/* All panels share one cell, so the tallest sets the height and nothing jumps. */}
      <div className="hp-panels" aria-live="polite">
        {ACTIVITIES.map((activity, i) => (
          <div
            key={activity.name}
            className={`hp-panel hp-panel-${activity.tone}`}
            data-shown={i === picked}
          >
            <p>{tr(activity.line)}</p>
            <ul>
              {activity.sections.map((section) => (
                <li key={section}>{tr(section)}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
