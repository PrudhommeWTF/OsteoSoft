import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';

import { ApiService } from '../../core/api.service';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { PatientEmailService } from '../../core/patient-email.service';

/** Fenêtre d'envoi d'un document au patient ; le brouillon vient de PatientEmailService. */
@Component({
  selector: 'app-send-email-dialog',
  imports: [DialogFocusDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (email.draft(); as draft) {
      <div class="modal fade show d-block" role="dialog" aria-modal="true" aria-labelledby="send-email-title" appDialogFocus (dialogEscape)="close()">
        <div class="modal-dialog modal-lg modal-dialog-scrollable">
          <form class="modal-content" novalidate (submit)="$event.preventDefault(); send()">
            <div class="modal-header">
              <h3 id="send-email-title" class="modal-title h5 mb-0">Envoyer par e-mail</h3>
              <button type="button" class="btn-close" aria-label="Fermer" (click)="close()"></button>
            </div>
            <div class="modal-body">
              @if (sentFrom()) {
                <div class="alert alert-success mb-0" role="status">
                  <i class="fa-solid fa-circle-check me-2" aria-hidden="true"></i>E-mail envoyé depuis {{ sentFrom() }}. {{ sentNote() }}
                </div>
              } @else {
                <p class="text-body-secondary small">Envoyé depuis {{ email.sender()?.email }}, {{ email.sender()?.via === 'smtp' ? 'par votre serveur d\'envoi (SMTP)' : 'avec Microsoft 365' }}.</p>
                <div class="mb-3">
                  <label class="form-label" for="send-email-to">Destinataire</label>
                  <input id="send-email-to" type="email" class="form-control" required autocomplete="off" spellcheck="false"
                    [value]="to()" (input)="to.set($any($event.target).value)" />
                  @if (!draft.to) {
                    <div class="form-text">Aucune adresse e-mail n'est enregistrée dans le dossier du patient.</div>
                  }
                </div>
                <div class="mb-3">
                  <label class="form-label" for="send-email-subject">Objet</label>
                  <input id="send-email-subject" type="text" class="form-control" required maxlength="200"
                    [value]="subject()" (input)="subject.set($any($event.target).value)" />
                </div>
                <div class="mb-3">
                  <label class="form-label" for="send-email-body">Message</label>
                  <textarea id="send-email-body" class="form-control" rows="7" maxlength="10000"
                    [value]="body()" (input)="body.set($any($event.target).value)"></textarea>
                  <div class="form-text">L'en-tête du cabinet, la liste des pièces jointes et votre signature sont ajoutés à l'envoi.</div>
                </div>
                <p class="mb-2">
                  @for (attachment of draft.attachments; track attachment.fileName) {
                    <span class="badge text-bg-light border me-1"><i class="fa-solid fa-paperclip me-1" aria-hidden="true"></i>{{ attachment.fileName }}</span>
                  }
                </p>
                <p class="text-body-secondary small mb-0">
                  Un e-mail n'est pas chiffré : n'envoyez un document de santé qu'à l'adresse choisie par le patient, avec son accord.
                </p>
                @if (error()) {
                  <div class="alert alert-danger mt-3 mb-0" role="alert">{{ error() }}</div>
                }
              }
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" (click)="close()">{{ sentFrom() ? 'Fermer' : 'Annuler' }}</button>
              @if (!sentFrom()) {
                <button type="submit" class="btn btn-primary" [disabled]="isSending()" [attr.aria-busy]="isSending()">
                  <i class="fa-solid fa-paper-plane me-1" aria-hidden="true"></i>{{ isSending() ? 'Envoi…' : 'Envoyer' }}
                </button>
              }
            </div>
          </form>
        </div>
      </div>
      <div class="modal-backdrop fade show" aria-hidden="true"></div>
    }
  `
})
export class SendEmailDialogComponent {
  readonly email = inject(PatientEmailService);
  private readonly api = inject(ApiService);

  readonly to = signal('');
  readonly subject = signal('');
  readonly body = signal('');
  readonly isSending = signal(false);
  readonly error = signal('');
  readonly sentFrom = signal('');
  readonly sentNote = signal('');

  constructor() {
    void this.email.refresh();
    // Chaque nouveau brouillon réinitialise le formulaire.
    effect(() => {
      const draft = this.email.draft();
      this.to.set(draft?.to ?? '');
      this.subject.set(draft?.subject ?? '');
      this.body.set(draft?.body ?? '');
      this.error.set('');
      this.sentFrom.set('');
    });
  }

  close(): void {
    if (!this.isSending()) this.email.draft.set(null);
  }

  async send(): Promise<void> {
    const draft = this.email.draft();
    if (!draft || this.isSending()) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.to().trim())) {
      this.error.set('Saisissez l\'adresse e-mail du destinataire, par exemple prenom.nom@exemple.fr.');
      return;
    }
    if (!this.subject().trim()) {
      this.error.set('Saisissez l\'objet de l\'e-mail.');
      return;
    }
    this.isSending.set(true);
    this.error.set('');
    try {
      const result = await this.api.sendPatientEmail(draft.patientId, {
        to: this.to().trim(), subject: this.subject().trim(), body: this.body(), attachments: draft.attachments
      });
      this.sentFrom.set(result.from || 'votre boîte');
      // SMTP ne range rien dans « Éléments envoyés » : seule la copie demandée en tient lieu.
      this.sentNote.set(result.via !== 'smtp' ? 'Il est dans vos éléments envoyés.'
        : this.email.smtpAccount()?.copyToSelf ? 'Une copie vous a été adressée.' : '');
    } catch (err: unknown) {
      const failure = (err as { error?: { message?: string; code?: string } })?.error;
      this.error.set(failure?.message ?? 'L\'e-mail n\'a pas pu être envoyé. Réessayez.');
      if (failure?.code === 'reconnect' || failure?.code === 'not_connected' || failure?.code === 'not_configured') void this.email.refresh();
    } finally {
      this.isSending.set(false);
    }
  }
}
