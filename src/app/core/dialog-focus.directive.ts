import { AfterViewInit, Directive, ElementRef, OnDestroy, inject, output } from '@angular/core';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

/**
 * Comportement clavier d'une fenêtre modale « maison » (sans NgbModal) :
 *  - à l'ouverture, le focus entre dans la fenêtre (sauf si un champ appAutofocus l'a déjà pris) ;
 *  - Tab / Maj+Tab restent dans la fenêtre ;
 *  - Échap émet (dialogEscape) : le composant appelle sa propre méthode de fermeture
 *    (qui peut demander confirmation) ;
 *  - à la fermeture, le focus revient sur l'élément qui a ouvert la fenêtre.
 *
 *   <div role="dialog" aria-modal="true" appDialogFocus (dialogEscape)="close()">…</div>
 */
@Directive({
  selector: '[appDialogFocus]',
  standalone: true,
  host: {
    tabindex: '-1',
    '[style.outline]': '"none"',
    '(keydown)': 'onKeydown($event)'
  }
})
export class DialogFocusDirective implements AfterViewInit, OnDestroy {
  readonly dialogEscape = output<void>();

  // Cible de retour laissée par une fenêtre qui vient de se fermer : permet d'enchaîner
  // deux fenêtres (détail → reprogrammer) sans perdre l'élément d'origine.
  private static pendingReturnTarget: HTMLElement | null = null;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly returnTarget: HTMLElement | null;

  constructor() {
    const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    this.returnTarget = active && active !== document.body
      ? active
      : DialogFocusDirective.pendingReturnTarget;
  }

  ngAfterViewInit(): void {
    // Différé d'un tick : laisse la priorité à un éventuel champ appAutofocus.
    setTimeout(() => {
      if (!this.host.isConnected || this.host.contains(document.activeElement)) {
        return;
      }
      this.host.focus({ preventScroll: true });
    }, 0);
  }

  ngOnDestroy(): void {
    const target = this.returnTarget;
    if (!target) {
      return;
    }

    DialogFocusDirective.pendingReturnTarget = target;
    setTimeout(() => {
      if (DialogFocusDirective.pendingReturnTarget === target) {
        DialogFocusDirective.pendingReturnTarget = null;
      }
      // Une autre fenêtre a pu prendre le focus entre-temps : on ne le lui reprend pas.
      const active = document.activeElement;
      if (target.isConnected && (!active || active === document.body)) {
        target.focus({ preventScroll: true });
      }
    }, 0);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Un sélecteur de date ouvert dans la fenêtre garde la touche Échap pour lui.
      const target = event.target as HTMLElement | null;
      if (event.defaultPrevented || target?.closest('.os-dp-popup')) {
        return;
      }
      event.stopPropagation();
      this.dialogEscape.emit();
      return;
    }

    if (event.key !== 'Tab') {
      return;
    }

    const focusable = Array.from(this.host.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      .filter((element) => element.getClientRects().length > 0);
    if (focusable.length === 0) {
      event.preventDefault();
      this.host.focus({ preventScroll: true });
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey && (active === first || active === this.host)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
