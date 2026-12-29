import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** Une ligne de réglage : son nom, la valeur enregistrée, et le bouton qui ouvre son formulaire dessous. */
@Component({
  selector: 'app-setting-row',
  template: `
    <div class="set-row" [class.is-open]="open()">
      <h4 class="set-row-label" [id]="'reglage-' + rowId()">{{ label() }}</h4>
      <div class="set-row-value" [class.is-missing]="missing()">
        <p class="mb-0">{{ value() }}</p>
        <ng-content select="[preview]" />
      </div>
      @if (editable()) {
        <button
          type="button"
          class="set-row-action"
          [id]="'reglage-bouton-' + rowId()"
          [attr.aria-expanded]="expandable() ? open() : null"
          [attr.aria-label]="(open() ? 'Fermer' : action()) + ' : ' + label()"
          (click)="toggled.emit()">{{ open() ? 'Fermer' : action() }}</button>
      }
    </div>
    @if (open()) {
      <div class="set-editor" role="group" [attr.aria-labelledby]="'reglage-' + rowId()"><ng-content /></div>
    }
  `,
  styleUrl: './settings-blocks.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SettingRowComponent {
  readonly rowId = input.required<string>();
  readonly label = input.required<string>();
  readonly value = input('');
  readonly missing = input(false);
  readonly open = input(false);
  readonly editable = input(true);
  readonly expandable = input(true);
  readonly action = input('Modifier');
  readonly toggled = output();
}
