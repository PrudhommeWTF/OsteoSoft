import { computed, Injectable, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';

import { ApiService } from './api.service';
import { AuthUser, MfaMethods, OfficeOption } from './api.types';

export type LoginResult = 'success' | 'mfa-required' | 'mfa-enrollment-required' | 'invalid-credentials' | 'account-locked' | 'account-disabled' | 'server-unreachable';

/** Étape 2 de la connexion : jeton d'étape (5 minutes) et méthodes du compte. */
export type PendingMfa = { pendingToken: string; methods: MfaMethods | null; enrollment: boolean };

const ACTIVE_OFFICE_STORAGE_KEY = 'osteosoft:active-office-id';
const SUPER_ADMIN_PROFILE_ID = 'super-admin';

type SessionState = {
  authenticated: boolean;
  username: string;
  role: string;
  profileId: string | null;
  profileLabel: string | null;
  offices: OfficeOption[];
  officeIds: number[];
  activeOfficeId: number | null;
  permissions: Set<string>;
  permissionsByOffice: Map<number, Set<string>>;
  checked: boolean;
  mustChangePassword: boolean;
};

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(ApiService);
  private readonly session = signal<SessionState>({
    authenticated: false,
    username: '',
    role: '',
    profileId: null,
    profileLabel: null,
    offices: [],
    officeIds: [],
    activeOfficeId: null,
    permissions: new Set<string>(),
    permissionsByOffice: new Map<number, Set<string>>(),
    checked: false,
    mustChangePassword: false
  });

  readonly isAuthenticated = computed(() => this.session().authenticated);
  readonly username = computed(() => this.session().username);
  readonly role = computed(() => this.session().role);
  readonly profileId = computed(() => this.session().profileId);
  readonly profileLabel = computed(() => this.session().profileLabel);
  readonly offices = computed(() => this.session().offices);
  readonly officeIds = computed(() => this.session().officeIds);
  readonly activeOfficeId = computed(() => this.session().activeOfficeId);
  readonly isSuperAdmin = computed(() => this.session().profileId === SUPER_ADMIN_PROFILE_ID);
  readonly mustChangePassword = computed(() => this.session().mustChangePassword);
  /** Mot de passe accepté, second facteur attendu (ou à activer). Gardé en mémoire seulement. */
  readonly pendingMfa = signal<PendingMfa | null>(null);

  setActiveOfficeId(value: number | null): void {
    const session = this.session();

    // null = consolidated "all offices" view
    if (value === null) {
      this.session.update((current) => ({ ...current, activeOfficeId: null }));
      this.persistActiveOfficeId(null);
      return;
    }

    const parsed = Number(value);
    const normalized = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    const next =
      normalized !== null && session.officeIds.includes(normalized)
        ? normalized
        : (session.officeIds[0] ?? null);

    this.session.update((current) => ({
      ...current,
      activeOfficeId: next
    }));

    this.persistActiveOfficeId(next);
  }

  /**
   * Droit dans le cabinet en cours (ses propres droits pour ce cabinet) ; dans la vue « tous les
   * cabinets », droit dans au moins un cabinet. Le serveur contrôle de toute façon chaque cabinet.
   */
  hasPermission(permissionId: string): boolean {
    const session = this.session();
    if (session.role === 'admin' || session.profileId === SUPER_ADMIN_PROFILE_ID) {
      return true;
    }

    const officePermissions = session.activeOfficeId !== null
      ? session.permissionsByOffice.get(session.activeOfficeId)
      : undefined;
    return (officePermissions ?? session.permissions).has(permissionId);
  }

  /** Droit dans un cabinet précis (par exemple le cabinet ouvert dans les réglages). */
  hasPermissionInOffice(permissionId: string, officeId: number): boolean {
    const session = this.session();
    if (session.role === 'admin' || session.profileId === SUPER_ADMIN_PROFILE_ID) {
      return true;
    }
    return session.permissionsByOffice.get(Number(officeId))?.has(permissionId) ?? false;
  }

  async login(username: string, password: string, remember: boolean): Promise<LoginResult> {
    try {
      const response = await this.api.login(username, password, remember);
      if (response.user) {
        this.pendingMfa.set(null);
        this.setSessionFromUser(response.user);
        return 'success';
      }
      this.clearSession();
      this.pendingMfa.set({
        pendingToken: String(response.pendingToken ?? ''),
        methods: response.methods ?? null,
        enrollment: response.mfaEnrollmentRequired === true
      });
      return response.mfaEnrollmentRequired ? 'mfa-enrollment-required' : 'mfa-required';
    } catch (error) {
      this.clearSession();

      if (error instanceof HttpErrorResponse && error.status === 401) {
        return 'invalid-credentials';
      }

      if (error instanceof HttpErrorResponse && error.status === 429) {
        return 'account-locked';
      }

      // Dit seulement à qui a donné le bon mot de passe.
      if (error instanceof HttpErrorResponse && error.status === 403) {
        return 'account-disabled';
      }

      return 'server-unreachable';
    }
  }

  /** Second facteur validé : le serveur a ouvert la session. */
  completeMfaLogin(user: AuthUser): void {
    this.pendingMfa.set(null);
    this.setSessionFromUser(user);
  }

  async logout(): Promise<void> {
    try {
      await this.api.logout();
    } finally {
      this.clearSession();
    }
  }

  async ensureSessionChecked(): Promise<boolean> {
    if (this.session().checked) {
      return this.session().authenticated;
    }

    try {
      const user = await this.api.me();
      this.setSessionFromUser(user);
      return true;
    } catch {
      this.clearSession();
      return false;
    }
  }

  async refreshSession(): Promise<void> {
    try {
      const user = await this.api.me();
      this.setSessionFromUser(user);
    } catch {
      this.clearSession();
    }
  }

  invalidateSession(): void {
    this.clearSession();
  }

  private setSessionFromUser(user: AuthUser): void {
    const permissions = this.collectPermissions(user.rights);
    const permissionsByOffice = new Map<number, Set<string>>();
    for (const [officeId, rights] of Object.entries(user.rightsByOffice ?? {})) {
      permissionsByOffice.set(Number(officeId), this.collectPermissions(rights));
    }

    const offices = this.normalizeOfficeOptions(user);
    const officeIds = offices
      .map((office) => Number(office.id))
      .filter((id) => Number.isInteger(id) && id > 0);
    const persistedActiveOfficeId = this.readPersistedActiveOfficeId();
    const activeOfficeId = persistedActiveOfficeId !== null && officeIds.includes(persistedActiveOfficeId)
      ? persistedActiveOfficeId
      : (officeIds[0] ?? null);

    this.persistActiveOfficeId(activeOfficeId);

    this.session.set({
      authenticated: true,
      username: user.username,
      role: user.role,
      profileId: user.profileId ?? null,
      profileLabel: user.profileLabel ?? null,
      offices,
      officeIds,
      activeOfficeId,
      permissions,
      permissionsByOffice,
      checked: true,
      mustChangePassword: user.mustChangePassword === true
    });
  }

  private clearSession(): void {
    this.session.set({
      authenticated: false,
      username: '',
      role: '',
      profileId: null,
      profileLabel: null,
      offices: [],
      officeIds: [],
      activeOfficeId: null,
      permissions: new Set<string>(),
      permissionsByOffice: new Map<number, Set<string>>(),
      checked: true,
      mustChangePassword: false
    });

    this.persistActiveOfficeId(null);
  }

  private collectPermissions(rights: AuthUser['rights']): Set<string> {
    const permissions = new Set<string>();
    for (const domainRights of Object.values(rights ?? {})) {
      if (!domainRights || typeof domainRights !== 'object') {
        continue;
      }
      for (const [permissionId, enabled] of Object.entries(domainRights)) {
        if (enabled) {
          permissions.add(permissionId);
        }
      }
    }
    return permissions;
  }

  private normalizeOfficeOptions(user: AuthUser): OfficeOption[] {
    const fromOffices = Array.isArray(user.offices)
      ? user.offices
      : [];

    if (fromOffices.length > 0) {
      return fromOffices
        .map((office) => ({
          id: Number(office.id),
          name: String(office.name ?? '').trim()
        }))
        .filter((office) => Number.isInteger(office.id) && office.id > 0 && office.name.length > 0)
        .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
    }

    const fallbackIds = Array.isArray(user.officeIds)
      ? user.officeIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
      : [];

    return fallbackIds.map((id) => ({ id, name: `Cabinet #${id}` }));
  }

  private readPersistedActiveOfficeId(): number | null {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const raw = window.localStorage.getItem(ACTIVE_OFFICE_STORAGE_KEY);
      const parsed = Number(raw);
      return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    } catch {
      return null;
    }
  }

  private persistActiveOfficeId(officeId: number | null): void {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      if (officeId == null) {
        window.localStorage.removeItem(ACTIVE_OFFICE_STORAGE_KEY);
      } else {
        window.localStorage.setItem(ACTIVE_OFFICE_STORAGE_KEY, String(officeId));
      }
    } catch {
      // Ignore localStorage failures.
    }
  }
}
