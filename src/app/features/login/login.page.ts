import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { startAuthentication } from '@simplewebauthn/browser';
import { ReactiveFormsModule, Validators, FormBuilder } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { AuthService } from '../../core/auth.service';
import { ApiService } from '../../core/api.service';
import { ConfigService } from '../../core/config.service';
import { AuthUser, DemoAccount, MfaEnrollResult } from '../../core/api.types';
import { MfaEnrollComponent, apiMessage, passkeysUsable } from '../mfa/mfa-enroll.component';
import { RecoveryCodesComponent } from '../mfa/recovery-codes.component';

@Component({
  selector: 'app-login-page',
  imports: [ReactiveFormsModule, RouterLink, MfaEnrollComponent, RecoveryCodesComponent],
  templateUrl: './login.page.html',
  styleUrl: './login.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LoginPage {
  private readonly formBuilder = inject(FormBuilder);
  readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  readonly configService = inject(ConfigService);
  private readonly apiService = inject(ApiService);

  readonly isSubmitting = signal(false);
  readonly errorMessage = signal('');
  /** Lien « Mot de passe oublié » : seulement si l'application sait envoyer un e-mail. */
  readonly passwordResetAvailable = signal(false);
  /** Comptes d'exemple : seulement sur une instance de démonstration. */
  readonly demoAccounts = signal<DemoAccount[]>([]);
  readonly passkeysUsable = passkeysUsable();
  readonly useRecoveryCode = signal(false);
  /** Codes de secours de la première activation, montrés avant d'entrer dans le logiciel. */
  readonly recoveryCodes = signal<string[] | null>(null);

  constructor() {
    this.apiService.getPasswordResetAvailable().then(
      (available) => this.passwordResetAvailable.set(available),
      () => this.passwordResetAvailable.set(false)
    );
    this.apiService.getSetupStatus().then((status) => this.demoAccounts.set(status.demoAccounts ?? []), () => undefined);
  }

  readonly form = this.formBuilder.nonNullable.group({
    username: ['', [Validators.required]],
    password: ['', [Validators.required]],
    remember: [true]
  });

  useDemoAccount({ username, password }: DemoAccount): void {
    // Pas de session longue sur un compte d'exemple : on passe souvent de l'un à l'autre.
    this.form.setValue({ username, password, remember: false });
    void this.submit();
  }

  async submit(): Promise<void> {
    if (this.isSubmitting()) {
      return;
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      // Ramener le curseur sur le premier champ à corriger.
      this.focusField(this.form.controls.username.invalid ? 'username' : 'password');
      return;
    }

    this.isSubmitting.set(true);
    this.errorMessage.set('');

    const value = this.form.getRawValue();
    const result = await this.authService.login(value.username, value.password, value.remember);

    if (result === 'mfa-required' || result === 'mfa-enrollment-required') {
      this.isSubmitting.set(false);
      this.useRecoveryCode.set(false);
      setTimeout(() => document.getElementById('mfa-code')?.focus());
      return;
    }

    if (result !== 'success') {
      this.errorMessage.set(
        result === 'invalid-credentials'
          ? 'Identifiant ou mot de passe incorrect. Vérifiez votre saisie (majuscules comprises) puis réessayez. Après 10 essais manqués, la connexion du compte est bloquée 15 minutes.'
          : result === 'account-locked'
            ? 'Trop d’essais : votre compte est bloqué pour quelques minutes. Patientez un peu puis réessayez.'
            : result === 'account-disabled'
              ? 'Ce compte est désactivé. Demandez à l’administrateur du cabinet de le réactiver.'
              : 'Le logiciel ne répond pas. Vérifiez votre connexion puis réessayez. Si le problème continue, contactez la personne qui a installé OsteoSoft.'
      );
      this.isSubmitting.set(false);
      // Échec : le curseur revient sur le mot de passe, prêt à être ressaisi.
      this.focusField('password', true);
      return;
    }

    await this.continueAfterLogin();
    this.isSubmitting.set(false);
  }

  async continueAfterLogin(): Promise<void> {
    this.recoveryCodes.set(null);
    this.authService.pendingMfa.set(null);
    await this.router.navigateByUrl(this.authService.mustChangePassword() ? '/mon-profil' : '/');
  }

  /** Étape 2 : code de l'application ou code de secours. */
  async verifyCode(): Promise<void> {
    const code = (document.getElementById('mfa-code') as HTMLInputElement | null)?.value ?? '';
    const pending = this.authService.pendingMfa();
    if (!pending || this.isSubmitting()) return;
    const method = this.useRecoveryCode() || !pending.methods?.totp ? 'recovery' : 'totp';
    if (!code.trim()) {
      this.errorMessage.set(method === 'totp' ? 'Saisissez le code à 6 chiffres.' : 'Saisissez un code de secours.');
      return;
    }
    this.isSubmitting.set(true);
    this.errorMessage.set('');
    try {
      this.finishLogin(await this.apiService.verifyMfaCode(pending.pendingToken, method, code.trim()));
      await this.continueAfterLogin();
    } catch (error) {
      this.errorMessage.set(apiMessage(error, 'Le logiciel ne répond pas. Réessayez.'));
      document.getElementById('mfa-code')?.focus();
    } finally {
      this.isSubmitting.set(false);
    }
  }

  async usePasskey(): Promise<void> {
    const pending = this.authService.pendingMfa();
    if (!pending || this.isSubmitting()) return;
    this.isSubmitting.set(true);
    this.errorMessage.set('');
    try {
      const options = await this.apiService.passkeyLoginOptions(pending.pendingToken);
      const response = await startAuthentication({ optionsJSON: options });
      this.finishLogin(await this.apiService.passkeyLoginVerify(pending.pendingToken, response));
      await this.continueAfterLogin();
    } catch (error) {
      this.errorMessage.set(apiMessage(error, 'Connexion par passkey annulée ou impossible. Réessayez, ou utilisez un autre moyen.'));
    } finally {
      this.isSubmitting.set(false);
    }
  }

  /** Activation imposée par le cabinet : la session est ouverte, codes de secours à ranger. */
  async onEnrolled(result: MfaEnrollResult): Promise<void> {
    if (!result.user) return;
    const codes = result.recoveryCodes;
    this.recoveryCodes.set(codes);
    this.finishLogin(result.user, Boolean(codes));
    if (!codes) await this.continueAfterLogin();
  }

  cancelMfa(): void {
    this.authService.pendingMfa.set(null);
    this.recoveryCodes.set(null);
    this.errorMessage.set('');
    this.form.controls.password.setValue('');
  }

  /** keepPending : l'écran garde l'étape affichée le temps de montrer les codes de secours. */
  private finishLogin(user: AuthUser, keepPending = false): void {
    const pending = this.authService.pendingMfa();
    this.authService.completeMfaLogin(user);
    if (keepPending && pending) this.authService.pendingMfa.set(pending);
  }

  private focusField(id: 'username' | 'password', select = false): void {
    const field = document.getElementById(id) as HTMLInputElement | null;
    field?.focus();
    if (select) field?.select();
  }
}
