import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { startRegistration } from '@simplewebauthn/browser';

import { ApiService } from '../../core/api.service';
import { MfaEnrollResult } from '../../core/api.types';

/** Les navigateurs n'acceptent les passkeys qu'en HTTPS ou sur localhost (contexte sécurisé). */
export const passkeysUsable = (): boolean => window.isSecureContext && typeof window.PublicKeyCredential === 'function';

export const apiMessage = (error: unknown, fallback: string): string =>
  error instanceof HttpErrorResponse ? String(error.error?.message ?? '').trim() || fallback : fallback;

/**
 * Activation d'une méthode de double authentification : application (QR code + clé, confirmée
 * par un premier code) ou passkey. Dans le profil (session ouverte) ou pendant la connexion
 * quand le cabinet l'impose (pendingToken).
 */
@Component({
  selector: 'app-mfa-enroll',
  templateUrl: './mfa-enroll.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class MfaEnrollComponent {
  private readonly api = inject(ApiService);

  readonly pendingToken = input<string | undefined>(undefined);
  readonly showTotp = input(true);
  /** Profil : mot de passe actuel, exigé par le serveur pour ajouter une méthode. */
  readonly password = input('');
  readonly enrolled = output<MfaEnrollResult>();

  readonly passkeysUsable = passkeysUsable();
  readonly totpSetup = signal<{ secret: string; qrDataUrl: string } | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');

  async startTotp(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const setup = await this.api.startTotp(this.pendingToken(), this.password());
      this.totpSetup.set({ secret: setup.secret, qrDataUrl: setup.qrDataUrl });
    } catch (error) {
      this.error.set(apiMessage(error, 'L’activation n’a pas pu commencer. Réessayez.'));
    } finally {
      this.busy.set(false);
    }
  }

  async confirmTotp(code: string): Promise<void> {
    if (!/^\d{6}$/.test(code.replace(/\s+/g, ''))) {
      this.error.set('Saisissez les 6 chiffres affichés par l’application.');
      return;
    }
    this.busy.set(true);
    this.error.set('');
    try {
      const result = await this.api.confirmTotp(code.replace(/\s+/g, ''), this.pendingToken());
      this.totpSetup.set(null);
      this.enrolled.emit(result);
    } catch (error) {
      this.error.set(apiMessage(error, 'Code refusé. Réessayez avec le code suivant.'));
    } finally {
      this.busy.set(false);
    }
  }

  async addPasskey(name: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const options = await this.api.passkeyRegisterOptions(this.pendingToken(), this.password());
      const response = await startRegistration({ optionsJSON: options });
      this.enrolled.emit(await this.api.registerPasskey(name.trim(), response, this.pendingToken()));
    } catch (error) {
      this.error.set(error instanceof HttpErrorResponse
        ? apiMessage(error, 'La passkey n’a pas pu être enregistrée.')
        : 'Enregistrement annulé ou impossible sur cet appareil.');
    } finally {
      this.busy.set(false);
    }
  }
}
