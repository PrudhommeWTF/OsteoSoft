import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON
} from '@simplewebauthn/browser';
import type { AntecedentGroup } from './antecedents';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';

import {
  AccessManagedUser,
  AgendaSettingsPayload,
  AccessManagedUsersPayload,
  AccessProfile,
  AccessProfilesPayload,
  AppConfig,
  AntecedentTypesPayload,
  PatientAntecedentRecord,
  PatientAntecedentsPayload,
  Appointment,
  AppointmentPeriod,
  AppointmentsPayload,
  Attendance,
  AttendanceDetail,
  AuthUser,
  LoginResponse,
  MfaEnrollResult,
  MfaPolicy,
  MfaStatus,
  ChangelogEntry,
  CreatePatientDocumentPayload,
  ConsultationRecord,
  ConsultationUpdatePayload,
  ConsultationContextPayload,
  AppointmentConsultationConflict,
  BillingDepositCandidate,
  BillingDepositDetail,
  BillingDepositListItem,
  BillingDepositPayload,
  BillingForecastPayload,
  AuditLogIntegrity,
  BillingExpensePayload,
  BillingInvoiceCreatePayload,
  BillingInvoiceDetail,
  BillingInsightsPayload,
  BillingInvoicePaymentsUpdatePayload,
  BillingOperationsPayload,
  ConsultationMetaSummary,
  CreatePatientConsultationPayload,
  FreeConsultationReason,
  CreateAppointmentPayload,
  CreatePatientPayload,
  CreatePatientResult,
  CreateOfficePayload,
  CreateSetupOfficePayload,
  DirectoryContact,
  DirectoryContactPayload,
  DirectoryContactsPayload,
  DashboardPayload,
  DataImportDataset,
  DataImportFormat,
  DataCleanupApplyPayload,
  DataCleanupApplyResult,
  DataCleanupItemsPayload,
  DataCleanupKind,
  DataImportPayload,
  DataImportResult,
  WebosteoImportPayload,
  WebosteoImportResult,
  WebosteoReconciliation,
  WebosteoReconciliationPayload,
  WebosteoReconciliationResult,
  DoctolibToken,
  DoctolibTokenCreated,
  GeneralSettingsPayload,
  LocationPair,
  MyUserProfile,
  NewConsultationDraft,
  NewConsultationDraftPayload,
  NewOfficeDraft,
  NewOfficeDraftPayload,
  NewPatientDraft,
  NewPatientDraftPayload,
  Office,
  OfficeOpeningHours,
  OfficesPayload,
  OfficeUserDelegation,
  PatientDetail,
  PatientAuditLog,
  InvoiceIssuer,
  InvoiceRetrocession,
  Practitioner,
  PractitionersPayload,
  Patient,
  PhoneCalendar,
  PhoneCalendarLink,
  PatientDocumentDetail,
  PatientDocumentSummary,
  PeoplePickerContact,
  StatisticsChartDefinition,
  StatisticsChartInput,
  StatisticsPayload,
  StatisticsQuery,
  StatisticsSavedChart,
  UserAccountPayload,
  SystemAuditLog,
  UpdateAppointmentConsultationMetaPayload,
  UpdatePatientDocumentPayload,
  UpdateAccessProfileRightsPayload,
  UpdateOfficePayload,
  SetupStatus,
  UserAgendaPreferences,
  UpdateMyUserProfilePayload,
  UpdatePatientPayload,
  BackupRestoreResult,
  RescheduleAppointmentPayload,
  SeriesGroupScope,
  SeriesOccurrence,
  SeriesRulePayload,
  CancelAppointmentPayload,
  AbsencePreview,
  CreateAbsencePayload,
  PersonalAbsence,
  PersonalSlotScope,
  SystemUpdateInfo,
  SystemUpdateStatus,
  UpdateChannel,
  PatientDuplicateGroup,
  FreeSlotSearch,
  FreeSlotsResult
} from './api.types';

export interface Microsoft365Settings { clientId: string; tenantId: string; }
export interface Microsoft365Account { email: string; displayName: string; connectedAt: string; }
export interface Microsoft365State { settings: Microsoft365Settings | null; account: Microsoft365Account | null; }
export interface Microsoft365DeviceCode { userCode: string; verificationUri: string; expiresIn: number; interval: number; }
export interface Microsoft365DevicePoll { status: 'pending' | 'connected' | 'expired' | 'declined'; account?: Microsoft365Account | null; }
export type SmtpSecurity = 'ssl' | 'starttls';
export interface SmtpAccount { host: string; port: number; security: SmtpSecurity; username: string; email: string; displayName: string; copyToSelf: boolean; updatedAt: string; }
export interface SmtpAccountInput { host: string; port: number; security: SmtpSecurity; username: string; password: string; email: string; displayName: string; copyToSelf: boolean; }
export interface PatientEmailAttachment { fileName: string; mimeType: string; contentBase64: string; }
export interface PatientEmailPayload { to: string; subject: string; body: string; attachments: PatientEmailAttachment[]; }

/** Encaissé du mois en cours, et du 1er au même jour du mois précédent. */
export interface BillingMonthlyRevenue {
  amountCents: number;
  previousToDateCents: number;
  previousToDateDay: number;
  previousToDateMonth: number;
  currency: string;
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = environment.apiUrl;

  /** Connexion : la session est ouverte (user), ou un second facteur est demandé ou à activer. */
  async login(username: string, password: string, remember: boolean): Promise<LoginResponse> {
    return firstValueFrom(
      this.http.post<LoginResponse>(`${this.baseUrl}/auth/login`, {
        username,
        password,
        remember
      })
    );
  }

  // ----- Double authentification -----

  async verifyMfaCode(pendingToken: string, method: 'totp' | 'recovery', code: string): Promise<AuthUser> {
    return (await firstValueFrom(this.http.post<{ user: AuthUser }>(`${this.baseUrl}/auth/mfa/verify`, { pendingToken, method, code }))).user;
  }

  async passkeyLoginOptions(pendingToken: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return firstValueFrom(this.http.post<PublicKeyCredentialRequestOptionsJSON>(`${this.baseUrl}/auth/mfa/passkey/options`, { pendingToken }));
  }

  async passkeyLoginVerify(pendingToken: string, response: AuthenticationResponseJSON): Promise<AuthUser> {
    return (await firstValueFrom(this.http.post<{ user: AuthUser }>(`${this.baseUrl}/auth/mfa/passkey/verify`, { pendingToken, response }))).user;
  }

  async getMfaStatus(): Promise<MfaStatus> {
    return firstValueFrom(this.http.get<MfaStatus>(`${this.baseUrl}/profile/mfa`));
  }

  /** pendingToken : activation imposée pendant la connexion (pas encore de session). */
  /** password : mot de passe actuel, exigé pour ajouter une méthode depuis le profil. */
  async startTotp(pendingToken?: string, password?: string): Promise<{ secret: string; uri: string; qrDataUrl: string }> {
    return firstValueFrom(this.http.post<{ secret: string; uri: string; qrDataUrl: string }>(`${this.baseUrl}/profile/mfa/totp/start`, pendingToken ? { pendingToken } : { password }));
  }

  async confirmTotp(code: string, pendingToken?: string): Promise<MfaEnrollResult> {
    return firstValueFrom(this.http.post<MfaEnrollResult>(`${this.baseUrl}/profile/mfa/totp/confirm`, pendingToken ? { code, pendingToken } : { code }));
  }

