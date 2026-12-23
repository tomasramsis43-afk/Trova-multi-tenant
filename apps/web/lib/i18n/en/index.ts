// Accounting terms, used the same way in every area:
//   مرحّل / ترحيل: Posted / Post        مسودة: Draft
//   إشعار دائن: Credit note             إشعار مدين: Debit note
//   سند قبض: Receipt                    سند صرف للمورد: Supplier payment
//   قيد (يومية): Journal entry          فترة مالية: Fiscal period
//   ضريبة القيمة المضافة: VAT

import type { Dictionary } from '../index';
import { common } from './common';
import { home } from './home';
import { inventory } from './inventory';
import { labels } from './labels';
import { messages } from './messages';
import { misc } from './misc';
import { nav } from './nav';
import { publicPages } from './public';
import { purchases } from './purchases';
import { sales } from './sales';
import { shell } from './shell';

/** Every area's sentences. Loaded as one chunk, only when English is chosen. */
const en: Dictionary = {
  // An Arabic sentence shared by two areas takes the later wording.
  ...messages,
  ...nav,
  ...labels,
  ...home,
  ...publicPages,
  ...shell,
  ...misc,
  ...sales,
  ...purchases,
  ...inventory,
  ...common,
};

export default en;
