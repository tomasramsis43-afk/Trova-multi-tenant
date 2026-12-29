// The English help center: the same topic and article ids as articles.ts. When an article
// changes there, change it here in the same pull request. Commands typed in the bottom bar
// stay Arabic, because that is what the bar understands.

export interface ArticleText {
  title: string;
  summary: string;
  steps: string[];
  notes?: string[];
  keywords?: string[];
}

export interface TopicText {
  title: string;
  articles: Record<string, ArticleText>;
}

export const TOPICS_EN: Record<string, TopicText> = {
  start: {
    title: 'Getting started',
    articles: {
      'getting-started': {
        title: 'What to set up first in a new company',
        summary: 'The steps in order, from creating the company to the first invoice.',
        steps: [
          'Turn on two-step verification in “Security and devices”. The company owner must do this before anything else.',
          'Review “Company details” and “Branches” in Settings.',
          'Create the chart of accounts and the first fiscal year in “Chart of accounts”.',
          'Add tax codes and the sales posting accounts in “Sales and tax settings”.',
          'Add warehouses, then items.',
          'Add customers and suppliers, then record your first invoice.',
        ],
        keywords: ['setup', 'begin'],
      },
      today: {
        title: 'The Today page and the money line',
        summary:
          'How much you have today, what came in and went out, what is coming, and what is waiting for you.',
        steps: [
          'The sentence at the top sums up the cash and bank balance, and warns you if upcoming payments would take it below your safe limit.',
          'On the money line: what has happened is on one side and what is coming is on the other. Click any point to see its details and a link to its document. Move between points with the arrows or Tab.',
          'Prefer a list? Click “Show as a list”. On a phone a list is always shown.',
          'Click “Set your safe limit” and enter the lowest balance you want to keep. The button appears to those who manage the accounts.',
          '“Waiting for you” shows the approvals required from you, then unread notifications.',
        ],
        notes: [
          'What is coming is a forecast from invoice and payroll due dates, not a certainty. “Estimated” means it is calculated from last month’s payroll run.',
          'Overdue customer invoices are not part of what is coming, because their collection date is unknown.',
          'The money line appears to those with permission to see the financial reports.',
        ],
        keywords: ['home', 'balance', 'cash flow', 'safe limit'],
      },
      navigation: {
        title: 'Finding your way around',
        summary: 'The top bar, All sections, the search bar at the bottom and keyboard shortcuts.',
        steps: [
          'At the top of the screen: “Today”, then your pinned sections. Click a section to see its screens.',
          'From “All sections” you reach everything you have permission for, and you can pin any sections you like to the top bar. Pins are saved on this device.',
          'Type a screen name in the bar at the bottom of the page, or press Ctrl K, then Enter to open it.',
          'You can also type what you want, in Arabic: «فاتورة لمكتب الوادي» (an invoice for a customer), «عرض سعر لشركة الريم» (a quote), «قبض 500 من مكتب الوادي» (a receipt), «فواتير مكتب الوادي» (a customer’s invoices), «الفواتير المتأخرة» (overdue invoices), «كشف حساب مكتب الوادي» (a statement), or an invoice number such as 148.',
          'For figures: «كم بعنا اليوم» (sales today), «كم بعنا هذا الشهر» (sales this month), «أرباح الشهر» (this month’s profit), «كم معي» (cash), «كم لي عند العملاء» (receivables), «كم علي للموردين» (payables).',
          'A command only opens the screen with what you typed, or shows the figure. It saves and sends nothing.',
          'If a name matches more than one customer, up to 4 are shown to choose from. You only see what your permissions allow.',
          'The + button in the bottom bar creates a new journal entry, and appears to those with the permission.',
          'Alt with a section number opens its screens, even if it is not pinned.',
          'Switch company from its name at the top of the screen.',
          'Notifications and help are at the top of the screen. On a phone, help is in your account menu.',
          'Dark mode and compact tables are in your account menu.',
        ],
        keywords: ['search', 'shortcut', 'commands', 'command bar'],
      },
      import: {
        title: 'Importing data from Excel',
        summary:
          'Bring in customers, suppliers, items, assets, accounts and balances from a file or from your previous software.',
        steps: [
          'Open “Import data” and choose the data type. Start with accounts, then customers, suppliers, items and assets, then balances.',
          'Download the template and fill it, or upload the export file from your previous software as .xlsx or CSV. The template column headings are in Arabic; keep them as they are.',
          'Review the column matching and correct what was not matched automatically.',
          'Click “Check file”. The check shows the errors in every row and saves nothing.',
          'Fix the errors in your file and upload it again, then click the import button.',
          'Opening stock and opening balances are saved as drafts. Review them then post them.',
        ],
        notes: [
          'The file is saved as a whole or not at all. A record that already exists is skipped and not changed.',
          'The inventory account balance comes from the “Opening stock” file, not from the balances file.',
          'Fixed assets are imported into the asset register without an entry. Enter their account balances and accumulated depreciation in the opening balances file.',
        ],
        keywords: ['excel', 'csv', 'template', 'opening balance', 'data migration'],
      },
      security: {
        title: 'Two-step verification and connected devices',
        summary: 'Protect your account and sign out of other devices.',
        steps: [
          'Open “Security and devices” and click “Set up two-step verification”.',
          'Scan the code with an authenticator app, then enter the 6-digit code.',
          'Keep the recovery codes somewhere safe; they are not shown again.',
          'From the device list you can sign out a device you do not recognize, or all other devices.',
        ],
        keywords: ['password', 'mfa', 'code'],
      },
      apps: {
        title: 'Choosing apps for your business',
        summary: 'Turn on only what your company needs.',
        steps: [
          'Open “Apps and business activity” in Settings and choose your business activity to add the apps that suit it.',
          'Turn any app on or off. If it needs another app, that one is turned on with it.',
          'Review what will change at the bottom of the screen, then click “Save”. Turning an app off hides its screens and does not delete its data.',
          'After the trial the plan determines the apps; to change them, open a support ticket.',
        ],
        keywords: ['modules', 'app', 'activity', 'sector', 'coming soon'],
      },
      subscription: {
        title: 'Free trial and subscription',
        summary: 'What happens when the trial or subscription ends.',
        steps: [
          'The free trial is 14 days, and a notice appears before it ends.',
          'To activate or renew the subscription, open a support ticket of type “Subscription and payment”.',
          'If the subscription stops, your data stays available to view for a limited time. The deletion date is shown on the “Subscription” screen, so watch for it.',
        ],
        keywords: ['plan', 'payment', 'renewal'],
      },
    },
  },
  company: {
    title: 'Company and users',
    articles: {
      members: {
        title: 'Inviting an employee and setting permissions',
        summary: 'Roles decide what each user sees and does.',
        steps: [
          'Create a role with the permissions you need in “Roles and permissions”, or use an existing one.',
          'In “Users and invitations” click “Invite user”, enter the email and choose the role.',
          'The employee receives an invitation link by email, and appears in the list after accepting it.',
          'You can change a user’s roles or deactivate them from the same screen.',
        ],
        keywords: ['user', 'employee', 'invite'],
      },
      'staff-accounts': {
        title: 'An employee account with a username and no email',
        summary: 'The employee signs in with the company code, a username and a password.',
        steps: [
          'In “Users and invitations” click “New employee with a username”. Only the company owner can.',
          'The first time, choose the company code. Every employee types it to sign in, and it cannot be changed.',
          'Enter the username, choose the role, and hand the employee the temporary password.',
          'The employee changes the password at the first sign-in.',
          'On the same screen you can switch the account off or on, or set a new password.',
        ],
        keywords: ['employee', 'username', 'password', 'disable'],
      },
      'data-export': {
        title: 'Downloading all company data',
        summary: 'A copy of your data in a compressed file you can open in Excel.',
        steps: [
          'In Settings open “Download data” and click “Download all data”.',
          'You get a compressed file with a CSV table for each kind of data.',
          'Available to the company administrator, even after the subscription ends, as long as the data has not been deleted.',
        ],
        keywords: ['export', 'backup', 'copy'],
      },
      'e-invoicing': {
        title: 'Saudi e-invoicing',
        summary: 'Connecting to ZATCA and following what is sent to it.',
        steps: [
          'Complete the VAT number, commercial registration and national address in “Company details”.',
          'Complete the VAT number and address of every business customer in “Customers”, and set the exemption reason of every zero-rated or exempt tax code in “Sales and tax settings”.',
          'In “E-invoicing” choose the environment, enter the code from the Fatoora portal, then click “Connect”.',
          'Click “Turn on sending”. Every invoice or credit note posted after that is sent automatically, including POS sales.',
          'A document with missing data, or one ZATCA rejects, is shown with its reason on the same screen. Fix the cause then click “Send again”.',
        ],
        notes: [
          'A customer with a VAT number or a business ID gets a tax invoice that ZATCA clears first; others get a simplified invoice.',
          'The QR code is printed on the A4 invoice after it is accepted in the production environment. The POS receipt carries the phase one code before live e-invoicing is turned on, and does not yet carry the phase two code.',
          'Invoices posted while sending is off are not sent later.',
        ],
        keywords: ['zatca', 'qr', 'fatoora', 'e-invoice'],
      },
      'e-invoicing-egypt': {
        title: 'Egyptian e-invoicing',
        summary:
          'Trying the connection with the Egyptian Tax Authority and following what is sent to it.',
        steps: [
          'Complete the tax registration number (9 digits) and address in “Company details”, and the same data for every business customer in “Customers”.',
          'In “E-invoicing” enter for each item its code registered with the Authority (EGS or GS1) and its unit of measure, and set the exemption reason of every non-taxable tax code.',
          'Register an ERP system on the Authority’s pre-production portal, then enter the Client ID, Client Secret and activity code and click “Connect”.',
          'Click “Turn on sending”. Every invoice or credit note posted after that is sent automatically, and the validation result appears on the same screen.',
        ],
        notes: [
          'Only the Authority’s pre-production environment is available now. What is sent to it is not an official issue of invoices.',
          'POS sales need the e-receipt system, which is not available yet. The same applies to export invoices.',
          'Invoices posted while sending is off are not sent later.',
        ],
        keywords: ['tax authority', 'eta', 'egs', 'gs1', 'egypt'],
      },
      approvals: {
        title: 'Approvals and delegation',
        summary: 'Approving documents before they are posted, and delegating while you are away.',
        steps: [
          'In “Approval policies” set the document type, the condition and the approval levels.',
          'A document matching a policy appears in the approver’s “Approvals inbox”, and is not posted before it is approved.',
          'Without a policy the document is posted directly.',
          'Before your leave, delegate to a colleague in “Approval delegation” with a start and end date.',
        ],
        keywords: ['approve', 'reject', 'leave'],
      },
    },
  },
  accounting: {
    title: 'Accounting',
    articles: {
      'chart-of-accounts': {
        title: 'Chart of accounts and the first fiscal year',
        summary: 'Start with a ready chart for your company’s country.',
        steps: [
          'Open “Chart of accounts”, choose the start of the first fiscal year and click “Create the chart and fiscal year”.',
          'Add your own accounts with the “New account” button under a group account.',
          'Nothing is posted to a group account, and a control account is posted to only by documents.',
          'In “Years and periods” close a period after reviewing it, once all its drafts are posted or deleted.',
        ],
        keywords: ['tree', 'closing', 'year'],
      },
      journal: {
        title: 'Manual journal entry and reversing it',
        summary: 'A draft can be edited; a posted entry is reversed with a new one.',
        steps: [
          'In “Journal entries” click “New entry”.',
          'Add lines until total debit equals total credit.',
          'Save as draft, then post it.',
          'A posted entry cannot be edited. To correct it click “Reverse entry”.',
        ],
        notes: [
          'Entries produced by invoices and vouchers are corrected from their document, not by hand.',
        ],
        keywords: ['debit', 'credit', 'post'],
      },
      'exchange-rates': {
        title: 'Exchange rates and the exchange difference account',
        summary:
          'The rate of each currency by date, and the account that exchange differences are posted to.',
        steps: [
          'Open “Exchange rates” and click “New rate”.',
          'Choose the currency and date, and enter what one unit of it is worth in the company currency.',
          'A foreign currency entry without a rate takes the latest rate on or before its date.',
          'Choose the “Realised exchange difference account” and save it.',
        ],
        keywords: ['currency', 'dollar', 'exchange'],
      },
      'fx-revaluation': {
        title: 'Currency revaluation at period end',
        summary: 'Customer and supplier balances in foreign currency at the period-end rate.',
        steps: [
          'In “Exchange rates” click “Revaluation”.',
          'Choose the last day of the period, then “Preview”, and review each currency’s rate.',
          'Click “Post revaluation”. The difference is reversed automatically the next day.',
          'To correct it click “Reverse”, then revalue again.',
        ],
        notes: ['Closing the year requires the foreign balances to be revalued on its last day.'],
        keywords: ['revaluation', 'currency', 'closing'],
      },
      reports: {
        title: 'Financial reports',
        summary: 'Trial balance, general ledger, income statement and balance sheet.',
        steps: [
          'Open “Financial reports” and choose the report.',
          'Set the period or date.',
          'Reports include posted entries only, so post your drafts first.',
        ],
        keywords: ['trial balance', 'ledger', 'income', 'balance sheet'],
      },
    },
  },
  'sales-purchases': {
    title: 'Sales and purchases',
    articles: {
      'sales-setup': {
        title: 'Tax codes and sales accounts',
        summary: 'Needed before the first sales invoice.',
        steps: [
          'In “Sales and tax settings” click “New code” and set the category and rate.',
          'Choose the three sales posting accounts, then “Save accounts”.',
          'A code’s rate cannot change after it is saved: add a new code and deactivate the old one.',
        ],
        keywords: ['tax', 'vat'],
      },
      crm: {
        title: 'Leads from the first question to the sale',
        summary:
          'Recording an opportunity, following it up, and turning it into a customer and a quote.',
        steps: [
          'In “Leads” click “New opportunity” and enter what the customer wants, the contact details and the expected value.',
          'Open the opportunity and add a follow-up with a date: a call, meeting, message or task. The owner is notified on the morning of that day.',
          'Open opportunities are shown as tracks, with the late ones and those due today first. Move one by dragging its circle along the line or clicking a stage point (with the keyboard: arrows then Enter), on a phone from the “Stage” list, or from inside its page. “Columns” shows a board where you drag cards.',
          'When it gets serious click “Convert to customer”: create a new customer from the opportunity or link it to an existing one, then “New quote”.',
          'When the quote is turned into a sales order, the opportunity is closed as won automatically. You can also close it yourself with “We won it” or “We lost it” and a reason.',
          'See everything due today and overdue in “Follow-ups”, and edit stage names and order in “Sales stages”.',
        ],
        notes: [
          'The expected value is an estimate for follow-up only and is not part of the accounts.',
          'An opportunity with a quote cannot be deleted and its customer cannot change.',
          'The customer and quotes need the Sales app.',
        ],
        keywords: ['crm', 'opportunity', 'follow-up', 'lead', 'stage'],
      },
      marketing: {
        title: 'Marketing campaigns',
        summary: 'A message to your customers by email or WhatsApp, with a link to stop it.',
        steps: [
          'In “Marketing campaigns” click “New campaign”, choose email or WhatsApp, and the audience from customers or sales opportunities.',
          'Write the message. {{الاسم}} (name) and {{الشركة}} (company) are replaced for each recipient.',
          'For email, try “Send a test to my email” before sending.',
          'Click send now or set a time. You send WhatsApp messages yourself: open each one, then “Sent”.',
          'Add anyone who asks to stop in “Who opted out”; whoever clicks the link is added automatically.',
        ],
        notes: [
          'Email has a daily limit; anything beyond it is sent the next day.',
          'Without a verified domain, email only reaches the owner of the sending account.',
          'Message only those who agreed to receive your messages.',
        ],
        keywords: ['marketing', 'campaign', 'whatsapp'],
      },
      'sales-invoice': {
        title: 'Sales invoice and collection',
        summary: 'From draft to posting, then the receipt.',
        steps: [
          'Add the customer in “Customers”.',
          'In “Sales invoices” click “New invoice” and add the items.',
          'Review the draft then post it. Posting issues the stock and writes the entry.',
          'Record the collection from the invoice itself or from “Receipts”, and allocate it to open invoices.',
          'In Saudi Arabia: if you receive money before there is an invoice, choose its VAT when saving the receipt (or use “Advance payment invoice” on the receipt page), and print that invoice. When the money is used on an invoice it is deducted automatically.',
          '“Sales invoices” opens on the unpaid ones. The mark in the middle is the due date: orange is past it, blue is still before it. The buttons above the table show overdue, paid, drafts or all.',
          'To remind a late customer click “Remind them”, review the message then “Open WhatsApp” or “Copy message”. Trova sends nothing by itself; you press send.',
          'The invoice page shows the “Deal journey” from quote to collection, and the “Next step” required from you.',
          'To print on A4 open the invoice (or quote or credit note) and click print.',
          'If a posted invoice is wrong, click “Correct invoice”: it is cancelled with a credit note, a copy opens to edit and post, and the payments move to the new one.',
        ],
        notes: [
          'A posted invoice cannot be edited. For returns use a credit note, and for mistakes “Correct invoice” (not shown for an invoice made by another screen or in a foreign currency).',
          'What you see of the deal journey and the buttons depends on your permissions.',
          'A foreign currency invoice: choose the “Invoice currency” and review the exchange rate (what one unit is worth in the company currency). Item prices are converted automatically, and its receipt is in its currency.',
          'A foreign currency invoice is not sent to e-invoicing, and no debit note is made on it.',
        ],
        keywords: ['receipt', 'collection', 'customer'],
      },
      'credit-note': {
        title: 'Sales return (credit note)',
        summary: 'Returning all or part of an invoice.',
        steps: [
          'Open the posted invoice and click “Credit note”.',
          'Set the returned quantities and save, then post the note.',
        ],
        notes: [
          'The credit note of a foreign currency invoice is in its currency, at the same exchange rate.',
          'To lower an invoice’s price without returning goods, choose “Price reduction without returning goods” and enter the reduction for each line (not available for a foreign currency invoice).',
        ],
        keywords: ['return', 'refund'],
      },
      'purchase-request': {
        title: 'Purchase request and supplier offers',
        summary: 'From the need to choosing the best offer and issuing the purchase order.',
        steps: [
          'In “Purchase requests” click “New request”, enter items and quantities and save, then “Send for approval”.',
          'Someone with approval permission approves the request or rejects it with a reason.',
          'After approval record each supplier’s offer: the price of each item and the tax code.',
          'Compare the totals and click “Purchase order” next to the chosen offer: a draft purchase order is created, which you confirm in “Purchase orders”.',
        ],
        notes: [
          'Prices are hidden from anyone without permission to view purchase orders.',
          'No one approves their own request, except the company owner.',
        ],
        keywords: ['purchase request', 'quote', 'supplier'],
      },
      'purchase-order': {
        title: 'Purchase order and goods receipt',
        summary: 'From ordering the goods to receiving them, then the supplier invoice.',
        steps: [
          'In “Purchase orders” click “New order”, enter items and prices and save, then “Confirm order”.',
          'When the goods arrive open the order and click “Goods receipt”, adjust the quantities to what arrived, then post the receipt. You can receive in parts.',
          'When the supplier invoice arrives open the order and click “Create invoice”: the received, not yet invoiced quantities appear.',
          'If the rest will not arrive click “Close order”. If a receipt is wrong, open it and click “Reverse receipt” before invoicing it.',
          'Direct purchases without an order are done in “Purchase invoices” as usual.',
        ],
        keywords: ['purchase order', 'receipt', 'grn'],
      },
      'purchase-invoice': {
        title: 'Purchase invoice and paying the supplier',
        summary: 'Receiving stock and recording what you owe the supplier.',
        steps: [
          'Add the supplier in “Suppliers”.',
          'In “Purchase invoices” set “Purchase settings” the first time, then “New invoice” with the supplier’s invoice number.',
          'Post the invoice: stock comes in, the entry is written and the liability appears.',
          'Record the payment in “Supplier payments”.',
          'To return goods open the invoice and click “Return items”, set the quantities and save, then post the return.',
          'A foreign currency invoice: choose the “Invoice currency”, review the exchange rate (what one unit is worth in the company currency), and enter prices in its currency.',
          'To pay it choose its currency on the payment, enter each invoice’s amount in that currency and what actually left the cash box or bank in the company currency; the exchange difference is calculated automatically.',
        ],
        notes: [
          'A foreign currency invoice is not linked to a purchase order, and is written in the base unit.',
          'Bank transfer fees are recorded with a separate expense voucher, not within the supplier payment.',
          'When the supplier lowers the price and no goods go back, create a return, choose “Price reduction without returning goods” and enter the reduction before tax (not available for a foreign currency invoice).',
          'Its return is at the original invoice price.',
        ],
        keywords: ['payment', 'supplier', 'return', 'currency', 'dollar'],
      },
    },
  },
  web: {
    title: 'Website and shop',
    articles: {
      website: {
        title: 'Your company website, its pages and visitor messages',
        summary:
          'Creating and publishing the website, adding policies and following visitor messages.',
        steps: [
          'In “Website” choose the website address in English, then add the name, description, logo, cover, color, services and contact details.',
          'Click “Save”, and turn on “The website is published to visitors” when you are ready, then save again.',
          'Copy the website link or use the QR code to share it.',
          'In “Website pages” add the returns, privacy and shipping policies. Suggested titles are ready; you write the text.',
          'In “Visitor messages” contact the sender, or add the message as a sales opportunity if the Leads app is on, then mark it “Done”.',
        ],
        notes: [
          'Visitors see only the published website and published pages.',
          'Images are resized in your browser before upload.',
        ],
        keywords: ['website', 'policy', 'link', 'contact'],
      },
      'online-shop': {
        title: 'The online shop and its orders',
        summary:
          'Showing items on the website, receiving orders and turning them into sales orders.',
        steps: [
          'Create the company website and publish it first in “Website”.',
          'In “Shop settings” choose the warehouse and payment methods and save with the shop closed, then add delivery or pickup methods, then open the shop and save.',
          'In “Shop products” click “Add items”, then add images and a description and publish the product. Publishing needs a sale price and a tax code on the item.',
          'In “Shop orders” open the new order and contact the customer, then click “Accept order” and choose the customer record or create a new one. A sales order is created at the order’s prices.',
          'Create the invoice from the order page, then click “Mark as shipped” or “Ready for pickup”, then “Mark as delivered”.',
        ],
        notes: [
          'Payment on delivery or by bank transfer only. Online card payment is not available yet.',
          'A visitor’s order moves no stock or accounts until you accept it and post its invoice.',
          'An order with an invoice cannot be cancelled. Issue a credit note from Sales.',
        ],
        keywords: ['shop', 'order', 'delivery', 'store'],
      },
    },
  },
  inventory: {
    title: 'Inventory',
    articles: {
      items: {
        title: 'Items, warehouses and opening stock',
        summary: 'Defining items and entering starting quantities.',
        steps: [
          'Add warehouses in “Warehouses”.',
          'In “Items” click “New item”. If you will sell it at the cashier, set the sale price and sales tax, and choose “Including tax” if the price is what the customer pays, or “Before tax”.',
          'In “Stock adjustments” create an opening stock document with the quantity and unit cost, then post it.',
          'To correct a posted adjustment entered by mistake: open it, click “Reverse adjustment”, then enter the date and the reason.',
          'Follow balances in “Stock balances and reports”, and move quantities in “Warehouse transfers”.',
          'To print labels: in “Barcode labels” scan or search for the item, set the copies and label size, then print. In the print dialog choose 100% scale with no margins.',
        ],
        keywords: ['item', 'barcode', 'adjustment', 'transfer'],
      },
      'stock-count': {
        title: 'Physical count',
        summary: 'Comparing what is there with the books and adjusting the difference.',
        steps: [
          'In “Physical count” click “New count” and choose the warehouse.',
          'Enter the counted quantity on every line (zero for what you did not find) and click “Save count”.',
          'Click “Finish count”. If there are differences, a draft adjustment is created with them.',
          'Review the adjustment then post it.',
        ],
        keywords: ['count', 'differences', 'stocktake'],
      },
    },
  },
  people: {
    title: 'Employees and payroll',
    articles: {
      employees: {
        title: 'Employee files and leave',
        summary: 'Adding an employee, recording leave and ending employment.',
        steps: [
          'In “Employees” click “New employee”, enter the name and employee number, choose the branch and hire date, then “Save”.',
          'Annual leave balance: leave “Leave days per year” empty to calculate the legal entitlement by length of service, or enter a fixed number.',
          'For someone who worked before you used the system, enter “Previous leave balance” and set “Balance as of”. Without the date the balance is calculated from the hire date.',
          'To record leave open the employee and click the record leave button, then choose the type and period. Adjust “Days counted” if the period includes holidays.',
          'See who is on leave during a month in “Leave”.',
          'When someone leaves, open the employee and click “End employment”, and set the last working day and reason. The final settlement is issued from Payroll.',
        ],
        notes: [
          'Only annual leave is deducted from the balance.',
          'Delete only someone added by mistake. Anyone with payslips or advances has their employment ended and is not deleted.',
        ],
        keywords: ['employee', 'leave', 'balance', 'resignation', 'termination'],
      },
      payroll: {
        title: 'Payroll from setup to payment',
        summary:
          'Setting salaries and advances, then creating, posting and paying the monthly run.',
        steps: [
          'The first time: open “Payroll accounts”, review the accounts with your accountant, then “Save”.',
          'In “Wages and advances” open the employee: click “Set salary”, then “Edit” next to “Social insurance and payment” to choose the insurance scheme, payment method and IBAN.',
          'For an advance click “New advance”, set the amount, monthly installment, first deduction month and account, then “Pay out the advance”.',
          "In “Payroll runs” choose the month and click “Create this month's run”. Each branch has its own run.",
          'Review the run, and click an employee’s name to enter absence, overtime, bonus or penalties, then “Save and recalculate”.',
          'If a salary, leave or advance changes after the run is created, click “Recalculate”, then post.',
          'After posting click the pay salaries button, and choose the account, date and employees. You make the transfer itself from the bank or cash box.',
          'Click “Print payslips” for a page per employee, and “Excel file for transfer” for the transfer data.',
          'To correct after posting: “Reverse payment” for each payment, then “Reverse run”, then create the run again.',
          'After ending an employee’s service, open them in “Wages and advances” and click “Create final settlement”, then review, post and pay it like a run.',
        ],
        notes: [
          'The figures follow the rates recorded in the software. Ask an accountant to review the first run.',
          'The Excel file is a general layout, not an approved bank file nor a WPS or Mudad file.',
          'The software does not yet produce the official social insurance and tax forms.',
        ],
        keywords: [
          'salary',
          'wages',
          'advance',
          'payslip',
          'insurance',
          'settlement',
          'end of service',
        ],
      },
    },
  },
  projects: {
    title: 'Projects',
    articles: {
      projects: {
        title: 'Projects from creation to profit',
        summary: 'Tasks and hours, and how revenue and cost reach a project.',
        steps: [
          'In “Projects” click “New project”, or open a confirmed sales order and click “Create project” to take its customer and value. Every project has a cost center with the same code.',
          'In “Tasks” add a task with its assignee and due date, and move it between “To do”, “Doing”, “In review” and “Done” by dragging or from the status inside it. The assignee is notified when assigned and on the morning of the due date.',
          'Log hours from the “Time” tab or from “Working hours”, written like 1.5 or 1:30.',
          'Revenue: choose the project on the quote, sales order or sales invoice. It counts when the invoice is posted, and a credit note reduces it.',
          'Purchases and materials: choose the project on the purchase invoice or order. To issue materials from stock, create in “Stock adjustments” an adjustment with a negative quantity, and choose the project and an expense account.',
          'A cash expense (travel or petty cash): in “Journal entries” click “New entry”, debit the expense account and choose the project’s cost center on its line, credit the cash box, then post the entry.',
          'Payroll: set the “Cost center” in the employee file so their pay is charged to the project when the payroll run is posted.',
          'Follow revenue, cost, profit, budget and milestones in “Overview”, and what was issued on the project in “Documents”.',
          'When the work is over set the project status to “Finished”. No tasks or hours are added to a finished or cancelled project until it is in progress again.',
        ],
        notes: [
          'Revenue, cost and profit come from posted entries only. Drafts do not count.',
          'A purchase invoice of stock items goes into inventory first, and becomes a project cost when issued to it.',
          'The cost of hours is an estimate (hours × hourly cost): it is not recorded in the books and not included in profit.',
          'Amounts are shown only to those with permission to view the project’s value, cost and profit.',
          'A project with documents, entries or hours cannot be deleted. Cancel it instead.',
        ],
        keywords: [
          'project',
          'task',
          'hours',
          'profitability',
          'cost',
          'cost center',
          'cash expense',
          'payroll',
          'material issue',
        ],
      },
    },
  },
  other: {
    title: 'Point of sale and assets',
    articles: {
      pos: {
        title: 'Running the cashier',
        summary: 'Registering the device, opening a shift and selling even without internet.',
        steps: [
          'Prepare a warehouse, a cash account, a cash customer with no credit limit, and items with a sale price and tax code.',
          'Open “Cashier” on the device and register it with a code, a name and a PIN.',
          'Open the shift with the cash box balance, then search by name or barcode, or scan the serial number, and collect the amount.',
          'To accept mada or transfers, add the method and its account in “POS administration”, then choose it when paying. An invoice can be split between one method and cash.',
          'A tracked item asks for the batch or serial number when added to the cart.',
          'Without internet, sales are saved on the device and sent when the connection returns.',
          'For a return click “Return” and choose the sale and quantities. Choose whether to refund in cash or by the payment method. It works without internet.',
          'In “Receipts” reprint a receipt, and choose 80 or 58 mm paper or automatic printing.',
          'Close the shift after counting the cash. A cash difference is recorded with an entry on the account you choose in “POS administration”.',
          'Rejected sales appear in “POS administration”.',
          'If the server rejects an operation and selling stops, the manager clicks “Deactivate the device and register it again”, then records the saved operations by hand.',
        ],
        notes: [
          'Registering the device and opening and closing a shift need an internet connection, as does sending all sales before closing.',
          'Selling offline stops when the reserved invoice numbers run out, until the connection returns.',
          'The cashier only records the payment method: run the transaction on the payment terminal first.',
          'Batch and serial quantities update when the screen opens or from the “Refresh list” button, and expired stock is not sold.',
        ],
        keywords: [
          'shift',
          'pin',
          'simplified invoice',
          'return',
          'print',
          'receipt',
          'mada',
          'card',
          'batch',
          'serial',
        ],
      },
      restaurant: {
        title: 'Restaurant: tables, kitchen and payment',
        summary:
          'Setting up the menu and tables, taking orders, the kitchen display and paying at the cashier.',
        steps: [
          'In “Tables and stations” add areas with their tables, and kitchen stations such as the kitchen and the bar.',
          'In “Food menu” add sections then items for sale, and set each item’s station and option groups.',
          'In “Tables and orders” click a free table or “Takeaway” or “Delivery”, then add items and click “Send to kitchen”.',
          'On the “Kitchen display” tap an item to mark it preparing then ready, or “All ready” for the whole ticket.',
          'To pay click “Pay at the cashier” on the order, or “Orders” at the cashier. Some items can be paid and the rest left for another payment.',
          'The order closes by itself when all its items are paid.',
        ],
        notes: [
          'The check is not an invoice. The invoice is what the cashier prints after payment.',
          'Cancelling an item that reached the kitchen needs a permission and a reason.',
          'Items tracked by batch or serial number do not go on the food menu.',
          'Taking orders and showing them at the cashier need an internet connection.',
        ],
        keywords: ['restaurant', 'table', 'kitchen', 'menu', 'takeaway', 'delivery'],
      },
      'manufacturing-recipes': {
        title: 'Recipes and deducting components on sale',
        summary:
          'A recipe for a product you make, or for a dish whose components leave stock when it is sold.',
        steps: [
          'Add materials and products in “Items”. A stocked product is made by a production order; a non-stock one (a dish or drink) has its components deducted on sale.',
          'In “Recipes” click “New recipe”, choose the item and the quantity the recipe produces.',
          'Add the components with their quantities, units and scrap rate, then save to see the estimated cost and profit margin.',
          'For a stocked product you can add manufacturing labor and expenses per batch.',
        ],
        notes: [
          'A credit note does not return a dish’s components to stock.',
          'An item used in an active recipe cannot be deactivated.',
        ],
        keywords: ['manufacturing', 'recipe', 'components', 'restaurant', 'scrap', 'cost'],
      },
      'manufacturing-orders': {
        title: 'Production orders',
        summary:
          'Planning production, issuing materials and receiving the finished product at its cost.',
        steps: [
          'In “Manufacturing settings” save the accounts, or click “Create the suggested accounts”.',
          'In “Production orders” click “New production order” and choose the product, quantity and warehouse.',
          'Review “Material requirements” to see shortages before starting.',
          'Click “Start production” to issue the materials, then “Finish production” with what was consumed and produced. You can produce and finish in one step.',
          'To correct a finished order click “Reverse”, as long as the whole product is still in the warehouse.',
        ],
        notes: ['Cancelling an order that has started returns its materials to stock.'],
        keywords: ['manufacturing', 'production', 'materials', 'batch', 'scrap'],
      },
      'maintenance-orders': {
        title: 'Reporting breakdowns and carrying out maintenance orders',
        summary: 'From the report to finishing the work, with equipment downtime and spare parts.',
        steps: [
          'In “Maintenance orders” click “Report a breakdown”, choose the equipment and describe the breakdown. Tick “Equipment is down” and the time it stopped, if it did.',
          'The person responsible is notified, opens the order and clicks “Start work”.',
          'To issue parts from stock click “Issue spare parts” inside the order, and choose the warehouse, items and quantities. To put them back click “Return”.',
          'If the equipment is working again before the order is finished, click “Equipment is back in operation”.',
          'Click “Finish” and record the work done and any external party.',
        ],
        notes: [
          'Issuing spare parts needs the Inventory and Accounting apps, and an account set in “Maintenance account”.',
          'Labor and external costs are for tracking only and are not posted to the accounts.',
          'An order with issued parts cannot be cancelled before they are returned, and a cancelled one is not reopened.',
        ],
        keywords: ['maintenance', 'breakdown', 'report', 'spare parts', 'downtime'],
      },
      'maintenance-equipment': {
        title: 'Equipment and preventive maintenance plans',
        summary: 'The company equipment register and its recurring maintenance dates.',
        steps: [
          'In “Equipment” click “New equipment”, and set its name, branch and the person responsible.',
          'On the equipment page or in “Preventive maintenance” click “New plan”, and set the interval and first due date.',
          'The maintenance order is created automatically when due, or as many days before as you set. You can also click “Create order now”.',
          'The equipment page shows the number of breakdowns, downtime hours, costs and order history.',
        ],
        notes: [
          'A plan has no more than one open order at a time.',
          'Equipment with orders cannot be deleted; it can be taken out of service.',
        ],
        keywords: ['equipment', 'plan', 'preventive maintenance'],
      },
      'fixed-assets': {
        title: 'Fixed assets and depreciation',
        summary:
          'Registering an asset, monthly depreciation manual or automatic, and reversing it.',
        steps: [
          'Create a category in “Asset categories” with its accounts and depreciation method.',
          'Register the asset in “Fixed asset register”, or import your current assets from Excel on the same screen.',
          'In “Depreciation” turn on automatic running so each month is posted after it ends, or run the months yourself in order.',
          'To correct depreciation click “Reverse” next to it, starting with the latest month, then run the month again.',
          'To bring back an asset disposed of by mistake, open it from the register and click “Reverse disposal”.',
        ],
        notes: [
          'A reversal is posted on the original entry’s date, so it does not work after the period is closed.',
          'A month you reversed is only run again automatically together with the following month’s depreciation.',
          'Changing the life or depreciation method on a category affects new assets only.',
        ],
        keywords: ['depreciation', 'disposal', 'automatic', 'reverse'],
      },
    },
  },
};
