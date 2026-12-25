import type { Locale } from './texts.js';

export interface MailContent {
  locale: Locale;
  /** WEB_ORIGIN: the web app serves the logo (mail clients do not show SVG). */
  origin: string;
  heading: string;
  body?: string | undefined;
  /** A link built by our own code. Anything that is not http(s) gets no button. */
  button?: { label: string; url: string } | undefined;
  closing: string;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

const INK = '#1d1a45';
const MUTED = '#55557a';
const PAGE = '#eceef6';
const FONT = "'IBM Plex Sans Arabic','Segoe UI',Tahoma,Arial,sans-serif";
const HEAD_FONT = `Alexandria,${FONT}`;

/**
 * The HTML of Trova's own mail (never of a company's campaigns). Tables and inline
 * styles only, so it holds up in mail clients. Every value passed in is escaped.
 */
export function mailHtml(c: MailContent): string {
  const ar = c.locale === 'ar';
  const dir = ar ? 'rtl' : 'ltr';
  const side = ar ? 'right' : 'left';
  const heading = escapeHtml(c.heading);
  const body = c.body ? escapeHtml(c.body).replace(/\r?\n/g, '<br>') : '';
  const footer = ar
    ? 'Trova، نظام إدارة الشركات في السعودية ومصر'
    : 'Trova, business management for Saudi Arabia and Egypt';
  const fallback = ar
    ? 'إن لم يعمل الزر، فانسخ هذا الرابط وافتحه في المتصفح:'
    : 'If the button does not work, copy this link into your browser:';

  let action = '';
  if (c.button && /^https?:\/\//i.test(c.button.url)) {
    const url = escapeHtml(c.button.url);
    action = `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0">
<tr><td align="center" bgcolor="${INK}" style="background-color:${INK};border-radius:999px;mso-padding-alt:14px 28px">
<a href="${url}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:17px;line-height:24px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:999px">${escapeHtml(c.button.label)}</a>
</td></tr>
</table>
<p style="margin:24px 0 0;font-size:13px;line-height:1.7;color:${MUTED}">${fallback}<br>
<a href="${url}" target="_blank" dir="ltr" style="color:#1d5fae;word-break:break-all">${url}</a></p>`;
  }

  return `<!doctype html>
<html lang="${c.locale}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${heading}</title>
<style>@media (max-width:480px){.t-outer{padding:20px 12px!important}.t-pad{padding-left:24px!important;padding-right:24px!important}}</style>
</head>
<body style="margin:0;padding:0;background-color:${PAGE}">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${body || heading}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}" bgcolor="${PAGE}" style="background-color:${PAGE}">
<tr><td class="t-outer" align="center" style="padding:40px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;font-family:${FONT};text-align:${side}">
<tr><td class="t-pad" bgcolor="${INK}" style="background-color:${INK};border-radius:24px 24px 0 0;padding:24px 40px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="34" style="width:34px;line-height:0"><img src="${escapeHtml(c.origin)}/email/logo.png" width="34" height="34" alt="${ar ? 'شعار' : 'Logo'}" style="display:block;border:0;width:34px;height:34px;font-size:9px;line-height:11px;color:#ffffff"></td>
<td dir="ltr" style="padding-${side}:12px;font-family:${HEAD_FONT};font-size:22px;line-height:34px;font-weight:700;color:#ffffff">Trova</td>
</tr></table>
</td></tr>
<tr><td class="t-pad" bgcolor="#ffffff" align="${side}" style="background-color:#ffffff;border-radius:0 0 24px 24px;padding:40px;color:${INK};font-size:17px;line-height:1.8;text-align:${side}">
<h1 style="margin:0;font-family:${HEAD_FONT};font-size:28px;line-height:1.4;font-weight:600;color:${INK};overflow-wrap:anywhere">${heading}</h1>${
    body
      ? `
<p style="margin:16px 0 0;color:${INK};overflow-wrap:anywhere">${body}</p>`
      : ''
  }${action}
<p style="margin:32px 0 0;padding-top:20px;border-top:1px solid #dcdfec;font-size:15px;color:${MUTED}">${escapeHtml(c.closing)}</p>
</td></tr>
<tr><td align="center" style="padding:24px 16px 0;font-size:14px;color:${MUTED};text-align:center">${footer}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
}
