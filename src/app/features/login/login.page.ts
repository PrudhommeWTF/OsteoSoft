import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ReactiveFormsModule, Validators, FormBuilder } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { AuthService } from '../../core/auth.service';
import { ApiService } from '../../core/api.service';
import { ConfigService } from '../../core/config.service';

@Component({
  selector: 'app-login-page',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './login.page.html',
  styleUrl: './login.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LoginPage {
  private readonly formBuilder = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  readonly configService = inject(ConfigService);
  private readonly apiService = inject(ApiService);

  readonly isSubmitting = signal(false);
  readonly errorMessage = signal('');
  /** Lien « Mot de passe oublié » : seulement si l'application sait envoyer un e-mail. */
  readonly passwordResetAvailable = signal(false);

  constructor() {
    this.apiService.getPasswordResetAvailable().then(
      (available) => this.passwordResetAvailable.set(available),
      () => this.passwordResetAvailable.set(false)
    );
  }

  readonly form = this.formBuilder.nonNullable.group({
    username: ['', [Validators.required]],
    password: ['', [Validators.required]],
    remember: [true]
  });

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

    if (result !== 'success') {
      this.errorMessage.set(
        result === 'invalid-credentials'
          ? 'Identifiant ou mot de passe incorrect. Vérifiez votre saisie (majuscules comprises) puis réessayez.'
          : result === 'account-locked'
            ? 'Trop d’essais : votre compte est bloqué pour quelques minutes. Patientez un peu puis réessayez.'
            : 'Le logiciel ne répond pas. Vérifiez votre connexion puis réessayez. Si le problème continue, contactez la personne qui a installé OsteoSoft.'
      );
      this.isSubmitting.set(false);
      // Échec : le curseur revient sur le mot de passe, prêt à être ressaisi.
      this.focusField('password', true);
      return;
    }

    if (this.authService.mustChangePassword()) {
      await this.router.navigateByUrl('/mon-profil');
    } else {
      await this.router.navigateByUrl('/');
    }
    this.isSubmitting.set(false);
  }

  private focusField(id: 'username' | 'password', select = false): void {
    const field = document.getElementById(id) as HTMLInputElement | null;
    field?.focus();
    if (select) field?.select();
  }
}
