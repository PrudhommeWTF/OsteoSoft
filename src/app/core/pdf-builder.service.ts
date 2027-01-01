import { Injectable } from '@angular/core';
import { jsPDF } from 'jspdf';

import type { DrawnFigure } from '../features/body-chart/body-chart';
import { INKS, PEN_WIDTH, strokePath } from '../features/body-chart/strokes';
import { BillingInvoiceDetail, InvoiceIssuer, MyUserProfile, Office, PatientDetail } from './api.types';

export const PDF_MARGIN = 14;

export const PAYMENT_PENDING_LABEL = 'Paiement en attente';

export interface ConsultationInvoiceFormData {
  quantity: string | number | null;
  amountHt: string | number | null;
  tvaRate: string | number | null;
  serviceLabel: string | null;
  paymentMethod: string | null;
  socialSecurityNumber: string | null;
  insurance: string | null;
  lastName: string | null;
  firstName: string | null;
  address1: string | null;
  address2: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
  birthDate: string | null;
  /** Règlements à lister ; absents, `paymentMethod` vaut pour la totalité. */
  payments?: { method: string; amount: number; paidAt?: string }[];
  additionalMentions?: string;
  /** Avoir repris d'un autre logiciel : montant négatif, sans règlement. */
  isCreditNote?: boolean;
  /** false : cadre laissé vide, à signer à la main. */
  includeSignature?: boolean;
}

type Rgb = [number, number, number];

