import { AfterViewInit, Directive, ElementRef, inject } from '@angular/core';

/**
 * Place le curseur dans le champ dès son apparition (ouverture d'une fenêtre,
 * changement d'étape), pour que l'utilisateur puisse taper sans cliquer.
 *
 *   <input type="search" appAutofocus />
 */
@Directive({
  selector: '[appAutofocus]',
  standalone: true
})
export class AutofocusDirective implements AfterViewInit {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);

  ngAfterViewInit(): void {
    // Sur écran tactile, le focus ouvrirait le clavier virtuel et masquerait la moitié de l'écran.
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) return;
    // Différé d'un tick : l'élément peut être inséré pendant une animation d'ouverture.
    setTimeout(() => this.el.nativeElement.focus({ preventScroll: true }), 0);
  }
}
