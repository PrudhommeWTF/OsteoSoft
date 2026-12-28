import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** Codes de secours, montrés une seule fois : à imprimer ou à ranger. */
@Component({
  selector: 'app-recovery-codes',
  template: `
    <div class="alert alert-warning" role="alert">
      <h4 class="h6">Vos codes de secours</h4>
      <p class="small mb-2">
        Chacun permet de vous connecter une fois si vous n’avez plus votre téléphone ou votre clé. Ils ne seront plus jamais affichés :
        imprimez-les ou rangez-les dans un endroit sûr, hors de l’ordinateur.
      </p>
      <ul class="list-unstyled font-monospace mb-3 row row-cols-2 g-1">
        @for (code of codes(); track code) {
          <li class="col">{{ code }}</li>
        }
      </ul>
      <div class="d-flex flex-wrap gap-2">
        <button type="button" class="btn btn-sm btn-outline-secondary" (click)="print()">Imprimer</button>
        <button type="button" class="btn btn-sm btn-primary" (click)="done.emit()">J’ai rangé mes codes</button>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class RecoveryCodesComponent {
  readonly codes = input.required<string[]>();
  readonly done = output<void>();

  print(): void {
    window.print();
  }
}
