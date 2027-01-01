import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, forwardRef, inject, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

import { invoiceColors } from '../../core/pdf-builder.service';

/** Couleurs prêtes : assez foncées pour rester lisibles en texte sur la facture. Vide : noir et gris d'origine. */
export const INVOICE_COLOR_PRESETS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'Gris' },
  { value: '#4a5a68', label: 'Ardoise' },
  { value: '#1f4e79', label: 'Bleu nuit' },
  { value: '#0e7c8f', label: 'Bleu canard' },
  { value: '#2f6f4f', label: 'Vert' },
  { value: '#6b3f69', label: 'Prune' },
  { value: '#8c2f39', label: 'Bordeaux' },
  { value: '#a84b25', label: 'Terracotta' }
];

let nextId = 0;

/** Couleur des factures : quelques couleurs prêtes, une couleur libre derrière un bouton, et un aperçu. */
@Component({
  selector: 'app-invoice-color-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => InvoiceColorFieldComponent), multi: true }],
  host: { class: 'd-block' },
  template: `
    <div class="form-label" [id]="id + '-label'">Couleur des factures</div>
    <div class="choices" role="radiogroup" [attr.aria-labelledby]="id + '-label'" [attr.aria-describedby]="id + '-hint'">
      @for (preset of presets; track preset.value) {
        <label class="choice" [class.selected]="!custom() && value() === preset.value">
          <input type="radio" class="visually-hidden" [name]="id" [value]="preset.value" [checked]="!custom() && value() === preset.value"
            (change)="choosePreset(preset.value)" (blur)="onTouched()" />
          <span class="swatch" [style.background-color]="preset.value || '#dcdcdc'"></span>{{ preset.label }}
        </label>
      }
    </div>
    <div class="d-flex flex-wrap align-items-center gap-2 mt-2">
      <button id="office-invoice-color-other" type="button" class="btn btn-sm btn-outline-secondary" [attr.aria-expanded]="custom()" (click)="openCustom()">Autre couleur…</button>
      @if (custom()) {
        <input #picker id="office-invoice-color" type="color" class="form-control form-control-color" aria-label="Votre couleur"
          [value]="value() || '#dcdcdc'" (input)="setValue($any($event.target).value)" (blur)="onTouched()" />
        <span class="small text-secondary">Cliquez sur le carré pour changer la couleur.</span>
      }
    </div>
    <div class="preview" aria-hidden="true">
      <strong [style.color]="colors().heading">Nom du cabinet</strong>
      <div class="band" [style.background-color]="colors().fill" [style.color]="colors().onFill"><span>Prestation</span><span>Montant</span></div>
      <div class="line"><span>Séance d'ostéopathie</span><span>60,00 €</span></div>
      <div class="total" [style.background-color]="colors().pill" [style.color]="colors().heading"><span>Total</span><span>60,00 €</span></div>
    </div>
    <div [id]="id + '-hint'" class="form-text">S'applique aux prochaines factures. Les PDF déjà enregistrés ne changent pas.</div>
  `,
  // Aperçu sur fond blanc dans les deux thèmes, comme la facture.
  styles: `
    .choices { display: flex; flex-wrap: wrap; gap: 8px; }
    .choice { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 4px 12px 4px 8px; border: 1px solid var(--bs-border-color); border-radius: 8px; cursor: pointer; }
    .choice.selected { border-color: var(--bs-primary); box-shadow: inset 0 0 0 1px var(--bs-primary); font-weight: 600; }
    .choice:focus-within { outline: 2px solid var(--bs-primary); outline-offset: 2px; }
    .swatch { width: 24px; height: 24px; border: 1px solid rgb(0 0 0 / 20%); border-radius: 50%; }
    .preview { max-width: 340px; margin-top: 12px; padding: 12px; background: #fff; color: #000; border: 1px solid var(--bs-border-color); border-radius: 8px; font-size: 0.8125rem; }
    .band, .line, .total { display: flex; justify-content: space-between; padding: 4px 10px; }
    .band { margin-top: 8px; border-radius: 6px; font-weight: 600; }
    .total { width: 60%; margin-left: auto; border-radius: 6px; font-weight: 600; }
  `
})
export class InvoiceColorFieldComponent implements ControlValueAccessor {
  readonly presets = INVOICE_COLOR_PRESETS;
  readonly id = `invoice-color-${nextId++}`;
  readonly value = signal('');
  readonly custom = signal(false);
  readonly colors = computed(() => {
    const { fill, onFill, heading, pill } = invoiceColors(this.value());
    const css = (color: number[]): string => `rgb(${color.join(', ')})`;
    return { fill: css(fill), onFill: css(onFill), heading: css(heading), pill: css(pill) };
  });
  private readonly injector = inject(Injector);
  private readonly picker = viewChild<ElementRef<HTMLInputElement>>('picker');
  private onChange: (value: string) => void = () => {};
  onTouched: () => void = () => {};

  writeValue(value: string | null): void {
    const color = (value ?? '').toLowerCase();
    this.value.set(color);
    this.custom.set(!this.presets.some((preset) => preset.value === color));
  }

  registerOnChange(fn: (value: string) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }

  setValue(value: string): void {
    this.value.set(value);
    this.onChange(value);
  }

  choosePreset(value: string): void {
    this.custom.set(false);
    this.setValue(value);
  }

  /** Ouvre tout de suite le sélecteur du navigateur, en partant de la couleur en cours. */
  openCustom(): void {
    this.custom.set(true);
    afterNextRender(() => {
      const field = this.picker()?.nativeElement;
      field?.focus();
      field?.click();
    }, { injector: this.injector });
  }
}
