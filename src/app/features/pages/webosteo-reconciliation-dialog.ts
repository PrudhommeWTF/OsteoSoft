import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, inject, input, output, signal } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';

import { ApiService } from '../../core/api.service';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import type {
  Patient,
  WebosteoOrphanGroup,
  WebosteoReconciliation,
  WebosteoReconciliationResult,
  WebosteoReconciliationSuggestion
} from '../../core/api.types';

/** Nom choisi pour un patient illisible : une ligne de l'export, ou une saisie libre. */
type NameChoice = { candidateIndex: number | null; lastName: string };
/** Décision sur un groupe d'éléments orphelins. */
type GroupDecision = { kind: 'attach'; patientId: number; name: string } | { kind: 'skip' };

const normalize = (value: string): string =>
  value.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

/**
 * Assistant de réconciliation après une reprise WebOsteo, en quatre étapes : noms de famille
 * illisibles, séances orphelines, factures et documents orphelins, puis récapitulatif.
 * Rien n'est enregistré avant « Appliquer ».
 */
@Component({
  selector: 'app-webosteo-reconciliation-dialog',
  standalone: true,
  imports: [DialogFocusDirective, DatePipe, NgTemplateOutlet],
  templateUrl: './webosteo-reconciliation-dialog.html',
  styles: [`
    .reco-steps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .5rem; }
    .reco-step { display: flex; flex-direction: column; gap: .5rem; }
    .reco-step-bar { height: 4px; border-radius: 2px; background: var(--bs-border-color); }
    .reco-step.is-current .reco-step-bar, .reco-step.is-done .reco-step-bar { background: var(--bs-primary); }
    .reco-step-button { display: flex; gap: .625rem; align-items: center; border: 0; background: transparent; padding: 0; min-height: 44px; color: inherit; }
    .reco-step-dot { flex: none; width: 30px; height: 30px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
      font-size: .8rem; font-weight: 700; background: var(--bs-tertiary-bg); color: var(--bs-secondary-color); }
    .reco-step.is-current .reco-step-dot, .reco-step.is-done .reco-step-dot { background: var(--bs-primary); color: #fff; }
    .reco-step:not(.is-current) .fw-semibold { color: var(--bs-secondary-color); }
    .reco-candidate { cursor: pointer; min-height: 44px; }
    .reco-candidate.is-picked { border-color: var(--bs-primary) !important; background: rgba(var(--bs-primary-rgb), .08); }
    .reco-candidate.is-used:not(.is-picked) { background: var(--bs-tertiary-bg); }
    .reco-candidate-name { min-width: 10rem; }
    .reco-candidate-phone { min-width: 9rem; }
    .reco-name-input { width: 16rem; max-width: 100%; }
    .reco-item { scroll-margin-top: 1rem; }
    .reco-copy { min-width: 28px; min-height: 28px; padding: 0 .25rem; line-height: 1; color: var(--bs-secondary-color); vertical-align: baseline; }
    .reco-copy:hover, .reco-copy:focus-visible { color: var(--bs-primary); }
    @media (max-width: 767.98px) { .reco-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class WebosteoReconciliationDialog {
  private readonly api = inject(ApiService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly officeId = input.required<number>();
  readonly data = input.required<WebosteoReconciliation>();
  /** Fermeture : le résultat si les choix ont été appliqués, sinon null. */
  readonly closed = output<WebosteoReconciliationResult | null>();

  readonly step = signal(1);
  readonly names = signal<Record<number, NameChoice>>({});
  readonly decisions = signal<Record<string, GroupDecision>>({});
  readonly searchResults = signal<Partial<Record<string, Patient[]>>>({});
  readonly isApplying = signal(false);
  readonly error = signal('');
  /** Dernière valeur copiée (prénom ou date), pour l'afficher brièvement. */
  readonly copied = signal('');
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  /** Séances et rendez-vous à l'étape 2 ; factures et documents seuls à l'étape 3. */
  readonly sessionGroups = computed(() => this.data().groups.filter((g) => g.consultations.length || g.appointmentCount));
  readonly otherGroups = computed(() => this.data().groups.filter((g) => !g.consultations.length && !g.appointmentCount));

  readonly namedCount = computed(() => this.data().patients.filter((p) => this.typedName(p.id)).length);
  readonly attachedSessions = computed(() => this.sessionGroups().filter((g) => this.decisions()[g.key]?.kind === 'attach').length);
  readonly attachedOthers = computed(() => this.otherGroups().filter((g) => this.decisions()[g.key]?.kind === 'attach').length);

  readonly steps = computed(() => [
    { n: 1, label: 'Noms de famille', sub: `${this.namedCount()} / ${this.data().patients.length} saisis` },
    { n: 2, label: 'Séances orphelines', sub: `${this.attachedSessions()} / ${this.sessionGroups().length} rattachées` },
    { n: 3, label: 'Factures et documents', sub: `${this.attachedOthers()} / ${this.otherGroups().length} rattachés` },
    { n: 4, label: 'Récapitulatif', sub: 'Vérifier et appliquer' }
  ]);

  /**
   * Proposition pour un groupe : celle du serveur (fiches déjà nommées), sinon un nom saisi
   * à l'étape 1 qui correspond à un indice du groupe.
   */
  readonly suggestions = computed(() => {
    const typed = this.data().patients
      .map((p) => ({ p, last: this.typedName(p.id) }))
      .filter((x) => x.last);
    const result: Record<string, WebosteoReconciliationSuggestion | null> = {};
    for (const group of this.data().groups) {
      let suggestion = group.suggestion;
      if (!suggestion) {
        const clues = new Set(group.clues.map(normalize));
        const byClue = typed.find(({ p, last }) => clues.has(normalize(`${last} ${p.firstName}`)) || clues.has(normalize(`${p.firstName} ${last}`)));
        const byBirth = typed.filter(({ p }) => group.firstName && group.birthDate
          && normalize(p.firstName) === normalize(group.firstName) && p.birthDate === group.birthDate);
        const hit = byClue ?? (byBirth.length === 1 ? byBirth[0] : null);
        if (hit) {
          suggestion = {
            patientId: hit.p.id,
            name: `${hit.last} ${hit.p.firstName}`,
            birthDate: hit.p.birthDate,
            strength: byClue ? 'forte' : 'probable',
            reason: byClue ? 'Correspond au nom saisi à l’étape 1.' : 'Même prénom et même date de naissance que le patient nommé à l’étape 1.'
          };
        }
      }
      result[group.key] = suggestion;
    }
    return result;
  });

  /** Copie un prénom ou une date dans le presse-papiers, pour le chercher ailleurs (WebOsteo, export). */
  async copy(id: string, value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      return; // presse-papiers refusé par le navigateur : rien à afficher
    }
    this.copied.set(id);
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(''), 1500);
  }

  /** La reprise WebOsteo enregistre « F » ou « M » ; la fiche, « Femme » ou « Homme ». */
  sexLabel(sex: string): string {
    if (sex === 'F' || sex === 'Femme') return 'Femme';
    if (sex === 'M' || sex === 'H' || sex === 'Homme') return 'Homme';
    return '';
  }

  euros(cents: number): string {
    return `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  }

  attachedName(key: string): string {
    const decision = this.decisions()[key];
    return decision?.kind === 'attach' ? decision.name : '';
  }

  typedName(patientId: number): string {
    return (this.names()[patientId]?.lastName ?? '').trim().toLocaleUpperCase('fr');
  }

  pickCandidate(patientId: number, index: number, lastName: string): void {
    this.names.update((names) => ({ ...names, [patientId]: { candidateIndex: index, lastName } }));
    this.showNext(`patient-${patientId}`);
  }

  /** Nom saisi validé (Entrée ou sortie du champ) : on passe au patient suivant. */
  confirmTypedName(patientId: number, focusNext = false): void {
    if (this.typedName(patientId)) this.showNext(`patient-${patientId}`, focusNext);
  }

  typeName(patientId: number, value: string): void {
    this.names.update((names) => ({ ...names, [patientId]: { candidateIndex: null, lastName: value } }));
  }

  attach(group: WebosteoOrphanGroup, patientId: number, name: string): void {
    this.decisions.update((d) => ({ ...d, [group.key]: { kind: 'attach', patientId, name } }));
    this.showNext(`group-${group.key}`);
  }

  skip(group: WebosteoOrphanGroup): void {
    this.decisions.update((d) => ({ ...d, [group.key]: { kind: 'skip' } }));
    this.showNext(`group-${group.key}`);
  }

  /**
   * Amène en haut de la zone visible la carte suivante encore à traiter (après celle qu'on vient
   * de régler), pour ne pas avoir à faire défiler la liste à la main.
   */
  private showNext(currentId: string, focus = false): void {
    afterNextRender(() => {
      const cards = Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('.reco-item'));
      const next = cards.slice(cards.findIndex((card) => card.dataset['recoId'] === currentId) + 1)
        .find((card) => card.dataset['recoDone'] !== 'true');
      if (!next) return;
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      next.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
      if (focus) next.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
    }, { injector: this.injector });
  }

  /** Recherche d'une fiche pour un groupe sans proposition (2 lettres au moins). */
  async search(group: WebosteoOrphanGroup, value: string): Promise<void> {
    const query = value.trim();
    if (query.length < 2) {
      this.searchResults.update((r) => ({ ...r, [group.key]: [] }));
      return;
    }
    try {
      const patients = (await this.api.getPatients(query, this.officeId())).slice(0, 6);
      this.searchResults.update((r) => ({ ...r, [group.key]: patients }));
    } catch {
      this.searchResults.update((r) => ({ ...r, [group.key]: [] }));
    }
  }

  goTo(n: number): void {
    this.error.set('');
    this.step.set(Math.min(4, Math.max(1, n)));
  }

  close(): void {
    if (!this.isApplying()) this.closed.emit(null);
  }

  async apply(): Promise<void> {
    if (this.isApplying()) return;
    const names = this.data().patients
      .filter((p) => this.typedName(p.id))
      .map((p) => ({ patientId: p.id, lastName: this.typedName(p.id), candidateIndex: this.names()[p.id]?.candidateIndex ?? null }));
    const attach = Object.entries(this.decisions())
      .flatMap(([key, d]) => (d.kind === 'attach' ? [{ key, patientId: d.patientId }] : []));
    this.isApplying.set(true);
    this.error.set('');
    try {
      this.closed.emit(await this.api.applyWebosteoReconciliation({ officeId: this.officeId(), names, attach }));
    } catch {
      this.error.set('Les rapprochements n’ont pas pu être appliqués. Rien n’a été modifié : réessayez.');
    } finally {
      this.isApplying.set(false);
    }
  }
}
