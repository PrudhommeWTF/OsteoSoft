import { Injectable, computed, inject, signal } from '@angular/core';

import { ANTECEDENT_GROUPS, AntecedentGroup, antecedentGroupIndex, antecedentKey } from './antecedents';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';

/** Antécédents à cocher du cabinet en cours, réglés dans Paramètres > Cabinet. */
@Injectable({ providedIn: 'root' })
export class AntecedentGroupsService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  readonly groups = signal<readonly AntecedentGroup[]>(ANTECEDENT_GROUPS);
  private readonly index = computed(() => antecedentGroupIndex(this.groups()));

  /** Groupe d'un type d'antécédent, vide s'il n'est pas dans la liste. */
  readonly groupOf = (category: string): string => this.index().get(antecedentKey(category)) ?? '';

  async load(): Promise<void> {
    try {
      this.groups.set(await this.api.getAntecedentGroups(this.auth.activeOfficeId()) ?? ANTECEDENT_GROUPS);
    } catch {
      // Liste non reçue : la dernière connue reste proposée, et la ligne libre accepte tout.
    }
  }
}
