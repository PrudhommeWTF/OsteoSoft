import { Injectable, signal } from '@angular/core';

export type TopbarAction = {
  id: string;
  label: string;
  icon?: string;
  btnClass: string;
  disabled?: () => boolean;
  loading?: () => boolean;
  loadingLabel?: string;
  onClick: () => void;
};

export type AppointmentPrefill = { id: number; fullName: string; phone: string };

@Injectable({ providedIn: 'root' })
export class TopbarService {
  readonly actions = signal<TopbarAction[]>([]);
  readonly pageTitle = signal<string>('');
  readonly pageSubtitle = signal<string>('');
  /** Incremented each time the topbar "Nouveau RDV" is clicked. Pages listen via effect. */
  readonly openCreateAppointmentRequest = signal<number>(0);
  /** Patient à présélectionner à la prochaine ouverture de la fenêtre « Nouveau rendez-vous ». */
  private appointmentPrefill: AppointmentPrefill | null = null;

  /** Demande l'ouverture de la fenêtre « Nouveau rendez-vous », éventuellement pour un patient donné. */
  requestNewAppointment(prefill?: AppointmentPrefill): void {
    this.appointmentPrefill = prefill ?? null;
    this.openCreateAppointmentRequest.update((n) => n + 1);
  }

  /** Lit puis efface le patient présélectionné (usage unique). */
  consumeAppointmentPrefill(): AppointmentPrefill | null {
    const prefill = this.appointmentPrefill;
    this.appointmentPrefill = null;
    return prefill;
  }

  set(actions: TopbarAction[]): void {
    this.actions.set(actions);
  }

  clear(): void {
    this.actions.set([]);
  }

  setPage(title: string, subtitle?: string): void {
    this.pageTitle.set(title);
    this.pageSubtitle.set(subtitle ?? '');
  }

  clearPage(): void {
    this.pageTitle.set('');
    this.pageSubtitle.set('');
  }
}
