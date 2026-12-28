import { PdfBuilderService } from './pdf-builder.service';
import { BillingInvoiceDetail, MyUserProfile, PatientDetail } from './api.types';

describe('PdfBuilderService', () => {
  const build = (amountCents: number) => new PdfBuilderService().buildStoredInvoicePdf(
    {
      amountCents, status: 'payee', invoiceNumber: 'A-1', issuedAt: '2026-01-15T10:00:00.000Z', paymentMethod: 'Chèque', payments: [],
      lineItems: [{ id: 1, label: 'Consultation', quantity: 1, unitAmountHtCents: Math.max(0, amountCents), vatRate: 0, displayOrder: 0 }]
    } as unknown as BillingInvoiceDetail,
    { lastName: 'Roux', firstName: 'Alix' } as PatientDetail, [], {} as MyUserProfile
  ).arrayBuffer().then((buffer) => new TextDecoder('latin1').decode(buffer));

  it('draws a credit note with its negative amount, never as a paid invoice', async () => {
    const pdf = await build(-6000);
    expect(pdf).toContain('(AVOIR)');
    expect(pdf).toContain('-60.00 EUR');
    expect(pdf).not.toContain('ACQUITT');
    expect(pdf).not.toContain('Aucun paiement');
  });

  it('keeps a paid invoice as it was', async () => {
    const pdf = await build(6000);
    expect(pdf).toContain('(FACTURE)');
    expect(pdf).toContain('ACQUITT');
  });
});
