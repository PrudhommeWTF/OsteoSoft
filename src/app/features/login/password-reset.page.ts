import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';

import { ApiService } from '../../core/api.service';

/** Même règle que le serveur : 12 caractères, une majuscule, une minuscule, un chiffre, un caractère spécial. */
const STRONG_PASSWORD = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9])\S{12,256}$/;

/**
 * « Mot de passe oublié » (demande d'un lien) et « Choisir un mot de passe » (lien reçu par
 * e-mail, oubli ou invitation). Le jeton est lu dans le fragment de l'adresse puis effacé de la
 * barre d'adresse et de l'historique ; il n'est jamais envoyé ailleurs qu'à l'API.
 */
@Component({
  selector: 'app-password-reset-page',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './password-reset.page.html',
  styleUrl: './login.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PasswordResetPage {
  private readonly api = inject(ApiService);
  private readonly formBuilder = inject(FormBuilder);
  private readonly route = inject(ActivatedRoute);

  readonly mode: 'request' | 'choose' = this.route.snapshot.data['mode'] === 'choose' ? 'choose' : 'request';
  readonly token: string;
  readonly isInvitation: boolean;

  readonly isSubmitting = signal(false);
  readonly sentMessage = signal('');
  readonly errorMessage = signal('');
  readonly done = signal(false);
  readonly username = signal('');

  readonly requestForm = this.formBuilder.nonNullable.group({ identifier: ['', [Validators.required]] });
  readonly chooseForm = this.formBuilder.nonNullable.group({
    password: ['', [Validators.required, Validators.pattern(STRONG_PASSWORD)]],
    confirmation: ['', [Validators.required]]
  });

  constructor() {
    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    this.isInvitation = fragment.has('invitation');
    this.token = fragment.get('invitation') ?? fragment.get('jeton') ?? '';
    if (window.location.hash) {
      history.replaceState(history.state, '', window.location.pathname);
    }
    if (this.mode === 'choose' && !this.token) {
      this.errorMessage.set('Ce lien est incomplet. Ouvrez le lien reçu par e-mail tel quel, ou faites une nouvelle demande.');
    }
  }

  get title(): string {
    if (this.mode === 'request') return 'Mot de passe oublié';
    return this.isInvitation ? 'Bienvenue : choisissez votre mot de passe' : 'Choisissez un nouveau mot de passe';
  }

  async request(): Promise<void> {
    if (this.isSubmitting()) return;
    if (this.requestForm.invalid) {
      this.requestForm.markAllAsTouched();
      document.getElementById('identifier')?.focus();
      return;
    }
    this.isSubmitting.set(true);
    this.errorMessage.set('');
    try {
      this.sentMessage.set(await this.api.requestPasswordReset(this.requestForm.getRawValue().identifier.trim()));
    } catch (error) {
      this.errorMessage.set(this.apiMessage(error, 'La demande n’a pas pu être envoyée. Réessayez dans un instant.'));
    } finally {
      this.isSubmitting.set(false);
    }
  }

  get mismatch(): boolean {
    const { password, confirmation } = this.chooseForm.getRawValue();
    return this.chooseForm.controls.confirmation.touched && password !== confirmation;
  }

  async choose(): Promise<void> {
    if (this.isSubmitting() || !this.token) return;
    const { password, confirmation } = this.chooseForm.getRawValue();
    if (this.chooseForm.invalid || password !== confirmation) {
      this.chooseForm.markAllAsTouched();
      document.getElementById(this.chooseForm.controls.password.invalid ? 'new-password' : 'new-password-confirmation')?.focus();
      return;
    }
    this.isSubmitting.set(true);
    this.errorMessage.set('');
    try {
      const result = await this.api.confirmPasswordReset(this.token, password);
      this.username.set(result.username);
      this.done.set(true);
    } catch (error) {
      this.errorMessage.set(this.apiMessage(error, 'Le mot de passe n’a pas pu être enregistré. Réessayez.'));
    } finally {
      this.isSubmitting.set(false);
    }
  }

  private apiMessage(error: unknown, fallback: string): string {
    return error instanceof HttpErrorResponse ? String(error.error?.message ?? '').trim() || fallback : fallback;
  }
}