  async passkeyRegisterOptions(pendingToken?: string, password?: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    return firstValueFrom(this.http.post<PublicKeyCredentialCreationOptionsJSON>(`${this.baseUrl}/profile/mfa/passkeys/options`, pendingToken ? { pendingToken } : { password }));
  }

  async registerPasskey(name: string, response: RegistrationResponseJSON, pendingToken?: string): Promise<MfaEnrollResult> {
    return firstValueFrom(this.http.post<MfaEnrollResult>(`${this.baseUrl}/profile/mfa/passkeys`, pendingToken ? { name, response, pendingToken } : { name, response }));
  }

  async removeTotp(password: string): Promise<void> {
    await firstValueFrom(this.http.post(`${this.baseUrl}/profile/mfa/totp/remove`, { password }));
  }

  async removePasskey(passkeyId: number, password: string): Promise<void> {
    await firstValueFrom(this.http.post(`${this.baseUrl}/profile/mfa/passkeys/${passkeyId}/remove`, { password }));
  }

  async regenerateRecoveryCodes(password: string): Promise<string[]> {
    return (await firstValueFrom(this.http.post<{ recoveryCodes: string[] }>(`${this.baseUrl}/profile/mfa/recovery-codes`, { password }))).recoveryCodes;
  }

  async getMfaPolicy(): Promise<MfaPolicy> {
    return (await firstValueFrom(this.http.get<{ policy: MfaPolicy }>(`${this.baseUrl}/settings/mfa-policy`))).policy;
  }

  async setMfaPolicy(policy: MfaPolicy): Promise<void> {
    await firstValueFrom(this.http.put(`${this.baseUrl}/settings/mfa-policy`, { policy }));
  }

  async resetUserMfa(userId: number, password: string): Promise<void> {
    await firstValueFrom(this.http.post(`${this.baseUrl}/users/${userId}/mfa/reset`, { password }));
  }

  async logout(): Promise<void> {
    await firstValueFrom(this.http.post<void>(`${this.baseUrl}/auth/logout`, {}));
  }

  /** Le lien « Mot de passe oublié » est-il proposé (boîte d'envoi configurée) ? */
  async getPasswordResetAvailable(): Promise<boolean> {
    const result = await firstValueFrom(this.http.get<{ available: boolean }>(`${this.baseUrl}/auth/password-reset/available`));
    return result.available === true;
  }

  /** Demande un lien ; la réponse est la même que le compte existe ou non. */
  async requestPasswordReset(identifier: string): Promise<string> {
    const result = await firstValueFrom(this.http.post<{ message: string }>(`${this.baseUrl}/auth/password-reset/request`, { identifier }));
    return result.message;
  }

  /** Choisit le mot de passe avec le jeton d'un lien reçu par e-mail (mot de passe oublié ou invitation). */
  async confirmPasswordReset(token: string, password: string): Promise<{ purpose: 'reset' | 'invite'; username: string }> {
    return firstValueFrom(
      this.http.post<{ purpose: 'reset' | 'invite'; username: string }>(`${this.baseUrl}/auth/password-reset/confirm`, { token, password })
    );
  }

  /** Ferme toutes les autres sessions du compte (autres navigateurs ou appareils). */
  async revokeOtherSessions(): Promise<{ revoked: number }> {
    return firstValueFrom(this.http.post<{ revoked: number }>(`${this.baseUrl}/auth/sessions/revoke-others`, {}));
  }

  async getSetupStatus(): Promise<SetupStatus> {
    return firstValueFrom(this.http.get<SetupStatus>(`${this.baseUrl}/setup/status`));
  }

  /** Vérifie le code d'installation, affiché par le serveur. Refusé : erreur 403 avec le message à montrer. */
  async checkSetupCode(setupCode: string): Promise<void> {
    await firstValueFrom(this.http.post<void>(`${this.baseUrl}/setup/code`, {}, { headers: { 'x-setup-code': setupCode } }));
  }

  async createSetupOffice(payload: CreateSetupOfficePayload, setupCode: string): Promise<number> {
    return (await firstValueFrom(
      this.http.post<{ officeId: number }>(`${this.baseUrl}/setup/office`, payload, { headers: { 'x-setup-code': setupCode } })
    )).officeId;
  }

  async createSetupDemoInstance(setupCode: string): Promise<void> {
    await firstValueFrom(this.http.post<{ officeId: number }>(`${this.baseUrl}/setup/demo`, {}, { headers: { 'x-setup-code': setupCode } }));
  }

  async resetDemoInstance(): Promise<void> {
    await firstValueFrom(this.http.post<{ officeId: number }>(`${this.baseUrl}/data-management/reset-demo`, {}));
  }

  async getDataCleanupItems(kind: DataCleanupKind): Promise<DataCleanupItemsPayload> {
    const params = new HttpParams().set('kind', kind);
    return firstValueFrom(
      this.http.get<DataCleanupItemsPayload>(`${this.baseUrl}/data-management/cleanup`, { params })
    );
  }

  async applyDataCleanup(payload: DataCleanupApplyPayload): Promise<DataCleanupApplyResult> {
    return firstValueFrom(
      this.http.post<DataCleanupApplyResult>(`${this.baseUrl}/data-management/cleanup/apply`, payload)
    );
  }

  async getPatientDuplicates(): Promise<PatientDuplicateGroup[]> {
    const response = await firstValueFrom(this.http.get<{ groups: PatientDuplicateGroup[] }>(`${this.baseUrl}/data-management/duplicates`));
    return response.groups;
  }

  async mergePatientDuplicates(keepId: number, mergeIds: number[]): Promise<void> {
    await firstValueFrom(this.http.post<void>(`${this.baseUrl}/data-management/duplicates/merge`, { keepId, mergeIds }));
  }

  async me(): Promise<AuthUser> {
    const response = await firstValueFrom(this.http.get<{ user: AuthUser }>(`${this.baseUrl}/auth/me`));
    return response.user;
  }

  /** Jours (AAAA-MM-JJ) dont l'écran a besoin, bornes comprises. */
  async getAppointments(officeId: number | null, period: AppointmentPeriod): Promise<AppointmentsPayload> {
    let params = new HttpParams({ fromObject: period });
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }

