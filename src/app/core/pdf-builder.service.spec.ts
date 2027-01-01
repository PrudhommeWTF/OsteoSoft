import { ConsultationReportData, PdfBuilderService, invoiceColors } from './pdf-builder.service';
import { BillingInvoiceDetail, InvoiceIssuer, MyUserProfile, Office, PatientDetail } from './api.types';

describe('PdfBuilderService', () => {
  const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const office = {
    id: 7, name: 'Camille Exemple', devise: 'EUR', addressLine1: '1 rue Exemple', postalCode: '75000', city: 'Paris',
    website: 'https://cabinet.example/', alwaysShowSocialSecurityAndMutuelle: true
  } as unknown as Office;
  const issuer = {
    lastName: 'Exemple', firstName: 'Camille', nameSuffixText: 'Ostéopathe D.O.', siret: '00000000000000', rppsCode: '', apeNafCode: '8690E',
    adeliCode: '', signatureText: ''
  } as InvoiceIssuer;

  const build = (amountCents: number, invoice: Partial<BillingInvoiceDetail> = {}, offices: Office[] = []) =>
    new PdfBuilderService().buildStoredInvoicePdf(
      {
        amountCents, status: 'payee', invoiceNumber: 'A-1', issuedAt: '2026-01-15T10:00:00.000Z', paymentMethod: 'Chèque', payments: [],
        lineItems: [{ id: 1, label: 'Consultation', quantity: 1, unitAmountHtCents: Math.max(0, amountCents), vatRate: 0, displayOrder: 0 }],
        ...invoice
      } as unknown as BillingInvoiceDetail,
      { lastName: 'Roux', firstName: 'Alix', country: 'France' } as PatientDetail, offices, { lastName: 'Connectée' } as MyUserProfile
    ).arrayBuffer().then((buffer) => new TextDecoder('latin1').decode(buffer));

  const payment = (amountCents: number, paidAt: string, paymentMethod: string) =>
    ({ amountCents, paidAt, paymentMethod }) as BillingInvoiceDetail['payments'][number];

  it('draws a credit note with its negative amount, never as a paid invoice', async () => {
    const pdf = await build(-6000);
    expect(pdf).toContain('(AVOIR)');
    expect(pdf).toContain('(-60 EUR)');
    expect(pdf).not.toContain('acquitt');
    expect(pdf).not.toContain('paiement');
  });

  it('prints a paid invoice with the WebOsteo wording', async () => {
    const pdf = await build(6000, { issuer, officeId: 7 }, [office]);
    for (const text of [
      'Cabinet de Camille Exemple', 'EXEMPLE Camille Ostéopathe D.O.', 'cabinet.example', 'Alix Roux',
      'Facture acquittée n° :', 'N° sécurité sociale :', 'Mutuelle :', 'FACTURE ACQUITTÉE', '60 EUR',
      '15/01/2026 : paiement de 60 EUR par Chèque', 'A Paris, le 15/01/2026',
      'SIRET : 00000000000000 - APE : 8690E - TVA non applicable, Article 261-4-1 du CGI'
    ]) {
      expect(pdf).toContain(`(${text})`);
    }
    expect(pdf).not.toContain('(France)');
  });

  it('prints the practitioner of the invoice, not the connected user', async () => {
    expect(await build(6000, { issuer })).not.toContain('CONNECT');
    expect(await build(6000, { issuer: null })).toContain('CONNECT');
  });

  it('lists each payment at its own date, and never calls a part-paid invoice settled', async () => {
    const pdf = await build(6000, {
      status: 'partiellement_payee',
      payments: [payment(2000, '2026-01-15T10:00:00.000Z', 'CB'), payment(1050, '2026-02-03T10:00:00.000Z', 'Espèces')]
    });
    expect(pdf).toContain('15/01/2026 : paiement de 20 EUR par CB');
    expect(pdf).toContain('03/02/2026 : paiement de 10,50 EUR par Espèces');
    expect(pdf).toContain('(FACTURE)');
    expect(pdf).not.toContain('acquitt');
  });

  it('shows the VAT breakdown only when VAT applies', async () => {
    const lineItems = [{ id: 1, label: 'Consultation', quantity: 1, unitAmountHtCents: 5000, vatRate: 20, displayOrder: 0 }];
    const pdf = await build(6000, { lineItems });
    expect(pdf).toContain('(TVA \\(20 %\\))');
    expect(pdf).toContain('(50 EUR)');
    expect(pdf).not.toContain('TVA non applicable');
    expect(await build(6000)).not.toContain('Total HT');
  });

  it('draws the office logo and the practitioner signature, and works without them', async () => {
    const images = (pdf: string) => (pdf.match(/\/I\d+ Do/g) ?? []).length;
    const withLogo = [{ ...office, logoData: PIXEL }];
    const signed = { ...issuer, signatureText: PIXEL };
    expect(images(await build(6000, { issuer }, [office]))).toBe(0);
    expect(images(await build(6000, { issuer, officeId: 7 }, withLogo))).toBe(1);
    expect(images(await build(6000, { issuer: signed, officeId: 7 }, withLogo))).toBe(2);
    expect(images(await build(6000, { issuer: { ...issuer, signatureText: 'data:image/png;base64,AAAA' } }))).toBe(0);
  });

  it('colours the office name, the table header and the totals, and keeps black and grey when chosen', async () => {
    const GREY = '0.86 g';
    const BLUE = '0.12 0.31 0.47 rg';
    const HEADING = '0.122 0.306 0.475 rg';
    const PILL = '0.88 0.9 0.93 rg';
    const paid = { issuer, officeId: 7 };
    const plain = await build(6000, paid, [{ ...office, invoiceColor: 'gris' }]);
    const blue = await build(6000, paid, [{ ...office, invoiceColor: '#1f4e79' }]);
    const count = (pdf: string, operator: string) => pdf.split('\n').filter((line) => line.trim() === operator).length;
    const greyCells = count(plain, GREY);
    expect(greyCells).toBeGreaterThan(0);
    expect(count(plain, BLUE)).toBe(0);
    expect(count(blue, GREY)).toBe(0);
    expect(count(blue, BLUE)).toBe(greyCells);
    // Formes arrondies (courbes), avec ou sans couleur.
    for (const pdf of [plain, blue]) {
      expect(pdf).toMatch(/ c$/m);
    }
    expect(count(plain, HEADING)).toBe(0);
    // Nom du cabinet, libellé et montant du total ; le montant est dans une pastille claire.
    expect(count(blue, HEADING)).toBeGreaterThan(1);
    expect(count(blue, PILL)).toBeGreaterThan(0);
    expect(await build(6000, paid, [{ ...office, invoiceColor: 'rouge' }])).toContain('0.23 0.41 0.66 rg');
  });

  it('prints « Schéma dysfonctionnel » and the clickable body chart as two sections of the report', async () => {
    const report = new PdfBuilderService().buildConsultationReportPdf({
      patientName: 'Alix Roux', startedAt: '2026-01-15T10:00:00.000Z', practitioner: '', title: '', profile: '', heightCm: null, weightKg: null,
      evaBefore: 0, evaAfter: 0, occupationOrSchool: '', hobbies: '', reasons: [], motifMain: '', tests: '', treatments: '', remarks: '',
      dysfunction: 'Sacrum en torsion', schema: 'Zones douloureuses : lombaires (forte).'
    }, office, { lastName: 'Exemple' } as MyUserProfile, 'Cabinet');
    const pdf = new TextDecoder('latin1').decode(report.output('arraybuffer'));
    for (const text of ['Sch.ma dysfonctionnel', 'Sacrum en torsion', 'Sch.ma corporel', 'Zones douloureuses']) {
      expect(pdf).toMatch(new RegExp(text, 'i'));
    }
  });

  it('prints EVA, work and sport in the report, and nothing when they are empty', () => {
    const build = (changes: Partial<ConsultationReportData>) => new TextDecoder('latin1').decode(new PdfBuilderService().buildConsultationReportPdf({
      patientName: 'Alix Roux', startedAt: new Date().toISOString(), practitioner: '', title: '', profile: '', heightCm: null, weightKg: null,
      evaBefore: 0, evaAfter: 0, occupationOrSchool: '', hobbies: '', reasons: [], motifMain: '', tests: '', treatments: '', remarks: '',
      dysfunction: '', schema: '', ...changes
    }, office, { lastName: 'Exemple' } as MyUserProfile, 'Cabinet').output('arraybuffer'));

    const full = build({ evaBefore: 7, evaAfter: 0, occupationOrSchool: 'Menuisier', hobbies: 'Course' });
    for (const text of ['Habitus :', 'Menuisier', 'Course', 'Douleur \\(EVA\\)', '7/10', '0/10']) {
      expect(full).toContain(text);
    }
    const workOnly = build({ occupationOrSchool: 'Menuisier', hobbies: '  ' });
    expect(workOnly).toContain('Menuisier');
    expect(workOnly).not.toContain('Loisirs');
    const empty = build({});
    for (const text of ['Habitus', 'Profession', 'Loisirs', 'EVA']) {
      expect(empty).not.toContain(text);
    }
    // Séance passée : la fiche a pu changer depuis, le titre porte la date du jour.
    expect(build({ startedAt: '2020-01-15T10:00:00.000Z', hobbies: 'Course' })).toMatch(/Habitus au \d{2}\/\d{2}\/\d{4} :/);
  });

  it('keeps every invoice text readable whatever the colour', () => {
    expect(invoiceColors('')).toEqual(invoiceColors('#3a68a8'));
    expect(invoiceColors('gris')).toEqual({ fill: [220, 220, 220], onFill: [0, 0, 0], heading: [0, 0, 0], pill: [238, 238, 238] });
    expect(invoiceColors('#000000')).toEqual({ fill: [0, 0, 0], onFill: [255, 255, 255], heading: [0, 0, 0], pill: [219, 219, 219] });
    expect(invoiceColors('#1f4e79')).toEqual({ fill: [31, 78, 121], onFill: [255, 255, 255], heading: [31, 78, 121], pill: [224, 230, 236] });
    const pale = invoiceColors('#ffff99');
    expect(pale.fill).toEqual([255, 255, 153]);
    expect(pale.onFill).toEqual([0, 0, 0]);
    expect(Math.max(...pale.heading)).toBeLessThan(130);
  });
});
