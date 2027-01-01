import { Injectable, computed, inject, signal } from '@angular/core';

import { ApiService, Microsoft365Account, PatientEmailAttachment, SmtpAccount } from './api.service';

export interface PatientEmailDraft {
  patientId: number;
  to: string;
  subject: string;
  body: string;
  attachments: PatientEmailAttachment[];
}

/** Facture jointe : son numéro et sa date sont écrits dans le message, l'objet étant le même pour toutes. */
export interface PatientEmailInvoice {
  invoiceNumber?: string;
  issuedAt?: string;
}

/** Objet des factures envoyées avec Microsoft 365. */
export const INVOICE_EMAIL_SUBJECT = 'Votre facture d\'ostéopathie';

/**
 * Envoi d'un document au patient depuis la boîte du praticien (Microsoft 365, sinon SMTP). Les pages appellent
 * compose() ; la fenêtre d'envoi (SendEmailDialogComponent, dans la coquille) affiche le brouillon.
 */
@Injectable({ providedIn: 'root' })
export class PatientEmailService {
  private readonly api = inject(ApiService);

  /** Compte Microsoft 365 connecté de l'utilisateur. */
  readonly account = signal<Microsoft365Account | null>(null);
  /** Boîte d'envoi SMTP de l'utilisateur, utilisée quand Microsoft 365 n'est pas connecté. */
  readonly smtpAccount = signal<SmtpAccount | null>(null);
  /** Boîte qui enverra, comme le serveur la choisit ; null masque les boutons d'envoi. */
  readonly sender = computed(() => {
    const microsoft = this.account();
    if (microsoft) return { email: microsoft.email, via: 'microsoft365' as const };
    const smtp = this.smtpAccount();
    return smtp ? { email: smtp.email, via: 'smtp' as const } : null;
  });
  readonly draft = signal<PatientEmailDraft | null>(null);

  async refresh(): Promise<void> {
    const [microsoft, smtp] = await Promise.allSettled([this.api.getMicrosoft365State(), this.api.getSmtpAccount()]);
    this.account.set(microsoft.status === 'fulfilled' ? microsoft.value.account : null);
    this.smtpAccount.set(smtp.status === 'fulfilled' ? smtp.value.account : null);
  }

  /**
   * @param label ce que le patient reçoit, tel qu'il se lit dans une phrase : « votre facture F-012 ».
   * @param invoice à donner quand le document est une facture ; sans effet sur un envoi par SMTP.
   */
  async compose(patient: { id: number; email?: string | null }, label: string, fileName: string, content: Blob | string, mimeType = 'application/pdf', invoice?: PatientEmailInvoice): Promise<void> {
    const contentBase64 = typeof content === 'string' ? content : await this.blobToBase64(content);
    const microsoftInvoice = invoice && this.sender()?.via === 'microsoft365' ? invoice : null;
    const described = microsoftInvoice ? this.describeInvoice(microsoftInvoice) : label;
    this.draft.set({
      patientId: patient.id,
      to: patient.email ?? '',
      subject: microsoftInvoice ? INVOICE_EMAIL_SUBJECT : label.charAt(0).toUpperCase() + label.slice(1),
      body: `Bonjour,\n\nVeuillez trouver ci-joint ${described}.`,
      attachments: [{ fileName, mimeType: mimeType || 'application/octet-stream', contentBase64 }]
    });
  }

  private describeInvoice({ invoiceNumber, issuedAt }: PatientEmailInvoice): string {
    const date = new Date(issuedAt ?? '');
    return 'votre facture'
      + (invoiceNumber ? ` n° ${invoiceNumber}` : '')
      + (Number.isNaN(date.getTime()) ? '' : ` du ${new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)}`);
  }

  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
}