    return firstValueFrom(this.http.get<AppointmentsPayload>(`${this.baseUrl}/appointments`, { params }));
  }

  async createAppointment(payload: CreateAppointmentPayload): Promise<Appointment> {
    const response = await firstValueFrom(
      this.http.post<{ appointment: Appointment }>(`${this.baseUrl}/appointments`, payload)
    );

    return response.appointment;
  }

  async findFreeSlots({ days, moment, ...search }: FreeSlotSearch): Promise<FreeSlotsResult> {
    const params = { ...search, ...(days.length > 0 ? { days: days.join(',') } : {}), ...(moment ? { moment } : {}) };
    return firstValueFrom(this.http.get<FreeSlotsResult>(`${this.baseUrl}/appointments/free-slots`, { params }));
  }

  async previewAppointmentSeries(payload: SeriesRulePayload): Promise<SeriesOccurrence[]> {
    const response = await firstValueFrom(
      this.http.post<{ occurrences: SeriesOccurrence[] }>(`${this.baseUrl}/appointments/series/preview`, payload)
    );
    return response.occurrences;
  }

  /** Crée les dates cochées, toutes ou aucune ; 409 avec l'aperçu à jour si l'agenda a changé. */
  async createAppointmentSeries(payload: SeriesRulePayload, occurrences: SeriesOccurrence[]): Promise<number> {
    const response = await firstValueFrom(
      this.http.post<{ created: number }>(`${this.baseUrl}/appointments/series`, { ...payload, occurrences })
    );
    return response.created;
  }

  async previewSeriesMove(id: number, scope: SeriesGroupScope, startsAt: string): Promise<{ occurrences: SeriesOccurrence[]; kept: number }> {
    return firstValueFrom(
      this.http.post<{ occurrences: SeriesOccurrence[]; kept: number }>(`${this.baseUrl}/appointments/${id}/series/preview`, { scope, startsAt })
    );
  }

  async rescheduleSeries(id: number, scope: SeriesGroupScope, startsAt: string, occurrences: SeriesOccurrence[]): Promise<void> {
    await firstValueFrom(
      this.http.patch<void>(`${this.baseUrl}/appointments/${id}/series/reschedule`, { scope, startsAt, occurrences })
    );
  }

  async previewSeriesCancel(id: number, scope: SeriesGroupScope): Promise<{ ids: number[]; kept: number }> {
    return firstValueFrom(
      this.http.post<{ ids: number[]; kept: number }>(`${this.baseUrl}/appointments/${id}/series/preview`, { scope })
    );
  }

  async cancelSeries(id: number, scope: SeriesGroupScope, reason: string, ids: number[]): Promise<void> {
    await firstValueFrom(
      this.http.patch<void>(`${this.baseUrl}/appointments/${id}/series/cancel`, { scope, reason, ids })
    );
  }

  /** filters : critères de la recherche avancée (noms des paramètres de l'API), vides ignorés. */
  async getPatients(search: string, officeId?: number | null, filters: Record<string, string> = {}): Promise<Patient[]> {
    let params = new HttpParams();
    const query = search.trim();
    if (query) {
      params = params.set('search', query);
    }
    for (const [key, value] of Object.entries(filters)) {
      if (value.trim()) {
        params = params.set(key, value.trim());
      }
    }
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }
    const response = await firstValueFrom(
      this.http.get<{ patients: Patient[] }>(`${this.baseUrl}/patients`, { params })
    );

    return response.patients;
  }

  async searchPeopleContacts(search: string, scope?: 'directory'): Promise<PeoplePickerContact[]> {
    let params = new HttpParams().set('search', search);
    if (scope) {
      params = params.set('scope', scope);
    }
    const response = await firstValueFrom(
      this.http.get<{ contacts: PeoplePickerContact[] }>(`${this.baseUrl}/people/search`, { params })
    );

    return response.contacts;
  }

  async getPatientReferralSuggestions(search: string): Promise<string[]> {
    const params = new HttpParams().set('search', search);
    const response = await firstValueFrom(
      this.http.get<{ referrals: string[] }>(`${this.baseUrl}/patients/referrals`, { params })
    );

    return response.referrals;
  }

  async getPatientLocations(): Promise<LocationPair[]> {
    const params = new HttpParams().set('limit', '5000');
    const response = await firstValueFrom(
      this.http.get<{ locations: LocationPair[] }>(`${this.baseUrl}/patients/locations`, { params })
    );

    return response.locations;
  }

  async getDirectoryContacts(filters?: {
    search?: string;
    officeId?: number | null;
    kind?: 'person' | 'company' | 'all';
  }): Promise<DirectoryContactsPayload> {
    let params = new HttpParams();
    if (filters?.search?.trim()) {
      params = params.set('search', filters.search.trim());
    }
    if (Number.isInteger(filters?.officeId) && Number(filters?.officeId) > 0) {
      params = params.set('officeId', String(filters?.officeId));
    }
    if (filters?.kind === 'person' || filters?.kind === 'company') {
      params = params.set('kind', filters.kind);
    }

    return firstValueFrom(this.http.get<DirectoryContactsPayload>(`${this.baseUrl}/directory/contacts`, { params }));
  }

  async getDirectoryContactCount(): Promise<number> {
    const response = await firstValueFrom(
      this.http.get<{ count: number }>(`${this.baseUrl}/directory/contacts/count`)
    );

    return Number(response.count ?? 0);
  }

  async createDirectoryContact(payload: DirectoryContactPayload): Promise<DirectoryContact> {
    const response = await firstValueFrom(
      this.http.post<{ contact: DirectoryContact }>(`${this.baseUrl}/directory/contacts`, payload)
    );
    return response.contact;
  }

  async updateDirectoryContact(contactId: number, payload: DirectoryContactPayload): Promise<DirectoryContact> {
    const response = await firstValueFrom(
      this.http.put<{ contact: DirectoryContact }>(`${this.baseUrl}/directory/contacts/${contactId}`, payload)
    );
    return response.contact;
  }

  async deleteDirectoryContact(contactId: number): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/directory/contacts/${contactId}`));
  }

  async exportDirectoryContacts(officeId?: number | null): Promise<Blob> {
    let params = new HttpParams();
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }

    return firstValueFrom(
      this.http.get(`${this.baseUrl}/directory/contacts/export`, {
        params,
        responseType: 'blob'
      })
    );
  }

  async createPatient(payload: CreatePatientPayload): Promise<CreatePatientResult> {
    const response = await firstValueFrom(
      this.http.post<CreatePatientResult>(`${this.baseUrl}/patients`, payload)
    );

    return response;
  }

  async getPatientCount(): Promise<number> {
    const response = await firstValueFrom(
      this.http.get<{ count: number }>(`${this.baseUrl}/patients/count`)
    );
    return response.count;
  }

  async getBillingOperations(filters?: {
    from?: string;
    to?: string;
    officeId?: number | null;
    userId?: number | 'all' | null;
  }): Promise<BillingOperationsPayload> {
    let params = new HttpParams();
    if (filters?.from?.trim()) {
      params = params.set('from', filters.from.trim());
    }
    if (filters?.to?.trim()) {
      params = params.set('to', filters.to.trim());
    }
    if (Number.isInteger(filters?.officeId) && Number(filters?.officeId) > 0) {
      params = params.set('officeId', String(filters?.officeId));
    }
    if (filters?.userId) {
      params = params.set('userId', String(filters?.userId));
    }

    return firstValueFrom(this.http.get<BillingOperationsPayload>(`${this.baseUrl}/billing/operations`, { params }));
  }

  async getBillingInsights(filters?: {
    from?: string;
    to?: string;
    officeId?: number | null;
    userId?: number | 'all' | null;
  }): Promise<BillingInsightsPayload> {
    let params = new HttpParams();
    if (filters?.from?.trim()) {
      params = params.set('from', filters.from.trim());
    }
    if (filters?.to?.trim()) {
      params = params.set('to', filters.to.trim());
    }
    if (Number.isInteger(filters?.officeId) && Number(filters?.officeId) > 0) {
      params = params.set('officeId', String(filters?.officeId));
    }
    if (filters?.userId) {
      params = params.set('userId', String(filters.userId));
    }

    return firstValueFrom(this.http.get<BillingInsightsPayload>(`${this.baseUrl}/billing/insights`, { params }));
  }

  async getBillingForecast(officeId?: number | null, userId?: number | 'all' | null): Promise<BillingForecastPayload> {
    let params = new HttpParams();
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }
    if (userId) {
      params = params.set('userId', String(userId));
    }

    return firstValueFrom(this.http.get<BillingForecastPayload>(`${this.baseUrl}/billing/forecast`, { params }));
  }

  async createBillingExpense(payload: BillingExpensePayload): Promise<number> {
    const response = await firstValueFrom(
      this.http.post<{ expenseId: number }>(`${this.baseUrl}/billing/expenses`, payload)
    );

    return Number(response.expenseId ?? 0);
  }

  async deleteBillingExpense(expenseId: number): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/billing/expenses/${expenseId}`));
  }

  async createBillingDeposit(payload: BillingDepositPayload): Promise<number> {
    const response = await firstValueFrom(
      this.http.post<{ depositId: number }>(`${this.baseUrl}/billing/deposits`, payload)
    );

    return Number(response.depositId ?? 0);
  }

  async getBillingDeposits(type: 'cheque' | 'especes', officeId?: number | null, userId?: number | 'all' | null): Promise<BillingDepositListItem[]> {
    let params = new HttpParams().set('type', type);
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }
    if (userId) {
      params = params.set('userId', String(userId));
    }

    const response = await firstValueFrom(
      this.http.get<{ deposits: BillingDepositListItem[] }>(`${this.baseUrl}/billing/deposits`, { params })
    );

    return Array.isArray(response.deposits) ? response.deposits : [];
  }

  async getBillingDepositCandidates(
    type: 'cheque' | 'especes',
    officeId?: number | null,
    currentDepositId?: number | null,
    userId?: number | 'all' | null
  ): Promise<BillingDepositCandidate[]> {
    let params = new HttpParams().set('type', type);
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }
    if (Number.isInteger(currentDepositId) && Number(currentDepositId) > 0) {
      params = params.set('currentDepositId', String(currentDepositId));
    }
    if (userId) {
      params = params.set('userId', String(userId));
    }

    const response = await firstValueFrom(
      this.http.get<{ candidates: BillingDepositCandidate[] }>(`${this.baseUrl}/billing/deposit-candidates`, { params })
    );

    return Array.isArray(response.candidates) ? response.candidates : [];
  }

  async updateBillingDeposit(
    depositId: number,
    payload: {
      occurredAt: string;
      code: string;
      bankName: string;
      accountLabel: string;
      title: string;
      notes: string;
      amount: number;
      operationIds?: string[];
    }
  ): Promise<void> {
    await firstValueFrom(
      this.http.patch<void>(`${this.baseUrl}/billing/deposits/${depositId}`, payload)
    );
  }

  async deleteBillingDeposit(depositId: number): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/billing/deposits/${depositId}`));
  }

  async getBillingDepositSourceDocument(depositId: number): Promise<Blob> {
    return firstValueFrom(this.http.get(`${this.baseUrl}/billing/deposits/${depositId}/source-document`, { responseType: 'blob' }));
  }

  async getBillingDepositDetail(depositId: number): Promise<BillingDepositDetail> {
    const response = await firstValueFrom(
      this.http.get<{ detail: BillingDepositDetail }>(`${this.baseUrl}/billing/deposits/${depositId}/detail`)
    );
    return response.detail;
  }

  async setBillingOperationPointed(operationId: string, pointed: boolean): Promise<void> {
    await firstValueFrom(this.http.put<void>(`${this.baseUrl}/billing/operations/${operationId}/pointage`, { pointed }));
  }

  /** Rétrocession habituelle d'un praticien, avant que la facture existe. */
  async getUsualRetrocession(userId: number): Promise<InvoiceRetrocession> {
    const response = await firstValueFrom(
      this.http.get<{ retrocession: InvoiceRetrocession }>(`${this.baseUrl}/billing/usual-retrocession/${userId}`)
    );
    return response.retrocession;
  }

  async setInvoiceRetrocession(invoiceId: number, retrocession: { percent: number; userId: number | null } | { waived: boolean }): Promise<InvoiceRetrocession> {
    const response = await firstValueFrom(
      this.http.put<{ retrocession: InvoiceRetrocession }>(`${this.baseUrl}/billing/invoices/${invoiceId}/retrocession`, retrocession)
    );
    return response.retrocession;
  }

  async exportBillingOperations(format: 'json' | 'excel', filters?: {
    from?: string;
    to?: string;
    officeId?: number | null;
    userId?: number | 'all' | null;
    mode?: 'standard' | 'analytical';
  }): Promise<Blob> {
    let params = new HttpParams().set('format', format);
    if (filters?.from?.trim()) {
      params = params.set('from', filters.from.trim());
    }
    if (filters?.to?.trim()) {
      params = params.set('to', filters.to.trim());
    }
    if (Number.isInteger(filters?.officeId) && Number(filters?.officeId) > 0) {
      params = params.set('officeId', String(filters?.officeId));
    }
    if (filters?.userId) {
      params = params.set('userId', String(filters?.userId));
    }
    if (filters?.mode === 'analytical') {
      params = params.set('mode', 'analytical');
    }

    return firstValueFrom(
      this.http.get(`${this.baseUrl}/billing/export`, {
        params,
        responseType: 'blob'
      })
    );
  }

  async exportRecettesJournal(filters?: {
    from?: string;
    to?: string;
    officeId?: number | null;
    userId?: number | 'all' | null;
  }): Promise<Blob> {
    let params = new HttpParams().set('format', 'csv');
    if (filters?.from?.trim()) {
      params = params.set('from', filters.from.trim());
    }
    if (filters?.to?.trim()) {
      params = params.set('to', filters.to.trim());
    }
    if (Number.isInteger(filters?.officeId) && Number(filters?.officeId) > 0) {
      params = params.set('officeId', String(filters?.officeId));
    }
    if (filters?.userId) {
      params = params.set('userId', String(filters?.userId));
    }

    return firstValueFrom(
      this.http.get(`${this.baseUrl}/billing/recettes`, {
        params,
        responseType: 'blob'
      })
    );
  }

  async getBillingMonthlyRevenue(officeId?: number | null): Promise<BillingMonthlyRevenue> {
    let params = new HttpParams();
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }

    const response = await firstValueFrom(
      this.http.get<Partial<BillingMonthlyRevenue>>(`${this.baseUrl}/billing/monthly-revenue`, { params })
    );
    return {
      amountCents: Number(response.amountCents ?? 0),
      previousToDateCents: Number(response.previousToDateCents ?? 0),
      previousToDateDay: Number(response.previousToDateDay ?? 0),
      previousToDateMonth: Number(response.previousToDateMonth ?? 0),
      currency: String(response.currency ?? 'EUR')
    };
  }

  async getDashboard(officeId: number | null, period: AppointmentPeriod): Promise<DashboardPayload> {
    let params = new HttpParams({ fromObject: period });
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }

    return firstValueFrom(this.http.get<DashboardPayload>(`${this.baseUrl}/dashboard`, { params }));
  }

  async queryStatistics(query: StatisticsQuery, charts: StatisticsChartDefinition[]): Promise<StatisticsPayload> {
    return firstValueFrom(this.http.post<StatisticsPayload>(`${this.baseUrl}/statistics/query`, { ...query, charts }));
  }

  async getStatisticsCharts(officeId: number | null): Promise<StatisticsSavedChart[]> {
    const params = officeId == null ? new HttpParams() : new HttpParams().set('officeId', String(officeId));
    const { charts } = await firstValueFrom(this.http.get<{ charts: StatisticsSavedChart[] }>(`${this.baseUrl}/statistics/charts`, { params }));
    return charts;
  }

  async saveStatisticsChart(id: number | null, chart: StatisticsChartInput): Promise<void> {
    const url = `${this.baseUrl}/statistics/charts`;
    await firstValueFrom(id == null ? this.http.post(url, chart) : this.http.put(`${url}/${id}`, chart));
  }

  async deleteStatisticsChart(id: number): Promise<void> {
    await firstValueFrom(this.http.delete(`${this.baseUrl}/statistics/charts/${id}`));
  }

  async getConfig(): Promise<AppConfig> {
    return firstValueFrom(this.http.get<AppConfig>(`${this.baseUrl}/config`));
  }

  async getChangelog(): Promise<ChangelogEntry[]> {
    return firstValueFrom(this.http.get<ChangelogEntry[]>(`${this.baseUrl}/changelog`));
  }

  /** Verification des mises a jour (gardee en cache 6 h par le serveur, sauf `refresh`). */
  async getSystemUpdate(refresh = false): Promise<SystemUpdateInfo> {
    const params = refresh ? new HttpParams().set('refresh', '1') : undefined;
    return firstValueFrom(this.http.get<SystemUpdateInfo>(`${this.baseUrl}/system/update`, { params }));
  }

  async setUpdateChannel(channel: UpdateChannel): Promise<UpdateChannel> {
    const response = await firstValueFrom(
      this.http.put<{ channel: UpdateChannel }>(`${this.baseUrl}/system/update/channel`, { channel })
    );
    return response.channel;
  }

  async getSystemUpdateStatus(): Promise<SystemUpdateStatus & { current: string }> {
    return firstValueFrom(this.http.get<SystemUpdateStatus & { current: string }>(`${this.baseUrl}/system/update/status`));
  }

  /**
   * Declenche l'installation (super-administrateur, mot de passe redemande).
   * `tag` : version affichee a l'ecran ; le serveur refuse (409) si une autre
   * version a ete publiee entre-temps.
   */
  async triggerSystemUpdate(password: string, tag?: string): Promise<{ started: boolean; tag: string }> {
    return firstValueFrom(
      this.http.post<{ started: boolean; tag: string }>(`${this.baseUrl}/system/update`, { password, tag })
    );
  }

  async getAntecedentTypes(): Promise<string[]> {
    const response = await firstValueFrom(
      this.http.get<AntecedentTypesPayload>(`${this.baseUrl}/antecedent-types`)
    );

    return response.types;
  }

  /** Antécédents à cocher du cabinet ; `null` : liste d'origine. */
  async getAntecedentGroups(officeId: number | null): Promise<AntecedentGroup[] | null> {
    const response = await firstValueFrom(
      this.http.get<{ groups: AntecedentGroup[] | null }>(`${this.baseUrl}/antecedent-groups`, { params: officeId ? { officeId } : {} })
    );
    return response.groups;
  }

  async getPatientAntecedents(id: number): Promise<PatientAntecedentRecord[]> {
    const response = await firstValueFrom(
      this.http.get<PatientAntecedentsPayload>(`${this.baseUrl}/patients/${id}/antecedents`)
    );

    return Array.isArray(response.antecedents) ? response.antecedents : [];
  }

  async getNewPatientDraft(): Promise<NewPatientDraft | null> {
    const response = await firstValueFrom(
      this.http.get<NewPatientDraftPayload>(`${this.baseUrl}/patient-drafts/new-patient`)
    );

    return response.draft;
  }

  async saveNewPatientDraft(step: number, payload: CreatePatientPayload): Promise<void> {
    await firstValueFrom(
      this.http.put<void>(`${this.baseUrl}/patient-drafts/new-patient`, { step, payload })
    );
  }

  async deleteNewPatientDraft(): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/patient-drafts/new-patient`));
  }

  async getNewOfficeDraft(): Promise<NewOfficeDraft | null> {
    const response = await firstValueFrom(
      this.http.get<NewOfficeDraftPayload>(`${this.baseUrl}/office-drafts/new-office`)
    );

    return response.draft;
  }

  async saveNewOfficeDraft(step: number, payload: CreateOfficePayload): Promise<void> {
    await firstValueFrom(
      this.http.put<void>(`${this.baseUrl}/office-drafts/new-office`, { step, payload })
    );
  }

  async deleteNewOfficeDraft(): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/office-drafts/new-office`));
  }

  async getNewConsultationDraft(patientId: number): Promise<NewConsultationDraft | null> {
    const response = await firstValueFrom(
      this.http.get<NewConsultationDraftPayload>(
        `${this.baseUrl}/patients/${patientId}/consultation-drafts/new-consultation`
      )
    );

    return response.draft;
  }

  async saveNewConsultationDraft(patientId: number, payload: CreatePatientConsultationPayload): Promise<void> {
    await firstValueFrom(
      this.http.put<void>(
        `${this.baseUrl}/patients/${patientId}/consultation-drafts/new-consultation`,
        { step: 1, payload }
      )
    );
  }

  async deleteNewConsultationDraft(patientId: number): Promise<void> {
    await firstValueFrom(
      this.http.delete<void>(`${this.baseUrl}/patients/${patientId}/consultation-drafts/new-consultation`)
    );
  }

  async getPractitioners(): Promise<Practitioner[]> {
    const response = await firstValueFrom(
      this.http.get<PractitionersPayload>(`${this.baseUrl}/practitioners`)
    );

    return response.practitioners;
  }

  async getConsultationContext(officeId?: number | null): Promise<ConsultationContextPayload> {
    let params = new HttpParams();
    if (Number.isInteger(officeId) && Number(officeId) > 0) {
      params = params.set('officeId', String(officeId));
    }

    return firstValueFrom(this.http.get<ConsultationContextPayload>(`${this.baseUrl}/consultation-context`, { params }));
  }

  async updateAppointmentConsultationMeta(
    appointmentId: number,
    payload: UpdateAppointmentConsultationMetaPayload
  ): Promise<ConsultationMetaSummary> {
    const response = await firstValueFrom(
      this.http.patch<{ consultation: ConsultationMetaSummary }>(
        `${this.baseUrl}/appointments/${appointmentId}/consultation-meta`,
        payload
      )
    );

    return response.consultation;
  }

  async getPatientIdByAppointment(appointmentId: number): Promise<number> {
    const response = await firstValueFrom(
      this.http.get<{ patientId: number }>(`${this.baseUrl}/appointments/${appointmentId}/patient`)
    );

    return Number(response.patientId);
  }

  async getPatientDetail(id: number): Promise<PatientDetail> {
    const response = await firstValueFrom(
      this.http.get<{ patient: PatientDetail }>(`${this.baseUrl}/patients/${id}`)
    );
    return response.patient;
  }

  async getPatientConsultations(id: number): Promise<ConsultationRecord[]> {
    const response = await firstValueFrom(
      this.http.get<{ consultations: ConsultationRecord[] }>(`${this.baseUrl}/patients/${id}/consultations`)
    );
    return response.consultations;
  }

  async setConsultationNotBillable(
    id: number,
    choice: { notBillable: boolean; freeReason?: FreeConsultationReason | ''; freeComment?: string }
  ): Promise<void> {
    await firstValueFrom(this.http.put(`${this.baseUrl}/consultations/${id}/billable`, choice));
  }

  async updateConsultation(id: number, payload: ConsultationUpdatePayload): Promise<ConsultationRecord> {
    const response = await firstValueFrom(
      this.http.patch<{ consultation: ConsultationRecord }>(`${this.baseUrl}/consultations/${id}`, payload)
    );

    return response.consultation;
  }

  async createPatientConsultation(id: number, payload: CreatePatientConsultationPayload): Promise<ConsultationRecord> {
    const response = await firstValueFrom(
      this.http.post<{ consultation: ConsultationRecord }>(`${this.baseUrl}/patients/${id}/consultations`, payload)
    );

    return response.consultation;
  }

  async createBillingInvoice(payload: BillingInvoiceCreatePayload): Promise<{ invoiceId: number; invoiceNumber: string; retrocession: InvoiceRetrocession; issuer: InvoiceIssuer | null }> {
    const response = await firstValueFrom(
      this.http.post<{ invoiceId: number; invoiceNumber: string; retrocession: InvoiceRetrocession; issuer: InvoiceIssuer | null }>(`${this.baseUrl}/billing/invoices`, payload)
    );
    return response;
  }

  async getBillingInvoice(invoiceId: number): Promise<BillingInvoiceDetail> {
    const response = await firstValueFrom(
      this.http.get<{ invoice: BillingInvoiceDetail }>(`${this.baseUrl}/billing/invoices/${invoiceId}`)
    );
    return response.invoice;
  }

  async updateBillingInvoicePayments(invoiceId: number, payload: BillingInvoicePaymentsUpdatePayload): Promise<BillingInvoiceDetail> {
    const response = await firstValueFrom(
      this.http.put<{ invoice: BillingInvoiceDetail }>(`${this.baseUrl}/billing/invoices/${invoiceId}/payments`, payload)
    );
    return response.invoice;
  }

  async deleteBillingInvoice(invoiceId: number): Promise<void> {
    await firstValueFrom(
      this.http.delete(`${this.baseUrl}/billing/invoices/${invoiceId}`)
    );
  }

  // Intégration Microsoft 365 : envoi de documents depuis la boîte du praticien.
  getMicrosoft365State(officeId?: number | null): Promise<Microsoft365State> {
    const params = officeId ? new HttpParams().set('officeId', String(officeId)) : new HttpParams();
    return firstValueFrom(this.http.get<Microsoft365State>(`${this.baseUrl}/integrations/microsoft365`, { params }));
  }

  async saveMicrosoft365Settings(officeId: number, clientId: string, tenantId: string): Promise<Microsoft365Settings | null> {
    const response = await firstValueFrom(
      this.http.put<{ settings: Microsoft365Settings | null }>(`${this.baseUrl}/integrations/microsoft365/settings`, { officeId, clientId, tenantId })
    );
    return response.settings;
  }

  startMicrosoft365DeviceFlow(officeId: number): Promise<Microsoft365DeviceCode> {
    return firstValueFrom(this.http.post<Microsoft365DeviceCode>(`${this.baseUrl}/integrations/microsoft365/device/start`, { officeId }));
  }

  pollMicrosoft365DeviceFlow(): Promise<Microsoft365DevicePoll> {
    return firstValueFrom(this.http.post<Microsoft365DevicePoll>(`${this.baseUrl}/integrations/microsoft365/device/poll`, {}));
  }

  async getMicrosoft365AuthorizeUrl(officeId: number, origin: string): Promise<string> {
    const response = await firstValueFrom(
      this.http.post<{ url: string }>(`${this.baseUrl}/integrations/microsoft365/authorize`, { officeId, origin })
    );
    return response.url;
  }

  async disconnectMicrosoft365(): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/integrations/microsoft365/account`));
  }

  getSmtpAccount(): Promise<{ account: SmtpAccount | null }> {
    return firstValueFrom(this.http.get<{ account: SmtpAccount | null }>(`${this.baseUrl}/integrations/smtp`));
  }

  saveSmtpAccount(input: SmtpAccountInput): Promise<{ account: SmtpAccount }> {
    return firstValueFrom(this.http.put<{ account: SmtpAccount }>(`${this.baseUrl}/integrations/smtp`, input));
  }

  deleteSmtpAccount(): Promise<{ account: null }> {
    return firstValueFrom(this.http.delete<{ account: null }>(`${this.baseUrl}/integrations/smtp`));
  }

  sendPatientEmail(patientId: number, payload: PatientEmailPayload): Promise<{ sent: boolean; from: string; via: 'microsoft365' | 'smtp' }> {
    return firstValueFrom(this.http.post<{ sent: boolean; from: string; via: 'microsoft365' | 'smtp' }>(`${this.baseUrl}/patients/${patientId}/email`, payload));
  }

  async getPatientDocuments(id: number): Promise<PatientDocumentSummary[]> {
    const response = await firstValueFrom(
      this.http.get<{ documents: PatientDocumentSummary[] }>(`${this.baseUrl}/patients/${id}/documents`)
    );

    return response.documents;
  }

  async getPatientDocument(documentRef: string): Promise<PatientDocumentDetail> {
    const response = await firstValueFrom(
      this.http.get<{ document: PatientDocumentDetail }>(`${this.baseUrl}/patient-documents/${encodeURIComponent(documentRef)}`)
    );

    return response.document;
  }

  async createPatientDocument(patientId: number, payload: CreatePatientDocumentPayload): Promise<PatientDocumentSummary> {
    const response = await firstValueFrom(
      this.http.post<{ document: PatientDocumentSummary }>(`${this.baseUrl}/patients/${patientId}/documents`, payload)
    );

    return response.document;
  }

  async updatePatientDocument(documentRef: string, payload: UpdatePatientDocumentPayload): Promise<PatientDocumentSummary> {
    const response = await firstValueFrom(
      this.http.patch<{ document: PatientDocumentSummary }>(
        `${this.baseUrl}/patient-documents/${encodeURIComponent(documentRef)}`,
        payload
      )
    );

    return response.document;
  }

  async deletePatientDocument(documentRef: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<void>(`${this.baseUrl}/patient-documents/${encodeURIComponent(documentRef)}`)
    );
  }

  async getPatientAuditLogs(id: number): Promise<PatientAuditLog[]> {
    const response = await firstValueFrom(
      this.http.get<{ logs: PatientAuditLog[] }>(`${this.baseUrl}/patients/${id}/audit-logs`)
    );
    return response.logs;
  }

  async updatePatient(id: number, payload: UpdatePatientPayload): Promise<void> {
    await firstValueFrom(this.http.put<void>(`${this.baseUrl}/patients/${id}`, payload));
  }

  async withdrawPatientConsent(id: number): Promise<{ consentWithdrawnAt: string }> {
    const response = await firstValueFrom(
      this.http.post<{ consentWithdrawnAt: string }>(`${this.baseUrl}/patients/${id}/withdraw-consent`, {})
    );
    return response;
  }

  async getAccessProfiles(): Promise<AccessProfile[]> {
    const response = await firstValueFrom(
      this.http.get<AccessProfilesPayload>(`${this.baseUrl}/access-profiles`)
    );

    return response.profiles;
  }

  async createAccessProfile(label: string, description: string): Promise<AccessProfile> {
    const response = await firstValueFrom(
      this.http.post<{ profile: AccessProfile }>(`${this.baseUrl}/access-profiles`, {
        label,
        description
      })
    );

    return response.profile;
  }

  async updateAccessProfileRights(profileId: string, payload: UpdateAccessProfileRightsPayload): Promise<void> {
    await firstValueFrom(
      this.http.put<void>(`${this.baseUrl}/access-profiles/${encodeURIComponent(profileId)}/rights`, payload)
    );
  }

  async updateCurrentUserAccessProfile(profileId: string): Promise<void> {
    await firstValueFrom(this.http.put<void>(`${this.baseUrl}/auth/me/access-profile`, { profileId }));
  }

  async getUsers(): Promise<AccessManagedUser[]> {
    const response = await firstValueFrom(
      this.http.get<AccessManagedUsersPayload>(`${this.baseUrl}/users`)
    );

    return response.users;
  }

  async updateUserAccessProfile(userId: number, profileId: string): Promise<void> {
    await firstValueFrom(
      this.http.put<void>(`${this.baseUrl}/users/${userId}/access-profile`, { profileId })
    );
  }

  async createUserAccount(payload: UserAccountPayload): Promise<{ user: AccessManagedUser; invitationSent?: boolean }> {
    return firstValueFrom(
      this.http.post<{ user: AccessManagedUser; invitationSent?: boolean }>(`${this.baseUrl}/users`, payload)
    );
  }

  async updateUserAccount(userId: number, payload: UserAccountPayload): Promise<void> {
    await firstValueFrom(
      this.http.put<void>(`${this.baseUrl}/users/${userId}`, payload)
    );
  }

  async deleteUserAccount(userId: number): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/users/${userId}`));
  }

  async resetUserPassword(userId: number): Promise<string> {
    const response = await firstValueFrom(
      this.http.post<{ tempPassword: string }>(`${this.baseUrl}/users/${userId}/reset-password`, {})
    );
    return response.tempPassword;
  }

  async downloadDataBackup(): Promise<Blob> {
    return firstValueFrom(
      this.http.get(`${this.baseUrl}/data-management/backup`, {
        responseType: 'blob'
      })
    );
  }

  async restoreDataBackup(payload: unknown): Promise<BackupRestoreResult> {
    return firstValueFrom(
      this.http.post<BackupRestoreResult>(`${this.baseUrl}/data-management/restore`, payload)
    );
  }

  async getRetentionStatus(): Promise<{
    expiringSoon: Array<{ id: number; retentionUntil: string; isExpired: boolean }>;
    eligibleForAnonymization: Array<{ id: number; retentionUntil: string; processingRestricted: boolean }>;
  }> {
    return firstValueFrom(
      this.http.get<{
        expiringSoon: Array<{ id: number; retentionUntil: string; isExpired: boolean }>;
        eligibleForAnonymization: Array<{ id: number; retentionUntil: string; processingRestricted: boolean }>;
      }>(`${this.baseUrl}/data-management/retention-status`)
    );
  }

  async anonymizeExpiredPatients(patientIds: number[]): Promise<{
    anonymizedCount: number;
    anonymized: number[];
    skipped: Array<{ id: number; reason: string }>;
  }> {
    return firstValueFrom(
      this.http.post<{
        anonymizedCount: number;
        anonymized: number[];
        skipped: Array<{ id: number; reason: string }>;
      }>(`${this.baseUrl}/data-management/anonymize-expired`, { patientIds })
    );
  }

  async downloadEncryptedDataBackup(passphrase: string): Promise<Blob> {
    return firstValueFrom(
      this.http.post(`${this.baseUrl}/data-management/backup/encrypted`, { passphrase }, {
        responseType: 'blob'
      })
    );
  }

  /** Offre hébergée : « Télécharger mon cabinet », sauvegarde chiffrée complète confirmée par le mot de passe. */
  async downloadOfficeArchive(password: string, passphrase: string): Promise<Blob> {
    return firstValueFrom(this.http.post(`${this.baseUrl}/data-management/office-download`, { password, passphrase }, { responseType: 'blob' }));
  }

  /** Premier démarrage : restaure une sauvegarde (.zip, ou .osteobackup avec sa phrase de passe) sur l'installation vide. */
  async restoreSetupBackup(archiveBase64: string, passphrase: string, setupCode: string): Promise<BackupRestoreResult> {
    return firstValueFrom(
      this.http.post<BackupRestoreResult>(`${this.baseUrl}/setup/restore`, { archiveBase64, passphrase }, { headers: { 'x-setup-code': setupCode } })
    );
  }

  async restoreEncryptedDataBackup(archiveBase64: string, passphrase: string): Promise<BackupRestoreResult> {
    return firstValueFrom(
      this.http.post<BackupRestoreResult>(`${this.baseUrl}/data-management/restore/encrypted`, {
        archiveBase64,
        passphrase
      })
    );
  }

  async downloadDataImportTemplate(format: DataImportFormat, dataset: DataImportDataset): Promise<Blob> {
    const params = new HttpParams()
      .set('format', format)
      .set('dataset', dataset);

    return firstValueFrom(
      this.http.get(`${this.baseUrl}/data-management/import-template`, {
        params,
        responseType: 'blob'
      })
    );
  }

  async importDataFile(payload: DataImportPayload): Promise<DataImportResult> {
    return firstValueFrom(
      this.http.post<DataImportResult>(`${this.baseUrl}/data-management/import`, payload)
    );
  }

  async getWebosteoReconciliation(officeId: number): Promise<WebosteoReconciliation> {
    return firstValueFrom(
      this.http.get<WebosteoReconciliation>(`${this.baseUrl}/data-management/webosteo-reconciliation`, { params: { officeId } })
    );
  }

  async applyWebosteoReconciliation(payload: WebosteoReconciliationPayload): Promise<WebosteoReconciliationResult> {
    return firstValueFrom(
      this.http.post<WebosteoReconciliationResult>(`${this.baseUrl}/data-management/webosteo-reconciliation`, payload)
    );
  }

  async importWebosteoData(payload: WebosteoImportPayload): Promise<WebosteoImportResult> {
    return firstValueFrom(
      this.http.post<WebosteoImportResult>(`${this.baseUrl}/data-management/webosteo-import`, payload)
    );
  }

  async getDoctolibTokens(): Promise<DoctolibToken[]> {
    const response = await firstValueFrom(
      this.http.get<{ tokens: DoctolibToken[] }>(`${this.baseUrl}/integrations/doctolib/tokens`)
    );
    return response.tokens ?? [];
  }

  async createDoctolibToken(payload: { label?: string; officeId?: number | null; password: string }): Promise<DoctolibTokenCreated> {
    return firstValueFrom(
      this.http.post<DoctolibTokenCreated>(`${this.baseUrl}/integrations/doctolib/tokens`, payload)
    );
  }

  async revokeDoctolibToken(id: number): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/integrations/doctolib/tokens/${id}`));
  }

  async getPhoneCalendar(): Promise<PhoneCalendar> {
    return firstValueFrom(this.http.get<PhoneCalendar>(`${this.baseUrl}/agenda/phone-calendar`));
  }

  async downloadPhoneCalendar(initials: boolean): Promise<Blob> {
    return firstValueFrom(
      this.http.get(`${this.baseUrl}/agenda/phone-calendar/file`, { params: { initials: initials ? '1' : '0' }, responseType: 'blob' })
    );
  }

  async createPhoneCalendarLink(password: string, showInitials: boolean): Promise<{ url: string; link: PhoneCalendarLink }> {
    return firstValueFrom(
      this.http.post<{ url: string; link: PhoneCalendarLink }>(`${this.baseUrl}/agenda/phone-calendar/link`, { password, showInitials })
    );
  }

  async removePhoneCalendarLink(): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/agenda/phone-calendar/link`));
  }

  async getAuditLogs(limit = 100): Promise<SystemAuditLog[]> {
    const params = new HttpParams().set('limit', String(limit));
    const response = await firstValueFrom(
      this.http.get<{ logs: SystemAuditLog[] }>(`${this.baseUrl}/audit-logs`, { params })
    );

    return response.logs;
  }

  async getAuditLogIntegrity(): Promise<AuditLogIntegrity> {
    return firstValueFrom(this.http.get<AuditLogIntegrity>(`${this.baseUrl}/audit-logs/integrity`));
  }

  async getSetupSecurityAuditLogs(limit = 100, event = ''): Promise<SystemAuditLog[]> {
    let params = new HttpParams().set('limit', String(limit));
    if (event.trim().length > 0 && event !== 'all') {
      params = params.set('event', event.trim());
    }

    const response = await firstValueFrom(
      this.http.get<{ logs: SystemAuditLog[] }>(`${this.baseUrl}/audit-logs/security/setup`, { params })
    );

    return response.logs;
  }

  async getGeneralSettings(): Promise<GeneralSettingsPayload> {
    const response = await firstValueFrom(
      this.http.get<{ settings: GeneralSettingsPayload }>(`${this.baseUrl}/settings/general`)
    );

    return response.settings;
  }

  async updateGeneralSettings(payload: GeneralSettingsPayload): Promise<GeneralSettingsPayload> {
    const response = await firstValueFrom(
      this.http.put<{ settings: GeneralSettingsPayload }>(`${this.baseUrl}/settings/general`, payload)
    );

    return response.settings;
  }

  async getAgendaSettings(): Promise<AgendaSettingsPayload> {
    const response = await firstValueFrom(
      this.http.get<{ settings: AgendaSettingsPayload }>(`${this.baseUrl}/settings/agenda`)
    );

    return response.settings;
  }

  async updateAgendaSettings(payload: AgendaSettingsPayload): Promise<AgendaSettingsPayload> {
    const response = await firstValueFrom(
      this.http.put<{ settings: AgendaSettingsPayload }>(`${this.baseUrl}/settings/agenda`, payload)
    );

    return response.settings;
  }

  async getMyAgendaPreferences(): Promise<UserAgendaPreferences> {
    const response = await firstValueFrom(
      this.http.get<{ preferences: UserAgendaPreferences }>(`${this.baseUrl}/profile/agenda-preferences`)
    );

    return response.preferences;
  }

  async updateMyAgendaPreferences(payload: UserAgendaPreferences): Promise<UserAgendaPreferences> {
    const response = await firstValueFrom(
      this.http.put<{ preferences: UserAgendaPreferences }>(`${this.baseUrl}/profile/agenda-preferences`, payload)
    );

    return response.preferences;
  }

  async saveHomeLayout(layout: { main: string[]; side: string[] }): Promise<void> {
    await firstValueFrom(this.http.put(`${this.baseUrl}/profile/home-layout`, layout));
  }

  async getMyUserProfile(): Promise<MyUserProfile> {
    const response = await firstValueFrom(
      this.http.get<{ profile: MyUserProfile }>(`${this.baseUrl}/profile/me`)
    );

    return response.profile;
  }

  async updateMyUserProfile(payload: UpdateMyUserProfilePayload): Promise<void> {
    await firstValueFrom(this.http.put<void>(`${this.baseUrl}/profile/me`, payload));
  }

  async getOffices(): Promise<Office[]> {
    const response = await firstValueFrom(
      this.http.get<OfficesPayload>(`${this.baseUrl}/offices`)
    );

    return response.offices;
  }

  async createOffice(payload: CreateOfficePayload): Promise<Office> {
    const response = await firstValueFrom(
      this.http.post<{ office: Office }>(`${this.baseUrl}/offices`, payload)
    );

    return response.office;
  }

  async updateOffice(id: number, payload: UpdateOfficePayload): Promise<Office> {
    const response = await firstValueFrom(
      this.http.put<{ office: Office }>(`${this.baseUrl}/offices/${id}`, payload)
    );

    return response.office;
  }

  async deleteOffice(id: number): Promise<void> {
    await firstValueFrom(
      this.http.delete<{ message: string }>(`${this.baseUrl}/offices/${id}`)
    );
  }

  async reorderOffices(officeIds: number[]): Promise<Office[]> {
    const response = await firstValueFrom(
      this.http.post<OfficesPayload>(`${this.baseUrl}/offices/reorder`, { officeIds })
    );

    return response.offices;
  }

  async getOfficeDelegations(officeId: number): Promise<OfficeUserDelegation[]> {
    const response = await firstValueFrom(
      this.http.get<{ delegations: OfficeUserDelegation[] }>(`${this.baseUrl}/offices/${officeId}/delegations`)
    );

    return response.delegations;
  }

  async addOfficeDelegation(officeId: number, userId: number, profileId: string): Promise<OfficeUserDelegation[]> {
    const response = await firstValueFrom(
      this.http.post<{ delegations: OfficeUserDelegation[] }>(`${this.baseUrl}/offices/${officeId}/delegations`, { userId, profileId })
    );

    return response.delegations;
  }

  async updateOfficeDelegation(officeId: number, userId: number, profileId: string): Promise<OfficeUserDelegation[]> {
    const response = await firstValueFrom(
      this.http.put<{ delegations: OfficeUserDelegation[] }>(`${this.baseUrl}/offices/${officeId}/delegations/${userId}`, { profileId })
    );

    return response.delegations;
  }

  async deleteOfficeDelegation(officeId: number, userId: number): Promise<OfficeUserDelegation[]> {
    const response = await firstValueFrom(
      this.http.delete<{ delegations: OfficeUserDelegation[] }>(`${this.baseUrl}/offices/${officeId}/delegations/${userId}`)
    );

    return response.delegations;
  }

  async exportOfficeDelegations(officeId: number): Promise<Blob> {
    return firstValueFrom(
      this.http.get(`${this.baseUrl}/offices/${officeId}/delegations/export`, {
        responseType: 'blob'
      })
    );
  }

  async downloadPatientRgpdExport(patientId: number): Promise<Blob> {
    return firstValueFrom(
      this.http.get(`${this.baseUrl}/patients/${patientId}/export`, {
        responseType: 'blob'
      })
    );
  }

  async rescheduleAppointment(id: number, payload: RescheduleAppointmentPayload): Promise<void> {
    await firstValueFrom(
      this.http.patch<void>(`${this.baseUrl}/appointments/${id}/reschedule`, payload)
    );
  }

  /** Note, corrige ou retire (null) la présence ; renvoie l'état à afficher. */
  async setAttendance(id: number, attendance: Attendance | null): Promise<{ status: string; attendanceDetail: AttendanceDetail | null }> {
    const { appointment } = await firstValueFrom(
      this.http.patch<{ appointment: { status: string; attendanceDetail: AttendanceDetail | null } }>(`${this.baseUrl}/appointments/${id}/attendance`, { attendance })
    );
    return { status: appointment.status, attendanceDetail: appointment.attendanceDetail };
  }

  /** Crée tous les créneaux d'une absence, ou aucun. */
  async createAbsence(payload: CreateAbsencePayload): Promise<void> {
    await firstValueFrom(this.http.post<void>(`${this.baseUrl}/appointments/absence`, payload));
  }

  async getPersonalAbsence(id: number): Promise<PersonalAbsence> {
    return firstValueFrom(this.http.get<PersonalAbsence>(`${this.baseUrl}/appointments/${id}/absence`));
  }

  async previewPersonalAbsence(id: number, range: { startsAt: string; endsAt: string | null }): Promise<AbsencePreview> {
    return firstValueFrom(this.http.post<AbsencePreview>(`${this.baseUrl}/appointments/${id}/absence/preview`, range));
  }

  /** `ids` et `conflictIds` : ce que la personne a vu ; refus si l'agenda a changé depuis. */
  async updatePersonalAbsence(id: number, change: { startsAt: string; endsAt: string | null; label: string; ids: number[]; conflictIds: number[] }): Promise<void> {
    await firstValueFrom(this.http.put<void>(`${this.baseUrl}/appointments/${id}/absence`, change));
  }

  /** Suppression définitive de créneaux personnels ; le serveur refuse le rendez-vous d'un patient. */
  async deletePersonalSlots(id: number, scope: PersonalSlotScope, ids: number[]): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/appointments/${id}/personal`, { body: { scope, ids } }));
  }

  async cancelAppointment(id: number, payload: CancelAppointmentPayload): Promise<void> {
    await firstValueFrom(
      this.http.patch<void>(`${this.baseUrl}/appointments/${id}/cancel`, payload)
    );
  }
}
