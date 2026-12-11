import { Injectable, inject, signal } from '@angular/core';

import { ApiService, Microsoft365Account, PatientEmailAttachment } from './api.service';

export interface PatientEmailDraft {
  patientId: number;
  to: string;
  subject: string;
  body: string;
  attachments: PatientEmailAttachment[];
}

/**
 * Envoi d'un document au patient depuis la boîte Microsoft 365 du praticien. Les pages appellent
 * compose() ; la fenêtre d'envoi (SendEmailDialogComponent, dans la coquille) affiche le brouillon.
 */
@Injectable({ providedIn: 'root' })
export class PatientEmailService {
  private readonly api = inject(ApiService);

  /** Compte connecté de l'utilisateur ; null masque les boutons d'envoi. */
  readonly account = signal<Microsoft365Account | null>(null);
  readonly draft = signal<PatientEmailDraft | null>(null);

  async refresh(): Promise<void> {
    try {
      this.account.set((await this.api.getMicrosoft365State()).account);
    } catch {
      this.account.set(null);
    }
  }

  /** @param label ce que le patient reçoit, tel qu'il se lit dans une phrase : « votre facture F-012 ». */
  async compose(patient: { id: number; email?: string | null }, label: string, fileName: string, content: Blob | string, mimeType = 'application/pdf'): Promise<void> {
    const contentBase64 = typeof content === 'string' ? content : await this.blobToBase64(content);
    const signature = this.account()?.displayName ?? '';
    this.draft.set({
      patientId: patient.id,
      to: patient.email ?? '',
      subject: label.charAt(0).toUpperCase() + label.slice(1),
      body: `Bonjour,\n\nVeuillez trouver ci-joint ${label}.\n\nCordialement,\n${signature}`.trimEnd(),
      attachments: [{ fileName, mimeType: mimeType || 'application/octet-stream', contentBase64 }]
    });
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
