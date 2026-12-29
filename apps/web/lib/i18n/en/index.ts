// Accounting terms, used the same way in every area:
//   مرحّل / ترحيل: Posted / Post        مسودة: Draft
//   إشعار دائن: Credit note             إشعار مدين: Debit note
//   سند قبض: Receipt                    سند صرف للمورد: Supplier payment
//   قيد (يومية): Journal entry          فترة مالية: Fiscal period
//   ضريبة القيمة المضافة: VAT

import type { Dictionary } from '../index';
import { accounting } from './accounting';
import { approvals } from './approvals';
import { assets } from './assets';
import { cheques } from './cheques';
import { common } from './common';
import { website } from './website';
import { welcome } from './welcome';
import { support } from './support';
import { projects } from './projects';
import { billing } from './billing';
import { marketing } from './marketing';
import { manufacturing } from './manufacturing';
import { clinic } from './clinic';
import { distribution } from './distribution';
import { pharmacy } from './pharmacy';
import { realEstate } from './real-estate';
import { fleet } from './fleet';
import { reports } from './reports';
import { posReports } from './reports-pos';
import { restaurantReports } from './reports-restaurant';
import { pharmacyReports } from './reports-pharmacy';
import { distributionReports } from './reports-distribution';
import { inventoryReports } from './reports-inventory';
import { realEstateReports } from './reports-realestate';
import { hotelReports } from './reports-hotel';
import { schoolReports } from './reports-school';
import { fleetReports } from './reports-fleet';
import { manufacturingReports } from './reports-manufacturing';
import { maintenanceReports } from './reports-maintenance';
import { projectsReports } from './reports-projects';
import { shopReports } from './reports-shop';
import { peopleReports } from './reports-people';
import { salesReports } from './reports-sales';
import { purchasesReports } from './reports-purchases';
import { assetsReports } from './reports-assets';
import { hotel } from './hotel';
import { school } from './school';
import { maintenance } from './maintenance';
import { imports } from './imports';
import { crm } from './crm';
import { einvoicing } from './einvoicing';
import { home } from './home';
import { hr } from './hr';
import { journey } from './journey';
import { inventory } from './inventory';
import { labels } from './labels';
import { messages } from './messages';
import { misc } from './misc';
import { nav } from './nav';
import { pos } from './pos';
import { publicPages } from './public';
import { purchases } from './purchases';
import { recurring } from './recurring';
import { restaurant } from './restaurant';
import { sales } from './sales';
import { settings } from './settings';
import { shell } from './shell';

/** Every area's sentences. Loaded as one chunk, only when English is chosen. */
const en: Dictionary = {
  // An Arabic sentence shared by two areas takes the later wording.
  ...welcome,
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
  ...accounting,
  ...approvals,
  ...recurring,
  ...assets,
  ...settings,
  ...einvoicing,
  ...pos,
  ...restaurant,
  ...hr,
  ...crm,
  ...imports,
  ...maintenance,
  ...clinic,
  ...distribution,
  ...pharmacy,
  ...realEstate,
  ...hotel,
  ...school,
  ...fleet,
  ...reports,
  ...posReports,
  ...restaurantReports,
  ...pharmacyReports,
  ...distributionReports,
  ...inventoryReports,
  ...realEstateReports,
  ...hotelReports,
  ...schoolReports,
  ...fleetReports,
  ...manufacturingReports,
  ...maintenanceReports,
  ...projectsReports,
  ...shopReports,
  ...peopleReports,
  ...salesReports,
  ...purchasesReports,
  ...assetsReports,
  ...manufacturing,
  ...marketing,
  ...billing,
  ...projects,
  ...journey,
  ...support,
  ...website,
  ...cheques,
  ...common,
};

export default en;
