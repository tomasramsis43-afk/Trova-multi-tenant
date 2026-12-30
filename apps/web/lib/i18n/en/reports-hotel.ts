import type { Dictionary } from '../index';

export const hotelReports: Dictionary = {
  'نوع الغرفة': 'Room type',
  'رقم الحجز': 'Reservation no.',
  الليالي: 'Nights',
  'الليالي المتاحة': 'Room nights available',
  'الليالي المباعة': 'Room nights sold',
  'متوسط سعر الليلة': 'Average daily rate (ADR)',
  'الإيراد لكل غرفة متاحة': 'Revenue per available room (RevPAR)',
  'قيمة الليالي': 'Value of nights',
  'الأداء اليومي للغرف': 'Daily room performance',
  'الإشغال ومتوسط سعر الليلة والإيراد لكل غرفة متاحة يوميًا حتى اليوم، بسعر الحجز شامل الضريبة دون الرسوم والخدمات والإشعارات الدائنة. تُحسب بغرفة الحجز وسعره الحاليين.':
    'Occupancy, ADR and RevPAR for each day up to today, at the booked rate including tax, without fees, extras or credit notes. Uses each reservation’s current room and rate.',
  'الأداء حسب نوع الغرفة': 'Performance by room type',
  'إشغال كل نوع وسعره وإيراده بسعر الحجز شامل الضريبة، ومتوسط إقامة من غادر في الفترة، حسب النوع الحالي لكل غرفة. تُحسب بغرفة الحجز وسعره الحاليين.':
    'Occupancy, rate and revenue of each type at the booked rate including tax, and the average stay of those who left in the period, by the current type of each room. Uses each reservation’s current room and rate.',
  'متوسط الإقامة بالليالي': 'Average stay (nights)',
  'الإقامات المنتهية': 'Departed stays',
  'استغلال الغرف': 'Room utilisation',
  'الليالي المباعة والشاغرة لكل غرفة حتى اليوم، وقيمتها بسعر الحجز شامل الضريبة. تاريخ التوقف للصيانة غير مسجل فتُحسب لياليه متاحة. تُحسب بغرفة الحجز وسعره الحاليين.':
    'Nights sold and empty of each room up to today, valued at the booked rate including tax. When a room was out of order is not recorded, so those nights count as available. Uses each reservation’s current room and rate.',
  'الليالي الشاغرة': 'Empty nights',
  'آخر ليلة مباعة': 'Last night sold',
  'الإشغال المتوقع': 'Occupancy forecast',
  'الوصول والمغادرة والغرف المشغولة أو المحجوزة خلال 30 يومًا من اليوم، وقيمة لياليها شاملة الضريبة حسب الحجوزات الحالية.':
    'Arrivals, departures and rooms occupied or booked over 30 days from today, with the value of those nights including tax, from the reservations as they are now.',
  'الوصول المنتظر': 'Expected arrivals',
  'المغادرة المنتظرة': 'Expected departures',
  'الغرف المشغولة أو المحجوزة': 'Rooms occupied or booked',
  'الوصول والمغادرة': 'Arrivals and departures',
  'الحجوزات التي يقع وصولها أو مغادرتها في الفترة، دون الملغاة ومن لم يحضر.':
    'Reservations arriving or departing in the period, without cancellations and no-shows.',
  مغادرة: 'Departure',
  الأشخاص: 'People',
  'النزلاء المقيمون وأرصدتهم': 'In-house guests and balances',
  'المقيمون الآن، وحساب إقامتهم حتى المغادرة المقررة (أو حتى اليوم لمن تجاوزها) شاملًا الضريبة والرسم، ناقص دفعاتهم المقدمة.':
    'Guests in house now, their bill up to the booked departure (or today for those past it) including tax and fee, less their deposits.',
  'حساب الإقامة': 'Stay bill',
  'الدفعات المقدمة': 'Deposits',
  'الحجوزات الملغاة وعدم الحضور': 'Cancellations and no-shows',
  'حسب تاريخ الوصول المقرر: الليالي المفقودة وقيمتها، ورسم الإلغاء المفوتر شامل الضريبة. تاريخ الإلغاء نفسه غير مسجل.':
    'By planned arrival date: nights lost and their value, and the cancellation fee invoiced including tax. The date of cancelling is not recorded.',
  'نسبة الإلغاء وعدم الحضور': 'Cancellation and no-show rate',
  'رسم الإلغاء': 'Cancellation fee',
  'إيراد الإقامة والخدمات': 'Accommodation and extras revenue',
  'بنود فواتير الإقامة ورسوم الإلغاء المرحلة حسب تاريخ الفاتورة، ناقص الإشعارات الدائنة في تاريخها.':
    'Lines of posted stay and cancellation fee invoices by invoice date, less credit notes on their own date.',
  'نوع الإيراد': 'Revenue type',
  الإقامة: 'Accommodation',
  'خدمات ورسوم': 'Extras and fees',
  'دفعات الحجوزات وسندات فواتير الإقامة في كل صندوق أو بنك، ناقص المردود والملغى، كلٌّ في يومه.':
    'Reservation deposits and receipts of stay invoices in each cash box or bank, less refunds and reversals, each on its own day.',
  'المبالغ المتبقية بعد المغادرة': 'Balances owed after check-out',
  'فواتير الإقامة ورسوم الإلغاء التي لم تُسدد بالكامل حتى الآن، دون خصم المبالغ غير الموزعة على فواتير.':
    'Stay and cancellation fee invoices not fully paid yet, unallocated money not deducted.',
  'قيمة الفاتورة': 'Invoice amount',
  'النزلاء حسب الجنسية': 'Guests by nationality',
  'من سجل دخوله في الفترة حسب الجنسية كما كُتبت عند الاستقبال، وليالي كل نزيل من إقامته كاملة.':
    'Guests checked in during the period by nationality as written at the desk; each guest counts the nights of the whole stay.',
  'ليالي النزلاء': 'Guest nights',
  'مصادر الحجز': 'Booking sources',
  'الحجوزات التي يقع وصولها في الفترة حسب مصدرها، وليالي ما لم يُلغَ منها وقيمته شاملة الضريبة.':
    'Bookings arriving in the period by source, with the nights and tax-inclusive value of those not cancelled.',
  'الملغاة ولم يحضر': 'Cancelled and no-show',
};
