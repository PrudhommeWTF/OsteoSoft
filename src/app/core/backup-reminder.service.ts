import { Injectable, computed, inject, signal } from '@angular/core';

import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { backupReminder } from './backup-reminder';

/** Rappel de sauvegarde, partagé entre la cloche et l'accueil. Administrateurs seulement. */
@Injectable({ providedIn: 'root' })
export class BackupReminderService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly text = signal('');

  /** Texte du rappel ; vide : rien à rappeler. */
  readonly notice = computed(() => (this.auth.role() === 'admin' || this.auth.isSuperAdmin() ? this.text() : ''));

  set(lastBackupAt: string | null, frequency: string): void {
    this.text.set(backupReminder(lastBackupAt, frequency));
  }

  /** Relit la date et le délai sur le serveur ; en cas d'échec, le rappel affiché ne change pas. */
  async refresh(): Promise<void> {
    try {
      const settings = await this.api.getGeneralSettings();
      this.set(settings.lastBackupAt ?? null, settings.backupReminderFrequency);
    } catch {
      // Serveur injoignable : on réessaiera à la prochaine ouverture.
    }
  }
}