/** Rapport de contraste WCAG entre deux couleurs, de 1 à 21. */
function contrastRatio(a: Rgb, b: Rgb): number {
  const luminance = (color: Rgb): number => {
    const [r, g, bl] = color.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Couleurs de la facture. « gris » : noir et gris ; sans couleur valable : bleu d'OsteoSoft.
 * Le fond est la couleur choisie ; son texte est noir ou blanc, le plus lisible des deux ; le nom du cabinet et les totaux sont foncés jusqu'à un contraste de 4,5 sur
 * la pastille du total, qui en est une teinte très claire.
 */
export function invoiceColors(color: string | null | undefined): { fill: Rgb; onFill: Rgb; heading: Rgb; pill: Rgb } {
  const black: Rgb = [0, 0, 0];
  const white: Rgb = [255, 255, 255];
  if (color === 'gris') {
    return { fill: [220, 220, 220], onFill: black, heading: black, pill: [238, 238, 238] };
  }
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(color ?? '').trim());
  const fill = (hex?.slice(1) ?? ['3a', '68', 'a8']).map((part) => parseInt(part, 16)) as Rgb;
  const pill = fill.map((channel) => Math.round(255 - (255 - channel) * 0.14)) as Rgb;
  let heading = fill;
  while (contrastRatio(heading, pill) < 4.5) {
    heading = heading.map((channel) => Math.floor(channel * 0.95)) as Rgb;
  }
  return { fill, onFill: contrastRatio(fill, black) >= contrastRatio(fill, white) ? black : white, heading, pill };
}

/** Contenu d'un compte rendu de consultation ; les textes sont déjà en clair (sans HTML). */
export interface ConsultationReportData {
  patientName: string;
  startedAt: string;
  practitioner: string | null;
  title: string | null;
  profile: string | null;
  heightCm: string | number | null;
  weightKg: string | number | null;
  evaBefore: number | null;
  evaAfter: number | null;
  /** Travail et sport : lus sur la fiche du patient, pas gardés avec la séance. */
  occupationOrSchool: string | null;
  hobbies: string | null;
  reasons: { label: string; value?: string | null; important?: boolean }[];
  motifMain: string;
  tests: string;
  dysfunction: string;
  schema: string;
  /** Silhouettes du schéma corporel qui portent un tracé à main levée. */
  schemaFigures?: DrawnFigure[];
  treatments: string;
  remarks: string;
}

@Injectable({ providedIn: 'root' })
export class PdfBuilderService {

  normalizeMultilineText(value: string): string {
    return String(value ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/[\t\f\v ]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  formatShortDate(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return value;
    }
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(date);
  }

  buildLegalFooterText(
    profile: MyUserProfile | null,
    office: Office | null,
    includeVatMention = false
  ): string {
    const appendLegalCode = (parts: string[], label: string, rawValue: unknown): void => {
      const value = String(rawValue ?? '').trim();
      if (!value) {
        return;
      }
      parts.push(`${label}: ${value}`);
    };

    const practitionerParts: string[] = [];
    appendLegalCode(practitionerParts, 'SIRET', profile?.siret);
    appendLegalCode(practitionerParts, 'RPPS', profile?.rppsCode);
    appendLegalCode(practitionerParts, 'APE', profile?.apeNafCode);
    appendLegalCode(practitionerParts, 'ADELI', profile?.adeliCode);

    const sections = [
      `Praticien - ${practitionerParts.length ? practitionerParts.join(' | ') : 'Aucun code renseigne'}`
    ];

    if (includeVatMention && !office?.hideVatMention) {
      sections.push('TVA non applicable, art. 261-4-1 du CGI');
    }

    return sections.join(' || ');
  }

  /**
   * Renders the unified document header: logo (when available) on the left, office
   * name / practitioner / address block to the right, then a horizontal separator.
   *
   * @returns The Y position immediately after the header separator, ready for body content.
   */
  writeUnifiedHeader(
    pdf: jsPDF,
    options: {
      office: Office | null;
      profile: MyUserProfile | null;
      officeFallbackName?: string | null;
      margin?: number;
    }
  ): number {
    const margin = options.margin ?? PDF_MARGIN;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const { office, profile } = options;

    const officeName = String(office?.name ?? options.officeFallbackName ?? '').trim() || 'Cabinet';
    const officeHeading = officeName.toLowerCase().startsWith('cabinet')
      ? officeName
      : `Cabinet de ${officeName}`;
    const writerName = profile
      ? `${String(profile.lastName ?? '').trim().toUpperCase()} ${String(profile.firstName ?? '').trim()}`.trim()
      : '';
    const writerNameSuffix = String(profile?.nameSuffixText ?? '').trim();
    const writerLine = [writerName, writerNameSuffix].filter(Boolean).join(' ');
    const officePhone = String(office?.phoneMobile ?? '').trim() || String(office?.phoneLandline ?? '').trim();
    const officeFax = String(office?.phoneFax ?? '').trim();
    const officeEmail = String(office?.email ?? '').trim();
    const officeWebsite = String(office?.website ?? '').trim().replace(/^https?:\/\//i, '');
    const addressParts = [
      String(office?.addressLine1 ?? '').trim(),
      `${String(office?.postalCode ?? '').trim()} ${String(office?.city ?? '').trim()}`.trim()
    ].filter(Boolean);
    const addressLine = addressParts.join(' ');

    const hasLogo = !!(office?.logoData && office.logoData.startsWith('data:image/'));
    const startY = margin;

    if (hasLogo) {
      const logoData = office!.logoData!;
      const format = logoData.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      try {
        pdf.addImage(logoData, format, margin, startY, 18, 18);
      } catch {
        // Continue without logo if image fails to load
      }
    }

    const textX = margin + (hasLogo ? 20 : 2);
    let lineY = startY + 5;

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12);
    pdf.text(officeHeading, textX, lineY);
    lineY += 6;

    if (writerLine) {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10.5);
      pdf.text(writerLine, textX, lineY);
      lineY += 5;
    }

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9.5);

    const infoLines = [
      addressLine,
      officePhone ? `Port. : ${officePhone}` : '',
      officeFax ? `Fax : ${officeFax}` : '',
      officeEmail,
      officeWebsite
    ].filter(Boolean);

    for (const line of infoLines) {
      pdf.text(line, textX, lineY);
      lineY += 4.5;
    }

    // Ensure content stays below the logo when present
    let y = Math.max(lineY + 2, hasLogo ? startY + 21 : lineY + 2);

    pdf.setDrawColor(210, 219, 230);
    pdf.line(margin, y, pageWidth - margin, y);
    y += 7;

    return y;
  }

  /**
   * Renders the legal footer (SIRET, RPPS, ADELI, APE, optional VAT mention) at the
   * bottom of the current page with a separator line above.
   */
  writeUnifiedFooter(
    pdf: jsPDF,
    options: {
      margin: number;
      pageWidth: number;
      pageHeight: number;
      profile: MyUserProfile | null;
      office: Office | null;
      includeVatMention?: boolean;
      centered?: boolean;
    }
  ): void {
    const { margin, pageWidth, pageHeight, profile, office, includeVatMention = false, centered = false } = options;
    const contentWidth = pageWidth - (margin * 2);
    const footerText = this.buildLegalFooterText(profile, office, includeVatMention);
    const footerLines = pdf.splitTextToSize(footerText, contentWidth) as string[];
    const lineHeight = 3.6;
    const footerY = pageHeight - 8 - ((footerLines.length - 1) * lineHeight);

    pdf.setDrawColor(214, 220, 229);
    pdf.line(margin, footerY - 4, pageWidth - margin, footerY - 4);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    if (centered) {
      pdf.text(footerLines, pageWidth / 2, footerY, { align: 'center' });
    } else {
      pdf.text(footerLines, margin, footerY);
    }
  }

  /**
   * Compte rendu de consultation : en-tête du cabinet, bandeau « Consultation du … : patient »,
   * puis une rubrique par partie renseignée (titre en gras souligné d'un filet). Les rubriques
   * vides sont omises ; le pied de page légal est répété sur chaque page.
   */
  buildConsultationReportPdf(
    data: ConsultationReportData,
    office: Office | null,
    profile: MyUserProfile | null,
    officeFallbackName?: string | null
  ): jsPDF {
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    const margin = PDF_MARGIN;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - margin * 2;
    const bottomLimit = pageHeight - 20; // réserve du pied de page
    const lineHeight = 4.8;

    let y = this.writeUnifiedHeader(pdf, { office, profile, officeFallbackName });

    const ensureSpace = (height: number): void => {
      if (y + height > bottomLimit) {
        pdf.addPage();
        y = margin + 4;
      }
    };

    // Ligne par ligne : une rubrique plus longue que la page se poursuit sur la suivante.
    const writeBody = (text: string): void => {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(10);
      pdf.setTextColor(20, 20, 20);
      for (const line of pdf.splitTextToSize(text, contentWidth - 2) as string[]) {
        ensureSpace(lineHeight);
        pdf.text(line, margin + 1, y);
        y += lineHeight;
      }
    };

    // Silhouettes côte à côte, à la ligne quand la largeur manque.
    const writeFigures = (figures: DrawnFigure[]): void => {
      const rows: { drawn: DrawnFigure; w: number; h: number }[][] = [];
      let used = Infinity;
      for (const drawn of figures) {
        const [, , width, height] = drawn.figure.viewBox.split(' ').map(Number);
        const h = drawn.figure.isBody ? 95 : 45;
        const w = (h * width) / height;
        if (used + w > contentWidth) {
          rows.push([]);
          used = 0;
        }
        rows[rows.length - 1].push({ drawn, w, h });
        used += w + 5;
      }
      for (const row of rows) {
        const height = Math.max(...row.map((cell) => cell.h));
        ensureSpace(height + 8);
        let x = margin;
        for (const { drawn, w, h } of row) {
          this.drawBodyFigure(pdf, drawn, x, y, h);
          pdf.setFont('helvetica', 'normal').setFontSize(8).setTextColor(90, 90, 90);
          pdf.text(drawn.caption, x + w / 2, y + h + 4, { align: 'center' });
          x += w + 5;
        }
        y += height + 8;
      }
    };

    const writeSection = (title: string, content: string, figures: DrawnFigure[] = []): void => {
      const text = this.normalizeMultilineText(content);
      if (!text) {
        return;
      }
      ensureSpace(12 + lineHeight); // le titre ne reste jamais seul en bas de page
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10);
      pdf.setTextColor(20, 20, 20);
      pdf.text(`${title} :`, margin + 1, y);
      y += 2;
      pdf.setDrawColor(150, 150, 150);
      pdf.setLineWidth(0.2);
      pdf.line(margin, y, pageWidth - margin, y);
      y += 6.5;
      writeBody(text);
      if (figures.length) writeFigures(figures);
      y += 5;
    };

    // Bandeau
    y += 6;
    const bannerLines = pdf.setFont('helvetica', 'normal').setFontSize(13).splitTextToSize(
      `Consultation du ${this.formatShortDate(data.startedAt)} : ${this.normalizeMultilineText(data.patientName)}`,
      contentWidth - 8
    ) as string[];
    const bannerHeight = 4 + bannerLines.length * 6;
    pdf.setFillColor(238, 238, 238);
    pdf.rect(margin, y, contentWidth, bannerHeight, 'F');
    pdf.setTextColor(20, 20, 20);
    pdf.text(bannerLines, pageWidth / 2, y + 6.6, { align: 'center' });
    y += bannerHeight + 6;

    // Repères de la consultation, seulement ceux qui sont renseignés.
    const filled = (value: unknown): string => this.normalizeMultilineText(String(value ?? ''));
    const facts = [
      filled(data.practitioner) && `Praticien : ${filled(data.practitioner)}`,
      filled(data.profile) && `Profil : ${filled(data.profile)}`,
      filled(data.heightCm) && `Taille : ${filled(data.heightCm)} cm`,
      filled(data.weightKg) && `Poids : ${filled(data.weightKg)} kg`
    ].filter(Boolean).join('  -  ');
    if (facts) {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(9);
      pdf.setTextColor(90, 90, 90);
      const factLines = pdf.splitTextToSize(facts, contentWidth - 2) as string[];
      pdf.text(factLines, margin + 1, y);
      y += factLines.length * 4.4 + 2;
    }
    if (filled(data.title)) {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(11);
      pdf.setTextColor(20, 20, 20);
      const titleLines = pdf.splitTextToSize(filled(data.title), contentWidth - 2) as string[];
      pdf.text(titleLines, margin + 1, y + 1);
      y += titleLines.length * 5.2 + 2;
    }
    y += 4;

    // Ancienne séance : travail et sport sont ceux de la fiche aujourd'hui, le titre le dit.
    const today = this.formatShortDate(new Date().toISOString());
    writeSection(this.formatShortDate(data.startedAt) === today ? 'Habitus' : `Habitus au ${today}`, [
      filled(data.occupationOrSchool) && `Profession / Scolarité : ${filled(data.occupationOrSchool)}`,
      filled(data.hobbies) && `Loisirs / Activité physique : ${filled(data.hobbies)}`
    ].filter(Boolean).join('\n'));
    writeSection('Motifs', data.reasons.map((item) => {
      const value = filled(item.value);
      return `- ${filled(item.label)}${value ? ` : ${value}` : ''}${item.important ? ' (important)' : ''}`;
    }).join('\n'));
    writeSection('Remarques sur le motif de la consultation', data.motifMain);
    // 0 avant et 0 après : curseurs jamais touchés, rien n'est imprimé.
    const evaBefore = Number(data.evaBefore) || 0;
    const evaAfter = Number(data.evaAfter) || 0;
    writeSection('Douleur (EVA)', evaBefore > 0 || evaAfter > 0
      ? `Avant la séance : ${evaBefore}/10\nAprès la séance : ${evaAfter}/10`
      : '');
    writeSection('Tests', data.tests);
    writeSection('Schéma dysfonctionnel', data.dysfunction);
    writeSection('Traitement effectué', data.treatments);
    writeSection('Remarques', data.remarks);
    writeSection('Schéma corporel', data.schema, data.schemaFigures);

    pdf.setTextColor(0, 0, 0);
    for (let page = 1; page <= pdf.getNumberOfPages(); page += 1) {
      pdf.setPage(page);
      this.writeUnifiedFooter(pdf, { margin, pageWidth, pageHeight, profile, office, centered: true });
    }
    return pdf;
  }

  /** Silhouette du schéma corporel : zones douloureuses colorées, puis tracé à main levée. */
  private drawBodyFigure(pdf: jsPDF, { figure, zones, strokes }: DrawnFigure, left: number, top: number, height: number): void {
    const [minX, minY, , viewHeight] = figure.viewBox.split(' ').map(Number);
    const scale = height / viewHeight;
    const place = (x: number, y: number): [number, number] => [left + (x - minX) * scale, top + (y - minY) * scale];
    // Les tracés SVG de ce schéma n'emploient que M, L, C et Z, en coordonnées absolues.
    const path = (d: string): void => {
      pdf.path([...d.matchAll(/([MLCZ])([^MLCZ]*)/g)].map(([, op, values]) => {
        const numbers = (values.match(/-?[\d.]+/g) ?? []).map(Number);
        const c = numbers.flatMap((value, i) => i % 2 ? [] : place(value, numbers[i + 1]));
        return { op: op === 'Z' ? 'h' : op.toLowerCase(), c };
      }));
    };
    const fills: [number, number, number][] = [[203, 215, 229], [242, 179, 160], [219, 98, 89], [148, 25, 60]];

    pdf.saveGraphicsState();
    path(figure.outline);
    pdf.clip().discardPath();
    pdf.setDrawColor(255, 255, 255).setLineWidth(1.6 * scale);
    for (const shape of figure.shapes) {
      pdf.setFillColor(...fills[zones[shape.zone] ?? 0]);
      path(shape.d);
      pdf.fillStroke();
    }
    pdf.restoreGraphicsState();

    if (figure.ear) {
      pdf.setDrawColor(255, 255, 255).setLineWidth(1.6 * scale);
      path(figure.ear);
      pdf.stroke();
    }
    if (figure.sides) {
      pdf.setFont('helvetica', 'bold').setFontSize(8).setTextColor(90, 90, 90);
      pdf.text(figure.sides[0], ...place(22, 60), { align: 'center' });
      pdf.text(figure.sides[1], ...place(178, 60), { align: 'center' });
    }
    pdf.setLineCap('round').setLineJoin('round');
    // Liseré blanc dessous : le trait se lit aussi sur une zone de douleur forte.
    for (const isHalo of [true, false]) {
      pdf.setLineWidth((isHalo ? PEN_WIDTH + 1.6 : PEN_WIDTH) * scale);
      for (const stroke of strokes) {
        const [r, g, b] = isHalo ? [255, 255, 255] : INKS.find((ink) => ink.id === stroke.ink)!.print;
        pdf.setDrawColor(r, g, b);
        path(strokePath(stroke.points));
        pdf.stroke();
      }
    }
    pdf.setLineCap('butt').setLineJoin('miter');
  }

  /** Montant tel qu'imprimé sur la facture : « 60 EUR », « 55,50 EUR ». */
  private formatInvoiceAmount(value: number, currency: string): string {
    const amount = Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
    return `${amount} ${currency}`;
  }

  /** Image (logo, signature) réduite pour tenir dans le cadre, sans la déformer. Illisible : rien n'est tracé. */
  private drawImageInBox(
    pdf: jsPDF, data: string, box: { x: number; y: number; w: number; h: number }, align: 'center' | 'right'
  ): boolean {
    if (!/^data:image\//i.test(data)) {
      return false;
    }
    try {
      const image = pdf.getImageProperties(data);
      const scale = Math.min(box.w / image.width, box.h / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      const x = align === 'right' ? box.x + box.w - w : box.x + (box.w - w) / 2;
      // Compressée : sinon une image PNG est copiée brute et le PDF pèse plusieurs Mo.
      pdf.addImage(data, image.fileType, x, box.y, w, h, undefined, 'FAST');
      return true;
    } catch {
      return false;
    }
  }

  /** Pied de page légal de la facture : codes du praticien, puis mention de TVA. */
  private buildInvoiceFooterText(issuer: InvoiceIssuer, office: Office | null, hasVat: boolean): string {
    const codes: [string, string | null | undefined][] = [
      ['SIRET', issuer.siret], ['RPPS', issuer.rppsCode], ['APE', issuer.apeNafCode], ['ADELI', issuer.adeliCode]
    ];
    const parts = codes
      .map(([label, value]) => [label, String(value ?? '').trim()])
      .filter(([, value]) => value)
      .map(([label, value]) => `${label} : ${value}`);
    if (!hasVat && !office?.hideVatMention) {
      parts.push('TVA non applicable, Article 261-4-1 du CGI');
    }
    return parts.join(' - ');
  }

  /**
   * Facture de consultation : contenus placés comme chez WebOsteo (cotes en points depuis le haut
   * d'une page A4), style propre à OsteoSoft. Le logo est celui du cabinet ; l'identité, les codes
   * et la signature sont ceux du praticien (issuer).
   */
  buildConsultationInvoicePdf(
    rawData: ConsultationInvoiceFormData,
    office: Office | null,
    issuer: InvoiceIssuer,
    issuedAtIso: string,
    invoiceNumber: string,
    officeFallbackName?: string | null
  ): Blob {
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    const clean = (value: unknown): string => String(value ?? '').trim();
    const left = 28.35;
    const right = 566.93;
    const textX = 31.19;
    const lineH = 14.17;
    const rowH = 22.68;
    const cellBaseline = 14.33;
    const pageCenter = pdf.internal.pageSize.getWidth() / 2;

    const currency = clean(office?.devise) || 'EUR';
    const isCreditNote = Boolean(rawData.isCreditNote);
    const quantity = Math.max(0, Number(rawData.quantity) || 0);
    const unitPrice = isCreditNote ? Number(rawData.amountHt) || 0 : Math.max(0, Number(rawData.amountHt) || 0);
    const tvaRate = Math.max(0, Number(rawData.tvaRate) || 0);
    const totalHt = Number((quantity * unitPrice).toFixed(2));
    const totalTva = Number((totalHt * (tvaRate / 100)).toFixed(2));
    const totalAmount = Number((totalHt + totalTva).toFixed(2));
    const money = (value: number): string => this.formatInvoiceAmount(value, currency);

    // « Acquittée » seulement si la facture est entièrement réglée.
    const paymentMethod = clean(rawData.paymentMethod);
    const isSettled = !isCreditNote && Boolean(paymentMethod) && paymentMethod !== PAYMENT_PENDING_LABEL;
    const payments = rawData.payments ?? (isSettled ? [{ method: paymentMethod, amount: totalAmount }] : []);
    const documentLabel = isCreditNote ? 'Avoir' : isSettled ? 'Facture acquittée' : 'Facture';

    const setFont = (style: 'normal' | 'bold' | 'italic', size = 10): void => {
      pdf.setFont('helvetica', style);
      pdf.setFontSize(size);
    };
    const wrap = (text: string, width: number): string[] => pdf.splitTextToSize(text, width) as string[];
    const writeLines = (lines: string[], x: number, y: number): number => {
      lines.forEach((line, index) => pdf.text(line, x, y + index * lineH));
      return y + lines.length * lineH;
    };

    pdf.setProperties({ title: `${isCreditNote ? 'Avoir' : 'Facture'} ${invoiceNumber}` });
    pdf.setLineWidth(0.57);
    pdf.setDrawColor(0, 0, 0);
    pdf.setTextColor(0, 0, 0);

    // ── Cabinet et praticien ; logo du cabinet en haut à droite ──
    const logoBox = { x: right - 141.73, y: left, w: 141.73, h: 113.39 };
    const hasLogo = this.drawImageInBox(pdf, clean(office?.logoData), logoBox, 'right');
    const headerWidth = (hasLogo ? logoBox.x - lineH : right) - textX;
    const officeName = clean(office?.name ?? officeFallbackName) || 'Cabinet';
    const officeHeading = officeName.toLowerCase().startsWith('cabinet') ? officeName : `Cabinet de ${officeName}`;
    const colors = invoiceColors(office?.invoiceColor);
    setFont('normal', 15);
    pdf.setTextColor(...colors.heading);
    const headingLines = wrap(officeHeading, headerWidth);
    headingLines.forEach((line, index) => pdf.text(line, textX, 47.02 + index * 17));
    pdf.setTextColor(0, 0, 0);
    setFont('normal');
    writeLines([
      [clean(issuer.lastName).toUpperCase(), clean(issuer.firstName), clean(issuer.nameSuffixText)].filter(Boolean).join(' '),
      clean(office?.addressLine1),
      clean(office?.addressLine2),
      `${clean(office?.postalCode)} ${clean(office?.city)}`.trim(),
      clean(office?.email),
      clean(office?.website).replace(/^https?:\/\//i, '').replace(/\/$/, '')
    ].filter(Boolean).flatMap((line) => wrap(line, headerWidth)), textX, 68.2 + (headingLines.length - 1) * 17);

    // ── Références de la facture ──
    const references: [string, string][] = [
      [`${documentLabel} n° :`, invoiceNumber],
      ['Date du document :', this.formatShortDate(issuedAtIso)]
    ];
    // Lignes vides : imprimées seulement si le cabinet a choisi de toujours les afficher.
    for (const [label, value] of [
      ['N° sécurité sociale :', clean(rawData.socialSecurityNumber)], ['Mutuelle :', clean(rawData.insurance)]
    ]) {
      if (value || office?.alwaysShowSocialSecurityAndMutuelle) {
        references.push([label, value]);
      }
    }
    let referenceY = 209.93;
    for (const [label, value] of references) {
      pdf.text(label, 138.4, referenceY, { align: 'right' });
      referenceY = Math.max(referenceY + lineH, writeLines(wrap(value, 240), 144.57, referenceY));
    }

    // ── Patient ──
    const patientX = 399.69;
    const country = clean(rawData.country);
    const birthDate = clean(rawData.birthDate);
    const birthDateText = this.formatShortDate(birthDate);
    pdf.text('A l\'attention de :', patientX, 208.51);
    writeLines([
      `${clean(rawData.firstName)} ${clean(rawData.lastName)}`.trim(),
      clean(rawData.address1),
      clean(rawData.address2),
      `${clean(rawData.postalCode)} ${clean(rawData.city)}`.trim(),
      country.toLowerCase() === 'france' ? '' : country,
      birthDate && birthDateText !== birthDate ? `Date de naissance : ${birthDateText}` : ''
    ].filter(Boolean).flatMap((line) => wrap(line, right - patientX)), patientX, 236.86);

    // ── Titre ──
    setFont('normal', 15);
    pdf.text(documentLabel.toUpperCase(), pageCenter, 370.17, { align: 'center' });
    setFont('normal');

    // ── Prestation ──
    const columns = [{ x: left, w: 425.2 }, { x: 453.55, w: 42.52 }, { x: 496.07, w: 70.87 }];
    const radius = 6;
    const center = (index: number): number => columns[index].x + columns[index].w / 2;
    pdf.setLineWidth(0.75);
    let y = 394.02;
    const labelLines = wrap(clean(rawData.serviceLabel) || 'Consultation', columns[0].w - 24);
    const itemH = 26 + (labelLines.length - 1) * lineH;
    const tableW = right - left;
    pdf.setFillColor(...colors.fill);
    pdf.roundedRect(left, y, tableW, rowH, radius, radius, 'F');
    // Fins traits blancs entre les titres de colonnes.
    pdf.setDrawColor(255, 255, 255);
    for (const { x } of columns.slice(1)) {
      pdf.line(x, y, x, y + rowH);
    }
    setFont('bold');
    pdf.setTextColor(...colors.onFill);
    pdf.text('Libellé', left + 12, y + cellBaseline);
    pdf.text('Qté', center(1), y + cellBaseline, { align: 'center' });
    pdf.text(tvaRate > 0 ? 'Tarif HT' : 'Tarif', right - 12, y + cellBaseline, { align: 'right' });
    y += rowH;
    setFont('normal');
    pdf.setTextColor(0, 0, 0);
    const itemBaseline = y + cellBaseline + (26 - rowH) / 2;
    writeLines(labelLines, left + 12, itemBaseline);
    pdf.text(String(quantity).replace('.', ','), center(1), itemBaseline, { align: 'center' });
    pdf.text(money(unitPrice), right - 12, itemBaseline, { align: 'right' });
    y += itemH + 11.34;

    // ── Total ; le détail de la TVA n'apparaît que si elle est appliquée ──
    setFont('bold');
    const totals: [string, number][] = [
      ...(tvaRate > 0
        ? [['Total HT', totalHt], [`TVA (${String(tvaRate).replace('.', ',')} %)`, totalTva]] as [string, number][]
        : []),
      ['Montant Total', totalAmount]
    ];
    const amountRight = right - 12;
    totals.forEach(([label, value], index) => {
      const rowY = y + index * rowH;
      const isFinal = index === totals.length - 1;
      const amount = money(value);
      setFont(isFinal ? 'bold' : 'normal');
      if (isFinal) {
        const pillW = pdf.getTextWidth(amount) + 24;
        pdf.setFillColor(...colors.pill);
        pdf.roundedRect(right - pillW, rowY, pillW, rowH, radius, radius, 'F');
      }
      pdf.setTextColor(...colors.heading);
      pdf.text(label, 396.85, rowY + cellBaseline);
      pdf.text(amount, amountRight, rowY + cellBaseline, { align: 'right' });
    });
    pdf.setTextColor(0, 0, 0);

    // ── Lieu, date et signature : place fixe, en bas à droite ──
    setFont('normal');
    const signatureRight = 534.8;
    const editionPlace = clean(office?.city ?? officeFallbackName) || 'Cabinet';
    pdf.text(`A ${editionPlace}, le ${this.formatShortDate(issuedAtIso)}`, signatureRight, 626.62, { align: 'right' });
    const signature = rawData.includeSignature === false ? '' : clean(issuer.signatureText);
    const signatureDrawn = this.drawImageInBox(pdf, signature, { x: 396.85, y: 637.8, w: 141.73, h: 141.73 }, 'center');
    if (signature && !signatureDrawn && !/^data:/i.test(signature)) {
      setFont('italic');
      wrap(signature, 200).slice(0, 9).forEach((line, index) =>
        pdf.text(line, signatureRight, 654 + index * lineH, { align: 'right' }));
    }

    // ── Règlements puis mentions : colonne de gauche, poursuivie sur une autre page si besoin ──
    const columnW = 290;
    let flowY = y + 21.42;
    const writeFlow = (text: string, style: 'normal' | 'bold'): void => {
      setFont(style);
      for (const line of wrap(text, columnW)) {
        if (flowY > 765) {
          pdf.addPage();
          flowY = 47.02;
          setFont(style);
        }
        pdf.text(line, textX, flowY);
        flowY += lineH;
      }
    };
    if (!isCreditNote) {
      writeFlow('Liste des paiements effectués :', 'bold');
      flowY += 2.84;
      for (const payment of payments) {
        writeFlow(
          `${this.formatShortDate(payment.paidAt || issuedAtIso)} : paiement de ${money(payment.amount)} par ${payment.method}`,
          'normal'
        );
      }
      if (isSettled) {
        writeFlow('Facture acquittée', 'bold');
      } else if (payments.length === 0) {
        writeFlow('Aucun paiement enregistré', 'normal');
      }
    }
    const mentions = this.normalizeMultilineText(clean(rawData.additionalMentions));
    if (mentions) {
      flowY += lineH;
      writeFlow(mentions, 'normal');
    }

    // ── Pied de page légal, sur chaque page ──
    setFont('normal', 8);
    const footerLines = wrap(this.buildInvoiceFooterText(issuer, office, tvaRate > 0), 560);
    for (let page = 1; page <= pdf.getNumberOfPages(); page += 1) {
      pdf.setPage(page);
      footerLines.forEach((line, index) => pdf.text(line, pageCenter, 787.6 + index * 10, { align: 'center' }));
    }

    return pdf.output('blob');
  }

  /**
   * En-tête d'identité du cabinet (nom, praticien, adresse, contact) des documents patients.
   * Renvoie l'intitulé du cabinet et la position sous l'en-tête.
   */
  private writeOfficeIdentityHeader(pdf: jsPDF, office: Office | null, profile: MyUserProfile | null, margin: number, startY: number): { y: number; officeHeading: string } {
    let y = startY;
    const officeName = String(office?.name ?? '').trim() || 'Cabinet';
    const officeHeading = officeName.toLowerCase().startsWith('cabinet')
      ? officeName
      : `Cabinet de ${officeName}`;
    const practitioner = profile
      ? `${String(profile.lastName ?? '').trim().toUpperCase()} ${String(profile.firstName ?? '').trim()}`.trim()
      : '';
    const suffix = String(profile?.nameSuffixText ?? '').trim();
    const addressLine = [
      String(office?.addressLine1 ?? '').trim(),
      `${String(office?.postalCode ?? '').trim()} ${String(office?.city ?? '').trim()}`.trim()
    ].filter(Boolean).join(' - ');
    const officeContact = [
      String(office?.phoneMobile ?? '').trim() || String(office?.phoneLandline ?? '').trim(),
      String(office?.email ?? '').trim()
    ].filter(Boolean).join(' | ');

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11.5);
    pdf.text(officeHeading, margin, y);
    y += 6;
    if (practitioner) {
      pdf.setFontSize(10.5);
      pdf.text([practitioner, suffix].filter(Boolean).join(' - '), margin, y);
      y += 5;
    }
    if (addressLine) {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(9.5);
      pdf.text(addressLine, margin, y);
      y += 5;
    }
    if (officeContact) {
      pdf.text(officeContact, margin, y);
      y += 5;
    }
    y += 2;

    return { y, officeHeading };
  }

  /**
   * Fiche d'information RGPD du cabinet, à afficher en salle d'attente ou à remettre aux
   * patients (articles 13 et 14 du RGPD). La durée de conservation est celle appliquée par
   * le serveur. autoPrint : le lecteur PDF ouvre la fenêtre d'impression.
   */
  buildOfficePrivacyNoticePdfBlob(
    office: Office | null,
    profile: MyUserProfile | null,
    retention: { years: number; minorUntilAge: number },
    options: { autoPrint?: boolean } = {}
  ): Blob {
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    const margin = PDF_MARGIN;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - margin * 2;

    // Couleurs du thème OsteoSoft (src/styles.scss).
    const accent: [number, number, number] = [58, 104, 168];
    const accentSoft: [number, number, number] = [232, 240, 249];
    const ink: [number, number, number] = [27, 39, 51];
    const soft: [number, number, number] = [92, 105, 121];

    // Identité du cabinet, sans tracer l'en-tête commun : la fiche a son propre bandeau.
    const officeName = String(office?.name ?? '').trim() || 'Cabinet';
    const officeHeading = officeName.toLowerCase().startsWith('cabinet') ? officeName : `Cabinet de ${officeName}`;
    const practitioner = profile
      ? `${String(profile.firstName ?? '').trim()} ${String(profile.lastName ?? '').trim()}`.trim()
      : '';
    const suffix = String(profile?.nameSuffixText ?? '').trim();
    const address = [
      String(office?.addressLine1 ?? '').trim(),
      `${String(office?.postalCode ?? '').trim()} ${String(office?.city ?? '').trim()}`.trim()
    ].filter(Boolean).join(', ');
    const phone = String(office?.phoneMobile ?? '').trim() || String(office?.phoneLandline ?? '').trim();
    const email = String(office?.email ?? '').trim();
    const contactLine = [phone && `Tél. ${phone}`, email].filter(Boolean).join('   ');
    const bandLines = [practitioner && [practitioner, suffix].filter(Boolean).join(', '), address, contactLine].filter(Boolean);

    // Bandeau d'accueil aux couleurs d'OsteoSoft.
    const bandH = 12 + bandLines.length * 5;
    pdf.setFillColor(...accentSoft);
    pdf.roundedRect(margin, margin, contentWidth, bandH, 3, 3, 'F');
    pdf.setFillColor(...accent);
    pdf.roundedRect(margin, margin, 2.2, bandH, 1.1, 1.1, 'F');
    let y = margin + 8;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12.5);
    pdf.setTextColor(...accent);
    pdf.text(officeHeading, margin + 8, y);
    y += 6;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9.5);
    pdf.setTextColor(...ink);
    for (const line of bandLines) {
      pdf.text(line, margin + 8, y);
      y += 5;
    }
    y = margin + bandH + 12;

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(17);
    pdf.setTextColor(...ink);
    pdf.text('Vos données personnelles au cabinet', pageWidth / 2, y, { align: 'center' });
    y += 6.5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(10);
    pdf.setTextColor(...soft);
    const intro = pdf.splitTextToSize(
      'Les informations que vous nous confiez servent à bien vous soigner. Voici ce que nous en faisons et comment nous les protégeons.',
      contentWidth - 20
    ) as string[];
    pdf.text(intro, pageWidth / 2, y, { align: 'center' });
    y += intro.length * 4.6 + 7;

    const indent = 6;
    const section = (title: string, text: string): void => {
      pdf.setFontSize(9.5);
      const lines = pdf.splitTextToSize(this.normalizeMultilineText(text), contentWidth - indent) as string[];
      if (y + 6 + lines.length * 4.4 > pageHeight - 16) {
        pdf.addPage();
        y = margin;
      }
      pdf.setFillColor(...accent);
      pdf.circle(margin + 1.6, y - 1.2, 1.4, 'F');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10.5);
      pdf.setTextColor(...accent);
      pdf.text(title, margin + indent, y);
      y += 5;
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(9.5);
      pdf.setTextColor(...ink);
      pdf.text(lines, margin + indent, y);
      y += lines.length * 4.4 + 4.5;
    };

    const controller = practitioner
      ? `${officeHeading}, représenté par ${practitioner}${suffix ? ` (${suffix})` : ''}.`
      : `${officeHeading}.`;
    section('Qui est responsable de vos données ?',
      `${controller} Pour toute question, ou pour exercer vos droits, contactez-nous aux coordonnées indiquées en haut de cette fiche.`);
    section('Pourquoi vos données sont-elles collectées ?',
      'Pour assurer votre suivi ostéopathique : tenue de votre dossier, prise et rappel de rendez-vous, facturation et ' +
      'comptabilité du cabinet, et, avec votre accord, échanges avec les professionnels de santé qui vous suivent.');
    section('Sur quel fondement ?',
      'Le contrat de soins qui nous lie (article 6.1.b du RGPD), les obligations légales du cabinet, notamment comptables ' +
      '(article 6.1.c), et la prise en charge de votre santé par un professionnel tenu au secret (article 9.2.h). ' +
      'Votre consentement est recueilli lors de l\'ouverture de votre dossier ; vous pouvez le retirer à tout moment.');
    section('Quelles données ?',
      '• Identité : nom, prénom, date de naissance, sexe\n' +
      '• Coordonnées : adresse, téléphone, adresse e-mail\n' +
      '• Santé : antécédents, motifs de consultation, comptes rendus\n' +
      '• Administratives : numéro de sécurité sociale, mutuelle, factures et règlements');
    section('Qui peut y accéder ?',
      'Les praticiens du cabinet et les personnes qu\'ils habilitent, chacun pour ce que sa mission exige. Avec votre accord, ' +
      'les professionnels de santé que vous désignez, comme votre médecin traitant. Vos données ne sont ni vendues ni cédées.');
    section('Combien de temps sont-elles conservées ?',
      `${retention.years} ans après votre dernière consultation. Pour un patient mineur, au moins jusqu'à ses ${retention.minorUntilAge} ans. ` +
      'Elles sont ensuite supprimées ou rendues anonymes.');
    section('Comment sont-elles protégées ?',
      'Elles sont enregistrées dans le logiciel de gestion du cabinet : données sensibles chiffrées, accès réservé aux ' +
      'comptes autorisés, consultations et modifications tracées, sauvegardes chiffrées.');
    section('Quels sont vos droits ?',
      'Vous pouvez accéder à vos données et en obtenir une copie, les faire rectifier, en demander l\'effacement ou la ' +
      'limitation dans le respect des durées de conservation obligatoires, vous opposer à leur traitement, les récupérer dans ' +
      'un format lisible (portabilité) et retirer votre consentement. Adressez votre demande au cabinet : une réponse vous ' +
      'sera apportée dans un délai d\'un mois.\n' +
      'Si vous estimez que vos droits ne sont pas respectés, vous pouvez saisir la CNIL (www.cnil.fr).');

    pdf.setDrawColor(219, 228, 234);
    pdf.line(margin, pageHeight - 10, pageWidth - margin, pageHeight - 10);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(...soft);
    const today = new Date().toLocaleDateString('fr-FR');
    pdf.text(`${officeHeading}, fiche mise à jour le ${today}`, pageWidth / 2, pageHeight - 5, { align: 'center' });
    pdf.setTextColor(0, 0, 0);

    if (options.autoPrint) {
      pdf.autoPrint();
    }
    return pdf.output('blob');
  }

  /**
   * Builds the GDPR consent form PDF. Identical content in both patient-create and
   * patient-detail pages; centralised here to avoid duplication.
   */
  buildConsentFormPdfBlob(office: Office | null, profile: MyUserProfile | null, patientName = ''): Blob {
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    const margin = PDF_MARGIN;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - margin * 2;
    let y = margin;

    const writeLine = (text: string, fontSize = 10, bold = false, spacingAfter = 5): void => {
      pdf.setFont('helvetica', bold ? 'bold' : 'normal');
      pdf.setFontSize(fontSize);
      const lines = pdf.splitTextToSize(this.normalizeMultilineText(text), contentWidth) as string[];
      if (y + lines.length * 5 > pageHeight - margin) {
        pdf.addPage();
        y = margin;
      }
      pdf.text(lines, margin, y);
      y += lines.length * 5 + spacingAfter;
    };

    const drawRule = (spacingAfter = 5): void => {
      pdf.setDrawColor(200, 210, 220);
      pdf.line(margin, y, pageWidth - margin, y);
      y += spacingAfter;
    };

    // ── Cabinet header ────────────────────────────────────────
    const header = this.writeOfficeIdentityHeader(pdf, office, profile, margin, y);
    const officeHeading = header.officeHeading;
    y = header.y;
    drawRule(6);

    // ── Title ─────────────────────────────────────────────────
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(15);
    pdf.text('Formulaire de consentement RGPD', pageWidth / 2, y, { align: 'center' });
    y += 7;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.text('Version 1.0', pageWidth / 2, y, { align: 'center' });
    y += 8;

    // ── Identity section ──────────────────────────────────────
    writeLine('1. Identification du patient', 11, true, 3);
    const nameLabel = 'Nom et prénom du patient :';
    const nameValue = patientName ? `  ${patientName}` : '';
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(10);
    pdf.text(nameLabel, margin, y);
    if (nameValue) {
      pdf.setFont('helvetica', 'bold');
      pdf.text(nameValue, margin + pdf.getTextWidth(nameLabel), y);
      pdf.setFont('helvetica', 'normal');
    }
    y += 6;
    if (!patientName) {
      pdf.setDrawColor(160, 170, 185);
      pdf.line(margin + pdf.getTextWidth(nameLabel) + 2, y - 1, pageWidth - margin, y - 1);
      y += 4;
    }
    writeLine('Date de naissance : ______ / ______ / ____________', 10, false, 4);
    y += 3;

    // ── Purpose & data ────────────────────────────────────────
    writeLine('2. Finalité du traitement', 11, true, 3);
    writeLine(
      'Dans le cadre de votre suivi ostéopathique, le cabinet collecte et traite des données personnelles ' +
      'vous concernant. Ces données sont nécessaires à la prise en charge thérapeutique et à la gestion ' +
      'administrative de votre dossier patient.',
      10, false, 4
    );

    writeLine('3. Données collectées', 11, true, 3);
    writeLine(
      '• Données d\'identité : nom, prénom, date de naissance, sexe\n' +
      '• Coordonnées : adresse postale, numéro de téléphone, adresse e-mail\n' +
      '• Données de santé : antécédents médicaux, motifs de consultation, comptes rendus\n' +
      '• Données administratives : numéro de sécurité sociale, mutuelle, informations de facturation',
      10, false, 4
    );

    writeLine('4. Base légale', 11, true, 3);
    writeLine(
      'Le traitement de vos données repose sur :\n' +
      '• L\'exécution du contrat de soins (Art. 6.1.b du RGPD)\n' +
      '• La nécessité pour des finalités de médecine préventive et de soins de santé (Art. 9.2.h du RGPD)\n' +
      '• Votre consentement explicite pour les données de santé à caractère sensible (Art. 9.2.a du RGPD)',
      10, false, 4
    );

    writeLine('5. Durée de conservation', 11, true, 3);
    writeLine(
      'Vos données sont conservées pour une durée de 10 ans à compter de votre dernière consultation, ' +
      'conformément aux recommandations de la CNIL pour les professionnels de santé. ' +
      'Passé ce délai, vos données sont anonymisées ou supprimées.',
      10, false, 4
    );

    writeLine('6. Vos droits', 11, true, 3);
    writeLine(
      'Conformément au RGPD (Articles 15 à 22), vous disposez des droits suivants :\n' +
      '• Droit d\'accès à vos données personnelles\n' +
      '• Droit de rectification en cas de données inexactes\n' +
      '• Droit à l\'effacement (« droit à l\'oubli »)\n' +
      '• Droit à la limitation du traitement\n' +
      '• Droit à la portabilité de vos données\n' +
      '• Droit d\'opposition au traitement\n' +
      '• Droit de retirer votre consentement à tout moment, sans que cela affecte la licéité du traitement ' +
      'antérieur au retrait\n\n' +
      'Pour exercer ces droits, contactez le cabinet à l\'adresse indiquée en en-tête. ' +
      'Vous disposez également du droit d\'introduire une réclamation auprès de la CNIL (www.cnil.fr).',
      10, false, 4
    );

    // ── Consent declaration ───────────────────────────────────
    if (y + 28 > pageHeight - margin) {
      pdf.addPage();
      y = margin;
    }
    writeLine('7. Déclaration de consentement', 11, true, 3);
    writeLine(
      'Je soussigné(e), après avoir pris connaissance des informations ci-dessus, consens librement et ' +
      'en connaissance de cause au traitement de mes données personnelles et de mes données de santé ' +
      'par le cabinet aux fins décrites dans ce document.\n\n' +
      'Je reconnais avoir été informé(e) de mon droit de retirer ce consentement à tout moment.',
      10, false, 6
    );

    // ── Signature zone ────────────────────────────────────────
    if (y + 40 > pageHeight - margin) {
      pdf.addPage();
      y = margin;
    }
    y += 2;
    drawRule(6);

    const colLeft = margin;
    const colRight = pageWidth / 2 + 4;
    const boxWidth = contentWidth / 2 - 4;
    const boxHeight = 24;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.text('Date et lieu :', colLeft, y);
    pdf.setDrawColor(160, 170, 185);
    pdf.rect(colLeft, y + 2, boxWidth, boxHeight);

    pdf.text('Signature du patient (précédée de « Lu et approuvé ») :', colRight, y);
    pdf.rect(colRight, y + 2, boxWidth, boxHeight);

    y += boxHeight + 8;

    // ── Footer ────────────────────────────────────────────────
    pdf.setDrawColor(200, 210, 220);
    pdf.line(margin, pageHeight - 10, pageWidth - margin, pageHeight - 10);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    const footerText = `Document généré par OsteoSoft — ${officeHeading}`;
    pdf.text(footerText, pageWidth / 2, pageHeight - 5, { align: 'center' });

    return pdf.output('blob');
  }

  /**
   * Facture sans PDF enregistré (reprise de WebOsteo, par exemple) : reconstruite depuis ses
   * données, avec la même mise en page que les factures émises dans OsteoSoft.
   * Un montant négatif est un avoir.
   */
  buildStoredInvoicePdf(
    invoice: BillingInvoiceDetail,
    patient: PatientDetail,
    offices: Office[],
    profile: MyUserProfile
  ): Blob {
    const isCreditNote = invoice.amountCents < 0;
    const office = offices.find((item) => item.id === invoice.officeId) ?? null;
    const [line] = invoice.lineItems;
    // shortcut: plusieurs lignes sont regroupées en une seule au montant TTC (le détail HT/TVA
    // par ligne est perdu) ; à reprendre si des factures multi-lignes avec TVA apparaissent.
    const single = invoice.lineItems.length === 1 && !isCreditNote;
    const methods = [...new Set(invoice.payments.map((p) => String(p.paymentMethod ?? '').trim()).filter(Boolean))];
    return this.buildConsultationInvoicePdf(
      {
        quantity: single ? line.quantity : 1,
        amountHt: single ? line.unitAmountHtCents / 100 : invoice.amountCents / 100,
        tvaRate: single ? line.vatRate : 0,
        serviceLabel: invoice.lineItems.map((item) => item.label).filter(Boolean).join(', ') || 'Consultation',
        isCreditNote,
        paymentMethod: invoice.status === 'payee' && !isCreditNote
          ? (methods.join(', ') || invoice.paymentMethod || 'Paiement')
          : PAYMENT_PENDING_LABEL,
        payments: invoice.payments.length > 0
          ? invoice.payments.map((p) => ({ method: p.paymentMethod, amount: p.amountCents / 100, paidAt: p.paidAt }))
          : undefined,
        socialSecurityNumber: patient.socialSecurityNumber,
        insurance: patient.insuranceNumber ?? '',
        lastName: patient.lastName,
        firstName: patient.firstName,
        address1: patient.address1,
        address2: patient.address2,
        postalCode: patient.postalCode,
        city: patient.city,
        country: patient.country,
        birthDate: patient.birthDate
      },
      office,
      invoice.issuer ?? profile,
      invoice.issuedAt,
      invoice.invoiceNumber,
      invoice.officeName
    );
  }
}
