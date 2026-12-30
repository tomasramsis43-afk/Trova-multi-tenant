import type { Dictionary } from '../index';

export const messages: Dictionary = {
  'تعذّر الاتصال بالخادم. تحقق من الإنترنت ثم أعد المحاولة.':
    'Could not reach the server. Check your internet connection and try again.',
  'حدث خطأ في الخادم. أعد المحاولة بعد قليل.': 'A server error happened. Try again shortly.',
  'تعارضت هذه العملية مع عملية أخرى. أعد المحاولة.':
    'This conflicted with another operation. Try again.',
  'لم يكتمل الطلب. أعد المحاولة.': 'The request did not complete. Try again.',
  'بعض البيانات غير صحيحة. راجع الحقول ثم أعد المحاولة.':
    'Some data is not valid. Check the fields and try again.',
  'محاولات كثيرة في وقت قصير. انتظر قليلًا ثم أعد المحاولة.':
    'Too many attempts in a short time. Wait a moment and try again.',
  'الشركة غير موجودة.': 'The company does not exist.',
  'الباقة غير موجودة أو غير منشورة.': 'The plan does not exist or is not published.',
  'توجد باقة بنفس المعرّف في هذه الدولة.':
    'A plan with the same identifier already exists in this country.',
  'الحد الأقصى للمستخدمين أقل من العدد الموجود ضمن السعر.':
    'The maximum number of users is lower than the number included in the price.',
  'آخر يوم مدفوع يجب أن يكون في المستقبل.': 'The last paid day must be in the future.',
  'لا يمكن تمديد التجربة لشركة مفعّلة أو ملغاة.':
    'The trial of an activated or cancelled company cannot be extended.',
  'التذكرة غير موجودة.': 'The ticket does not exist.',
  'الإعلان منتهٍ أو غير موجود.': 'The announcement has ended or does not exist.',
  'التذكرة مغلقة بالفعل.': 'The ticket is already closed.',
  'محاولات كثيرة في وقت قصير. انتظر بضع دقائق ثم أعد المحاولة.':
    'Too many attempts in a short time. Wait a few minutes and try again.',
  'انتهت الجلسة. سجّل الدخول من جديد.': 'Your session has ended. Sign in again.',
  'انتهت صلاحية الصفحة. أعد تحميلها ثم حاول مرة أخرى.':
    'The page has expired. Reload it and try again.',
  'البريد الإلكتروني أو كلمة المرور غير صحيحة.': 'The email or password is incorrect.',
  'لم يتم تأكيد بريدك الإلكتروني بعد. افتح رسالة التأكيد أو اطلب رسالة جديدة.':
    'Your email has not been confirmed yet. Open the confirmation message or ask for a new one.',
  'الرابط غير صالح أو انتهت صلاحيته. اطلب رابطًا جديدًا.':
    'The link is invalid or has expired. Ask for a new link.',
  'أدخل رمز التحقق من تطبيق المصادقة لإكمال الدخول.':
    'Enter the verification code from your authenticator app to finish signing in.',
  'الرمز غير صحيح أو انتهت صلاحيته. أدخل الرمز الظاهر الآن في التطبيق.':
    'The code is incorrect or has expired. Enter the code shown in the app now.',
  'التحقق بخطوتين مفعّل بالفعل على حسابك.': 'Two-step verification is already on for your account.',
  'ابدأ الإعداد من جديد ثم أدخل الرمز.': 'Start the setup again, then enter the code.',
  'فعّل التحقق بخطوتين أولًا، فهو مطلوب لمالك الشركة.':
    'Turn on two-step verification first; it is required for the company owner.',
  'اختر شركة أو أنشئ شركة جديدة أولًا.': 'Choose a company or create a new one first.',
  'لست عضوًا في هذه الشركة.': 'You are not a member of this company.',
  'هذه زيارة دعم مؤقتة، تُنهى من بيانات الشركة.':
    'This is a temporary support visit; end it from the company details.',
  'دخول الدعم للاطلاع فقط، لا يمكن التعديل.':
    'Support access is view only; nothing can be changed.',
  'صاحب الشركة لم يسمح بدخول الدعم الآن.': 'The company owner has not allowed support access now.',
  'أنت عضو في هذه الشركة بالفعل.': 'You are already a member of this company.',
  'هذا الإجراء لصاحب الشركة فقط.': 'This action is for the company owner only.',
  'ليست لديك صلاحية لهذا الإجراء. اطلبها من مالك الشركة.':
    'You do not have permission for this action. Ask the company owner for it.',
  'هذه الوحدة غير مفعّلة في اشتراك الشركة.':
    "This module is not enabled in the company's subscription.",
  'الاشتراك غير نشط، لذلك يمكنك العرض والتصدير فقط.':
    'The subscription is not active, so you can only view and export.',
  'العنصر غير موجود أو تم حذفه.': 'The item does not exist or was deleted.',
  'المحاسبة مُعدّة بالفعل لهذه الشركة.': 'Accounting is already set up for this company.',
  'رمز الحساب مستخدم من قبل.': 'The account code is already used.',
  'رمز مركز التكلفة مستخدم من قبل.': 'The cost center code is already used.',
  'الحساب غير موجود.': 'The account does not exist.',
  'القيد غير موجود.': 'The journal entry does not exist.',
  'القيد مرحّل، ولا يمكن تعديله. اعكسه بقيد جديد.':
    'The journal entry is posted and cannot be edited. Reverse it with a new entry.',
  'الفترة غير موجودة.': 'The fiscal period does not exist.',
  'السنة المالية مقفلة.': 'The fiscal year is closed.',
  'توجد قيود مسودة في هذه الفترة. رحّلها أو احذفها قبل الإقفال.':
    'There are draft journal entries in this period. Post or delete them before closing.',
  'إعادة فتح فترة مقفلة للمالك فقط.': 'Only the owner can reopen a closed period.',
  'تاريخ النهاية قبل تاريخ البداية.': 'The end date is before the start date.',
  'طلب الموافقة غير موجود أو لا يخصك.': 'The approval request does not exist or is not yours.',
  'تاريخ القيد يقع في فترة مقفلة.': 'The entry date falls in a closed period.',
  'تاريخ القيد يقع في فترة مقفلة مؤقتًا. تحتاج صلاحية خاصة للترحيل فيها.':
    'The entry date falls in a soft-closed period. You need a special permission to post in it.',
  'لا توجد فترة مالية تغطي هذا التاريخ.': 'No fiscal period covers this date.',
  'مجموع المدين لا يساوي مجموع الدائن.': 'Total debit does not equal total credit.',
  'سعر الصرف يجب أن يكون أكبر من صفر.': 'The exchange rate must be greater than zero.',
  'عملة السطر تخالف عملة الحساب.': "The line's currency differs from the account's currency.",
  'حساب الصندوق أو البنك بعملة أجنبية غير مدعوم هنا. اختر حسابًا بعملة الشركة.':
    'A cash or bank account in a foreign currency is not supported here. Choose an account in the company currency.',
  'هذه العملة غير مدعومة.': 'This currency is not supported.',
  'عملة الشركة لا تحتاج سعر صرف.': 'The company currency needs no exchange rate.',
  'حدد العملة مع سعر الصرف.': 'Set the currency together with the exchange rate.',
  'فاتورة بعملة أجنبية لا يمكن ربطها بعرض سعر أو أمر بيع أو أمر شراء أو استلام حاليًا.':
    'A foreign-currency invoice cannot be linked to a quote, sales order, purchase order or goods receipt yet.',
  'الفوترة الإلكترونية (ZATCA أو ETA) مفعّلة، والفاتورة بعملة أجنبية غير مدعومة معها حاليًا. أصدرها بعملة الشركة.':
    'E-invoicing (ZATCA or ETA) is on, and foreign-currency invoices are not supported with it yet. Issue it in the company currency.',
  'الإشعار المدين غير متاح بعملة أجنبية ولا على فاتورة بعملة أجنبية حاليًا.':
    'A debit note is not available in a foreign currency or on a foreign-currency invoice yet.',
  'هذه فاتورة بعملة أجنبية: تُحصَّل بسند قبض بعملتها، ولا يوزَّع عليها مبلغ بعملة الشركة.':
    'This is a foreign-currency invoice: it is collected with a receipt in its currency, and no company-currency amount is allocated to it.',
  'فاتورة بعملة أجنبية تُكتب بالوحدة الأساسية فقط.':
    'A foreign-currency invoice is written in base units only.',
  'اختر حساب فروق الصرف المحققة من «المحاسبة ← أسعار الصرف» أولًا.':
    'Choose the realized exchange differences account in «Accounting → Exchange rates» first.',
  'هذه فاتورة بعملة أجنبية: تُسدد بسند صرف بعملتها، ولا يوزَّع عليها مبلغ بعملة الشركة.':
    'This is a foreign-currency invoice: it is paid with a supplier payment in its currency, and no company-currency amount is allocated to it.',
  'السند الواحد بعملة واحدة: لا تجمع فواتير بعملات مختلفة أو أجنبية مع فواتير بعملة الشركة.':
    'One voucher, one currency: do not mix invoices in different or foreign currencies with invoices in the company currency.',
  'حساب في قيد هذا المستند موقوف. أعد تنشيطه من دليل الحسابات ثم أعد المحاولة.':
    "An account in this document's journal entry is inactive. Reactivate it in the chart of accounts and try again.",
  'في القبض أو السداد بعملة أجنبية اكتب المبلغ المدفوع ومبلغ كل فاتورة بعملتها.':
    "When receiving or paying in a foreign currency, enter the amount paid and each invoice's amount in that currency.",
  'الدفعة المقدمة بعملة أجنبية غير مدعومة: وزِّع المبلغ الأجنبي كله على الفواتير.':
    'Advance payments in a foreign currency are not supported: allocate the whole foreign amount to invoices.',
  'لا يمكن توزيع سند بعملة أجنبية بعد حفظه.':
    'A foreign-currency voucher cannot be allocated after it is saved.',
  'قبل إقفال السنة قيّم أرصدة العملاء والموردين بالعملة الأجنبية في آخر يوم منها، من «أسعار الصرف ← إعادة التقييم».':
    'Before closing the year, revalue the foreign-currency balances of customers and suppliers on its last day, from «Exchange rates → Revaluation».',
  'قُيّمت هذه العملة في هذا التاريخ. اعكس التقييم السابق أولًا.':
    'This currency was already revalued on this date. Reverse the earlier revaluation first.',
  'يوجد تقييم لهذه العملة بتاريخ أحدث. اعكس الأحدث أولًا.':
    'There is a later revaluation for this currency. Reverse the latest one first.',
  'هذا التقييم معكوس بالفعل.': 'This revaluation is already reversed.',
  'عملية التقييم غير موجودة.': 'The revaluation does not exist.',
  'لا توجد أرصدة بهذه العملة في هذا التاريخ.':
    'There are no balances in this currency on this date.',
  'اختر حسابي أرباح وخسائر فروق الصرف غير المحققة واحفظهما أولًا.':
    'Choose and save the unrealized exchange gain and loss accounts first.',
  'اختر حساب إيرادات للأرباح وحساب مصروفات للخسائر، نشطين ويقبلان الترحيل وبعملة الشركة.':
    'Choose a revenue account for gains and an expense account for losses, both active, postable and in the company currency.',
  'اختر حساب إيرادات نشطًا يقبل الترحيل وبعملة الشركة.':
    'Choose an active revenue account that accepts posting and is in the company currency.',
  'الحساب تجميعي، اختر حسابًا فرعيًا للترحيل عليه.':
    'This is a group account; choose a sub-account to post to.',
  'القيد بانتظار الموافقة بالفعل.': 'The journal entry is already waiting for approval.',
  'القيد بانتظار موافقة قبل الترحيل.': 'The journal entry needs approval before posting.',
  'التاريخ غير صحيح.': 'The date is not valid.',
  'لا يمكن عكس قيد عكسي.': 'A reversing entry cannot be reversed.',
  'أقفل الفترات الأقدم أولًا.': 'Close the older periods first.',
  'هذا حساب مراقبة، يُرحَّل عليه من المستندات فقط.':
    'This is a control account; only documents post to it.',
  'القيد مولّد من مستند، ولا يُعدّل يدويًا.':
    'The journal entry was generated by a document and cannot be edited by hand.',
  'القيد يحتاج سطرين على الأقل.': 'A journal entry needs at least two lines.',
  'القيد غير مرحّل.': 'The journal entry is not posted.',
  'لا يوجد سعر صرف لهذه العملة في التاريخ المحدد.':
    'There is no exchange rate for this currency on the chosen date.',
  'آخر فترة في السنة مقفلة.': 'The last period of the year is closed.',
  'الحساب الأب يجب أن يكون تجميعيًا.': 'The parent account must be a group account.',
  'نوع الحساب يخالف نوع الحساب الأب.': "The account type differs from the parent account's type.",
  'اختر حساب أرباح مبقاة من نوع حقوق الملكية.':
    'Choose a retained earnings account of type equity.',
  'تغيّر العنصر من مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.':
    'Another user changed this item. Refresh the page and try again.',
  'السنة المالية مقفلة بالفعل.': 'The fiscal year is already closed.',
  'السنة المالية موجودة.': 'The fiscal year already exists.',
  'توجد قيود مسودة في هذه السنة. رحّلها أو احذفها أولًا.':
    'There are draft journal entries in this year. Post or delete them first.',
  'السنة الجديدة تبدأ بعد نهاية آخر سنة مباشرة.':
    'The new year starts right after the end of the last year.',
  'لست من المعتمدين في هذه المرحلة.': 'You are not an approver at this level.',
  'مقدّم الطلب وحده يلغيه.': 'Only the requester can cancel it.',
  'الطلب مغلق، ولا يقبل قرارًا جديدًا.': 'The request is closed and takes no new decision.',
  'اكتب سبب الرفض.': 'Write the reason for rejection.',
  'رمز الفرع مستخدم من قبل.': 'The branch code is already used.',
  'الفرع غير موجود.': 'The branch does not exist.',
  'لا يمكنك إيقاف حسابك بنفسك.': 'You cannot suspend your own account.',
  'لا يمكنك منح صلاحية لا تملكها أنت.': 'You cannot grant a permission you do not have.',
  'الدعوة غير موجودة أو انتهت.': 'The invitation does not exist or has ended.',
  'لا يمكن إيقاف آخر فرع نشط.': 'The last active branch cannot be deactivated.',
  'يجب أن يبقى مدير واحد نشط على الأقل للشركة.':
    'The company must keep at least one active administrator.',
  'المستخدم غير موجود.': 'The user does not exist.',
  'الدفع بالبطاقة غير متاح حاليًا. تواصل معنا لتفعيل الاشتراك.':
    'Card payment is not available right now. Contact us to activate the subscription.',
  'تغيير هذا الاشتراك يتم عن طريق الدعم.': 'This subscription is changed through support.',
  'تعذر الوصول إلى بوابة الدفع. حاول بعد قليل.':
    'Could not reach the payment gateway. Try again shortly.',
  'عملية الدفع غير موجودة.': 'The payment does not exist.',
  'عدد المستخدمين غير مناسب لهذه الباقة.': 'The number of users does not suit this plan.',
  'الوحدات تتحدد من الباقة بعد انتهاء الفترة التجريبية.':
    'Modules are set by the plan after the trial ends.',
  'مدير الشركة وحده يغيّر صلاحيات مدير آخر.':
    "Only a company administrator can change another administrator's permissions.",
  'مدير الشركة وحده يمنح دور المدير.':
    'Only a company administrator can grant the administrator role.',
  'دور المدير على الشركة كلها، لا يُسند لفرع.':
    'The administrator role is company-wide and is not assigned to a branch.',
  'الدور مستخدم من مستخدمين أو دعوات. انقلهم لدور آخر أولًا.':
    'The role is used by users or invitations. Move them to another role first.',
  'مفتاح الدور مستخدم من قبل.': 'The role key is already used.',
  'الدور غير موجود.': 'The role does not exist.',
  'أدوار النظام لا تُعدّل.': 'System roles cannot be edited.',
  'صلاحية غير معروفة.': 'Unknown permission.',
  'وصلت الشركة إلى الحد الأقصى للمستخدمين في باقتها.':
    'The company has reached the user limit of its plan.',
  'السياسة غير موجودة.': 'The policy does not exist.',
  'أحد المعتمدين غير موجود في الشركة.': 'One of the approvers is not in the company.',
  'مرحلة المعتمد الفرد تحتاج موافقة واحدة فقط.':
    'A level with a single approver needs only one approval.',
  'لا يمكنك التفويض لنفسك.': 'You cannot delegate to yourself.',
  'التفويض غير موجود.': 'The delegation does not exist.',
  'الجهاز غير مسجل في هذه الشركة.': 'The device is not registered in this company.',
  'تم إيقاف هذا الجهاز. تواصل مع مدير الشركة.':
    'This device was stopped. Contact the company administrator.',
  'رمز الجهاز مستخدم من قبل.': 'The device code is already used.',
  'المستودع غير موجود أو موقوف.': 'The warehouse does not exist or is inactive.',
  'اختر حساب صندوق من الأصول يقبل الترحيل.': 'Choose an asset cash account that accepts posting.',
  'اختر عميلًا نقديًا نشطًا بدون حد ائتماني.': 'Choose an active cash customer with no credit limit.',
  'توجد وردية مفتوحة على هذا الجهاز.': 'There is an open shift on this device.',
  'تغيّرت الأرقام. حدّث الصفحة وراجعها.': 'The figures changed. Reload the page and check them.',
  'الوردية مغلقة بالفعل.': 'The shift is already closed.',
  'الوردية غير موجودة.': 'The shift does not exist.',
  'المبلغ يحتوي على كسور أكثر مما تقبله العملة.':
    'The amount has more decimals than the currency accepts.',
  'الدعوة غير صالحة أو انتهت صلاحيتها.': 'The invitation is invalid or has expired.',
  'الزميل المختار لم يعد عضوًا نشطًا في الشركة.':
    'The chosen colleague is no longer an active member of the company.',
  'راجع التاريخين: المدة 90 يومًا على الأكثر.':
    'Check the two dates: the period is 90 days at most.',
  'رمز الفئة مستخدم من قبل.': 'The category code is already used.',
  'فئة الأصل غير موجودة.': 'The asset category does not exist.',
  'الحساب المختار غير صالح لهذه العملية. اختر حسابًا فرعيًا نشطًا من النوع المطلوب.':
    'The chosen account is not valid for this operation. Choose an active sub-account of the required type.',
  'رمز الأصل مستخدم من قبل.': 'The asset code is already used.',
  'الأصل غير موجود.': 'The asset does not exist.',
  'الأصل مستبعد بالفعل.': 'The asset is already disposed of.',
  'راجع المبالغ: التكلفة أكبر من صفر، ولا تقل عن مجموع القيمة المتبقية والإهلاك السابق، وبكسور تقبلها العملة.':
    'Check the amounts: the cost is greater than zero, not less than the salvage value plus prior depreciation, with decimals the currency accepts.',
  'الأصل المشترى الآن لا يقبل إهلاكًا سابقًا.': 'An asset bought now cannot have prior depreciation.',
  'ضريبة القيمة المضافة تُسجَّل مع الشراء الجديد فقط.': 'VAT is recorded with a new purchase only.',
  'عدد الأشهر المهلكة سابقًا يبلغ العمر الإنتاجي مع بقاء قيمة غير مهلكة.':
    'The months already depreciated reach the useful life while a value is still left to depreciate.',
  'بداية الإهلاك قبل تاريخ الاقتناء.': 'Depreciation starts before the acquisition date.',
  'يوجد شهر أقدم لم يُهلك بعد. شغّل الأشهر بالترتيب.':
    'An earlier month has not been depreciated yet. Run the months in order.',
  'لا توجد أصول مستحقة للإهلاك في هذا الشهر.': 'No assets are due for depreciation in this month.',
  'اختر حساب التحصيل عند وجود قيمة بيع، واتركه فارغًا دون قيمة.':
    'Choose a proceeds account when there is a sale value, and leave it empty when there is none.',
  'يوجد استبعاد مسجل أو بانتظار الموافقة لهذا الأصل.':
    'A disposal is already recorded or waiting for approval for this asset.',
  'طلب الاستبعاد ليس مفتوحًا.': 'The disposal request is not open.',
  'تاريخ الاستبعاد قبل تاريخ الاقتناء.': 'The disposal date is before the acquisition date.',
  'سُجّل إهلاك في شهر الاستبعاد أو بعده. اختر تاريخًا لاحقًا.':
    'Depreciation was recorded in the disposal month or later. Choose a later date.',
  'أكمل الإهلاك حتى الشهر السابق لتاريخ الاستبعاد أولًا.':
    'Complete depreciation up to the month before the disposal date first.',
  'الفئة عليها أصول مسجلة، فلا يتغير حساب الأصل ولا حساب مجمع الإهلاك. أنشئ فئة جديدة بالحسابات المطلوبة.':
    'The category has registered assets, so its asset and accumulated depreciation accounts cannot change. Create a new category with the accounts you need.',
  'قيد الإهلاك غير موجود.': 'The depreciation entry does not exist.',
  'عُكس هذا الإهلاك من قبل.': 'This depreciation was already reversed.',
  'سُجّل إهلاك لشهر أحدث على نفس الأصول. اعكس الأشهر الأحدث أولًا.':
    'Depreciation was recorded for a later month on the same assets. Reverse the later months first.',
  'أحد أصول هذا الإهلاك مستبعد. اعكس استبعاده أولًا.':
    'One of the assets in this depreciation is disposed of. Reverse its disposal first.',
  'أحد أصول هذا الإهلاك له استبعاد بانتظار الموافقة. ألغِ الطلب أولًا.':
    'One of the assets in this depreciation has a disposal waiting for approval. Cancel the request first.',
  'لا يوجد استبعاد مرحّل لهذا الأصل.': 'There is no posted disposal for this asset.',
  'أحد حسابات المراقبة غير مُعدّ. أكمل إعداد المحاسبة أولًا.':
    'One of the control accounts is not set up. Complete the accounting setup first.',
  'الفرصة غير موجودة أو حُذفت.': 'The opportunity does not exist or was deleted.',
  'الفرصة مغلقة. أعد فتحها أولًا.': 'The opportunity is closed. Reopen it first.',
  'الفرصة مفتوحة بالفعل.': 'The opportunity is already open.',
  'المسؤول المختار ليس مستخدمًا نشطًا في الشركة.':
    'The chosen owner is not an active user in the company.',
  'اربط الفرصة بعميل قبل إصدار عرض السعر.':
    'Link the opportunity to a customer before issuing a quote.',
  'يصدر من الفرصة عرض سعر، ثم يُحوّل العرض إلى أمر بيع.':
    'A quote is issued from the opportunity, then the quote is turned into a sales order.',
  'عميل عرض السعر يجب أن يكون عميل الفرصة نفسه.':
    "The quote's customer must be the opportunity's customer.",
  'للفرصة عروض أسعار، فلا يمكن حذفها أو تغيير عميلها.':
    'The opportunity has quotes, so it cannot be deleted or have its customer changed.',
  'المرحلة غير موجودة. حدّث الصفحة.': 'The stage does not exist. Refresh the page.',
  'في المرحلة فرص. اختر مرحلة تنتقل إليها قبل الحذف.':
    'The stage has opportunities. Choose a stage to move them to before deleting.',
  'يجب أن تبقى مرحلة واحدة على الأقل.': 'At least one stage must remain.',
  'تغيّرت المراحل من مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.':
    'Another user changed the stages. Refresh the page and try again.',
  'وصلت إلى أقصى عدد من المراحل.': 'You have reached the maximum number of stages.',
  'المتابعة غير موجودة أو حُذفت.': 'The follow-up does not exist or was deleted.',
  'الملاحظة ليس لها موعد.': 'A note has no appointment.',
  'الربط بهذه البيئة غير متاح على خادم Trova حاليًا.':
    'Connecting to this environment is not available on the Trova server right now.',
  'الربط مع الهيئة متاح للشركات السعودية فقط.': 'Connecting to ZATCA is for Saudi companies only.',
  'أكمل بيانات الشركة أولًا.': 'Complete the company details first.',
  'الشركة مرتبطة بالبيئة الفعلية وتُصدر فواتير. أوقف الإرسال قبل الربط ببيئة تجربة.':
    'The company is connected to the production environment and issues invoices. Stop sending before connecting to a test environment.',
  'يوجد ربط آخر جارٍ لنفس الشركة. حدّث الصفحة ثم أعد المحاولة.':
    'Another connection is in progress for this company. Refresh the page and try again.',
  'رفضت الهيئة الطلب.': 'ZATCA rejected the request.',
  'لم تستجب خوادم الهيئة. لم يُحفظ شيء. أعد المحاولة برمز جديد.':
    'ZATCA servers did not respond. Nothing was saved. Try again with a new code.',
  'الشركة غير مرتبطة بالهيئة بعد.': 'The company is not connected to ZATCA yet.',
  'انتهت شهادة الربط. أعد الربط برمز جديد.':
    'The connection certificate has expired. Reconnect with a new code.',
  'أكد أنك على علم بنتيجة الإيقاف.': 'Confirm that you understand the result of switching off.',
  'الإرسال متوقف. شغّله أولًا.': 'Sending is stopped. Switch it on first.',
  'الفاتورة الإلكترونية غير موجودة.': 'The e-invoice does not exist.',
  'لا يحتاج هذا المستند إلى إعادة إرسال، أو أُعيد إرساله من قبل.':
    'This document does not need resending, or was already resent.',
  'الربط مع مصلحة الضرائب المصرية متاح للشركات المصرية فقط.':
    'Connecting to the Egyptian Tax Authority is for Egyptian companies only.',
  'الشركة غير مرتبطة بمصلحة الضرائب بعد.': 'The company is not connected to the Tax Authority yet.',
  'رفضت المصلحة بيانات الدخول. راجع Client ID وClient Secret.':
    'The Tax Authority rejected the sign-in details. Check the Client ID and Client Secret.',
  'لم تستجب خوادم المصلحة. لم يُحفظ شيء. أعد المحاولة بعد قليل.':
    'The Tax Authority servers did not respond. Nothing was saved. Try again shortly.',
  'كود EGS يبدأ بـ EG ثم رقم التسجيل الضريبي للشركة، مثل EG-123456789-ITEM1. لم يُحفظ شيء.':
    "The EGS code starts with EG, then the company's tax registration number, like EG-123456789-ITEM1. Nothing was saved.",
  'سبب الإعفاء لا يناسب فئة هذه الضريبة.': 'The exemption reason does not suit this tax category.',
  'الرقم الضريبي للشركة ناقص أو غير صحيح (15 رقمًا يبدأ وينتهي بالرقم 3).':
    "The company's VAT number is missing or invalid (15 digits, starting and ending with 3).",
  'السجل التجاري للشركة ناقص أو غير صحيح.':
    "The company's commercial registration is missing or invalid.",
  'العنوان الوطني للشركة ناقص: الشارع والحي والمدينة ورقم المبنى (4 أرقام) والرمز البريدي (5 أرقام).':
    "The company's national address is incomplete: street, district, city, building number (4 digits) and postal code (5 digits).",
  'تغيّر الرقم الضريبي للشركة بعد الربط. أعد الربط بالرقم الجديد.':
    "The company's VAT number changed after connecting. Reconnect with the new number.",
  'الشركة غير مرتبطة بالهيئة.': 'The company is not connected to ZATCA.',
  'الشهادة التي أرسلتها الهيئة لا تخص هذا الطلب. أعد المحاولة.':
    'The certificate ZATCA sent does not belong to this request. Try again.',
  'الرقم الضريبي للعميل غير صحيح (15 رقمًا يبدأ وينتهي بالرقم 3).':
    "The customer's VAT number is invalid (15 digits, starting and ending with 3).",
  'الرقم الضريبي للعميل هو نفسه رقم الشركة.':
    "The customer's VAT number is the same as the company's.",
  'عنوان العميل ناقص.': "The customer's address is incomplete.",
  'هذا الإعفاء يحتاج رقم الهوية الوطنية للعميل.':
    "This exemption needs the customer's national ID number.",
  'رمز ضريبة بدون سبب إعفاء': 'Tax code without an exemption reason',
  'نسبة ضريبة لا تقبلها الهيئة (15% أو 5%)': 'A tax rate ZATCA does not accept (15% or 5%)',
  'رقم التسجيل الضريبي للشركة ناقص أو غير صحيح (9 أرقام).':
    "The company's tax registration number is missing or invalid (9 digits).",
  'عنوان الشركة ناقص: المحافظة والمدينة أو المنطقة والشارع ورقم المبنى.':
    'The company address is incomplete: governorate, city or area, street and building number.',
  'الإرسال متاح للشركات التي عملتها الأساسية الجنيه المصري فقط.':
    'Sending is available only for companies whose base currency is the Egyptian pound.',
  'تغيّر رقم التسجيل الضريبي للشركة بعد الربط. أعد الربط بالرقم الجديد.':
    "The company's tax registration number changed after connecting. Reconnect with the new number.",
  'رقم التسجيل الضريبي للعميل غير صحيح (9 أرقام).':
    "The customer's tax registration number is invalid (9 digits).",
  'عنوان العميل ناقص: المحافظة والمدينة أو المنطقة والشارع ورقم المبنى.':
    "The customer's address is incomplete: governorate, city or area, street and building number.",
  'فاتورة لفرد بقيمة 25,000 جنيه أو أكثر تحتاج رقمه القومي (14 رقمًا).':
    'An invoice to an individual of 25,000 pounds or more needs their national ID (14 digits).',
  'فواتير العملاء خارج مصر (التصدير) لا تُرسل من البرنامج بعد.':
    'Invoices to customers outside Egypt (exports) are not sent from the app yet.',
  'صنف بدون كود لدى المصلحة': 'Item without a Tax Authority code',
  'رمز ضريبة بدون سبب إعفاء لدى المصلحة': 'Tax code without a Tax Authority exemption reason',
  'الفاتورة الأصلية لم تقبلها المصلحة. أصلحها أولًا ثم أعد الإرسال.':
    'The Tax Authority did not accept the original invoice. Fix it first, then resend.',
  'استلمتها المصلحة ولم تصل نتيجة الفحص. اضغط إعادة الإرسال للسؤال عنها مرة أخرى.':
    'The Tax Authority received it but no validation result arrived. Press resend to ask about it again.',
  'رفضتها المصلحة بدون ذكر السبب. راجعها من بوابة الفاتورة الإلكترونية.':
    'The Tax Authority rejected it without giving a reason. Check it on the e-invoicing portal.',
  'تاريخ المستند في المستقبل. أعد الإرسال في يومه.':
    'The document date is in the future. Resend it on its day.',
  'في المستند كمية ليست أكبر من صفر.': 'The document has a quantity that is not greater than zero.',
  'فاتورة بعملة أجنبية: الإرسال للجهة الضريبية غير مدعوم لها حاليًا.':
    'Foreign-currency invoice: sending to the tax authority is not supported for it yet.',
  'لم تصل الفاتورة إلى الجهة الضريبية بعد محاولات كثيرة.':
    'The invoice did not reach the tax authority after many attempts.',
  'الموظف غير موجود أو حُذف.': 'The employee does not exist or was deleted.',
  'رقم الموظف مستخدم لموظف آخر.': 'The employee number is used by another employee.',
  'للموظف رواتب أو سلف مسجلة، فلا يُحذف. أنهِ خدمته بدلًا من ذلك.':
    'The employee has recorded salaries or advances and cannot be deleted. End their employment instead.',
  'خدمة الموظف منتهية بالفعل.': "The employee's employment has already ended.",
  'الموظف على رأس العمل. سجّل إنهاء خدمته أولًا.':
    'The employee is still employed. Record the end of employment first.',
  'صدرت التصفية النهائية لهذا الموظف. احذفها أو اعكسها أولًا.':
    'The final settlement of this employee was issued. Delete or reverse it first.',
  'للموظف رواتب سابقة، فلا يتغير تاريخ التعيين.':
    'The employee has past salaries, so the hiring date cannot change.',
  'آخر يوم عمل لا يكون قبل تاريخ التعيين.':
    'The last working day cannot be before the hiring date.',
  'الموظف موجود في مسير رواتب هذا الشهر. أزله منه أو اعكس المسير أولًا.':
    "The employee is in this month's payroll run. Remove them from it or reverse the run first.",
  'الإجازة غير موجودة أو حُذفت.': 'The leave does not exist or was deleted.',
  'للموظف إجازة أخرى في هذه الأيام.': 'The employee has another leave on these days.',
  'الإجازة خارج مدة خدمة الموظف.': "The leave is outside the employee's employment period.",
  'عدد أيام الإجازة لا يزيد على أيام المدة المختارة.':
    'The number of leave days cannot exceed the days of the chosen period.',
  'مركز التكلفة غير موجود أو موقوف.': 'The cost center does not exist or is inactive.',
  'الرواتب متاحة لشركات السعودية ومصر فقط.':
    'Payroll is available for companies in Saudi Arabia and Egypt only.',
  'أكّد حسابات الرواتب من «حسابات الرواتب» قبل هذه الخطوة.':
    'Confirm the payroll accounts in «Payroll accounts» before this step.',
  'اختر حساب ضريبة المرتبات المستحقة.': 'Choose the salary tax payable account.',
  'نظام التأمينات المختار لا يخص دولة الشركة.':
    "The chosen social insurance scheme does not belong to the company's country.",
  'الراتب الأساسي يجب أن يكون أكبر من صفر.': 'The basic salary must be greater than zero.',
  'لم يُحدد راتب للموظف في هذا التاريخ.': 'No salary is set for the employee on this date.',
  'الراتب غير موجود أو حُذف.': 'The salary does not exist or was deleted.',
  'القسط أكبر من صفر ولا يزيد على مبلغ السلفة.':
    'The installment is greater than zero and not more than the advance amount.',
  'أول شهر للخصم لا يكون قبل تاريخ السلفة.':
    'The first deduction month cannot be before the advance date.',
  'السلفة غير موجودة.': 'The advance does not exist.',
  'السلفة معكوسة بالفعل.': 'The advance is already reversed.',
  'خُصم قسط من هذه السلفة في مسير رواتب، فلا تُعكس.':
    'An installment of this advance was deducted in a payroll run, so it cannot be reversed.',
  'لا يوجد من يُصرف له في هذا الفرع لهذا الشهر.':
    'There is no one to pay in this branch for this month.',
  'المسير غير موجود أو حُذف.': 'The payroll run does not exist or was deleted.',
  'المسير بانتظار الموافقة. ألغِ الطلب أولًا إن أردت تعديله.':
    'The payroll run is waiting for approval. Cancel the request first if you want to edit it.',
  'المسير مرحّل ولا يُعدّل. يمكن عكسه ثم إنشاؤه من جديد.':
    'The payroll run is posted and cannot be edited. Reverse it and create it again.',
  'المسير غير مرحّل.': 'The payroll run is not posted.',
  'صُرفت رواتب من هذا المسير. اعكس الصرف أولًا.':
    'Salaries were paid from this run. Reverse the payment first.',
  'لأحد الموظفين مسير أحدث. ابدأ بالأحدث.':
    'One of the employees has a later payroll run. Start with the latest.',
  'للموظف مسير سابق لم يُرحّل. رحّله أو احذفه قبل التصفية.':
    'The employee has an earlier unposted payroll run. Post or delete it before the settlement.',
  'تغيّرت بيانات منذ حساب المسير. اضغط «إعادة الحساب» وراجعه ثم رحّل.':
    'Data changed since the run was calculated. Press «Recalculate», review it, then post.',
  'صافي أحد الموظفين بالسالب. راجع خصوماته أو أزله من المسير.':
    "One employee's net pay is negative. Check their deductions or remove them from the run.",
  'لا توجد مبالغ في هذا المسير.': 'There are no amounts in this payroll run.',
  'الموظف غير موجود في هذا المسير.': 'The employee is not in this payroll run.',
  'هذا آخر موظف في المسير. احذف المسير بدلًا من ذلك.':
    'This is the last employee in the run. Delete the run instead.',
  'مكافأة نهاية الخدمة وبدل الإجازات في التصفية النهائية فقط.':
    'End-of-service benefit and leave allowance belong to the final settlement only.',
  'تاريخ القيد يجب أن يكون داخل شهر المسير.':
    'The entry date must be within the month of the payroll run.',
  'تاريخ التصفية لا يكون قبل آخر يوم عمل.':
    'The settlement date cannot be before the last working day.',
  'صُرفت هذه الرواتب من قبل. حدّث الصفحة.': 'These salaries were already paid. Refresh the page.',
  'عملية الصرف غير موجودة.': 'The payment does not exist.',
  'عملية الصرف معكوسة بالفعل.': 'The payment is already reversed.',
  'أحد الحسابات المختارة موقوف أو من نوع لا يناسب هذا الاستخدام.':
    'One of the chosen accounts is inactive or of a type that does not suit this use.',
  'الفرع غير موجود أو موقوف.': 'The branch does not exist or is inactive.',
  'موجود في مسير آخر لهذا الشهر': 'Already in another payroll run for this month',
  'انتهت خدمته هذا الشهر، وله تصفية نهائية':
    'Employment ended this month and has a final settlement',
  'لم يُحدد راتبه': 'No salary set',
  'الجزاءات والسلف أكثر من نصف الأجر، والنظام يضع حدًا للخصم.':
    'Penalties and advances exceed half the wage, and the law limits deductions.',
  'قسط السلف أكثر من 10% من الأجر، ويحتاج موافقة الموظف كتابةً.':
    "The advance installment is over 10% of the wage and needs the employee's written consent.",
  'الأجر لا يكفي القسط كاملًا، والباقي ينتقل للشهر التالي.':
    'The wage does not cover the whole installment; the rest moves to next month.',
  'الصافي بالسالب. راجع الخصومات قبل الترحيل.':
    'Net pay is negative. Check the deductions before posting.',
  'حدود التأمينات لهذه السنة غير مسجلة بعد، والحساب على آخر حدود معروفة.':
    "This year's social insurance limits are not recorded yet; the calculation uses the last known limits.",
  'في الملف صفوف فيها أخطاء، فلم يُحفظ شيء. صحّحها ثم أعد الفحص.':
    'The file has rows with errors, so nothing was saved. Fix them and check again.',
  'لا توجد صفوف جديدة لإضافتها.': 'There are no new rows to add.',
  'أضاف مستخدم آخر أحد هذه الرموز أثناء الاستيراد، فلم يُحفظ شيء. أعد الفحص.':
    'Another user added one of these codes during the import, so nothing was saved. Check again.',
  'أكمل الإعداد الأولي للمحاسبة من شاشة دليل الحسابات أولًا.':
    'Complete the initial accounting setup on the chart of accounts screen first.',
  'يوجد قيد أرصدة افتتاحية بالفعل. احذفه إذا كان مسودة، أو اعكسه إذا كان مرحّلًا، ثم أعد الاستيراد.':
    'An opening balances entry already exists. Delete it if it is a draft, or reverse it if posted, then import again.',
  'قيد الأرصدة الافتتاحية لا يُعدّل يدويًا. احذفه وأعد استيراد الملف.':
    'The opening balances entry cannot be edited by hand. Delete it and import the file again.',
  'الحساب المقابل يجب أن يكون من حقوق الملكية ويقبل الترحيل.':
    'The offset account must be an equity account that accepts posting.',
  'اختر الحساب المقابل.': 'Choose the offset account.',
  'الملف كبير جدًا. قسّمه إلى أكثر من ملف.':
    'The file is too large. Split it into more than one file.',
  'القيمة مطلوبة': 'A value is required',
  'قيمة غير مقبولة': 'Unacceptable value',
  'الرمز يقبل حروفًا إنجليزية وأرقامًا والعلامات . _ - فقط، بدون مسافات':
    'The code accepts English letters, digits and . _ - only, with no spaces',
  'ليست رقمًا صحيحًا': 'Not a valid number',
  'لا تقبل قيمة سالبة': 'Negative values are not accepted',
  'كلمة غير معروفة': 'Unknown word',
  'مكرر في الملف': 'Duplicated in the file',
  'موجود في البرنامج من قبل': 'Already exists in the app',
  'الباركود مستخدم لصنف آخر': 'The barcode is used by another item',
  'رمز الضريبة غير موجود أو موقوف': 'The tax code does not exist or is inactive',
  'الحساب الأب غير موجود في الدليل ولا في الملف':
    'The parent account is neither in the chart nor in the file',
  'الحساب الأب فيه خطأ أو يشير إلى حساب تحته':
    'The parent account has an error or points to an account under it',
  'الحساب الأب ليس تجميعيًا': 'The parent account is not a group account',
  'النوع يخالف نوع الحساب الأب': "The type differs from the parent account's type",
  'الصنف غير موجود. استورد الأصناف أولًا': 'The item does not exist. Import the items first',
  'الصنف موقوف أو غير مخزني': 'The item is inactive or not stocked',
  'المستودع غير موجود أو موقوف': 'The warehouse does not exist or is inactive',
  'الصنف غير متتبع بتشغيلات': 'The item is not tracked by batches',
  'الصنف متتبع ويحتاج تشغيلة أو رقمًا تسلسليًا':
    'The item is tracked and needs a batch or serial number',
  'كمية الرقم التسلسلي يجب أن تكون 1': 'The quantity for a serial number must be 1',
  'للصنف رصيد افتتاحي في هذا المستودع من قبل':
    'The item already has an opening balance in this warehouse',
  'السطر فيه مدين ودائن معًا': 'The line has both debit and credit',
  'الحساب غير موجود في الدليل': 'The account is not in the chart of accounts',
  'الحساب تجميعي أو موقوف': 'The account is a group account or inactive',
  'الفئة غير موجودة. أنشئها من «فئات الأصول» أولًا':
    'The category does not exist. Create it in «Asset categories» first',
  'الفرع غير موجود أو موقوف': 'The branch does not exist or is inactive',
  'اشتُري بعد بدء العمل على البرنامج، سجّله من شاشة الأصول بقيد شراء':
    'Bought after you started using the app; record it from the assets screen with a purchase entry',
  'اكتب مجمع الإهلاك، أو 0 إذا لم يُهلك':
    'Enter the accumulated depreciation, or 0 if not depreciated',
  'يجب أن تكون أكبر من صفر': 'Must be greater than zero',
  'مجمع الإهلاك مع القيمة المتبقية أكبر من التكلفة':
    'Accumulated depreciation plus salvage value exceeds the cost',
  'العمر انتهى وما زالت للأصل قيمة. راجع العمر أو اكتب الأشهر المهلكة':
    'The useful life has ended but the asset still has a value. Check the life or enter the months depreciated',
  'العمر بالسنوات لا يساوي العمر بالأشهر': 'The life in years does not match the life in months',
  'رصيد المخزون يُستورد من ملف «رصيد المخزون الافتتاحي»':
    'Stock balance is imported from the «Opening stock balance» file',
  'حساب بعملة أجنبية، سجّل رصيده بقيد يدوي':
    'A foreign-currency account; record its balance with a manual journal entry',
  'اكتب رمز العميل أو المورد': 'Enter the customer or supplier code',
  'العميل أو المورد غير موجود': 'The customer or supplier does not exist',
  'الرمز يُكتب مع حسابات العملاء والموردين فقط':
    'The code is written with customer and supplier accounts only',
  'الملف بصيغة Excel قديمة أو محمي بكلمة مرور. احفظه بصيغة ‎.xlsx ثم ارفعه.':
    'The file is in the old Excel format or password protected. Save it as ‎.xlsx and upload it.',
  'الملف ليس جدول Excel أو CSV. افتحه في Excel واحفظه بصيغة ‎.xlsx ثم ارفعه.':
    'The file is not an Excel or CSV sheet. Open it in Excel, save it as ‎.xlsx and upload it.',
  'تعذّرت قراءة الملف. افتحه في Excel واحفظه من جديد ثم ارفعه.':
    'Could not read the file. Open it in Excel, save it again and upload it.',
  'حجم الملف أكبر من 20 ميجابايت.': 'The file is larger than 20 MB.',
  'طريقة التكلفة ثبتت مع أول حركة مخزون، ولا يمكن تغييرها.':
    'The costing method was fixed with the first stock movement and cannot be changed.',
  'رمز المستودع مستخدم من قبل.': 'The warehouse code is already used.',
  'المستودع فيه رصيد. حوّل المخزون أو سوّه قبل إيقافه.':
    'The warehouse holds stock. Transfer or adjust it before deactivating.',
  'المستودع موقوف.': 'The warehouse is inactive.',
  'رمز الضريبة غير موجود أو موقوف.': 'The tax code does not exist or is inactive.',
  'رمز الصنف (SKU) مستخدم من قبل.': 'The item code (SKU) is already used.',
  'اكتب سعرًا واحدًا: شامل الضريبة أو قبل الضريبة.':
    'Give one price only: including tax or before tax.',
  'الباركود مستخدم لصنف آخر.': 'The barcode is used by another item.',
  'الصنف غير موجود.': 'The item does not exist.',
  'لا يمكن تغيير نوع التتبع بعد وجود حركات على الصنف.':
    'The tracking type cannot change after the item has movements.',
  'الصنف مستخدم في قائمة مكونات فعّالة، فلا يمكن إيقافه أو تغيير تتبعه. عدّل القائمة في «التصنيع» أولًا.':
    'The item is used in an active recipe, so it cannot be deactivated or have its tracking changed. Edit the recipe in «Manufacturing» first.',
  'الصنف له رصيد. صفّر الرصيد قبل إيقافه.':
    'The item has stock. Bring the balance to zero before deactivating.',
  'وحدة مكررة، أو تطابق وحدة الأساس.': 'Duplicate unit, or the same as the base unit.',
  'التسوية غير موجودة.': 'The adjustment does not exist.',
  'لا تُعكس إلا تسوية مرحَّلة.': 'Only a posted adjustment can be reversed.',
  'عُكست هذه التسوية من قبل.': 'This adjustment has already been reversed.',
  'تاريخ العكس قبل تاريخ التسوية.': 'The reversal date is before the adjustment date.',
  'هذه التسوية ناتجة عن جرد، ولا تُعدّل. احذفها أو رحّلها كما هي.':
    'This adjustment comes from a stock count and cannot be edited. Delete or post it as it is.',
  'التسوية ليست مسودة، ولا يمكن تعديلها.': 'The adjustment is not a draft and cannot be edited.',
  'التسوية مغلقة، ولا يمكن ترحيلها.': 'The adjustment is closed and cannot be posted.',
  'أضف سطرًا واحدًا على الأقل.': 'Add at least one line.',
  'لا يوجد حساب مخزون نشط في دليل الحسابات.':
    'There is no active inventory account in the chart of accounts.',
  'قيمة التسوية صفر، فلا يوجد قيد يُرحَّل.':
    "The adjustment's value is zero, so there is no journal entry to post.",
  'اختر حسابًا مقابلًا نشطًا يقبل الترحيل وليس حساب مراقبة.':
    'Choose an active offset account that accepts posting and is not a control account.',
  'الرصيد الافتتاحي يحتاج حسابًا مقابلًا من حقوق الملكية.':
    'The opening balance needs an equity offset account.',
  'الصنف مكرر بنفس التشغيلة أو الرقم التسلسلي.':
    'The item is repeated with the same batch or serial number.',
  'أحد الأصناف موقوف أو غير مخزني.': 'One of the items is inactive or not stocked.',
  'الكمية غير صحيحة.': 'The quantity is not valid.',
  'كميات الرصيد الافتتاحي يجب أن تكون موجبة.': 'Opening balance quantities must be positive.',
  'لا تُدخل تكلفة عند إنقاص المخزون.': 'Do not enter a cost when reducing stock.',
  'أدخل تكلفة الوحدة للكميات المضافة.': 'Enter the unit cost for the added quantities.',
  'التكلفة غير صحيحة.': 'The cost is not valid.',
  'الرصيد المتاح في المستودع لا يكفي.': 'The available stock in the warehouse is not enough.',
  'الصنف غير مخزني.': 'The item is not stocked.',
  'الصنف موقوف.': 'The item is inactive.',
  'هذا الصنف لا يتتبع تشغيلات، فاترك رقم التشغيلة فارغًا.':
    'This item is not tracked by batches, so leave the batch number empty.',
  'أدخل رقم التشغيلة أو الرقم التسلسلي للصنف المتتبَّع.':
    'Enter the batch or serial number of the tracked item.',
  'كمية الرقم التسلسلي يجب أن تكون 1.': 'The quantity for a serial number must be 1.',
  'الرقم التسلسلي موجود في المخزون بالفعل.': 'The serial number is already in stock.',
  'رصيد التشغيلة لا يكفي.': 'The batch balance is not enough.',
  'طبقات التكلفة غير متطابقة مع الرصيد. تواصل مع الدعم.':
    'The cost layers do not match the balance. Contact support.',
  'اختر مستودعين مختلفين.': 'Choose two different warehouses.',
  'يوجد جرد مفتوح لهذا المستودع.': 'There is an open count for this warehouse.',
  'لا توجد أصناف مخزنية لجردها.': 'There are no stocked items to count.',
  'الوحدة غير معرّفة لهذا الصنف.': 'The unit is not defined for this item.',
  'الصنف أو التشغيلة ليست ضمن هذا الجرد.': 'The item or batch is not part of this count.',
  'أدخل الكمية المعدودة لكل الأسطر قبل إنهاء الجرد.':
    'Enter the counted quantity for every line before finishing the count.',
  'الجرد مغلق، ولا يقبل تعديلًا.': 'The count is closed and cannot be edited.',
  'الجرد غير موجود.': 'The count does not exist.',
  'المعدة غير موجودة أو حُذفت.': 'The equipment does not exist or was deleted.',
  'رمز المعدة مستخدم من قبل.': 'The equipment code is already used.',
  'المعدة خارج الخدمة. أعد تفعيلها أولًا.': 'The equipment is out of service. Reactivate it first.',
  'للمعدة أوامر صيانة، فلا تُحذف. أخرجها من الخدمة بدلًا من ذلك.':
    'The equipment has maintenance orders and cannot be deleted. Take it out of service instead.',
  'للمعدة أوامر صيانة مفتوحة. أنهها أو ألغها أولًا.':
    'The equipment has open maintenance orders. Finish or cancel them first.',
  'خطة الصيانة غير موجودة أو حُذفت.': 'The maintenance plan does not exist or was deleted.',
  'للخطة أوامر صيانة، فلا تُحذف. أوقفها بدلًا من ذلك.':
    'The plan has maintenance orders and cannot be deleted. Stop it instead.',
  'الخطة موقوفة. فعّلها أولًا.': 'The plan is stopped. Enable it first.',
  'للخطة أمر صيانة مفتوح بالفعل.': 'The plan already has an open maintenance order.',
  'أمر الصيانة غير موجود.': 'The maintenance order does not exist.',
  'أمر الصيانة منتهٍ أو ملغى. حدّث الصفحة.':
    'The maintenance order is finished or cancelled. Refresh the page.',
  'إعادة الفتح لأمر منتهٍ فقط. حدّث الصفحة.':
    'Only a finished order can be reopened. Refresh the page.',
  'على الأمر قطع غيار مصروفة. أرجعها إلى المخزون قبل الإلغاء.':
    'The order has issued spare parts. Return them to stock before cancelling.',
  'صرف قطع الغيار غير موجود.': 'The spare parts issue does not exist.',
  'أُرجعت هذه القطع من قبل. حدّث الصفحة.': 'These parts were already returned. Refresh the page.',
  'الصنف مكرر، أو مكرر بنفس التشغيلة.': 'The item is repeated, or repeated with the same batch.',
  'الأصل الثابت غير موجود أو مستبعد.': 'The fixed asset does not exist or is disposed of.',
  'الشخص المختار ليس مستخدمًا نشطًا في الشركة.':
    'The chosen person is not an active user in the company.',
  'التاريخ قبل تاريخ الخطوة السابقة.': "The date is before the previous step's date.",
  'لا يُقبل تاريخ في المستقبل.': 'A future date is not accepted.',
  'أوقات توقف المعدة غير صحيحة: العودة للعمل بعد التوقف، وكلاهما ليس في المستقبل.':
    'The equipment downtime is not valid: back in service comes after the stop, and neither is in the future.',
  'قطع الغيار تحتاج تفعيل قسمي المخزون والمحاسبة.':
    'Spare parts need the Inventory and Accounting apps switched on.',
  'حدد حساب قطع الغيار أولًا من شاشة «حساب الصيانة».':
    'Set the spare parts account first on the «Maintenance account» screen.',
  'اختر حساب مصروفات نشطًا يقبل الترحيل، وليس حساب مراقبة.':
    'Choose an active expense account that accepts posting and is not a control account.',
  'دليل الحسابات لا يحتوي المجموعة المطلوبة. اختر الحساب يدويًا.':
    'The chart of accounts does not contain the required group. Choose the account manually.',
  'اختر التشغيلة أو الرقم التسلسلي للصنف المتتبَّع.':
    'Choose the batch or serial number of the tracked item.',
  'هذا الصنف لا يتتبع تشغيلات.': 'This item is not tracked by batches.',
  'لهذا الصنف قائمة مكونات بالفعل. افتحها وعدّلها.':
    'This item already has a recipe. Open and edit it.',
  'قائمة المكونات غير موجودة أو حُذفت.': 'The recipe does not exist or was deleted.',
  'لا يدخل المنتج ضمن مكونات نفسه.': 'A product cannot be one of its own components.',
  'مكونات ما يُخصم عند البيع لا تكون متتبعة بتشغيلة أو رقم تسلسلي، فالكاشير لا يحدد التشغيلة.':
    'Components deducted at sale cannot be tracked by batch or serial number, because the cashier does not choose the batch.',
  'أجور ومصاريف التصنيع للأصناف المخزنية فقط.':
    'Manufacturing labor and expenses are for stocked items only.',
  'لا توجد قائمة مكونات فعّالة لهذا المنتج. أنشئ القائمة أولًا.':
    'There is no active recipe for this product. Create the recipe first.',
  'المادة مكررة، أو مكررة بنفس التشغيلة.':
    'The material is repeated, or repeated with the same batch.',
  'أحد المكونات موقوف أو غير مخزني.': 'One of the components is inactive or not stocked.',
  'الصنف مستخدم في قائمة مكونات فعّالة. عدّل القائمة أو أوقفها أولًا.':
    'The item is used in an active recipe. Edit or deactivate the recipe first.',
  'أمر الإنتاج غير موجود.': 'The production order does not exist.',
  'لا يُعدّل الأمر بعد بدء الإنتاج. حدّث الصفحة.':
    'The order cannot be edited after production starts. Refresh the page.',
  'أمر الإنتاج منتهٍ أو ملغى. حدّث الصفحة.':
    'The production order is finished or cancelled. Refresh the page.',
  'العكس لأمر منتهٍ فقط. حدّث الصفحة.': 'Only a finished order can be reversed. Refresh the page.',
  'أضف مادة واحدة على الأقل أو أجورًا أو مصاريف قبل الإنهاء.':
    'Add at least one material, or labor or expenses, before finishing.',
  'يجب أن يتبع مستودع المواد الخام ومستودع المنتج فرعًا واحدًا.':
    'The raw materials warehouse and the product warehouse must belong to the same branch.',
  'المنتج لم يعد كاملًا في المستودع (بيع أو صُرف)، فلا يُعكس الأمر.':
    'The product is no longer fully in the warehouse (sold or issued), so the order cannot be reversed.',
  'التاريخ قبل تاريخ الخطوة السابقة لهذا الأمر.':
    "The date is before the date of this order's previous step.",
  'حدد حسابات التصنيع أولًا من شاشة «إعدادات التصنيع».':
    'Set the manufacturing accounts first on the «Manufacturing settings» screen.',
  'اختر حسابًا نشطًا يقبل الترحيل ومن النوع المناسب، وليس حساب مراقبة.':
    'Choose an active account of the right type that accepts posting and is not a control account.',
  'دليل الحسابات لا يحتوي المجموعة المطلوبة. اختر الحسابات يدويًا.':
    'The chart of accounts does not contain the required group. Choose the accounts manually.',
  'أحد الأرقام التسلسلية موجود في المخزون بالفعل.':
    'One of the serial numbers is already in stock.',
  'الحملة غير موجودة أو حُذفت.': 'The campaign does not exist or was deleted.',
  'الحملة لم تعد مسودة. حدّث الصفحة.': 'The campaign is no longer a draft. Refresh the page.',
  'الحملة ليست قيد الإرسال. حدّث الصفحة.': 'The campaign is not being sent. Refresh the page.',
  'هذا المستلم تم التعامل معه بالفعل. حدّث الصفحة.':
    'This recipient was already handled. Refresh the page.',
  'اكتب عنوان الرسالة.': 'Write the message subject.',
  'لا يوجد من تصله الرسالة: تأكد من أن للعملاء عناوين صالحة لهذه القناة.':
    'There is no one to receive the message: make sure customers have valid addresses for this channel.',
  'عدد المستلمين أكبر من الحد المسموح للحملة الواحدة (2000).':
    'The number of recipients exceeds the limit for one campaign (2000).',
  'اختر موعدًا في المستقبل.': 'Choose a time in the future.',
  'رفض مزود البريد الإرسال. بدون دومين موثّق لا يصل البريد إلا لصاحب حساب الإرسال.':
    'The email provider refused to send. Without a verified domain, email only reaches the owner of the sending account.',
  'رسالة التجربة للبريد فقط.': 'The test message is for email only.',
  'العنوان غير صحيح.': 'The address is not valid.',
  'القسم المطلوب لهذا الجمهور غير مفعّل لشركتك.':
    'The app needed for this audience is not switched on for your company.',
  'الرابط غير صحيح.': 'The link is not valid.',
  'الجهاز موقوف.': 'The device is stopped.',
  'كانت على جهاز أُوقف قبل إرسالها.': 'It was on a device that was stopped before sending it.',
  'الجهاز غير موجود.': 'The device does not exist.',
  'البيعة غير موجودة.': 'The sale does not exist.',
  'البيعة غير مرتبطة بوردية معروفة.': 'The sale is not linked to a known shift.',
  'خطأ غير متوقع أثناء الترحيل.': 'An unexpected error happened while posting.',
  'إجمالي البيعة على الجهاز يخالف حساب الخادم.':
    "The sale total on the device differs from the server's calculation.",
  'توقيع البيعة لا يطابق الجهاز.': 'The sale signature does not match the device.',
  'محتوى البيعة غير مقروء.': 'The sale content is unreadable.',
  'البيعة موقّعة لجهاز آخر.': 'The sale is signed for another device.',
  'رقم العملية مستخدم في بيعة أخرى بمحتوى مختلف.':
    'The operation number is used by another sale with different content.',
  'تسلسل المبيعات مقطوع: توجد بيعة ناقصة أو معدّلة قبلها.':
    'The sales sequence is broken: a sale before it is missing or altered.',
  'البيعة الأصلية للمرتجع غير موجودة.': 'The original sale of the return does not exist.',
  'البيعة الأصلية لم تُرحّل بعد. يرحّلها المدير أولًا من إدارة نقاط البيع.':
    'The original sale has not been posted yet. A manager posts it first from POS administration.',
  'الكمية المرتجعة أكبر من المتبقي من البيعة.':
    'The returned quantity is more than what is left of the sale.',
  'البيعة خرجت من مستودع آخر، ويتم إرجاعها على جهاز من نفس المستودع.':
    'The sale left from another warehouse; return it on a device of the same warehouse.',
  'هذه الفاتورة ليست محفوظة على هذا الجهاز. اتصل بالإنترنت للبحث عنها.':
    'This invoice is not saved on this device. Go online to search for it.',
  'رقم الفاتورة غير صحيح. اكتبه كما هو على الإيصال.':
    'The invoice number is not valid. Type it as on the receipt.',
  'طريقة الدفع غير موجودة.': 'The payment method does not exist.',
  'توجد طريقة دفع بهذا الاسم.': 'A payment method with this name exists.',
  'الحساب غير صالح: اختر حسابًا نشطًا يقبل الترحيل ومن النوع المطلوب.':
    'The account is not valid: choose an active account of the required type that accepts posting.',
  'الصنف متتبع، والبيعة بدون رقم تشغيلة أو رقم تسلسلي.':
    'The item is tracked, and the sale has no batch or serial number.',
  'البيعة عليها رقم تشغيلة، والصنف لم يعد متتبعًا.':
    'The sale has a batch number, and the item is no longer tracked.',
  'رصيد التشغيلة أو الرقم التسلسلي لا يكفي. راجع المخزون ثم أعد الترحيل، فقد يكون بيع على جهاز آخر.':
    'The batch or serial balance is not enough. Check the stock then post again; it may have been sold on another device.',
  'اختر حساب فروق الصندوق من «طرق الدفع وفروق الصندوق» أولًا.':
    'Choose the cash difference account in «Payment methods and cash differences» first.',
  'الوردية ما زالت مفتوحة.': 'The shift is still open.',
  'لا يوجد فرق في هذه الوردية.': 'There is no difference in this shift.',
  'رقم البيعة خارج الأرقام المحجوزة للجهاز.':
    'The sale number is outside the numbers reserved for the device.',
  'السعر يخالف سعر الصنف': 'The price differs from the item price',
  'خصم أعلى من 10%': 'Discount above 10%',
  'أصناف الطلب دُفعت أكثر من مرة': 'Order items were paid more than once',
  'طلب المطعم المرتبط بالبيعة غير موجود': 'The restaurant order linked to the sale does not exist',
  'المشروع غير موجود أو حُذف.': 'The project does not exist or was deleted.',
  'المهمة غير موجودة في هذا المشروع أو حُذفت.':
    'The task does not exist in this project or was deleted.',
  'المرحلة غير موجودة أو حُذفت. حدّث الصفحة.':
    'The stage does not exist or was deleted. Refresh the page.',
  'تسجيل الوقت غير موجود أو حُذف.': 'The time entry does not exist or was deleted.',
  'العميل غير موجود أو موقوف.': 'The customer does not exist or is inactive.',
  'تاريخ التسليم قبل تاريخ البداية.': 'The delivery date is before the start date.',
  'الرمز مستخدم في مشروع أو مركز تكلفة آخر.': 'The code is used by another project or cost center.',
  'أمر البيع ليس مؤكدًا، فلا يُنشأ منه مشروع.':
    'The sales order is not confirmed, so no project can be created from it.',
  'لأمر البيع مشروع بالفعل. حدّث الصفحة.':
    'The sales order already has a project. Refresh the page.',
  'للمشروع مستندات مبيعات، فلا يمكن تغيير عميله.':
    'The project has sales documents, so its customer cannot be changed.',
  'المشروع مستخدم في مستندات أو قيود أو ساعات عمل، فلا يُحذف. ألغِه بدلًا من ذلك.':
    'The project is used in documents, entries or work hours and cannot be deleted. Cancel it instead.',
  'على المهمة ساعات مسجلة، فلا تُحذف.': 'The task has logged hours and cannot be deleted.',
  'مجموع ساعات الشخص في هذا اليوم يتجاوز 24 ساعة.':
    "The person's total hours on this day exceed 24.",
  'لا يُسجَّل وقت بتاريخ بعد الغد.': 'Time cannot be logged with a date after tomorrow.',
  'المشروع منتهٍ أو ملغى. أعده إلى الجاري أولًا.':
    'The project is finished or cancelled. Set it back to in progress first.',
  'المشروع لعميل آخر. اختر عميل المشروع أو مشروعًا غيره.':
    "The project belongs to another customer. Choose the project's customer or another project.",
  'الرصيد الافتتاحي لا يُحمَّل على مشروع.': 'An opening balance is not charged to a project.',
  'مع اختيار مشروع يجب أن يكون الحساب المقابل مصروفًا أو إيرادًا.':
    'With a project chosen, the offset account must be an expense or revenue account.',
  'رمز المورد مستخدم من قبل.': 'The supplier code is already used.',
  'المورد غير موجود أو موقوف.': 'The supplier does not exist or is inactive.',
  'رقم فاتورة المورد هذا مسجل من قبل لنفس المورد.':
    'This supplier invoice number is already recorded for the same supplier.',
  'الفاتورة غير موجودة.': 'The invoice does not exist.',
  'الفاتورة ليست مفتوحة لهذا الإجراء. حدّث الصفحة.':
    'The invoice is not open for this action. Refresh the page.',
  'الفاتورة ليست مسودة، فلا يمكن تعديلها أو حذفها.':
    'The invoice is not a draft and cannot be edited or deleted.',
  'الإرجاع متاح للفواتير المرحّلة فقط.': 'Returns are available for posted invoices only.',
  'حدّد حساب مصروف المشتريات من إعدادات المشتريات أولًا.':
    'Set the purchases expense account in the purchase settings first.',
  'أحد الأصناف غير موجود أو موقوف.': 'One of the items does not exist or is inactive.',
  'أحد الأصناف موقوف.': 'One of the items is inactive.',
  'الصنف ليس مخزنيًا.': 'The item is not stocked.',
  'الوحدة المختارة لم تعد معرّفة لهذا الصنف. اختر الوحدة من جديد.':
    'The chosen unit is no longer defined for this item. Choose the unit again.',
  'تغيّر معامل الوحدة. حدّث الصفحة واختر الوحدة من جديد وراجع السعر.':
    'The unit factor changed. Refresh the page, choose the unit again and check the price.',
  'الكمية بالوحدة الأساسية تتجاوز أربع خانات عشرية. عدّل الكمية.':
    'The quantity in base units has more than four decimal places. Change the quantity.',
  'الكمية أو السعر بالوحدة الأساسية أكبر من المسموح.':
    'The quantity or price in base units is more than allowed.',
  'الكمية يجب أن تكون أكبر من صفر.': 'The quantity must be greater than zero.',
  'الخصم أكبر من قيمة السطر.': 'The discount is greater than the line amount.',
  'إجمالي المستند صفر.': 'The document total is zero.',
  'حالة المستند لا تسمح بهذا الإجراء. حدّث الصفحة.':
    "The document's status does not allow this action. Refresh the page.",
  'طلب الشراء غير موجود.': 'The purchase request does not exist.',
  'لا يعتمد صاحب الطلب طلبه.': 'The requester cannot approve their own request.',
  'هذه مسودة شخص آخر.': "This is someone else's draft.",
  'صلاحية العرض تنتهي قبل تاريخه.': "The quote's validity ends before its date.",
  'انتهت صلاحية هذا العرض في تاريخ الأمر. حدّثه أو اختر غيره.':
    'This quote had expired on the order date. Update it or choose another.',
  'العرض غير موجود.': 'The quote does not exist.',
  'أدخل سعرًا لكل صنف في الطلب.': 'Enter a price for every item in the request.',
  'تاريخ الاحتياج قبل تاريخ الطلب.': 'The needed-by date is before the request date.',
  'لا يلغي الطلب إلا صاحبه أو من يعتمد الطلبات.':
    'Only the requester or a request approver can cancel the request.',
  'أمر الشراء غير موجود.': 'The purchase order does not exist.',
  'أمر الشراء ليس مؤكدًا، أو أُقفل أو أُلغي.':
    'The purchase order is not confirmed, or was closed or cancelled.',
  'استُلم أو فُوتر جزء من الأمر، فلا يمكن إلغاؤه. أقفله بدلًا من ذلك.':
    'Part of the order was received or invoiced, so it cannot be cancelled. Close it instead.',
  'المورد أو المستودع يختلف عن أمر الشراء.':
    'The supplier or warehouse differs from the purchase order.',
  'هذا السطر مرتبط بأمر شراء، والفاتورة بدون أمر.':
    'This line is linked to a purchase order, but the invoice has no order.',
  'سطر أمر الشراء غير موجود.': 'The purchase order line does not exist.',
  'تاريخ التسليم المتوقع قبل تاريخ الأمر.': 'The expected delivery date is before the order date.',
  'سند الاستلام غير موجود.': 'The goods received note does not exist.',
  'سطر سند الاستلام غير موجود في هذا الأمر.':
    'The goods received note line does not exist on this order.',
  'فاتورة أمر الشراء تقبل البضاعة المستلمة فقط. استلم الصنف أولًا.':
    'A purchase order invoice accepts received goods only. Receive the item first.',
  'سند الاستلام غير مرحّل أو معكوس.': 'The goods received note is not posted or is reversed.',
  'الكمية المستلمة أكبر من المتبقي في أمر الشراء.':
    'The received quantity is more than what is left on the purchase order.',
  'تاريخ الاستلام قبل تاريخ أمر الشراء.': 'The receiving date is before the purchase order date.',
  'فُوترت بضاعة من هذا السند، فلا يمكن عكسه. سجّل مرتجعًا على الفاتورة.':
    'Goods from this note were invoiced, so it cannot be reversed. Record a return on the invoice.',
  'تاريخ العكس قبل تاريخ الاستلام.': 'The reversal date is before the receiving date.',
  'الكمية المفوترة أكبر من المستلم غير المفوتر.':
    'The invoiced quantity is more than what was received and not yet invoiced.',
  'إجمالي المرتجع صفر.': 'The return total is zero.',
  'المرتجع غير موجود.': 'The return does not exist.',
  'المرتجع ليس مفتوحًا للترحيل. حدّث الصفحة.':
    'The return is not open for posting. Refresh the page.',
  'المرتجع ليس مسودة، فلا يمكن تعديله أو حذفه.':
    'The return is not a draft and cannot be edited or deleted.',
  'رُحّل مرتجع آخر على نفس الفاتورة. افتح المرتجع واحفظه من جديد ثم رحّله.':
    'Another return was posted on the same invoice. Open this return, save it again, then post it.',
  'تاريخ المرتجع قبل تاريخ الفاتورة.': 'The return date is before the invoice date.',
  'الكمية المرتجعة أكبر من المتبقي في الفاتورة.':
    'The returned quantity is more than what is left on the invoice.',
  'سطر مكرر في المستند.': 'A line is repeated in the document.',
  'سطر الفاتورة غير موجود.': 'The invoice line does not exist.',
  'رُفض هذا السند أو سُحب. أغلق النافذة وأنشئ سندًا جديدًا.':
    'This voucher was rejected or withdrawn. Close the window and create a new one.',
  'حُفظ سند بهذا الطلب من قبل ببيانات مختلفة. راجع قائمة السندات.':
    'A voucher was already saved for this request with different data. Check the list of vouchers.',
  'المبلغ يجب أن يكون أكبر من صفر وبكسور تقبلها العملة.':
    'The amount must be greater than zero, with decimals the currency accepts.',
  'الفاتورة مكررة في التوزيع.': 'The invoice is repeated in the allocation.',
  'المبلغ الموزّع أكبر من المبلغ غير الموزّع في السند.':
    "The allocated amount is more than the voucher's unallocated amount.",
  'تاريخ السند قبل تاريخ إحدى الفواتير الموزّع عليها.':
    'The voucher date is before the date of one of the invoices it is allocated to.',
  'المبلغ الموزّع أكبر من المتبقي على الفاتورة.':
    'The allocated amount is more than what is left on the invoice.',
  'السند موزّع على هذه الفاتورة من قبل.': 'The voucher was already allocated to this invoice.',
  'سند الصرف غير موجود.': 'The supplier payment does not exist.',
  'سند الصرف موزَّع على فاتورة في فرع آخر. عكسه يحتاج صلاحية على ذلك الفرع.':
    'The payment is allocated to an invoice of another branch. Reversing it needs permission there.',
  'السند معكوس بالفعل.': 'The voucher is already reversed.',
  'تاريخ العكس قبل تاريخ القيد.': 'The reversal date is before the entry date.',
  'تاريخ العكس قبل تاريخ السند.': 'The reversal date is before the voucher date.',
  'تكلفة الصنف غير صحيحة.': 'The item cost is not valid.',
  'تكلفة الصنف مطلوبة.': 'The item cost is required.',
  'الرصيد في المستودع لا يكفي لهذه الكمية.':
    'The stock in the warehouse is not enough for this quantity.',
  'طبقات تكلفة المخزون غير متطابقة. تواصل مع الدعم.':
    'The stock cost layers do not match. Contact support.',
  'أدخل رقم التشغيلة أو الرقم التسلسلي للصنف.': "Enter the item's batch or serial number.",
  'هذا الصنف لا يُتتبّع بالتشغيلات. احذف رقم التشغيلة.':
    'This item is not tracked by batches. Remove the batch number.',
  'الصنف المتتبّع برقم تسلسلي كميته 1 لكل سطر.': 'A serial-tracked item has quantity 1 per line.',
  'هذا الرقم التسلسلي موجود في المخزون بالفعل.': 'This serial number is already in stock.',
  'المنطقة غير موجودة. حدّث الصفحة.': 'The area does not exist. Refresh the page.',
  'في المنطقة طاولات. انقلها أو احذفها أولًا.': 'The area has tables. Move or delete them first.',
  'الطاولة غير موجودة. حدّث الصفحة.': 'The table does not exist. Refresh the page.',
  'للطاولة طلبات سابقة فلا تُحذف. أوقفها بدلًا من ذلك.':
    'The table has past orders and cannot be deleted. Deactivate it instead.',
  'على الطاولة طلب مفتوح الآن.': 'The table has an open order now.',
  'المحطة غير موجودة. حدّث الصفحة.': 'The station does not exist. Refresh the page.',
  'للمحطة أصناف في المطبخ الآن. أنهِها أولًا ثم احذف المحطة.':
    'The station has items in the kitchen now. Finish them first, then delete the station.',
  'القسم غير موجود. حدّث الصفحة.': 'The section does not exist. Refresh the page.',
  'في القسم أصناف. انقلها أو احذفها أولًا.': 'The section has items. Move or delete them first.',
  'الصنف غير موجود في القائمة.': 'The item is not on the menu.',
  'الاسم مستخدم من قبل.': 'The name is already used.',
  'الطاولة موقوفة.': 'The table is inactive.',
  'المنطقة تتبع فرعًا آخر.': 'The area belongs to another branch.',
  'تغيّرت القائمة من مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.':
    'Another user changed the menu. Refresh the page and try again.',
  'مجموعة الخيارات غير موجودة. حدّث الصفحة.': 'The option group does not exist. Refresh the page.',
  'أحد الخيارات تغيّر. حدّث الصفحة.': 'One of the options changed. Refresh the page.',
  'الصنف موجود في القائمة بالفعل.': 'The item is already on the menu.',
  'تعذّر فتح الطلب. أعد المحاولة.': 'Could not open the order. Try again.',
  'النقل لطلبات الطاولات فقط.': 'Only table orders can be moved.',
  'طلب التوصيل يحتاج الجوال والعنوان.': 'A delivery order needs the mobile number and address.',
  'الصنف لم يُرسل بعد. احذفه بدلًا من إلغائه.':
    'The item has not been sent yet. Delete it instead of cancelling.',
  'الصنف ملغي بالفعل.': 'The item is already cancelled.',
  'الصنف متتبع بتشغيلة أو رقم تسلسلي، ولا يدخل قائمة المطعم.':
    'The item is tracked by batch or serial number and cannot go on the restaurant menu.',
  'الصنف يحتاج سعر بيع ورمز ضريبة حتى يُباع.':
    'The item needs a selling price and a tax code to be sold.',
  'نفد الصنف أو أحد خياراته اليوم.': 'The item or one of its options is sold out today.',
  'الصنف لم يعد في القائمة. حدّث الصفحة.': 'The item is no longer on the menu. Refresh the page.',
  'راجع خيارات الصنف: العدد المطلوب من كل مجموعة.':
    "Check the item's options: the required number from each group.",
  'الطلب غير موجود.': 'The order does not exist.',
  'الطلب أُغلق، ولا يقبل تعديلًا.': 'The order is closed and cannot be edited.',
  'دُفع جزء من الطلب فلا يمكن إلغاؤه.': 'Part of the order was paid, so it cannot be cancelled.',
  'الصنف لم يعد في الطلب. حدّث الصفحة.': 'The item is no longer in the order. Refresh the page.',
  'الصنف أُرسل للمطبخ فلا يُعدّل. يمكن إلغاؤه بسبب.':
    'The item was sent to the kitchen and cannot be edited. It can be cancelled with a reason.',
  'الكمية المطلوب إلغاؤها أكبر من غير المدفوع.':
    'The quantity to cancel is more than the unpaid quantity.',
  'تعذّر إضافة الصنف. أعد المحاولة.': 'Could not add the item. Try again.',
  'لا توجد أصناف جديدة لإرسالها.': 'There are no new items to send.',
  'الإشعار المدين يكون على فاتورة مرحّلة ليست هي إشعارًا مدينًا.':
    'A debit note is for a posted invoice that is not itself a debit note.',
  'عميل الإشعار المدين هو عميل الفاتورة نفسها.':
    "The debit note's customer is the invoice's customer.",
  'تاريخ الإشعار المدين لا يسبق تاريخ الفاتورة.':
    'The debit note date cannot be before the invoice date.',
  'الإشعار المدين للرسوم والخدمات فقط، لا للأصناف المخزنية.':
    'A debit note is for fees and services only, not stocked items.',
  'الإشعار المدين غير مدعوم مع الفاتورة الإلكترونية المصرية بعد.':
    'A debit note is not supported with the Egyptian e-invoice yet.',
  'اسم قائمة الأسعار مستخدم من قبل.': 'The price list name is already used.',
  'قائمة الأسعار غير موجودة.': 'The price list does not exist.',
  'رمز العميل مستخدم من قبل.': 'The customer code is already used.',
  'رمز الضريبة مستخدم من قبل.': 'The tax code is already used.',
  'حدّد حسابات ترحيل المبيعات أولًا من إعدادات المبيعات.':
    'Set the sales posting accounts in the sales settings first.',
  'حساب مراقبة مطلوب غير موجود في دليل الحسابات. أكمل إعداد المحاسبة.':
    'A required control account is missing from the chart of accounts. Complete the accounting setup.',
  'المبلغ يتجاوز الحد الائتماني للعميل.': "The amount exceeds the customer's credit limit.",
  'أحد الأصناف غير مخزني.': 'One of the items is not stocked.',
  'الكمية المطلوبة أكبر من المتبقي في أمر البيع.':
    'The requested quantity is more than what is left on the sales order.',
  'اكتب كمية لصنف واحد على الأقل.': 'Enter a quantity for at least one item.',
  'لا يمكن حفظ مستند قيمته صفر.': 'A zero-value document cannot be saved.',
  'الفاتورة غير موجودة أو حُذفت.': 'The invoice does not exist or was deleted.',
  'الفاتورة غير مفتوحة لهذا الإجراء.': 'The invoice is not open for this action.',
  'الفاتورة ليست مسودة ولا يمكن تعديلها أو حذفها.':
    'The invoice is not a draft and cannot be edited or deleted.',
  'يجب أن تكون الفاتورة مرحّلة أولًا.': 'The invoice must be posted first.',
  'المستند بانتظار الموافقة ولا يمكن تغييره الآن.':
    'The document is waiting for approval and cannot be changed now.',
  'المستند بانتظار الموافقة بالفعل.': 'The document is already waiting for approval.',
  'رصيد المخزون لا يكفي لأحد الأصناف.': 'The stock is not enough for one of the items.',
  'أحد الأصناف يتطلب رقم تشغيلة أو رقمًا تسلسليًا.':
    'One of the items needs a batch or serial number.',
  'أحد الأصناف لا يتتبع التشغيلات. امسح رقم التشغيلة.':
    'One of the items is not tracked by batches. Clear the batch number.',
  'كمية الصنف المسلسل يجب أن تكون 1 لكل رقم.':
    'The quantity of a serialized item must be 1 per number.',
  'الرقم التسلسلي موجود بالفعل في المخزون.': 'The serial number is already in stock.',
  'تعذّر تحديد تكلفة أحد الأصناف.': 'Could not determine the cost of one of the items.',
  'تكلفة أحد الأصناف غير صحيحة.': 'The cost of one of the items is not valid.',
  'المستند غير موجود.': 'The document does not exist.',
  'انتهت صلاحية عرض السعر في التاريخ المحدد.': 'The quote had expired on the chosen date.',
  'صدرت لهذا الأمر فاتورة بالفعل.': 'This order has already been invoiced.',
  'تاريخ الصلاحية قبل تاريخ المستند.': 'The validity date is before the document date.',
  'سند القبض غير موجود.': 'The receipt does not exist.',
  'يبدو أن هذا السند حُفظ من قبل ببيانات مختلفة. راجع قائمة سندات القبض.':
    'This receipt seems to have been saved before with different data. Check the list of receipts.',
  'مجموع التوزيع أكبر من المبلغ المتاح.': 'The total allocation is more than the available amount.',
  'تاريخ السند قبل تاريخ الفاتورة.': 'The receipt date is before the invoice date.',
  'المبلغ الموزع أكبر من المتبقي على الفاتورة.':
    'The allocated amount is more than what is left on the invoice.',
  'وُزّع على هذه الفاتورة من هذا السند بالفعل.':
    'This receipt was already allocated to this invoice.',
  'السند معكوس ولا يقبل أي إجراء.': 'The voucher is reversed and accepts no action.',
  'السند موزَّع على فاتورة في فرع آخر. عكسه يحتاج صلاحية على ذلك الفرع.':
    'The receipt is allocated to an invoice of another branch. Reversing it needs permission there.',
  'الإشعار الدائن غير موجود أو حُذف.': 'The credit note does not exist or was deleted.',
  'الإشعار الدائن غير مفتوح لهذا الإجراء.': 'The credit note is not open for this action.',
  'الإشعار ليس مسودة ولا يمكن تعديله أو حذفه.':
    'The note is not a draft and cannot be edited or deleted.',
  'تغيّرت مبالغ الإشعار بعد ترحيل إشعار آخر. افتحه للتعديل واحفظه ثم رحّله.':
    "The note's amounts changed after another note was posted. Open it for editing, save it, then post it.",
  'تاريخ الإشعار قبل تاريخ الفاتورة.': 'The note date is before the invoice date.',
  'سطر الفاتورة مكرر في الإشعار.': 'The invoice line is repeated in the note.',
  'كمية المرتجع أكبر من المتبقي من الكمية المباعة.':
    'The return quantity is more than what is left of the quantity sold.',
  'قيمة الإشعار صفر.': "The note's value is zero.",
  'الموقع غير موجود.': 'The website does not exist.',
  'هذا العنوان محجوز. اختر عنوانًا آخر.': 'This address is reserved. Choose another.',
  'هذا العنوان مستخدم. اختر عنوانًا آخر.': 'This address is taken. Choose another.',
  'أنشئ موقع الشركة واحفظه أولًا من شاشة «الموقع».':
    'Create and save the company website first from the «Website» screen.',
  'إحدى الصور غير موجودة. ارفعها من جديد.': 'One of the images does not exist. Upload it again.',
  'نوع الصورة غير مقبول. استخدم صورة WebP أو JPEG أو PNG.':
    'The image type is not accepted. Use a WebP, JPEG or PNG image.',
  'تعذّرت قراءة الصورة. اختر ملف صورة آخر.': 'Could not read the image. Choose another image file.',
  'تعذّر تصغير الصورة بما يكفي. اختر صورة أبسط.':
    'Could not shrink the image enough. Choose a simpler image.',
  'وصلت إلى أقصى عدد من الصور. احذف صورًا لا تحتاجها ثم أعد المحاولة.':
    'You have reached the maximum number of images. Delete the ones you do not need and try again.',
  'وصلت إلى أقصى عدد من الصفحات (20).': 'You have reached the maximum number of pages (20).',
  'عنوان الصفحة مستخدم في صفحة أخرى.': 'The page title is used by another page.',
  'الصفحة غير موجودة أو حُذفت.': 'The page does not exist or was deleted.',
  'الرسالة غير موجودة أو حُذفت.': 'The message does not exist or was deleted.',
  'المتجر مغلق.': 'The shop is closed.',
  'اكتب بيانات الحساب البنكي لتفعيل التحويل.':
    'Enter the bank account details to enable bank transfer.',
  'فعّل طريقة دفع واحدة على الأقل قبل فتح المتجر.':
    'Enable at least one payment method before opening the shop.',
  'الاستلام من المحل بلا رسوم.': 'Pickup from the store has no fee.',
  'طريقة التوصيل غير موجودة. حدّث الصفحة.': 'The delivery method does not exist. Refresh the page.',
  'طريقة التوصيل غير متاحة.': 'The delivery method is not available.',
  'هذا الاسم مستخدم من قبل.': 'This name is already used.',
  'طلب المتجر غير موجود.': 'The shop order does not exist.',
  'نموذج التواصل متوقف.': 'The contact form is switched off.',
  'احفظ إعدادات المتجر أولًا ثم أضف طريقة توصيل برسوم.':
    'Save the shop settings first, then add a delivery method with a fee.',
  'المتجر المفتوح يحتاج طريقة توصيل أو استلام واحدة مفعّلة على الأقل.':
    'An open shop needs at least one enabled delivery or pickup method.',
  'أضف رمز ضريبة مفعّلًا من «إعدادات المبيعات والضرائب» قبل تحديد رسوم التوصيل.':
    'Add an active tax code in «Sales and tax settings» before setting a delivery fee.',
  'يوجد تصنيف بهذا الاسم.': 'A category with this name exists.',
  'التصنيف مستخدم في منتجات. انقلها إلى تصنيف آخر قبل الحذف.':
    'The category is used by products. Move them to another category before deleting.',
  'التصنيف غير موجود. حدّث الصفحة.': 'The category does not exist. Refresh the page.',
  'لا يمكن نشر المنتج قبل تحديد سعر البيع ورمز الضريبة للصنف.':
    'The product cannot be published before the item has a selling price and a tax code.',
  'المنتج غير موجود أو حُذف.': 'The product does not exist or was deleted.',
  'الطلب لم يعد جديدًا. حدّث الصفحة.': 'The order is no longer new. Refresh the page.',
  'تغيّرت نسبة الضريبة منذ إرسال الطلب فاختلف إجماليه. ألغِ الطلب وتواصل مع العميل.':
    'The tax rate changed since the order was sent, so its total differs. Cancel the order and contact the customer.',
  'أمر البيع بانتظار الموافقة. اتخذ القرار فيه أولًا ثم ألغِ الطلب.':
    'The sales order is waiting for approval. Decide on it first, then cancel the order.',
  'للطلب فاتورة، فلا يمكن إلغاؤه. أصدر إشعارًا دائنًا من المبيعات.':
    'The order has an invoice, so it cannot be cancelled. Issue a credit note from Sales.',
  'تغيّر السعر.': 'The price changed.',
  'تغيّرت محتويات السلة.': 'The cart contents changed.',
  'الطلب أقل من الحد الأدنى.': 'The order is below the minimum.',
  'المدينة والعنوان مطلوبان للتوصيل.': 'City and address are required for delivery.',
  'طريقة الدفع غير متاحة.': 'The payment method is not available.',
  'ضريبة الاستقطاع غير مفعّلة.': 'Withholding tax is not switched on.',
  'حدد حساب ضريبة الاستقطاع أولًا.': 'Set the withholding tax account first.',
  'نسبة الاستقطاع غير موجودة أو موقوفة.': 'The withholding rate does not exist or is disabled.',
  'الاستقطاع غير متاح مع الشيك أو العملة الأجنبية.':
    'Withholding is not available with a cheque or a foreign currency.',
  'مع الاستقطاع يجب توزيع المبلغ والمستقطع كاملًا على الفواتير.':
    'With withholding, the cash and the withheld amount must be fully allocated to invoices.',
  'وعاء الاستقطاع أكبر من صافي الفواتير الموزعة قبل الضريبة.':
    'The withholding base exceeds the pre-tax net of the allocated invoices.',
  'يوجد فرق جرد سابق لنفس الأصناف لم يُرحَّل بعد. رحّله أولاً.':
    'An earlier count difference for these items is not posted yet. Post it first.',
  'الإشعار المدين لا يُصحَّح من هنا. استخدم الإشعار الدائن.':
    'A debit note is not corrected from here. Use a credit note.',
  'الفاتورة مرتبطة بمستند آخر (أمر بيع أو عقد أو حجز أو غيره). صحّحها من مصدرها أو بإشعار دائن.':
    'The invoice belongs to another screen (a sales order, contract, booking or similar). Correct it there or with a credit note.',
  'تصحيح فاتورة بعملة أجنبية غير مدعوم بعد. استخدم الإشعار الدائن.':
    'Correcting a foreign currency invoice is not supported yet. Use a credit note.',
  'سبق تصحيح هذه الفاتورة.': 'This invoice has already been corrected.',
  'على الفاتورة إشعار مدين. ألغه أولًا بإشعار دائن.':
    'The invoice has a debit note. Cancel it with a credit note first.',
  'على الفاتورة إشعار دائن، فلا تُصحَّح من هنا.':
    'The invoice has a credit note, so it cannot be corrected from here.',
  'تحتوي الفاتورة على أصناف خُصمت مكوناتها من المخزون، فلا تُصحَّح من هنا.':
    'It has items whose ingredients were taken from stock, so it cannot be corrected from here.',
  'حُصِّل جزء من الفاتورة مع خصم ضريبة من المنبع. اعكس سند القبض أولًا.':
    'It was collected with withholding tax. Reverse the receipt first.',
  'الإشعار الدائن يحتاج موافقة حسب سياسة الشركة، فلا يتم التصحيح في خطوة واحدة. أنشئ الإشعار الدائن وأرسله للموافقة.':
    'The company policy requires approval for the credit note, so it cannot be corrected in one step. Create the credit note and send it for approval.',
  'المستند إما إرجاع بضاعة أو تخفيض سعر، ولا يجمع بينهما.':
    'A document either returns goods or lowers prices, not both.',
  'قيمة التخفيض أكبر من المتبقي من قيمة سطر الفاتورة.':
    'The reduction is more than what is left of the invoice line.',
  'تخفيض السعر دون إرجاع بضاعة غير متاح لفاتورة بعملة أجنبية.':
    'A price reduction without returning goods is not available for a foreign currency invoice.',
};
