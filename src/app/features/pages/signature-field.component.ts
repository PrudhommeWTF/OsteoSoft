import { ChangeDetectionStrategy, Component, ElementRef, computed, forwardRef, input, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
/** Formats que la facture PDF sait imprimer (une signature importée peut être dans un autre). */
const PRINTABLE_IMAGE = /^data:image\/(png|jpe?g|gif|bmp|webp);base64,/i;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** 600 points sur le plus grand côté : 300 points par pouce dans le cadre de 5 cm de la facture. */
const MAX_SIDE = 600;

/**
 * Signature d'un praticien : une image (aperçu, remplacer, retirer) ou, à défaut, un texte.
 * L'image choisie est redessinée avant d'être enregistrée : poids réduit, orientation de la photo
 * appliquée, et rien d'autre que des points (ni métadonnées, ni contenu caché).
 */
@Component({
  selector: 'app-signature-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => SignatureFieldComponent), multi: true }],
  host: { class: 'd-block', role: 'group', 'aria-label': 'Signature' },
  template: `
    @if (isFile()) {
      @if (unusable()) {
        <p class="small text-danger mb-2">Cette signature ne peut pas s'imprimer sur vos factures. Remplacez-la par une image PNG ou JPEG.</p>
      } @else {
        <img class="signature-preview" [src]="value()" alt="Aperçu de la signature" (error)="broken.set(true)" />
      }
    } @else {
      <textarea
        [id]="inputId()" autocomplete="off" class="form-control mb-2" rows="3" aria-label="Signature en texte"
        placeholder="Choisissez une image, ou écrivez un texte…" [value]="value()" (input)="setValue($any($event.target).value)" (blur)="onTouched()"
      ></textarea>
    }
    <input #file type="file" class="d-none" [accept]="accept" aria-label="Fichier de la signature" (change)="onFile($event)" />
    <div class="d-flex flex-wrap gap-2">
      <button #choose type="button" class="btn btn-sm btn-outline-primary" [disabled]="reading()" (click)="file.click()">
        {{ isFile() ? 'Remplacer l\\'image' : 'Choisir une image' }}
      </button>
      @if (isFile()) {
        <button type="button" class="btn btn-sm btn-outline-secondary" (click)="remove()">Retirer la signature</button>
      }
    </div>
    <p class="small text-secondary mt-2 mb-0">Image PNG, JPEG ou WebP, 10 Mo maximum.</p>
    <p class="small mt-1 mb-0" role="status">{{ message() }}</p>
    @if (error()) { <p class="small text-danger mt-1 mb-0" role="alert">{{ error() }}</p> }
  `,
  // Fond blanc dans les deux thèmes : l'aperçu ressemble à la facture, et un trait noir reste lisible.
  styles: `.signature-preview { display: block; max-width: 100%; height: 120px; object-fit: contain; padding: 8px; margin-bottom: 8px; background: #fff; border: 1px solid var(--bs-border-color); border-radius: 8px; }`
})
export class SignatureFieldComponent implements ControlValueAccessor {
  readonly inputId = input.required<string>();
  readonly accept = ACCEPTED_TYPES.join(',');
  readonly value = signal('');
  readonly broken = signal(false);
  readonly reading = signal(false);
  readonly message = signal('');
  readonly error = signal('');
  readonly isFile = computed(() => /^data:/i.test(this.value()));
  readonly unusable = computed(() => this.broken() || !PRINTABLE_IMAGE.test(this.value()));
  private readonly chooseButton = viewChild.required<ElementRef<HTMLButtonElement>>('choose');
  private onChange: (value: string) => void = () => {};
  onTouched: () => void = () => {};

  writeValue(value: string | null): void {
    this.value.set(value ?? '');
    this.broken.set(false);
    this.message.set('');
    this.error.set('');
  }

  registerOnChange(fn: (value: string) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }

  setValue(value: string): void {
    this.writeValue(value);
    this.onChange(value);
  }

  remove(): void {
    this.setValue('');
    this.message.set('Signature retirée. Enregistrez pour confirmer.');
    this.chooseButton().nativeElement.focus();
  }

  async onFile(event: Event): Promise<void> {
    const field = event.target as HTMLInputElement;
    const file = field.files?.[0];
    field.value = '';
    if (!file) {
      return;
    }
    this.message.set('');
    this.error.set('');
    if (!ACCEPTED_TYPES.includes(file.type)) {
      this.error.set('Ce fichier n\'est pas une image PNG, JPEG ou WebP. La signature n\'a pas changé.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      this.error.set('Cette image est trop lourde (10 Mo maximum). La signature n\'a pas changé.');
      return;
    }
    this.reading.set(true);
    try {
      this.setValue(await redraw(file));
      this.message.set('Nouvelle image prête. Enregistrez pour la garder.');
    } catch {
      this.error.set('Cette image est illisible. Essayez avec un autre fichier. La signature n\'a pas changé.');
    } finally {
      this.reading.set(false);
    }
  }
}

async function redraw(file: File): Promise<string> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('CANVAS_UNAVAILABLE');
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  // Le PNG garde la transparence ; une photo JPEG reste en JPEG, plus légère.
  return file.type === 'image/jpeg' ? canvas.toDataURL('image/jpeg', 0.92) : canvas.toDataURL('image/png');
}
