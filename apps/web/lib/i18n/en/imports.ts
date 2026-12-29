import type { Dictionary } from '../index';

export const imports: Dictionary = {
  'لا توجد بيانات يمكنك استيرادها': 'There is no data you can import',
  'الاستيراد يحتاج صلاحية إضافة نفس البيانات. اطلبها من مدير الشركة.':
    'Importing needs permission to add the same data. Ask the company administrator for it.',
  'من Excel أو CSV، أو من ملفات التصدير من برنامجك السابق.':
    'From Excel or CSV, or from export files of your previous software.',
  '1. نوع البيانات والملف': '1. Data type and file',
  'نوع البيانات': 'Data type',
  الملف: 'File',
  '{name}، {count} صفًا': '{name}, rows: {count}',
  '‎.xlsx أو ‎.csv، بحد أقصى {maxRows} صف': '‎.xlsx or ‎.csv, up to {maxRows} rows',
  'تحميل القالب': 'Download template',
  'القالب فيه صف مثال، احذفه قبل الرفع. ابدأ بالحسابات ثم العملاء والموردين والأصناف والأصول، ثم الأرصدة.':
    'The template has a sample row; delete it before uploading. Start with accounts, then customers, suppliers, items and assets, then balances.',
  '2. ربط الأعمدة': '2. Match columns',
  الورقة: 'Sheet',
  'صف العناوين': 'Header row',
  'اختر عمود: {value}': 'Choose a column for: {value}',
  'لا توجد صفوف تحت صف العناوين.': 'There are no rows under the header row.',
  'الملف فيه {count} صف، والحد الأقصى {maxRows}. قسّمه إلى أكثر من ملف.':
    'The file has {count} rows and the limit is {maxRows}. Split it into more than one file.',
  'تاريخ الرصيد': 'Balance date',
  'تاريخ بدء العمل': 'Start date',
  'أول يوم تبدأ فيه العمل على البرنامج.': 'The first day you start working on the system.',
  'أول يوم على البرنامج. الإهلاك يكمل من شهره.':
    'The first day on the system. Depreciation continues from that month.',
  'اختر حساب حقوق ملكية': 'Choose an equity account',
  'بدون (الأرصدة متوازنة)': 'None (balances are balanced)',
  'تخطّي الموجود في البرنامج من قبل، بدون تعديله':
    'Skip what already exists in the system, without changing it',
  'فحص الملف': 'Check file',
  'الفحص لا يحفظ شيئًا.': 'Checking saves nothing.',
  '3. نتيجة الفحص': '3. Check result',
  'جاهز للاستيراد': 'Ready to import',
  سيُتخطّى: 'Will be skipped',
  أخطاء: 'Errors',
  'قيمة المخزون': 'Stock value',
  'مجموع التكلفة': 'Total cost',
  'مجموع مجمع الإهلاك': 'Total accumulated depreciation',
  'مجموع المدين': 'Total debit',
  'مجموع الدائن': 'Total credit',
  'صحّح هذه الصفوف في ملفك ثم ارفعه من جديد.': 'Fix these rows in your file then upload it again.',
  'هذه أول {count} من {errorCount} خطأ.': 'These are the first {count} of {errorCount} errors.',
  الصف: 'Row',
  العمود: 'Column',
  الخطأ: 'Error',
  'المدين لا يساوي الدائن.': 'Debit does not equal credit.',
  'اختر الحساب المقابل ليُسجَّل عليه الفرق، أو صحّح الملف.':
    'Choose the offset account to record the difference on, or fix the file.',
  'استيراد {ready} صف': 'Import rows: {ready}',
  'غير موجود في الملف': 'Not in the file',
  'عمود {value}': 'Column {value}',
  'مثال من الملف:': 'Example from the file:',
  ' وتم تخطّي {skipped}.': ' Skipped: {skipped}.',
  'تم استيراد {ready} من {title}.{skipped}': 'Imported {ready} of {title}.{skipped}',
  'عرض {title}': 'View {title}',
  'حُفظ {ready} رصيدًا كمسودة.{skipped}': 'Balances saved as draft: {ready}.{skipped}',
  'راجعها ثم رحّلها، فالأرصدة لا تظهر في التقارير قبل الترحيل.':
    'Review them then post them; balances do not appear in reports before posting.',
  'المسودة {value}': 'Draft {value}',
  'فتح المسودة': 'Open draft',
  'حروف لاتينية وأرقام. إذا كان الحقل فارغًا يعطيه البرنامج رمزًا تلقائيًا.':
    'Latin letters and digits. If empty, a code is assigned automatically.',
  'الرقم الضريبي': 'VAT number',
  'مهلة السداد (أيام)': 'Payment terms (days)',
  'دليل الحسابات': 'Chart of accounts',
  'يضيف حساباتك تحت دليل الحسابات الموجود. الحساب الأب من الدليل أو من نفس الملف.':
    'Adds your accounts under the existing chart of accounts. The parent account can come from the chart or from the same file.',
  'رمز الحساب': 'Account code',
  'اسم الحساب بالعربية': 'Account name in Arabic',
  'اسم الحساب بالإنجليزية': 'Account name in English',
  'أصول، التزامات، حقوق ملكية، إيرادات، أو مصروفات. إذا كان الحقل فارغًا يأخذ نوع الحساب الأب.':
    "Assets, liabilities, equity, revenue or expenses. If empty, it takes the parent account's type.",
  'رمز الحساب الأب': 'Parent account code',
  'حساب تجميعي': 'Group account',
  'نعم أو لا. الحساب الذي تحته حسابات في الملف يصبح تجميعيًا تلقائيًا.':
    'Yes or no. An account with accounts under it in the file becomes a group automatically.',
  العملة: 'Currency',
  'لحساب بعملة واحدة فقط، مثل USD.': 'Only for a single-currency account, such as USD.',
  'يضيف العملاء ببياناتهم. الأرصدة لها ملف منفصل.':
    'Adds customers with their details. Balances have a separate file.',
  'الحد الائتماني': 'Credit limit',
  الموردون: 'Suppliers',
  'يضيف الموردين ببياناتهم. الأرصدة لها ملف منفصل.':
    'Adds suppliers with their details. Balances have a separate file.',
  'يضيف الأصناف والخدمات بأسعارها. الكميات لها ملف منفصل.':
    'Adds items and services with their prices. Quantities have a separate file.',
  'رمز الصنف': 'Item code',
  'حروف لاتينية وأرقام و . _ - بدون مسافات.': 'Latin letters, digits and . _ - without spaces.',
  الباركود: 'Barcode',
  'إذا تُرك فارغًا يصبح «قطعة».': 'If empty, the unit is saved as the Arabic word for piece.',
  مخزني: 'Stocked',
  'نعم أو لا، أو منتج وخدمة. إذا كان الحقل فارغًا يعتبر مخزنيًا.':
    'Yes or no, or product and service. If empty it is treated as stocked.',
  التتبع: 'Tracking',
  'بدون، تشغيلات، أو أرقام تسلسلية.': 'None, batches or serial numbers.',
  'سعر البيع قبل الضريبة': 'Sale price before tax',
  'للأسعار غير شاملة الضريبة. املأ عمود سعر واحد فقط لكل صنف.':
    'For prices without tax. Fill one price column only for each item.',
  'سعر البيع شامل الضريبة': 'Sale price including tax',
  'السعر الذي يدفعه العميل، ويحسب البرنامج الضريبة المتضمنة فيه.':
    'What the customer pays; the program takes the tax out of it.',
  'رمز الضريبة': 'Tax code',
  'رمز ضريبة مسجل في البرنامج، أو نسبتها مثل 15%.':
    'A tax code defined in the system, or its rate such as 15%.',
  'حد الطلب': 'Reorder level',
  'الأصول الثابتة': 'Fixed assets',
  'الأصول التي تملكها الشركة قبل البرنامج، بإهلاكها السابق. تُسجَّل في سجل الأصول بدون قيد، فأدخل رصيد حساب الأصل ومجمع الإهلاك من ملف الأرصدة الافتتاحية. أنشئ فئات الأصول أولًا.':
    'The assets the company owned before using the system, with their past depreciation. They are added to the asset register without an entry, so enter the asset account and accumulated depreciation balances in the opening balances file. Create the asset categories first.',
  'رمز الأصل': 'Asset code',
  'اسم الأصل': 'Asset name',
  'رمز الفئة أو اسمها كما في «فئات الأصول».': 'The category code or name as in “Asset categories”.',
  'رمز الفرع أو اسمه. مطلوب إذا كان لديك أكثر من فرع.':
    'The branch code or name. Required if you have more than one branch.',
  'تاريخ الاقتناء': 'Acquisition date',
  'مجمع الإهلاك': 'Accumulated depreciation',
  'الإهلاك حتى نهاية الشهر السابق للبدء. اكتب 0 إذا لم يُهلك الأصل.':
    'Depreciation up to the end of the month before the start. Write 0 if the asset has not been depreciated.',
  'القيمة المتبقية': 'Residual value',
  'العمر بالسنوات': 'Life in years',
  'إذا لم تربط العمر بالسنوات أو بالأشهر يُستخدم عمر الفئة.':
    "If you do not map life in years or months, the category's life is used.",
  'العمر بالأشهر': 'Life in months',
  'الأشهر المهلكة سابقًا': 'Months already depreciated',
  'إذا كان الحقل فارغًا يُحسب من تاريخ الاقتناء.':
    'If empty, it is calculated from the acquisition date.',
  'رصيد المخزون الافتتاحي': 'Opening stock',
  'كمية وتكلفة كل صنف في كل مستودع. يُحفظ كمسودات تراجعها ثم ترحّلها.':
    'Quantity and cost of each item in each warehouse. Saved as drafts that you review then post.',
  'رمز المستودع': 'Warehouse code',
  'مطلوب إذا كان لديك أكثر من مستودع.': 'Required if you have more than one warehouse.',
  'التشغيلة / الرقم التسلسلي': 'Batch / serial number',
  'للأصناف المتتبعة فقط.': 'For tracked items only.',
  'تاريخ الانتهاء': 'Expiry date',
  'الأرصدة الافتتاحية': 'Opening balances',
  'أرصدة الحسابات والعملاء والموردين في قيد افتتاحي واحد. يُحفظ كمسودة تراجعها ثم ترحّلها.':
    'Balances of accounts, customers and suppliers in one opening entry. Saved as a draft that you review then post.',
  مدين: 'Debit',
  دائن: 'Credit',
  'رمز العميل / المورد': 'Customer / supplier code',
  'مطلوب لحسابات العملاء والموردين: سطر لكل عميل أو مورد.':
    'Required for customer and supplier accounts: one line per customer or supplier.',
  البيان: 'Description',
  'يضيف موظفين جددًا ببياناتهم. أعمدة الراتب والبنك تظهر لمن له صلاحية تعديل الرواتب فقط.':
    'Adds new employees with their details. Salary and bank columns appear only for those who may edit salaries.',
  'رمز الدولة بحرفين مثل SA أو EG.': 'Two-letter country code such as SA or EG.',
  'محدد المدة أو غير محدد المدة. إذا كان الحقل فارغًا يعتبر غير محدد.':
    'Fixed-term or open-ended. Empty means open-ended.',
  'الإجازة السنوية (أيام)': 'Annual leave (days)',
  'إذا كان الحقل فارغًا تحسب حسب النظام.': 'If empty, as the law says.',
  'يسري من تاريخ التعيين.': 'Effective from the hire date.',
  'تحويل أو نقدًا. إذا كان الحقل فارغًا يعتبر تحويلًا.':
    'Bank transfer or cash. Empty means bank transfer.',
  'sa_old أو sa_new أو sa_expat أو eg أو غير مشترك. مطلوب مع بيانات البنك.':
    'sa_old, sa_new, sa_expat, eg or none. Required with bank details.',
  'الأجر المسجل في التأمينات': 'Insured wage',
  'يضيف فرص بيع مفتوحة. المرحلة باسمها المسجل لديك، والمسؤول ببريده.':
    'Adds open opportunities. Give the stage by its name and the owner by email.',
  'عنوان الفرصة': 'Opportunity title',
  'جهة الاتصال': 'Contact',
  'بريد المستخدم. إذا كان الحقل فارغًا تكون الفرصة لك.':
    "The user's email. If empty, the opportunity is yours.",
};
