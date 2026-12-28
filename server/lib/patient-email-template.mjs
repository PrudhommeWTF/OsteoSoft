// Mise en page des e-mails envoyés aux patients : une lettre à en-tête du cabinet.
// Tableaux et styles en ligne pour Outlook ; aucune ressource distante (ni police ni image),
// pour qu'ouvrir le message n'appelle aucun tiers.

const NBSP = ' ';
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

/** @param {unknown} value */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** @param {unknown} value */
const clean = (value) => String(value ?? '').trim();

/**
 * @param {{
 *   subject: string, body: string, date?: Date,
 *   office?: { name?: string|null, addressLine1?: string|null, addressLine2?: string|null, postalCode?: string|null, city?: string|null, phone?: string|null, email?: string|null } | null,
 *   practitioner?: { name?: string|null, title?: string|null } | null,
 *   attachments?: { fileName: string, mimeType?: string }[]
 * }} mail
 */
export function renderPatientEmailHtml(mail) {
  const office = mail.office ?? {};
  const name = clean(mail.practitioner?.name);
  const title = clean(mail.practitioner?.title);
  const officeName = clean(office.name) || name;
  const city = clean(office.city);
  const day = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' })
    .format(mail.date ?? new Date()).replaceAll(' ', NBSP);
  const dateLine = city ? `${city}, le${NBSP}${day}` : `Le${NBSP}${day}`;
  const byline = [name, title.replaceAll(' ', NBSP)].filter(Boolean).join(', ');
  const attachments = mail.attachments ?? [];

  const paragraphs = String(mail.body ?? '').replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p class="t1" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#1b2733;">${esc(p).replaceAll('\n', '<br>')}</p>`)
    .join('\n');

  // Feuille dessinée en cellules de tableau : ni image ni positionnement, Outlook n'affiche ni l'un ni l'autre.
  const bar = (/** @type {string} */ cls, /** @type {string} */ color, /** @type {number} */ width, /** @type {number} */ height) =>
    `<tr><td style="padding:0 0 3px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${width}"><tr><td class="${cls}" height="${height}" bgcolor="${color}" style="height:${height}px;font-size:0;line-height:0;background:${color};">&nbsp;</td></tr></table></td></tr>`;
  const sheet = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="28" class="sheet" bgcolor="#ffffff" style="width:28px;background:#ffffff;border:1px solid #d5dbe2;border-radius:3px;"><tr><td height="34" valign="top" style="height:34px;padding:6px 5px 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="16">${bar('accent', '#3a68a8', 10, 3)}${bar('rule', '#dbe2ea', 16, 2)}${bar('rule', '#dbe2ea', 16, 2)}${bar('rule', '#dbe2ea', 10, 2)}</table></td></tr></table>`;
  const attachmentRows = attachments.map((a) => `<tr>
<td width="28" valign="middle" style="padding:0 12px 12px 0;">${sheet}</td>
<td valign="middle" style="padding:0 0 12px;">
<div class="t1" translate="no" style="font-size:15px;font-weight:500;line-height:1.4;color:#1b2733;word-break:break-word;">${esc(a.fileName)}</div>
${a.mimeType === 'application/pdf' ? '<div class="t2" style="font-size:13px;line-height:1.4;color:#5c6979;">PDF</div>' : ''}
</td>
</tr>`).join('\n');
  const attachmentBlock = attachments.length === 0 ? '' : `<tr><td style="padding:8px 0 12px;">
<div class="t2" style="font-size:13px;line-height:1.4;color:#5c6979;padding-bottom:12px;">${attachments.length > 1 ? 'En pièces jointes' : 'En pièce jointe'} de cet e-mail</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
${attachmentRows}
</table>
</td></tr>`;

  const signature = name ? `<tr><td style="padding:0 0 24px;">
<div class="t1" style="font-size:16px;line-height:1.6;color:#1b2733;">Cordialement,</div>
<div class="t1" style="font-size:16px;font-weight:500;line-height:1.5;color:#1b2733;padding-top:4px;">${esc(name)}</div>
${title ? `<div class="t2" style="font-size:14px;line-height:1.4;color:#5c6979;padding-top:4px;">${esc(title.replaceAll(' ', NBSP))}</div>` : ''}
</td></tr>` : '';

  const address = [clean(office.addressLine1), clean(office.addressLine2), [clean(office.postalCode), city].filter(Boolean).join(NBSP)]
    .filter(Boolean).join(', ');
  const phone = clean(office.phone);
  const phoneDigits = phone.replace(/[^\d+]/g, '');
  const email = clean(office.email);
  const contact = [
    address && `<div class="t2" style="font-size:14px;line-height:24px;color:#5c6979;">${esc(address)}</div>`,
    phoneDigits && `<a class="t2 tap" href="tel:${esc(phoneDigits)}" style="display:block;font-size:14px;line-height:24px;color:#5c6979;text-decoration:underline;">${esc(phone.replaceAll(' ', NBSP))}</a>`,
    /^[^\s@<>"']+@[^\s@<>"']+$/.test(email) && `<a class="t2 tap" href="mailto:${esc(email)}" style="display:block;font-size:14px;line-height:24px;color:#5c6979;text-decoration:underline;word-break:break-word;">${esc(email)}</a>`
  ].filter(Boolean).join('\n');
  const footer = contact ? `<tr><td class="hl" style="border-top:1px solid #e8eaec;padding:16px 0 0;">
${contact}
</td></tr>` : '';

  const preheader = esc(String(mail.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 140));

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(mail.subject)}</title>
<style>
:root{color-scheme:light dark}
@media (max-width:600px){
.outer{padding:16px 12px!important}
.page{padding:32px 24px!important}
.stack{display:block!important;width:100%!important;text-align:left!important;padding-left:0!important}
.small{font-size:13px!important}
.tap{line-height:44px!important}
}
@media (prefers-color-scheme:dark){
.bg{background:#0f141a!important}
.page{background:#171d25!important;border-color:#252f3b!important}
.t1{color:#e6ecf3!important}
.t2{color:#9aa7b6!important}
.hl{border-color:#252f3b!important}
.sheet{background:#252f3b!important;border-color:#3a4757!important}
.rule{background:#3a4757!important}
.accent{background:#6f9ad6!important}
}
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:#f5f7fa;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="bg" bgcolor="#f5f7fa" style="background:#f5f7fa;font-family:${FONT};">
<tr><td class="outer" align="center" style="padding:40px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:600px;">
<tr><td class="page" bgcolor="#ffffff" style="background:#ffffff;border:1px solid #e8eaec;border-radius:4px;padding:48px 40px;font-family:${FONT};">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
<tr><td style="padding:0 0 24px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>
<td class="stack" valign="top">
<div class="t1" style="font-size:18px;font-weight:500;line-height:1.4;color:#1b2733;">${esc(officeName)}</div>
${byline && byline !== officeName ? `<div class="t2" style="font-size:14px;line-height:1.4;color:#5c6979;padding-top:4px;">${esc(byline)}</div>` : ''}
</td>
<td class="stack t2" valign="top" align="right" style="font-size:14px;line-height:1.4;color:#5c6979;white-space:nowrap;padding:4px 0 0 24px;">${esc(dateLine)}</td>
</tr></table>
</td></tr>
<tr><td class="hl" style="border-top:1px solid #e8eaec;padding:24px 0 0;">
<h1 class="t1" style="margin:0 0 24px;font-size:20px;font-weight:500;line-height:1.4;color:#1b2733;">${esc(mail.subject)}</h1>
${paragraphs}
</td></tr>
${attachmentBlock}
${signature}
${footer}
</table>
</td></tr>
<tr><td style="padding:24px 40px 0;font-family:${FONT};">
<p class="t2 small" style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#5c6979;">Ce message et ses pièces jointes sont destinés à la personne à qui ils sont adressés. Si vous l'avez reçu par erreur, merci de le supprimer et de prévenir le cabinet.</p>
<p class="t2 small" style="margin:0;font-size:12px;line-height:1.6;color:#5c6979;">Envoyé avec <span translate="no">OsteoSoft</span></p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
