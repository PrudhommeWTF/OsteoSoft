import { NgOptimizedImage } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { HELP_GUIDES } from './help-content';

@Component({
  selector: 'app-help-index-page',
  imports: [NgOptimizedImage, RouterLink],
  template: `
    <section class="help-hero card mb-3 border-0 shadow-sm">
      <div class="card-body p-4 p-lg-5">
        <p class="help-eyebrow mb-2">Aide</p>
        <h2 class="h3 mb-2">Comment utiliser OsteoSoft</h2>
        <p class="text-secondary mb-0">
          Choisissez la page sur laquelle vous avez besoin d’aide&nbsp;: vous y trouverez, étape par étape, comment faire.
        </p>
      </div>
    </section>

    <section class="help-grid" aria-label="Pages d’aide">
      @for (screen of screens; track screen.slug; let screenIndex = $index) {
        <article class="help-card card border-0 shadow-sm">
          <div class="help-card-image">
            <img
              [ngSrc]="screen.screenshot"
              [alt]="'Aperçu de la page ' + screen.title"
              width="2880"
              height="1800"
              decoding="async"
              [priority]="screenIndex === 0"
            />
          </div>

          <div class="card-body p-4">
            <h3 class="h5 mb-2">{{ screen.title }}</h3>

            <p class="text-secondary mb-3">{{ screen.summary }}</p>
            <a class="btn btn-outline-primary btn-sm" [routerLink]="['/aide', screen.slug]" [attr.aria-label]="'Lire l’aide\u00a0: ' + screen.title">
              Lire l’aide<i class="fa-solid fa-arrow-right ms-2" aria-hidden="true"></i>
            </a>
          </div>
        </article>
      }
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
      }

      .help-hero {
        background:
          radial-gradient(circle at top right, color-mix(in srgb, var(--bs-primary) 12%, transparent), transparent 46%),
          radial-gradient(circle at bottom left, color-mix(in srgb, var(--ok) 12%, transparent), transparent 42%),
          var(--bs-body-bg);
      }

      .help-eyebrow {
        text-transform: uppercase;
        letter-spacing: 0.08em;
        font-size: 0.75rem;
        color: var(--bs-primary);
        font-weight: 700;
      }

      .help-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
        gap: 1rem;
      }

      .help-card {
        overflow: hidden;
        border-radius: 1rem;
        display: flex;
        flex-direction: column;
      }

      .help-card-image {
        background: var(--surface-2);
        border-bottom: 1px solid var(--border);
      }

      .help-card-image img {
        display: block;
        width: 100%;
        height: auto;
        object-fit: cover;
      }

    `
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HelpIndexPage {
  readonly screens = HELP_GUIDES;
}
