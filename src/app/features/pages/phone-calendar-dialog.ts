import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, Injector, OnInit, afterNextRender, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { ApiService } from '../../core/api.service';
import { PhoneCalendar } from '../../core/api.types';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';

/** « Sur mon téléphone » : fichier .ics de ses rendez-vous, et lien privé qui se met à jour seul. */
@Component({
  selector: 'app-phone-calendar-dialog',
  standalone: true,
  imports: [DatePipe, FormsModule, RouterLink, DialogFocusDirective],
  templateUrl: './phone-calendar-dialog.html',
  styleUrl: './agenda.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PhoneCalendarDialog implements OnInit {
  private readonly api = inject(ApiService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly closed = output<void>();

  readonly state = signal<PhoneCalendar | null>(null);
  readonly showInitials = signal(false);
  readonly password = signal('');
  /** Adresse du lien qui vient d'être créé : le serveur ne la redonne jamais. */
  readonly createdUrl = signal('');
  readonly copied = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');

  async ngOnInit(): Promise<void> {
    await this.run(async () => {
      const state = await this.api.getPhoneCalendar();
      this.state.set(state);
      this.showInitials.set(state.link?.showInitials ?? false);
    }, 'Impossible de lire vos réglages. Fermez cette fenêtre et réessayez.');
  }

  close(): void {
    if (this.busy()) return;
    if (this.createdUrl() && !this.copied()
      && !window.confirm('Fermer sans avoir copié le lien ?\n\nIl ne sera plus affiché. Il faudra en créer un autre.')) return;
    this.closed.emit();
  }

  download(): Promise<void> {
    return this.run(async () => {
      const url = URL.createObjectURL(await this.api.downloadPhoneCalendar(this.showInitials()));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'agenda-osteosoft.ics';
      anchor.click();
      URL.revokeObjectURL(url);
    }, 'Le téléchargement a échoué. Réessayez.');
  }

  async createLink(): Promise<void> {
    if (!this.password()) {
      this.error.set('Tapez votre mot de passe pour créer le lien.');
      return;
    }
    if (this.state()?.link && !window.confirm('Créer un nouveau lien ?\n\nL\'ancien cessera de marcher sur les téléphones où il est installé.')) return;
    await this.run(async () => {
      const { url, link } = await this.api.createPhoneCalendarLink(this.password(), this.showInitials());
      this.password.set('');
      this.copied.set(false);
      this.createdUrl.set(url);
      this.state.update((state) => state && { ...state, link });
      this.focusAfterRender('#phone-calendar-url');
    }, 'Le lien n\'a pas été créé. Réessayez.');
  }

  async removeLink(): Promise<void> {
    if (!window.confirm('Supprimer le lien ?\n\nVos rendez-vous ne seront plus mis à jour sur les téléphones où il est installé.')) return;
    await this.run(async () => {
      await this.api.removePhoneCalendarLink();
      this.createdUrl.set('');
      this.state.update((state) => state && { ...state, link: null });
      this.focusAfterRender('#phone-calendar-link-title');
    }, 'Le lien n\'a pas été supprimé. Réessayez.');
  }

  async copy(field: HTMLInputElement): Promise<void> {
    field.select();
    try {
      await navigator.clipboard.writeText(this.createdUrl());
      this.copied.set(true);
    } catch {
      this.error.set('La copie automatique est bloquée. L\'adresse est sélectionnée : copiez-la vous-même.');
    }
  }

  /** Le bouton cliqué vient de disparaître : sans cela, le focus sortirait de la fenêtre. */
  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), { injector: this.injector });
  }

  private async run(action: () => Promise<void>, failure: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await action();
    } catch (error) {
      const message = error instanceof HttpErrorResponse ? error.error?.message : null;
      this.error.set(typeof message === 'string' ? message : failure);
    } finally {
      this.busy.set(false);
    }
  }
}
