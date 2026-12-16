import { ChangeDetectionStrategy, Component, DOCUMENT, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { ApiService } from './core/api.service';
import { ThemeService } from './core/theme.service';

// Le titre de l'onglet vient des routes (title) via AppTitleStrategy : « Patients - OsteoSoft ».
// Instance de démonstration (marqueur côté serveur) : bandeau permanent en haut de chaque écran,
// connexion comprise ; il n'a pas de bouton de fermeture.
@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  templateUrl: './app.html',
  styleUrl: './app.scss'
})
export class App {
  readonly demoInstance = signal(false);
  private readonly document = inject(DOCUMENT);

  constructor() {
    inject(ThemeService).init();
    inject(ApiService).getSetupStatus().then((status) => {
      if (!status.demoInstance) return;
      // Réserve la hauteur du bandeau aux écrans qui occupent toute la hauteur de la fenêtre.
      this.document.documentElement.classList.add('demo-instance');
      this.demoInstance.set(true);
    }, () => undefined);
  }
}
