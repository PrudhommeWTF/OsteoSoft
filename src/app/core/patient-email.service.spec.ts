import { TestBed } from '@angular/core/testing';

import { ApiService, Microsoft365Account, SmtpAccount } from './api.service';
import { PatientEmailService } from './patient-email.service';

describe('PatientEmailService', () => {
  const patient = { id: 1, email: 'patient@exemple.fr' };
  const invoice = { invoiceNumber: '2027-000012', issuedAt: '2027-01-15T12:00:00.000Z' };
  let service: PatientEmailService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: {} }] });
    service = TestBed.inject(PatientEmailService);
    service.smtpAccount.set({ email: 'smtp@cabinet.example' } as SmtpAccount);
  });

  it('donne aux factures un objet fixe, le numéro et la date dans le message', async () => {
    service.account.set({ email: 'praticien@cabinet.example' } as Microsoft365Account);
    await service.compose(patient, 'votre facture', 'f.pdf', 'AAAA', 'application/pdf', invoice);
    expect(service.draft()?.subject).toBe('Votre facture d\'ostéopathie');
    expect(service.draft()?.body).toContain('ci-joint votre facture n° 2027-000012 du 15/01/2027.');
  });

  it('accepte une facture dont le numéro et la date sont inconnus', async () => {
    service.account.set({ email: 'praticien@cabinet.example' } as Microsoft365Account);
    await service.compose(patient, 'le document « Facture »', 'f.pdf', 'AAAA', 'application/pdf', {});
    expect(service.draft()?.subject).toBe('Votre facture d\'ostéopathie');
    expect(service.draft()?.body).toContain('ci-joint votre facture.');
  });

  it('donne le même objet et le même message par SMTP', async () => {
    expect(service.sender()?.via).toBe('smtp');
    await service.compose(patient, 'votre facture', 'f.pdf', 'AAAA', 'application/pdf', invoice);
    expect(service.draft()?.subject).toBe('Votre facture d\'ostéopathie');
    expect(service.draft()?.body).toContain('ci-joint votre facture n° 2027-000012 du 15/01/2027.');
  });

  it('ne change pas les autres documents', async () => {
    await service.compose(patient, 'le document « Radio »', 'r.pdf', 'AAAA');
    expect(service.draft()?.subject).toBe('Le document « Radio »');
  });
});
