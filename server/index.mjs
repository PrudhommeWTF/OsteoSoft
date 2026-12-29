import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import argon2 from 'argon2';
import Database from 'better-sqlite3';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { fileTypeFromBuffer } from 'file-type';
import helmet from 'helmet';
import JSZip from 'jszip';
import jwt from 'jsonwebtoken';
import ExcelJS from 'exceljs';
import { z } from 'zod';

import { createFieldCrypto } from './lib/crypto.mjs';
import { markBaselineIfEmpty, migrationsToReplayAfterRestore, runMigrations } from './lib/migrations.mjs';
import { createCalendarFeed } from './lib/calendar-feed.mjs';
import {
  SERIES_MAX_APPOINTMENTS, SERIES_MAX_WEEKS, SeriesRefusal, buildSeriesDates, createAppointmentSeries, formatSeriesDate
} from './lib/appointment-series.mjs';
import { createFreeSlots } from './lib/free-slots.mjs';
import { createDoctolibIntegration, officesUsingDoctolib } from './lib/doctolib-integration.mjs';
import { ATTENDANCES, attendanceDetailSql, cancellationOrigins, planAttendance, statusSql, summarizeAttendance } from './lib/attendance.mjs';
import { createDoctolibSync, SyncRefusal, DOCTOLIB_STATUSES, SYNC_MAX_APPOINTMENTS, SYNC_MAX_DAYS } from './lib/doctolib-sync.mjs';
import { mapAuditLogRow, createAuditLog, auditRequestContext, backfillAuditActorNames, AUDIT_AUTHOR_SQL } from './lib/audit.mjs';
import {
  SUPER_ADMIN_PROFILE_ID,
  buildAccessRights,
  normalizeAccessRights,
  buildAccessRightsForPermissions,
  createAccessProfileId,
  hasPermission,
  isApplicationSuperAdmin,
  getAccessibleBillingOfficeIds,
  getScopedBillingOfficeIds,
  getOfficeRights,
  hasOfficePermission,
  restrictAccessToPermissions,
  createAccessControl
} from './lib/access.mjs';
import {
  SESSION_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_PATH,
  loadServerConfig,
  limitToBytes,
  assertConfigUsable
} from './lib/config.mjs';
import { BACKUP_MANIFEST_FORMAT, BACKUP_WHOLE_TABLES, MAX_BACKUP_RESTORE_PAYLOAD_BYTES, createBackupService, isPartialBackup, encryptBackupArchive, decryptBackupArchive, isEncryptedBackupArchive } from './lib/backup.mjs';
import {
  ArchiveTooLargeError,
  MAX_ARCHIVE_UNCOMPRESSED_BYTES,
  assertDeclaredZipSize,
  assertZipExtractsWithinLimit,
  createExtractionBudget,
  extractZipEntryLimited
} from './lib/zip-limits.mjs';
import { rekeyBackupData, isBackupFromAnotherKey } from './lib/backup-rekey.mjs';
import { createWebOsteoImport } from './lib/webosteo-import.mjs';
import { installDemoMarkerGuards, isDemoInstance, markDemoInstance, isDemoBackupData } from './lib/demo-instance.mjs';
import { createWebosteoReconciliation } from './lib/webosteo-reconciliation.mjs';
import { createPrimaryDoctorDirectory } from './lib/primary-doctor-directory.mjs';
import { createPatientSearch, fold, parsePatientSearchFilters } from './lib/patient-search.mjs';
import { createPatientRelations, parseRelatedPeople } from './lib/patient-relations.mjs';
import { findDuplicateGroups, MERGE_MOVED_TABLES } from './lib/patient-duplicates.mjs';
import {
  PATIENT_IMPORT_COLUMNS,
  detectCsvDelimiter,
  normalizeImportedBooleanValue,
  normalizeImportedDate,
  normalizeImportedManualPreferenceValue,
  normalizeImportedMaritalStatusValue,
  normalizeImportedSexValue,
  parseImportedAntecedents,
  readPatientImportField
} from './lib/patient-csv-import.mjs';
import { parseListingWorkbook, createListingMatcher } from './lib/webosteo-listing.mjs';
import { openWebosteoDatabase, isClearDatabase, createClearDatabaseMatcher } from './lib/webosteo-clear-database.mjs';
import {
  parseBillingOperationId,
  parseDepositItemId,
  billingPaymentMethodMatchesDepositType,
  buildBillingDateRange,
  buildMonthToDateRanges,
  normalizeInvoiceLineItems,
  normalizeInvoicePayments,
  isRealDate,
  INVALID_DATE_MESSAGE,
  computeInvoiceStatusFromPayments,
  createBillingService
} from './lib/billing.mjs';
import { createMicrosoft365Integration, Microsoft365Error } from './lib/microsoft365.mjs';
import { renderPatientEmailHtml } from './lib/patient-email-template.mjs';
import { createSmtpMail, SmtpMailError } from './lib/smtp-mail.mjs';
import { createSessionStore } from './lib/sessions.mjs';
import { createSetupCode } from './lib/setup-code.mjs';
import { createPasswordTokens, RESET_TOKEN_TTL_MS, INVITE_TOKEN_TTL_MS } from './lib/password-tokens.mjs';
import { createSystemMailer } from './lib/system-mail.mjs';
import { createMfaStore, MFA_POLICIES, MFA_LOCK_MINUTES } from './lib/mfa.mjs';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} from '@simplewebauthn/server';
import { createStatisticsService, isValidChartDefinition } from './lib/statistics.mjs';
import { createAccountingService } from './lib/accounting.mjs';
import {
  OFFICE_OPENING_DAY_KEYS,
  getCalendarColorByIndex,
  getFirstOpeningMinute,
  alignDateToOfficeSlot,
  createAgendaService
} from './lib/agenda.mjs';
import {
  normalizeOfficeConsultationProfiles,
  parseOfficeConsultationProfiles,
  normalizePatientLetterTemplates,
  extractAntecedentCategories,
  parsePatientAntecedentsFromMedicalHistory,
  normalizeConsultationReasonItems,
  buildEmptyConsultationSections,
  normalizeConsultationSectionsPayload,
  hasConsultationSectionsContent,
  normalizePatientSexLabel,
  computePatientRetentionDateIso,
  buildDefaultPatientNotes,
  inferConsultationType,
  buildDataImportPatientKey,
  splitPatientName,
  normalizePersonNameKey,
  UNDECIPHERED_NAME,
  normalizeImportedAntecedentDates,
  CONSULTATION_SECTION_KEYS
} from './lib/patients.mjs';
import { createPatientRecords } from './lib/patient-records.mjs';
import { fetchRelease, normalizeUpdateChannel, semverCmp } from './lib/releases.mjs';
import { selfUpdateCapability, readUpdateStatus, writeUpdateTrigger } from './lib/self-update.mjs';
import {
  normalizeOfficeOpeningHours,
  parseOfficeOpeningHours,
  normalizeOfficeDefaultSessionDurationMinutes,
  normalizeOfficeDevise,
  normalizeOfficeInvoiceColor,
  normalizeOfficeInvoiceNumberFormat,
  normalizeOfficeInvoiceNumberingConfiguration,
  normalizeOfficeLetterTitle,
  normalizeOfficeLetterContent,
  getDefaultOfficePaymentMethods,
  inferPaymentMethodSystemKey,
  normalizeOfficeServiceTypesPayload,
  normalizeOfficePaymentMethodsPayload,
  normalizeOfficeIds
} from './lib/office-settings.mjs';
import { applyOfficeTimeZone, localDateKey } from './lib/time-zone.mjs';

dotenv.config();
// Avant toute date : les dates de facturation se comptent à l'heure du cabinet.
const OFFICE_TIME_ZONE = applyOfficeTimeZone();

const { createRequire } = await import('node:module');
const requireJson = createRequire(import.meta.url);
const packageJson = requireJson('../package.json');
const APP_VERSION = packageJson.version ?? '0.0.0';
const changelogPath = path.resolve(process.cwd(), 'CHANGELOG.md');

const app = express();
// Configuration serveur dérivée de l'environnement (server/lib/config.mjs).
// Les noms locaux sont conservés à l'identique via l'aliasing de la déstructuration
// afin de ne changer aucun site d'appel.
const {
  deployment,
  forcedSettings,
  publicUrl,
  platformSmtp,
  port,
  dataDir,
  dbPath,
  jwtSecret,
  isProduction,
  isDevelopment,
  allowRemoteSetup,
  requestBodyLimit,
  largeRequestBodyLimit,
  maxPatientDocumentBytes: MAX_PATIENT_DOCUMENT_BYTES,
  trustedProxies,
  forceHttpsUpgrade,
  updateCheckEnabled,
  githubRepo,
  githubToken,
  githubApiBase,
  microsoftLoginBase,
  microsoftGraphBase,
  smtpAllowInsecure,
  selfUpdateRefusal,
  selfUpdateHelper,
  sessionRememberMaxAgeMs: SESSION_REMEMBER_MAX_AGE_MS,
  sessionDefaultMaxAgeMs: SESSION_DEFAULT_MAX_AGE_MS,
  sessionRememberTtl: SESSION_REMEMBER_TTL,
  sessionDefaultTtl: SESSION_DEFAULT_TTL,
  auditLogRetentionDays: AUDIT_LOG_RETENTION_DAYS,
  draftRetentionDays: DRAFT_RETENTION_DAYS,
  patientRetentionYears: PATIENT_RETENTION_YEARS,
  patientRetentionMinorUntilAge: PATIENT_RETENTION_MINOR_UNTIL_AGE,
  doctolibTokenTtlDays
} = loadServerConfig();

// Options de retention des dossiers patients (parametrables, defauts 10 ans / 28
// ans pour les mineurs). Utilisees pour calculer les dates d'echeance.
const patientRetentionOptions = {
  years: PATIENT_RETENTION_YEARS,
  minorUntilAge: PATIENT_RETENTION_MINOR_UNTIL_AGE
};
// Enveloppe liee a la configuration, utilisee partout a la place de l'appel brut.
const computePatientRetentionDate = (/** @type {any} */ birthDateIso) =>
  computePatientRetentionDateIso(birthDateIso, patientRetentionOptions);
const CURRENT_CONSENT_FORM_VERSION = '1.0';

// Garde de démarrage : refuse la clé JWT publique de développement hors mode
// développement, avertit si elle est utilisée en développement.
assertConfigUsable({ isDevelopment, jwtSecret }, { onWarn: (message) => console.warn(message) });
console.log(`Mode de déploiement : ${deployment}${forcedSettings.length ? ` (réglages imposés : ${forcedSettings.join(', ')})` : ''}`);

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}
const setupCode = createSetupCode(dataDir);

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('secure_delete = ON');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('temp_store = MEMORY');

// Migration: Rename patient_drafts table to draft
try {
  const tableExists = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='patient_drafts'`
  ).get();
  
  if (tableExists) {
    // Check if draft table already exists
    const draftExists = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='draft'`
    ).get();
    
    if (!draftExists) {
      // Rename the table
      db.exec('ALTER TABLE patient_drafts RENAME TO draft');
      console.log('✓ Migrated patient_drafts table to draft');
    }
  }
} catch (err) {
  console.warn('Migration check failed (may be normal if tables don\'t exist yet):', err.message);
}

// Migration: add office_id and consultation_id to invoices table
try {
  const cols = db.prepare(`PRAGMA table_info(invoices)`).all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('office_id')) {
    db.exec('ALTER TABLE invoices ADD COLUMN office_id INTEGER REFERENCES offices(id) ON DELETE SET NULL');
    console.log('✓ Added office_id column to invoices');
  }
  if (cols.length > 0 && !cols.includes('consultation_id')) {
    db.exec('ALTER TABLE invoices ADD COLUMN consultation_id INTEGER REFERENCES consultations(id) ON DELETE SET NULL');
    console.log('✓ Added consultation_id column to invoices');
  }
  if (cols.length > 0 && !cols.includes('payment_method')) {
    db.exec("ALTER TABLE invoices ADD COLUMN payment_method TEXT NOT NULL DEFAULT ''");
    console.log('✓ Added payment_method column to invoices');
  }
} catch (err) {
  console.warn('invoices migration failed:', err.message);
}

// Migration: add system_key to payment_methods and backfill known defaults
try {
  const cols = db.prepare(`PRAGMA table_info(payment_methods)`).all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('system_key')) {
    db.exec("ALTER TABLE payment_methods ADD COLUMN system_key TEXT NOT NULL DEFAULT ''");
    console.log('✓ Added system_key column to payment_methods');
  }
} catch (err) {
  console.warn('payment_methods migration failed:', err.message);
}

// Migration: add bordereau metadata columns for accounting_deposits
try {
  const cols = db.prepare(`PRAGMA table_info(accounting_deposits)`).all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('deposit_code')) {
    db.exec("ALTER TABLE accounting_deposits ADD COLUMN deposit_code TEXT NOT NULL DEFAULT ''");
    console.log('✓ Added deposit_code column to accounting_deposits');
  }
  if (cols.length > 0 && !cols.includes('account_label')) {
    db.exec("ALTER TABLE accounting_deposits ADD COLUMN account_label TEXT NOT NULL DEFAULT ''");
    console.log('✓ Added account_label column to accounting_deposits');
  }
} catch (err) {
  console.warn('accounting_deposits migration failed:', err.message);
}

// Migration: add GDPR consent detail columns to patients table
try {
  const cols = db.prepare(`PRAGMA table_info(patients)`).all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('consent_signed_at')) {
    db.exec('ALTER TABLE patients ADD COLUMN consent_signed_at TEXT');
    console.log('✓ Added consent_signed_at column to patients');
  }
  if (cols.length > 0 && !cols.includes('consent_form_version')) {
    db.exec("ALTER TABLE patients ADD COLUMN consent_form_version TEXT NOT NULL DEFAULT '1.0'");
    console.log('✓ Added consent_form_version column to patients');
  }
  if (cols.length > 0 && !cols.includes('consent_withdrawn_at')) {
    db.exec('ALTER TABLE patients ADD COLUMN consent_withdrawn_at TEXT');
    console.log('✓ Added consent_withdrawn_at column to patients');
  }
} catch (err) {
  console.warn('patients consent columns migration failed:', err.message);
}

// Migration: add processing_restricted column to patients table (RGPD Art. 18)
try {
  const cols = db.prepare(`PRAGMA table_info(patients)`).all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('processing_restricted')) {
    db.exec('ALTER TABLE patients ADD COLUMN processing_restricted INTEGER NOT NULL DEFAULT 0');
    console.log('✓ Added processing_restricted column to patients');
  }
} catch (err) {
  console.warn('patients processing_restricted migration failed:', err.message);
}

// Migration: add must_change_password column to users table
try {
  const cols = db.prepare(`PRAGMA table_info(users)`).all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('must_change_password')) {
    db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
    console.log('✓ Added must_change_password column to users');
  }
} catch (err) {
  console.warn('users must_change_password migration failed:', err.message);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'practitioner',
    is_active INTEGER NOT NULL DEFAULT 1,
    office_id INTEGER,
    last_name TEXT NOT NULL DEFAULT '',
    first_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    mobile_phone TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT 'France',
    siret TEXT NOT NULL DEFAULT '',
    adeli_code TEXT NOT NULL DEFAULT '',
    rpps_code TEXT NOT NULL DEFAULT '',
    ape_naf_code TEXT NOT NULL DEFAULT '',
    name_suffix_text TEXT NOT NULL DEFAULT '',
    letter_header TEXT NOT NULL DEFAULT '',
    letter_footer TEXT NOT NULL DEFAULT '',
    signature_text TEXT NOT NULL DEFAULT '',
    color_hex TEXT NOT NULL DEFAULT '#4d92d1',
    bank_name_cipher TEXT NOT NULL DEFAULT '',
    iban_cipher TEXT NOT NULL DEFAULT '',
    retrocession_percent REAL NOT NULL DEFAULT 0,
    retrocession_recipient TEXT NOT NULL DEFAULT '',
    default_agenda_view TEXT NOT NULL DEFAULT 'Semaine',
    visible_calendars TEXT NOT NULL DEFAULT 'Tous les calendriers',
    default_service TEXT NOT NULL DEFAULT 'Aucune prestation',
    invoice_mentions TEXT NOT NULL DEFAULT '',
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS access_profiles (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    rights_json TEXT NOT NULL,
    immutable INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS patients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cipher_full_name TEXT NOT NULL,
    cipher_phone TEXT NOT NULL,
    cipher_medical_notes TEXT NOT NULL,
    sex TEXT NOT NULL DEFAULT 'Non renseigne',
    birth_date TEXT,
    marital_status TEXT NOT NULL DEFAULT 'Non renseigne',
    children_count INTEGER NOT NULL DEFAULT 0,
    office_id INTEGER,
    last_visit TEXT,
    consent_signed INTEGER NOT NULL DEFAULT 0,
    consent_signed_at TEXT,
    consent_form_version TEXT NOT NULL DEFAULT '1.0',
    consent_withdrawn_at TEXT,
    processing_restricted INTEGER NOT NULL DEFAULT 0,
    retention_until TEXT,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    starts_at TEXT NOT NULL,
    reason_cipher TEXT NOT NULL,
    status TEXT NOT NULL,
    office_id INTEGER,
    local_calendar_id INTEGER,
    consultation_id INTEGER,
    practitioner TEXT NOT NULL DEFAULT '',
    user_id INTEGER,
    is_private INTEGER NOT NULL DEFAULT 0,
    private_label_cipher TEXT NOT NULL DEFAULT '',
    series_id TEXT,
    attendance_detail TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(patient_id) REFERENCES patients(id),
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
    FOREIGN KEY(local_calendar_id) REFERENCES local_calendars(id) ON DELETE SET NULL,
    FOREIGN KEY(consultation_id) REFERENCES consultations(id) ON DELETE SET NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    invoice_number TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL,
    issued_at TEXT NOT NULL,
    due_at TEXT NOT NULL,
    notes_cipher TEXT NOT NULL,
    office_id INTEGER,
    consultation_id INTEGER,
    payment_method TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(patient_id) REFERENCES patients(id),
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
    FOREIGN KEY(consultation_id) REFERENCES consultations(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS invoice_line_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1,
    unit_amount_ht_cents INTEGER NOT NULL DEFAULT 0,
    vat_rate REAL NOT NULL DEFAULT 0,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS invoice_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    paid_at TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    payment_method TEXT NOT NULL DEFAULT '',
    bank_name_cipher TEXT NOT NULL DEFAULT '',
    cheque_number TEXT NOT NULL DEFAULT '',
    reference TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS patient_payment_credits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    office_id INTEGER,
    paid_at TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    remaining_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    payment_method TEXT NOT NULL DEFAULT '',
    bank_name_cipher TEXT NOT NULL DEFAULT '',
    cheque_number TEXT NOT NULL DEFAULT '',
    reference TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS patient_payment_credit_allocations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    credit_id INTEGER NOT NULL,
    invoice_id INTEGER NOT NULL,
    amount_cents INTEGER NOT NULL,
    allocated_at TEXT NOT NULL,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(credit_id) REFERENCES patient_payment_credits(id) ON DELETE CASCADE,
    FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS accounting_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    occurred_at TEXT NOT NULL,
    office_id INTEGER,
    owner_user_id INTEGER,
    title TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    payment_method TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    retrocession_percent REAL NOT NULL DEFAULT 0,
    retrocession_recipient TEXT NOT NULL DEFAULT '',
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS accounting_deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    occurred_at TEXT NOT NULL,
    office_id INTEGER,
    owner_user_id INTEGER,
    type TEXT NOT NULL DEFAULT 'cheque',
    deposit_code TEXT NOT NULL DEFAULT '',
    bank_name_cipher TEXT NOT NULL DEFAULT '',
    account_label TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    notes TEXT NOT NULL DEFAULT '',
    retrocession_percent REAL NOT NULL DEFAULT 0,
    retrocession_recipient TEXT NOT NULL DEFAULT '',
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS accounting_deposit_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deposit_id INTEGER NOT NULL,
    source_type TEXT NOT NULL,
    source_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(deposit_id) REFERENCES accounting_deposits(id) ON DELETE CASCADE,
    UNIQUE(deposit_id, source_type, source_id)
  );

  CREATE TABLE IF NOT EXISTS accounting_operation_meta (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_type TEXT NOT NULL,
    source_id INTEGER NOT NULL,
    owner_user_id INTEGER,
    retrocession_percent REAL NOT NULL DEFAULT 0,
    retrocession_recipient TEXT NOT NULL DEFAULT '',
    is_deleted INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(owner_user_id) REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE(source_type, source_id)
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    actor_name TEXT,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT,
    metadata TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS service_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    office_id INTEGER,
    label TEXT NOT NULL,
    amount_ht_cents INTEGER NOT NULL DEFAULT 0,
    vat_rate REAL NOT NULL DEFAULT 0,
    display_order INTEGER NOT NULL DEFAULT 0,
    is_child INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS payment_methods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    office_id INTEGER,
    system_key TEXT,
    label TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS offices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    default_session_duration_minutes INTEGER NOT NULL DEFAULT 60,
    country TEXT NOT NULL DEFAULT 'France',
    devise TEXT NOT NULL DEFAULT 'EUR',
    invoice_number_format TEXT NOT NULL DEFAULT 'AAAA-XXXXXX',
    invoice_numbering_configuration TEXT NOT NULL DEFAULT 'Numérotation globale au cabinet',
    invoice_show_insurance_fields INTEGER NOT NULL DEFAULT 0,
    invoice_hide_vat_mention INTEGER NOT NULL DEFAULT 0,
    invoice_color TEXT NOT NULL DEFAULT '',
    invoice_template_layout_json TEXT NOT NULL DEFAULT '{}',
    address_line1 TEXT,
    address_line2 TEXT,
    postal_code TEXT,
    city TEXT,
    phone_mobile TEXT,
    phone_landline TEXT,
    phone_fax TEXT,
    email TEXT,
    website TEXT,
    siret TEXT,
    adeli_code TEXT,
    rpps_code TEXT,
    ape_naf_code TEXT,
    vat_number TEXT,
    logo_data TEXT,
    opening_hours_json TEXT NOT NULL DEFAULT '{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}',
    consultation_profiles_json TEXT NOT NULL DEFAULT '[]',
    payment_reminder_letter_title TEXT NOT NULL DEFAULT '',
    payment_reminder_letter_content TEXT NOT NULL DEFAULT '',
    patient_letters_json TEXT NOT NULL DEFAULT '[]',
    uses_doctolib INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS user_offices (
    user_id INTEGER NOT NULL,
    office_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, office_id),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS office_user_delegations (
    office_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    profile_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (office_id, user_id),
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(profile_id) REFERENCES access_profiles(id)
  );

  CREATE TABLE IF NOT EXISTS user_preference (
    user_id INTEGER PRIMARY KEY,
    slot_duration_minutes INTEGER NOT NULL DEFAULT 15,
    display_height INTEGER NOT NULL DEFAULT 14,
    theme_mode TEXT NOT NULL DEFAULT 'system',
    pdf_display_mode TEXT NOT NULL DEFAULT 'browser',
    consultation_order TEXT NOT NULL DEFAULT 'Antichronologique',
    group_consultations_by_year_from INTEGER NOT NULL DEFAULT 10,
    patient_auto_save_frequency TEXT NOT NULL DEFAULT 'Toutes les 2 minutes',
    show_weekend INTEGER NOT NULL DEFAULT 0,
    show_patient_sex INTEGER NOT NULL DEFAULT 1,
    show_patient_mobile_phone INTEGER NOT NULL DEFAULT 1,
    show_patient_landline_phone INTEGER NOT NULL DEFAULT 0,
    show_appointment_comment INTEGER NOT NULL DEFAULT 1,
    patient_remarks_display TEXT NOT NULL DEFAULT 'hidden',
    appointment_color_mode TEXT NOT NULL DEFAULT 'calendar',
    home_layout_json TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS local_calendars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color_hex TEXT NOT NULL DEFAULT '#4d92d1',
    is_visible_to_all INTEGER NOT NULL DEFAULT 1,
    visible_user_ids TEXT NOT NULL DEFAULT '[]',
    office_id INTEGER,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS antecedent_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS patient_antecedents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    date_precision TEXT NOT NULL DEFAULT 'date',
    date_display TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    important INTEGER NOT NULL DEFAULT 0,
    sort_key INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS draft (
    user_id INTEGER NOT NULL,
    flow_key TEXT NOT NULL,
    draft_json TEXT NOT NULL,
    step INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, flow_key),
    FOREIGN KEY(user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS consultations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    office_id INTEGER,
    practitioner TEXT NOT NULL DEFAULT '',
    user_id INTEGER,
    title TEXT NOT NULL DEFAULT '',
    important INTEGER NOT NULL DEFAULT 0,
    height_cm REAL,
    weight_kg REAL,
    eva_before INTEGER NOT NULL DEFAULT 0,
    eva_after INTEGER NOT NULL DEFAULT 0,
    profile TEXT NOT NULL DEFAULT 'Adulte',
    not_billable INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(patient_id) REFERENCES patients(id),
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS consultation_reason_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    consultation_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    value TEXT NOT NULL DEFAULT '',
    important INTEGER NOT NULL DEFAULT 0,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(consultation_id) REFERENCES consultations(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS consultation_sections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    consultation_id INTEGER NOT NULL,
    section_key TEXT NOT NULL,
    content_cipher TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(consultation_id) REFERENCES consultations(id) ON DELETE CASCADE,
    UNIQUE(consultation_id, section_key)
  );

  CREATE TABLE IF NOT EXISTS patient_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_ref TEXT NOT NULL UNIQUE,
    patient_id INTEGER NOT NULL,
    consultation_id INTEGER,
    office_id INTEGER,
    created_by INTEGER,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    title_cipher TEXT,
    comment_cipher TEXT,
    content_cipher TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
    FOREIGN KEY(consultation_id) REFERENCES consultations(id) ON DELETE SET NULL,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS directory_contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    office_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'person',
    first_name TEXT NOT NULL DEFAULT '',
    last_name TEXT NOT NULL DEFAULT '',
    organization TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    mobile_phone TEXT NOT NULL DEFAULT '',
    landline_phone TEXT NOT NULL DEFAULT '',
    address_line1 TEXT NOT NULL DEFAULT '',
    address_line2 TEXT NOT NULL DEFAULT '',
    postal_code TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT 'France',
    notes TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER,
    updated_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE CASCADE,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY(updated_by) REFERENCES users(id) ON DELETE SET NULL
  );
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_users_office_id ON users(office_id);
  CREATE INDEX IF NOT EXISTS idx_users_is_active ON users(is_active);

  CREATE INDEX IF NOT EXISTS idx_patients_is_deleted_last_visit ON patients(is_deleted, last_visit);
  CREATE INDEX IF NOT EXISTS idx_patients_office_id ON patients(office_id, is_deleted);

  CREATE INDEX IF NOT EXISTS idx_appointments_patient_id ON appointments(patient_id);
  CREATE INDEX IF NOT EXISTS idx_appointments_office_starts_at ON appointments(office_id, starts_at);
  CREATE INDEX IF NOT EXISTS idx_appointments_calendar_starts_at ON appointments(local_calendar_id, starts_at);
  CREATE INDEX IF NOT EXISTS idx_appointments_consultation_id ON appointments(consultation_id);

  CREATE INDEX IF NOT EXISTS idx_consultations_patient_started_at ON consultations(patient_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_consultations_office_started_at ON consultations(office_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_consultation_reason_items_consultation_order ON consultation_reason_items(consultation_id, display_order);
  CREATE INDEX IF NOT EXISTS idx_consultation_sections_consultation_key ON consultation_sections(consultation_id, section_key);

  CREATE INDEX IF NOT EXISTS idx_invoices_patient_status ON invoices(patient_id, status);
  CREATE INDEX IF NOT EXISTS idx_invoices_status_due_at ON invoices(status, due_at);
  CREATE INDEX IF NOT EXISTS idx_invoices_office_id ON invoices(office_id);
  CREATE INDEX IF NOT EXISTS idx_invoices_consultation_id ON invoices(consultation_id);
  CREATE INDEX IF NOT EXISTS idx_invoice_line_items_invoice_order ON invoice_line_items(invoice_id, display_order);
  CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice_paid_at ON invoice_payments(invoice_id, paid_at);
  CREATE INDEX IF NOT EXISTS idx_patient_payment_credits_patient_paid_at ON patient_payment_credits(patient_id, paid_at);
  CREATE INDEX IF NOT EXISTS idx_patient_payment_credits_office_id ON patient_payment_credits(office_id);
  CREATE INDEX IF NOT EXISTS idx_patient_payment_credit_allocations_credit_id ON patient_payment_credit_allocations(credit_id);
  CREATE INDEX IF NOT EXISTS idx_patient_payment_credit_allocations_invoice_id ON patient_payment_credit_allocations(invoice_id);

  CREATE INDEX IF NOT EXISTS idx_directory_contacts_office_kind ON directory_contacts(office_id, kind);
  CREATE INDEX IF NOT EXISTS idx_directory_contacts_office_name_sort ON directory_contacts(office_id, last_name, first_name, organization);

  CREATE INDEX IF NOT EXISTS idx_user_offices_office_user ON user_offices(office_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_office_user_delegations_user_office ON office_user_delegations(user_id, office_id);

  CREATE INDEX IF NOT EXISTS idx_service_types_office_order ON service_types(office_id, display_order);
  CREATE INDEX IF NOT EXISTS idx_payment_methods_office_order_active ON payment_methods(office_id, display_order, is_active);
  CREATE INDEX IF NOT EXISTS idx_local_calendars_office_order ON local_calendars(office_id, display_order);

  CREATE INDEX IF NOT EXISTS idx_patient_documents_patient_created_at ON patient_documents(patient_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_patient_documents_consultation_id ON patient_documents(consultation_id);
  CREATE INDEX IF NOT EXISTS idx_patient_documents_office_id ON patient_documents(office_id);
  CREATE INDEX IF NOT EXISTS idx_patient_antecedents_patient_sort_key ON patient_antecedents(patient_id, sort_key);

  CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created_at ON audit_logs(user_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_entity_id ON audit_logs(entity, entity_id, created_at);

  CREATE TABLE IF NOT EXISTS invoice_number_sequences (
    office_id INTEGER NOT NULL,
    period_key TEXT NOT NULL,
    last_value INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (office_id, period_key)
  );
`);

// Marqueur « instance de démonstration » : posé seulement sur une base vide, jamais modifié ni retiré.
installDemoMarkerGuards(db);

// ---- Migrations versionnées (Priorité 2) ----
// Le schéma créé ci-dessus est adopté comme socle (migration 1). Les évolutions
// futures s'ajoutent à VERSIONED_MIGRATIONS : elles sont appliquées dans l'ordre,
// tracées dans la table schema_migrations, et le démarrage S'ARRÊTE en cas
// d'échec (au lieu de l'avertissement silencieux des migrations ad hoc). La
// conversion des migrations ad hoc historiques vers ce système se fera par étapes.
const VERSIONED_MIGRATIONS = [
  {
    version: 2,
    name: 'numerotation-factures: table de compteurs + amorce depuis les factures existantes',
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS invoice_number_sequences (
          office_id INTEGER NOT NULL,
          period_key TEXT NOT NULL,
          last_value INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (office_id, period_key)
        );
      `);

      // Amorce : pour chaque facture existante rattachée à un cabinet, on regroupe
      // par (cabinet, préfixe) et on retient le plus grand suffixe numérique. Le
      // compteur reprend ainsi la suite exacte de la numérotation en place, sans
      // collision ni trou. Le préfixe est la partie avant le dernier tiret.
      const rows = database
        .prepare('SELECT office_id, invoice_number FROM invoices WHERE office_id IS NOT NULL')
        .all();
      const maxByKey = new Map();
      for (const row of rows) {
        const number = String(row.invoice_number ?? '');
        const separator = number.lastIndexOf('-');
        if (separator <= 0) continue;
        const prefix = number.slice(0, separator);
        const suffix = number.slice(separator + 1);
        if (!/^\d+$/.test(suffix)) continue;
        const value = Number(suffix);
        if (!Number.isInteger(value) || value <= 0) continue;
        const key = `${Number(row.office_id)}\u0000${prefix}`;
        if (value > Number(maxByKey.get(key) ?? 0)) {
          maxByKey.set(key, value);
        }
      }

      const insert = database.prepare(
        `INSERT INTO invoice_number_sequences (office_id, period_key, last_value)
         VALUES (?, ?, ?)
         ON CONFLICT(office_id, period_key) DO UPDATE SET last_value = excluded.last_value`
      );
      for (const [key, value] of maxByKey.entries()) {
        const [officeIdRaw, prefix] = key.split('\u0000');
        insert.run(Number(officeIdRaw), prefix, value);
      }
    }
  },
  {
    version: 3,
    name: 'tarifs: indicateur de tarification enfant (service_types.is_child)',
    up: (database) => {
      // Une base neuve a déjà la colonne (schéma socle ci-dessus).
      const columns = database.prepare('PRAGMA table_info(service_types)').all();
      if (!columns.some((column) => column.name === 'is_child')) {
        database.exec('ALTER TABLE service_types ADD COLUMN is_child INTEGER NOT NULL DEFAULT 0');
      }
    }
  }
  // Version 4 : reprise des médecins traitants dans le carnet, jouée plus bas (après le chiffrement).
];
markBaselineIfEmpty(db, 1, 'socle: schema initial (0.3.0)');
runMigrations(db, VERSIONED_MIGRATIONS, { log: (message) => console.log(message) });

// Empty/whitespace is treated as unset (→ triggers the guard below) rather than
// decoding to a zero-length key.
const rawDataKey = process.env.OSTEOSOFT_DATA_KEY && process.env.OSTEOSOFT_DATA_KEY.trim()
  ? process.env.OSTEOSOFT_DATA_KEY.trim()
  : undefined;

// Mode hosted : la clé vient de l'environnement, même en développement ; elle n'est
// jamais demandée par l'assistant ni écrite dans .env.
if (deployment === 'hosted' && !rawDataKey) {
  throw new Error('OSTEOSOFT_DEPLOYMENT=hosted : OSTEOSOFT_DATA_KEY doit être fournie par l\'environnement. Démarrage refusé.');
}

if (!isDevelopment && !rawDataKey) {
  throw new Error(
    'OSTEOSOFT_DATA_KEY must be configured unless NODE_ENV=development. ' +
    'Refusing to start with the public development encryption key. ' +
    'Generate with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"'
  );
}

if (isDevelopment && !rawDataKey) {
  console.warn('WARNING: Using development encryption key. Set OSTEOSOFT_DATA_KEY.');
}

let dataKey;

if (rawDataKey) {
  dataKey = Buffer.from(rawDataKey, 'base64');
} else {
  // Dev fallback key. Do not use in production.
  dataKey = crypto.createHash('sha256').update('dev-only-data-key-change-me').digest();
}

if (dataKey.length !== 32) {
  throw new Error('OSTEOSOFT_DATA_KEY must decode to exactly 32 bytes (base64).');
}

function updateEnvFile(key, value) {
  if (deployment === 'hosted') {
    throw new Error('écriture dans .env désactivée en mode hosted');
  }
  const envPath = path.resolve(process.cwd(), '.env');
  const tempPath = `${envPath}.tmp`;
  let content = '';
  try {
    if (fs.existsSync(envPath)) {
      content = fs.readFileSync(envPath, 'utf8');
    }
  } catch {
    content = '';
  }
  const line = `${key}=${value}`;
  const regex = new RegExp(`^${key}=.*$`, 'm');
  if (regex.test(content)) {
    content = content.replace(regex, line);
  } else {
    content = content ? `${content.trimEnd()}\n${line}\n` : `${line}\n`;
  }
  fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, envPath);
}

// Primitives de chiffrement extraites dans ./lib/crypto.mjs. Le getter () => dataKey
// permet de refléter une redéfinition de la clé au runtime (assistant d'installation).
const { encryptSensitiveField, decryptSensitiveField, safeDecryptField, restoreCipherField } =
  createFieldCrypto(() => dataKey);

function signTokenForSession(user, remember) {
  const tokenTtl = remember ? SESSION_REMEMBER_TTL : SESSION_DEFAULT_TTL;
  const sid = sessions.create(Number(user.id), remember ? SESSION_REMEMBER_MAX_AGE_MS : SESSION_DEFAULT_MAX_AGE_MS);
  const payload = { sub: user.id, role: user.role, username: user.username, sid };
  if (user.must_change_password === 1) {
    payload.mcp = true;
  }
  return jwt.sign(payload, jwtSecret, {
    algorithm: 'HS256',
    expiresIn: tokenTtl
  });
}

// Un cookie Secure n'est jamais stocke par le navigateur sur une connexion HTTP :
// en deploiement mono-service accede en HTTP direct (LAN), marquer les cookies
// Secure casse la session (connexion impossible). On se base donc sur le
// protocole reel de la requete (req.secure, qui tient compte de trust proxy /
// X-Forwarded-Proto), avec un forcage explicite possible via FORCE_HTTPS.
function shouldUseSecureCookies(req) {
  return Boolean(req?.secure) || forceHttpsUpgrade;
}

function buildSessionCookieOptions(remember, secure) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: SESSION_COOKIE_PATH,
    maxAge: remember ? SESSION_REMEMBER_MAX_AGE_MS : SESSION_DEFAULT_MAX_AGE_MS
  };
}

function generateCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

function buildCsrfCookieOptions(remember, secure) {
  return {
    httpOnly: false,
    sameSite: 'lax',
    secure,
    path: SESSION_COOKIE_PATH,
    maxAge: remember ? SESSION_REMEMBER_MAX_AGE_MS : SESSION_DEFAULT_MAX_AGE_MS
  };
}

function clearSessionCookie(res, secure) {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: SESSION_COOKIE_PATH
  });
}

function clearCsrfCookie(res, secure) {
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    sameSite: 'lax',
    secure,
    path: SESSION_COOKIE_PATH
  });
}

// Modèle de permissions, contexte d'accès et cloisonnement : extraits dans
// server/lib/access.mjs (fonctions pures importées ci-dessus, primitives liées à
// la base instanciées via createAccessControl après le journal d'audit).

// Migration: add tamper-evidence hash chain column to audit_logs (RGPD Art. 30).
try {
  const cols = db.prepare('PRAGMA table_info(audit_logs)').all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('integrity_hash')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN integrity_hash TEXT');
    console.log('✓ Added integrity_hash column to audit_logs');
  }
} catch (err) {
  console.warn('audit_logs integrity_hash migration failed:', err.message);
}

// Migration : auteur de chaque ligne gardé au moment de l'action (actor_name). Une seule fois, à
// l'ajout de la colonne : rempli depuis les comptes actuels, avant toute suppression future ; les
// lignes déjà sans compte restent « system ». Hors du hash de ces lignes anciennes (lib/audit.mjs).
try {
  const cols = db.prepare('PRAGMA table_info(audit_logs)').all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes('actor_name')) {
    db.transaction(() => {
      db.exec('ALTER TABLE audit_logs ADD COLUMN actor_name TEXT');
      const filled = backfillAuditActorNames(db);
      console.log(`✓ Added actor_name column to audit_logs (${filled} row(s) filled)`);
    })();
  }
} catch (err) {
  console.warn('audit_logs actor_name migration failed:', err.message);
}

// Tamper-evidence chain (RGPD Art. 30): each audit row carries an HMAC over its
// IMMUTABLE fields (action/entity/entity_id/created_at) plus the previous row's
// hash. Signed with the server key, so tampering (editing a row, deleting a row
// mid-stream) is detectable and cannot be forged without the key. user_id and
// metadata are deliberately excluded — they are legitimately mutated later
// (user deletion nullifies user_id; PII in metadata is encrypted retroactively).
// Extrait dans ./lib/audit.mjs. Le getter () => dataKey reflete une redefinition
// de la cle au runtime (assistant d'installation).
const { writeAuditLog, writeAuthSecurityLog, verifyAuditLogChain } = createAuditLog(db, () => dataKey);

// Médecins traitants ajoutés au carnet d'adresses du cabinet du patient.
const { addPrimaryDoctorToDirectory, addAllPrimaryDoctorsToDirectory, findPrimaryDoctorContact } = createPrimaryDoctorDirectory(db, { writeAuditLog });
const patientSearch = createPatientSearch(db, decryptSensitiveField);
// Reprise unique des patients existants. Hors de VERSIONED_MIGRATIONS : elle déchiffre les dossiers,
// donc s'exécute une fois la clé de données et le journal d'audit prêts.
const PRIMARY_DOCTORS_MIGRATION = {
  version: 4,
  name: 'carnet: médecins traitants des patients existants',
  up: () => { addAllPrimaryDoctorsToDirectory(decryptSensitiveField); }
};
runMigrations(db, [PRIMARY_DOCTORS_MIGRATION], { log: (message) => console.log(message) });

// Liens de parenté par numéro de fiche (server/lib/patient-relations.mjs). La migration 5 reprend
// les liens écrits en texte : un nom qui désigne une seule fiche du cabinet devient un vrai lien,
// les autres (homonymes, personne sans fiche) restent écrits sur la fiche, à relier à la main.
const patientRelations = createPatientRelations(db, { encryptSensitiveField, decryptSensitiveField });
const ANTECEDENT_DATES_MIGRATION = {
  version: 6,
  name: 'antécédents repris de WebOsteo: dates au format JJ/MM/AAAA, tri par date',
  // La reprise écrivait AAAA-MM-JJ et triait selon l'ordre WebOsteo : l'écran ne pouvait plus modifier
  // la liste sans les écarter. Seules ces dates et les antécédents sans date sont touchés ; rien n'est supprimé.
  up: () => {
    const { converted, unreadable } = normalizeImportedAntecedentDates(db, { encryptSensitiveField, decryptSensitiveField });
    console.log(`  Antécédents : ${converted} date(s) mise(s) au format JJ/MM/AAAA, ${unreadable} illisible(s) laissé(s) tels quels.`);
  }
};
runMigrations(db, [{
  version: 5,
  name: 'liens de parenté: liens écrits en texte reliés aux fiches',
  up: () => {
    const { linked, kept } = patientRelations.linkTextEntries();
    console.log(`  Liens de parenté : ${linked} relié(s) à une fiche, ${kept} laissé(s) en texte.`);
  }
}, ANTECEDENT_DATES_MIGRATION], { log: (message) => console.log(message) });

// Jouées plus bas, après createPatientRecords (extendMinorRetention).
const AUDIT_TITLES_MIGRATION = {
  version: 9,
  name: 'journal d\'audit: titres de séance retirés',
  // Le titre d'une séance est une donnée de santé, chiffrée dans le dossier. metadata est hors du
  // hash d'intégrité (server/lib/audit.mjs) : la chaîne du journal reste valide.
  up: () => {
    db.prepare(
      `UPDATE audit_logs SET metadata = json_remove(metadata, '$.title')
       WHERE entity = 'consultations'
         AND CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.title') END IS NOT NULL`
    ).run();
  }
};
const MINOR_RETENTION_MIGRATION = {
  version: 10,
  name: 'dossiers de mineurs: échéance de conservation prolongée',
  // Fiches dont la naissance a été saisie après la création : l'échéance n'en tenait pas compte.
  up: () => { extendMinorRetention(); }
};

// Migrations de données rejouées après une restauration, pour une sauvegarde faite avant elles
// (voir migrationsToReplayAfterRestore). shippedAt : publication de la version qui l'a apportée
// (0.4.1-rc.18, 0.4.1-rc.33 et 0.4.1-rc.57). La migration 5 est déjà rejouée après chaque restauration
// (restoreBackupPayload), et la numérotation des factures (2) repart toujours du plus grand
// numéro existant.
const MIGRATIONS_REPLAYED_ON_RESTORE = [
  { ...PRIMARY_DOCTORS_MIGRATION, shippedAt: '2026-12-13T22:58:22Z' },
  { ...ANTECEDENT_DATES_MIGRATION, shippedAt: '2026-12-16T00:10:13Z' },
  { ...AUDIT_TITLES_MIGRATION, shippedAt: '2026-12-29T12:00:00Z' },
  { ...MINOR_RETENTION_MIGRATION, shippedAt: '2026-12-29T12:00:00Z' }
];

// Contrôle d'accès lié à la base (server/lib/access.mjs) : contexte utilisateur,
// middlewares d'autorisation et cloisonnement par cabinet. writeAuthSecurityLog
// est injecté pour journaliser les refus d'autorisation.
const {
  getUserOfficeOptions,
  getScopedOfficeOptions,
  getDataManagementScopedOfficeIds,
  getUserAccessContext,
  adminOnlyMiddleware,
  requirePermission,
  requireAnyPermission,
  canUserAccessPatient
} = createAccessControl(db, { writeAuthSecurityLog });

// Intégration Doctolib (extension navigateur) : jetons porteurs dédiés. La
// factory crée sa propre table au besoin.
const doctolibIntegration = createDoctolibIntegration(db, { ttlDays: doctolibTokenTtlDays });
runMigrations(db, [{
  version: 7,
  name: 'jetons Doctolib: durée de vie (expires_at)',
  up: (database) => {
    // Une base neuve a déjà la colonne (table créée par createDoctolibIntegration).
    if (!database.prepare('PRAGMA table_info(doctolib_integration_tokens)').all().some((column) => column.name === 'expires_at')) {
      database.exec('ALTER TABLE doctolib_integration_tokens ADD COLUMN expires_at TEXT');
    }
    // Jetons d'avant la durée de vie : échéance comptée à partir de la mise à jour, pour ne pas couper sans
    // prévenir une extension en service.
    database.prepare('UPDATE doctolib_integration_tokens SET expires_at = ? WHERE expires_at IS NULL').run(doctolibIntegration.nextExpiry());
  }
}, {
  version: 8,
  name: 'cabinets: prise de rendez-vous sur Doctolib (uses_doctolib)',
  up: (database) => {
    if (!database.prepare('PRAGMA table_info(offices)').all().some((column) => column.name === 'uses_doctolib')) {
      database.exec('ALTER TABLE offices ADD COLUMN uses_doctolib INTEGER NOT NULL DEFAULT 0');
    }
    setStartingUsesDoctolib(
      database.prepare('SELECT id FROM offices').all().map((row) => Number(row.id)),
      database.prepare('SELECT * FROM doctolib_integration_tokens').all(),
      new Date()
    );
  }
}], { log: (message) => console.log(message) });

/**
 * Valeur de départ du réglage « prend ses rendez-vous sur Doctolib », pour des cabinets qui ne l'ont
 * jamais eu : à la mise à jour, et à la restauration d'une sauvegarde plus ancienne. Un compte qui a
 * accès à tous les cabinets (administrateur) compte dans chacun, sauf si son jeton est limité à un seul.
 * @param {number[]} officeIds @param {any[]} tokens jetons de l'extension @param {Date} at instant où ils sont jugés actifs
 */
function setStartingUsesDoctolib(officeIds, tokens, at) {
  const using = officesUsingDoctolib(tokens, at, (token) => [
    ...getUserOfficeIds(Number(token.user_id)),
    ...(token.office_id != null ? [Number(token.office_id)] : getUserAccessContext(Number(token.user_id))?.officeIds ?? [])
  ]);
  const update = db.prepare('UPDATE offices SET uses_doctolib = ? WHERE id = ?');
  for (const officeId of officeIds) update.run(using.has(officeId) ? 1 : 0, officeId);
}

const calendarFeed = createCalendarFeed(db, {
  publicUrl,
  getUserAccessContext,
  getAccessibleCalendarIdsForUser: (userId, officeId, officeIds) => getAccessibleCalendarIdsForUser(userId, officeId, officeIds),
  resolveAppointmentCalendarId,
  firstCalendarIdByOffice,
  readSessionMinutes: (userId, officeId) => readAgendaSettings(userId, officeId).settings.defaultSessionDurationMinutes,
  decrypt: (value) => decryptSensitiveField(value),
  readPatientNotes: (value) => parsePatientNotesFromCipher(value)
});

/**
 * Accès durables d'un compte (extension Doctolib, lien d'agenda) : ils tombent ensemble quand le mot de
 * passe change ou que le compte est fermé. Renvoie le nombre de jetons Doctolib révoqués.
 * @param {number} userId
 */
function revokeUserTokens(userId) {
  calendarFeed.removeLink(Number(userId));
  return doctolibIntegration.revokeAllForUser(userId);
}

const microsoft365 = createMicrosoft365Integration(db, {
  encrypt: encryptSensitiveField,
  decrypt: decryptSensitiveField,
  loginBase: microsoftLoginBase,
  graphBase: microsoftGraphBase
});
const smtpMail = createSmtpMail(db, { encrypt: encryptSensitiveField, decrypt: decryptSensitiveField, allowInsecure: smtpAllowInsecure });
// Sessions révocables : chaque jeton porte un identifiant de session vérifié à chaque requête.
const sessions = createSessionStore(db);
// Liens « mot de passe oublié » et invitations, envoyés par les e-mails de l'application.
const passwordTokens = createPasswordTokens(db);
// Double authentification : secret TOTP chiffré avec la clé de données.
const mfa = createMfaStore(db, { encrypt: encryptSensitiveField, decrypt: decryptSensitiveField });
const systemMailer = createSystemMailer({ db, smtpMail, microsoft365, platformSmtp, allowInsecure: smtpAllowInsecure });

// Instance de démonstration : aucun e-mail ne part, par aucune des trois voies (Microsoft 365, SMTP du
// praticien, SMTP de la plateforme). L'envoi est simulé et journalisé, sans destinataire ni contenu.
/** @param {'microsoft365' | 'smtp' | 'platform'} channel */
function simulateDemoMail(channel) {
  console.log(`[démo] E-mail simulé (${channel}) : rien n'a été envoyé.`);
  writeAuditLog(null, 'SECURITY', 'mail', null, { event: 'demo_mail_simulated', channel });
}
{
  const sendViaMicrosoft365 = microsoft365.sendMail;
  microsoft365.sendMail = async (userId, mail, options) => {
    if (!isDemoInstance(db)) return sendViaMicrosoft365(userId, mail, options);
    const account = microsoft365.getAccount(userId);
    if (!account) throw new Microsoft365Error('not_connected');
    simulateDemoMail('microsoft365');
    return { from: account.email ?? '' };
  };
  const sendViaSmtp = smtpMail.sendMail;
  smtpMail.sendMail = async (userId, mail, options) => {
    if (!isDemoInstance(db)) return sendViaSmtp(userId, mail, options);
    const account = smtpMail.getAccount(userId);
    if (!account) throw new SmtpMailError('not_configured');
    simulateDemoMail('smtp');
    return { from: account.email };
  };
  // Les deux voies ci-dessus sont déjà simulées ; reste la plateforme, appelée directement.
  const sendSystem = systemMailer.send;
  systemMailer.send = async (mail) => {
    if (!isDemoInstance(db) || !platformSmtp) return sendSystem(mail);
    simulateDemoMail('platform');
    return 'platform';
  };
}
if (deployment === 'hosted') {
  console.log(`Envoi d'e-mails de la plateforme : ${platformSmtp ? 'configuré' : 'non configuré'}`);
}
// L'intégration Google Business (horaires publiés sur la fiche Google) est retirée : sa table, qui
// pouvait garder le code secret du projet Google et le jeton du compte, est supprimée.
db.exec('DROP TABLE IF EXISTS google_business_connections');

const anonymizePatientTx = db.transaction((patientId) => {
  const anonymizedValue = encryptSensitiveField('ANONYMIZED');

  db.prepare('DELETE FROM patient_antecedents WHERE patient_id = ?').run(patientId);
  db.prepare('DELETE FROM patient_documents WHERE patient_id = ?').run(patientId);
  patientRelations.removeAll(patientId);

  db.prepare(
    `DELETE FROM consultation_sections
     WHERE consultation_id IN (
       SELECT id FROM consultations WHERE patient_id = ?
     )`
  ).run(patientId);

  db.prepare(
    `DELETE FROM consultation_reason_items
     WHERE consultation_id IN (
       SELECT id FROM consultations WHERE patient_id = ?
     )`
  ).run(patientId);

  db.prepare('DELETE FROM consultations WHERE patient_id = ?').run(patientId);

  db.prepare(
    `UPDATE appointments
     SET reason_cipher = ?
     WHERE patient_id = ?`
  ).run(anonymizedValue, patientId);

  db.prepare(
    `UPDATE invoices
     SET notes_cipher = ?
     WHERE patient_id = ?`
  ).run(anonymizedValue, patientId);

  db.prepare(
    `UPDATE patient_payment_credits
     SET bank_name_cipher = '', cheque_number = '', reference = '', notes = ''
     WHERE patient_id = ?`
  ).run(patientId);

  db.prepare(
    `UPDATE invoice_payments
     SET bank_name_cipher = ?,
         cheque_number = '',
         reference = '',
         notes = ''
     WHERE invoice_id IN (
       SELECT id FROM invoices WHERE patient_id = ?
     )`
  ).run(anonymizedValue, patientId);

  db.prepare(
    `UPDATE patients
     SET cipher_full_name = ?,
         cipher_phone = ?,
         cipher_medical_notes = ?,
         sex = 'Non renseigne',
         birth_date = NULL,
         marital_status = 'Non renseigne',
         children_count = 0,
         consent_signed_at = NULL,
         consent_form_version = '',
         is_deleted = 1,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(anonymizedValue, anonymizedValue, anonymizedValue, patientId);

  // The patient's audit trail is intentionally PRESERVED (RGPD Art. 30
  // accountability): it records who accessed the record, and any PII it carries
  // in metadata is already encrypted. Destroying it would erase the access log.
});

const PROCESSING_RESTRICTED_MESSAGE =
  'Traitement restreint (RGPD Art. 18) : le consentement de ce patient a été retiré. ' +
  'Les données sont conservées mais aucun nouveau traitement n\'est autorisé.';

// RGPD Art. 18: once a patient's consent is withdrawn (processing_restricted = 1),
// new processing of their data must be refused. Storage and read (for the legal
// retention period and care continuity) stay allowed; this guards write paths.


function processExpiredDrafts() {
  if (DRAFT_RETENTION_DAYS <= 0) {
    return 0;
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - DRAFT_RETENTION_DAYS);
  const cutoffIso = cutoff.toISOString().slice(0, 19).replace('T', ' ');

  const result = db
    .prepare(`DELETE FROM draft WHERE updated_at < ?`)
    .run(cutoffIso);

  return result.changes;
}

function processExpiredAuditLogs() {
  if (AUDIT_LOG_RETENTION_DAYS <= 0) {
    return 0;
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - AUDIT_LOG_RETENTION_DAYS);
  const cutoffIso = cutoff.toISOString().slice(0, 19).replace('T', ' ');

  const result = db
    .prepare(`DELETE FROM audit_logs WHERE created_at < ?`)
    .run(cutoffIso);

  return result.changes;
}

function shouldAutoTraceRequest(req) {
  const method = String(req.method ?? '').toUpperCase();
  if (['OPTIONS', 'HEAD'].includes(method)) {
    return false;
  }

  const route = String(req.originalUrl ?? '').split('?')[0];
  if (!route.startsWith('/api/')) {
    return false;
  }

  // Avoid noisy self-referential traces when reading audit endpoints.
  if (route === '/api/audit-logs' || route === '/api/audit-logs/security/setup') {
    return false;
  }

  return true;
}



function getConfigValue(key, fallback) {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key);
  if (!row) {
    return fallback;
  }

  const value = String(row.value ?? '').trim();
  return value || fallback;
}

function getConfigBoolean(key, fallback) {
  const raw = getConfigValue(key, fallback ? '1' : '0');
  return raw === '1';
}

function getConfigInteger(key, fallback) {
  const raw = Number(getConfigValue(key, String(fallback)));
  if (!Number.isInteger(raw)) {
    return fallback;
  }

  return raw;
}

// Migration: encrypt plaintext sensitive fields in patient_antecedents and consultation_reason_items
try {
  const migrationDone = getConfigValue('migration_sensitive_fields_v1', '0');
  if (migrationDone !== '1') {
    db.transaction(() => {
      const antecedentRows = db.prepare(
        'SELECT id, date_display, description FROM patient_antecedents'
      ).all();
      const updateAntecedent = db.prepare(
        'UPDATE patient_antecedents SET date_display = ?, description = ? WHERE id = ?'
      );
      for (const row of antecedentRows) {
        updateAntecedent.run(
          restoreCipherField(String(row.date_display ?? '')),
          restoreCipherField(String(row.description ?? '')),
          row.id
        );
      }

      const reasonRows = db.prepare(
        'SELECT id, value FROM consultation_reason_items'
      ).all();
      const updateReason = db.prepare(
        'UPDATE consultation_reason_items SET value = ? WHERE id = ?'
      );
      for (const row of reasonRows) {
        updateReason.run(restoreCipherField(String(row.value ?? '')), row.id);
      }

      db.prepare(
        "INSERT OR REPLACE INTO config (key, value) VALUES ('migration_sensitive_fields_v1', '1')"
      ).run();
    })();
    console.log('✓ Encrypted sensitive fields in patient_antecedents and consultation_reason_items');
  }
} catch (err) {
  console.warn('Sensitive field encryption migration failed:', err.message);
}

// Migration v2: encrypt consultation title and antecedent category (art. 9 health data).
// Idempotent via restoreCipherField (encrypts plaintext, leaves existing ciphertext untouched).
try {
  const migrationDone = getConfigValue('migration_sensitive_fields_v2', '0');
  if (migrationDone !== '1') {
    db.transaction(() => {
      const consultationRows = db.prepare('SELECT id, title FROM consultations').all();
      const updateConsultation = db.prepare('UPDATE consultations SET title = ? WHERE id = ?');
      for (const row of consultationRows) {
        updateConsultation.run(restoreCipherField(String(row.title ?? '')), row.id);
      }

      const antecedentRows = db.prepare('SELECT id, category FROM patient_antecedents').all();
      const updateAntecedent = db.prepare('UPDATE patient_antecedents SET category = ? WHERE id = ?');
      for (const row of antecedentRows) {
        updateAntecedent.run(restoreCipherField(String(row.category ?? '')), row.id);
      }

      db.prepare(
        "INSERT OR REPLACE INTO config (key, value) VALUES ('migration_sensitive_fields_v2', '1')"
      ).run();
    })();
    console.log('✓ Encrypted consultation title and antecedent category');
  }
} catch (err) {
  console.warn('Sensitive field encryption migration v2 failed:', err.message);
}

// Réparation : jusqu'à la 0.4.1-rc.12, l'import WebOsteo chiffrait deux fois le motif des
// rendez-vous créés pour les consultations sans rendez-vous. Un motif dont le clair est
// lui-même déchiffrable est ramené à un seul chiffrement.
try {
  if (getConfigValue('repair_double_encrypted_appointment_reason', '0') !== '1') {
    db.transaction(() => {
      const update = db.prepare('UPDATE appointments SET reason_cipher = ? WHERE id = ?');
      let repaired = 0;
      for (const row of db.prepare('SELECT id, reason_cipher FROM appointments WHERE consultation_id IS NOT NULL').all()) {
        try {
          const title = decryptSensitiveField(decryptSensitiveField(row.reason_cipher));
          update.run(encryptSensitiveField(title || 'Consultation'), row.id);
          repaired += 1;
        } catch { /* motif chiffré une seule fois : rien à faire */ }
      }
      db.prepare(
        "INSERT OR REPLACE INTO config (key, value) VALUES ('repair_double_encrypted_appointment_reason', '1')"
      ).run();
      if (repaired > 0) console.log(`✓ Repaired ${repaired} double-encrypted appointment reasons`);
    })();
  }
} catch (err) {
  console.warn('Appointment reason repair failed:', err.message);
}

// Migration: backfill patients.office_id from the earliest clinical activity so
// existing patients are scoped by cabinet (cross-cabinet isolation). Patients
// with no office-bearing activity stay NULL (legacy-visible). Idempotent.
try {
  const done = getConfigValue('migration_backfill_patient_office_v1', '0');
  if (done !== '1') {
    db.prepare(`
      UPDATE patients
      SET office_id = COALESCE(
        (SELECT office_id FROM consultations WHERE patient_id = patients.id AND office_id IS NOT NULL ORDER BY started_at ASC LIMIT 1),
        (SELECT office_id FROM appointments  WHERE patient_id = patients.id AND office_id IS NOT NULL ORDER BY starts_at ASC LIMIT 1)
      )
      WHERE office_id IS NULL
        AND (
          EXISTS (SELECT 1 FROM consultations WHERE patient_id = patients.id AND office_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM appointments WHERE patient_id = patients.id AND office_id IS NOT NULL)
        )
    `).run();
    db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('migration_backfill_patient_office_v1', '1')").run();
    console.log('✓ Backfilled patients.office_id from clinical activity');
  }
} catch (err) {
  console.warn('patients office_id backfill migration failed:', err.message);
}

// Migration: encrypt historical patient audit before/after values stored in clear text
try {
  const migrationDone = getConfigValue('migration_patient_audit_encryption_v1', '0');
  if (migrationDone !== '1') {
    const encryptedCount = db.transaction(() => {
      const rows = db
        .prepare(
          `SELECT id, metadata
           FROM audit_logs
           WHERE entity = 'patients' AND action = 'UPDATE' AND metadata IS NOT NULL AND trim(metadata) <> ''`
        )
        .all();

      const updateMetadata = db.prepare('UPDATE audit_logs SET metadata = ? WHERE id = ?');
      let changedRows = 0;

      for (const row of rows) {
        let metadata;
        try {
          metadata = JSON.parse(String(row.metadata ?? '{}'));
        } catch {
          continue;
        }

        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
          continue;
        }

        const rawChanges = metadata.changes;
        if (!Array.isArray(rawChanges) || rawChanges.length === 0) {
          continue;
        }

        let hasPlainValues = false;
        const encryptedChanges = rawChanges.map((change) => {
          if (!change || typeof change !== 'object' || Array.isArray(change)) {
            return change;
          }

          const field = String(change.field ?? '').trim();
          if (!field) {
            return change;
          }

          const hasCipherValues =
            Object.prototype.hasOwnProperty.call(change, 'beforeCipher') ||
            Object.prototype.hasOwnProperty.call(change, 'afterCipher');
          if (hasCipherValues) {
            return {
              field,
              beforeCipher: String(change.beforeCipher ?? ''),
              afterCipher: String(change.afterCipher ?? '')
            };
          }

          hasPlainValues = true;
          const before = normalizeAuditValue(change.before);
          const after = normalizeAuditValue(change.after);

          return {
            field,
            beforeCipher: encryptSensitiveField(before),
            afterCipher: encryptSensitiveField(after)
          };
        });

        if (!hasPlainValues) {
          continue;
        }

        updateMetadata.run(JSON.stringify({ ...metadata, changes: encryptedChanges }), row.id);
        changedRows += 1;
      }

      db.prepare(
        "INSERT OR REPLACE INTO config (key, value) VALUES ('migration_patient_audit_encryption_v1', '1')"
      ).run();

      return changedRows;
    })();

    if (encryptedCount > 0) {
      console.log(`✓ Encrypted patient audit before/after values in ${encryptedCount} log entrie(s)`);
    }
  }
} catch (err) {
  console.warn('Patient audit encryption migration failed:', err.message);
}

// Migration: encrypt plaintext fullName stored in CREATE patient audit logs
try {
  const migrationDone = getConfigValue('migration_patient_create_audit_encryption_v1', '0');
  if (migrationDone !== '1') {
    const encryptedCount = db.transaction(() => {
      const rows = db
        .prepare(
          `SELECT id, metadata
           FROM audit_logs
           WHERE entity = 'patients' AND action = 'CREATE' AND metadata IS NOT NULL AND trim(metadata) <> ''`
        )
        .all();

      const updateMetadata = db.prepare('UPDATE audit_logs SET metadata = ? WHERE id = ?');
      let changedRows = 0;

      for (const row of rows) {
        let metadata;
        try {
          metadata = JSON.parse(row.metadata);
        } catch {
          continue;
        }

        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
          continue;
        }

        if (!Object.prototype.hasOwnProperty.call(metadata, 'fullName')) {
          continue;
        }

        const plainFullName = String(metadata.fullName ?? '').trim();
        if (!plainFullName) {
          continue;
        }

        let nameCipher;
        try {
          nameCipher = encryptSensitiveField(plainFullName);
        } catch {
          continue;
        }

        const { fullName: _removed, ...rest } = metadata;
        updateMetadata.run(
          JSON.stringify({ ...rest, nameCipher }),
          row.id
        );
        changedRows += 1;
      }

      db.prepare(
        "INSERT OR REPLACE INTO config (key, value) VALUES ('migration_patient_create_audit_encryption_v1', '1')"
      ).run();

      return changedRows;
    })();

    if (encryptedCount > 0) {
      console.log(`✓ Encrypted fullName in ${encryptedCount} patient CREATE audit log entries`);
    }
  }
} catch (err) {
  console.warn('Patient CREATE audit encryption migration failed:', err.message);
}

// Migration: encrypt legacy draft payloads stored in plaintext
try {
  const migrationDone = getConfigValue('migration_draft_encryption_v1', '0');
  if (migrationDone !== '1') {
    const encryptedCount = db.transaction(() => {
      const rows = db.prepare('SELECT user_id, flow_key, draft_json FROM draft').all();
      const updateDraft = db.prepare(
        'UPDATE draft SET draft_json = ? WHERE user_id = ? AND flow_key = ?'
      );
      let changedRows = 0;

      for (const row of rows) {
        const raw = String(row.draft_json ?? '');
        const encrypted = restoreCipherField(raw);
        if (encrypted === raw) {
          continue;
        }

        updateDraft.run(encrypted, Number(row.user_id), String(row.flow_key ?? ''));
        changedRows += 1;
      }

      db.prepare(
        "INSERT OR REPLACE INTO config (key, value) VALUES ('migration_draft_encryption_v1', '1')"
      ).run();

      return changedRows;
    })();

    if (encryptedCount > 0) {
      console.log(`✓ Encrypted ${encryptedCount} draft entrie(s)`);
    }
  }
} catch (err) {
  console.warn('Draft encryption migration failed:', err.message);
}




function readGeneralSettings() {
  return {
    backupReminderFrequency: getConfigValue('settings_backup_reminder_frequency', 'Tous les mois'),
  lastBackupAt: getConfigValue('settings_last_backup_at', '') || null
  };
}

function normalizeColorHex(value, fallback = '#4d92d1') {
  const raw = String(value ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : fallback;
}

function parseVisibleUserIds(raw) {
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return [...new Set(parsed.map((item) => Number(item)).filter((item) => Number.isInteger(item) && item > 0))];
  } catch {
    return [];
  }
}




















const DEFAULT_PAYMENT_REMINDER_LETTER_TITLE = 'Relance de règlement';
const DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT = `{$CIVILITE},

Suite à la consultation ostéopathique du {$DATECONSULTATION}, il apparaît que la somme de {$MONTANTCONSULTATION} {$DEVISE} n'a pas été réglée à ce jour. Si ceci n'est pas une erreur de ma part, je vous prie de bien vouloir régulariser cette situation par retour de courrier.

Je vous remercie par avance, et vous prie d'agréer mes sincères salutations.`;


function readOfficeServiceTypes(officeId) {
  return db
    .prepare(
      `SELECT id, label, amount_ht_cents, vat_rate, display_order, is_child
       FROM service_types
       WHERE office_id = ?
       ORDER BY display_order ASC, id ASC`
    )
    .all(officeId)
    .map((row) => ({
      id: Number(row.id),
      label: String(row.label ?? '').trim(),
      amountHt: Number(row.amount_ht_cents ?? 0) / 100,
      vatRate: Number(row.vat_rate ?? 0),
      displayOrder: Number(row.display_order ?? 0),
      isChild: Number(row.is_child ?? 0) === 1
    }));
}

function readOfficePaymentMethods(officeId) {
  return db
    .prepare(
      `SELECT id, system_key, label, is_active, display_order
       FROM payment_methods
       WHERE office_id = ?
       ORDER BY display_order ASC, id ASC`
    )
    .all(officeId)
    .map((row) => ({
      id: Number(row.id),
      systemKey: String(row.system_key ?? '').trim() || null,
      isSystem: ['cb', 'especes', 'cheque'].includes(String(row.system_key ?? '').trim()),
      label: String(row.label ?? '').trim(),
      isActive: Number(row.is_active) === 1,
      displayOrder: Number(row.display_order ?? 0)
    }));
}

function readOfficeUserDelegations(officeId) {
  return db
    .prepare(
      `SELECT oud.user_id,
              oud.profile_id,
              u.username,
              u.first_name,
              u.last_name,
              ap.label AS profile_label
       FROM office_user_delegations oud
       INNER JOIN users u ON u.id = oud.user_id
       LEFT JOIN access_profiles ap ON ap.id = oud.profile_id
       WHERE oud.office_id = ?
       ORDER BY lower(u.username) ASC, oud.user_id ASC`
    )
    .all(officeId)
    .map((row) => {
      const firstName = String(row.first_name ?? '').trim();
      const lastName = String(row.last_name ?? '').trim();
      const displayName = `${firstName} ${lastName}`.trim() || String(row.username ?? '').trim();
      return {
        userId: Number(row.user_id),
        profileId: String(row.profile_id ?? '').trim(),
        username: String(row.username ?? '').trim(),
        displayName,
        profileLabel: String(row.profile_label ?? '').trim()
      };
    });
}

function normalizeOfficeUserDelegationsPayload(officeId, rawDelegations) {
  const normalizedOfficeId = Number(officeId);
  if (!Number.isInteger(normalizedOfficeId) || normalizedOfficeId <= 0 || !Array.isArray(rawDelegations)) {
    return [];
  }

  const allowedUserIds = new Set(
    db
      .prepare('SELECT id FROM users WHERE is_active = 1 ORDER BY id ASC')
      .all()
      .map((row) => Number(row.id))
      .filter((value) => Number.isInteger(value) && value > 0)
  );

  // Keep previously configured delegations valid even if a delegated user became inactive.
  for (const row of db.prepare('SELECT user_id FROM office_user_delegations WHERE office_id = ?').all(normalizedOfficeId)) {
    const userId = Number(row.user_id);
    if (Number.isInteger(userId) && userId > 0) {
      allowedUserIds.add(userId);
    }
  }

  const existingProfileIds = new Set(
    db
      .prepare('SELECT id FROM access_profiles')
      .all()
      .map((row) => String(row.id ?? '').trim())
      .filter(Boolean)
  );

  const seenUsers = new Set();
  const result = [];

  for (const item of rawDelegations) {
    const userId = Number(item?.userId);
    const profileId = String(item?.profileId ?? '').trim();

    if (!Number.isInteger(userId) || userId <= 0) {
      continue;
    }

    if (!profileId || !existingProfileIds.has(profileId)) {
      continue;
    }

    if (!allowedUserIds.has(userId) || seenUsers.has(userId)) {
      continue;
    }

    seenUsers.add(userId);
    result.push({ userId, profileId });
  }

  return result;
}

function replaceOfficeUserDelegations(officeId, rawDelegations) {
  const normalizedOfficeId = Number(officeId);
  if (!Number.isInteger(normalizedOfficeId) || normalizedOfficeId <= 0) {
    return;
  }

  const normalized = normalizeOfficeUserDelegationsPayload(normalizedOfficeId, rawDelegations);
  const transaction = db.transaction(() => {
    db.prepare('DELETE FROM office_user_delegations WHERE office_id = ?').run(normalizedOfficeId);

    if (normalized.length === 0) {
      return;
    }

    const insert = db.prepare(
      `INSERT INTO office_user_delegations (office_id, user_id, profile_id)
       VALUES (?, ?, ?)`
    );

    for (const item of normalized) {
      insert.run(normalizedOfficeId, item.userId, item.profileId);
    }
  });

  transaction();
}




function ensureDefaultOfficePaymentMethods(officeId) {
  const normalizedOfficeId = Number(officeId);
  if (!Number.isInteger(normalizedOfficeId) || normalizedOfficeId <= 0) {
    return;
  }

  const defaults = getDefaultOfficePaymentMethods();
  const rows = db
    .prepare(
      `SELECT id, label, is_active, display_order, system_key
       FROM payment_methods
       WHERE office_id = ?
       ORDER BY display_order ASC, id ASC`
    )
    .all(normalizedOfficeId)
    .map((row) => ({
      id: Number(row.id),
      label: String(row.label ?? '').trim(),
      isActive: Number(row.is_active) === 1,
      displayOrder: Number(row.display_order ?? 0),
      systemKey: String(row.system_key ?? '').trim()
    }));

  const bySystemKey = new Map();
  for (const row of rows) {
    if (row.systemKey) {
      bySystemKey.set(row.systemKey, row);
    }
  }

  const updateById = db.prepare(
    `UPDATE payment_methods
     SET system_key = ?, label = ?, is_active = ?, display_order = ?
     WHERE id = ?`
  );
  const insertDefault = db.prepare(
    `INSERT INTO payment_methods (office_id, system_key, label, is_active, display_order)
     VALUES (?, ?, ?, ?, ?)`
  );

  for (const def of defaults) {
    let current = bySystemKey.get(def.systemKey) ?? null;

    if (!current) {
      const fallback = rows.find((row) => !row.systemKey && inferPaymentMethodSystemKey(row.label) === def.systemKey) ?? null;
      if (fallback) {
        updateById.run(def.systemKey, def.label, fallback.isActive ? 1 : 0, def.displayOrder, fallback.id);
        current = { ...fallback, systemKey: def.systemKey };
        bySystemKey.set(def.systemKey, current);
      }
    }

    if (!current) {
      insertDefault.run(normalizedOfficeId, def.systemKey, def.label, 1, def.displayOrder);
      continue;
    }

    updateById.run(def.systemKey, def.label, current.isActive ? 1 : 0, def.displayOrder, current.id);
  }
}


function replaceOfficeBusinessSettings(officeId, serviceTypes, paymentMethods) {
  const normalizedOfficeId = Number(officeId);
  if (!Number.isInteger(normalizedOfficeId) || normalizedOfficeId <= 0) {
    return;
  }

  const normalizedServiceTypes = normalizeOfficeServiceTypesPayload(serviceTypes);
  const normalizedPaymentMethods = normalizeOfficePaymentMethodsPayload(paymentMethods);

  const transaction = db.transaction(() => {
    const upsertServiceType = db.prepare(
      `INSERT INTO service_types (id, office_id, label, amount_ht_cents, vat_rate, display_order, is_child)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id)
       DO UPDATE SET office_id = excluded.office_id,
                     label = excluded.label,
                     amount_ht_cents = excluded.amount_ht_cents,
                     vat_rate = excluded.vat_rate,
                     display_order = excluded.display_order,
                     is_child = excluded.is_child`
    );
    const insertServiceType = db.prepare(
      `INSERT INTO service_types (office_id, label, amount_ht_cents, vat_rate, display_order, is_child)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const keepServiceTypeIds = [];

    for (const item of normalizedServiceTypes) {
      if (item.id) {
        upsertServiceType.run(item.id, normalizedOfficeId, item.label, item.amountHtCents, item.vatRate, item.displayOrder, item.isChild ? 1 : 0);
        keepServiceTypeIds.push(item.id);
      } else {
        const result = insertServiceType.run(normalizedOfficeId, item.label, item.amountHtCents, item.vatRate, item.displayOrder, item.isChild ? 1 : 0);
        keepServiceTypeIds.push(Number(result.lastInsertRowid));
      }
    }

    if (keepServiceTypeIds.length > 0) {
      const placeholders = keepServiceTypeIds.map(() => '?').join(', ');
      db.prepare(`DELETE FROM service_types WHERE office_id = ? AND id NOT IN (${placeholders})`).run(normalizedOfficeId, ...keepServiceTypeIds);
    } else {
      db.prepare('DELETE FROM service_types WHERE office_id = ?').run(normalizedOfficeId);
    }

    ensureDefaultOfficePaymentMethods(normalizedOfficeId);

    const defaultRows = db
      .prepare(
        `SELECT id, system_key, is_active
         FROM payment_methods
         WHERE office_id = ? AND system_key IN ('cb', 'especes', 'cheque')
         ORDER BY display_order ASC, id ASC`
      )
      .all(normalizedOfficeId)
      .map((row) => ({
        id: Number(row.id),
        systemKey: String(row.system_key ?? '').trim(),
        isActive: Number(row.is_active) === 1
      }));

    const defaultById = new Set(defaultRows.map((row) => row.id));
    const defaultBySystemKey = new Map(defaultRows.map((row) => [row.systemKey, row]));
    const incomingById = new Map(
      normalizedPaymentMethods
        .filter((item) => Number.isInteger(item.id) && item.id > 0)
        .map((item) => [Number(item.id), item])
    );

    const updateDefaultPaymentMethod = db.prepare(
      `UPDATE payment_methods
       SET label = ?, is_active = ?, display_order = ?, system_key = ?
       WHERE id = ?`
    );

    for (const def of getDefaultOfficePaymentMethods()) {
      const current = defaultBySystemKey.get(def.systemKey);
      if (!current) {
        continue;
      }

      const incoming = incomingById.get(current.id);
      const isActive = incoming ? incoming.isActive : current.isActive;
      updateDefaultPaymentMethod.run(def.label, isActive ? 1 : 0, def.displayOrder, def.systemKey, current.id);
    }

    const upsertPaymentMethod = db.prepare(
      `INSERT INTO payment_methods (id, office_id, system_key, label, is_active, display_order)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id)
       DO UPDATE SET office_id = excluded.office_id,
                     system_key = excluded.system_key,
                     label = excluded.label,
                     is_active = excluded.is_active,
                     display_order = excluded.display_order`
    );
    const insertPaymentMethod = db.prepare(
      `INSERT INTO payment_methods (office_id, system_key, label, is_active, display_order)
       VALUES (?, ?, ?, ?, ?)`
    );
    const keepPaymentMethodIds = defaultRows.map((row) => row.id);

    const customPaymentMethods = normalizedPaymentMethods.filter((item) => {
      if (!item.id) {
        return inferPaymentMethodSystemKey(item.label) == null;
      }
      return !defaultById.has(item.id);
    });

    for (const item of customPaymentMethods) {
      if (item.id) {
        upsertPaymentMethod.run(item.id, normalizedOfficeId, null, item.label, item.isActive ? 1 : 0, item.displayOrder);
        keepPaymentMethodIds.push(item.id);
      } else {
        const result = insertPaymentMethod.run(normalizedOfficeId, null, item.label, item.isActive ? 1 : 0, item.displayOrder);
        keepPaymentMethodIds.push(Number(result.lastInsertRowid));
      }
    }

    if (keepPaymentMethodIds.length > 0) {
      const placeholders = keepPaymentMethodIds.map(() => '?').join(', ');
      db.prepare(`DELETE FROM payment_methods WHERE office_id = ? AND id NOT IN (${placeholders})`).run(normalizedOfficeId, ...keepPaymentMethodIds);
    } else {
      db.prepare('DELETE FROM payment_methods WHERE office_id = ?').run(normalizedOfficeId);
    }
  });

  transaction();
}

function mapOfficeRow(row) {
  const {
    openingHoursJson,
    consultationProfilesJson,
    paymentReminderLetterTitle,
    paymentReminderLetterContent,
    patientLettersJson,
    ...officeFields
  } = row;
  const officeId = Number(officeFields.id);
  return {
    ...officeFields,
    defaultSessionDurationMinutes: normalizeOfficeDefaultSessionDurationMinutes(officeFields.defaultSessionDurationMinutes),
    country: String(officeFields.country ?? '').trim() || 'France',
    devise: normalizeOfficeDevise(officeFields.devise),
    invoiceNumberFormat: normalizeOfficeInvoiceNumberFormat(officeFields.invoiceNumberFormat),
    numberingConfiguration: normalizeOfficeInvoiceNumberingConfiguration(officeFields.invoiceNumberingConfiguration),
    alwaysShowSocialSecurityAndMutuelle: Boolean(officeFields.invoiceShowInsuranceFields),
    hideVatMention: Boolean(officeFields.invoiceHideVatMention),
    invoiceColor: normalizeOfficeInvoiceColor(officeFields.invoiceColor),
    paymentReminderLetterTemplate: {
      title: normalizeOfficeLetterTitle(paymentReminderLetterTitle),
      content: normalizeOfficeLetterContent(paymentReminderLetterContent)
    },
    patientLetterTemplates: normalizePatientLetterTemplates(patientLettersJson),
    serviceTypes: Number.isInteger(officeId) && officeId > 0 ? readOfficeServiceTypes(officeId) : [],
    paymentMethods: Number.isInteger(officeId) && officeId > 0 ? readOfficePaymentMethods(officeId) : [],
    officeUserDelegations: Number.isInteger(officeId) && officeId > 0 ? readOfficeUserDelegations(officeId) : [],
    isActive: Boolean(officeFields.isActive),
    usesDoctolib: Boolean(officeFields.usesDoctolib),
    openingHours: parseOfficeOpeningHours(openingHoursJson),
    consultationProfiles: parseOfficeConsultationProfiles(consultationProfilesJson)
  };
}

function readAgendaSettings(userId = null, officeId = null) {
  const settings = {
    dayStartHour: getConfigInteger('agenda_day_start_hour', 8),
    dayEndHour: getConfigInteger('agenda_day_end_hour', 20),
    lunchStartHour: getConfigInteger('agenda_lunch_start_hour', 12),
    lunchEndHour: getConfigInteger('agenda_lunch_end_hour', 13),
    defaultSessionDurationMinutes: getConfigInteger('agenda_default_session_duration_minutes', 60),
    slotDurationMinutes: getConfigInteger('agenda_slot_duration_minutes', 15),
    displayHeight: getConfigInteger('agenda_display_height', 14),
    autoConsultationType: true,
    showWeekend: false,
    showPatientSex: true,
    showPatientMobilePhone: true,
    showPatientLandlinePhone: false,
    showAppointmentComment: true,
    patientRemarksDisplay: 'hidden',
    appointmentColorMode: 'calendar'
  };

  if (Number.isInteger(Number(userId)) && Number(userId) > 0) {
    Object.assign(settings, readUserAgendaPreferences(Number(userId)));
  } else {
    settings.showWeekend = getConfigBoolean('agenda_show_weekend', false);
    settings.showPatientSex = getConfigBoolean('agenda_show_patient_sex', true);
    settings.showPatientMobilePhone = getConfigBoolean('agenda_show_patient_mobile_phone', true);
    settings.showPatientLandlinePhone = getConfigBoolean('agenda_show_patient_landline_phone', false);
    settings.showAppointmentComment = getConfigBoolean('agenda_show_appointment_comment', true);
    settings.patientRemarksDisplay = getConfigValue('agenda_patient_remarks_display', 'hidden');
    settings.appointmentColorMode = getConfigValue('agenda_appointment_color_mode', 'calendar');
  }

  settings.dayStartHour = Math.min(Math.max(settings.dayStartHour, 0), 23);
  settings.dayEndHour = Math.min(Math.max(settings.dayEndHour, settings.dayStartHour + 1), 24);
  settings.lunchStartHour = Math.min(Math.max(settings.lunchStartHour, settings.dayStartHour), settings.dayEndHour);
  settings.lunchEndHour = Math.min(Math.max(settings.lunchEndHour, settings.lunchStartHour + 1), settings.dayEndHour);
  settings.defaultSessionDurationMinutes = Math.min(Math.max(settings.defaultSessionDurationMinutes, 15), 90);
  settings.slotDurationMinutes = Math.min(Math.max(settings.slotDurationMinutes, 5), 50);
  settings.displayHeight = Math.min(Math.max(settings.displayHeight, 14), 35);

  const normalizedOfficeId = Number(officeId);
  if (Number.isInteger(normalizedOfficeId) && normalizedOfficeId > 0) {
    const officeRow = db.prepare('SELECT default_session_duration_minutes AS defaultSessionDurationMinutes FROM offices WHERE id = ?').get(normalizedOfficeId);
    if (officeRow) {
      settings.defaultSessionDurationMinutes = normalizeOfficeDefaultSessionDurationMinutes(officeRow.defaultSessionDurationMinutes);
    }
  }

  if (!['hidden', 'edit', 'readonly'].includes(settings.patientRemarksDisplay)) {
    settings.patientRemarksDisplay = 'hidden';
  }

  if (!['calendar', 'user'].includes(settings.appointmentColorMode)) {
    settings.appointmentColorMode = 'calendar';
  }

  const users = db.prepare('SELECT id, username FROM users WHERE is_active = 1').all();
  const usernameById = new Map(users.map((user) => [Number(user.id), user.username]));

  const localCalendars = db
    .prepare(
      `SELECT id, name, description, color_hex, is_visible_to_all, visible_user_ids, office_id, display_order
       FROM local_calendars
       ORDER BY display_order ASC, id ASC`
    )
    .all()
    .map((row) => {
      const visibleUserIds = parseVisibleUserIds(row.visible_user_ids);
      return {
        id: Number(row.id),
        name: String(row.name ?? '').trim(),
        description: String(row.description ?? '').trim(),
        colorHex: normalizeColorHex(row.color_hex),
        visibility: row.is_visible_to_all ? 'all' : 'selected',
        visibleUserIds,
        visibleUsernames: visibleUserIds.map((id) => usernameById.get(id)).filter(Boolean),
        officeId: row.office_id != null ? Number(row.office_id) : null,
        displayOrder: Number(row.display_order ?? 0)
      };
    });

  return {
    settings,
    localCalendars
  };
}



function syncUserOffices(userId, officeIds) {
  const normalized = normalizeOfficeIds(officeIds);
  const replace = db.transaction(() => {
    db.prepare('DELETE FROM user_offices WHERE user_id = ?').run(userId);
    const insert = db.prepare('INSERT INTO user_offices (user_id, office_id) VALUES (?, ?)');
    for (const officeId of normalized) {
      insert.run(userId, officeId);
    }
  });

  replace();
}

/**
 * Cabinets d'un compte créé ou modifié. Seul un administrateur de l'instance, qui agit partout, peut n'en
 * avoir aucun ; avec un seul cabinet, le compte y est rattaché d'office.
 * @param {number[]} officeIds cabinets demandés @param {string} profileId @param {string} role @param {number | null} userId
 * @returns {number[] | null} null : un cabinet doit être choisi
 */
function requireAccountOffices(officeIds, profileId, role, userId) {
  if (officeIds.length > 0 || profileId === SUPER_ADMIN_PROFILE_ID || role === 'admin') return officeIds;
  if (userId !== null && db.prepare('SELECT 1 FROM office_user_delegations WHERE user_id = ?').get(userId)) return officeIds;
  const offices = db.prepare('SELECT id FROM offices LIMIT 2').all();
  return offices.length === 1 ? [Number(offices[0].id)] : null;
}
const OFFICE_REQUIRED_MESSAGE = 'Choisissez au moins un cabinet pour ce compte.';

function getUserOfficeIds(userId) {
  const directRows = db
    .prepare('SELECT office_id FROM user_offices WHERE user_id = ?')
    .all(userId);

  const delegatedRows = db
    .prepare('SELECT office_id FROM office_user_delegations WHERE user_id = ?')
    .all(userId);

  const ids = [
    ...directRows.map((row) => Number(row.office_id)),
    ...delegatedRows.map((row) => Number(row.office_id))
  ].filter((id) => Number.isInteger(id) && id > 0);

  if (ids.length > 0) {
    return [...new Set(ids)].sort((a, b) => a - b);
  }

  const legacy = db.prepare('SELECT office_id FROM users WHERE id = ?').get(userId);
  const legacyOfficeId = Number(legacy?.office_id);
  return Number.isInteger(legacyOfficeId) && legacyOfficeId > 0 ? [legacyOfficeId] : [];
}

// Agenda (server/lib/agenda.mjs) : fonctions pures importées ci-dessus ;
// opérations liées à la base instanciées via createAgendaService. Fonctions
// transverses injectées (définies plus haut).
const {
  readUserAgendaPreferences,
  saveUserAgendaPreferences,
  getAccessibleCalendarIdsForUser,
  getDefaultCalendarIdForUser,
  getDefaultCalendarForUser,
  findOverlappingAppointmentForPatient,
  findOverlappingAppointmentForOffice
} = createAgendaService(db, {
  getUserOfficeIds,
  parseVisibleUserIds,
  getConfigValue,
  getConfigBoolean,
  getConfigInteger
});

// Patients/consultations liés à la base (server/lib/patient-records.mjs).
// Instancié après l agenda (dépendances) et avant l import WebOsteo et les
// statistiques (qui reçoivent plusieurs de ces primitives).
const {
  isPatientProcessingRestricted,
  getPatientsDueForAnonymization,
  anonymizeExpiredPatients,
  resolveConsultationSchedulingContextFromRaw,
  updatePatientRetentionFields,
  extendMinorRetention,
  insertConsultationFromNote,
  storeAntecedentTypes,
  replacePatientAntecedents,
  replaceConsultationReasonItems,
  replaceConsultationSections,
  getConsultationReasonItems,
  getConsultationSections,
  getPatientAntecedentItems,
  buildConsultationReasonItemsMap,
  buildConsultationSectionsMap,
  buildPatientAntecedentsMap,
  buildPatientUpdateChanges,
  parsePatientNotesFromCipher,
  findPatientsBySameName,
  createQuickPatientForAppointment,
  findOrCreatePrivatePlaceholderPatient
} = createPatientRecords(db, {
  encryptSensitiveField,
  decryptSensitiveField,
  safeDecryptField,
  writeAuditLog,
  anonymizePatientTx,
  getDefaultCalendarForUser,
  findOverlappingAppointmentForPatient,
  normalizeOfficeDefaultSessionDurationMinutes,
  parseOfficeOpeningHours,
  resolveUserIdFromPractitionerText,
  normalizeAuditValue,
  retentionYears: PATIENT_RETENTION_YEARS,
  retentionMinorUntilAge: PATIENT_RETENTION_MINOR_UNTIL_AGE
});
runMigrations(db, [AUDIT_TITLES_MIGRATION, MINOR_RETENTION_MIGRATION], { log: (message) => console.log(message) });

function mapDirectoryContactRow(row) {
  const firstName = String(row.first_name ?? '').trim();
  const lastName = String(row.last_name ?? '').trim();
  const organization = String(row.organization ?? '').trim();
  const displayName = `${lastName} ${firstName}`.trim() || organization || 'Contact';

  return {
    id: Number(row.id),
    officeId: Number(row.office_id),
    officeName: String(row.office_name ?? '').trim(),
    kind: row.kind === 'company' ? 'company' : 'person',
    firstName,
    lastName,
    organization,
    displayName,
    role: String(row.role ?? '').trim(),
    email: String(row.email ?? '').trim(),
    mobilePhone: String(row.mobile_phone ?? '').trim(),
    landlinePhone: String(row.landline_phone ?? '').trim(),
    address1: String(row.address_line1 ?? '').trim(),
    address2: String(row.address_line2 ?? '').trim(),
    postalCode: String(row.postal_code ?? '').trim(),
    city: String(row.city ?? '').trim(),
    country: String(row.country ?? 'France').trim() || 'France',
    notes: String(row.notes ?? '').trim(),
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? '')
  };
}



function createLocalCalendarFromOffice(officeId, officeName) {
  const trimmedName = String(officeName ?? '').trim();
  if (!trimmedName) {
    return;
  }

  const existing = db
    .prepare('SELECT id FROM local_calendars WHERE office_id = ? LIMIT 1')
    .get(officeId);

  if (existing) {
    return;
  }

  const maxOrder = db.prepare('SELECT MAX(display_order) AS maxOrder FROM local_calendars').get();
  const displayOrder = Number(maxOrder?.maxOrder ?? 0) + 1;

  db.prepare(
    `INSERT INTO local_calendars (name, description, color_hex, is_visible_to_all, visible_user_ids, office_id, display_order)
     VALUES (?, ?, ?, 1, '[]', ?, ?)`
  ).run(trimmedName, `Agenda du cabinet ${trimmedName}`, getCalendarColorByIndex(displayOrder - 1), officeId, displayOrder);
}

// Ce qu'un cabinet contient encore et qui empêche de le supprimer. Renvoie le message à afficher, ou null.
const OFFICE_DELETION_BLOCKERS = [
  ['patients', 'patient', 'patients'],
  ['consultations', 'consultation', 'consultations'],
  ['appointments', 'rendez-vous', 'rendez-vous'],
  ['invoices', 'facture', 'factures'],
  ['patient_documents', 'document', 'documents'],
  ['accounting_expenses', 'dépense', 'dépenses'],
  ['accounting_deposits', 'remise en banque', 'remises en banque'],
  ['patient_payment_credits', 'crédit patient', 'crédits patients'],
  ['directory_contacts', 'contact du répertoire', 'contacts du répertoire']
];
/** @param {number} officeId @returns {string | null} */
function describeOfficeDeletionBlockers(officeId) {
  if (Number(db.prepare('SELECT COUNT(*) AS n FROM offices').get()?.n ?? 0) <= 1) {
    return 'C\'est le seul cabinet de l\'installation : il ne peut pas être supprimé. Pour changer son nom ou ses réglages, modifiez-le.';
  }
  const found = [];
  for (const [table, one, many] of OFFICE_DELETION_BLOCKERS) {
    if (!tableExists(table)) continue;
    const count = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE office_id = ?`).get(officeId)?.n ?? 0);
    if (count > 0) found.push(`${count} ${count > 1 ? many : one}`);
  }
  if (found.length === 0) return null;
  return `Ce cabinet ne peut pas être supprimé : il contient encore ${found.join(', ')}. `
    + 'Les dossiers patients, consultations et factures doivent être conservés : un cabinet qui a servi reste en place, '
    + 'vous pouvez le renommer. Seul un cabinet vide (par exemple créé par erreur) peut être supprimé ; '
    + 's\'il ne contient que des contacts, supprimez-les d\'abord du répertoire.';
}

function clearBusinessDataForInitialSetup() {
  // Dernier garde-fou, pour tous les appelants : jamais sur une base qui contient des dossiers.
  if (!isInstanceEmpty()) return;
  db.exec('DELETE FROM patient_documents');
  db.exec('DELETE FROM appointments');
  db.exec('DELETE FROM consultations');
  db.exec('DELETE FROM invoices');
  db.exec('DELETE FROM patients');
  db.exec('DELETE FROM directory_contacts');
}

function resetDatabaseForDemoInstance() {
  const hasTable = (tableName) => Boolean(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(String(tableName ?? '').trim())
  );

  // Purge child tables first to satisfy FK constraints on users/offices.
  if (hasTable('patient_payment_credit_allocations')) {
    db.exec('DELETE FROM patient_payment_credit_allocations');
  }
  if (hasTable('patient_payment_credits')) {
    db.exec('DELETE FROM patient_payment_credits');
  }
  if (hasTable('invoice_line_items')) {
    db.exec('DELETE FROM invoice_line_items');
  }
  if (hasTable('invoice_payments')) {
    db.exec('DELETE FROM invoice_payments');
  }
  if (hasTable('consultation_reason_items')) {
    db.exec('DELETE FROM consultation_reason_items');
  }
  if (hasTable('consultation_sections')) {
    db.exec('DELETE FROM consultation_sections');
  }
  if (hasTable('patient_antecedents')) {
    db.exec('DELETE FROM patient_antecedents');
  }
  if (hasTable('accounting_deposit_items')) {
    db.exec('DELETE FROM accounting_deposit_items');
  }

  db.exec('DELETE FROM patient_documents');
  db.exec('DELETE FROM appointments');
  db.exec('DELETE FROM consultations');
  db.exec('DELETE FROM invoices');
  db.exec('DELETE FROM directory_contacts');
  if (hasTable('draft')) {
    db.exec('DELETE FROM draft');
  } else if (hasTable('patient_drafts')) {
    db.exec('DELETE FROM patient_drafts');
  }
  db.exec('DELETE FROM patients');
  db.exec('DELETE FROM accounting_operation_meta');
  db.exec('DELETE FROM accounting_expenses');
  db.exec('DELETE FROM accounting_deposits');
  if (hasTable('audit_logs')) {
    db.exec('DELETE FROM audit_logs');
  }
  db.exec('DELETE FROM office_user_delegations');
  db.exec('DELETE FROM user_offices');
  db.exec('DELETE FROM local_calendars');
  db.exec('DELETE FROM service_types');
  db.exec('DELETE FROM payment_methods');
  db.exec("UPDATE users SET office_id = NULL WHERE lower(username) = 'admin'");
  db.exec("DELETE FROM users WHERE lower(username) <> 'admin'");
  db.exec('DELETE FROM offices');
  // Ce qui restait attaché aux comptes supprimés (double authentification, boîtes d'envoi, sessions…).
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    if (db.prepare(`PRAGMA table_info(${name})`).all().some((column) => column.name === 'user_id')) {
      db.prepare(`DELETE FROM ${name} WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users)`).run();
    }
  }
}

const WEAK_PASSWORD_MESSAGE = 'Le mot de passe doit contenir au moins 12 caractères, une majuscule, une minuscule, un chiffre et un caractère spécial.';

function isStrongPassword(password) {
  const normalized = String(password ?? '').trim();
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9])\S{12,256}$/.test(normalized);
}

// « admin » est l'identifiant du compte d'amorçage : aucun autre compte ne peut le prendre, quelle que soit
// la casse (sinon il hériterait des protections et du statut réservés à ce compte).
const RESERVED_ADMIN_USERNAME_MESSAGE = 'L\'identifiant admin est réservé au compte administrateur d\'origine.';
function takesReservedAdminUsername(nextUsername, currentUsername = '') {
  return String(nextUsername ?? '').trim().toLowerCase() === 'admin'
    && String(currentUsername ?? '').trim().toLowerCase() !== 'admin';
}

function deleteUsersByUsernames(usernames) {
  const normalized = Array.from(
    new Set(
      usernames
        .map((username) => String(username ?? '').trim().toLowerCase())
        .filter(Boolean)
    )
  );

  if (normalized.length === 0) {
    return [];
  }

  const placeholders = normalized.map(() => '?').join(', ');
  const users = db
    .prepare(`SELECT id FROM users WHERE lower(username) IN (${placeholders})`)
    .all(...normalized);

  const userIds = users
    .map((row) => Number(row.id))
    .filter((id) => Number.isInteger(id) && id > 0);

  if (userIds.length === 0) {
    return [];
  }

  const idPlaceholders = userIds.map(() => '?').join(', ');
  db.prepare(`DELETE FROM draft WHERE user_id IN (${idPlaceholders})`).run(...userIds);
  db.prepare(`DELETE FROM audit_logs WHERE user_id IN (${idPlaceholders})`).run(...userIds);
  db.prepare(`DELETE FROM office_user_delegations WHERE user_id IN (${idPlaceholders})`).run(...userIds);
  db.prepare(`DELETE FROM user_offices WHERE user_id IN (${idPlaceholders})`).run(...userIds);
  db.prepare(`DELETE FROM user_preference WHERE user_id IN (${idPlaceholders})`).run(...userIds);
  db.prepare(`DELETE FROM users WHERE id IN (${idPlaceholders})`).run(...userIds);

  return userIds;
}

function seedDemoInstanceDataForOffice(officeId, options = {}) {
  const normalizedOfficeId = Number(officeId);
  if (!Number.isInteger(normalizedOfficeId) || normalizedOfficeId <= 0) {
    return { patients: 0, consultations: 0, appointments: 0, invoices: 0, directoryContacts: 0 };
  }

  const practitionerName = String(options.practitionerName ?? '').trim() || 'Cabinet Demo';
  const patientSetKey = String(options.patientSetKey ?? '').trim().toLowerCase() || 'nantes';
  const createdByUserId = Number(options.createdByUserId);
  const normalizedCreatedByUserId = Number.isInteger(createdByUserId) && createdByUserId > 0 ? createdByUserId : null;
  const officeLabel = String(options.officeLabel ?? '').trim() || practitionerName;

  const randomInt = (min, max) => {
    const normalizedMin = Math.floor(Number(min));
    const normalizedMax = Math.floor(Number(max));
    if (!Number.isFinite(normalizedMin) || !Number.isFinite(normalizedMax)) {
      return 0;
    }
    if (normalizedMax <= normalizedMin) {
      return normalizedMin;
    }
    return normalizedMin + Math.floor(Math.random() * ((normalizedMax - normalizedMin) + 1));
  };

  const generateBirthDateIso = () => {
    const year = randomInt(1938, 2023);
    const month = randomInt(1, 12);
    const day = randomInt(1, 28);
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };

  const generateFrenchMobile = () => {
    const prefix = randomInt(0, 1) === 0 ? '06' : '07';
    return `${prefix} ${String(randomInt(10, 99)).padStart(2, '0')} ${String(randomInt(10, 99)).padStart(2, '0')} ${String(randomInt(10, 99)).padStart(2, '0')} ${String(randomInt(10, 99)).padStart(2, '0')}`;
  };

  const minPatientsOption = Number(options.minPatients);
  const maxPatientsOption = Number(options.maxPatients);
  const minPatients = Number.isInteger(minPatientsOption) && minPatientsOption > 0 ? minPatientsOption : 600;
  const maxPatientsCandidate = Number.isInteger(maxPatientsOption) && maxPatientsOption > 0 ? maxPatientsOption : 1000;
  const maxPatients = Math.max(maxPatientsCandidate, minPatients);
  const targetPatientCount = randomInt(minPatients, maxPatients);

  const calendarId = Number(
    db.prepare('SELECT id FROM local_calendars WHERE office_id = ? ORDER BY id ASC LIMIT 1').get(normalizedOfficeId)?.id ?? 0
  ) || null;

  const demoPatientsBySet = {
    nantes: [
      { lastName: 'DURAND', firstName: 'Emma', sex: 'F', birthDate: '1989-04-12', mobilePhone: '06 71 22 18 34', city: 'Nantes', postalCode: '44000', relatedPeople: 'DURAND Leo, DURAND Chloe', notes: 'Lombalgie recurrente, travail sur posture au bureau.' },
      { lastName: 'DURAND', firstName: 'Leo', sex: 'M', birthDate: '2015-09-02', mobilePhone: '06 71 22 18 35', city: 'Nantes', postalCode: '44000', relatedPeople: 'DURAND Emma, DURAND Chloe', notes: 'Suivi pediatrique, croissance et posture scolaire.' },
      { lastName: 'DURAND', firstName: 'Chloe', sex: 'F', birthDate: '2018-01-27', mobilePhone: '06 71 22 18 36', city: 'Nantes', postalCode: '44000', relatedPeople: 'DURAND Emma, DURAND Leo', notes: 'Troubles du sommeil, tensions cervicales legeres.' },
      { lastName: 'RIVIERE', firstName: 'Pauline', sex: 'F', birthDate: '1984-07-10', mobilePhone: '06 80 10 22 31', city: 'Nantes', postalCode: '44100', relatedPeople: 'RIVIERE Luc', notes: 'Douleurs thoraciques fonctionnelles et stress professionnel.' },
      { lastName: 'RIVIERE', firstName: 'Luc', sex: 'M', birthDate: '1982-01-19', mobilePhone: '06 80 10 22 32', city: 'Nantes', postalCode: '44100', relatedPeople: 'RIVIERE Pauline', notes: 'Suivi suite a une entorse lombaire repetee.' },
      { lastName: 'LEGRAND', firstName: 'Maya', sex: 'F', birthDate: '2006-11-05', mobilePhone: '07 43 28 16 04', city: 'Orvault', postalCode: '44700', relatedPeople: '', notes: 'Preparation sportive et prevention des blessures.' },
      { lastName: 'CHEVALIER', firstName: 'Nolan', sex: 'M', birthDate: '1997-03-23', mobilePhone: '07 62 80 14 56', city: 'Sautron', postalCode: '44880', relatedPeople: '', notes: 'Gene cervicale chronique en teletravail.' },
      { lastName: 'PERRAUD', firstName: 'Ines', sex: 'F', birthDate: '1992-09-30', mobilePhone: '06 57 41 93 28', city: 'Nantes', postalCode: '44200', relatedPeople: '', notes: 'Post-partum avec douleurs pelviennes persistantes.' },
      { lastName: 'BRETON', firstName: 'Mathis', sex: 'M', birthDate: '2011-12-14', mobilePhone: '06 93 70 26 45', city: 'Nantes', postalCode: '44300', relatedPeople: 'BRETON Elise', notes: 'Suivi croissance et adaptation posturale scolaire.' },
      { lastName: 'BRETON', firstName: 'Elise', sex: 'F', birthDate: '1980-05-04', mobilePhone: '06 93 70 26 46', city: 'Nantes', postalCode: '44300', relatedPeople: 'BRETON Mathis', notes: 'Tensions cervicales et cephalees recurrentes.' },
      { lastName: 'GUILLAUME', firstName: 'Axel', sex: 'M', birthDate: '1976-02-17', mobilePhone: '07 11 22 33 44', city: 'Nantes', postalCode: '44000', relatedPeople: '', notes: 'Suivi chronicite epaule droite, ergonomie professionnelle.' },
      { lastName: 'LAMY', firstName: 'Salome', sex: 'F', birthDate: '1999-08-08', mobilePhone: '07 15 48 29 60', city: 'Carquefou', postalCode: '44470', relatedPeople: '', notes: 'Douleurs lombaires liees a la course longue distance.' }
    ],
    reze: [
      { lastName: 'MARTIN', firstName: 'Hugo', sex: 'M', birthDate: '1993-11-08', mobilePhone: '07 88 44 12 50', city: 'Reze', postalCode: '44400', relatedPeople: 'MARTIN Alice', notes: 'Sportif amateur, chevilles fragiles.' },
      { lastName: 'MARTIN', firstName: 'Alice', sex: 'F', birthDate: '1995-02-16', mobilePhone: '07 88 44 12 51', city: 'Reze', postalCode: '44400', relatedPeople: 'MARTIN Hugo', notes: 'Cervicalgies chroniques avec migraines episodiques.' },
      { lastName: 'BERNARD', firstName: 'Noah', sex: 'M', birthDate: '2002-07-19', mobilePhone: '06 60 12 70 91', city: 'Saint-Herblain', postalCode: '44800', relatedPeople: '', notes: 'Reprise post-traumatique du membre inferieur droit.' },
      { lastName: 'MOREAU', firstName: 'Jeanne', sex: 'F', birthDate: '1987-10-21', mobilePhone: '06 18 20 40 72', city: 'Bouguenais', postalCode: '44340', relatedPeople: '', notes: 'Troubles digestifs fonctionnels avec tensions dorsales.' },
      { lastName: 'PICHON', firstName: 'Loris', sex: 'M', birthDate: '2013-06-12', mobilePhone: '06 51 17 25 09', city: 'Reze', postalCode: '44400', relatedPeople: 'PICHON Clara', notes: 'Suivi pediatrique et adaptation respiratoire.' },
      { lastName: 'PICHON', firstName: 'Clara', sex: 'F', birthDate: '1988-01-27', mobilePhone: '06 51 17 25 10', city: 'Reze', postalCode: '44400', relatedPeople: 'PICHON Loris', notes: 'Recuperation post-accouchement et douleurs sacro-iliaques.' },
      { lastName: 'LEMAIRE', firstName: 'Theo', sex: 'M', birthDate: '1990-09-03', mobilePhone: '07 70 34 88 91', city: 'Les Sorinieres', postalCode: '44840', relatedPeople: '', notes: 'Suivi suite a une chute en velo.' },
      { lastName: 'VIDAL', firstName: 'Iris', sex: 'F', birthDate: '1979-04-15', mobilePhone: '07 40 58 63 12', city: 'Vertou', postalCode: '44120', relatedPeople: '', notes: 'Douleurs thoraco-lombaires au poste de travail.' },
      { lastName: 'HUBERT', firstName: 'Sacha', sex: 'M', birthDate: '2008-02-11', mobilePhone: '06 72 94 21 87', city: 'Reze', postalCode: '44400', relatedPeople: '', notes: 'Suivi adolescent avec asymetrie posturale.' },
      { lastName: 'ROUSSEL', firstName: 'Maelle', sex: 'F', birthDate: '1996-12-01', mobilePhone: '06 63 15 77 43', city: 'Nantes', postalCode: '44200', relatedPeople: '', notes: 'Fatigue chronique et douleurs cervicales recidivantes.' },
      { lastName: 'TESSIER', firstName: 'Gabin', sex: 'M', birthDate: '1985-05-26', mobilePhone: '06 98 23 66 14', city: 'Reze', postalCode: '44400', relatedPeople: '', notes: 'Suivi de prevention sur contraintes physiques au travail.' },
      { lastName: 'MORIN', firstName: 'Lina', sex: 'F', birthDate: '2004-03-09', mobilePhone: '07 84 62 10 58', city: 'Pont-Saint-Martin', postalCode: '44860', relatedPeople: '', notes: 'Preparation examens et troubles du sommeil associes.' }
    ]
  };

  const baseDemoPatients = demoPatientsBySet[patientSetKey] ?? demoPatientsBySet.nantes;
  const availableCities = [...new Set(baseDemoPatients.map((entry) => String(entry.city ?? '').trim()).filter(Boolean))];
  const cityToPostalCode = new Map();
  for (const entry of baseDemoPatients) {
    const city = String(entry.city ?? '').trim();
    const postalCode = String(entry.postalCode ?? '').trim();
    if (city && postalCode && !cityToPostalCode.has(city)) {
      cityToPostalCode.set(city, postalCode);
    }
  }

  const notePool = [
    ...baseDemoPatients.map((entry) => String(entry.notes ?? '').trim()).filter(Boolean),
    'Suivi de prevention sur contraintes posturales professionnelles.',
    'Recurrence de douleurs lombaires apres charge repetitive.',
    'Gene cervicale liee au travail prolonge sur ecran.',
    'Programme de suivi sportif avec objectif de mobilite.',
    'Fatigue chronique avec tensions dorsales diffuses.',
    'Suivi adolescent pour asymetrie posturale legere.',
    'Accompagnement post-partum avec douleurs sacro-iliaques intermittentes.'
  ];

  const maleFirstNames = ['Lucas', 'Nathan', 'Hugo', 'Theo', 'Mathis', 'Jules', 'Leo', 'Noe', 'Sacha', 'Tom', 'Axel', 'Gabin', 'Ethan', 'Liam', 'Nolan'];
  const femaleFirstNames = ['Emma', 'Lea', 'Chloe', 'Ines', 'Lina', 'Maya', 'Jeanne', 'Alice', 'Clara', 'Iris', 'Maelle', 'Louise', 'Nina', 'Salome', 'Camille'];
  const lastNamePool = [
    ...new Set([
      ...baseDemoPatients.map((entry) => String(entry.lastName ?? '').trim()).filter(Boolean),
      'MOREL', 'GARNIER', 'DUPONT', 'MARCHAND', 'BARBIER', 'BLANCHARD', 'POTIER', 'COLIN', 'PICARD', 'LEFEBVRE',
      'RENARD', 'GERARD', 'MASSON', 'LECLERC', 'ROBIN', 'MEUNIER', 'CARON', 'GIRARD', 'BOYER', 'MARTEL'
    ])
  ];

  const pickArrayValue = (items) => {
    if (!Array.isArray(items) || items.length === 0) {
      return '';
    }
    return items[randomInt(0, items.length - 1)] ?? '';
  };

  const demoPatients = Array.from({ length: targetPatientCount }, (_, patientIndex) => {
    const isFemale = randomInt(0, 1) === 0;
    const firstName = isFemale ? pickArrayValue(femaleFirstNames) : pickArrayValue(maleFirstNames);
    const sex = isFemale ? 'F' : 'M';
    const lastName = pickArrayValue(lastNamePool);
    const city = pickArrayValue(availableCities) || String(baseDemoPatients[0]?.city ?? 'Nantes');
    const postalCode = cityToPostalCode.get(city) || String(baseDemoPatients[0]?.postalCode ?? '44000');
    const relatedRoll = randomInt(0, 99);
    let relatedPeople = '';
    if (relatedRoll < 15) {
      // Partenaire / conjoint
      const partnerFirstName = isFemale ? pickArrayValue(maleFirstNames) : pickArrayValue(femaleFirstNames);
      relatedPeople = `${lastName} ${partnerFirstName}`;
    } else if (relatedRoll < 27) {
      // Enfant (lien de parentalite)
      const childFirstName = randomInt(0, 1) === 0 ? pickArrayValue(maleFirstNames) : pickArrayValue(femaleFirstNames);
      relatedPeople = `${lastName} ${childFirstName}`;
    }

    return {
      lastName,
      firstName,
      sex,
      birthDate: generateBirthDateIso(),
      mobilePhone: generateFrenchMobile(),
      city,
      postalCode,
      relatedPeople,
      notes: pickArrayValue(notePool) || 'Suivi osteopathique regulier.'
    };
  });

  // Templates for occasional patients (recent history only)
  const consultationTemplatesShort = [
    { minDaysAgo: 120, maxDaysAgo: 360, hour: 10, minute: 30, title: 'Consultation douleur aigue', amountCents: 7200 },
    { minDaysAgo: 20, maxDaysAgo: 110, hour: 14, minute: 0, title: 'Premier bilan osteopathique', amountCents: 7000 }
  ];
  // Templates for regular patients (standard history ~3 years)
  const consultationTemplatesBase = [
    { minDaysAgo: 1180, maxDaysAgo: 1540, hour: 9, minute: 0, title: 'Bilan osteopathique annuel', amountCents: 7000 },
    { minDaysAgo: 780, maxDaysAgo: 1090, hour: 11, minute: 15, title: 'Suivi fonctionnel', amountCents: 6500 },
    { minDaysAgo: 420, maxDaysAgo: 720, hour: 15, minute: 45, title: 'Controle postural', amountCents: 6800 },
    { minDaysAgo: 120, maxDaysAgo: 360, hour: 10, minute: 30, title: 'Consultation douleur aigue', amountCents: 7200 },
    { minDaysAgo: 20, maxDaysAgo: 110, hour: 14, minute: 0, title: 'Suivi trimestriel', amountCents: 6900 }
  ];
  // Additional templates for chronic patients (extended history ~5 years)
  const consultationTemplatesChronique = [
    { minDaysAgo: 1600, maxDaysAgo: 1970, hour: 9, minute: 30, title: 'Premier bilan osteopathique', amountCents: 7000 },
    { minDaysAgo: 1300, maxDaysAgo: 1580, hour: 10, minute: 0, title: 'Suivi post-bilan', amountCents: 6700 },
    { minDaysAgo: 980, maxDaysAgo: 1280, hour: 11, minute: 30, title: 'Bilan de mi-annee', amountCents: 6800 },
    { minDaysAgo: 660, maxDaysAgo: 960, hour: 14, minute: 30, title: 'Suivi semestriel', amountCents: 6900 },
    { minDaysAgo: 340, maxDaysAgo: 640, hour: 9, minute: 0, title: 'Controle postural', amountCents: 6800 },
    { minDaysAgo: 180, maxDaysAgo: 320, hour: 15, minute: 45, title: 'Consultation preventive', amountCents: 6500 },
    { minDaysAgo: 60, maxDaysAgo: 170, hour: 11, minute: 0, title: 'Suivi trimestriel', amountCents: 6900 },
    { minDaysAgo: 8, maxDaysAgo: 55, hour: 14, minute: 0, title: 'Consultation de suivi recente', amountCents: 7000 }
  ];

  const consultationProfiles = ['Adulte', 'Enfant', 'Senior', 'Perinatalite', 'Sportif'];
  const occupations = ['Cadre', 'Etudiant', 'Profession liberale', 'Artisan', 'Infirmier', 'Retraite'];
  const hobbies = ['Running, yoga', 'Natation, randonnee', 'Escalade, mobilite', 'Musculation, pilates', 'Marche active'];
  const maritalStatuses = ['Non renseigne', 'Celibataire', 'Marie(e)', 'Pacs(e)', 'Divorce(e)'];
  const pastAppointmentStatuses = ['Termine', 'Termine', 'Termine', 'Termine', 'Annule'];
  const futureAppointmentStatuses = ['A confirmer', 'En attente', 'A confirmer', 'A confirmer'];
  const futureAppointmentReasons = [
    'Controle de suivi', 'Bilan de suivi trimestriel', 'Suivi post-traitement',
    'Douleur cervicale recente', 'Cervicalgie et tensions occipitales',
    'Gene lombaire apres effort', 'Reprise douleurs lombaires basses',
    'Suivi sportif preventif', 'Preparation sportive et mobilite',
    'Point postural semestriel', 'Controle postural et rachidien',
    'Douleur epaule gauche post-sport', 'Sciatique L5 recidivante',
    'Cephalees de tension persistantes', 'Suivi post-natal M3',
    'Tendinite rotulienne droite', 'Lombalgie de grossesse',
    'Suivi pediatrique croissance', 'Douleur sacro-iliaque'
  ];
  const paidMethods = ['cb', 'especes', 'virement', 'cheque', 'cb', 'cb', 'especes'];
  const unpaidMethods = ['cheque', 'virement'];

  // Valid osteopath time slots: 1h sessions with breaks between
  // Morning: 8h30, 9h30, 10h30, 11h30 | Afternoon: 14h00, 15h00, 16h00, 17h00
  const OSTEO_SLOTS_MORNING = [8 * 60 + 30, 9 * 60 + 30, 10 * 60 + 30, 11 * 60 + 30];
  const OSTEO_SLOTS_AFTERNOON = [14 * 60, 15 * 60, 16 * 60, 17 * 60];
  const OSTEO_SLOTS_ALL = [...OSTEO_SLOTS_MORNING, ...OSTEO_SLOTS_AFTERNOON];

  // Snap a base time (in minutes) to the nearest valid osteopath slot,
  // using `seed` to break ties and add variety within the same half-day block.
  const snapToOsteoSlot = (baseMinutes, seed) => {
    const slots = baseMinutes < 13 * 60 ? OSTEO_SLOTS_MORNING : OSTEO_SLOTS_AFTERNOON;
    return slots[Math.floor(Math.abs(Math.sin(seed) * 10000 - Math.floor(Math.abs(Math.sin(seed) * 10000))) * slots.length) % slots.length];
  };

  // Advance a date past weekends (Sat→Mon, Sun→Mon)
  const skipWeekend = (date) => {
    const dow = date.getDay();
    if (dow === 6) date.setDate(date.getDate() + 2);
    else if (dow === 0) date.setDate(date.getDate() + 1);
  };

  // Rich consultation content keyed by template title keyword
  const consultationContentByTitle = {
    'Premier bilan': {
      motifs: ['Premiere consultation. Douleurs lombaires basses depuis plusieurs semaines, majorees en station debout prolongee.', 'Bilan initial a la demande du medecin traitant. Cervicalgies chroniques et tension sous-occipitale.', 'Premiere venue au cabinet. Plainte principale : dorsalgie mecanique recurrente depuis un an.'],
      tests: '<p>Bilan postural global en statique et dynamique. Tests de mobilite rachidienne (flexion, extension, inclinaisons). Palpation des zones de tension primaires. Test de Romberg negatif.</p>',
      treatments: '<p>Traitement osteopathique global. Techniques structurelles sur le rachis lombaire. Normalisation articulaire des sacro-iliaques. Travail fascial sur le diaphragme et les fascias lombaires.</p>',
      remarks: '<p>Revoir dans 6 semaines pour controle. Conseils posturaux au bureau remis. Exercices d\'auto-mobilisation prescrits.</p>'
    },
    'Suivi': {
      motifs: ['Suivi a 3 mois : nette amelioration des douleurs lombaires. Persistance de tensions cervicales moderees.', 'Controle de suivi. Patient stable, quelques recurrences en fin de semaine de travail.', 'Seance de suivi. Douleurs initiales resolues a 80 %, residuel sur epaule gauche.'],
      tests: '<p>Réévaluation des mobilites rachidiennes. Palpation des zones traitees. Comparaison avec le bilan initial.</p>',
      treatments: '<p>Techniques de normalisation articulaire cervicale. Techniques myofasciales sur les chaines posterieures. Travail visceral sur le colon sigmoide.</p>',
      remarks: '<p>Bonne evolution. Revoir dans 2 mois. Maintien des exercices prescrits.</p>'
    },
    'Bilan': {
      motifs: ['Bilan osteopathique annuel preventif. Pas de plainte majeure actuellement.', 'Bilan de mi-annee. Quelques tensions dorso-lombaires en lien avec la reprise sportive.', 'Bilan global : evaluation posturale et analyse des chaines musculo-aponeurotiques.'],
      tests: '<p>Evaluation posturale globale (plan frontal et sagittal). Tests de mobilite segmentaire rachidienne. Analyse de la marche. Palpation des structures cranio-sacrées.</p>',
      treatments: '<p>Traitement global preventif. Ajustements structurels mineurs. Harmonisation du systeme cranio-sacre. Conseils ergonomiques remis.</p>',
      remarks: '<p>Etat general satisfaisant. Revoir dans 6 mois pour controle annuel.</p>'
    },
    'Controle': {
      motifs: ['Controle postural : asymetrie rachidienne legere stable. Patient sportif actif.', 'Point de controle a 6 mois. Maintien des acquis du traitement precedent.'],
      tests: '<p>Reprise du bilan postural comparatif. Tests de mobilite en charge. Evaluation de la symmetrie pelvienne.</p>',
      treatments: '<p>Techniques de regulation tensegritive. Ajustements articulaires mineurs. Travail global sur les fascias thoraco-lombaires.</p>',
      remarks: '<p>Progression satisfaisante. Pas de recidive. Prochain controle dans 6 mois.</p>'
    },
    'Consultation douleur aigue': {
      motifs: ['Consultation urgente : lumbago aigu apparu il y a 48h apres port de charge. Douleur 7/10.', 'Douleur cervicale aigue suite a un effort. Limitation importante de la rotation droite.', 'Torticolis aigu depuis ce matin. Impossibilite de tourner la tete a gauche. Douleur 8/10.'],
      tests: '<p>Evaluation de la douleur (EVA 7/10). Examen neurologique peripherique (non deficitaire). Test de Lasegue negatif. Palpation des structures en tension.</p>',
      treatments: '<p>Traitement doux en phase aigue. Techniques inhibitrices sur les muscles paravertebraux. Normalisation articulaire douce en fin d\'amplitude. Application locale de froid recommandee.</p>',
      remarks: '<p>Conseils de repos relatif. Revoir dans 5 a 7 jours. Si aggravation ou signes neurologiques : consultation medicale.</p>'
    },
    'Consultation preventive': {
      motifs: ['Consultation de prevention chez un sportif de haut niveau avant reprise des entrainements.', 'Bilan preventif annuel : profession a risque (metier manuel).'],
      tests: '<p>Analyse biomecanique du geste sportif. Evaluation des zones de fragilite tissulaire. Bilan des mobilites articulaires.</p>',
      treatments: '<p>Traitement osteopathique de prevention. Liberation des zones de restriction. Travail sur l\'equilibre pelvi-rachidien.</p>',
      remarks: '<p>Pas de contre-indication a la reprise sportive. Revoir dans 4 mois.</p>'
    }
  };

  const getConsultationContent = (title, seed) => {
    const key = Object.keys(consultationContentByTitle).find((k) => title.includes(k)) ?? 'Suivi';
    const content = consultationContentByTitle[key];
    const motif = content.motifs[Math.floor(Math.abs(Math.sin(seed) * 10000 - Math.floor(Math.abs(Math.sin(seed) * 10000))) * content.motifs.length) % content.motifs.length];
    return { motif, tests: content.tests, treatments: content.treatments, remarks: content.remarks };
  };

  const seededUnit = (seed) => {
    const value = Math.sin(seed) * 10000;
    return value - Math.floor(value);
  };

  const pickFrom = (items, seed) => {
    if (!Array.isArray(items) || items.length === 0) {
      return null;
    }
    const index = Math.floor(seededUnit(seed) * items.length) % items.length;
    return items[index];
  };

  const directoryContacts = [
    { kind: 'person', firstName: 'Camille', lastName: 'Roux', organization: '', role: 'Kinesitherapeute', email: 'camille.roux@example.test', mobilePhone: '06 30 10 20 30', landlinePhone: '', address1: '12 rue des Acacias', address2: '', postalCode: '44000', city: 'Nantes', country: 'France', notes: 'Partenaire reeducation sportive.' },
    { kind: 'person', firstName: 'Julien', lastName: 'Perrin', organization: '', role: 'Medecin traitant', email: 'julien.perrin@example.test', mobilePhone: '06 22 30 45 10', landlinePhone: '02 40 10 10 10', address1: '4 avenue de la Sante', address2: '', postalCode: '44000', city: 'Nantes', country: 'France', notes: 'Suivi de plusieurs patients communs.' },
    { kind: 'company', firstName: '', lastName: '', organization: 'Clinique Atlantique', role: 'Etablissement', email: 'contact@clinique-atlantique.test', mobilePhone: '', landlinePhone: '02 40 00 00 00', address1: '45 boulevard Maritime', address2: '', postalCode: '44100', city: 'Nantes', country: 'France', notes: 'Orientation post-operatoire.' },
    { kind: 'company', firstName: '', lastName: '', organization: 'Laboratoire Biocentre', role: 'Laboratoire', email: 'support@biocentre.test', mobilePhone: '', landlinePhone: '02 40 11 22 33', address1: '8 impasse des Sciences', address2: '', postalCode: '44200', city: 'Nantes', country: 'France', notes: 'Examens complementaires.' }
  ];

  const insertPatient = db.prepare(
    `INSERT INTO patients
     (cipher_full_name, cipher_phone, cipher_medical_notes, sex, birth_date, marital_status, children_count, last_visit, consent_signed, consent_signed_at, consent_form_version, retention_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertConsultation = db.prepare(
    `INSERT INTO consultations
      (patient_id, started_at, office_id, practitioner, user_id, title, important,
       height_cm, weight_kg, eva_before, eva_after, profile)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertAppointment = db.prepare(
    `INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, local_calendar_id, consultation_id, office_id, user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertInvoice = db.prepare(
    `INSERT INTO invoices
     (patient_id, invoice_number, amount_cents, status, issued_at, due_at, notes_cipher, office_id, consultation_id, payment_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertInvoicePaymentForDemo = db.prepare(
    `INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, currency, payment_method, bank_name_cipher, cheque_number, reference, notes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertAccountingDepositForDemo = db.prepare(
    `INSERT INTO accounting_deposits (occurred_at, office_id, owner_user_id, type, deposit_code, bank_name_cipher, account_label, title, amount_cents, currency, notes, retrocession_percent, retrocession_recipient, is_deleted, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertDepositItemForDemo = db.prepare(
    `INSERT INTO accounting_deposit_items (deposit_id, source_type, source_id, created_at) VALUES (?, ?, ?, ?)`
  );
  const insertDirectoryContact = db.prepare(
    `INSERT INTO directory_contacts (
       office_id, kind, first_name, last_name, organization, role,
       email, mobile_phone, landline_phone,
       address_line1, address_line2, postal_code, city, country,
       notes, created_by, updated_by
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const now = new Date();
  const adminUserId = Number(db.prepare("SELECT id FROM users WHERE lower(username) = 'admin' LIMIT 1").get()?.id ?? 0) || null;

  let patientCount = 0;
  let consultationCount = 0;
  let appointmentCount = 0;
  let invoiceCount = 0;
  let directoryContactCount = 0;
  let depositCount = 0;

  // Pending cheque/especes payments to batch into weekly bank remittances
  const pendingCheques = []; // { invoiceId, amountCents, issuedAt, ownerUserId }
  const pendingEspeces = []; // { invoiceId, amountCents, issuedAt, ownerUserId }

  const tx = db.transaction(() => {
    for (const [patientIndex, patient] of demoPatients.entries()) {
      const fullName = `${patient.lastName} ${patient.firstName}`.trim();
      const mobilePhone = String(patient.mobilePhone ?? '').trim();
      const landlinePhone = '';
      const mainPhone = mobilePhone || landlinePhone || 'Non renseigne';
      const normalizedRelatedPeople = formatRelatedPeople(parseRelatedPeople(patient.relatedPeople));
      const lastVisit = new Date(now.getTime() - ((30 + (patientIndex * 6)) * 24 * 60 * 60 * 1000)).toISOString().slice(0, 10);
      const patientSeedBase = (normalizedOfficeId * 1009) + ((patientIndex + 1) * 313);
      const maritalStatus = pickFrom(maritalStatuses, patientSeedBase + 11) || 'Non renseigne';
      const childrenCount = Math.floor(seededUnit(patientSeedBase + 17) * 4);

      const medicalRecord = {
        lastName: patient.lastName,
        firstName: patient.firstName,
        generalRemarks: patient.notes,
        medicalHistory: '',
        consultationNote: '',
        relatedPeople: normalizedRelatedPeople,
        mobilePhone,
        landlinePhone,
        email: `${patient.firstName.toLowerCase()}.${patient.lastName.toLowerCase()}@example.test`,
        address1: 'Adresse de test',
        address2: '',
        postalCode: patient.postalCode,
        city: patient.city,
        country: 'France',
        maritalStatus,
        childrenCount,
        occupationOrSchool: pickFrom(occupations, patientSeedBase + 23) || 'Cadre',
        hobbies: pickFrom(hobbies, patientSeedBase + 29) || 'Running, yoga',
        primaryDoctor: patientIndex % 4 === 0 ? 'Dr Perrin' : '',
        socialSecurityNumber: '',
        referredBy: patientIndex % 5 === 0 ? 'Recommande par un patient du cabinet' : '',
        manualPreference: 'Non renseigne',
        isDeceased: false
      };

      const consentSigned = seededUnit(patientSeedBase + 31) < 0.14 ? 0 : 1;
      const consentSignedAt = consentSigned ? new Date(now.getTime() - ((365 + patientIndex * 30) * 24 * 60 * 60 * 1000)).toISOString() : null;
      const retentionUntil = computePatientRetentionDate(patient.birthDate || null);

      const patientResult = insertPatient.run(
        encryptSensitiveField(fullName),
        encryptSensitiveField(mainPhone),
        encryptSensitiveField(JSON.stringify(medicalRecord)),
        patient.sex,
        patient.birthDate,
        maritalStatus,
        childrenCount,
        lastVisit,
        consentSigned,
        consentSignedAt,
        CURRENT_CONSENT_FORM_VERSION,
        retentionUntil
      );

      const patientId = Number(patientResult.lastInsertRowid);
      patientCount += 1;

      // Determine consultation history depth per patient profile
      const patientProfileRoll = seededUnit(patientSeedBase + 500);
      let consultationTemplates;
      if (patientProfileRoll < 0.20) {
        // Nouveau patient (occasional): 2 consultations recent history
        consultationTemplates = consultationTemplatesShort;
      } else if (patientProfileRoll < 0.55) {
        // Patient regulier: base 5 consultations
        consultationTemplates = consultationTemplatesBase;
      } else {
        // Patient chronique: extended 8 consultations over ~5 years
        consultationTemplates = consultationTemplatesChronique;
      }

      for (const [index, template] of consultationTemplates.entries()) {
        const jitterSeed = patientSeedBase + ((index + 1) * 71);
        const minDaysAgo = Number(template.minDaysAgo);
        const maxDaysAgo = Number(template.maxDaysAgo);
        const daySpread = Math.max(maxDaysAgo - minDaysAgo, 1);
        const daysAgo = minDaysAgo + Math.floor(seededUnit(jitterSeed + 3) * daySpread);
        // Snap to valid osteopath slot based on the template's half-day preference
        const baseMinutes = (template.hour * 60) + template.minute;
        const roundedMinutes = snapToOsteoSlot(baseMinutes, jitterSeed + 7);
        const startHour = Math.floor(roundedMinutes / 60);
        const startMinute = roundedMinutes % 60;

        const startedAtDate = new Date(now.getTime() - (Math.max(daysAgo, 2) * 24 * 60 * 60 * 1000));
        startedAtDate.setHours(startHour, startMinute, 0, 0);

        if (startedAtDate.getTime() >= now.getTime()) {
          startedAtDate.setTime(now.getTime() - (2 * 24 * 60 * 60 * 1000));
          startedAtDate.setHours(startHour, startMinute, 0, 0);
        }

        const startedAt = startedAtDate.toISOString();

        const consultationTitle = `${template.title} - ${patient.firstName}`;
        const isFreeConsultation = patientIndex % 9 === 0 && index === 2;
        const shouldSkipInvoice = seededUnit(jitterSeed + 37) < 0.08;
        const invoiceAmountCents = isFreeConsultation ? 0 : template.amountCents;
        let invoiceStatus = 'payee';
        if (!isFreeConsultation) {
          const statusRoll = seededUnit(jitterSeed + 41);
          if (statusRoll < 0.78) {
            invoiceStatus = 'payee';
          } else if (statusRoll < 0.87) {
            invoiceStatus = 'impayee';
          } else if (statusRoll < 0.93) {
            invoiceStatus = 'partiellement_payee';
          } else {
            invoiceStatus = 'annulee';
          }
        }
        const appointmentStatus = pickFrom(pastAppointmentStatuses, jitterSeed + 43) || 'Termine';
        const consultationResult = insertConsultation.run(
          patientId,
          startedAt,
          normalizedOfficeId,
          practitionerName,
          normalizedCreatedByUserId,
          encryptSensitiveField(consultationTitle),
          0,
          null,
          null,
          3 + Math.floor(seededUnit(jitterSeed + 47) * 7),
          Math.max(0, 1 + Math.floor(seededUnit(jitterSeed + 53) * 7)),
          pickFrom(consultationProfiles, jitterSeed + 59) || 'Adulte'
        );
        const consultationId = Number(consultationResult.lastInsertRowid);
        consultationCount += 1;

        const clinicalContent = getConsultationContent(template.title, jitterSeed + 200);
        replaceConsultationSections(consultationId, {
          motifMainHtml: `<p>${clinicalContent.motif}</p>`,
          testsHtml: clinicalContent.tests,
          schemaHtml: '',
          treatmentsHtml: clinicalContent.treatments,
          remarksHtml: clinicalContent.remarks
        });

        insertAppointment.run(
          patientId,
          startedAt,
          encryptSensitiveField(consultationTitle),
          appointmentStatus,
          calendarId,
          consultationId,
          normalizedOfficeId,
          normalizedCreatedByUserId
        );
        appointmentCount += 1;

        if (!shouldSkipInvoice) {
          const issuedAt = startedAt.slice(0, 10);
          const dueDelayDays = invoiceStatus === 'impayee' ? 21 : invoiceStatus === 'partiellement_payee' ? 10 : 7;
          const dueAt = new Date(new Date(startedAt).getTime() + (dueDelayDays * 24 * 60 * 60 * 1000)).toISOString().slice(0, 10);
          const invoiceNumber = `DEMO-${now.getFullYear()}-O${String(normalizedOfficeId).padStart(2, '0')}-${String(patientIndex + 1).padStart(2, '0')}${String(index + 1).padStart(2, '0')}`;
          const paymentMethod = invoiceStatus === 'impayee'
            ? (pickFrom(unpaidMethods, jitterSeed + 61) || 'cheque')
            : (pickFrom(paidMethods, jitterSeed + 67) || 'cb');

          const invoiceResult = insertInvoice.run(
            patientId,
            invoiceNumber,
            invoiceAmountCents,
            invoiceStatus,
            issuedAt,
            dueAt,
            encryptSensitiveField(
              isFreeConsultation
                ? `Facture demo ${consultationTitle} - seance gracieuse`
                : `Facture demo ${consultationTitle}`
            ),
            normalizedOfficeId,
            consultationId,
            paymentMethod
          );
          invoiceCount += 1;
          const invoiceId = Number(invoiceResult.lastInsertRowid);

          // Add invoice_payments record for paid/partially paid invoices
          if (invoiceAmountCents > 0 && (invoiceStatus === 'payee' || invoiceStatus === 'partiellement_payee')) {
            const paymentAmountCents = invoiceStatus === 'partiellement_payee'
              ? Math.round(invoiceAmountCents * (0.4 + seededUnit(jitterSeed + 99) * 0.4))
              : invoiceAmountCents;
            const chequeNumber = paymentMethod === 'cheque'
              ? `CHQ${String((patientIndex * 100) + index + 1).padStart(7, '0')}`
              : '';
            insertInvoicePaymentForDemo.run(
              invoiceId,
              issuedAt,
              paymentAmountCents,
              'EUR',
              paymentMethod,
              '',
              chequeNumber,
              '',
              '',
              null
            );
            // Collect cheque/especes for bank remittances
            if (paymentMethod === 'cheque') {
              pendingCheques.push({ invoiceId, amountCents: paymentAmountCents, issuedAt });
            } else if (paymentMethod === 'especes') {
              pendingEspeces.push({ invoiceId, amountCents: paymentAmountCents, issuedAt });
            }
          }
        }
      }

      const futureAppointmentCount = seededUnit(patientSeedBase + 79) < 0.45 ? 1 : 2;
      for (let futureIndex = 0; futureIndex < futureAppointmentCount; futureIndex += 1) {
        const futureSeed = patientSeedBase + 200 + (futureIndex * 19);
        const daysAhead = 3 + Math.floor(seededUnit(futureSeed + 3) * 110);
        const futureStartDate = new Date(now.getTime() + (daysAhead * 24 * 60 * 60 * 1000));
        // Skip weekends: move to next Monday
        skipWeekend(futureStartDate);
        // Pick from valid osteopath slots only
        const futureMinutes = OSTEO_SLOTS_ALL[Math.floor(seededUnit(futureSeed + 7) * OSTEO_SLOTS_ALL.length)];
        const futureHour = Math.floor(futureMinutes / 60);
        const futureMinute = futureMinutes % 60;
        futureStartDate.setHours(futureHour, futureMinute, 0, 0);

        const futureReasonBase = pickFrom(futureAppointmentReasons, futureSeed + 11) || 'Controle de suivi';
        const futureReason = `${futureReasonBase} - ${patient.firstName}`;
        const futureStatus = pickFrom(futureAppointmentStatuses, futureSeed + 13) || 'A confirmer';

        insertAppointment.run(
          patientId,
          futureStartDate.toISOString(),
          encryptSensitiveField(futureReason),
          futureStatus,
          calendarId,
          null,
          normalizedOfficeId,
          normalizedCreatedByUserId
        );
        appointmentCount += 1;
      }
    }

    // Create weekly bank remittances (remises de banques) from collected cheque/especes payments
    const groupByWeek = (payments) => {
      const groups = new Map();
      for (const p of payments) {
        const d = new Date(p.issuedAt);
        const dayOfWeek = d.getDay(); // 0=Sun, 1=Mon...
        const daysToMonday = (dayOfWeek + 6) % 7;
        const monday = new Date(d.getTime() - (daysToMonday * 24 * 60 * 60 * 1000));
        const key = monday.toISOString().slice(0, 10);
        if (!groups.has(key)) {
          groups.set(key, []);
        }
        groups.get(key).push(p);
      }
      return groups;
    };

    const trigram = practitionerName
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 3)
      .padEnd(3, 'X');

    const createDeposits = (payments, type) => {
      const groups = groupByWeek(payments);
      for (const [weekStart, items] of groups.entries()) {
        const totalAmountCents = items.reduce((sum, p) => sum + p.amountCents, 0);
        if (totalAmountCents <= 0) {
          continue;
        }
        const [yyyy, mm, dd] = weekStart.split('-');
        const depositCode = `${trigram}-${yyyy}${mm}${dd}`;
        const title = type === 'cheque' ? 'Remise de cheques' : 'Remise d\'especes';
        const occurredAt = `${weekStart}T10:00:00.000Z`;
        const depositResult = insertAccountingDepositForDemo.run(
          occurredAt,
          normalizedOfficeId,
          null,
          type,
          depositCode,
          '',
          '',
          title,
          totalAmountCents,
          'EUR',
          '',
          0,
          '',
          0,
          null
        );
        const depositId = Number(depositResult.lastInsertRowid);
        depositCount += 1;
        for (const item of items) {
          insertDepositItemForDemo.run(depositId, 'invoice', item.invoiceId, occurredAt);
        }
      }
    };

    createDeposits(pendingCheques, 'cheque');
    createDeposits(pendingEspeces, 'especes');

    for (const contact of directoryContacts) {
      insertDirectoryContact.run(
        normalizedOfficeId,
        contact.kind,
        contact.firstName,
        contact.lastName,
        contact.organization,
        contact.role,
        contact.email,
        contact.mobilePhone,
        contact.landlinePhone,
        contact.address1,
        contact.address2,
        contact.postalCode,
        contact.city,
        contact.country,
        contact.notes,
        normalizedCreatedByUserId,
        normalizedCreatedByUserId
      );
      directoryContactCount += 1;
    }
  });

  tx();

  return {
    patients: patientCount,
    consultations: consultationCount,
    appointments: appointmentCount,
    invoices: invoiceCount,
    deposits: depositCount,
    directoryContacts: directoryContactCount
  };
}

async function installDemoInstanceData() {
  const defaultServiceTypes = [
    { id: null, label: 'Consultation osteopathique', amountHt: 70, vatRate: 0 },
    { id: null, label: 'Consultation pediatrique', amountHt: 65, vatRate: 0 },
    { id: null, label: 'Suivi sportif', amountHt: 75, vatRate: 0 }
  ];
  const defaultPaymentMethods = [
    { id: null, label: 'Carte bleue (CB)', isActive: true },
    { id: null, label: 'Especes', isActive: true },
    { id: null, label: 'Cheque', isActive: true }
  ];
  const officeDefinitions = [
    {
      name: 'Cabinet Osteo Demo Nantes Centre',
      addressLine1: '24 rue de la Demo',
      postalCode: '44000',
      city: 'Nantes',
      phoneMobile: '06 00 00 00 01',
      email: 'nantes@demo.osteosoft',
      website: 'https://demo.osteosoft.local/nantes',
      displayOrder: 1,
      patientSetKey: 'nantes',
      practitionerName: 'Claire Martin'
    },
    {
      name: 'Cabinet Osteo Demo Rezé',
      addressLine1: '8 place du Marche',
      postalCode: '44400',
      city: 'Reze',
      phoneMobile: '06 00 00 00 02',
      email: 'reze@demo.osteosoft',
      website: 'https://demo.osteosoft.local/reze',
      displayOrder: 2,
      patientSetKey: 'reze',
      practitionerName: 'Antoine Rousseau'
    }
  ];
  const demoUsers = [
    {
      reuseBootstrapAdmin: true,
      username: 'admin',
      password: 'admin',
      role: 'admin',
      profileId: SUPER_ADMIN_PROFILE_ID,
      firstName: '',
      lastName: '',
      email: '',
      mobilePhone: '',
      colorHex: '#4d92d1'
    },
    {
      reuseBootstrapAdmin: false,
      assignedOfficeIndex: 0,
      username: 'claire.martin',
      password: 'demo-claire',
      role: 'practitioner',
      profileId: 'cabinet-member',
      firstName: 'Claire',
      lastName: 'Martin',
      email: 'claire.martin@demo.osteosoft',
      mobilePhone: '06 11 22 33 44',
      colorHex: '#4d92d1'
    },
    {
      reuseBootstrapAdmin: false,
      assignedOfficeIndex: 1,
      username: 'antoine.rousseau',
      password: 'demo-antoine',
      role: 'practitioner',
      profileId: 'cabinet-member',
      firstName: 'Antoine',
      lastName: 'Rousseau',
      email: 'antoine.rousseau@demo.osteosoft',
      mobilePhone: '06 55 66 77 88',
      colorHex: '#5d8f5a'
    }
  ];

  // Ne vide jamais une instance réelle : seulement une démo, ou une instance encore vierge (qui devient une démo).
  if (!isDemoInstance(db) && !isInstanceEmpty()) {
    throw new Error('Instance réelle : la démonstration ne peut pas y être installée.');
  }
  // Vérifié avant d'effacer quoi que ce soit : sans ce compte, la démo ne pourrait pas être recréée.
  if (!db.prepare("SELECT id FROM users WHERE lower(username) = 'admin' LIMIT 1").get()) {
    throw new Error('Compte bootstrap introuvable pour initialiser la demonstration');
  }
  resetDatabaseForDemoInstance();
  markDemoInstance(db);
  deleteUsersByUsernames(['assistant', 'secretariat', 'compta', 'claire.martin', 'antoine.rousseau']);

  const insert = db.prepare(`
    INSERT INTO offices (name, default_session_duration_minutes, country, devise, invoice_number_format, invoice_numbering_configuration,
                         invoice_show_insurance_fields, invoice_hide_vat_mention, address_line1, address_line2, postal_code, city, phone_mobile,
                         phone_landline, phone_fax, email, website, vat_number, logo_data, opening_hours_json,
                         consultation_profiles_json, display_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const openingHours = normalizeOfficeOpeningHours({
    monday: [{ start: '09:00', end: '18:00' }],
    tuesday: [{ start: '09:00', end: '18:00' }],
    wednesday: [{ start: '09:00', end: '18:00' }],
    thursday: [{ start: '09:00', end: '18:00' }],
    friday: [{ start: '09:00', end: '17:00' }],
    saturday: [{ start: '09:00', end: '12:00' }],
    sunday: []
  });
  const consultationProfiles = normalizeOfficeConsultationProfiles([
    { id: 'adult', name: 'Adulte', reasons: ['Lombalgie', 'Cervicalgie', 'Suivi postural'], displayOrder: 1 },
    { id: 'child', name: 'Enfant', reasons: ['Suivi croissance', 'Troubles du sommeil'], displayOrder: 2 },
    { id: 'sport', name: 'Sportif', reasons: ['Preparation competition', 'Recuperation'], displayOrder: 3 }
  ]);

  const createdOffices = officeDefinitions.map((office) => {
    const result = insert.run(
      office.name,
      60,
      'France',
      'EUR',
      'AAAA-XXXXXX',
      'Numérotation globale au cabinet',
      0,
      0,
      office.addressLine1,
      '',
      office.postalCode,
      office.city,
      office.phoneMobile,
      '',
      '',
      office.email,
      office.website,
      '',
      null,
      JSON.stringify(openingHours),
      JSON.stringify(consultationProfiles),
      office.displayOrder
    );

    const createdOfficeId = Number(result.lastInsertRowid);
    replaceOfficeBusinessSettings(createdOfficeId, defaultServiceTypes, defaultPaymentMethods);
    createLocalCalendarFromOffice(createdOfficeId, office.name);

    return { ...office, id: createdOfficeId };
  });

  const officeIds = createdOffices.map((office) => office.id);
  const bootstrapAdminUser = db.prepare("SELECT id FROM users WHERE lower(username) = 'admin' LIMIT 1").get();
  if (!bootstrapAdminUser) {
    throw new Error('Compte bootstrap introuvable pour initialiser la demonstration');
  }

  const createdUsers = [];
  for (const demoUser of demoUsers) {
    const passwordHash = await argon2.hash(demoUser.password, {
      type: argon2.argon2id,
      memoryCost: 2 ** 16,
      timeCost: 3,
      parallelism: 1
    });

    if (demoUser.reuseBootstrapAdmin) {
      db.prepare(
        `UPDATE users
         SET username = ?,
             password_hash = ?,
             role = ?,
             is_active = 1,
             profile_id = ?,
             office_id = ?,
             last_name = ?,
             first_name = ?,
             email = ?,
             mobile_phone = ?,
             country = ?,
             color_hex = ?
         WHERE id = ?`
      ).run(
        demoUser.username,
        passwordHash,
        demoUser.role,
        demoUser.profileId,
        officeIds[0] ?? null,
        demoUser.lastName,
        demoUser.firstName,
        demoUser.email,
        demoUser.mobilePhone,
        '',
        demoUser.colorHex,
        bootstrapAdminUser.id
      );

      createdUsers.push({ id: Number(bootstrapAdminUser.id), ...demoUser });
      continue;
    }

    const result = db.prepare(
      `INSERT INTO users (
        username, password_hash, role, is_active, profile_id, office_id,
        last_name, first_name, email, mobile_phone, country, color_hex
      ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      demoUser.username,
      passwordHash,
      demoUser.role,
      demoUser.profileId,
      officeIds[demoUser.assignedOfficeIndex] ?? officeIds[0] ?? null,
      demoUser.lastName,
      demoUser.firstName,
      demoUser.email,
      demoUser.mobilePhone,
      'France',
      demoUser.colorHex
    );

    createdUsers.push({ id: Number(result.lastInsertRowid), ...demoUser });
  }

  for (const [index, user] of createdUsers.entries()) {
    if (user.username === 'admin') {
      syncUserOffices(user.id, officeIds);
      continue;
    }

    const scopedOfficeId = officeIds[index - 1] ?? officeIds[0] ?? null;
    syncUserOffices(user.id, scopedOfficeId ? [scopedOfficeId] : []);
  }

  replaceOfficeUserDelegations(createdOffices[0]?.id ?? null, createdUsers[1] ? [
    { userId: createdUsers[1].id, profileId: SUPER_ADMIN_PROFILE_ID }
  ] : []);
  replaceOfficeUserDelegations(createdOffices[1]?.id ?? null, createdUsers[2] ? [
    { userId: createdUsers[2].id, profileId: SUPER_ADMIN_PROFILE_ID }
  ] : []);

  const seeded = createdOffices.reduce(
    (totals, office, index) => {
      const user = createdUsers[index + 1] ?? createdUsers[0] ?? null;
      const officeSeed = seedDemoInstanceDataForOffice(office.id, {
        practitionerName: office.practitionerName,
        patientSetKey: office.patientSetKey,
        officeLabel: office.name,
        createdByUserId: user?.id ?? null
      });

      patientRelations.linkTextEntries();
      totals.patients += officeSeed.patients;
      totals.consultations += officeSeed.consultations;
      totals.appointments += officeSeed.appointments;
      totals.invoices += officeSeed.invoices;
      totals.directoryContacts += officeSeed.directoryContacts;
      return totals;
    },
    { patients: 0, consultations: 0, appointments: 0, invoices: 0, directoryContacts: 0 }
  );

  return {
    officeId: createdOffices[0]?.id ?? null,
    officeIds,
    demoUsers: createdUsers.map(({ id, username, password, firstName, lastName }) => ({
      id,
      username,
      password,
      firstName,
      lastName
    })),
    seeded
  };
}

function ensureDefaultLocalCalendars() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM local_calendars').get();
  if (Number(count?.count ?? 0) > 0) {
    return;
  }

  const offices = db.prepare('SELECT id, name FROM offices ORDER BY display_order ASC, id ASC').all();
  if (offices.length > 0) {
    offices.forEach((office, index) => {
      db.prepare(
        `INSERT INTO local_calendars (name, description, color_hex, is_visible_to_all, visible_user_ids, office_id, display_order)
         VALUES (?, ?, ?, 1, '[]', ?, ?)`
      ).run(
        String(office.name ?? '').trim(),
        `Agenda du cabinet ${String(office.name ?? '').trim()}`,
        getCalendarColorByIndex(index),
        Number(office.id),
        index + 1
      );
    });
    return;
  }

  // A local calendar must belong to an office. If no office exists yet,
  // calendars will be created when the first office is created.
}

// Sauvegarde et restauration (server/lib/backup.mjs) : constantes de format,
// limites de volume et fonctions pures importées ci-dessus ; opérations liées
// à la base instanciées via createBackupService. restoreCipherField et
// normalizeColorHex sont injectés (définis plus haut, utilisés aussi ailleurs).
const {
  buildDataBackupSnapshot,
  normalizeBackupEnvelope,
  restoreDataBackupSnapshot
} = createBackupService(db, { restoreCipherField, normalizeColorHex, appVersion: APP_VERSION });

/**
 * L'assistant de premier démarrage ne s'ouvre que sur une base réellement vide : aucun cabinet,
 * aucune donnée de patient (isInstanceEmpty), et aucun compte, sauf le compte « admin » d'amorçage
 * créé au démarrage, rattaché à aucun cabinet. Une base pleine qui a perdu ses cabinets ne le
 * rouvre jamais : il redonnerait un mot de passe au compte admin.
 */
function isDatabaseBlankForSetup() {
  if (!isInstanceEmpty()) return false;
  /** @type {any[]} */
  const users = db.prepare('SELECT id, username, office_id FROM users LIMIT 2').all();
  if (users.length === 0) return true;
  if (users.length > 1) return false;
  const [user] = users;
  const links = Number(db.prepare('SELECT COUNT(*) AS n FROM user_offices WHERE user_id = ?').get(user.id)?.n ?? 0);
  return String(user.username).toLowerCase() === 'admin' && !user.office_id && links === 0;
}

/**
 * Juste avant que l'assistant ne fixe le mot de passe du compte admin d'amorçage : ce compte doit
 * avoir encore son mot de passe d'origine. Sinon quelqu'un l'a déjà pris en main, et l'assistant ne
 * lui redonne pas de mot de passe.
 * @returns {Promise<boolean>}
 */
async function isBootstrapAdminUntouched() {
  /** @type {any} */
  const admin = db.prepare("SELECT password_hash FROM users WHERE lower(username) = 'admin'").get();
  if (!admin) return true;
  try {
    return await argon2.verify(admin.password_hash, 'admin');
  } catch {
    return false;
  }
}

const SETUP_ADMIN_TAKEN_MESSAGE = 'Le compte admin de cette installation est déjà utilisé : l\'assistant ne peut pas changer son mot de passe. '
  + 'Connectez-vous avec ce compte.';

function getSetupStatusSnapshot() {
  const offices = Number(db.prepare('SELECT COUNT(*) AS count FROM offices').get()?.count ?? 0);
  const requiresSetup = offices === 0 && isDatabaseBlankForSetup();

  return {
    requiresSetup,
    demoInstance: isDemoInstance(db),
    stats: { offices }
  };
}



function ensureColumn(tableName, columnName, definition) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  const hasColumn = columns.some((column) => column.name === columnName);

  if (!hasColumn) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${definition}`);
  }
}

function tableExists(tableName) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row?.name);
}

function migrateUserPreferenceTable() {
  const legacyTable = 'user_agenda_preferences';
  const targetTable = 'user_preference';
  const hasLegacyTable = tableExists(legacyTable);
  const hasTargetTable = tableExists(targetTable);

  if (!hasLegacyTable) {
    return;
  }

  if (!hasTargetTable) {
    db.exec(`ALTER TABLE ${legacyTable} RENAME TO ${targetTable}`);
    return;
  }

  const legacyColumns = new Set(
    db.prepare(`PRAGMA table_info(${legacyTable})`).all().map((column) => column.name)
  );

  const columnExpr = (columnName, fallbackExpr) =>
    legacyColumns.has(columnName) ? columnName : fallbackExpr;

  db.prepare(
    `INSERT OR IGNORE INTO user_preference (
      user_id,
      slot_duration_minutes,
      display_height,
      theme_mode,
      pdf_display_mode,
      consultation_order,
      group_consultations_by_year_from,
      patient_auto_save_frequency,
      show_weekend,
      show_patient_sex,
      show_patient_mobile_phone,
      show_patient_landline_phone,
      show_appointment_comment,
      patient_remarks_display,
      appointment_color_mode
    )
    SELECT
      ${columnExpr('user_id', 'NULL')},
      ${columnExpr('slot_duration_minutes', '15')},
      ${columnExpr('display_height', '14')},
      ${columnExpr('theme_mode', "'system'")},
      ${columnExpr('pdf_display_mode', "'browser'")},
      ${columnExpr('consultation_order', "'Antichronologique'")},
      ${columnExpr('group_consultations_by_year_from', '10')},
      ${columnExpr('patient_auto_save_frequency', "'Toutes les 2 minutes'")},
      ${columnExpr('show_weekend', '0')},
      ${columnExpr('show_patient_sex', '1')},
      ${columnExpr('show_patient_mobile_phone', '1')},
      ${columnExpr('show_patient_landline_phone', '0')},
      ${columnExpr('show_appointment_comment', '1')},
      ${columnExpr('patient_remarks_display', "'hidden'")},
      ${columnExpr('appointment_color_mode', "'calendar'")}
    FROM user_agenda_preferences`
  ).run();

  db.exec(`DROP TABLE ${legacyTable}`);
}

function migrateUsersOfficeForeignKey() {
  const columns = db.prepare('PRAGMA table_info(users)').all();
  const hasOfficeId = columns.some((column) => column.name === 'office_id');
  const hasCabinetName = columns.some((column) => column.name === 'cabinet_name');
  const hasCreatedAt = columns.some((column) => column.name === 'created_at');

  if (!hasOfficeId && !hasCabinetName) {
    return;
  }

  const foreignKeys = db.prepare('PRAGMA foreign_key_list(users)').all();
  const hasOfficeForeignKey = foreignKeys.some((fk) => fk.from === 'office_id' && fk.table === 'offices');

  if (hasOfficeId && hasOfficeForeignKey && !hasCabinetName) {
    return;
  }

  const officeIdExpressions = [];
  if (hasOfficeId) {
    officeIdExpressions.push('u.office_id');
  }
  if (hasCabinetName) {
    officeIdExpressions.push(`(
      SELECT o.id
      FROM offices o
      WHERE lower(trim(o.name)) = lower(trim(coalesce(u.cabinet_name, '')))
      LIMIT 1
    )`);
  }

  const officeIdExpr = officeIdExpressions.length > 0 ? `coalesce(${officeIdExpressions.join(', ')})` : 'NULL';
  const createdAtExpr = hasCreatedAt ? 'u.created_at' : 'CURRENT_TIMESTAMP';

  const migration = db.transaction(() => {
    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'practitioner',
        is_active INTEGER NOT NULL DEFAULT 1,
        profile_id TEXT NOT NULL DEFAULT 'super-admin',
        office_id INTEGER,
        last_name TEXT NOT NULL DEFAULT '',
        first_name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        mobile_phone TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT 'France',
        siret TEXT NOT NULL DEFAULT '',
        adeli_code TEXT NOT NULL DEFAULT '',
        rpps_code TEXT NOT NULL DEFAULT '',
        ape_naf_code TEXT NOT NULL DEFAULT '',
        name_suffix_text TEXT NOT NULL DEFAULT '',
        letter_header TEXT NOT NULL DEFAULT '',
        letter_footer TEXT NOT NULL DEFAULT '',
        signature_text TEXT NOT NULL DEFAULT '',
        color_hex TEXT NOT NULL DEFAULT '#4d92d1',
        bank_name_cipher TEXT NOT NULL DEFAULT '',
        iban_cipher TEXT NOT NULL DEFAULT '',
        retrocession_percent REAL NOT NULL DEFAULT 0,
        retrocession_recipient TEXT NOT NULL DEFAULT '',
        default_agenda_view TEXT NOT NULL DEFAULT 'Semaine',
        visible_calendars TEXT NOT NULL DEFAULT 'Tous les calendriers',
        default_service TEXT NOT NULL DEFAULT 'Aucune prestation',
        invoice_mentions TEXT NOT NULL DEFAULT '',
        must_change_password INTEGER NOT NULL DEFAULT 0,
        include_free_consultations INTEGER NOT NULL DEFAULT 1,
        show_consultation_hour INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL
      )
    `);

    db.exec(`
      INSERT INTO users_new (
        id, username, password_hash, role, is_active, profile_id, office_id,
        last_name, first_name, email, mobile_phone, country,
        siret, adeli_code, rpps_code, ape_naf_code, name_suffix_text,
        letter_header, letter_footer, signature_text, color_hex,
        bank_name_cipher, iban_cipher, retrocession_percent, retrocession_recipient,
        default_agenda_view, visible_calendars, default_service, invoice_mentions,
        must_change_password, include_free_consultations, show_consultation_hour,
        created_at
      )
      SELECT
        u.id,
        u.username,
        u.password_hash,
        coalesce(u.role, 'practitioner'),
        coalesce(u.is_active, 1),
        coalesce(nullif(trim(u.profile_id), ''), 'super-admin'),
        ${officeIdExpr},
        coalesce(u.last_name, ''),
        coalesce(u.first_name, ''),
        coalesce(u.email, ''),
        coalesce(u.mobile_phone, ''),
        coalesce(nullif(trim(u.country), ''), 'France'),
        coalesce(u.siret, ''),
        coalesce(u.adeli_code, ''),
        coalesce(u.rpps_code, ''),
        coalesce(u.ape_naf_code, ''),
        coalesce(u.name_suffix_text, ''),
        coalesce(u.letter_header, ''),
        coalesce(u.letter_footer, ''),
        coalesce(u.signature_text, ''),
        coalesce(nullif(trim(u.color_hex), ''), '#4d92d1'),
        '', /* bank_name_cipher */
        '', /* iban_cipher */
        coalesce(u.retrocession_percent, 0),
        coalesce(u.retrocession_recipient, ''),
        coalesce(nullif(trim(u.default_agenda_view), ''), 'Semaine'),
        coalesce(nullif(trim(u.visible_calendars), ''), 'Tous les calendriers'),
        coalesce(nullif(trim(u.default_service), ''), 'Aucune prestation'),
        coalesce(u.invoice_mentions, ''),
        coalesce(u.must_change_password, 0),
        1,
        1,
        ${createdAtExpr}
      FROM users u
    `);

    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_new RENAME TO users');
  });

  db.pragma('foreign_keys = OFF');
  try {
    migration();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

// Le numéro de facture est unique par cabinet, pas sur toute l'installation : chaque cabinet
// numérote de son côté (invoice_number_sequences), deux cabinets ont donc tous deux une 2026-000001.
function migrateInvoiceNumberUniquePerOffice() {
  const createSql = String(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invoices'").get()?.sql ?? '');
  const globalUnique = /invoice_number\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i;
  if (globalUnique.test(createSql)) {
    const columns = db.prepare('PRAGMA table_info(invoices)').all().map((/** @type {any} */ c) => `"${c.name}"`).join(', ');
    const migration = db.transaction(() => {
      // Ce déclencheur cite la table invoices : il bloquerait le renommage, il est reposé juste après.
      db.exec('DROP TRIGGER IF EXISTS demo_marker_only_on_empty_instance');
      db.exec(createSql.replace(globalUnique, 'invoice_number TEXT NOT NULL').replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?invoices"?/i, 'CREATE TABLE invoices_new'));
      db.exec(`INSERT INTO invoices_new (${columns}) SELECT ${columns} FROM invoices`);
      db.exec('DROP TABLE invoices');
      db.exec('ALTER TABLE invoices_new RENAME TO invoices');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_invoices_patient_status ON invoices(patient_id, status);
        CREATE INDEX IF NOT EXISTS idx_invoices_status_due_at ON invoices(status, due_at);
        CREATE INDEX IF NOT EXISTS idx_invoices_office_id ON invoices(office_id);
        CREATE INDEX IF NOT EXISTS idx_invoices_consultation_id ON invoices(consultation_id);
      `);
      installDemoMarkerGuards(db);
    });
    db.pragma('foreign_keys = OFF');
    try {
      migration();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_office_number ON invoices(ifnull(office_id, 0), invoice_number)');
}

function ensureUserOfficeLinks() {
  const users = db.prepare('SELECT id, office_id FROM users').all();

  for (const user of users) {
    const userId = Number(user.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      continue;
    }

    const linkedCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM user_offices WHERE user_id = ?').get(userId)?.count ?? 0
    );

    if (linkedCount > 0) {
      continue;
    }

    const officeId = Number(user.office_id);
    if (Number.isInteger(officeId) && officeId > 0) {
      db.prepare('INSERT OR IGNORE INTO user_offices (user_id, office_id) VALUES (?, ?)').run(userId, officeId);
    }
  }
}

async function ensureSeedData() {
  migrateUserPreferenceTable();

  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_ref TEXT NOT NULL UNIQUE,
      patient_id INTEGER NOT NULL,
      consultation_id INTEGER,
      office_id INTEGER,
      created_by INTEGER,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      title_cipher TEXT,
      comment_cipher TEXT,
      content_cipher TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY(consultation_id) REFERENCES consultations(id) ON DELETE SET NULL,
      FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL,
      FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  ensureColumn('users', 'profile_id', "profile_id TEXT NOT NULL DEFAULT 'super-admin'");
  ensureColumn('users', 'is_active', 'is_active INTEGER NOT NULL DEFAULT 1');
  ensureColumn('users', 'office_id', 'office_id INTEGER');
  ensureColumn('users', 'last_name', "last_name TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'first_name', "first_name TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'email', "email TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'mobile_phone', "mobile_phone TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'country', "country TEXT NOT NULL DEFAULT 'France'");
  ensureColumn('users', 'siret', "siret TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'adeli_code', "adeli_code TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'rpps_code', "rpps_code TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'ape_naf_code', "ape_naf_code TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'name_suffix_text', "name_suffix_text TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'letter_header', "letter_header TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'letter_footer', "letter_footer TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'signature_text', "signature_text TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'color_hex', "color_hex TEXT NOT NULL DEFAULT '#4d92d1'");
  ensureColumn('users', 'bank_name_cipher', "bank_name_cipher TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'iban_cipher', "iban_cipher TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'retrocession_percent', 'retrocession_percent REAL NOT NULL DEFAULT 0');
  ensureColumn('users', 'retrocession_recipient', "retrocession_recipient TEXT NOT NULL DEFAULT ''");
  // Bénéficiaire relié à son compte ; le nom seul reste pour les reprises WebOsteo et les confrères sans compte.
  ensureColumn('users', 'retrocession_user_id', 'retrocession_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
  ensureColumn('accounting_operation_meta', 'retrocession_user_id', 'retrocession_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
  // Opération retrouvée sur le relevé de compte par le praticien.
  ensureColumn('accounting_operation_meta', 'pointed_at', 'pointed_at TEXT');
  ensureColumn('users', 'default_agenda_view', "default_agenda_view TEXT NOT NULL DEFAULT 'Semaine'");
  ensureColumn('users', 'visible_calendars', "visible_calendars TEXT NOT NULL DEFAULT 'Tous les calendriers'");
  ensureColumn('users', 'default_service', "default_service TEXT NOT NULL DEFAULT 'Aucune prestation'");
  ensureColumn('users', 'invoice_mentions', "invoice_mentions TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'include_free_consultations', 'include_free_consultations INTEGER NOT NULL DEFAULT 1');
  ensureColumn('users', 'show_consultation_hour', 'show_consultation_hour INTEGER NOT NULL DEFAULT 1');
  ensureColumn('users', 'failed_login_attempts', 'failed_login_attempts INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'locked_until', 'locked_until TEXT');
  ensureColumn('appointments', 'local_calendar_id', 'local_calendar_id INTEGER');
  ensureColumn('appointments', 'office_id', 'office_id INTEGER');
  ensureColumn('appointments', 'consultation_id', 'consultation_id INTEGER');
  ensureColumn('appointments', 'practitioner', "practitioner TEXT NOT NULL DEFAULT ''");
  ensureColumn('appointments', 'user_id', 'user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
  ensureColumn('appointments', 'is_private', 'is_private INTEGER NOT NULL DEFAULT 0');
  ensureColumn('appointments', 'private_label_cipher', "private_label_cipher TEXT NOT NULL DEFAULT ''");
  // Rendez-vous récurrents : ceux d'une même série portent le même identifiant (server/lib/appointment-series.mjs).
  ensureColumn('appointments', 'series_id', 'series_id TEXT');
  // Précision de présence (server/lib/attendance.mjs) : facultative, une version précédente l'ignore.
  ensureColumn('appointments', 'attendance_detail', 'attendance_detail TEXT');
  ensureColumn('local_calendars', 'description', "description TEXT NOT NULL DEFAULT ''");
  ensureColumn('local_calendars', 'color_hex', "color_hex TEXT NOT NULL DEFAULT '#4d92d1'");
  ensureColumn('local_calendars', 'is_visible_to_all', 'is_visible_to_all INTEGER NOT NULL DEFAULT 1');
  ensureColumn('local_calendars', 'visible_user_ids', "visible_user_ids TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('local_calendars', 'office_id', 'office_id INTEGER');
  ensureColumn('local_calendars', 'display_order', 'display_order INTEGER NOT NULL DEFAULT 0');
  ensureColumn('local_calendars', 'updated_at', 'updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP');
  ensureColumn('offices', 'default_session_duration_minutes', 'default_session_duration_minutes INTEGER NOT NULL DEFAULT 60');
  ensureColumn('offices', 'country', "country TEXT NOT NULL DEFAULT 'France'");
  ensureColumn('offices', 'devise', "devise TEXT NOT NULL DEFAULT 'EUR'");
  ensureColumn('offices', 'invoice_number_format', "invoice_number_format TEXT NOT NULL DEFAULT 'AAAA-XXXXXX'");
  ensureColumn('offices', 'invoice_numbering_configuration', "invoice_numbering_configuration TEXT NOT NULL DEFAULT 'Numérotation globale au cabinet'");
  ensureColumn('offices', 'invoice_show_insurance_fields', 'invoice_show_insurance_fields INTEGER NOT NULL DEFAULT 0');
  ensureColumn('offices', 'invoice_hide_vat_mention', 'invoice_hide_vat_mention INTEGER NOT NULL DEFAULT 0');
  ensureColumn('offices', 'invoice_color', "invoice_color TEXT NOT NULL DEFAULT ''");
  ensureColumn('offices', 'opening_hours_json', `opening_hours_json TEXT NOT NULL DEFAULT '{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}'`);
  ensureColumn('offices', 'consultation_profiles_json', "consultation_profiles_json TEXT NOT NULL DEFAULT '[]'");
  // Consultation gratuite ou non facturable : elle ne compte pas parmi les paiements en attente.
  ensureColumn('consultations', 'not_billable', 'not_billable INTEGER NOT NULL DEFAULT 0');
  // Envoi d'où vient la séance (voir creationKey) : un second envoi la complète au lieu d'en créer une autre.
  ensureColumn('consultations', 'creation_key', 'creation_key TEXT');
  ensureColumn('offices', 'payment_reminder_letter_title', "payment_reminder_letter_title TEXT NOT NULL DEFAULT ''");
  ensureColumn('offices', 'payment_reminder_letter_content', "payment_reminder_letter_content TEXT NOT NULL DEFAULT ''");
  ensureColumn('offices', 'patient_letters_json', "patient_letters_json TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('offices', 'siret', "siret TEXT NOT NULL DEFAULT ''");
  ensureColumn('offices', 'adeli_code', "adeli_code TEXT NOT NULL DEFAULT ''");
  ensureColumn('offices', 'rpps_code', "rpps_code TEXT NOT NULL DEFAULT ''");
  ensureColumn('offices', 'ape_naf_code', "ape_naf_code TEXT NOT NULL DEFAULT ''");
  ensureColumn('consultations', 'office_id', 'office_id INTEGER');
  ensureColumn('consultations', 'user_id', 'user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
  ensureColumn('patients', 'office_id', 'office_id INTEGER');
  ensureColumn('patients', 'marital_status', "marital_status TEXT NOT NULL DEFAULT 'Non renseigne'");
  ensureColumn('patients', 'children_count', 'children_count INTEGER NOT NULL DEFAULT 0');
  ensureColumn('service_types', 'office_id', 'office_id INTEGER');
  ensureColumn('payment_methods', 'office_id', 'office_id INTEGER');
  ensureColumn('invoice_payments', 'bank_name_cipher', "bank_name_cipher TEXT NOT NULL DEFAULT ''");
  ensureColumn('invoice_payments', 'cheque_number', "cheque_number TEXT NOT NULL DEFAULT ''");
  ensureColumn('accounting_deposits', 'bank_name_cipher', "bank_name_cipher TEXT NOT NULL DEFAULT ''");
  // Bordereau d'origine (PDF en base64, chiffré) d'une remise reprise d'un autre logiciel.
  ensureColumn('accounting_deposits', 'source_document_cipher', "source_document_cipher TEXT NOT NULL DEFAULT ''");
  ensureColumn('patient_payment_credits', 'bank_name_cipher', "bank_name_cipher TEXT NOT NULL DEFAULT ''");
  ensureColumn('user_preference', 'slot_duration_minutes', 'slot_duration_minutes INTEGER NOT NULL DEFAULT 15');
  ensureColumn('user_preference', 'display_height', 'display_height INTEGER NOT NULL DEFAULT 14');
  ensureColumn('user_preference', 'home_layout_json', 'home_layout_json TEXT');
  ensureColumn('user_preference', 'theme_mode', "theme_mode TEXT NOT NULL DEFAULT 'system'");

  // These indexes depend on columns (user_id, series_id) added by ensureColumn above, so they must run after migrations.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_appointments_user_id ON appointments(user_id);
    CREATE INDEX IF NOT EXISTS idx_appointments_series_id ON appointments(series_id) WHERE series_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_consultations_user_id ON consultations(user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_consultations_creation_key ON consultations(patient_id, creation_key) WHERE creation_key IS NOT NULL;
  `);

  const fallbackOffice = db.prepare('SELECT id FROM offices ORDER BY display_order ASC, id ASC LIMIT 1').get();
  const defaultOfficeCountry = getConfigValue('settings_general_country', 'France');
  const defaultOfficeDevise = normalizeOfficeDevise(getConfigValue('settings_general_devise', 'EUR'));
  const defaultOfficeInvoiceNumberFormat = normalizeOfficeInvoiceNumberFormat(
    getConfigValue('settings_invoice_number_format', 'AAAA-XXXXXX')
  );
  const defaultOfficeInvoiceNumberingConfiguration = normalizeOfficeInvoiceNumberingConfiguration(
    getConfigValue('settings_invoice_numbering_configuration', 'Numérotation globale au cabinet')
  );
  const defaultOfficeInvoiceShowInsuranceFields = getConfigBoolean('settings_invoice_show_insurance_fields', false) ? 1 : 0;
  const defaultOfficeInvoiceHideVatMention = getConfigBoolean('settings_invoice_hide_vat_mention', false) ? 1 : 0;
  db.prepare(
    `UPDATE offices
     SET country = CASE WHEN country IS NULL OR trim(country) = '' THEN ? ELSE country END,
         devise = CASE WHEN devise IN ('EUR', 'USD', 'CHF', 'GBP', 'CAD') THEN devise ELSE ? END,
         invoice_number_format = CASE WHEN trim(coalesce(invoice_number_format, '')) = '' THEN ? ELSE invoice_number_format END,
         invoice_numbering_configuration = CASE WHEN trim(coalesce(invoice_numbering_configuration, '')) = '' THEN ? ELSE invoice_numbering_configuration END,
         invoice_show_insurance_fields = CASE WHEN invoice_show_insurance_fields IN (0, 1) THEN invoice_show_insurance_fields ELSE ? END,
         invoice_hide_vat_mention = CASE WHEN invoice_hide_vat_mention IN (0, 1) THEN invoice_hide_vat_mention ELSE ? END`
  ).run(
    defaultOfficeCountry,
    defaultOfficeDevise,
    defaultOfficeInvoiceNumberFormat,
    defaultOfficeInvoiceNumberingConfiguration,
    defaultOfficeInvoiceShowInsuranceFields,
    defaultOfficeInvoiceHideVatMention
  );

  if (fallbackOffice?.id) {
    db.prepare('UPDATE local_calendars SET office_id = ? WHERE office_id IS NULL').run(Number(fallbackOffice.id));
    db.prepare('UPDATE service_types SET office_id = ? WHERE office_id IS NULL').run(Number(fallbackOffice.id));
    db.prepare('UPDATE payment_methods SET office_id = ? WHERE office_id IS NULL').run(Number(fallbackOffice.id));
  }

  ensureColumn('user_preference', 'pdf_display_mode', "pdf_display_mode TEXT NOT NULL DEFAULT 'browser'");
  ensureColumn('user_preference', 'consultation_order', "consultation_order TEXT NOT NULL DEFAULT 'Antichronologique'");
  ensureColumn('user_preference', 'group_consultations_by_year_from', 'group_consultations_by_year_from INTEGER NOT NULL DEFAULT 10');
  ensureColumn('user_preference', 'patient_auto_save_frequency', "patient_auto_save_frequency TEXT NOT NULL DEFAULT 'Toutes les 2 minutes'");

  const defaultConsultationOrder = getConfigValue('settings_consultation_order', 'Antichronologique');
  const defaultGroupConsultationsByYearFrom = getConfigInteger('settings_group_consultations_by_year_from', 10);
  const defaultPatientAutoSaveFrequency = getConfigValue('settings_patient_auto_save_frequency', 'Toutes les 2 minutes');

  db.prepare(`
    INSERT OR IGNORE INTO user_preference (
      user_id,
      slot_duration_minutes,
      display_height,
      theme_mode,
      pdf_display_mode,
      consultation_order,
      group_consultations_by_year_from,
      patient_auto_save_frequency,
      show_weekend,
      show_patient_sex,
      show_patient_mobile_phone,
      show_patient_landline_phone,
      show_appointment_comment,
      patient_remarks_display,
      appointment_color_mode
    )
    SELECT id,
           15,
           14,
          'system',
          'browser',
          ?,
          ?,
          ?,
           CASE WHEN role = 'admin' THEN 1 ELSE 0 END,
           1,
           1,
           0,
           1,
           'hidden',
           'calendar'
    FROM users
  `).run(defaultConsultationOrder, defaultGroupConsultationsByYearFrom, defaultPatientAutoSaveFrequency);

  db.prepare(`
    UPDATE user_preference
    SET
      slot_duration_minutes = CASE
        WHEN slot_duration_minutes BETWEEN 5 AND 50 THEN slot_duration_minutes
        ELSE 15
      END,
      display_height = CASE
        WHEN display_height BETWEEN 14 AND 35 THEN display_height
        ELSE 14
      END,
      pdf_display_mode = CASE
        WHEN pdf_display_mode IN ('browser', 'download') THEN pdf_display_mode
        ELSE 'browser'
      END,
      theme_mode = CASE
        WHEN theme_mode IN ('system', 'light', 'dark') THEN theme_mode
        ELSE 'system'
      END,
      consultation_order = CASE
        WHEN consultation_order IN ('Chronologique', 'Antichronologique') THEN consultation_order
        ELSE 'Antichronologique'
      END,
      group_consultations_by_year_from = CASE
        WHEN group_consultations_by_year_from BETWEEN 0 AND 200 THEN group_consultations_by_year_from
        ELSE 10
      END,
      patient_auto_save_frequency = CASE
        WHEN patient_auto_save_frequency IN ('Jamais', 'Toutes les 2 minutes', 'Toutes les 5 minutes', 'Toutes les 10 minutes') THEN patient_auto_save_frequency
        ELSE 'Toutes les 2 minutes'
      END,
      show_weekend = CASE WHEN show_weekend = 1 THEN 1 ELSE 0 END,
      show_patient_sex = CASE WHEN show_patient_sex = 1 THEN 1 ELSE 0 END,
      show_patient_mobile_phone = CASE WHEN show_patient_mobile_phone = 1 THEN 1 ELSE 0 END,
      show_patient_landline_phone = CASE WHEN show_patient_landline_phone = 1 THEN 1 ELSE 0 END,
      show_appointment_comment = CASE WHEN show_appointment_comment = 1 THEN 1 ELSE 0 END,
      patient_remarks_display = CASE
        WHEN patient_remarks_display IN ('hidden', 'edit', 'readonly') THEN patient_remarks_display
        ELSE 'hidden'
      END,
      appointment_color_mode = CASE
        WHEN appointment_color_mode IN ('calendar', 'user') THEN appointment_color_mode
        ELSE 'calendar'
      END
  `).run();
  migrateUsersOfficeForeignKey();
  migrateInvoiceNumberUniquePerOffice();
  ensureUserOfficeLinks();
  ensureColumn('patients', 'sex', "sex TEXT NOT NULL DEFAULT 'Non renseigne'");
  ensureColumn('patients', 'birth_date', 'birth_date TEXT');
  ensureColumn('patient_documents', 'document_type', "document_type TEXT NOT NULL DEFAULT 'document'");
  ensureDefaultLocalCalendars();

  const superAdminProfileId = SUPER_ADMIN_PROFILE_ID;
  const superAdminRightsJson = JSON.stringify(buildAccessRights(true));

  const existingSuperAdminProfile = db
    .prepare('SELECT id, rights_json FROM access_profiles WHERE id = ?')
    .get(superAdminProfileId);

  if (!existingSuperAdminProfile) {
    db.prepare(
      `INSERT INTO access_profiles (id, label, description, rights_json, immutable)
       VALUES (?, ?, ?, ?, 1)`
    ).run(
      superAdminProfileId,
      'Super Administrateur',
      'Profil système avec tous les droits activés par défaut.',
      superAdminRightsJson
    );
  } else {
    let parsedRights;
    try {
      parsedRights = JSON.parse(existingSuperAdminProfile.rights_json);
    } catch {
      parsedRights = {};
    }

    const normalizedRights = normalizeAccessRights(parsedRights, true);
    db.prepare(
      `UPDATE access_profiles
       SET label = ?,
           description = ?,
           rights_json = ?,
           immutable = 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(
      'Super Administrateur',
      'Profil système avec tous les droits activés par défaut.',
      JSON.stringify(normalizedRights),
      superAdminProfileId
    );
  }

  const defaultAccessProfiles = [
    {
      id: 'cabinet-member',
      label: 'Cabinet uniquement',
      description: 'Aucun droit applicatif global. Les acces sont definis par cabinet.',
      immutable: 0,
      rights: buildAccessRights(false)
    },
    {
      id: 'assistant',
      label: 'Assistant',
      description: 'Accueil patient, consultation simple et agenda.',
      immutable: 0,
      rights: buildAccessRightsForPermissions([
        'read-patient-record',
        'create-consultation',
        'read-consultation-detail',
        'read-patient-list',
        'search-patient-list',
        'read-agenda',
        'create-appointment',
        'edit-appointment'
      ])
    },
    {
      id: 'secretariat',
      label: 'Secrétariat',
      description: 'Gestion administrative des patients et du planning.',
      immutable: 0,
      rights: buildAccessRightsForPermissions([
        'read-patient-record',
        'create-patient-record',
        'read-patient-list',
        'search-patient-list',
        'export-patient-list',
        'read-agenda',
        'create-appointment',
        'edit-appointment',
        'delete-appointment',
        'read-directory',
        'create-directory-contact',
        'edit-directory-contact',
        'export-directory'
      ])
    },
    {
      id: 'comptabilite',
      label: 'Comptabilité',
      description: 'Suivi financier, facturation et exports comptables.',
      immutable: 0,
      rights: buildAccessRightsForPermissions([
        'read-billing-kpis',
        'create-invoice',
        'mark-payment',
        'export-billing',
        'invoice-consultation',
        'cancel-invoice',
        'read-patient-list',
        'search-patient-list'
      ])
    }
  ];

  // Les droits ne sont posés qu'à la création : ensuite, ils appartiennent à l'administrateur du cabinet.
  const upsertAccessProfile = db.prepare(
    `INSERT INTO access_profiles (id, label, description, rights_json, immutable, updated_at)
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(id)
     DO UPDATE SET label = excluded.label,
                   description = excluded.description,
                   immutable = excluded.immutable,
                   updated_at = CURRENT_TIMESTAMP`
  );

  for (const profile of defaultAccessProfiles) {
    upsertAccessProfile.run(
      profile.id,
      profile.label,
      profile.description,
      JSON.stringify(profile.rights),
      profile.immutable
    );
  }

  db.prepare(
    `UPDATE users
     SET profile_id = ?
     WHERE profile_id IS NULL OR trim(profile_id) = ''`
  ).run(superAdminProfileId);

  const defaultAntecedentTypes = [
    'Psychologie',
    'Traitement medical',
    'Hospitalisation',
    'Chirurgie',
    'Allergie',
    'Accident',
    'Pathologie chronique',
    'Antecedent familial'
  ];

  const upsertAntecedentType = db.prepare(
    'INSERT OR IGNORE INTO antecedent_types (label) VALUES (?)'
  );

  const seedAntecedentTypes = db.transaction((labels) => {
    for (const label of labels) {
      upsertAntecedentType.run(label);
    }
  });

  seedAntecedentTypes(defaultAntecedentTypes);

  const existingConfig = db.prepare('SELECT value FROM config WHERE key = ?').get('app_name');

  if (!existingConfig) {
    db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('app_name', 'OsteoSoft');
    db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('version', '0.0.2');
  }

  const defaultSettingConfig = [
    ['settings_pdf_display_mode', 'browser'],
    ['settings_backup_reminder_frequency', 'Tous les mois'],
    ['settings_consultation_order', 'Antichronologique'],
    ['settings_group_consultations_by_year_from', '10'],
    ['settings_patient_auto_save_frequency', 'Toutes les 2 minutes'],
    ['settings_include_free_consultations', '1'],
    ['settings_show_consultation_hour', '1']
  ];

  for (const [key, value] of defaultSettingConfig) {
    db.prepare('INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)').run(key, value);
  }

  const officesForBusinessSettings = db.prepare('SELECT id FROM offices ORDER BY display_order ASC, id ASC').all();
  const seedServiceType = db.prepare(
    `INSERT INTO service_types (office_id, label, amount_ht_cents, vat_rate, display_order)
     VALUES (?, ?, ?, ?, ?)`
  );
  const seedPaymentMethod = db.prepare(
    `INSERT INTO payment_methods (office_id, label, is_active, display_order)
     VALUES (?, ?, ?, ?)`
  );

  const defaultServiceTypes = [
    ['Consultation ostéopathique', 6000, 0, 1],
    ['Consultation pédiatrique', 5500, 0, 2],
    ['Consultation d\'urgence', 7500, 0, 3]
  ];

  const defaultPaymentMethods = [
    ['Carte bleu (CB)', 1, 1],
    ['Espèces', 1, 2],
    ['Chèque', 1, 3]
  ];

  for (const office of officesForBusinessSettings) {
    const officeId = Number(office.id);
    if (!Number.isInteger(officeId) || officeId <= 0) {
      continue;
    }

    const officeServiceTypeCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM service_types WHERE office_id = ?').get(officeId)?.count ?? 0
    );
    if (officeServiceTypeCount === 0) {
      for (const [label, amountHtCents, vatRate, displayOrder] of defaultServiceTypes) {
        seedServiceType.run(officeId, label, amountHtCents, vatRate, displayOrder);
      }
    }

    const officePaymentMethodCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM payment_methods WHERE office_id = ?').get(officeId)?.count ?? 0
    );
    if (officePaymentMethodCount === 0) {
      for (const [label, isActive, displayOrder] of defaultPaymentMethods) {
        seedPaymentMethod.run(officeId, label, isActive, displayOrder);
      }
    }

    // Always ensure default payment methods have proper system_keys and active status.
    // This is important for offices that were created before the system_key column was added.
    ensureDefaultOfficePaymentMethods(officeId);
  }

  const existingAdmin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');

  // Offre hébergée : jamais de compte admin/admin ; l'administrateur du cabinet est
  // créé, nommé, par server/scripts/provision-office.mjs.
  if (!existingAdmin && deployment !== 'hosted') {
    const passwordHash = await argon2.hash('admin', {
      type: argon2.argon2id,
      memoryCost: 2 ** 16,
      timeCost: 3,
      parallelism: 1
    });

    // Le compte admin reçoit le profil Super Administrateur à sa création, et seulement là : un compte
    // existant n'est jamais promu au démarrage (un compte renommé « admin » deviendrait super administrateur).
    db.prepare('INSERT INTO users (username, password_hash, role, profile_id, is_active) VALUES (?, ?, ?, ?, 1)').run(
      'admin',
      passwordHash,
      'admin',
      superAdminProfileId
    );
  }


  // Premier démarrage : aucune donnée métier avant le premier cabinet. « Aucun cabinet » ne suffit
  // jamais : une base qui contient des dossiers n'est pas vidée.
  if (isInstanceEmpty()) {
    clearBusinessDataForInitialSetup();
  }
}

const FR_DATE_FORMATTER = new Intl.DateTimeFormat('fr-FR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric'
});

function formatDateFr(value) {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return FR_DATE_FORMATTER.format(date);
}

function getAgeRangeFromBirthDate(birthDate) {
  if (!birthDate) {
    return 'Non renseigne';
  }

  const date = new Date(birthDate);
  if (Number.isNaN(date.getTime())) {
    return 'Non renseigne';
  }

  const now = new Date();
  let age = now.getFullYear() - date.getFullYear();
  const monthDiff = now.getMonth() - date.getMonth();

  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < date.getDate())) {
    age -= 1;
  }

  if (age < 18) {
    return '0-17';
  }
  if (age < 30) {
    return '18-29';
  }
  if (age < 45) {
    return '30-44';
  }
  if (age < 60) {
    return '45-59';
  }
  return '60+';
}

function getAgeFromBirthDate(birthDate) {
  if (!birthDate) {
    return null;
  }

  const date = new Date(birthDate);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const now = new Date();
  let age = now.getFullYear() - date.getFullYear();
  const monthDiff = now.getMonth() - date.getMonth();

  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < date.getDate())) {
    age -= 1;
  }

  return age >= 0 ? age : null;
}









function resolveUserIdFromPractitionerText(practitionerText) {
  const key = normalizePersonNameKey(practitionerText);
  if (!key) {
    return null;
  }

  const users = db.prepare('SELECT id, username, first_name, last_name FROM users WHERE is_active = 1').all();
  for (const user of users) {
    const firstName = normalizePersonNameKey(user.first_name);
    const lastName = normalizePersonNameKey(user.last_name);
    const username = normalizePersonNameKey(user.username);
    const candidates = [
      username,
      `${firstName} ${lastName}`.trim(),
      `${lastName} ${firstName}`.trim()
    ].filter(Boolean);
    if (candidates.includes(key)) {
      return Number(user.id);
    }
  }

  return null;
}

/**
 * Compte du praticien quand on modifie une consultation. Un praticien désactivé n'est plus trouvé par
 * son nom : tant que le nom ne change pas, la consultation (et sa facture) reste liée à son compte.
 */
function updatedPractitionerUserId(consultation, practitionerText) {
  const sameName = normalizePersonNameKey(consultation.practitioner) === normalizePersonNameKey(practitionerText);
  return resolveUserIdFromPractitionerText(practitionerText) ?? (sameName ? consultation.user_id : null);
}

/**
 * Refus à renvoyer si le changement de praticien touche une séance facturée : la facture est établie à
 * son nom, avec ses codes et sa signature. Une facture annulée ne bloque pas, et une séance sans
 * praticien (reprise de WebOsteo) peut être complétée.
 */
function invoicedPractitionerRefusal(consultation, practitionerText) {
  const current = String(consultation.practitioner ?? '').trim();
  if (!current || normalizePersonNameKey(current) === normalizePersonNameKey(practitionerText)) return null;
  const invoice = db.prepare("SELECT invoice_number FROM invoices WHERE consultation_id = ? AND status <> 'annulee' ORDER BY id DESC LIMIT 1").get(consultation.id);
  return invoice ? {
    message: `Cette séance est facturée au nom de ${current} (facture n° ${invoice.invoice_number}) : son praticien ne peut plus être changé. Pour le corriger, annulez d'abord la facture dans l'onglet Paiement de la séance.`,
    code: 'PRACTITIONER_INVOICED'
  } : null;
}

function formatRelatedPeople(names) {
  return parseRelatedPeople(names.join(', ')).join(', ');
}

function normalizeManualPreference(value) {
  const raw = String(value ?? '').trim();
  if (raw === 'Droitier' || raw === 'Gaucher') {
    return raw;
  }
  return 'Non renseigne';
}

const ALLOWED_DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);

async function validateDocumentMimeType(contentBase64) {
  const buffer = Buffer.from(contentBase64, 'base64');
  const detected = await fileTypeFromBuffer(buffer);
  const actualMime = detected?.mime ?? null;

  // Strict allowlist: reject both a detected-but-forbidden type AND an undetected
  // type. file-type returns null for text-based formats (HTML, SVG, XML, CSV…),
  // so accepting null would let a booby-trapped document through as octet-stream.
  if (actualMime === null || !ALLOWED_DOCUMENT_MIME_TYPES.has(actualMime)) {
    throw Object.assign(
      new Error(`Type de fichier non autorisé${actualMime ? `: ${actualMime}` : ' (format non reconnu)'}`),
      { statusCode: 415 }
    );
  }

  return actualMime;
}

async function normalizeConsultationDocumentsPayload(rawDocuments) {
  const input = Array.isArray(rawDocuments) ? rawDocuments : [];
  const seenRefs = new Set();
  const normalized = [];

  for (const item of input) {
    const fileName = String(item?.fileName ?? '').trim();
    const contentBase64 = String(item?.contentBase64 ?? '').trim();
    if (!fileName || !contentBase64) {
      continue;
    }

    const documentRef = String(item?.documentRef ?? '').trim() || `doc-${crypto.randomUUID()}`;
    if (seenRefs.has(documentRef)) {
      continue;
    }
    seenRefs.add(documentRef);

    const mimeType = await validateDocumentMimeType(contentBase64);

    const VALID_DOCUMENT_TYPES_INLINE = ['document', 'invoice', 'letter'];
    const rawDocType = String(item?.documentType ?? '').trim();
    const documentType = VALID_DOCUMENT_TYPES_INLINE.includes(rawDocType) ? rawDocType : 'document';

    normalized.push({
      documentRef,
      fileName,
      mimeType,
      sizeBytes: Math.max(0, Number(item?.sizeBytes) || 0),
      title: String(item?.title ?? '').trim(),
      comment: String(item?.comment ?? '').trim(),
      contentBase64,
      documentType
    });
  }

  return normalized;
}

async function storeConsultationDocuments(patientId, consultationId, officeId, createdByUserId, rawDocuments) {
  const documents = await normalizeConsultationDocumentsPayload(rawDocuments);
  return insertNormalizedDocuments(patientId, consultationId, officeId, createdByUserId, documents);
}

function insertNormalizedDocuments(patientId, consultationId, officeId, createdByUserId, documents) {
  if (!documents.length) {
    return [];
  }

  const insertDocument = db.prepare(
    `INSERT INTO patient_documents
      (document_ref, patient_id, consultation_id, office_id, created_by, file_name, mime_type, size_bytes, title_cipher, comment_cipher, content_cipher, document_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insertMany = db.transaction((items) => {
    for (const doc of items) {
      insertDocument.run(
        doc.documentRef,
        patientId,
        consultationId,
        officeId,
        createdByUserId,
        doc.fileName,
        doc.mimeType,
        doc.sizeBytes,
        doc.title ? encryptSensitiveField(doc.title) : null,
        doc.comment ? encryptSensitiveField(doc.comment) : null,
        encryptSensitiveField(doc.contentBase64),
        doc.documentType ?? 'document'
      );
    }
  });

  insertMany(documents);
  return documents.map((doc) => ({
    documentRef: doc.documentRef,
    fileName: doc.fileName,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes
  }));
}











function normalizeAuditValue(value) {
  return String(value ?? '').trim();
}

function normalizeBase64Payload(rawValue) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) {
    return '';
  }

  const marker = 'base64,';
  const markerIndex = raw.indexOf(marker);
  const payload = markerIndex >= 0 ? raw.slice(markerIndex + marker.length) : raw;
  return payload.replace(/\s+/g, '');
}

function getBase64DecodedByteLength(base64Payload) {
  if (!base64Payload) {
    return 0;
  }

  try {
    return Buffer.from(base64Payload, 'base64').length;
  } catch {
    return 0;
  }
}


// HTTP methods that are safe (idempotent, no side effects) — exempt from CSRF validation
const SAFE_HTTP_METHODS_CSRF = new Set(['GET', 'HEAD', 'OPTIONS']);

// Routes that remain accessible even when must_change_password is set
const ROUTES_ALLOWED_WITH_MUST_CHANGE_PASSWORD = new Set([
  '/api/auth/logout',
  '/api/auth/me',
  '/api/profile/me',
  '/api/profile/agenda-preferences',
]);

function authMiddleware(req, res, next) {
  const token = req.cookies[SESSION_COOKIE_NAME];

  if (!token) {
    writeAuthSecurityLog(req, 'unauthenticated_request_blocked', {
      reason: 'missing_session_cookie',
      statusCode: 401
    });
    return res.status(401).json({ message: 'Session absente' });
  }

  try {
    const payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    // Session révoquée (déconnexion, mot de passe changé, compte désactivé ou supprimé),
    // expirée, ou jeton d'avant les sessions révocables (sans sid) : reconnexion demandée.
    if (!sessions.isValid(payload.sid, payload.sub)) {
      writeAuthSecurityLog(req, 'unauthenticated_request_blocked', {
        reason: 'revoked_or_unknown_session',
        statusCode: 401
      });
      return res.status(401).json({ message: 'Session expirée' });
    }
    req.user = payload;

    // Enforce must_change_password: fast-path from JWT flag (mcp=true) or fallback DB
    // check for tokens issued before this flag was introduced. The DB check is only
    // performed when the JWT already signals mcp or when the flag is absent (legacy token).
    if (!ROUTES_ALLOWED_WITH_MUST_CHANGE_PASSWORD.has(req.path)) {
      const jwtMcp = payload.mcp;
      if (jwtMcp === true || jwtMcp === undefined) {
        // mcp=true  → JWT signals flag; confirm with DB in case it was cleared
        // mcp=undefined → legacy token without flag; DB check for backward compat
        const userFlags = db.prepare('SELECT must_change_password FROM users WHERE id = ?').get(payload.sub);
        if (userFlags?.must_change_password === 1) {
          return res.status(403).json({ message: 'Changement de mot de passe requis', mustChangePassword: true });
        }
      }
      // mcp === false → no restriction, skip DB check
    }

    // CSRF validation: reject state-mutating requests missing a valid double-submit token
    if (!SAFE_HTTP_METHODS_CSRF.has(req.method)) {
      const cookieCsrf = req.cookies[CSRF_COOKIE_NAME];
      const headerCsrf = req.headers['x-csrf-token'];
      if (!cookieCsrf || !headerCsrf || cookieCsrf !== headerCsrf) {
        writeAuthSecurityLog(req, 'csrf_token_mismatch', {
          reason: 'csrf_validation_failed',
          statusCode: 403
        });
        return res.status(403).json({ message: 'Requête rejetée (protection CSRF)' });
      }
    }

    return next();
  } catch {
    writeAuthSecurityLog(req, 'unauthenticated_request_blocked', {
      reason: 'invalid_session_cookie',
      statusCode: 401
    });
    return res.status(401).json({ message: 'Session invalide' });
  }
}

// Auth alternative pour l'intégration Doctolib : accepte soit la session
// (cookie + CSRF, via authMiddleware), soit un jeton porteur d'intégration.
// Le jeton n'est accepté que sur les rares routes qui montent ce middleware ;
// partout ailleurs il reste sans effet. Pas de CSRF pour le jeton : ce n'est
// pas un identifiant ambiant, il ne peut pas être rejoué par un site tiers.
function authSessionOrToken(req, res, next) {
  if (req.cookies[SESSION_COOKIE_NAME]) {
    return authMiddleware(req, res, next);
  }
  return authIntegrationToken(req, res, next);
}

/** Jeton de l'extension seulement : une session ouverte ne donne pas accès à ces routes. */
function authIntegrationToken(req, res, next) {
  const authz = String(req.headers['authorization'] ?? '');
  const match = /^Bearer\s+(.+)$/i.exec(authz);
  if (match) {
    const resolved = doctolibIntegration.verifyToken(match[1].trim());
    if (resolved) {
      // Le cabinet du jeton (s'il en a un) limite ensuite les droits à ce seul cabinet (getRequestAccessContext).
      req.user = { sub: resolved.userId, integration: true, officeId: resolved.officeId };
      // Le journal d'audit précise que ces actions viennent de l'intégration.
      return auditRequestContext.run({ integration: 'Doctolib' }, next);
    }
  }
  writeAuthSecurityLog(req, 'unauthenticated_request_blocked', {
    reason: 'missing_or_invalid_integration_token',
    statusCode: 401
  });
  return res.status(401).json({ message: 'Session ou jeton absent' });
}

function isLoopbackAddress(address) {
  const value = String(address ?? '').trim();
  if (!value) {
    return false;
  }

  return value === '::1' || value === '127.0.0.1' || value === '::ffff:127.0.0.1';
}

function writeSetupSecurityLog(req, event, details = {}) {
  try {
    const remoteAddress = String(req.socket?.remoteAddress ?? req.ip ?? '').trim() || null;
    const forwardedFor = String(req.headers?.['x-forwarded-for'] ?? '').trim() || null;
    const userAgent = String(req.headers?.['user-agent'] ?? '').trim() || null;

    writeAuditLog(null, 'SECURITY', 'setup', null, {
      event,
      method: req.method,
      route: req.originalUrl,
      remoteAddress,
      forwardedFor,
      userAgent,
      ...details
    });
  } catch (error) {
    console.warn('Unable to write setup security log:', error instanceof Error ? error.message : error);
  }
}

function setupBootstrapGuard(req, res, next) {
  const setupStatus = getSetupStatusSnapshot();
  if (!setupStatus.requiresSetup) {
    writeSetupSecurityLog(req, 'setup_guard_blocked', {
      reason: 'setup_not_required',
      requiresSetup: false
    });
    return res.status(403).json({ message: 'La configuration initiale n\'est disponible qu\'au premier demarrage' });
  }

  const remoteAddress = req.socket?.remoteAddress ?? req.ip;
  if (!allowRemoteSetup && !isLoopbackAddress(remoteAddress)) {
    writeSetupSecurityLog(req, 'setup_guard_blocked', {
      reason: 'remote_access_forbidden',
      allowRemoteSetup
    });
    return res.status(403).json({
      message: 'Configuration initiale autorisee uniquement en local. Definissez ALLOW_REMOTE_SETUP=true pour autoriser l\'acces distant.'
    });
  }

  return requireSetupCode(req, res, next);
}

/**
 * Code d'installation, exigé pour toute première configuration, même depuis la machine : derrière un
 * proxy, une requête du réseau semble venir d'elle. Offre hébergée : pas de code, l'assistant y est
 * toujours refusé par les routes elles-mêmes.
 */
function requireSetupCode(/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) {
  if (deployment === 'hosted') return next();
  announceSetupCode();
  if (setupCode.matches(req.get('x-setup-code'))) return next();
  writeSetupSecurityLog(req, 'setup_guard_blocked', { reason: 'invalid_setup_code' });
  return res.status(403).json({ message: SETUP_CODE_MESSAGE });
}

const SETUP_CODE_MESSAGE = 'Code d\'installation incorrect. Il est affiché à la fin de l\'installation Proxmox, '
  + 'et dans le journal du serveur (avec Docker : docker logs osteosoft).';

/** Code écrit dans le journal à sa création, et à chaque démarrage tant que le cabinet n'existe pas. */
function announceSetupCode({ always = false } = {}) {
  const { code, created } = setupCode.ensure();
  if (created || always) {
    console.log(`Code d'installation : ${code} (à saisir dans le navigateur pour créer le cabinet ou restaurer une sauvegarde)`);
  }
}

const loginSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(256),
  remember: z.boolean().optional().default(false)
});

const createPatientSchema = z.object({
  sex: z.enum(['Non renseigne', 'Femme', 'Homme']),
  // trim() avant min(1) : un nom compose uniquement d'espaces (reduit a du vide
  // par le trim du serveur) est refuse, jamais stocke a blanc.
  lastName: z.string().trim().min(1).max(100),
  firstName: z.string().trim().min(1).max(100),
  // Whether the patient actually signed the consent form at creation. Defaults to
  // false: consent must be genuinely captured, never fabricated (RGPD Art. 7).
  consentSigned: z.boolean().optional().default(false),
  birthDate: z.string().max(20).optional().default(''),
  mobilePhone: z.string().max(50).optional().default(''),
  landlinePhone: z.string().max(50).optional().default(''),
  email: z.string().max(150).optional().default(''),
  address1: z.string().max(150).optional().default(''),
  address2: z.string().max(150).optional().default(''),
  postalCode: z.string().max(20).optional().default(''),
  city: z.string().max(100).optional().default(''),
  country: z.string().max(80).optional().default('France'),
  maritalStatus: z.enum(['Non renseigne', 'Celibataire', 'Marie(e)', 'Pacse(e)', 'Divorce(e)', 'Veuf(ve)']).optional().default('Non renseigne'),
  childrenCount: z.number().int().min(0).max(50).optional().default(0),
  occupationOrSchool: z.string().max(200).optional().default(''),
  hobbies: z.string().max(500).optional().default(''),
  primaryDoctor: z.string().max(160).optional().default(''),
  socialSecurityNumber: z.string().max(32).optional().default(''),
  insuranceNumber: z.string().max(120).optional().default(''),
  referredBy: z.string().max(160).optional().default(''),
  manualPreference: z.enum(['Non renseigne', 'Droitier', 'Gaucher']).optional().default('Non renseigne'),
  generalRemarks: z.string().max(5000).optional().default(''),
  relatedPeople: z.string().max(1000).optional().default(''),
  // fullName ne sert qu'au brouillon (réafficher le proche) : le lien s'enregistre par numéro de fiche.
  relatedPatients: z.array(z.object({ id: z.number().int().positive(), relation: z.string().max(200).optional().default(''), fullName: z.string().max(300).optional() })).max(200).optional(),
  isDeceased: z.boolean().optional().default(false),
  medicalHistory: z.string().max(5000).optional().default(''),
  consultationNote: z.string().max(30000).optional().default(''),
  consultationDocuments: z.array(
    z.object({
      documentRef: z.string().max(120).optional(),
      fileName: z.string().min(1).max(255),
      mimeType: z.string().max(120).optional().default('application/octet-stream'),
      sizeBytes: z.number().int().nonnegative().optional().default(0),
      title: z.string().max(200).optional().default(''),
      comment: z.string().max(2000).optional().default(''),
      contentBase64: z.string().min(1).max(20_000_000)
    })
  ).optional().default([]),
  consultationLinkStrategy: z.enum(['attach-existing', 'create-new']).optional(),
  // Cabinet de la fiche ; à défaut, celui de la consultation, sinon le premier de la personne.
  officeId: z.number().int().positive().nullish()
});

const updateConsultationSchema = z.object({
  startedAt: z.string().min(1).max(40),
  practitioner: z.string().max(160).optional().default(''),
  title: z.string().max(200).optional().default(''),
  important: z.boolean().optional().default(false),
  heightCm: z.number().nonnegative().max(300).nullable().optional().default(null),
  weightKg: z.number().nonnegative().max(500).nullable().optional().default(null),
  evaBefore: z.number().int().min(0).max(10).optional().default(0),
  evaAfter: z.number().int().min(0).max(10).optional().default(0),
  profile: z.string().max(120).optional().default('Adulte'),
  reasonItems: z.array(
    z.object({
      label: z.string().max(160),
      value: z.string().max(1000).optional().default(''),
      important: z.boolean().optional().default(false)
    })
  ).optional().default([]),
  motifMainHtml: z.string().max(50_000).optional().default(''),
  testsHtml: z.string().max(50_000).optional().default(''),
  schemaHtml: z.string().max(500_000).optional().default(''),
  treatmentsHtml: z.string().max(50_000).optional().default(''),
  remarksHtml: z.string().max(50_000).optional().default('')
});

const createPatientConsultationSchema = updateConsultationSchema.extend({
  // Choisie par l'écran et gardée quand il renvoie la même séance après une erreur.
  creationKey: z.string().min(8).max(80).optional(),
  officeId: z.number().int().positive().nullable().optional().default(null),
  consultationDocuments: z.array(
    z.object({
      documentRef: z.string().max(80).optional(),
      fileName: z.string().min(1).max(260),
      mimeType: z.string().max(120).optional().default('application/octet-stream'),
      sizeBytes: z.number().int().nonnegative().optional().default(0),
      title: z.string().max(200).optional().default(''),
      comment: z.string().max(2000).optional().default(''),
      contentBase64: z.string().min(1).max(20_000_000),
      documentType: z.string().max(40).optional().default('document')
    })
  ).optional().default([])
});

const newConsultationDraftSchema = z.object({
  step: z.number().int().min(1).max(1).optional().default(1),
  payload: createPatientConsultationSchema
});

const patientDraftSchema = z.object({
  step: z.number().int().min(1).max(5),
  payload: createPatientSchema
});

const officeDraftSchema = z.object({
  step: z.number().int().min(1).max(7),
  payload: z.record(z.string(), z.unknown())
});

const updatePatientSchema = z.object({
  // trim() avant min(1) : un champ present ne peut pas blanchir le nom (une
  // valeur d'espaces est refusee). Le champ reste facultatif (mise a jour
  // partielle : l'omettre conserve la valeur existante), en phase avec la
  // creation qui impose nom et prenom non vides.
  fullName: z.string().trim().min(1).max(200).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
  firstName: z.string().trim().min(1).max(100).optional(),
  sex: z.enum(['Non renseigne', 'Femme', 'Homme']).optional(),
  birthDate: z.string().max(20).optional(),
  mobilePhone: z.string().max(50).optional(),
  landlinePhone: z.string().max(50).optional(),
  email: z.string().max(150).optional(),
  address1: z.string().max(150).optional(),
  address2: z.string().max(150).optional(),
  postalCode: z.string().max(20).optional(),
  city: z.string().max(100).optional(),
  country: z.string().max(80).optional(),
  maritalStatus: z.enum(['Non renseigne', 'Celibataire', 'Marie(e)', 'Pacse(e)', 'Divorce(e)', 'Veuf(ve)']).optional(),
  childrenCount: z.number().int().min(0).max(50).optional(),
  occupationOrSchool: z.string().max(200).optional(),
  hobbies: z.string().max(500).optional(),
  primaryDoctor: z.string().max(160).optional(),
  socialSecurityNumber: z.string().max(32).optional(),
  insuranceNumber: z.string().max(120).optional(),
  referredBy: z.string().max(160).optional(),
  manualPreference: z.enum(['Non renseigne', 'Droitier', 'Gaucher']).optional(),
  generalRemarks: z.string().max(5000).optional(),
  relatedPeople: z.string().max(1000).optional(),
  relatedPatients: z.array(z.object({ id: z.number().int().positive(), relation: z.string().max(200).optional().default('') })).max(200).optional(),
  medicalHistory: z.string().max(5000).optional()
});

const createAccessProfileSchema = z.object({
  label: z.string().min(1).max(80),
  description: z.string().max(160).optional().default('')
});

const updateAccessRightsSchema = z.object({
  rights: z.record(z.string(), z.record(z.string(), z.boolean()))
});

const updateCurrentUserAccessProfileSchema = z.object({
  profileId: z.string().min(1).max(80)
});

const addOfficeDelegationSchema = z.object({
  userId: z.number().int().positive(),
  profileId: z.string().min(1).max(80)
});

const updateOfficeDelegationSchema = z.object({
  profileId: z.string().min(1).max(80)
});

const updateUserAccessProfileSchema = z.object({
  profileId: z.string().min(1).max(80)
});

const userAccountFieldsSchema = z.object({
  isActive: z.boolean().optional().default(true),
  profileId: z.string().min(1).max(80),
  role: z.string().min(1).max(40).optional(),
  officeId: z.number().int().positive().nullable().optional().default(null),
  officeIds: z.array(z.number().int().positive()).optional().default([]),
  username: z.string().min(1).max(100),
  password: z.string().max(256).optional().default(''),
  lastName: z.string().max(100).optional().default(''),
  firstName: z.string().max(100).optional().default(''),
  email: z.string().max(150).optional().default(''),
  mobilePhone: z.string().max(50).optional().default(''),
  country: z.string().max(80).optional().default('France'),
  siret: z.string().max(30).optional().default(''),
  adeliCode: z.string().max(40).optional().default(''),
  rppsCode: z.string().max(40).optional().default(''),
  apeNafCode: z.string().max(40).optional().default(''),
  nameSuffixText: z.string().max(200).optional().default(''),
  letterHeader: z.string().max(500).optional().default(''),
  letterFooter: z.string().max(500).optional().default(''),
  signatureText: z.string().max(2000000).optional().default(''),
  colorHex: z.string().max(20).optional().default('#4d92d1'),
  bankName: z.string().max(150).optional().default(''),
  iban: z.string().max(60).optional().default(''),
  // Absents de la requête : les valeurs enregistrées sont conservées.
  retrocessionPercent: z.number().min(0).max(100).optional(),
  retrocessionUserId: z.number().int().positive().nullable().optional(),
  defaultAgendaView: z.string().max(80).optional().default('Semaine'),
  visibleCalendars: z.string().max(120).optional().default('Tous les calendriers'),
  // Absente de la requête : la valeur enregistrée est conservée.
  defaultService: z.string().max(120).optional(),
  invoiceMentions: z.string().max(2000).optional().default(''),
  includeFreeConsultations: z.boolean().optional().default(true),
  showConsultationHour: z.boolean().optional().default(true)
});

const createUserAccountSchema = userAccountFieldsSchema.extend({
  // Vide quand le compte est créé par invitation (sendInvitation) : la personne choisit son mot de passe.
  password: z.string().max(256).optional().default(''),
  sendInvitation: z.boolean().optional().default(false)
});

const updateUserAccountSchema = userAccountFieldsSchema.extend({
  // Exigé quand la personne change son propre mot de passe ou sa propre adresse e-mail.
  currentPassword: z.string().max(256).optional().default('')
});

const updateMyProfileSchema = userAccountFieldsSchema.omit({
  isActive: true,
  profileId: true,
  role: true,
  officeId: true,
  officeIds: true
}).extend({
  // Exigé pour changer de mot de passe ou d'adresse e-mail (sauf changement imposé à la première connexion).
  currentPassword: z.string().max(256).optional().default('')
});

const backupManifestSchema = z.object({
  format: z.literal(BACKUP_MANIFEST_FORMAT),
  manifestVersion: z.number().int().min(1),
  createdAt: z.string().min(1),
  appVersion: z.string().min(1),
  appMajorVersion: z.number().int().min(0).optional(),
  appliedMigrations: z.array(z.number().int()).optional(),
  sourceInstance: z.string().optional(),
  dataSha256: z.string().regex(/^[a-f0-9]{64}$/i)
});

const backupDataSchema = z.object({
  accessProfiles: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  users: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  userOffices: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  officeUserDelegations: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  patients: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  appointments: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  invoices: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  invoiceLineItems: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  invoicePayments: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  accountingExpenses: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  accountingDeposits: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  accountingDepositItems: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  accountingOperationMeta: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  consultations: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  consultationReasonItems: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  consultationSections: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  antecedentTypes: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  patientAntecedents: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  serviceTypes: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  paymentMethods: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  localCalendars: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  directoryContacts: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  patientDocuments: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  config: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  patientDrafts: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  userMfaTotp: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  userPasskeys: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  userRecoveryCodes: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  auditLogs: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  // Tables sauvegardées en entier (phase 3) : pas de valeur par défaut, leur absence veut dire
  // « sauvegarde ancienne, ne pas toucher à ces tables ».
  ...Object.fromEntries(BACKUP_WHOLE_TABLES.map(({ key }) => [key, z.array(z.record(z.string(), z.unknown())).optional()]))
});

const dataRestoreSchema = z.object({
  meta: z.record(z.string(), z.unknown()).optional(),
  manifest: backupManifestSchema.optional(),
  data: backupDataSchema
});

const generalSettingsPayloadSchema = z.object({
  backupReminderFrequency: z.enum(['Toutes les semaines', 'Tous les mois', 'Tous les 3 mois'])
});

const agendaSettingsPayloadSchema = z.object({
  settings: z.object({
    dayStartHour: z.number().int().min(0).max(23).optional(),
    dayEndHour: z.number().int().min(1).max(24).optional(),
    lunchStartHour: z.number().int().min(0).max(23),
    lunchEndHour: z.number().int().min(1).max(24),
    defaultSessionDurationMinutes: z.number().int().min(15).max(90),
    slotDurationMinutes: z.number().int().min(5).max(50),
    displayHeight: z.number().int().min(14).max(35),
    showWeekend: z.boolean().optional(),
    autoConsultationType: z.boolean(),
    showPatientSex: z.boolean().optional(),
    showPatientMobilePhone: z.boolean().optional(),
    showPatientLandlinePhone: z.boolean().optional(),
    showAppointmentComment: z.boolean().optional(),
    patientRemarksDisplay: z.enum(['hidden', 'edit', 'readonly']).optional(),
    appointmentColorMode: z.enum(['calendar', 'user']).optional()
  }),
  localCalendars: z.array(
    z.object({
      id: z.number().int().positive().nullable().optional(),
      name: z.string().min(1).max(120),
      description: z.string().max(300).optional().default(''),
      colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      visibility: z.enum(['all', 'selected']),
      visibleUserIds: z.array(z.number().int().positive()).optional().default([]),
      officeId: z.number().int().positive(),
      displayOrder: z.number().int().min(0).optional().default(0)
    })
  )
});

const userAgendaPreferencesSchema = z.object({
  slotDurationMinutes: z.number().int().min(5).max(50),
  displayHeight: z.number().int().min(14).max(35),
  themeMode: z.enum(['system', 'light', 'dark']),
  pdfDisplayMode: z.enum(['browser', 'download']),
  consultationOrder: z.enum(['Chronologique', 'Antichronologique']),
  groupConsultationsByYearFrom: z.number().int().min(0).max(200),
  patientAutoSaveFrequency: z.enum(['Jamais', 'Toutes les 2 minutes', 'Toutes les 5 minutes', 'Toutes les 10 minutes']),
  showWeekend: z.boolean(),
  showPatientSex: z.boolean(),
  showPatientMobilePhone: z.boolean(),
  showPatientLandlinePhone: z.boolean(),
  showAppointmentComment: z.boolean(),
  patientRemarksDisplay: z.enum(['hidden', 'edit', 'readonly']),
  appointmentColorMode: z.enum(['calendar', 'user'])
});

const createAppointmentSchema = z.object({
  patientId: z.number().int().positive().optional().nullable(),
  patientFirstName: z.string().max(100).optional().nullable(),
  patientLastName: z.string().max(100).optional().nullable(),
  isPrivate: z.union([z.boolean(), z.literal(0), z.literal(1), z.literal('1'), z.literal('0')]).optional().default(false),
  privateReason: z.string().max(300).optional().nullable(),
  practitioner: z.string().max(120).optional().nullable(),
  startsAt: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)),
  // Motif facultatif (l'interface l'affiche comme tel) : chaine vide acceptee.
  reason: z.string().max(500).optional().default(''),
  status: z.enum(['A confirmer', 'En attente', 'Termine']),
  localCalendarId: z.union([z.number().int().positive(), z.string()]).optional().nullable(),
  consultationId: z.number().int().positive().optional().nullable(),
  officeId: z.number().int().positive().optional().nullable(),
  // Créneau venu de « Trouver un créneau » : refusé s'il a été pris entre-temps.
  onlyIfFree: z.boolean().optional().default(false),
  // Nouveau patient confirmé alors qu'une fiche porte déjà ce nom (sinon : refus SAME_NAME_PATIENT).
  createDespiteSameName: z.boolean().optional().default(false),
  // Empreinte du rendez-vous Doctolib, envoyée par l'extension : ignorée avec une session.
  doctolibRef: z.string().regex(/^[0-9a-f]{64}$/).optional()
});

// --- Extension Doctolib : reconnaissance d'un patient et mise à jour de l'agenda (server/lib/doctolib-sync.mjs) ---
const doctolibRefSchema = z.string().regex(/^[0-9a-f]{64}$/);
const doctolibPersonSchema = z.object({
  lastName: createPatientSchema.shape.lastName,
  firstName: createPatientSchema.shape.firstName,
  birthName: z.string().max(100).optional().default(''),
  birthDate: z.literal('').or(z.string().date()).optional().default(''),
  // Sûrement complète ? Doctolib donne un 1er du mois quand il ne connaît que le mois ou l'année.
  birthDateComplete: z.boolean().optional().default(false)
});
const doctolibMatchSchema = z.object({ ref: doctolibRefSchema.optional(), startsAt: z.string().datetime({ offset: true }), patient: doctolibPersonSchema });
const doctolibAgendaSchema = z.object({
  from: z.string().date(),
  to: z.string().date(),
  agendas: z.array(z.object({ id: z.string().min(1).max(40), calendarId: z.number().int().positive() })).min(1).max(50),
  // Rendez-vous que l'extension n'a pas su lire : connus, ils ne passent pas pour absents.
  unreadableRefs: z.array(doctolibRefSchema).max(SYNC_MAX_APPOINTMENTS).optional().default([]),
  appointments: z.array(z.object({
    ref: doctolibRefSchema,
    agendaId: z.string().min(1).max(40),
    startsAt: z.string().datetime({ offset: true }),
    status: z.enum(DOCTOLIB_STATUSES),
    patient: doctolibPersonSchema.extend({
      deleted: z.boolean().optional().default(false),
      // Coordonnées : seulement à l'application, et seulement pour un nouveau patient.
      contact: createPatientSchema.pick({
        sex: true, mobilePhone: true, landlinePhone: true, email: true, address1: true, postalCode: true, city: true, country: true, socialSecurityNumber: true
      }).optional()
    })
  }))
});

const freeSlotsQuerySchema = z.object({
  officeId: z.coerce.number().int().positive(),
  from: z.string().date().optional(),
  calendars: z.enum(['mine', 'all']).optional().default('mine'),
  // Jours de la semaine, de 1 (lundi) à 7 (dimanche).
  days: z.string().regex(/^[1-7](,[1-7]){0,6}$/).transform((value) => value.split(',').map(Number)).optional(),
  moment: z.enum(['morning', 'afternoon', 'evening']).optional(),
  notBefore: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(5)
});

// Date d'une série telle que la personne l'a vue dans l'aperçu : les gênes affichées, et donc acceptées.
const seriesSlotSeenSchema = {
  closed: z.boolean(),
  conflictIds: z.array(z.number().int().positive()).max(200)
};
const createSeriesSchema = createAppointmentSchema.omit({ startsAt: true, consultationId: true, onlyIfFree: true }).extend({
  starts: z.array(z.string().datetime({ offset: true })).min(1).max(SERIES_MAX_APPOINTMENTS),
  everyWeeks: z.number().int().min(1).max(SERIES_MAX_WEEKS),
  count: z.number().int().min(1).max(10000).optional().nullable(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable()
}).refine((data) => Boolean(data.until) !== Boolean(data.count), 'Une date de fin ou un nombre de fois');
const seriesScopeSchema = z.enum(['following', 'upcoming']);

if (trustedProxies !== false) {
  app.set('trust proxy', trustedProxies);
}

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameSrc: ["'none'"],
        objectSrc: ["'none'"],
        mediaSrc: ["'self'", 'blob:'],
        workerSrc: ["'self'", 'blob:'],
        // helmet ajoute upgrade-insecure-requests par defaut. En acces HTTP
        // direct (LAN, mono-service sans TLS), cela ferait echouer le chargement
        // du JS/CSS (upgrade vers un HTTPS inexistant) -> page blanche. On la
        // retire par defaut (null) et on la retablit derriere un proxy TLS
        // (FORCE_HTTPS=true).
        ...(forceHttpsUpgrade ? {} : { upgradeInsecureRequests: null }),
      }
    }
  })
);
app.use(
  cors({
    origin: process.env.CLIENT_ORIGIN ?? 'http://localhost:4200',
    credentials: true
  })
);

// Routes that accept large file payloads (documents, backups, imports, logos)
// Patterns are kept strict (bounded \d{1,10}) to avoid runaway regex on malformed paths
const DOCTOLIB_AGENDA_ROUTES = /^\/api\/integrations\/doctolib\/agenda\/(preview|apply)$/;
const LARGE_BODY_ROUTE_PATTERNS = [
  /^\/api\/data-management\/restore$/,
  /^\/api\/data-management\/restore\/encrypted$/,
  /^\/api\/data-management\/import$/,
  /^\/api\/data-management\/webosteo-import$/,
  /^\/api\/patients\/\d{1,10}\/documents$/,
  /^\/api\/patients\/\d{1,10}\/email$/,
  /^\/api\/patients\/\d{1,10}\/consultations$/,
  /^\/api\/patients\/\d{1,10}\/consultation-drafts\/new-consultation$/,
  /^\/api\/offices(\/\d{1,10})?$/,
  /^\/api\/setup\/office$/,
  /^\/api\/setup\/restore$/,
  // Agenda envoyé par l'extension Doctolib : lu après le contrôle du jeton, avec sa propre limite.
  DOCTOLIB_AGENDA_ROUTES,
];

// Corps de requête lu avant toute connexion : petite limite. La limite ordinaire (API_BODY_LIMIT)
// ne vaut qu'avec une session valide, et la grande (API_LARGE_BODY_LIMIT) n'est lue que par les
// routes de LARGE_BODY_ROUTE_PATTERNS, après leur contrôle d'accès (parseLargeBody).
const PUBLIC_BODY_LIMIT = '256kb';
const PUBLIC_BODY_LIMIT_BYTES = 256 * 1024;

/** Envoi de fichier (POST ou PUT) sur une route de LARGE_BODY_ROUTE_PATTERNS ; les autres méthodes y gardent le corps ordinaire. */
function isLargeBodyRoute(req) {
  return (req.method === 'POST' || req.method === 'PUT') && LARGE_BODY_ROUTE_PATTERNS.some((pattern) => pattern.test(req.path));
}

/** Session valide (même contrôle que authMiddleware, sans rien répondre). */
function hasValidSessionCookie(req) {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  if (!token) return false;
  try {
    const payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    return sessions.isValid(payload.sid, payload.sub);
  } catch {
    return false;
  }
}

// Pre-create parser instances once at startup; selected per-request
const jsonParserPublic = express.json({ limit: PUBLIC_BODY_LIMIT });
const jsonParserDefault = express.json({ limit: requestBodyLimit });
const jsonParserLarge = express.json({ limit: largeRequestBodyLimit });
const urlencodedParserPublic = express.urlencoded({ limit: PUBLIC_BODY_LIMIT, extended: true });
const urlencodedParserDefault = express.urlencoded({ limit: requestBodyLimit, extended: true });
const urlencodedParserLarge = express.urlencoded({ limit: largeRequestBodyLimit, extended: true });

function runBodyParsers(jsonParser, urlencodedParser, req, res, next) {
  jsonParser(req, res, (jsonErr) => {
    if (jsonErr) {
      return next(jsonErr);
    }
    urlencodedParser(req, res, next);
  });
}

app.use(cookieParser());
app.use((req, res, next) => {
  if (isLargeBodyRoute(req)) {
    // Corps laissé de côté : lu par la route après son contrôle d'accès. Si elle refuse avant de le
    // lire, la connexion est fermée avec la réponse au lieu de recevoir le reste du fichier.
    res.setHeader('Connection', 'close');
    return next();
  }
  const authenticated = hasValidSessionCookie(req);
  req.bodyLimit = authenticated ? requestBodyLimit : PUBLIC_BODY_LIMIT;
  if (!authenticated) {
    // Refus sur l'en-tête, avant toute lecture : le lecteur de corps lirait sinon tout l'envoi
    // (pour le jeter) avant de répondre. Sans longueur annoncée, pas de corps accepté sans session.
    const declaredLength = Number(req.headers['content-length']);
    if (req.headers['transfer-encoding'] && !req.headers['content-length']) {
      res.setHeader('Connection', 'close');
      return res.status(411).json({ message: 'Longueur de la requête requise.' });
    }
    if (Number.isFinite(declaredLength) && declaredLength > PUBLIC_BODY_LIMIT_BYTES) {
      res.setHeader('Connection', 'close');
      return res.status(413).json({ message: `Payload trop volumineux (limite avant connexion : ${PUBLIC_BODY_LIMIT}).` });
    }
  }
  return authenticated
    ? runBodyParsers(jsonParserDefault, urlencodedParserDefault, req, res, next)
    : runBodyParsers(jsonParserPublic, urlencodedParserPublic, req, res, next);
});

/** Lit le grand corps d'une route de LARGE_BODY_ROUTE_PATTERNS : à monter après son contrôle d'accès. */
function parseLargeBody(req, res, next) {
  res.removeHeader('Connection');
  req.bodyLimit = largeRequestBodyLimit;
  return runBodyParsers(jsonParserLarge, urlencodedParserLarge, req, res, next);
}

/** Corps de l'agenda Doctolib : 500 rendez-vous tiennent largement dans cette limite. */
const DOCTOLIB_AGENDA_BODY_LIMIT = '1mb';
const jsonParserDoctolibAgenda = express.json({ limit: DOCTOLIB_AGENDA_BODY_LIMIT });
function parseDoctolibAgendaBody(req, res, next) {
  res.removeHeader('Connection');
  req.bodyLimit = DOCTOLIB_AGENDA_BODY_LIMIT;
  return jsonParserDoctolibAgenda(req, res, next);
}

// Par jeton, après son contrôle : les postes d'un cabinet partagent souvent la même adresse.
const doctolibAgendaLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => crypto.createHash('sha256').update(String(req.headers.authorization)).digest('hex'),
  handler: (_req, res) => res.status(429).json({ message: 'Trop de demandes. Réessayez dans une minute.' })
});

const loginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 15,
  handler: (req, res) => {
    writeAuthSecurityLog(req, 'login_rate_limit_blocked', {
      reason: 'rate_limit',
      statusCode: 429,
      windowMs: 10 * 60 * 1000,
      maxAttempts: 15,
      attemptedUsername: String(req.body?.username ?? '').trim().slice(0, 120) || null
    });
    return res.status(429).json({ message: 'Trop de tentatives de connexion. Reessayez plus tard.' });
  }
});

const setupLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  handler: (req, res) => {
    writeSetupSecurityLog(req, 'setup_rate_limit_blocked', {
      reason: 'rate_limit',
      windowMs: 10 * 60 * 1000,
      maxAttempts: 10
    });
    return res.status(429).json({ message: 'Trop de tentatives de configuration initiale. Reessayez plus tard.' });
  }
});

// Rate limiter for expensive/destructive data-management operations (import, restore, anonymize).
// Limit is intentionally low: these operations are rare and resource-intensive.
// Applied before auth middleware so it also guards against unauthenticated flood attempts.
const heavyOperationLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  handler: (req, res) => {
    writeAuditLog(req.user?.sub ?? null, 'SECURITY', 'data-management', null, {
      event: 'heavy_operation_rate_limit_blocked',
      route: req.path,
      method: req.method
    });
    return res.status(429).json({ message: 'Trop de requêtes. Réessayez dans quelques minutes.' });
  }
});

const publicEndpointLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  handler: (_req, res) => {
    return res.status(429).json({ message: 'Trop de requêtes. Réessayez dans quelques secondes.' });
  }
});

app.use((req, res, next) => {
  const startedAt = Date.now();

  res.on('finish', () => {
    if (!req.user?.sub || !shouldAutoTraceRequest(req)) {
      return;
    }

    const route = String(req.originalUrl ?? '').split('?')[0];
    const durationMs = Math.max(0, Date.now() - startedAt);
    const statusCode = Number(res.statusCode) || 0;

    writeAuditLog(req.user.sub, 'REQUEST', 'user-action', null, {
      source: 'auto',
      method: String(req.method ?? '').toUpperCase(),
      route,
      statusCode,
      success: statusCode > 0 && statusCode < 400,
      durationMs
    });
  });

  return next();
});

app.get('/api/health', (_req, res) => {
  // La version (deja publique via /api/config) sert au controle de sante de la
  // mise a jour en un clic : cette route n'est pas limitee en debit.
  res.json({ status: 'ok', version: APP_VERSION });
});

app.get('/api/config', publicEndpointLimiter, (_req, res) => {
  const appName = db.prepare('SELECT value FROM config WHERE key = ?').get('app_name');
  res.json({
    app_name: appName?.value ?? 'OsteoSoft',
    version: APP_VERSION,
    // « selfhosted » ou « hosted » : l'interface masque ce que l'hébergeur gère lui-même.
    deployment,
    // Durées de conservation appliquées aux dossiers, reprises par la fiche RGPD du cabinet.
    patient_retention_years: PATIENT_RETENTION_YEARS,
    patient_retention_minor_until_age: PATIENT_RETENTION_MINOR_UNTIL_AGE,
    // Taille d'un envoi de fichiers : l'interface la contrôle avant d'envoyer.
    large_body_limit_bytes: limitToBytes(largeRequestBodyLimit)
  });
});

app.get('/api/changelog', publicEndpointLimiter, (_req, res) => {
  let raw = '';
  try {
    raw = fs.readFileSync(changelogPath, 'utf-8');
  } catch {
    return res.json([]);
  }

  const entries = [];
  // Une version par titre `## [X.Y.Z]` (mineure, majeure) ou `### [X.Y.Z]`
  // (corrective, préversion : format de standard-version). Les rubriques
  // `### Corrections de bugs` ne commencent pas par un numéro et restent dans
  // leur version.
  const versionBlocks = raw.split(/^#{2,3} (?=\[?\d)/m).slice(1);

  for (const block of versionBlocks.slice(0, 10)) {
    const lines = block.split('\n');
    const headerLine = lines[0] ?? '';
    const versionMatch = headerLine.match(/\[([^\]]+)\]/) ?? headerLine.match(/^(\d[\d.]+)/);
    const dateMatch = headerLine.match(/\d{4}-\d{2}-\d{2}/);

    if (!versionMatch) {
      continue;
    }

    const version = versionMatch[1];
    const date = dateMatch ? dateMatch[0] : null;

    const sections = [];
    let currentSection = null;

    for (const line of lines.slice(1)) {
      const sectionMatch = line.match(/^### (.+)/);
      if (sectionMatch) {
        currentSection = { label: sectionMatch[1], items: [] };
        sections.push(currentSection);
        continue;
      }

      const itemMatch = line.match(/^[*-] (.+)/);
      if (itemMatch && currentSection) {
        // Strip markdown link references like ([e935691](https://...)) and ([#9](https://...))
        const text = itemMatch[1].replace(/\s*\(\[[^\]]*\]\(https?:\/\/[^)]+\)\)/g, '').trim();
        currentSection.items.push(text);
      }
    }

    entries.push({ version, date, sections });
  }

  return res.json(entries);
});

// ── Mises à jour (releases GitHub) ───────────────────────────────────────────
// Réservé aux administrateurs. La vérification interroge GitHub À LA DEMANDE
// d'un administrateur (aucun appel de fond) : c'est le seul appel sortant de
// l'application, voir config.mjs (updateCheckEnabled). La réponse est gardée
// en mémoire UPDATE_CHECK_CACHE_MS par canal (la notification de l'interface
// interroge à chaque ouverture) ; `?refresh=1` force une nouvelle vérification. L'installation n'est
// jamais faite par ce processus : il dépose un déclencheur, lu par une unité
// systemd root (deploy/lxc/install.sh), voir lib/self-update.mjs.

const UPDATE_CHANNEL_CONFIG_KEY = 'settings_update_channel';

function readUpdateChannel() {
  return normalizeUpdateChannel(getConfigValue(UPDATE_CHANNEL_CONFIG_KEY, 'latest'));
}

function currentSelfUpdateCapability() {
  return selfUpdateCapability({ refusal: selfUpdateRefusal, helper: selfUpdateHelper || undefined });
}

const UPDATE_CHECK_CACHE_MS = 6 * 60 * 60 * 1000;
/** @type {Map<string, { at: number, release: Awaited<ReturnType<typeof fetchRelease>> }>} */
const releaseCheckCache = new Map();

/**
 * Release du canal, depuis le cache si elle a moins de UPDATE_CHECK_CACHE_MS.
 * Les échecs ne sont pas mis en cache (on retentera au prochain affichage).
 * @param {'latest' | 'prerelease'} channel
 * @param {boolean} refresh
 */
async function cachedLatestRelease(channel, refresh) {
  const cached = releaseCheckCache.get(channel);
  if (!refresh && cached && Date.now() - cached.at < UPDATE_CHECK_CACHE_MS) {
    return cached;
  }
  const entry = { at: Date.now(), release: await resolveLatestRelease(channel) };
  releaseCheckCache.set(channel, entry);
  return entry;
}

/** @param {'latest' | 'prerelease'} channel */
function resolveLatestRelease(channel) {
  /** @type {Record<string, string>} */
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'OsteoSoft' };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }
  return fetchRelease({ repo: githubRepo, channel, headers, apiBase: githubApiBase });
}

const updateChannelSchema = z.object({
  channel: z.enum(['latest', 'prerelease'])
});

const triggerUpdateSchema = z.object({
  password: z.string().min(1).max(256),
  // Version affichée à l'écran au moment du clic : on installe celle-là, ou rien.
  tag: z.string().max(64).optional()
});

// Offre hébergée : l'hébergeur installe les mises à jour ; le serveur refuse d'en lancer
// ou d'en régler. La lecture (GET /api/system/update) reste permise : elle ne contacte
// rien (vérification coupée) et n'indique que la version en service.
function refuseUpdatesWhenHosted(_req, res, next) {
  if (deployment === 'hosted') {
    return res.status(409).json({ message: 'Mise à jour désactivée sur ce serveur : l\'hébergeur s\'en charge.' });
  }
  return next();
}

app.get('/api/system/update', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const channel = readUpdateChannel();
  const capability = currentSelfUpdateCapability();
  const base = {
    current: APP_VERSION,
    channel,
    checkEnabled: updateCheckEnabled,
    selfUpdate: capability.possible,
    selfUpdateReason: capability.reason ?? null,
    // Le déclenchement est réservé au super-administrateur application.
    canInstall: isApplicationSuperAdmin(req.userAccess),
    status: readUpdateStatus(dataDir)
  };

  if (!updateCheckEnabled) {
    return res.json({ ...base, error: 'Vérification des mises à jour désactivée sur ce serveur (UPDATE_CHECK=false).' });
  }

  try {
    const { at, release } = await cachedLatestRelease(channel, req.query.refresh === '1');
    const latest = release.tag.replace(/^v/, '');
    return res.json({
      ...base,
      checkedAt: new Date(at).toISOString(),
      latest,
      latestTag: release.tag,
      name: release.name,
      notes: release.body.slice(0, 4000),
      url: release.url,
      publishedAt: release.publishedAt,
      prerelease: release.prerelease,
      updateAvailable: semverCmp(latest, APP_VERSION) > 0
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'erreur inconnue';
    return res.json({ ...base, error: `Vérification impossible : ${reason}` });
  }
});

app.put('/api/system/update/channel', authMiddleware, adminOnlyMiddleware, refuseUpdatesWhenHosted, (req, res) => {
  const parsed = updateChannelSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Canal de mise à jour invalide.' });
  }

  db.prepare(
    `INSERT INTO config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(UPDATE_CHANNEL_CONFIG_KEY, parsed.data.channel);
  writeAuditLog(req.user.sub, 'UPDATE', 'update_channel', null, { channel: parsed.data.channel });

  return res.json({ channel: readUpdateChannel() });
});

app.get('/api/system/update/status', authMiddleware, adminOnlyMiddleware, refuseUpdatesWhenHosted, (_req, res) => {
  return res.json({ ...readUpdateStatus(dataDir), current: APP_VERSION });
});

app.post('/api/system/update', heavyOperationLimiter, authMiddleware, adminOnlyMiddleware, refuseUpdatesWhenHosted, async (req, res) => {
  // Ce bouton fait exécuter du code en root sur le conteneur : réservé au
  // super-administrateur application, et confirmé par le mot de passe (un jeton
  // de session dérobé ne doit pas suffire).
  if (!isApplicationSuperAdmin(req.userAccess)) {
    writeAuthSecurityLog(req, 'authorization_denied', {
      userId: req.user.sub,
      permissionId: 'self-update',
      reason: 'application_super_admin_required'
    });
    return res.status(403).json({ message: 'Accès réservé aux super administrateurs application.' });
  }

  const parsed = triggerUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Mot de passe requis pour confirmer la mise à jour.' });
  }

  const capability = currentSelfUpdateCapability();
  if (!capability.possible) {
    return res.status(409).json({
      message: capability.reason === 'disabled'
        ? 'Mise à jour depuis l\'interface désactivée sur ce serveur (OSTEOSOFT_SELF_UPDATE). Mettez à jour depuis le conteneur : bash deploy/lxc/install.sh'
        : 'Ce serveur n\'a pas le dispositif de mise à jour en un clic. Mettez à jour depuis le conteneur : bash deploy/lxc/install.sh'
    });
  }

  if (!updateCheckEnabled) {
    return res.status(409).json({ message: 'Vérification des mises à jour désactivée sur ce serveur (UPDATE_CHECK=false).' });
  }

  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.sub);
  let passwordOk = false;
  try {
    passwordOk = Boolean(user?.password_hash) && await argon2.verify(user.password_hash, parsed.data.password);
  } catch {
    passwordOk = false;
  }
  if (!passwordOk) {
    writeAuthSecurityLog(req, 'self_update_password_rejected', { userId: req.user.sub });
    return res.status(403).json({ message: 'Mot de passe incorrect. La mise à jour installe et exécute du code sur le serveur : elle se confirme par votre mot de passe.' });
  }

  if (readUpdateStatus(dataDir).state === 'running') {
    return res.status(409).json({ message: 'Une mise à jour est déjà en cours.' });
  }

  // On nomme la version à installer : le script root n'a pas à choisir, et
  // installe exactement ce que l'écran annonce (canal préversion compris).
  const channel = readUpdateChannel();
  let release;
  try {
    release = await resolveLatestRelease(channel);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'erreur inconnue';
    return res.status(502).json({ message: `Version à installer indéterminable : ${reason}` });
  }
  // Vérification fraîche : on en profite pour mettre le cache à jour.
  releaseCheckCache.set(channel, { at: Date.now(), release });

  // L'écran peut afficher une vérification de quelques heures : si une autre
  // version a été publiée depuis, on n'installe pas autre chose que ce qui
  // était annoncé. L'interface se rafraîchit et l'administrateur reconfirme.
  const announced = parsed.data.tag;
  if (announced !== undefined && announced.replace(/^v/, '') !== release.tag.replace(/^v/, '')) {
    return res.status(409).json({
      message: `La version disponible a changé : ${release.tag} (au lieu de ${announced}). Vérifiez ses notes, puis relancez l'installation.`,
      latestTag: release.tag
    });
  }

  // Jamais de retour en arrière : une release plus ancienne que la version en
  // service (ex. dernière release publiée antérieure au code déployé) est refusée.
  if (semverCmp(release.tag, APP_VERSION) <= 0) {
    return res.status(409).json({ message: `Déjà à jour : la version en service (${APP_VERSION}) n'est pas antérieure à ${release.tag}.` });
  }

  try {
    writeUpdateTrigger(dataDir, release.tag);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'erreur inconnue';
    return res.status(500).json({ message: `Impossible de lancer la mise à jour : ${reason}` });
  }

  writeAuditLog(req.user.sub, 'UPDATE', 'self_update', null, { from: APP_VERSION, to: release.tag, channel });
  return res.status(202).json({ started: true, tag: release.tag });
});

app.get('/api/settings/general', authMiddleware, adminOnlyMiddleware, (_req, res) => {
  return res.json({ settings: readGeneralSettings() });
});

app.put('/api/settings/general', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const parsed = generalSettingsPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const payload = parsed.data;

  const transaction = db.transaction(() => {
    const setConfig = db.prepare(
      `INSERT INTO config (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    );

    setConfig.run('settings_backup_reminder_frequency', payload.backupReminderFrequency);
  });

  transaction();
  writeAuditLog(req.user.sub, 'UPDATE', 'general_settings', null, {});

  return res.json({ settings: readGeneralSettings() });
});

app.get('/api/settings/agenda', authMiddleware, adminOnlyMiddleware, (req, res) => {
  return res.json({ settings: readAgendaSettings(req.user.sub) });
});

app.put('/api/settings/agenda', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const parsed = agendaSettingsPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const payload = parsed.data;

  const transaction = db.transaction(() => {
    const setConfig = db.prepare(
      `INSERT INTO config (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    );

    setConfig.run('agenda_default_session_duration_minutes', String(payload.settings.defaultSessionDurationMinutes));
    // Slot/display settings are user-scoped and updated from profile preferences.
    // Auto consultation type is no longer configurable and stays enabled.

    const upsertCalendar = db.prepare(
      `INSERT INTO local_calendars (id, name, description, color_hex, is_visible_to_all, visible_user_ids, office_id, display_order, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(id)
       DO UPDATE SET name = excluded.name,
                     description = excluded.description,
                     color_hex = excluded.color_hex,
                     is_visible_to_all = excluded.is_visible_to_all,
                     visible_user_ids = excluded.visible_user_ids,
                     office_id = excluded.office_id,
                     display_order = excluded.display_order,
                     updated_at = CURRENT_TIMESTAMP`
    );

    const insertCalendar = db.prepare(
      `INSERT INTO local_calendars (name, description, color_hex, is_visible_to_all, visible_user_ids, office_id, display_order)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    const keepCalendarIds = [];

    payload.localCalendars.forEach((calendar, index) => {
      const visibleUserIds = [...new Set((calendar.visibleUserIds ?? []).filter((id) => Number.isInteger(id) && id > 0))];
      const isVisibleToAll = calendar.visibility === 'all' ? 1 : 0;
      const visibleUserIdsJson = JSON.stringify(visibleUserIds);
      const displayOrder = index + 1;

      if (calendar.id) {
        upsertCalendar.run(
          Number(calendar.id),
          calendar.name.trim(),
          String(calendar.description ?? '').trim(),
          normalizeColorHex(calendar.colorHex),
          isVisibleToAll,
          visibleUserIdsJson,
          Number(calendar.officeId),
          displayOrder
        );
        keepCalendarIds.push(Number(calendar.id));
      } else {
        const result = insertCalendar.run(
          calendar.name.trim(),
          String(calendar.description ?? '').trim(),
          normalizeColorHex(calendar.colorHex),
          isVisibleToAll,
          visibleUserIdsJson,
          Number(calendar.officeId),
          displayOrder
        );
        keepCalendarIds.push(Number(result.lastInsertRowid));
      }
    });

    if (keepCalendarIds.length > 0) {
      const placeholders = keepCalendarIds.map(() => '?').join(', ');
      db.prepare(`DELETE FROM local_calendars WHERE id NOT IN (${placeholders})`).run(...keepCalendarIds);
    } else {
      db.prepare('DELETE FROM local_calendars').run();
    }
  });

  transaction();
  writeAuditLog(req.user.sub, 'UPDATE', 'agenda_settings', null, {
    calendarsCount: payload.localCalendars.length
  });

  return res.json({ settings: readAgendaSettings(req.user.sub) });
});

app.get('/api/profile/agenda-preferences', authMiddleware, (req, res) => {
  return res.json({ preferences: readUserAgendaPreferences(req.user.sub) });
});

app.get('/api/profile/me', authMiddleware, (req, res) => {
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.created_at, u.role, u.is_active, u.profile_id, p.label AS profile_label,
              u.office_id, o.name AS office_name, u.last_name, u.first_name, u.email, u.mobile_phone, u.country,
              u.siret, u.adeli_code, u.rpps_code, u.ape_naf_code, u.name_suffix_text,
              u.letter_header, u.letter_footer, u.signature_text, u.color_hex,
              u.bank_name_cipher, u.iban_cipher, u.retrocession_percent, u.retrocession_recipient, u.retrocession_user_id,
              u.default_agenda_view, u.visible_calendars, u.default_service, u.invoice_mentions,
              u.include_free_consultations, u.show_consultation_hour,
              (
                SELECT json_group_array(uo.office_id)
                FROM user_offices uo
                WHERE uo.user_id = u.id
              ) AS office_ids_json,
              (
                SELECT group_concat(o2.name, ', ')
                FROM user_offices uo2
                INNER JOIN offices o2 ON o2.id = uo2.office_id
                WHERE uo2.user_id = u.id
              ) AS office_names
       FROM users u
       LEFT JOIN access_profiles p ON p.id = u.profile_id
       LEFT JOIN offices o ON o.id = u.office_id
       WHERE u.id = ?`
    )
    .get(req.user.sub);

  if (!row) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  return res.json({ profile: mapUserAccountRow(row) });
});

app.put('/api/profile/me', authMiddleware, async (req, res) => {
  const parsed = updateMyProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const payload = parsed.data;
  const currentUser = db.prepare('SELECT id, username, email FROM users WHERE id = ?').get(req.user.sub);

  if (!currentUser) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  // Une session laissée ouverte ne suffit pas pour changer de mot de passe ou d'adresse e-mail (qui
  // reçoit les liens de réinitialisation) : le mot de passe actuel est redemandé, y compris pour le
  // changement imposé à la première connexion (le mot de passe temporaire).
  const nextPassword = payload.password.trim();
  if (nextPassword && !isStrongPassword(nextPassword)) {
    return res.status(400).json({ message: WEAK_PASSWORD_MESSAGE });
  }
  const emailChanged = payload.email.trim().toLowerCase() !== String(currentUser.email ?? '').trim().toLowerCase();
  if ((nextPassword || emailChanged)
    && !(await verifyOwnPassword(Number(req.user.sub), payload.currentPassword))) {
    writeAuthSecurityLog(req, 'profile_change_password_rejected', { userId: req.user.sub, passwordChange: Boolean(nextPassword), emailChange: emailChanged });
    return res.status(403).json({
      message: 'Mot de passe actuel incorrect : il est demandé pour changer de mot de passe ou d\'adresse e-mail.',
      code: 'CURRENT_PASSWORD_REQUIRED'
    });
  }

  const username = payload.username.trim();
  if (!username) {
    return res.status(400).json({ message: 'Le login est obligatoire' });
  }
  if (takesReservedAdminUsername(username, currentUser.username)) {
    return res.status(403).json({ message: RESERVED_ADMIN_USERNAME_MESSAGE });
  }

  const usernameConflict = db
    .prepare('SELECT id FROM users WHERE lower(username) = lower(?) AND id <> ?')
    .get(username, req.user.sub);

  if (usernameConflict) {
    return res.status(409).json({ message: 'Un utilisateur avec ce login existe deja' });
  }

  if (currentUser.username === 'admin' && username !== 'admin') {
    return res.status(403).json({ message: 'Le login du compte admin ne peut pas être modifié' });
  }

  const retrocessionError = retrocessionRecipientError(req.user.sub, payload.retrocessionUserId, getUserOfficeIds(req.user.sub));
  if (retrocessionError) {
    return res.status(400).json({ message: retrocessionError });
  }
  saveUserRetrocession(req.user.sub, payload);

  db.prepare(
    `UPDATE users
     SET username = ?,
         last_name = ?,
         first_name = ?,
         email = ?,
         mobile_phone = ?,
         country = ?,
         siret = ?,
         adeli_code = ?,
         rpps_code = ?,
         ape_naf_code = ?,
         name_suffix_text = ?,
         letter_header = ?,
         letter_footer = ?,
         signature_text = ?,
         color_hex = ?,
         bank_name_cipher = ?,
         iban_cipher = ?,
         default_agenda_view = ?,
         visible_calendars = ?,
         default_service = COALESCE(?, default_service),
         invoice_mentions = ?,
         include_free_consultations = ?,
         show_consultation_hour = ?
     WHERE id = ?`
  ).run(
    username,
    payload.lastName.trim(),
    payload.firstName.trim(),
    payload.email.trim(),
    payload.mobilePhone.trim(),
    payload.country.trim() || 'France',
    payload.siret.trim(),
    payload.adeliCode.trim(),
    payload.rppsCode.trim(),
    payload.apeNafCode.trim(),
    payload.nameSuffixText.trim(),
    payload.letterHeader.trim(),
    payload.letterFooter.trim(),
    payload.signatureText.trim(),
    payload.colorHex.trim() || '#4d92d1',
    payload.bankName.trim() ? encryptSensitiveField(payload.bankName.trim()) : '',
    payload.iban.trim() ? encryptSensitiveField(payload.iban.trim()) : '',
    payload.defaultAgendaView.trim() || 'Semaine',
    payload.visibleCalendars.trim() || 'Tous les calendriers',
    payload.defaultService?.trim() || null,
    payload.invoiceMentions.trim(),
    payload.includeFreeConsultations ? 1 : 0,
    payload.showConsultationHour ? 1 : 0,
    req.user.sub
  );

  if (nextPassword) {
    const passwordHash = await argon2.hash(nextPassword, {
      type: argon2.argon2id,
      memoryCost: 2 ** 16,
      timeCost: 3,
      parallelism: 1
    });

    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(passwordHash, req.user.sub);
    // Mot de passe changé : toutes les sessions du compte sont fermées, celle-ci est remplacée ;
    // les jetons de l'extension Doctolib sont révoqués.
    sessions.revokeAllForUser(req.user.sub);
    revokeUserTokens(req.user.sub);

    // Re-issue session cookie so the new JWT no longer carries mcp=true
    const updatedUser = db.prepare('SELECT id, role, username, must_change_password FROM users WHERE id = ?').get(req.user.sub);
    if (updatedUser) {
      const newToken = signTokenForSession(updatedUser, false);
      const secureCookies = shouldUseSecureCookies(req);
      res.cookie(SESSION_COOKIE_NAME, newToken, buildSessionCookieOptions(false, secureCookies));
      res.cookie(CSRF_COOKIE_NAME, generateCsrfToken(), buildCsrfCookieOptions(false, secureCookies));
    }
  }

  writeAuditLog(req.user.sub, 'UPDATE', 'users', String(req.user.sub), {
    username,
    updatedPassword: Boolean(nextPassword)
  });

  return res.status(204).send();
});

app.put('/api/profile/agenda-preferences', authMiddleware, (req, res) => {
  const parsed = userAgendaPreferencesSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const preferences = saveUserAgendaPreferences(req.user.sub, parsed.data);
  writeAuditLog(req.user.sub, 'UPDATE', 'user_preference', String(req.user.sub), {});

  return res.json({ preferences });
});

// Widgets de l'accueil, dans l'ordre voulu par la personne. Le navigateur ignore ceux qu'il ne connait pas ;
// « chart:12 » est un graphique personnel des statistiques, recalcule avec les droits de qui regarde.
const homeColumnSchema = z.array(z.string().regex(/^(?:[a-z-]{1,40}|chart:\d{1,12})$/)).max(60);
const homeLayoutSchema = z.object({ main: homeColumnSchema, side: homeColumnSchema })
  .refine(({ main, side }) => new Set([...main, ...side]).size === main.length + side.length);

/** Disposition choisie, ou null : celle d'origine. @param {number} userId */
function readHomeLayout(userId) {
  try {
    const row = db.prepare('SELECT home_layout_json FROM user_preference WHERE user_id = ?').get(userId);
    return homeLayoutSchema.safeParse(JSON.parse(row?.home_layout_json ?? 'null')).data ?? null;
  } catch {
    return null;
  }
}

app.put('/api/profile/home-layout', authMiddleware, requirePermission('read-dashboard'), (req, res) => {
  const parsed = homeLayoutSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Disposition invalide' });
  }
  db.prepare(`INSERT INTO user_preference (user_id, home_layout_json) VALUES (?, ?)
              ON CONFLICT(user_id) DO UPDATE SET home_layout_json = excluded.home_layout_json, updated_at = CURRENT_TIMESTAMP`)
    .run(req.user.sub, JSON.stringify(parsed.data));
  writeAuditLog(req.user.sub, 'UPDATE', 'user_preference', String(req.user.sub), { homeLayout: true });
  return res.status(204).end();
});

/** Ce cabinet prend-il ses rendez-vous sur Doctolib ? @param {number} officeId */
function usesDoctolib(officeId) {
  return Boolean(db.prepare('SELECT uses_doctolib FROM offices WHERE id = ?').get(officeId)?.uses_doctolib);
}

app.get('/api/offices', authMiddleware, requirePermission('read-office-settings'), (req, res) => {
  const isGlobalOfficeAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  const scopedOfficeIds = getScopedOfficeOptions(req.userAccess, isGlobalOfficeAdmin)
    .map((office) => Number(office.id))
    .filter((id) => Number.isInteger(id) && id > 0);

  if (!isGlobalOfficeAdmin && scopedOfficeIds.length === 0) {
    return res.json({ offices: [] });
  }

  const selectOfficesSql = `
    SELECT id, name, default_session_duration_minutes as defaultSessionDurationMinutes, country, devise,
           invoice_number_format as invoiceNumberFormat, invoice_numbering_configuration as invoiceNumberingConfiguration,
           invoice_show_insurance_fields as invoiceShowInsuranceFields, invoice_hide_vat_mention as invoiceHideVatMention, invoice_color as invoiceColor,
           address_line1 as addressLine1, address_line2 as addressLine2,
           postal_code as postalCode, city, phone_mobile as phoneMobile,
           phone_landline as phoneLandline, phone_fax as phoneFax, email, website,
           vat_number as vatNumber, logo_data as logoData, opening_hours_json as openingHoursJson,
           consultation_profiles_json as consultationProfilesJson,
           payment_reminder_letter_title as paymentReminderLetterTitle,
           payment_reminder_letter_content as paymentReminderLetterContent,
           patient_letters_json as patientLettersJson, uses_doctolib as usesDoctolib,
           is_active as isActive,
           display_order as displayOrder, created_at as createdAt, updated_at as updatedAt
    FROM offices`;

  let offices = [];
  if (isGlobalOfficeAdmin) {
    offices = db.prepare(`${selectOfficesSql} ORDER BY display_order ASC, created_at DESC`).all() || [];
  } else {
    const placeholders = scopedOfficeIds.map(() => '?').join(', ');
    offices = db.prepare(`${selectOfficesSql} WHERE id IN (${placeholders}) ORDER BY display_order ASC, created_at DESC`).all(...scopedOfficeIds) || [];
  }
  
  return res.json({
    offices: offices.map(mapOfficeRow)
  });
});

app.post('/api/offices', authMiddleware, requirePermission('create-office'), parseLargeBody, (req, res) => {
  if (!isApplicationSuperAdmin(req.userAccess)) {
    writeAuthSecurityLog(req, 'authorization_denied', {
      userId: req.user.sub,
      permissionId: 'create-office',
      reason: 'application_super_admin_required'
    });
    return res.status(403).json({ message: 'Acces reserve aux super administrateurs application' });
  }

  const {
    name,
    defaultSessionDurationMinutes,
    country,
    devise,
    invoiceNumberFormat,
    numberingConfiguration,
    alwaysShowSocialSecurityAndMutuelle,
    hideVatMention,
    invoiceColor,
    addressLine1,
    addressLine2,
    postalCode,
    city,
    phoneMobile,
    phoneLandline,
    phoneFax,
    email,
    website,
    vatNumber,
    logoData,
    paymentReminderLetterTemplate,
    patientLetterTemplates,
    openingHours,
    consultationProfiles,
    officeUserDelegations,
    serviceTypes,
    paymentMethods
  } = req.body;
  
  if (!name || typeof name !== 'string') {
    return res.status(400).json({ message: 'Le nom du cabinet est obligatoire' });
  }

  const normalizedOpeningHours = normalizeOfficeOpeningHours(openingHours);
  const normalizedDefaultSessionDurationMinutes = normalizeOfficeDefaultSessionDurationMinutes(defaultSessionDurationMinutes);
  const normalizedCountry = String(country ?? '').trim() || 'France';
  const normalizedDevise = normalizeOfficeDevise(devise);
  const normalizedInvoiceNumberFormat = normalizeOfficeInvoiceNumberFormat(invoiceNumberFormat);
  const normalizedInvoiceNumberingConfiguration = normalizeOfficeInvoiceNumberingConfiguration(numberingConfiguration);
  const normalizedInvoiceShowInsuranceFields = alwaysShowSocialSecurityAndMutuelle ? 1 : 0;
  const normalizedInvoiceHideVatMention = hideVatMention ? 1 : 0;
  const normalizedConsultationProfiles = normalizeOfficeConsultationProfiles(consultationProfiles);
  const normalizedPaymentReminderLetterTitle = normalizeOfficeLetterTitle(
    paymentReminderLetterTemplate?.title ?? DEFAULT_PAYMENT_REMINDER_LETTER_TITLE
  );
  const normalizedPaymentReminderLetterContent = normalizeOfficeLetterContent(
    paymentReminderLetterTemplate?.content ?? DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT
  );
  const normalizedPatientLettersJson = JSON.stringify(normalizePatientLetterTemplates(patientLetterTemplates));

  try {
    const maxOrder = db.prepare(`SELECT MAX(display_order) as maxOrder FROM offices`).get() || {};
    const displayOrder = (maxOrder.maxOrder || 0) + 1;

    const insert = db.prepare(`
      INSERT INTO offices (name, default_session_duration_minutes, country, devise, invoice_number_format, invoice_numbering_configuration,
                           invoice_show_insurance_fields, invoice_hide_vat_mention, address_line1, address_line2, postal_code, city, phone_mobile,
                           phone_landline, phone_fax, email, website, vat_number, logo_data, opening_hours_json,
                           consultation_profiles_json, payment_reminder_letter_title, payment_reminder_letter_content,
                           patient_letters_json, display_order, invoice_color)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = insert.run(
      name, normalizedDefaultSessionDurationMinutes, normalizedCountry, normalizedDevise,
      normalizedInvoiceNumberFormat, normalizedInvoiceNumberingConfiguration, normalizedInvoiceShowInsuranceFields, normalizedInvoiceHideVatMention,
      addressLine1 || null, addressLine2 || null, postalCode || null, city || null,
      phoneMobile || null, phoneLandline || null, phoneFax || null, email || null,
      website || null, vatNumber || null, logoData || null, JSON.stringify(normalizedOpeningHours),
      JSON.stringify(normalizedConsultationProfiles),
      normalizedPaymentReminderLetterTitle,
      normalizedPaymentReminderLetterContent,
      normalizedPatientLettersJson,
      displayOrder,
      normalizeOfficeInvoiceColor(invoiceColor)
    );

    const createdOfficeId = Number(result.lastInsertRowid);
    replaceOfficeBusinessSettings(createdOfficeId, serviceTypes, paymentMethods);
    replaceOfficeUserDelegations(createdOfficeId, officeUserDelegations);
    closeSessionsAfterAccessChange(req, officeDelegationsByUser(createdOfficeId).keys());

    createLocalCalendarFromOffice(createdOfficeId, name);

    // Clean up the draft after successful creation
    db.prepare(
      `DELETE FROM draft
       WHERE user_id = ? AND flow_key = 'new_office'`
    ).run(req.user.sub);

    writeAuditLog(req.user.sub, 'CREATE', 'office', result.lastInsertRowid, {
      name, city, defaultSessionDurationMinutes: normalizedDefaultSessionDurationMinutes
    });

    const office = db.prepare(`
          SELECT id, name, default_session_duration_minutes as defaultSessionDurationMinutes, country, devise,
            invoice_number_format as invoiceNumberFormat, invoice_numbering_configuration as invoiceNumberingConfiguration,
            invoice_show_insurance_fields as invoiceShowInsuranceFields, invoice_hide_vat_mention as invoiceHideVatMention, invoice_color as invoiceColor,
            address_line1 as addressLine1, address_line2 as addressLine2,
             postal_code as postalCode, city, phone_mobile as phoneMobile,
             phone_landline as phoneLandline, phone_fax as phoneFax, email, website,
             vat_number as vatNumber, logo_data as logoData, opening_hours_json as openingHoursJson,
             consultation_profiles_json as consultationProfilesJson,
             payment_reminder_letter_title as paymentReminderLetterTitle,
             payment_reminder_letter_content as paymentReminderLetterContent,
             patient_letters_json as patientLettersJson, uses_doctolib as usesDoctolib,
             is_active as isActive,
             display_order as displayOrder, created_at as createdAt, updated_at as updatedAt
      FROM offices WHERE id = ?
    `).get(result.lastInsertRowid);

    return res.json({ office: mapOfficeRow(office) });
  } catch (err) {
    console.error('Error creating office:', err);
    return res.status(500).json({ message: 'Erreur lors de la création du cabinet' });
  }
});

app.put('/api/offices/:id', authMiddleware, requirePermission('update-office-settings'), parseLargeBody, (req, res) => {
  const officeId = Number(req.params.id);

  if (!Number.isInteger(officeId) || officeId <= 0) {
    return res.status(400).json({ message: 'ID de cabinet invalide' });
  }

  const isGlobalOfficeAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  if (!isGlobalOfficeAdmin) {
    const scopedOfficeIds = new Set(
      getScopedOfficeOptions(req.userAccess, false)
        .map((office) => Number(office.id))
        .filter((id) => Number.isInteger(id) && id > 0)
    );

    if (!scopedOfficeIds.has(officeId)) {
      writeAuthSecurityLog(req, 'authorization_denied', {
        userId: req.user.sub,
        permissionId: 'update-office-settings',
        officeId,
        reason: 'office_scope_denied'
      });
      return res.status(403).json({ message: 'Acces interdit a ce cabinet' });
    }
  }

  const {
    name,
    defaultSessionDurationMinutes,
    country,
    devise,
    invoiceNumberFormat,
    numberingConfiguration,
    alwaysShowSocialSecurityAndMutuelle,
    hideVatMention,
    invoiceColor,
    addressLine1,
    addressLine2,
    postalCode,
    city,
    phoneMobile,
    phoneLandline,
    phoneFax,
    email,
    website,
    vatNumber,
    logoData,
    paymentReminderLetterTemplate,
    patientLetterTemplates,
    openingHours,
    consultationProfiles,
    officeUserDelegations,
    serviceTypes,
    paymentMethods,
    usesDoctolib: requestedUsesDoctolib,
    isActive
  } = req.body;

  if (!name || typeof name !== 'string') {
    return res.status(400).json({ message: 'Le nom du cabinet est obligatoire' });
  }

  // Les délégations passent aussi par cet enregistrement : mêmes règles que les routes dédiées.
  // Sans le champ, elles restent telles quelles (avant, elles étaient toutes effacées).
  const updatesDelegations = officeUserDelegations !== undefined;
  const nextDelegations = updatesDelegations ? normalizeOfficeUserDelegationsPayload(officeId, officeUserDelegations) : [];
  const keptUserIds = new Set(nextDelegations.map((delegation) => Number(delegation.userId)));
  const removedUserIds = updatesDelegations
    ? db.prepare('SELECT user_id FROM office_user_delegations WHERE office_id = ?').all(officeId)
      .map((row) => Number(row.user_id)).filter((userId) => !keptUserIds.has(userId))
    : [];
  const forbiddenDelegation = describeForbiddenDelegation(req.userAccess, officeId, nextDelegations, { removedUserIds });
  if (forbiddenDelegation) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, officeId, reason: 'delegation_denied' });
    return res.status(403).json({ message: forbiddenDelegation });
  }

  const normalizedOpeningHours = normalizeOfficeOpeningHours(openingHours);
  const normalizedDefaultSessionDurationMinutes = normalizeOfficeDefaultSessionDurationMinutes(defaultSessionDurationMinutes);
  const normalizedCountry = String(country ?? '').trim() || 'France';
  const normalizedDevise = normalizeOfficeDevise(devise);
  const normalizedInvoiceNumberFormat = normalizeOfficeInvoiceNumberFormat(invoiceNumberFormat);
  const normalizedInvoiceNumberingConfiguration = normalizeOfficeInvoiceNumberingConfiguration(numberingConfiguration);
  const normalizedInvoiceShowInsuranceFields = alwaysShowSocialSecurityAndMutuelle ? 1 : 0;
  const normalizedInvoiceHideVatMention = hideVatMention ? 1 : 0;
  const normalizedConsultationProfiles = normalizeOfficeConsultationProfiles(consultationProfiles);
  // Sans le champ, le réglage reste tel quel.
  const previousUsesDoctolib = usesDoctolib(officeId);
  const nextUsesDoctolib = typeof requestedUsesDoctolib === 'boolean' ? requestedUsesDoctolib : previousUsesDoctolib;
  const normalizedPaymentReminderLetterTitle = normalizeOfficeLetterTitle(paymentReminderLetterTemplate?.title);
  const normalizedPaymentReminderLetterContent = normalizeOfficeLetterContent(paymentReminderLetterTemplate?.content);
  const normalizedPatientLettersJson = JSON.stringify(normalizePatientLetterTemplates(patientLetterTemplates));

  try {
    const update = db.prepare(`
      UPDATE offices
        SET name = ?, default_session_duration_minutes = ?, country = ?, devise = ?, invoice_number_format = ?,
          invoice_numbering_configuration = ?, invoice_show_insurance_fields = ?, invoice_hide_vat_mention = ?, address_line1 = ?, address_line2 = ?, postal_code = ?, city = ?,
          phone_mobile = ?, phone_landline = ?, phone_fax = ?, email = ?, website = ?,
          vat_number = ?, logo_data = ?, opening_hours_json = ?, consultation_profiles_json = ?,
          payment_reminder_letter_title = ?, payment_reminder_letter_content = ?,
          patient_letters_json = ?, uses_doctolib = ?, invoice_color = coalesce(?, invoice_color),
          is_active = coalesce(?, is_active), updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

    update.run(
      name, normalizedDefaultSessionDurationMinutes, normalizedCountry, normalizedDevise,
      normalizedInvoiceNumberFormat, normalizedInvoiceNumberingConfiguration, normalizedInvoiceShowInsuranceFields, normalizedInvoiceHideVatMention,
      addressLine1 || null, addressLine2 || null, postalCode || null, city || null,
      phoneMobile || null, phoneLandline || null, phoneFax || null, email || null,
      website || null, vatNumber || null, logoData || null, JSON.stringify(normalizedOpeningHours),
      JSON.stringify(normalizedConsultationProfiles),
      normalizedPaymentReminderLetterTitle,
      normalizedPaymentReminderLetterContent,
      normalizedPatientLettersJson, nextUsesDoctolib ? 1 : 0,
      // Sans le champ, la couleur reste telle quelle.
      invoiceColor === undefined ? null : normalizeOfficeInvoiceColor(invoiceColor),
      // Sans le champ, l'état du cabinet reste tel quel (l'écran ne l'envoie pas).
      isActive === undefined ? null : isActive ? 1 : 0,
      officeId
    );

    replaceOfficeBusinessSettings(officeId, serviceTypes, paymentMethods);
    if (updatesDelegations) {
      const delegationsBefore = officeDelegationsByUser(officeId);
      replaceOfficeUserDelegations(officeId, officeUserDelegations);
      closeSessionsAfterAccessChange(req, changedDelegationUserIds(delegationsBefore, officeDelegationsByUser(officeId)));
    }

    writeAuditLog(req.user.sub, 'UPDATE', 'office', officeId, {
      ...(nextUsesDoctolib !== previousUsesDoctolib ? { 'rendez-vous sur Doctolib': nextUsesDoctolib ? 'oui' : 'non' } : {}),
      name, city, defaultSessionDurationMinutes: normalizedDefaultSessionDurationMinutes
    });

    const office = db.prepare(`
          SELECT id, name, default_session_duration_minutes as defaultSessionDurationMinutes, country, devise,
            invoice_number_format as invoiceNumberFormat, invoice_numbering_configuration as invoiceNumberingConfiguration,
            invoice_show_insurance_fields as invoiceShowInsuranceFields, invoice_hide_vat_mention as invoiceHideVatMention, invoice_color as invoiceColor,
            address_line1 as addressLine1, address_line2 as addressLine2,
             postal_code as postalCode, city, phone_mobile as phoneMobile,
             phone_landline as phoneLandline, phone_fax as phoneFax, email, website,
             vat_number as vatNumber, logo_data as logoData, opening_hours_json as openingHoursJson,
                  consultation_profiles_json as consultationProfilesJson,
                  payment_reminder_letter_title as paymentReminderLetterTitle,
                  payment_reminder_letter_content as paymentReminderLetterContent,
                  patient_letters_json as patientLettersJson, uses_doctolib as usesDoctolib,
                  is_active as isActive,
             display_order as displayOrder, created_at as createdAt, updated_at as updatedAt
      FROM offices WHERE id = ?
    `).get(officeId);

    return res.json({ office: mapOfficeRow(office) });
  } catch (err) {
    console.error('Error updating office:', err);
    return res.status(500).json({ message: 'Erreur lors de la mise à jour du cabinet' });
  }
});

app.delete('/api/offices/:id', authMiddleware, requirePermission('delete-office'), (req, res) => {
  if (!isApplicationSuperAdmin(req.userAccess)) {
    writeAuthSecurityLog(req, 'authorization_denied', {
      userId: req.user.sub,
      permissionId: 'delete-office',
      officeId: Number(req.params.id),
      reason: 'application_super_admin_required'
    });
    return res.status(403).json({ message: 'Acces reserve aux super administrateurs application' });
  }

  const officeId = Number(req.params.id);

  if (!Number.isInteger(officeId) || officeId <= 0) {
    return res.status(400).json({ message: 'ID de cabinet invalide' });
  }

  const isGlobalOfficeAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  if (!isGlobalOfficeAdmin) {
    const scopedOfficeIds = new Set(
      getScopedOfficeOptions(req.userAccess, false)
        .map((office) => Number(office.id))
        .filter((id) => Number.isInteger(id) && id > 0)
    );

    if (!scopedOfficeIds.has(officeId)) {
      writeAuthSecurityLog(req, 'authorization_denied', {
        userId: req.user.sub,
        permissionId: 'delete-office',
        officeId,
        reason: 'office_scope_denied'
      });
      return res.status(403).json({ message: 'Acces interdit a ce cabinet' });
    }
  }

  try {
    const existing = db.prepare('SELECT id FROM offices WHERE id = ?').get(officeId);
    if (!existing) {
      return res.status(404).json({ message: 'Cabinet introuvable' });
    }

    // Supprimer un cabinet détache ses données (elles deviendraient visibles par tous) ou les efface
    // (répertoire) : refusé tant qu'il en a, et toujours pour le dernier cabinet.
    const blocking = describeOfficeDeletionBlockers(officeId);
    if (blocking) {
      return res.status(409).json({ message: blocking });
    }

    db.transaction(() => {
      db.prepare('DELETE FROM service_types WHERE office_id = ?').run(officeId);
      db.prepare('DELETE FROM payment_methods WHERE office_id = ?').run(officeId);
      db.prepare(`DELETE FROM offices WHERE id = ?`).run(officeId);
    })();
    writeAuditLog(req.user.sub, 'DELETE', 'office', officeId, {});

    return res.json({ message: 'Cabinet supprimé' });
  } catch (err) {
    console.error('Error deleting office:', err);
    return res.status(500).json({ message: 'Erreur lors de la suppression du cabinet' });
  }
});

app.post('/api/offices/reorder', authMiddleware, requirePermission('reorder-offices'), (req, res) => {
  const { officeIds } = req.body;
  if (!Array.isArray(officeIds)) {
    return res.status(400).json({ message: 'officeIds doit être un tableau' });
  }

  const isGlobalOfficeAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  if (!isGlobalOfficeAdmin) {
    writeAuthSecurityLog(req, 'authorization_denied', {
      userId: req.user.sub,
      permissionId: 'reorder-offices',
      reason: 'global_admin_required'
    });
    return res.status(403).json({ message: 'Reorganisation reservee aux administrateurs globaux' });
  }

  try {
    const updateOrder = db.prepare(`UPDATE offices SET display_order = ? WHERE id = ?`);
    officeIds.forEach((id, index) => {
      updateOrder.run(index, id);
    });

    writeAuditLog(req.user.sub, 'UPDATE', 'office-order', 0, { count: officeIds.length });

    const offices = db.prepare(`
          SELECT id, name, default_session_duration_minutes as defaultSessionDurationMinutes, country, devise,
            invoice_number_format as invoiceNumberFormat, invoice_numbering_configuration as invoiceNumberingConfiguration,
            invoice_show_insurance_fields as invoiceShowInsuranceFields, invoice_hide_vat_mention as invoiceHideVatMention, invoice_color as invoiceColor,
            address_line1 as addressLine1, address_line2 as addressLine2,
             postal_code as postalCode, city, phone_mobile as phoneMobile,
             phone_landline as phoneLandline, phone_fax as phoneFax, email, website,
             siret, adeli_code as adeliCode, rpps_code as rppsCode, ape_naf_code as apeNafCode,
             vat_number as vatNumber, logo_data as logoData, opening_hours_json as openingHoursJson,
             consultation_profiles_json as consultationProfilesJson, uses_doctolib as usesDoctolib, is_active as isActive,
             display_order as displayOrder, created_at as createdAt, updated_at as updatedAt
      FROM offices ORDER BY display_order ASC
    `).all() || [];

    return res.json({
      offices: offices.map(mapOfficeRow)
    });
  } catch (err) {
    console.error('Error reordering offices:', err);
    return res.status(500).json({ message: 'Erreur lors de la réorganisation' });
  }
});

// ---- Delegation CRUD routes ----

/**
 * Rôle, profil ou délégation changés : les sessions de ces personnes sont fermées, pour qu'aucune ne
 * garde les droits d'avant (la session en cours de la personne qui agit reste ouverte).
 * @param {any} req @param {Iterable<number>} userIds
 */
function closeSessionsAfterAccessChange(req, userIds) {
  for (const userId of new Set([...userIds].map(Number))) {
    sessions.revokeAllForUser(userId, userId === Number(req.user.sub) ? req.user.sid : undefined);
  }
}

/** Délégations d'un cabinet, par personne. @param {number} officeId @returns {Map<number, string>} */
function officeDelegationsByUser(officeId) {
  return new Map(db.prepare('SELECT user_id, profile_id FROM office_user_delegations WHERE office_id = ?').all(officeId)
    .map((row) => [Number(row.user_id), String(row.profile_id)]));
}

/** Personnes dont la délégation a été ajoutée, changée ou retirée. @param {Map<number, string>} before @param {Map<number, string>} after */
function changedDelegationUserIds(before, after) {
  return [...new Set([...before.keys(), ...after.keys()])].filter((userId) => before.get(userId) !== after.get(userId));
}

function checkOfficeScopeOrRespond(req, res, officeId, permissionId) {
  const isGlobalOfficeAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  if (isGlobalOfficeAdmin) {
    return true;
  }

  const scopedOfficeIds = new Set(
    getScopedOfficeOptions(req.userAccess, false)
      .map((office) => Number(office.id))
      .filter((id) => Number.isInteger(id) && id > 0)
  );

  if (!scopedOfficeIds.has(officeId)) {
    writeAuthSecurityLog(req, 'authorization_denied', {
      userId: req.user.sub,
      permissionId,
      officeId,
      reason: 'office_scope_denied'
    });
    res.status(403).json({ message: 'Acces interdit a ce cabinet' });
    return false;
  }

  return true;
}

/**
 * Vrai si la grille `rights` donne un droit que la personne qui agit n'a pas dans ce cabinet.
 * @param {any} actorAccess @param {number} officeId @param {any} rights
 */
function grantsMoreThanActorInOffice(actorAccess, officeId, rights) {
  const actorRights = getOfficeRights(actorAccess, officeId);
  return Object.values(normalizeAccessRights(rights, false)).some((domainRights) =>
    Object.entries(domainRights).some(([permissionId, enabled]) => enabled && !hasPermission(actorRights, permissionId)));
}

/**
 * Vrai si cette personne a, dans ce cabinet, un droit que la personne qui agit n'y a pas (ou si elle
 * est super administrateur global) : sa délégation ne se touche pas.
 * @param {any} actorAccess @param {number} officeId @param {number} userId
 */
function outranksActorInOffice(actorAccess, officeId, userId) {
  const target = getUserAccessContext(Number(userId));
  if (!target) {
    return false;
  }
  if (isApplicationSuperAdmin(target)) {
    return true;
  }
  return target.officeIds.includes(officeId) && grantsMoreThanActorInOffice(actorAccess, officeId, getOfficeRights(target, officeId));
}

/**
 * Délégations qu'une personne qui n'est pas super administrateur global ne peut pas accorder,
 * modifier ni retirer dans ce cabinet : la sienne, le profil super administrateur, un profil qui
 * donne un droit qu'elle n'a pas dans CE cabinet, ou la délégation de quelqu'un qui y a plus de
 * droits qu'elle. Seules les délégations nouvelles, modifiées ou retirées sont contrôlées :
 * enregistrer un cabinet sans toucher à une délégation posée par un super administrateur reste possible.
 * @param {any} actorAccess contexte d'accès de la personne qui agit
 * @param {number} officeId
 * @param {Array<{ userId: number, profileId: string }>} delegations
 * @param {{ removedUserIds?: number[] }} [options] délégations retirées
 * @returns {string | null} le motif du refus, ou null
 */
function describeForbiddenDelegation(actorAccess, officeId, delegations, { removedUserIds = [] } = {}) {
  if (isApplicationSuperAdmin(actorAccess)) {
    return null;
  }
  const current = new Map(
    db.prepare('SELECT user_id, profile_id FROM office_user_delegations WHERE office_id = ?').all(officeId)
      .map((row) => [Number(row.user_id), String(row.profile_id)])
  );
  for (const userId of removedUserIds) {
    if (Number(userId) === Number(actorAccess?.id)) {
      return 'Vous ne pouvez pas modifier votre propre délégation : demandez-le à un super administrateur.';
    }
    if (outranksActorInOffice(actorAccess, officeId, userId)) {
      return 'Cette personne a plus de droits que vous dans ce cabinet : seul un super administrateur peut retirer sa délégation.';
    }
  }
  for (const { userId, profileId } of delegations) {
    if (current.get(Number(userId)) === profileId) {
      continue;
    }
    if (Number(userId) === Number(actorAccess?.id)) {
      return 'Vous ne pouvez pas modifier votre propre délégation : demandez-le à un super administrateur.';
    }
    if (profileId === SUPER_ADMIN_PROFILE_ID) {
      return 'Seul un super administrateur peut déléguer le profil Super Administrateur.';
    }
    if (outranksActorInOffice(actorAccess, officeId, userId)) {
      return 'Cette personne a plus de droits que vous dans ce cabinet : seul un super administrateur peut changer sa délégation.';
    }
    const profile = db.prepare('SELECT rights_json FROM access_profiles WHERE id = ?').get(profileId);
    let rights = {};
    try {
      rights = JSON.parse(profile?.rights_json ?? '{}');
    } catch {
      rights = {};
    }
    if (grantsMoreThanActorInOffice(actorAccess, officeId, rights)) {
      return 'Ce profil donne des droits que vous n\'avez pas vous-même dans ce cabinet : seul un super administrateur peut le déléguer.';
    }
  }
  return null;
}

app.get('/api/offices/:id/delegations', authMiddleware, requirePermission('read-office-settings'), (req, res) => {
  const officeId = Number(req.params.id);
  if (!Number.isInteger(officeId) || officeId <= 0) {
    return res.status(400).json({ message: 'ID de cabinet invalide' });
  }

  if (!checkOfficeScopeOrRespond(req, res, officeId, 'read-office-settings')) {
    return;
  }

  const office = db.prepare('SELECT id FROM offices WHERE id = ?').get(officeId);
  if (!office) {
    return res.status(404).json({ message: 'Cabinet introuvable' });
  }

  const delegations = readOfficeUserDelegations(officeId);
  return res.json({ delegations });
});

app.post('/api/offices/:id/delegations', authMiddleware, requirePermission('update-office-settings'), (req, res) => {
  const officeId = Number(req.params.id);
  if (!Number.isInteger(officeId) || officeId <= 0) {
    return res.status(400).json({ message: 'ID de cabinet invalide' });
  }

  if (!checkOfficeScopeOrRespond(req, res, officeId, 'update-office-settings')) {
    return;
  }

  const office = db.prepare('SELECT id FROM offices WHERE id = ?').get(officeId);
  if (!office) {
    return res.status(404).json({ message: 'Cabinet introuvable' });
  }

  const parsed = addOfficeDelegationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const { userId, profileId } = parsed.data;

  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  const profile = db.prepare('SELECT id FROM access_profiles WHERE id = ?').get(profileId);
  if (!profile) {
    return res.status(404).json({ message: 'Profil introuvable' });
  }

  const existing = db.prepare('SELECT 1 FROM office_user_delegations WHERE office_id = ? AND user_id = ?').get(officeId, userId);
  if (existing) {
    return res.status(409).json({ message: 'Cet utilisateur possède déjà une délégation dans ce cabinet' });
  }

  const forbiddenNew = describeForbiddenDelegation(req.userAccess, officeId, [{ userId, profileId }]);
  if (forbiddenNew) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, officeId, delegatedUserId: userId, profileId, reason: 'delegation_denied' });
    return res.status(403).json({ message: forbiddenNew });
  }

  try {
    db.prepare(
      'INSERT INTO office_user_delegations (office_id, user_id, profile_id) VALUES (?, ?, ?)'
    ).run(officeId, userId, profileId);
    closeSessionsAfterAccessChange(req, [userId]);

    writeAuditLog(req.user.sub, 'CREATE', 'office_user_delegations', officeId, { userId, profileId });

    const delegations = readOfficeUserDelegations(officeId);
    return res.status(201).json({ delegations });
  } catch (err) {
    console.error('Error adding office delegation:', err);
    return res.status(500).json({ message: 'Erreur lors de l\'ajout de la délégation' });
  }
});

app.put('/api/offices/:id/delegations/:userId', authMiddleware, requirePermission('update-office-settings'), (req, res) => {
  const officeId = Number(req.params.id);
  const userId = Number(req.params.userId);

  if (!Number.isInteger(officeId) || officeId <= 0 || !Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  if (!checkOfficeScopeOrRespond(req, res, officeId, 'update-office-settings')) {
    return;
  }

  const parsed = updateOfficeDelegationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const { profileId } = parsed.data;

  const profile = db.prepare('SELECT id FROM access_profiles WHERE id = ?').get(profileId);
  if (!profile) {
    return res.status(404).json({ message: 'Profil introuvable' });
  }

  const existing = db.prepare('SELECT 1 FROM office_user_delegations WHERE office_id = ? AND user_id = ?').get(officeId, userId);
  if (!existing) {
    return res.status(404).json({ message: 'Délégation introuvable' });
  }

  const forbiddenChange = describeForbiddenDelegation(req.userAccess, officeId, [{ userId, profileId }]);
  if (forbiddenChange) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, officeId, delegatedUserId: userId, profileId, reason: 'delegation_denied' });
    return res.status(403).json({ message: forbiddenChange });
  }

  try {
    db.prepare(
      'UPDATE office_user_delegations SET profile_id = ? WHERE office_id = ? AND user_id = ?'
    ).run(profileId, officeId, userId);
    closeSessionsAfterAccessChange(req, [userId]);

    writeAuditLog(req.user.sub, 'UPDATE', 'office_user_delegations', officeId, { userId, profileId });

    const delegations = readOfficeUserDelegations(officeId);
    return res.json({ delegations });
  } catch (err) {
    console.error('Error updating office delegation:', err);
    return res.status(500).json({ message: 'Erreur lors de la mise à jour de la délégation' });
  }
});

app.delete('/api/offices/:id/delegations/:userId', authMiddleware, requirePermission('update-office-settings'), (req, res) => {
  const officeId = Number(req.params.id);
  const userId = Number(req.params.userId);

  if (!Number.isInteger(officeId) || officeId <= 0 || !Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  if (!checkOfficeScopeOrRespond(req, res, officeId, 'update-office-settings')) {
    return;
  }

  const existing = db.prepare('SELECT 1 FROM office_user_delegations WHERE office_id = ? AND user_id = ?').get(officeId, userId);
  if (!existing) {
    return res.status(404).json({ message: 'Délégation introuvable' });
  }

  const forbiddenRemoval = describeForbiddenDelegation(req.userAccess, officeId, [], { removedUserIds: [userId] });
  if (forbiddenRemoval) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, officeId, delegatedUserId: userId, reason: 'delegation_denied' });
    return res.status(403).json({ message: forbiddenRemoval });
  }

  try {
    db.prepare('DELETE FROM office_user_delegations WHERE office_id = ? AND user_id = ?').run(officeId, userId);
    closeSessionsAfterAccessChange(req, [userId]);

    writeAuditLog(req.user.sub, 'DELETE', 'office_user_delegations', officeId, { userId });

    const delegations = readOfficeUserDelegations(officeId);
    return res.json({ delegations });
  } catch (err) {
    console.error('Error deleting office delegation:', err);
    return res.status(500).json({ message: 'Erreur lors de la suppression de la délégation' });
  }
});

app.get('/api/offices/:id/delegations/export', authMiddleware, requirePermission('read-office-settings'), (req, res) => {
  const officeId = Number(req.params.id);
  if (!Number.isInteger(officeId) || officeId <= 0) {
    return res.status(400).json({ message: 'ID de cabinet invalide' });
  }

  if (!checkOfficeScopeOrRespond(req, res, officeId, 'read-office-settings')) {
    return;
  }

  const office = db.prepare('SELECT id, name FROM offices WHERE id = ?').get(officeId);
  if (!office) {
    return res.status(404).json({ message: 'Cabinet introuvable' });
  }

  const delegations = readOfficeUserDelegations(officeId);

  const header = ['cabinet', 'utilisateur', 'profil'];
  const lines = [header.join(';')];
  for (const d of delegations) {
    lines.push([office.name, d.displayName, d.profileLabel].map((value) => serializeCsvCell(value, ';')).join(';'));
  }

  const officeName = String(office.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `delegations-${officeName || officeId}-${stamp}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  writeAuditLog(req.user.sub, 'EXPORT', 'office_user_delegations', officeId, { count: delegations.length });
  return res.status(200).send(`\uFEFF${lines.join('\n')}`);
});

app.get('/api/setup/status', (_req, res) => {
  // Offre hébergée : le cabinet est créé par l'hébergeur (server/scripts/provision-office.mjs),
  // l'interface ne propose jamais l'assistant de premier démarrage ni la saisie de la clé.
  // demoInstance : l'interface affiche alors le bandeau permanent « Instance de démonstration ».
  // Le champ n'apparaît que sur une démo : la réponse d'une instance réelle reste celle d'avant.
  const demo = isDemoInstance(db) ? { demoInstance: true } : {};
  if (deployment === 'hosted') {
    return res.json({ requiresSetup: false, hasEncryptionKey: true, ...demo });
  }
  const { requiresSetup } = getSetupStatusSnapshot();
  return res.json({ requiresSetup, hasEncryptionKey: !!rawDataKey, ...demo });
});

const DATA_IMPORT_PATIENTS_SHEET = 'Patients';
const DATA_IMPORT_CONTACTS_SHEET = 'Contacts';
const DATA_IMPORT_CONSULTATIONS_SHEET = 'Consultations';

const DATA_IMPORT_PATIENT_HEADERS = PATIENT_IMPORT_COLUMNS.map((column) => column.label);

const DATA_IMPORT_CONTACT_HEADERS = [
  'kind',
  'firstName',
  'lastName',
  'organization',
  'role',
  'email',
  'mobilePhone',
  'landlinePhone',
  'address1',
  'address2',
  'postalCode',
  'city',
  'country',
  'notes'
];

const DATA_IMPORT_CONSULTATION_HEADERS = [
  'patientLastName',
  'patientFirstName',
  'patientBirthDate',
  'startedAt',
  'practitioner',
  'title',
  'profile',
  'important',
  'heightCm',
  'weightKg',
  'evaBefore',
  'evaAfter',
  'motifMainHtml',
  'testsHtml',
  'schemaHtml',
  'treatmentsHtml',
  'remarksHtml'
];

const DATA_IMPORT_PATIENT_SAMPLE = Object.fromEntries(PATIENT_IMPORT_COLUMNS.map((column) => [column.label, column.sample]));

const DATA_IMPORT_CONTACT_SAMPLE = {
  kind: 'person',
  firstName: 'Paul',
  lastName: 'Martin',
  organization: '',
  role: 'Medecin traitant',
  email: 'paul.martin@example.com',
  mobilePhone: '0601020304',
  landlinePhone: '',
  address1: '20 avenue de la Gare',
  address2: '',
  postalCode: '44000',
  city: 'Nantes',
  country: 'France',
  notes: 'Correspondant principal'
};

const DATA_IMPORT_CONSULTATION_SAMPLE = {
  patientLastName: 'Durand',
  patientFirstName: 'Marie',
  patientBirthDate: '1990-05-14',
  startedAt: '2026-04-22T09:30:00.000Z',
  practitioner: 'Dr Lucas',
  title: 'Consultation de suivi',
  profile: 'Adulte',
  important: 'false',
  heightCm: '168',
  weightKg: '62',
  evaBefore: '6',
  evaAfter: '2',
  motifMainHtml: 'Lombalgie persistante',
  testsHtml: '',
  schemaHtml: '',
  treatmentsHtml: '',
  remarksHtml: 'Bonne evolution'
};

const dataImportPayloadSchema = z.object({
  officeId: z.number().int().positive(),
  format: z.enum(['csv', 'xlsx']),
  dataset: z.enum(['patients', 'directory-contacts', 'mixed']),
  fileName: z.string().trim().min(1).max(260),
  contentBase64: z.string().trim().min(1).max(60_000_000)
});

const DATA_IMPORT_ALLOWED_EXTENSIONS = {
  csv: ['.csv'],
  xlsx: ['.xlsx', '.xlsm', '.xlsb', '.xls']
};

const DATA_IMPORT_ALLOWED_MIME_TYPES = {
  csv: new Set(['text/csv', 'application/csv', 'application/vnd.ms-excel']),
  xlsx: new Set([
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel.sheet.macroenabled.12',
    'application/vnd.ms-excel.sheet.binary.macroenabled.12',
    'application/vnd.ms-excel'
  ])
};

function sanitizeSpreadsheetCellValue(value) {
  const raw = String(value ?? '');
  return /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
}

function serializeCsvCell(value, separator = ';') {
  const safe = sanitizeSpreadsheetCellValue(value);
  if (safe.includes(separator) || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function sanitizeSpreadsheetRecord(record, headers) {
  return headers.reduce((result, header) => {
    result[header] = sanitizeSpreadsheetCellValue(record?.[header]);
    return result;
  }, {});
}

function extractDataUrlMimeType(contentBase64) {
  const value = String(contentBase64 ?? '').trim();
  const match = value.match(/^data:([^;,\s]+)(?:;[^,]*)?,/i);
  if (!match) {
    return '';
  }
  return String(match[1] ?? '').trim().toLowerCase();
}

function validateDataImportFileMetadata(format, fileName, contentBase64) {
  const normalizedFormat = String(format ?? '').trim().toLowerCase();
  const extension = path.extname(String(fileName ?? '').trim().toLowerCase());
  const allowedExtensions = DATA_IMPORT_ALLOWED_EXTENSIONS[normalizedFormat] ?? [];
  if (!allowedExtensions.includes(extension)) {
    return `Extension de fichier invalide pour le format ${normalizedFormat.toUpperCase()}`;
  }

  const mimeType = extractDataUrlMimeType(contentBase64);
  if (!mimeType) {
    return null;
  }

  const allowedMimeTypes = DATA_IMPORT_ALLOWED_MIME_TYPES[normalizedFormat];
  if (!allowedMimeTypes || !allowedMimeTypes.has(mimeType)) {
    return `Type MIME invalide pour le format ${normalizedFormat.toUpperCase()}`;
  }

  return null;
}

function normalizeDataImportFieldName(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function getDataImportFieldValue(row, aliases) {
  if (!row || typeof row !== 'object') {
    return '';
  }

  const byNormalizedKey = new Map(
    Object.entries(row).map(([key, value]) => [normalizeDataImportFieldName(key), String(value ?? '').trim()])
  );

  for (const alias of aliases) {
    const value = byNormalizedKey.get(normalizeDataImportFieldName(alias));
    if (typeof value === 'string') {
      return value;
    }
  }

  return '';
}

function isDataImportRowEmpty(row) {
  return Object.values(row ?? {}).every((value) => String(value ?? '').trim() === '');
}

const ALLOWED_IMPORT_MIME_TYPES = new Map([
  ['csv', new Set(['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel'])],
  ['xlsx', new Set(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip', 'application/octet-stream'])]
]);

async function validateImportFileType(buffer, format, fileName) {
  const lowerName = String(fileName ?? '').toLowerCase();
  if (format === 'csv' && !lowerName.endsWith('.csv')) {
    throw Object.assign(new Error('Le fichier doit avoir l\'extension .csv pour ce format'), { statusCode: 400 });
  }
  if (format === 'xlsx' && !lowerName.endsWith('.xlsx')) {
    throw Object.assign(new Error('Le fichier doit avoir l\'extension .xlsx pour ce format'), { statusCode: 400 });
  }

  if (format === 'xlsx') {
    const detected = await fileTypeFromBuffer(buffer);
    const actualMime = detected?.mime ?? null;
    if (actualMime === null || !ALLOWED_IMPORT_MIME_TYPES.get('xlsx').has(actualMime)) {
      throw Object.assign(new Error(`Type de fichier non autorisé: ${actualMime ?? 'inconnu'}`), { statusCode: 415 });
    }
  }
}

async function parseDataImportWorkbook(buffer, format) {
  const workbook = new ExcelJS.Workbook();
  if (format === 'csv') {
    const csvText = buffer.toString('utf8');
    const text = csvText.startsWith('\uFEFF') ? csvText.slice(1) : csvText;
    await workbook.csv.read(Readable.from([text]), { parserOptions: { delimiter: detectCsvDelimiter(text) } });
  } else {
    // Contrôle les tailles décompressées (annoncées puis réelles) avant que exceljs ne décompresse tout.
    await assertZipExtractsWithinLimit(JSZip, buffer, { label: 'Fichier Excel' });
    await workbook.xlsx.load(buffer);
  }
  return workbook;
}

function worksheetToJsonRows(worksheet) {
  if (!worksheet) return [];
  let headers = null;
  const rows = [];
  worksheet.eachRow((row) => {
    const colCount = Math.max(row.cellCount, headers ? headers.length : 0);
    const cells = [];
    for (let col = 1; col <= colCount; col++) {
      const v = row.getCell(col).value;
      if (v === null || v === undefined) {
        cells.push('');
      } else if (v instanceof Date) {
        cells.push(v.toISOString().slice(0, 10));
      } else if (typeof v === 'object' && 'result' in v) {
        cells.push(String(v.result ?? ''));
      } else {
        cells.push(String(v));
      }
    }
    if (headers === null) {
      headers = cells;
      return;
    }
    const obj = {};
    headers.forEach((header, i) => { obj[header] = cells[i] ?? ''; });
    rows.push(obj);
  });
  return rows;
}

function getDataImportSheetRows(workbook, sheetName) {
  const worksheet = workbook.worksheets.find((ws) => ws.name.toLowerCase() === sheetName.toLowerCase());
  return worksheetToJsonRows(worksheet);
}

function getDataImportRows(workbook, dataset) {
  if (dataset === 'patients') {
    const patientRows = getDataImportSheetRows(workbook, DATA_IMPORT_PATIENTS_SHEET);
    const consultationRows = getDataImportSheetRows(workbook, DATA_IMPORT_CONSULTATIONS_SHEET);
    if (patientRows.length > 0) {
      return { patientRows, contactRows: [], consultationRows };
    }

    const fallback = workbook.worksheets[0] ? worksheetToJsonRows(workbook.worksheets[0]) : [];
    return { patientRows: fallback, contactRows: [], consultationRows };
  }

  if (dataset === 'directory-contacts') {
    const contactRows = getDataImportSheetRows(workbook, DATA_IMPORT_CONTACTS_SHEET);
    if (contactRows.length > 0) {
      return { patientRows: [], contactRows, consultationRows: [] };
    }

    const fallback = workbook.worksheets[0] ? worksheetToJsonRows(workbook.worksheets[0]) : [];
    return { patientRows: [], contactRows: fallback, consultationRows: [] };
  }

  return {
    patientRows: getDataImportSheetRows(workbook, DATA_IMPORT_PATIENTS_SHEET),
    contactRows: getDataImportSheetRows(workbook, DATA_IMPORT_CONTACTS_SHEET),
    consultationRows: getDataImportSheetRows(workbook, DATA_IMPORT_CONSULTATIONS_SHEET)
  };
}

function buildDataImportTemplateCsv(dataset) {
  if (dataset === 'directory-contacts') {
    return `${DATA_IMPORT_CONTACT_HEADERS.join(';')}\n${DATA_IMPORT_CONTACT_HEADERS.map((header) => serializeCsvCell(DATA_IMPORT_CONTACT_SAMPLE[header], ';')).join(';')}\n`;
  }

  // « ; » : séparateur des CSV d'Excel en français, qui ouvre ainsi le modèle en colonnes.
  return `${DATA_IMPORT_PATIENT_HEADERS.map((header) => serializeCsvCell(header, ';')).join(';')}\n${DATA_IMPORT_PATIENT_HEADERS.map((header) => serializeCsvCell(DATA_IMPORT_PATIENT_SAMPLE[header], ';')).join(';')}\n`;
}

async function buildDataImportTemplateWorkbook(dataset) {
  const workbook = new ExcelJS.Workbook();

  if (dataset !== 'directory-contacts') {
    const patientSheet = workbook.addWorksheet(DATA_IMPORT_PATIENTS_SHEET);
    patientSheet.addRow(DATA_IMPORT_PATIENT_HEADERS);
    patientSheet.addRow(DATA_IMPORT_PATIENT_HEADERS.map((h) => sanitizeSpreadsheetCellValue(DATA_IMPORT_PATIENT_SAMPLE[h])));

    const consultationSheet = workbook.addWorksheet(DATA_IMPORT_CONSULTATIONS_SHEET);
    consultationSheet.addRow(DATA_IMPORT_CONSULTATION_HEADERS);
    consultationSheet.addRow(DATA_IMPORT_CONSULTATION_HEADERS.map((h) => sanitizeSpreadsheetCellValue(DATA_IMPORT_CONSULTATION_SAMPLE[h])));
  }

  if (dataset !== 'patients') {
    const contactSheet = workbook.addWorksheet(DATA_IMPORT_CONTACTS_SHEET);
    contactSheet.addRow(DATA_IMPORT_CONTACT_HEADERS);
    contactSheet.addRow(DATA_IMPORT_CONTACT_HEADERS.map((h) => sanitizeSpreadsheetCellValue(DATA_IMPORT_CONTACT_SAMPLE[h])));
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}


function parseImportedNullableNumber(rawValue) {
  const value = String(rawValue ?? '').trim();
  if (!value) {
    return null;
  }

  const parsed = Number(value.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function parseImportedBoundedInt(rawValue, min, max, fallback) {
  const value = String(rawValue ?? '').trim();
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    return fallback;
  }

  if (parsed < min || parsed > max) {
    return fallback;
  }

  return parsed;
}

const DATA_CLEANUP_KINDS = new Set(['cities', 'banks', 'referred-by', 'primary-doctors']);

function normalizeCleanupKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

function titleCaseCleanupValue(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\b\p{L}/gu, (char) => char.toUpperCase());
}

function getDataCleanupItems(kind, allowedOfficeIds = []) {
  const normalizedKind = String(kind ?? '').trim();
  if (!DATA_CLEANUP_KINDS.has(normalizedKind)) {
    return [];
  }

  const scopedOfficeIds = [...new Set((Array.isArray(allowedOfficeIds) ? allowedOfficeIds : [])
    .map((officeId) => Number(officeId))
    .filter((officeId) => Number.isInteger(officeId) && officeId > 0))];
  if (scopedOfficeIds.length === 0) {
    return [];
  }

  const placeholders = scopedOfficeIds.map(() => '?').join(', ');

  if (normalizedKind === 'cities') {
    const rows = db
      .prepare(`SELECT cipher_medical_notes FROM patients WHERE is_deleted = 0 AND office_id IN (${placeholders})`)
      .all(...scopedOfficeIds);
    const grouped = new Map();

    for (const row of rows) {
      const notes = parsePatientNotesFromCipher(row.cipher_medical_notes);
      const city = String(notes.city ?? '').trim();
      const postalCode = String(notes.postalCode ?? '').trim();
      if (!city && !postalCode) {
        continue;
      }

      const key = `${normalizeCleanupKey(city)}|${normalizeCleanupKey(postalCode)}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        grouped.set(key, {
          key,
          count: 1,
          value: city,
          postalCode
        });
      }
    }

    return Array.from(grouped.values())
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'fr', { sensitivity: 'base' }));
  }

  if (normalizedKind === 'banks') {
    const grouped = new Map();
    const sources = [
      db
        .prepare(
          `SELECT u.bank_name_cipher AS value
           FROM users u
           WHERE u.bank_name_cipher <> ''
             AND (
               u.office_id IN (${placeholders})
               OR EXISTS (SELECT 1 FROM user_offices uo WHERE uo.user_id = u.id AND uo.office_id IN (${placeholders}))
             )`
        )
        .all(...scopedOfficeIds, ...scopedOfficeIds),
      db
        .prepare(
          `SELECT ip.bank_name_cipher AS value
           FROM invoice_payments ip
           INNER JOIN invoices i ON i.id = ip.invoice_id
           INNER JOIN patients p ON p.id = i.patient_id
           WHERE ip.bank_name_cipher <> ''
             AND p.office_id IN (${placeholders})`
        )
        .all(...scopedOfficeIds),
      db
        .prepare(
          `SELECT bank_name_cipher AS value
           FROM accounting_deposits
           WHERE bank_name_cipher <> ''
             AND office_id IN (${placeholders})`
        )
        .all(...scopedOfficeIds)
    ];

    for (const sourceRows of sources) {
      for (const row of sourceRows) {
        const value = safeDecryptField(String(row.value ?? '')).trim();
        if (!value) {
          continue;
        }
        const key = normalizeCleanupKey(value);
        const existing = grouped.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          grouped.set(key, { key, count: 1, value });
        }
      }
    }

    return Array.from(grouped.values())
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'fr', { sensitivity: 'base' }));
  }

  const notesRows = db
    .prepare(`SELECT cipher_medical_notes FROM patients WHERE is_deleted = 0 AND office_id IN (${placeholders})`)
    .all(...scopedOfficeIds);
  const grouped = new Map();
  const noteKey = normalizedKind === 'primary-doctors' ? 'primaryDoctor' : 'referredBy';

  for (const row of notesRows) {
    const notes = parsePatientNotesFromCipher(row.cipher_medical_notes);
    const value = String(notes[noteKey] ?? '').trim();
    if (!value) {
      continue;
    }
    const key = normalizeCleanupKey(value);
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(key, { key, count: 1, value });
    }
  }

  return Array.from(grouped.values())
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'fr', { sensitivity: 'base' }));
}

function applyDataCleanupChanges(kind, rawChanges, allowedOfficeIds = [], actorUserId = null) {
  const normalizedKind = String(kind ?? '').trim();
  if (!DATA_CLEANUP_KINDS.has(normalizedKind) || !Array.isArray(rawChanges)) {
    return 0;
  }

  const scopedOfficeIds = [...new Set((Array.isArray(allowedOfficeIds) ? allowedOfficeIds : [])
    .map((officeId) => Number(officeId))
    .filter((officeId) => Number.isInteger(officeId) && officeId > 0))];
  if (scopedOfficeIds.length === 0) {
    return 0;
  }

  const placeholders = scopedOfficeIds.map(() => '?').join(', ');

  const changes = rawChanges
    .map((item) => ({
      sourceValue: String(item?.sourceValue ?? '').trim(),
      replacementValue: String(item?.replacementValue ?? '').trim(),
      sourcePostalCode: String(item?.sourcePostalCode ?? '').trim(),
      replacementPostalCode: String(item?.replacementPostalCode ?? '').trim()
    }))
    .filter((item) => item.sourceValue.length > 0 && item.replacementValue.length > 0);

  if (changes.length === 0) {
    return 0;
  }

  let updatedCount = 0;

  if (normalizedKind === 'banks') {
    const scopedUsers = db.prepare(
      `SELECT id, bank_name_cipher FROM users
       WHERE (
         office_id IN (${placeholders})
         OR EXISTS (SELECT 1 FROM user_offices uo WHERE uo.user_id = users.id AND uo.office_id IN (${placeholders}))
       )`
    ).all(...scopedOfficeIds, ...scopedOfficeIds);

    const scopedPayments = db.prepare(
      `SELECT ip.id, ip.bank_name_cipher
       FROM invoice_payments ip
       INNER JOIN invoices i ON i.id = ip.invoice_id
       INNER JOIN patients p ON p.id = i.patient_id
       WHERE ip.bank_name_cipher <> ''
         AND p.office_id IN (${placeholders})`
    ).all(...scopedOfficeIds);

    const scopedDeposits = db.prepare(
      `SELECT id, bank_name_cipher FROM accounting_deposits
       WHERE bank_name_cipher <> ''
         AND office_id IN (${placeholders})`
    ).all(...scopedOfficeIds);

    const updateUserBank = db.prepare(`UPDATE users SET bank_name_cipher = ? WHERE id = ?`);
    const updatePaymentBank = db.prepare(`UPDATE invoice_payments SET bank_name_cipher = ? WHERE id = ?`);
    const updateDepositBank = db.prepare(`UPDATE accounting_deposits SET bank_name_cipher = ? WHERE id = ?`);

    for (const change of changes) {
      const sourceKey = change.sourceValue.toLowerCase().trim();
      for (const user of scopedUsers) {
        if (safeDecryptField(user.bank_name_cipher).toLowerCase().trim() === sourceKey) {
          updateUserBank.run(encryptSensitiveField(change.replacementValue), user.id);
          updatedCount += 1;
        }
      }
      for (const payment of scopedPayments) {
        if (safeDecryptField(payment.bank_name_cipher).toLowerCase().trim() === sourceKey) {
          updatePaymentBank.run(encryptSensitiveField(change.replacementValue), payment.id);
          updatedCount += 1;
        }
      }
      for (const deposit of scopedDeposits) {
        if (safeDecryptField(deposit.bank_name_cipher).toLowerCase().trim() === sourceKey) {
          updateDepositBank.run(encryptSensitiveField(change.replacementValue), deposit.id);
          updatedCount += 1;
        }
      }
    }
  } else {
    const noteKey = normalizedKind === 'cities'
      ? 'city'
      : (normalizedKind === 'primary-doctors' ? 'primaryDoctor' : 'referredBy');

    const rows = db
      .prepare(`SELECT id, cipher_medical_notes FROM patients WHERE is_deleted = 0 AND office_id IN (${placeholders})`)
      .all(...scopedOfficeIds);
    const updateNotes = db.prepare(
      `UPDATE patients
       SET cipher_medical_notes = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    );

    for (const row of rows) {
      const notes = parsePatientNotesFromCipher(row.cipher_medical_notes);
      const currentValue = String(notes[noteKey] ?? '').trim();
      if (!currentValue) {
        continue;
      }

      let matched = null;
      for (const change of changes) {
        if (normalizeCleanupKey(currentValue) !== normalizeCleanupKey(change.sourceValue)) {
          continue;
        }

        if (normalizedKind === 'cities') {
          const currentPostalCode = String(notes.postalCode ?? '').trim();
          if (normalizeCleanupKey(currentPostalCode) !== normalizeCleanupKey(change.sourcePostalCode)) {
            continue;
          }
        }

        matched = change;
        break;
      }

      if (!matched) {
        continue;
      }

      const nextNotes = {
        ...notes,
        [noteKey]: matched.replacementValue
      };

      if (normalizedKind === 'cities' && matched.replacementPostalCode) {
        nextNotes.postalCode = matched.replacementPostalCode;
      }

      updateNotes.run(encryptSensitiveField(JSON.stringify(nextNotes)), Number(row.id));
      updatedCount += 1;
    }
  }

  if (updatedCount > 0) {
    const normalizedActorUserId = Number(actorUserId);
    const auditUserId = Number.isInteger(normalizedActorUserId) && normalizedActorUserId > 0
      ? normalizedActorUserId
      : null;

    writeAuditLog(auditUserId, 'UPDATE', 'data-cleanup', normalizedKind, {
      kind: normalizedKind,
      changedItems: changes.length,
      updatedCount
    });
  }

  return updatedCount;
}

app.get('/api/data-management/cleanup', authMiddleware, requirePermission('manage-data-cleanup'), (req, res) => {
  const kind = String(req.query.kind ?? '').trim();
  if (!DATA_CLEANUP_KINDS.has(kind)) {
    return res.status(400).json({ message: 'Type de nettoyage invalide' });
  }

  const allowedOfficeIds = getDataManagementScopedOfficeIds(req.userAccess);
  const items = getDataCleanupItems(kind, allowedOfficeIds);
  return res.json({ kind, items });
});

app.post('/api/data-management/cleanup/apply', authMiddleware, requirePermission('manage-data-cleanup'), (req, res) => {
  const kind = String(req.body?.kind ?? '').trim();
  const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];

  if (!DATA_CLEANUP_KINDS.has(kind)) {
    return res.status(400).json({ message: 'Type de nettoyage invalide' });
  }

  const allowedOfficeIds = getDataManagementScopedOfficeIds(req.userAccess);
  const updatedCount = applyDataCleanupChanges(kind, changes, allowedOfficeIds, req.user.sub);
  return res.json({ kind, updatedCount });
});

// Doublons de fiches patients : même prénom et même date de naissance, nom et ville proches.
app.get('/api/data-management/duplicates', authMiddleware, requirePermission('manage-data-cleanup'), (req, res) => {
  const officeIds = getDataManagementScopedOfficeIds(req.userAccess);
  if (officeIds.length === 0) return res.json({ groups: [] });
  const rows = db.prepare(
    `SELECT p.id, p.office_id, p.cipher_full_name, p.cipher_phone, p.cipher_medical_notes, p.sex, p.birth_date,
            p.last_visit, p.created_at, (SELECT COUNT(*) FROM consultations c WHERE c.patient_id = p.id) AS consultation_count
     FROM patients p
     WHERE p.is_deleted = 0 AND p.office_id IN (${officeIds.map(() => '?').join(', ')})`
  ).all(...officeIds);
  const people = new Map(rows.map((row) => {
    const fullName = decryptSensitiveField(row.cipher_full_name);
    const notes = parsePatientNotesFromCipher(row.cipher_medical_notes);
    const { lastName, firstName } = splitPatientName(fullName, notes);
    const phone = decryptSensitiveField(row.cipher_phone);
    return [row.id, {
      id: row.id, officeId: row.office_id, fullName, lastName, firstName,
      birthDate: row.birth_date ?? '',
      sex: row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne',
      city: String(notes.city ?? '').trim(), postalCode: String(notes.postalCode ?? '').trim(),
      mobilePhone: notes.mobilePhone ?? (phone !== 'Non renseigne' ? phone : ''), email: notes.email ?? '',
      consultationCount: Number(row.consultation_count ?? 0),
      lastVisit: row.last_visit ? formatDateFr(row.last_visit) : '',
      createdAt: row.created_at ? formatDateFr(row.created_at) : ''
    }];
  }));
  const groups = findDuplicateGroups([...people.values()])
    .map(({ ids, missingCity }) => ({ missingCity, patients: ids.map((id) => { const { officeId, ...person } = people.get(id); return person; }) }))
    .sort((a, b) => a.patients[0].fullName.localeCompare(b.patients[0].fullName, 'fr', { sensitivity: 'base' }));
  return res.json({ groups });
});

// Fusion : séances, rendez-vous, factures, documents, avoirs, antécédents et liens de parenté des
// autres fiches passent sur la fiche gardée ; les autres fiches sont retirées (conservées en base, tracées).
// Les champs de la fiche gardée ont été choisis et enregistrés juste avant (PUT /api/patients/:id).
app.post('/api/data-management/duplicates/merge', authMiddleware, requirePermission('manage-data-cleanup'), (req, res) => {
  const keepId = Number(req.body?.keepId);
  const mergeIds = [...new Set((Array.isArray(req.body?.mergeIds) ? req.body.mergeIds : []).map(Number))];
  if (!Number.isInteger(keepId) || keepId <= 0 || mergeIds.length === 0 || mergeIds.length > 20
    || mergeIds.some((id) => !Number.isInteger(id) || id <= 0 || id === keepId)) {
    return res.status(400).json({ message: 'Fiches à fusionner invalides' });
  }
  const officeIds = new Set(getDataManagementScopedOfficeIds(req.userAccess));
  const ids = [keepId, ...mergeIds];
  const rows = db.prepare(`SELECT id, office_id, last_visit, cipher_full_name, cipher_medical_notes FROM patients WHERE is_deleted = 0 AND id IN (${ids.map(() => '?').join(', ')})`).all(...ids);
  if (rows.length !== ids.length || rows.some((row) => !officeIds.has(row.office_id))) {
    return res.status(404).json({ message: 'Fiche introuvable ou hors de vos cabinets' });
  }
  if (new Set(rows.map((row) => row.office_id)).size > 1) {
    return res.status(400).json({ message: 'Les fiches à fusionner doivent appartenir au même cabinet' });
  }
  if (ids.some((id) => isPatientProcessingRestricted(id))) {
    return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE });
  }
  const notesById = new Map(rows.map((row) => [row.id, parsePatientNotesFromCipher(row.cipher_medical_notes)]));
  // Fiches techniques (rendez-vous privés, éléments orphelins d'une reprise WebOsteo) : jamais fusionnées.
  if ([...notesById.values()].some((notes) => notes.systemPlaceholder || notes.webosteoOrphans)) {
    return res.status(400).json({ message: 'Cette fiche technique ne peut pas être fusionnée' });
  }
  // Nom illisible (reprise WebOsteo) : à nommer d'abord avec l'assistant de réconciliation.
  if (rows.some((row) => safeDecryptField(row.cipher_full_name).startsWith(UNDECIPHERED_NAME))) {
    return res.status(400).json({ message: 'Une fiche au nom illisible se nomme d\'abord avec l\'assistant de réconciliation WebOsteo' });
  }

  const placeholders = mergeIds.map(() => '?').join(', ');
  const lastVisit = rows.map((row) => row.last_visit).filter(Boolean).sort().pop();
  /** Nombre d'éléments déplacés par table, pour le journal (aucune donnée médicale). @type {Record<string, number>} */
  const moved = {};
  let duplicateAntecedents = 0;
  db.transaction(() => {
    for (const table of MERGE_MOVED_TABLES) {
      moved[table] = db.prepare(`UPDATE ${table} SET patient_id = ? WHERE patient_id IN (${placeholders})`).run(keepId, ...mergeIds).changes;
    }
    // Liens de parenté : repris sur la fiche gardée, sauf ceux entre les fiches fusionnées et ceux qu'elle a déjà.
    moved.patient_relations = db.prepare(
      `INSERT OR IGNORE INTO patient_relations (patient_id, related_patient_id, relation_cipher)
       SELECT ?, related_patient_id, relation_cipher FROM patient_relations
       WHERE patient_id IN (${placeholders}) AND related_patient_id <> ? AND related_patient_id NOT IN (${placeholders})`
    ).run(keepId, ...mergeIds, keepId, ...mergeIds).changes;
    db.prepare(
      `INSERT OR IGNORE INTO patient_relations (patient_id, related_patient_id, relation_cipher)
       SELECT patient_id, ?, relation_cipher FROM patient_relations
       WHERE related_patient_id IN (${placeholders}) AND patient_id <> ? AND patient_id NOT IN (${placeholders})`
    ).run(keepId, ...mergeIds, keepId, ...mergeIds);
    db.prepare(`DELETE FROM patient_relations WHERE patient_id IN (${placeholders}) OR related_patient_id IN (${placeholders})`).run(...mergeIds, ...mergeIds);
    // Antécédents : une liste encore seulement écrite dans la fiche est d'abord rangée en lignes,
    // puis ceux des autres fiches passent sur la fiche gardée, sans doublon exact (date, catégorie, description).
    const countAntecedents = db.prepare('SELECT COUNT(*) AS n FROM patient_antecedents WHERE patient_id = ?');
    for (const row of rows) {
      if (countAntecedents.get(row.id).n === 0) replacePatientAntecedents(row.id, String(notesById.get(row.id).medicalHistory ?? ''));
    }
    const antecedentKey = (/** @type {any} */ a) => [a.date_display, a.category, a.description].map((v) => safeDecryptField(v ?? '').trim()).join('\u0000');
    const keptAntecedents = new Set(db.prepare('SELECT date_display, category, description FROM patient_antecedents WHERE patient_id = ?').all(keepId).map(antecedentKey));
    const moveAntecedent = db.prepare('UPDATE patient_antecedents SET patient_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    moved.patient_antecedents = 0;
    for (const antecedent of db.prepare(`SELECT id, date_display, category, description FROM patient_antecedents WHERE patient_id IN (${placeholders}) ORDER BY id`).all(...mergeIds)) {
      const key = antecedentKey(antecedent);
      if (keptAntecedents.has(key)) { duplicateAntecedents += 1; continue; } // doublon : reste sur la fiche retirée, rien n'est effacé
      keptAntecedents.add(key);
      moved.patient_antecedents += moveAntecedent.run(keepId, antecedent.id).changes;
    }
    // Données cachées de la fiche : le lien vers WebOsteo des fiches retirées devient un alias de la fiche
    // gardée (un nouvel import « compléter » ne les recrée pas), et « décédé » n'est jamais perdu.
    const aliases = mergeIds.flatMap((id) => {
      const notes = notesById.get(id);
      return [notes.webosteoId, ...(Array.isArray(notes.webosteoAliases) ? notes.webosteoAliases : [])];
    }).map((value) => String(value ?? '').trim()).filter((value) => value && value !== String(notesById.get(keepId).webosteoId ?? ''));
    const deceased = mergeIds.some((id) => notesById.get(id).isDeceased);
    if (aliases.length || deceased) {
      // Lue à nouveau (la fiche vient d'être enregistrée) ; illisible, la fusion est annulée plutôt que la fiche vidée.
      const keptNotes = JSON.parse(decryptSensitiveField(db.prepare('SELECT cipher_medical_notes FROM patients WHERE id = ?').get(keepId).cipher_medical_notes));
      keptNotes.webosteoAliases = [...new Set([...(Array.isArray(keptNotes.webosteoAliases) ? keptNotes.webosteoAliases : []), ...aliases])];
      if (deceased) keptNotes.isDeceased = true;
      db.prepare('UPDATE patients SET cipher_medical_notes = ? WHERE id = ?').run(encryptSensitiveField(JSON.stringify(keptNotes)), keepId);
    }
    db.prepare(`UPDATE patients SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`).run(...mergeIds);
    if (lastVisit) updatePatientRetentionFields(keepId, lastVisit);
  })();

  writeAuditLog(req.user.sub, 'UPDATE', 'patient', String(keepId), { action: 'merge-duplicates', mergedPatientIds: mergeIds, moved, duplicateAntecedents });
  return res.json({ keepId, mergedIds: mergeIds, moved, duplicateAntecedents });
});

/**
 * Identifiants des patients que la personne a le droit de voir (accessiblePatientsCondition).
 * @param {any} access
 * @returns {Set<number>}
 */
function accessiblePatientIds(access) {
  const visible = accessiblePatientsCondition(access);
  return new Set(db.prepare(`SELECT id FROM patients WHERE ${visible.clause}`).all(...visible.params).map((row) => Number(row.id)));
}

app.get('/api/data-management/retention-status', authMiddleware, requirePermission('manage-data-rgpd'), (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const in30Days = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const rows = db.prepare(
    `SELECT id, retention_until
     FROM patients
     WHERE is_deleted = 0
       AND retention_until IS NOT NULL
       AND retention_until <= ?
     ORDER BY retention_until ASC`
  ).all(in30Days);
  // Seuls les dossiers des cabinets de la personne : ni listés, ni anonymisables au-delà.
  const visibleIds = accessiblePatientIds(req.userAccess);

  const expiringSoon = rows.filter((row) => visibleIds.has(Number(row.id))).map((row) => ({
    id: row.id,
    retentionUntil: row.retention_until,
    isExpired: row.retention_until < today
  }));

  // Dossiers deja echus, donc eligibles a l'anonymisation confirmee (apercu).
  const eligibleForAnonymization = getPatientsDueForAnonymization(today).filter((row) => visibleIds.has(row.id));

  writeAuditLog(req.user.sub, 'READ_LIST', 'data-management-retention', null, {
    count: expiringSoon.length,
    eligibleCount: eligibleForAnonymization.length
  });
  return res.json({ expiringSoon, eligibleForAnonymization });
});

// Anonymisation confirmee par lot : detruit (irreversible) uniquement les dossiers
// dont l'echeance est passee, parmi la liste explicite confirmee par l'utilisateur.
// Remplace l'ancienne anonymisation automatique non supervisee.
app.post('/api/data-management/anonymize-expired', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-rgpd'), (req, res) => {
  const patientIds = Array.isArray(req.body?.patientIds) ? req.body.patientIds : null;
  if (!patientIds || patientIds.length === 0) {
    return res.status(400).json({ message: 'Veuillez fournir la liste des dossiers a anonymiser.' });
  }
  if (patientIds.length > 1000) {
    return res.status(400).json({ message: 'Trop de dossiers dans une seule demande (maximum 1000).' });
  }

  const visibleIds = accessiblePatientIds(req.userAccess);
  if (patientIds.some((id) => !visibleIds.has(Number(id)))) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, permissionId: 'manage-data-rgpd', reason: 'patient_scope_denied' });
    return res.status(403).json({ message: 'Certains dossiers ne relèvent pas de vos cabinets : rien n\'a été anonymisé.' });
  }

  const result = anonymizeExpiredPatients(patientIds, req.user.sub);
  return res.status(200).json({
    anonymizedCount: result.anonymized.length,
    anonymized: result.anonymized,
    skipped: result.skipped
  });
});

app.get('/api/data-management/consent-status', authMiddleware, requirePermission('manage-data-rgpd'), (req, res) => {
  const rows = db.prepare(
    `SELECT id
     FROM patients
     WHERE is_deleted = 0
       AND consent_signed = 1
       AND consent_withdrawn_at IS NULL
       AND consent_form_version != ?
     ORDER BY id ASC`
  ).all(CURRENT_CONSENT_FORM_VERSION);

  const visibleIds = accessiblePatientIds(req.userAccess);
  const outdated = rows.filter((row) => visibleIds.has(Number(row.id))).map((row) => ({ id: row.id }));

  writeAuditLog(req.user.sub, 'READ_LIST', 'data-management-consent', null, { count: outdated.length, currentVersion: CURRENT_CONSENT_FORM_VERSION });
  return res.json({ outdated, currentVersion: CURRENT_CONSENT_FORM_VERSION });
});

app.get('/api/data-management/import-template', publicEndpointLimiter, authMiddleware, requirePermission('manage-data-import'), async (req, res) => {
  const format = String(req.query.format ?? 'csv').trim().toLowerCase();
  const dataset = String(req.query.dataset ?? 'patients').trim().toLowerCase();

  if (!['csv', 'xlsx'].includes(format)) {
    return res.status(400).json({ message: 'Format de template invalide' });
  }

  if (!['patients', 'directory-contacts', 'mixed'].includes(dataset)) {
    return res.status(400).json({ message: 'Jeu de donnees invalide' });
  }

  if (format === 'csv' && dataset === 'mixed') {
    return res.status(400).json({ message: 'Le mode mixte requiert un template XLSX multi-feuilles' });
  }

  if (format === 'csv') {
    const csvContent = buildDataImportTemplateCsv(dataset);
    const fileName = `osteosoft-template-${dataset}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(`\uFEFF${csvContent}`);
  }

  const workbookBuffer = await buildDataImportTemplateWorkbook(dataset);
  const fileName = `osteosoft-template-${dataset}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.status(200).send(workbookBuffer);
});

app.post('/api/data-management/import', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-import'), parseLargeBody, async (req, res) => {
  const parsed = dataImportPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload d\'import invalide' });
  }

  const payload = parsed.data;
  const metadataValidationError = validateDataImportFileMetadata(payload.format, payload.fileName, payload.contentBase64);
  if (metadataValidationError) {
    return res.status(400).json({ message: metadataValidationError });
  }

  const allowedOfficeIds = new Set(getDataManagementScopedOfficeIds(req.userAccess));

  if (!allowedOfficeIds.has(payload.officeId)) {
    return res.status(403).json({ message: 'Acces refuse au cabinet cible' });
  }

  const officeExists = db.prepare('SELECT id FROM offices WHERE id = ?').get(payload.officeId);
  if (!officeExists) {
    return res.status(404).json({ message: 'Cabinet cible introuvable' });
  }

  try {
    const normalizedBase64 = payload.contentBase64.includes(',')
      ? payload.contentBase64.slice(payload.contentBase64.indexOf(',') + 1)
      : payload.contentBase64;
    const fileBuffer = Buffer.from(normalizedBase64, 'base64');
    if (fileBuffer.length === 0) {
      return res.status(400).json({ message: 'Fichier importe vide ou invalide' });
    }
    await validateImportFileType(fileBuffer, payload.format, payload.fileName);
    const workbook = await parseDataImportWorkbook(fileBuffer, payload.format);
    const { patientRows, contactRows, consultationRows } = getDataImportRows(workbook, payload.dataset);

    const errors = [];
    let importedPatients = 0;
    let existingPatients = 0;
    let importedContacts = 0;
    let existingContacts = 0;
    let importedConsultations = 0;
    let skippedRows = 0;
    const importedPatientIdByKey = new Map();
    // Patients déjà dans le cabinet, par nom et date de naissance : un second import du même fichier
    // ne les recrée pas, et ses consultations se rattachent à eux.
    /** @type {Map<string, number>} */
    const existingPatientIdByKey = new Map();
    for (const patientRow of db
      .prepare('SELECT id, cipher_full_name, cipher_medical_notes, birth_date FROM patients WHERE is_deleted = 0 AND office_id = ?')
      .all(payload.officeId)) {
      const fullName = decryptSensitiveField(patientRow.cipher_full_name);
      if (!fullName.trim()) {
        continue;
      }
      let storedNotes = {};
      try { storedNotes = JSON.parse(decryptSensitiveField(patientRow.cipher_medical_notes)) ?? {}; } catch { storedNotes = {}; }
      const { lastName, firstName } = splitPatientName(fullName, storedNotes);
      const key = buildDataImportPatientKey(lastName, firstName, String(patientRow.birth_date ?? ''));
      if (!existingPatientIdByKey.has(key)) {
        existingPatientIdByKey.set(key, Number(patientRow.id));
      }
    }

    for (let index = 0; index < patientRows.length; index += 1) {
      const row = patientRows[index];
      const rowLabel = `Patients ligne ${index + 2}`;

      if (isDataImportRowEmpty(row)) {
        skippedRows += 1;
        continue;
      }

      const field = (/** @type {string} */ name) => readPatientImportField(row, name);
      const birthDateValue = normalizeImportedDate(field('birthDate'));
      if (birthDateValue === null) {
        errors.push({ row: rowLabel, message: `Date de naissance illisible (« ${field('birthDate')} ») : utilisez JJ/MM/AAAA` });
        skippedRows += 1;
        continue;
      }
      const childrenValue = field('childrenCount');
      const antecedents = parseImportedAntecedents(field('medicalHistory'));
      // Lignes d'antécédents hors format « date, type, description » : gardées en remarque.
      const remarks = [field('generalRemarks'), antecedents.unparsed.length ? `Antécédents : ${antecedents.unparsed.join(' ; ')}` : '']
        .filter(Boolean).join('\n');
      const patientPayload = {
        sex: normalizeImportedSexValue(field('sex')),
        lastName: field('lastName'),
        firstName: field('firstName'),
        birthDate: birthDateValue,
        mobilePhone: field('mobilePhone'),
        landlinePhone: field('landlinePhone'),
        email: field('email'),
        address1: field('address1'),
        address2: field('address2'),
        postalCode: field('postalCode'),
        city: field('city'),
        country: field('country') || 'France',
        maritalStatus: normalizeImportedMaritalStatusValue(field('maritalStatus')),
        childrenCount: childrenValue === '' ? 0 : Number(childrenValue),
        occupationOrSchool: field('occupationOrSchool'),
        hobbies: field('hobbies'),
        primaryDoctor: field('primaryDoctor'),
        socialSecurityNumber: field('socialSecurityNumber'),
        insuranceNumber: field('insuranceNumber'),
        referredBy: field('referredBy'),
        manualPreference: normalizeImportedManualPreferenceValue(field('manualPreference')),
        generalRemarks: remarks,
        relatedPeople: field('relatedPeople'),
        isDeceased: normalizeImportedBooleanValue(field('isDeceased')),
        // Consentement : seulement s'il est déclaré signé dans le fichier, jamais supposé (RGPD art. 7).
        consentSigned: normalizeImportedBooleanValue(field('consentSigned')),
        medicalHistory: antecedents.medicalHistory,
        consultationNote: '',
        consultationDocuments: []
      };

      const validated = createPatientSchema.safeParse(patientPayload);
      if (!validated.success) {
        const issue = validated.error.issues[0];
        const label = PATIENT_IMPORT_COLUMNS.find((column) => column.field === issue?.path?.[0])?.label;
        errors.push({ row: rowLabel, message: label ? `${label} : valeur manquante ou invalide` : (issue?.message ?? 'Donnees patient invalides') });
        skippedRows += 1;
        continue;
      }

      try {
        const patient = validated.data;
        const lastName = patient.lastName.trim();
        const firstName = patient.firstName.trim();
        const fullName = `${lastName} ${firstName}`.trim();
        const mobilePhone = patient.mobilePhone.trim();
        const landlinePhone = patient.landlinePhone.trim();
        const mainPhone = mobilePhone || landlinePhone || 'Non renseigne';

        const patientKey = buildDataImportPatientKey(lastName, firstName, patient.birthDate.trim());
        if (existingPatientIdByKey.has(patientKey) || importedPatientIdByKey.has(patientKey)) {
          existingPatients += 1;
          continue;
        }

        const normalizedRelatedPeople = formatRelatedPeople(parseRelatedPeople(patient.relatedPeople));

        const medicalRecord = {
          lastName,
          firstName,
          generalRemarks: patient.generalRemarks.trim(),
          medicalHistory: patient.medicalHistory.trim(),
          consultationNote: '',
          relatedPeople: normalizedRelatedPeople,
          mobilePhone,
          landlinePhone,
          email: patient.email.trim(),
          address1: patient.address1.trim(),
          address2: patient.address2.trim(),
          postalCode: patient.postalCode.trim(),
          city: patient.city.trim(),
          country: patient.country.trim() || 'France',
          maritalStatus: patient.maritalStatus,
          childrenCount: patient.childrenCount,
          occupationOrSchool: patient.occupationOrSchool.trim(),
          hobbies: patient.hobbies.trim(),
          primaryDoctor: patient.primaryDoctor.trim(),
          socialSecurityNumber: patient.socialSecurityNumber.trim(),
          insuranceNumber: patient.insuranceNumber.trim(),
          referredBy: patient.referredBy.trim(),
          manualPreference: normalizeManualPreference(patient.manualPreference),
          isDeceased: Boolean(patient.isDeceased)
        };

        const birthDate = patient.birthDate.trim();
        const retentionUntil = computePatientRetentionDate(birthDate || null);
        const inserted = db
          .prepare(
            `INSERT INTO patients
             (cipher_full_name, cipher_phone, cipher_medical_notes, sex, birth_date, marital_status, children_count, last_visit, consent_signed, consent_signed_at, consent_form_version, retention_until, office_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            encryptSensitiveField(fullName),
            encryptSensitiveField(mainPhone),
            encryptSensitiveField(JSON.stringify(medicalRecord)),
            patient.sex === 'Femme' ? 'F' : patient.sex === 'Homme' ? 'M' : 'Non renseigne',
            birthDate || null,
            patient.maritalStatus,
            patient.childrenCount,
            null,
            patient.consentSigned ? 1 : 0,
            patient.consentSigned ? new Date().toISOString() : null,
            CURRENT_CONSENT_FORM_VERSION,
            retentionUntil,
            payload.officeId
          );

        importedPatientIdByKey.set(patientKey, Number(inserted.lastInsertRowid));

        storeAntecedentTypes(extractAntecedentCategories(patient.medicalHistory));
        replacePatientAntecedents(Number(inserted.lastInsertRowid), patient.medicalHistory);
        addPrimaryDoctorToDirectory(medicalRecord.primaryDoctor, payload.officeId, req.user.sub);
        importedPatients += 1;
      } catch (error) {
        errors.push({ row: rowLabel, message: error instanceof Error ? error.message : 'Echec insertion patient' });
        skippedRows += 1;
      }
    }

    patientRelations.linkTextEntries({ patientIds: [...importedPatientIdByKey.values()] });
    const consultationPatientLookup = new Map([...existingPatientIdByKey, ...importedPatientIdByKey]);

    const findExistingConsultationCsv = db.prepare(
      'SELECT id FROM consultations WHERE patient_id = ? AND started_at = ? AND office_id = ?'
    );
    for (let index = 0; index < consultationRows.length; index += 1) {
      const row = consultationRows[index];
      const rowLabel = `Consultations ligne ${index + 2}`;

      if (isDataImportRowEmpty(row)) {
        skippedRows += 1;
        continue;
      }

      const patientLastName = getDataImportFieldValue(row, ['patientLastName', 'nomPatient', 'patientNom']);
      const patientFirstName = getDataImportFieldValue(row, ['patientFirstName', 'prenomPatient', 'patientPrenom']);
      const patientBirthDate = normalizeImportedDate(getDataImportFieldValue(row, ['patientBirthDate', 'dateNaissancePatient'])) ?? '';
      const startedAt = getDataImportFieldValue(row, ['startedAt', 'dateHeure', 'dateConsultation']);

      if (!patientLastName || !patientFirstName || !startedAt) {
        errors.push({ row: rowLabel, message: 'patientLastName, patientFirstName et startedAt sont obligatoires' });
        skippedRows += 1;
        continue;
      }

      const patientKey = buildDataImportPatientKey(patientLastName, patientFirstName, patientBirthDate);
      const patientId = consultationPatientLookup.get(patientKey);
      if (!Number.isInteger(patientId) || patientId <= 0) {
        errors.push({ row: rowLabel, message: 'Patient introuvable pour la consultation (nom/prenom/date de naissance)' });
        skippedRows += 1;
        continue;
      }

      const payloadConsultation = {
        startedAt,
        officeId: payload.officeId,
        practitioner: getDataImportFieldValue(row, ['practitioner', 'praticien']),
        title: getDataImportFieldValue(row, ['title', 'titre']),
        important: normalizeImportedBooleanValue(getDataImportFieldValue(row, ['important', 'importantFlag'])),
        heightCm: parseImportedNullableNumber(getDataImportFieldValue(row, ['heightCm', 'tailleCm'])),
        weightKg: parseImportedNullableNumber(getDataImportFieldValue(row, ['weightKg', 'poidsKg'])),
        evaBefore: parseImportedBoundedInt(getDataImportFieldValue(row, ['evaBefore', 'evaAvant']), 0, 10, 0),
        evaAfter: parseImportedBoundedInt(getDataImportFieldValue(row, ['evaAfter', 'evaApres']), 0, 10, 0),
        profile: getDataImportFieldValue(row, ['profile', 'profil']) || 'Adulte',
        reasonItems: [],
        motifMainHtml: getDataImportFieldValue(row, ['motifMainHtml', 'motif']),
        testsHtml: getDataImportFieldValue(row, ['testsHtml', 'tests']),
        schemaHtml: getDataImportFieldValue(row, ['schemaHtml', 'schema']),
        treatmentsHtml: getDataImportFieldValue(row, ['treatmentsHtml', 'traitements']),
        remarksHtml: getDataImportFieldValue(row, ['remarksHtml', 'remarques']),
        consultationDocuments: []
      };

      const validatedConsultation = createPatientConsultationSchema.safeParse(payloadConsultation);
      if (!validatedConsultation.success) {
        errors.push({ row: rowLabel, message: validatedConsultation.error.issues[0]?.message ?? 'Donnees consultation invalides' });
        skippedRows += 1;
        continue;
      }

      try {
        const consultation = validatedConsultation.data;

        // Idempotency: skip if this consultation was already imported
        const existingConsult = findExistingConsultationCsv.get(patientId, consultation.startedAt, payload.officeId);
        if (existingConsult) {
          continue;
        }

        const normalizedReasonItems = normalizeConsultationReasonItems(consultation.reasonItems);

        const inserted = db.prepare(
          `INSERT INTO consultations
            (patient_id, started_at, office_id, practitioner, user_id, title, important,
             height_cm, weight_kg, eva_before, eva_after, profile)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          patientId,
          consultation.startedAt,
          payload.officeId,
          consultation.practitioner.trim(),
          resolveUserIdFromPractitionerText(consultation.practitioner),
          encryptSensitiveField(consultation.title.trim()),
          consultation.important ? 1 : 0,
          consultation.heightCm,
          consultation.weightKg,
          consultation.evaBefore,
          consultation.evaAfter,
          consultation.profile.trim() || 'Adulte'
        );

        const consultationId = Number(inserted.lastInsertRowid);
        replaceConsultationReasonItems(consultationId, normalizedReasonItems);
        replaceConsultationSections(consultationId, {
          motifMainHtml: consultation.motifMainHtml,
          testsHtml: consultation.testsHtml,
          schemaHtml: consultation.schemaHtml,
          treatmentsHtml: consultation.treatmentsHtml,
          remarksHtml: consultation.remarksHtml
        });

        updatePatientRetentionFields(patientId, consultation.startedAt);
        importedConsultations += 1;
      } catch (error) {
        errors.push({ row: rowLabel, message: error instanceof Error ? error.message : 'Echec insertion consultation' });
        skippedRows += 1;
      }
    }

    for (let index = 0; index < contactRows.length; index += 1) {
      const row = contactRows[index];
      const rowLabel = `Contacts ligne ${index + 2}`;

      if (isDataImportRowEmpty(row)) {
        skippedRows += 1;
        continue;
      }

      const firstName = getDataImportFieldValue(row, ['firstName', 'firstname', 'prenom']);
      const lastName = getDataImportFieldValue(row, ['lastName', 'lastname', 'nom']);
      const organization = getDataImportFieldValue(row, ['organization', 'societe', 'organisation']);
      if (!firstName && !lastName && !organization) {
        errors.push({ row: rowLabel, message: 'Renseignez au moins un nom ou une organisation' });
        skippedRows += 1;
        continue;
      }

      const kindRaw = getDataImportFieldValue(row, ['kind', 'type']).toLowerCase();
      const kind = kindRaw === 'company' || kindRaw === 'societe' ? 'company' : 'person';
      const email = getDataImportFieldValue(row, ['email']).slice(0, 160);

      // Même contact déjà dans le répertoire du cabinet (un second import du même fichier) : pas recréé.
      const alreadyPresent = db.prepare(
        `SELECT id FROM directory_contacts
         WHERE office_id = ? AND lower(first_name) = lower(?) AND lower(last_name) = lower(?)
           AND lower(organization) = lower(?) AND lower(email) = lower(?) LIMIT 1`
      ).get(payload.officeId, firstName.slice(0, 120), lastName.slice(0, 120), organization.slice(0, 200), email);
      if (alreadyPresent) {
        existingContacts += 1;
        continue;
      }

      try {
        db
          .prepare(
            `INSERT INTO directory_contacts (
               office_id, kind, first_name, last_name, organization, role,
               email, mobile_phone, landline_phone,
               address_line1, address_line2, postal_code, city, country,
               notes, created_by, updated_by
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            payload.officeId,
            kind,
            firstName.slice(0, 120),
            lastName.slice(0, 120),
            organization.slice(0, 200),
            getDataImportFieldValue(row, ['role', 'fonction']).slice(0, 120),
            email,
            getDataImportFieldValue(row, ['mobilePhone', 'telephonePortable', 'portable']).slice(0, 50),
            getDataImportFieldValue(row, ['landlinePhone', 'telephoneFixe', 'fixe']).slice(0, 50),
            getDataImportFieldValue(row, ['address1', 'adresse1']).slice(0, 200),
            getDataImportFieldValue(row, ['address2', 'adresse2']).slice(0, 200),
            getDataImportFieldValue(row, ['postalCode', 'codePostal']).slice(0, 20),
            getDataImportFieldValue(row, ['city', 'ville']).slice(0, 120),
            (getDataImportFieldValue(row, ['country', 'pays']) || 'France').slice(0, 80),
            getDataImportFieldValue(row, ['notes', 'commentaires']).slice(0, 4000),
            req.user.sub,
            req.user.sub
          );
        importedContacts += 1;
      } catch (error) {
        errors.push({ row: rowLabel, message: error instanceof Error ? error.message : 'Echec insertion contact' });
        skippedRows += 1;
      }
    }

    writeAuditLog(req.user.sub, 'IMPORT', 'data-management', String(payload.officeId), {
      dataset: payload.dataset,
      format: payload.format,
      importedPatients,
      existingPatients,
      importedContacts,
      existingContacts,
      importedConsultations,
      skippedRows,
      errorCount: errors.length
    });

    return res.json({
      importedPatients,
      existingPatients,
      importedContacts,
      existingContacts,
      importedConsultations,
      skippedRows,
      errorCount: errors.length,
      errors: errors.slice(0, 100)
    });
  } catch (error) {
    const statusCode = error?.statusCode ?? 400;
    const message = error instanceof Error ? error.message : 'Impossible de traiter le fichier d\'import';
    return res.status(statusCode).json({ message });
  }
});

app.get('/api/data-management/backup', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-backup-restore'), async (req, res) => {
  const scopedOfficeIds = getDataManagementScopedOfficeIds(req.userAccess);
  if (!isApplicationSuperAdmin(req.userAccess) && scopedOfficeIds.length === 0) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, permissionId: 'manage-data-backup-restore', reason: 'no_office' });
    return res.status(403).json({ message: 'Vous n\'êtes rattaché à aucun cabinet : aucune donnée à sauvegarder.' });
  }
  const snapshot = buildDataBackupSnapshot(
    isApplicationSuperAdmin(req.userAccess) ? {} : { officeIds: scopedOfficeIds }
  );
  const now = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `osteosoft-backup-${now}.zip`;

  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(snapshot.manifest, null, 2));
  zip.file('data.json', JSON.stringify(snapshot.data));
  zip.file('meta.json', JSON.stringify(snapshot.meta, null, 2));

  const archive = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 }
  });

  db.prepare(
    `INSERT INTO config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run('settings_last_backup_at', new Date().toISOString());

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.status(200).send(archive);
});

/**
 * Sauvegarde chiffrée (autoportante) : archive ZIP chiffrée par phrase de passe
 * (scrypt + AES-256-GCM), incluant la clé de chiffrement des données (key.json)
 * pour permettre une reprise après sinistre, ou un changement d'installation, avec la
 * seule phrase de passe.
 * @param {{ manifest: any, data: any, meta: any }} snapshot
 * @param {string} passphrase
 */
async function buildEncryptedBackupArchive(snapshot, passphrase) {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(snapshot.manifest, null, 2));
  zip.file('data.json', JSON.stringify(snapshot.data));
  zip.file('meta.json', JSON.stringify(snapshot.meta, null, 2));
  zip.file('key.json', JSON.stringify({ dataKey: dataKey.toString('base64') }));
  const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  return encryptBackupArchive(archive, passphrase);
}

function markBackupDone() {
  db.prepare(
    `INSERT INTO config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run('settings_last_backup_at', new Date().toISOString());
}

/** @param {import('express').Response} res @param {Buffer} encrypted @param {string} prefix */
function sendEncryptedBackup(res, encrypted, prefix) {
  const now = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${prefix}-${now}.osteobackup"`);
  return res.status(200).send(encrypted);
}

app.post('/api/data-management/backup/encrypted', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-backup-restore'), async (req, res) => {
  const passphrase = String(req.body?.passphrase ?? '');
  if (passphrase.length < 12) {
    return res.status(400).json({ message: 'Phrase de passe trop courte (au moins 12 caractères).' });
  }

  // Cette sauvegarde contient la clé de chiffrement de toute l'installation (key.json) : elle est
  // réservée au super administrateur. Un responsable de cabinet garde la sauvegarde .zip, limitée à ses cabinets.
  if (!isApplicationSuperAdmin(req.userAccess)) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, permissionId: 'manage-data-backup-restore', reason: 'application_super_admin_required' });
    return res.status(403).json({ message: 'La sauvegarde chiffrée contient la clé de toute l\'installation : elle est réservée au super administrateur. Utilisez « Télécharger la sauvegarde ».' });
  }

  const encrypted = await buildEncryptedBackupArchive(buildDataBackupSnapshot({}), passphrase);
  markBackupDone();
  writeAuditLog(req.user.sub, 'BACKUP', 'data-management', null, { encrypted: true });
  return sendEncryptedBackup(res, encrypted, 'osteosoft-backup');
});

// Offre hébergée : « Télécharger mon cabinet ». Le cabinet repart avec toutes ses données, dans la
// sauvegarde chiffrée habituelle (.osteobackup), pour la restaurer chez lui (INSTALLATION.md).
// Réservé à l'administrateur, confirmé par son mot de passe (une session dérobée ne doit pas
// suffire à emporter tous les dossiers patients), et tracé dans le journal d'audit.
app.post('/api/data-management/office-download', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-backup-restore'), async (req, res) => {
  if (deployment !== 'hosted') {
    return res.status(409).json({ message: 'Réservé à l\'offre hébergée : chez vous, utilisez la sauvegarde chiffrée.' });
  }
  if (!isApplicationSuperAdmin(req.userAccess)) {
    writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, permissionId: 'office-download', reason: 'application_super_admin_required' });
    return res.status(403).json({ message: 'Réservé à l\'administrateur du cabinet.' });
  }
  const passphrase = String(req.body?.passphrase ?? '');
  if (passphrase.length < 12) {
    return res.status(400).json({ message: 'Phrase de passe trop courte (au moins 12 caractères).' });
  }
  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.sub);
  let passwordOk = false;
  try {
    passwordOk = Boolean(user?.password_hash) && await argon2.verify(user.password_hash, String(req.body?.password ?? ''));
  } catch {
    passwordOk = false;
  }
  if (!passwordOk) {
    writeAuthSecurityLog(req, 'office_download_password_rejected', { userId: req.user.sub });
    return res.status(403).json({ message: 'Mot de passe incorrect.' });
  }

  const encrypted = await buildEncryptedBackupArchive(buildDataBackupSnapshot({}), passphrase);
  markBackupDone();
  writeAuditLog(req.user.sub, 'BACKUP', 'office-download', null, { encrypted: true });
  return sendEncryptedBackup(res, encrypted, 'mon-cabinet-osteosoft');
});

/**
 * Archive envoyée en base64 dans le corps de la requête, décodée, puis retirée du corps : la
 * chaîne base64 (un tiers plus grosse que l'archive) peut être libérée pendant la restauration.
 * @param {import('express').Request} req
 */
function takeUploadedArchive(req) {
  const archive = Buffer.from(String(req.body?.archiveBase64 ?? '').trim(), 'base64');
  if (req.body) req.body.archiveBase64 = null;
  return archive;
}

/** Erreur de restauration, avec le code HTTP à renvoyer. */
class BackupRestoreError extends Error {
  /** @param {number} statusCode @param {string} message */
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Lit une archive de sauvegarde : .zip, ou .osteobackup (chiffrée) avec sa phrase de passe.
 * Renvoie le contenu et, pour une archive chiffrée, la clé de données qu'elle embarque. Rien
 * n'est écrit sur le disque ; ni la phrase de passe ni la clé ne sont journalisées.
 * @param {Buffer} buffer
 * @param {string} passphrase
 * @returns {Promise<{ payload: { data: any, manifest: any, meta: any }, embeddedKey: string | null, encrypted: boolean }>}
 */
async function readBackupArchive(buffer, passphrase) {
  const encrypted = isEncryptedBackupArchive(buffer);
  let zipBuffer = buffer;
  if (encrypted) {
    try {
      zipBuffer = decryptBackupArchive(buffer, passphrase);
    } catch (error) {
      throw new BackupRestoreError(400, error instanceof Error ? error.message : 'Impossible de déchiffrer la sauvegarde.');
    }
  }
  // Archive piégée : data.json ne dépasse jamais la taille de sauvegarde acceptée, contrôlée sur
  // l'en-tête puis pendant la décompression, avant d'être chargé en mémoire.
  const label = 'Sauvegarde';
  const maxTotal = Math.max(MAX_ARCHIVE_UNCOMPRESSED_BYTES, MAX_BACKUP_RESTORE_PAYLOAD_BYTES + 4 * 1024 * 1024);
  const dataTooLarge = `Sauvegarde trop volumineuse pour cette installation (plus de ${Math.ceil(MAX_BACKUP_RESTORE_PAYLOAD_BYTES / (1024 * 1024))} Mo une fois décompressée). `
    + 'Rien n\'a été modifié. Relevez MAX_BACKUP_RESTORE_PAYLOAD_BYTES (voir INSTALLATION.md, « Taille des sauvegardes »).';
  let zip;
  try {
    assertDeclaredZipSize(zipBuffer, { label, maxTotal });
    zip = await JSZip.loadAsync(zipBuffer);
  } catch (error) {
    if (error instanceof ArchiveTooLargeError) throw new BackupRestoreError(413, error.message);
    throw new BackupRestoreError(400, 'Fichier non reconnu : choisissez une sauvegarde OsteoSoft (.zip ou .osteobackup).');
  }
  const budget = createExtractionBudget({ label, maxTotal });
  const readText = async (/** @type {string} */ name, /** @type {number} */ maxEntry, /** @type {string} */ tooLargeMessage) => {
    const entry = zip.file(name);
    if (!entry) return null;
    try {
      return (await extractZipEntryLimited(entry, { budget, label, maxEntry, tooLargeMessage })).toString('utf8');
    } catch (error) {
      // data.json au-delà de la taille de sauvegarde acceptée : même réponse que le contrôle de taille qui suit.
      if (error instanceof ArchiveTooLargeError) throw new BackupRestoreError(error.message === dataTooLarge ? 400 : 413, error.message);
      throw new BackupRestoreError(400, 'Archive invalide : contenu illisible.');
    }
  };
  const smallFileTooLarge = 'Archive invalide : fichier de description trop volumineux. Rien n\'a été modifié.';
  const dataText = await readText('data.json', MAX_BACKUP_RESTORE_PAYLOAD_BYTES, dataTooLarge);
  if (!dataText) {
    throw new BackupRestoreError(400, 'Archive invalide : data.json introuvable.');
  }
  const manifestText = await readText('manifest.json', 1024 * 1024, smallFileTooLarge);
  const metaText = await readText('meta.json', 1024 * 1024, smallFileTooLarge);
  const keyText = encrypted ? await readText('key.json', 64 * 1024, smallFileTooLarge) : null;
  // L'archive n'est plus utile une fois lue : libérable pendant la suite de la restauration.
  zip = null;
  zipBuffer = buffer = Buffer.alloc(0);
  let embeddedKey = null;
  if (keyText) {
    try { embeddedKey = String(JSON.parse(keyText)?.dataKey ?? '') || null; } catch { embeddedKey = null; }
  }
  try {
    return {
      payload: { data: JSON.parse(dataText), manifest: manifestText ? JSON.parse(manifestText) : null, meta: metaText ? JSON.parse(metaText) : null },
      embeddedKey,
      encrypted
    };
  } catch {
    throw new BackupRestoreError(400, 'Archive invalide : contenu illisible.');
  }
}

/**
 * Restaure une sauvegarde sur cette instance, en remplaçant toutes ses données. Partagé par
 * Paramètres → Données, la restauration au premier démarrage et server/scripts/import-backup.mjs.
 *
 * Si la sauvegarde vient d'une instance qui a une autre clé (clé embarquée dans un .osteobackup),
 * toutes ses données chiffrées sont rechiffrées avec la clé de CETTE instance, qui ne change
 * jamais. Le rechiffrement se fait entièrement en mémoire avant d'écrire, et l'écriture est une
 * seule transaction : au moindre échec, la base reste exactement dans son état d'avant.
 *
 * @param {unknown} rawPayload { manifest?, meta?, data }
 * Une sauvegarde sans clé embarquée qui ne se déchiffre pas avec la clé de l'instance est toujours
 * refusée, quel que soit le chemin : ses données resteraient illisibles ici.
 *
 * @param {{ sourceKeyBase64?: string | null, beforeWrite?: () => void }} [options]
 *   sourceKeyBase64 : clé embarquée dans la sauvegarde, s'il y en a une ;
 *   beforeWrite : dernier contrôle, juste avant d'écrire (sans attente entre les deux).
 * @returns {Promise<{ tempPasswords: Array<{ userId: number, username: string, tempPassword: string }>, rekeyed: boolean }>}
 */
async function restoreBackupPayload(rawPayload, { sourceKeyBase64 = null, beforeWrite } = {}) {
  const parsed = dataRestoreSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new BackupRestoreError(400, 'Fichier de sauvegarde invalide');
  }

  // Intégrité et version contrôlées sur la sauvegarde telle qu'elle a été produite : la validation
  // ajoute les collections absentes des sauvegardes plus anciennes (listes vides), ce qui
  // changerait l'empreinte et ferait refuser à tort, par exemple, une sauvegarde d'avant la
  // double authentification.
  try {
    normalizeBackupEnvelope(rawPayload);
  } catch (error) {
    throw new BackupRestoreError(400, error instanceof Error ? error.message : 'Sauvegarde invalide');
  }
  // Des dossiers sans aucun cabinet : la base restaurée n'aurait plus de cabinet et ses données ne
  // seraient rattachées à rien.
  const restoredData = /** @type {any} */ (parsed.data).data ?? {};
  const hasRecords = ['patients', 'consultations', 'appointments', 'invoices', 'patientDocuments']
    .some((key) => Array.isArray(restoredData[key]) && restoredData[key].length > 0);
  if (Array.isArray(restoredData.offices) && restoredData.offices.length === 0 && hasRecords) {
    throw new BackupRestoreError(400, 'Cette sauvegarde contient des dossiers mais aucun cabinet : elle ne peut pas être restaurée. Rien n\'a été modifié.');
  }

  // Une sauvegarde d'un seul cabinet remplacerait toute la base et effacerait les autres cabinets et
  // les réglages : elle ne se restaure que sur une installation encore vide.
  if (isPartialBackup(rawPayload) && !isInstanceEmpty()) {
    throw new BackupRestoreError(409,
      'Cette sauvegarde ne contient qu\'une partie des cabinets (elle a été faite par l\'administrateur d\'un cabinet). '
      + 'La restaurer remplacerait toute la base et effacerait les autres cabinets : rien n\'a été modifié. '
      + 'Restaurez une sauvegarde complète, faite par un super administrateur.');
  }
  // Une démo ne se restaure que sur une démo, une instance réelle que sur une instance réelle. Seule
  // exception : une instance neuve, encore entièrement vide, reçoit une démo et en devient une (marqueur
  // posé dans la même transaction que la restauration).
  const backupIsDemo = isDemoBackupData(rawPayload && typeof rawPayload === 'object' ? /** @type {any} */ (rawPayload).data : null);
  const becomesDemo = backupIsDemo && !isDemoInstance(db) && isInstanceEmpty();
  if (backupIsDemo !== isDemoInstance(db) && !becomesDemo) {
    throw new BackupRestoreError(409, backupIsDemo
      ? 'Cette sauvegarde vient d\'une instance de démonstration : elle ne peut être restaurée que sur une instance de démonstration.'
      : 'Cette instance est une instance de démonstration : elle n\'accepte que les sauvegardes d\'une instance de démonstration.');
  }
  /** @type {any} */
  let backup = { data: parsed.data.data };
  let rekeyed = false;
  const sourceKey = sourceKeyBase64 ? Buffer.from(String(sourceKeyBase64), 'base64') : null;
  if (sourceKey && sourceKey.length !== 32) {
    throw new BackupRestoreError(400, 'Archive invalide : clé de chiffrement embarquée illisible.');
  }
  try {
    if (sourceKey && !sourceKey.equals(dataKey)) {
      backup = { data: rekeyBackupData(backup.data, sourceKey, dataKey) };
      rekeyed = true;
    } else if (!sourceKey && isBackupFromAnotherKey(backup.data, dataKey)) {
      throw new BackupRestoreError(409,
        'Cette sauvegarde .zip a été faite sur une autre installation : elle ne contient pas sa clé de chiffrement, '
        + 'et les données resteraient illisibles ici. Utilisez la sauvegarde chiffrée (.osteobackup) de cette installation, '
        + 'qui contient sa clé, ou démarrez avec la clé d\'origine (OSTEOSOFT_DATA_KEY).');
    }
  } catch (error) {
    if (error instanceof BackupRestoreError) throw error;
    throw new BackupRestoreError(400, error instanceof Error ? error.message : 'Sauvegarde invalide');
  }

  const usersInBackup = Array.isArray(backup.data?.users) ? backup.data.users : [];
  const prehashedUserPasswords = new Map();
  const tempPasswords = [];
  for (const row of usersInBackup) {
    const userId = Number(row?.id);
    if (!Number.isInteger(userId) || userId <= 0) continue;
    const normalizedUsername = String(row?.username ?? '').trim();
    if (!normalizedUsername) continue;
    const tempPassword = crypto.randomBytes(8).toString('hex');
    const hash = await argon2.hash(tempPassword, { type: argon2.argon2id, memoryCost: 2 ** 16, timeCost: 3, parallelism: 1 });
    prehashedUserPasswords.set(userId, { hash, tempPassword });
    tempPasswords.push({ userId, username: normalizedUsername, tempPassword });
  }

  beforeWrite?.();
  try {
    if (becomesDemo && !isInstanceEmpty()) throw new Error('L\'instance n\'est plus vide : rien n\'a été modifié.');
    const replayed = migrationsToReplayAfterRestore(rawPayload?.manifest, MIGRATIONS_REPLAYED_ON_RESTORE);
    restoreDataBackupSnapshot(backup, prehashedUserPasswords, {
      markDemo: becomesDemo,
      // Dans la transaction de la restauration : une migration qui échoue annule la restauration entière.
      afterRestore: () => {
        replayed.forEach((migration) => {
          console.log(`Restauration : migration ${migration.version} rejouée (${migration.name}).`);
          migration.up();
        });
        // Cabinets d'une sauvegarde d'avant le réglage Doctolib : même valeur de départ qu'à la mise à
        // jour, d'après les jetons actifs à la date de la sauvegarde (la restauration les révoque tous).
        const savedAt = new Date(rawPayload?.manifest?.createdAt ?? Date.now());
        setStartingUsesDoctolib(
          (restoredData.offices ?? []).filter((office) => office.uses_doctolib == null).map((office) => Number(office.id)),
          restoredData.doctolibIntegrationTokens ?? [],
          savedAt
        );
      }
    });
    // Sauvegarde d'avant les liens par fiche : ses liens écrits en texte sont repris.
    patientRelations.linkTextEntries();
  } catch (error) {
    throw new BackupRestoreError(400, error instanceof Error ? error.message : 'La restauration de la sauvegarde a echoue');
  }
  passwordTokens.revoke();
  mfa.clearPending();
  return { tempPasswords, rekeyed };
}

// Restauration d'une sauvegarde chiffrée : déchiffre l'archive avec la phrase de passe puis
// restaure. Si la sauvegarde vient d'une instance qui a une autre clé, ses données sont
// rechiffrées avec la clé de cette instance (voir restoreBackupPayload).
app.post('/api/data-management/restore/encrypted', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-backup-restore'), parseLargeBody, async (req, res) => {
  if (!isApplicationSuperAdmin(req.userAccess)) {
    return res.status(403).json({ message: 'Restauration globale reservee au super administrateur application.' });
  }

  const passphrase = String(req.body?.passphrase ?? '');
  const archive = takeUploadedArchive(req);
  if (!archive.length) {
    return res.status(400).json({ message: 'Archive chiffrée manquante.' });
  }

  try {
    if (!isEncryptedBackupArchive(archive)) {
      return res.status(400).json({ message: 'Archive chiffrée invalide (format non reconnu)' });
    }
    const { payload, embeddedKey } = await readBackupArchive(archive, passphrase);
    const { tempPasswords, rekeyed } = await restoreBackupPayload(payload, { sourceKeyBase64: embeddedKey });
    // Tous les mots de passe sont remplacés : les sessions sont fermées, sauf celle qui
    // restaure (elle affiche ensuite les mots de passe temporaires).
    sessions.revokeAll(req.user.sid);
    writeAuditLog(req.user.sub, 'RESTORE', 'data-management', null, { encrypted: true, rekeyed });
    return res.status(200).json({ tempPasswords });
  } catch (error) {
    const statusCode = error instanceof BackupRestoreError ? error.statusCode : 400;
    const message = error instanceof Error ? error.message : 'La restauration de la sauvegarde a echoue';
    return res.status(statusCode).json({ message });
  }
});

/**
 * Crée le premier cabinet et son administrateur (super-administrateur). Partagé par
 * l'assistant d'installation (POST /api/setup/office, compte « admin ») et par
 * server/scripts/provision-office.mjs (offre hébergée, administrateur nommé).
 * @param {Record<string, any>} input champs du cabinet, comme le corps de /api/setup/office
 * @param {{ username: string, password: string, named?: boolean, firstName?: string, lastName?: string, email?: string }} admin
 */
async function createInitialOffice(input, admin) {
  const {
    name,
    defaultSessionDurationMinutes,
    country,
    devise,
    invoiceNumberFormat,
    numberingConfiguration,
    alwaysShowSocialSecurityAndMutuelle,
    addressLine1,
    addressLine2,
    postalCode,
    city,
    phoneMobile,
    phoneLandline,
    phoneFax,
    email,
    website,
    logoData,
    openingHours,
    consultationProfiles,
    serviceTypes,
    paymentMethods
  } = input;

  const normalizedOpeningHours = normalizeOfficeOpeningHours(openingHours);
  const normalizedDefaultSessionDurationMinutes = normalizeOfficeDefaultSessionDurationMinutes(defaultSessionDurationMinutes);
  const normalizedCountry = String(country ?? '').trim() || 'France';
  const normalizedDevise = normalizeOfficeDevise(devise);
  const normalizedInvoiceNumberFormat = normalizeOfficeInvoiceNumberFormat(invoiceNumberFormat);
  const normalizedInvoiceNumberingConfiguration = normalizeOfficeInvoiceNumberingConfiguration(numberingConfiguration);
  const normalizedInvoiceShowInsuranceFields = alwaysShowSocialSecurityAndMutuelle ? 1 : 0;
  const normalizedConsultationProfiles = normalizeOfficeConsultationProfiles(consultationProfiles);

  clearBusinessDataForInitialSetup();

  const insert = db.prepare(`
    INSERT INTO offices (name, default_session_duration_minutes, country, devise, invoice_number_format, invoice_numbering_configuration,
                         invoice_show_insurance_fields, invoice_hide_vat_mention, address_line1, address_line2, postal_code, city, phone_mobile,
                         phone_landline, phone_fax, email, website, vat_number, logo_data, opening_hours_json,
                         consultation_profiles_json, display_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = insert.run(
    name.trim(), normalizedDefaultSessionDurationMinutes, normalizedCountry, normalizedDevise,
    normalizedInvoiceNumberFormat, normalizedInvoiceNumberingConfiguration, normalizedInvoiceShowInsuranceFields, 0,
    addressLine1 || null, addressLine2 || null, postalCode || null, city || null,
    phoneMobile || null, phoneLandline || null, phoneFax || null, email || null,
    website || null, null, logoData || null, JSON.stringify(normalizedOpeningHours),
    JSON.stringify(normalizedConsultationProfiles), 1
  );

  const createdOfficeId = Number(result.lastInsertRowid);
  replaceOfficeBusinessSettings(createdOfficeId, serviceTypes, paymentMethods);
  createLocalCalendarFromOffice(createdOfficeId, name.trim());

  const adminPasswordHash = await argon2.hash(String(admin.password).trim(), {
    type: argon2.argon2id,
    memoryCost: 2 ** 16,
    timeCost: 3,
    parallelism: 1
  });

  const existingAdminUser = db.prepare('SELECT id FROM users WHERE lower(username) = lower(?) LIMIT 1').get(admin.username);
  let adminUserId = Number(existingAdminUser?.id ?? 0);

  if (!Number.isInteger(adminUserId) || adminUserId <= 0) {
    const insertAdmin = db
      .prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
      .run(admin.username, adminPasswordHash, 'admin');
    adminUserId = Number(insertAdmin.lastInsertRowid);
  }

  db.prepare(
    `UPDATE users
     SET password_hash = ?,
         profile_id = ?,
         role = 'admin',
         is_active = 1,
         office_id = ?
     WHERE id = ?`
  ).run(adminPasswordHash, SUPER_ADMIN_PROFILE_ID, createdOfficeId, adminUserId);

  // Administrateur nommé (offre hébergée) : identité, et mot de passe à changer à la première connexion.
  if (admin.named) {
    db.prepare('UPDATE users SET first_name = ?, last_name = ?, email = ?, must_change_password = 1 WHERE id = ?')
      .run(admin.firstName ?? '', admin.lastName ?? '', admin.email ?? '', adminUserId);
  }

  // Assign admin user to the new office
  db.prepare('INSERT OR IGNORE INTO user_offices (user_id, office_id) VALUES (?, ?)').run(adminUserId, createdOfficeId);

  return createdOfficeId;
}

const provisionOfficeSchema = z.object({
  officeName: z.string().trim().min(1).max(200),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(254)
});

/** Mot de passe temporaire aléatoire, conforme à isStrongPassword. */
function generateTemporaryPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#%+-=?@_';
  let password = '';
  while (!isStrongPassword(password)) {
    password = Array.from({ length: 20 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
  }
  return password;
}

/**
 * Offre hébergée : crée le cabinet et son administrateur nommé (identifiant = e-mail),
 * avec un mot de passe temporaire à changer à la première connexion. Appelée par
 * server/scripts/provision-office.mjs ; refuse si un cabinet existe déjà. Le mot de
 * passe n'est renvoyé qu'à l'appelant, jamais journalisé.
 * Avec demo : l'instance est créée comme instance de démonstration (marqueur posé avant le
 * cabinet, sur la base encore vide) ; elle le restera, et seed:demo pourra la remplir.
 * @param {{ officeName: string, firstName: string, lastName: string, email: string, demo?: boolean }} input
 */
export async function provisionHostedOffice(input) {
  if (deployment !== 'hosted') {
    throw new Error('Réservé au mode hosted (OSTEOSOFT_DEPLOYMENT=hosted).');
  }
  const parsed = provisionOfficeSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error('Entrées invalides : nom du cabinet, prénom, nom et e-mail valide sont obligatoires.');
  }
  if (!getSetupStatusSnapshot().requiresSetup) {
    throw new Error('Un cabinet existe déjà sur cette instance : rien n\'a été modifié.');
  }
  const { officeName, firstName, lastName, email } = parsed.data;
  if (input.demo === true) {
    try {
      markDemoInstance(db);
    } catch {
      throw new Error('Cette instance contient déjà des données : elle ne peut pas devenir une instance de démonstration.');
    }
  }
  const temporaryPassword = generateTemporaryPassword();
  const officeId = await createInitialOffice(
    { name: officeName, email },
    { username: email, password: temporaryPassword, named: true, firstName, lastName, email }
  );
  writeAuditLog(null, 'CREATE', 'office', officeId, { provisioned: true, demo: isDemoInstance(db) });
  // Envoi d'e-mails configuré : invitation (lien de 72 heures) ; sinon mot de passe temporaire affiché.
  // En démo, aucun e-mail ne part (envoi simulé) : le mot de passe temporaire est toujours affiché.
  /** @type {any} */
  const admin = db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(email);
  if (admin && !isDemoInstance(db) && await sendInvitation(Number(admin.id), null)) {
    return { officeId, username: email, invitationSent: true, temporaryPassword: null };
  }
  return { officeId, username: email, invitationSent: false, temporaryPassword };
}

// Générateur de démonstration (server/scripts/seed-demo.mjs) : contrôles, marqueur, cabinet et compte
// d'administration. Tout le reste passe par l'API, avec ses contrôles et son chiffrement.
const DEMO_SEED_ADMIN = { selfhosted: 'admin', hosted: 'direction@example.com' };

/**
 * Prépare une génération de démonstration et renvoie le compte d'administration à utiliser. Refuse :
 * une instance sans marqueur qui contient des données (auto-hébergé) ; toute instance sans marqueur
 * (hébergé : seule provision-office.mjs --demo crée une démo) ; --reset sans marqueur ; une démo déjà
 * remplie sans --reset. Le mot de passe n'est renvoyé qu'à l'appelant, jamais journalisé.
 * @param {{ reset?: boolean }} [options]
 * @returns {Promise<{ officeId: number, username: string, password: string }>}
 */
export async function prepareDemoSeed({ reset = false } = {}) {
  if (!isDemoInstance(db)) {
    if (reset) {
      throw new Error('--reset refusé : cette instance n\'est pas une instance de démonstration. Rien n\'a été modifié.');
    }
    if (deployment === 'hosted') {
      throw new Error('Instance hébergée créée sans --demo : la génération est refusée. Rien n\'a été modifié. '
        + 'Pour une démo, créez une nouvelle instance avec provision-office.mjs --demo.');
    }
    if (!isInstanceEmpty()) {
      throw new Error('Cette base contient des données et n\'est pas une instance de démonstration : la génération est refusée. '
        + 'Rien n\'a été modifié. Lancez le générateur sur une base vide (nouveau dossier OSTEOSOFT_DATA_DIR).');
    }
    markDemoInstance(db);
  }
  if (reset) {
    resetDatabaseForDemoInstance();
    db.exec('DELETE FROM invoice_number_sequences');
    if (tableExists('patient_relations')) db.exec('DELETE FROM patient_relations');
    sessions.revokeAll();
  } else if (Number(db.prepare('SELECT COUNT(*) AS n FROM patients').get()?.n ?? 0) > 0) {
    throw new Error('Cette démo contient déjà des patients. Relancez avec --reset pour la vider et la régénérer.');
  }

  const username = DEMO_SEED_ADMIN[deployment === 'hosted' ? 'hosted' : 'selfhosted'];
  const password = generateTemporaryPassword();
  /** @type {any} */
  let office = db.prepare('SELECT id FROM offices ORDER BY display_order ASC, id ASC LIMIT 1').get();
  if (!office) {
    const officeId = await createInitialOffice({ name: 'Cabinet des Tilleuls (démo)' }, {
      username, password, named: deployment === 'hosted', firstName: 'Direction', lastName: 'Démo', email: username
    });
    office = { id: officeId };
  } else {
    // Démo hébergée déjà créée par provision-office.mjs --demo : un compte d'administration en plus.
    const hash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 2 ** 16, timeCost: 3, parallelism: 1 });
    /** @type {any} */
    const existing = db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(username);
    const userId = existing
      ? Number(existing.id)
      : Number(db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)').run(username, hash, 'admin').lastInsertRowid);
    db.prepare(`UPDATE users SET password_hash = ?, role = 'admin', profile_id = ?, is_active = 1, office_id = ?,
                first_name = 'Direction', last_name = 'Démo', email = ? WHERE id = ?`)
      .run(hash, SUPER_ADMIN_PROFILE_ID, Number(office.id), username, userId);
    syncUserOffices(userId, [Number(office.id)]);
  }
  db.prepare('UPDATE users SET must_change_password = 0 WHERE lower(username) = lower(?)').run(username);
  writeAuditLog(null, 'CREATE', 'demo', null, { reset });
  return { officeId: Number(office.id), username, password };
}

/** Script de démonstration : sert l'API sur 127.0.0.1, port libre, le temps de la génération. */
export function listenForScript() {
  if (process.env.OSTEOSOFT_SCRIPT_MODE !== '1') throw new Error('Réservé aux scripts d\'exploitation.');
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// Vérifie le code dès l'ouverture de l'assistant : une faute de frappe se voit avant de remplir les étapes.
app.post('/api/setup/code', setupLimiter, setupBootstrapGuard, (_req, res) => res.status(204).end());

app.post('/api/setup/office', setupLimiter, setupBootstrapGuard, parseLargeBody, async (req, res) => {
  // Offre hébergée : cabinet créé par server/scripts/provision-office.mjs, jamais par une requête,
  // même depuis la machine elle-même (elle ouvrirait un compte « admin »).
  if (deployment === 'hosted') {
    writeSetupSecurityLog(req, 'setup_office_blocked', { reason: 'hosted' });
    return res.status(403).json({ message: 'Dans l\'offre hébergée, la création du cabinet est gérée par l\'hébergeur.' });
  }

  const { name, adminPassword, encryptionKey } = req.body;

  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ message: 'Le nom du cabinet est obligatoire' });
  }

  if (!isStrongPassword(adminPassword)) {
    return res.status(400).json({
      message: 'Le mot de passe admin doit contenir au moins 12 caracteres, une majuscule, une minuscule, un chiffre et un caractere special.'
    });
  }

  if (!(await isBootstrapAdminUntouched())) {
    writeSetupSecurityLog(req, 'setup_guard_blocked', { reason: 'bootstrap_admin_already_used' });
    return res.status(403).json({ message: SETUP_ADMIN_TAKEN_MESSAGE });
  }

  if (!rawDataKey) {
    if (!encryptionKey || typeof encryptionKey !== 'string' || !encryptionKey.trim()) {
      return res.status(400).json({ message: 'La cle de chiffrement est obligatoire.' });
    }
    // Forme exacte d'une clé de 32 octets en base64 (44 caractères, finissant par « = ») : la clé est
    // écrite dans .env, aucun autre caractère (retour à la ligne compris) ne doit pouvoir y entrer.
    if (!/^[A-Za-z0-9+/]{43}=$/.test(encryptionKey.trim())) {
      return res.status(400).json({ message: 'La cle de chiffrement doit etre la cle de 32 octets en base64 (44 caracteres finissant par « = »).' });
    }
    const keyBuffer = Buffer.from(encryptionKey.trim(), 'base64');
    if (keyBuffer.length !== 32) {
      return res.status(400).json({ message: 'La cle de chiffrement doit decoder en exactement 32 octets (base64 de 32 bytes).' });
    }
    dataKey = keyBuffer;
    try {
      updateEnvFile('OSTEOSOFT_DATA_KEY', encryptionKey.trim());
    } catch (envErr) {
      console.warn('Could not persist encryption key to .env file:', envErr.message);
    }
  }

  try {
    const createdOfficeId = await createInitialOffice(req.body, { username: 'admin', password: adminPassword });
    setupCode.clear();
    return res.status(201).json({ officeId: createdOfficeId });
  } catch (err) {
    console.error('Error creating setup office:', err);
    return res.status(500).json({ message: 'Erreur lors de la creation du cabinet' });
  }
});

/**
 * Instance encore vierge : aucun cabinet et aucune donnée patient, consultation, rendez-vous,
 * facture ni document (le compte admin créé au démarrage ne compte pas).
 */
function isInstanceEmpty() {
  return ['offices', 'patients', 'consultations', 'appointments', 'invoices', 'patient_documents']
    .every((table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0) === 0);
}

const INSTANCE_NOT_EMPTY_MESSAGE = 'Cette installation contient déjà des données : la restauration au premier démarrage est impossible. '
  + 'Pour remplacer les données, utilisez Paramètres → Données.';

// Premier démarrage d'une installation chez soi : restaurer une sauvegarde (.zip, ou .osteobackup
// avec sa phrase de passe) au lieu de créer un cabinet. Même protection que l'assistant
// (setupBootstrapGuard), et uniquement sur une instance vide. Une sauvegarde faite avec une autre
// clé est rechiffrée avec la clé de cette installation (restoreBackupPayload).
app.post('/api/setup/restore', setupLimiter, setupBootstrapGuard, parseLargeBody, async (req, res) => {
  // Offre hébergée : l'assistant reste fermé, l'hébergeur restaure avec server/scripts/import-backup.mjs.
  if (deployment === 'hosted') {
    writeSetupSecurityLog(req, 'setup_restore_blocked', { reason: 'hosted' });
    return res.status(403).json({ message: 'Dans l\'offre hébergée, la restauration est faite par l\'hébergeur.' });
  }
  if (!isInstanceEmpty()) {
    writeSetupSecurityLog(req, 'setup_restore_blocked', { reason: 'instance_not_empty' });
    return res.status(403).json({ message: INSTANCE_NOT_EMPTY_MESSAGE });
  }

  const archive = takeUploadedArchive(req);
  if (!archive.length) {
    return res.status(400).json({ message: 'Choisissez le fichier de sauvegarde à restaurer.' });
  }
  try {
    const { payload, embeddedKey, encrypted } = await readBackupArchive(archive, String(req.body?.passphrase ?? ''));
    const { tempPasswords, rekeyed } = await restoreBackupPayload(payload, {
      sourceKeyBase64: embeddedKey,
      // Dernier contrôle juste avant d'écrire : deux restaurations simultanées ne passent pas toutes les deux.
      beforeWrite: () => {
        if (!isInstanceEmpty()) throw new BackupRestoreError(403, INSTANCE_NOT_EMPTY_MESSAGE);
      }
    });
    setupCode.clear();
    sessions.revokeAll();
    writeAuditLog(null, 'RESTORE', 'setup', null, { encrypted, rekeyed });
    return res.status(200).json({ tempPasswords });
  } catch (error) {
    const statusCode = error instanceof BackupRestoreError ? error.statusCode : 400;
    writeSetupSecurityLog(req, 'setup_restore_rejected', { statusCode });
    return res.status(statusCode).json({ message: error instanceof Error ? error.message : 'La restauration a échoué.' });
  }
});

/**
 * Restaure une sauvegarde sur une instance vide, depuis le serveur lui-même
 * (server/scripts/import-backup.mjs, offre hébergée surtout). Même mécanisme que la
 * restauration au premier démarrage : rechiffrement avec la clé de l'instance si la sauvegarde
 * vient d'une autre installation, tout ou rien. `confirm` reçoit un résumé de la sauvegarde et
 * décide ; s'il répond non, rien n'est écrit.
 * @param {Buffer} buffer
 * @param {string} passphrase
 * @param {(summary: Record<string, any>) => Promise<boolean>} confirm
 * @returns {Promise<{ imported: false } | { imported: true, tempPasswords: Array<{ userId: number, username: string, tempPassword: string }>, rekeyed: boolean }>}
 */
export async function importBackupArchive(buffer, passphrase, confirm) {
  if (!isInstanceEmpty()) throw new BackupRestoreError(403, INSTANCE_NOT_EMPTY_MESSAGE.replace('Paramètres → Données', 'une instance vide'));
  const { payload, embeddedKey, encrypted } = await readBackupArchive(buffer, passphrase);
  const data = payload.data ?? {};
  const count = (/** @type {string} */ key) => (Array.isArray(data[key]) ? data[key].length : 0);
  const summary = {
    createdAt: payload.manifest?.createdAt ?? payload.meta?.createdAt ?? null,
    appVersion: payload.manifest?.appVersion ?? payload.meta?.appVersion ?? null,
    encrypted,
    otherKey: Boolean(embeddedKey) && embeddedKey !== dataKey.toString('base64'),
    offices: Array.isArray(data.offices) ? data.offices.map((/** @type {any} */ row) => String(row?.name ?? '')) : null,
    users: Array.isArray(data.users) ? data.users.map((/** @type {any} */ row) => String(row?.username ?? '')) : [],
    patients: count('patients'),
    consultations: count('consultations'),
    appointments: count('appointments'),
    invoices: count('invoices'),
    documents: count('patientDocuments')
  };
  if (!(await confirm(summary))) return { imported: false };
  const { tempPasswords, rekeyed } = await restoreBackupPayload(payload, {
    sourceKeyBase64: embeddedKey,
    beforeWrite: () => {
      if (!isInstanceEmpty()) throw new BackupRestoreError(403, 'L\'instance n\'est plus vide : rien n\'a été modifié.');
    }
  });
  sessions.revokeAll();
  writeAuditLog(null, 'RESTORE', 'backup-import', null, { encrypted, rekeyed, source: 'script' });
  return { imported: true, tempPasswords, rekeyed };
}

app.post('/api/setup/demo', setupLimiter, setupBootstrapGuard, async (_req, res) => {
  // L'instance de démonstration ouvre un compte admin/admin : jamais dans l'offre hébergée.
  if (deployment === 'hosted') {
    return res.status(403).json({ message: 'Démonstration indisponible dans l\'offre hébergée.' });
  }
  if (!(await isBootstrapAdminUntouched())) {
    writeSetupSecurityLog(_req, 'setup_guard_blocked', { reason: 'bootstrap_admin_already_used' });
    return res.status(403).json({ message: SETUP_ADMIN_TAKEN_MESSAGE });
  }

  try {
    const result = await installDemoInstanceData();
    setupCode.clear();
    return res.status(201).json(result);
  } catch (err) {
    console.error('Error creating setup demo instance:', err);
    return res.status(500).json({ message: 'Erreur lors de la creation de l\'instance de demonstration' });
  }
});

app.post('/api/data-management/reset-demo', authMiddleware, adminOnlyMiddleware, async (_req, res) => {
  // Vide toute la base : réservé aux instances de démonstration. Dans l'offre hébergée (pas de compte
  // « admin » à reprendre), c'est seed:demo --reset qui régénère une démo.
  if (deployment === 'hosted') {
    return res.status(403).json({ message: 'Dans l\'offre hébergée, la démo se régénère avec seed:demo --reset.' });
  }
  if (!isDemoInstance(db)) {
    return res.status(403).json({ message: 'Réinitialisation réservée aux instances de démonstration.' });
  }
  try {
    const result = await installDemoInstanceData();
    return res.status(201).json(result);
  } catch (err) {
    console.error('Error resetting demo instance:', err);
    return res.status(500).json({ message: 'Erreur lors de la reinitialisation de l\'instance de demonstration' });
  }
});

app.post('/api/data-management/restore', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-backup-restore'), parseLargeBody, async (req, res) => {
  if (!isApplicationSuperAdmin(req.userAccess)) {
    return res.status(403).json({
      message: 'Restauration globale reservee au super administrateur application. Utilisez un compte super administrateur application pour restaurer une sauvegarde complete.'
    });
  }

  try {
    const { tempPasswords, rekeyed } = await restoreBackupPayload(req.body);
    // Tous les mots de passe sont remplacés : les sessions sont fermées, sauf celle qui
    // restaure (elle affiche ensuite les mots de passe temporaires).
    sessions.revokeAll(req.user.sid);
    writeAuditLog(req.user.sub, 'RESTORE', 'data-management', null, { encrypted: false, rekeyed });
    return res.status(200).json({ tempPasswords });
  } catch (error) {
    const statusCode = error instanceof BackupRestoreError ? error.statusCode : 400;
    const message = error instanceof Error ? error.message : 'La restauration de la sauvegarde a echoue';
    return res.status(statusCode).json({ message });
  }
});

// Import WebOsteo (server/lib/webosteo-import.mjs) : la logique de conversion est
// extraite ; la route conserve la validation, l'extraction de l'archive, le fichier
// temporaire et la réponse. Les fonctions partagées sont injectées.
const { importWebOsteoDatabase, countDocumentsLostByReplace } = createWebOsteoImport(db, {
  encryptSensitiveField,
  decryptSensitiveField,
  resolveUserIdFromPractitionerText,
  parseImportedNullableNumber,
  linkPatients: patientRelations.link,
  updatePatientRetentionFields,
  computePatientRetentionDateIso: computePatientRetentionDate,
  syncUserOffices,
  storeAntecedentTypes,
  replaceConsultationSections,
  findOrCreatePrivatePlaceholderPatient,
  addPrimaryDoctorToDirectory,
  CURRENT_CONSENT_FORM_VERSION
});

// Assistant de réconciliation après une reprise WebOsteo : noms de famille illisibles, puis
// séances, factures et documents de patients supprimés dans WebOsteo (lib/webosteo-reconciliation.mjs).
const webosteoReconciliation = createWebosteoReconciliation({ db, encryptSensitiveField, decryptSensitiveField, updatePatientRetentionFields });

/** Cabinet de la requête, s'il fait partie de ceux que l'utilisateur gère ; sinon la réponse d'erreur est envoyée. */
function reconciliationOfficeId(req, res, raw) {
  const officeId = Number(raw);
  if (!Number.isInteger(officeId) || officeId <= 0) {
    res.status(400).json({ message: 'Cabinet invalide' });
    return 0;
  }
  if (!new Set(getDataManagementScopedOfficeIds(req.userAccess)).has(officeId)) {
    res.status(403).json({ message: 'Acces refuse au cabinet cible' });
    return 0;
  }
  return officeId;
}

app.get('/api/data-management/webosteo-reconciliation', authMiddleware, requirePermission('manage-data-import'), (req, res) => {
  const officeId = reconciliationOfficeId(req, res, req.query.officeId);
  if (!officeId) return undefined;
  const result = webosteoReconciliation.list(officeId);
  writeAuditLog(req.user.sub, 'READ', 'patients', 'webosteo-reconciliation', { officeId, patients: result.patients.length, groups: result.groups.length });
  return res.json(result);
});

const webosteoReconciliationSchema = z.object({
  officeId: z.number().int().positive(),
  names: z.array(z.object({
    patientId: z.number().int().positive(),
    lastName: z.string().trim().min(1).max(100),
    candidateIndex: z.number().int().min(0).nullable().optional()
  })).max(5000).default([]),
  attach: z.array(z.object({
    key: z.string().min(1).max(64),
    patientId: z.number().int().positive()
  })).max(5000).default([])
});

app.post('/api/data-management/webosteo-reconciliation', authMiddleware, requirePermission('manage-data-import'), (req, res) => {
  const parsed = webosteoReconciliationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Choix de réconciliation invalides' });
  }
  const officeId = reconciliationOfficeId(req, res, parsed.data.officeId);
  if (!officeId) return undefined;
  const result = webosteoReconciliation.apply(officeId, parsed.data);
  writeAuditLog(req.user.sub, 'UPDATE', 'patients', 'webosteo-reconciliation', { officeId, ...result });
  return res.json(result);
});

app.post('/api/data-management/webosteo-import', heavyOperationLimiter, authMiddleware, requirePermission('manage-data-import'), parseLargeBody, async (req, res) => {
  const parsedBody = z.object({
    officeId: z.number().int().positive(),
    contentBase64: z.string().min(1),
    fileName: z.string().min(1).max(260),
    // Optionnel : l'identite en clair (chiffree dans la sauvegarde .bck), depuis l'export
    // « base dechiffree » (.sqlite, WebOsteo 3.9.0) ou l'export « liste patients » (.xlsx).
    listingBase64: z.string().min(1).optional(),
    listingFileName: z.string().min(1).max(260).optional(),
    // L'import REMPLACE les donnees du cabinet (suppression puis insertion). Si le
    // cabinet contient deja des patients, il faut ce drapeau explicite pour confirmer.
    confirmReplace: z.boolean().optional(),
    // Confirmation à part : le fichier n'apporte aucun document et ceux du cabinet seront effacés.
    confirmDocumentLoss: z.boolean().optional(),
    // « complete » : rien n'est effacé, seul ce qui manque est ajouté ou rempli.
    mode: z.enum(['replace', 'complete']).optional()
  }).safeParse(req.body);

  if (!parsedBody.success) {
    return res.status(400).json({ message: 'Payload d\'import WebOsteo invalide' });
  }

  const { officeId, contentBase64, fileName, listingBase64, listingFileName, confirmReplace, confirmDocumentLoss, mode = 'replace' } = parsedBody.data;

  const allowedOfficeIds = new Set(getDataManagementScopedOfficeIds(req.userAccess));
  if (!allowedOfficeIds.has(officeId)) {
    return res.status(403).json({ message: 'Acces refuse au cabinet cible' });
  }

  const officeExists = db.prepare('SELECT id FROM offices WHERE id = ?').get(officeId);
  if (!officeExists) {
    return res.status(404).json({ message: 'Cabinet cible introuvable' });
  }

  // Garde anti-ecrasement : l'import efface tout le contenu du cabinet avant
  // d'inserer. Si des patients existent deja, exiger une confirmation explicite
  // plutot que de detruire des donnees reelles sur un mauvais choix de cabinet.
  if (!confirmReplace && mode === 'replace') {
    const existing = db.prepare('SELECT COUNT(*) AS n FROM patients WHERE office_id = ? AND is_deleted = 0').get(officeId);
    if (existing && existing.n > 0) {
      return res.status(409).json({
        message: `Ce cabinet contient deja ${existing.n} patient(s). L'import les remplacera entierement. Confirmez pour continuer.`,
        requiresConfirmation: true,
        existingPatients: existing.n
      });
    }
  }

  const normalizedBase64 = contentBase64.includes(',')
    ? contentBase64.slice(contentBase64.indexOf(',') + 1)
    : contentBase64;
  const fileBuffer = Buffer.from(normalizedBase64, 'base64');
  if (fileBuffer.length === 0) {
    return res.status(400).json({ message: 'Fichier importe vide ou invalide' });
  }

  const lowerFileName = fileName.toLowerCase();
  if (!lowerFileName.endsWith('.bck') && !lowerFileName.endsWith('.data') && !lowerFileName.endsWith('.sqlite') && !lowerFileName.endsWith('.db')) {
    return res.status(400).json({ message: 'Format invalide. Utilisez un fichier .bck (archive WebOsteo) ou .data/.sqlite' });
  }

  let weoDb = null;
  let clearDb = null;

  try {
    // Extract SQLite from ZIP if .bck, otherwise use directly
    let sqliteBuffer = fileBuffer;
    // filename -> { base64, mimeType, sizeBytes } for patient document files found in the zip
    const weoDocumentFiles = new Map();
    if (lowerFileName.endsWith('.bck')) {
      // Archive piégée : tailles annoncées contrôlées avant d'extraire, puis recomptées pendant l'extraction.
      const label = 'Archive WebOsteo';
      const isDocument = (/** @type {string} */ name) => /^(patients|signature|remises-cheques)\//.test(name);
      assertDeclaredZipSize(fileBuffer, { label, maxEntry: MAX_PATIENT_DOCUMENT_BYTES, entryFilter: isDocument });
      const budget = createExtractionBudget({ label });
      const zip = await JSZip.loadAsync(fileBuffer);
      const sqliteEntry = zip.file('webosteo.data') || zip.file(/\.data$/i)[0] || zip.file(/\.sqlite$/i)[0] || zip.file(/\.db$/i)[0];
      if (!sqliteEntry) {
        return res.status(400).json({ message: 'Archive .bck invalide: fichier de base de donnees WebOsteo introuvable dans l\'archive' });
      }
      sqliteBuffer = await extractZipEntryLimited(sqliteEntry, { budget, label });

      // Fichiers de l'archive : documents des patients (courrier_entrant, clé = nom du fichier),
      // signatures des praticiens et bordereaux de remise (clé = dossier/nom du fichier).
      const patientFileEntries = [];
      for (const folder of ['patients', 'signature', 'remises-cheques']) {
        zip.folder(folder)?.forEach((relativePath, entry) => {
          if (!entry.dir) patientFileEntries.push({ key: `${folder === 'patients' ? '' : `${folder}/`}${path.basename(relativePath)}`, entry });
        });
      }
      for (const { key, entry } of patientFileEntries) {
        try {
          const buf = await extractZipEntryLimited(entry, { budget, label, maxEntry: MAX_PATIENT_DOCUMENT_BYTES });
          const detected = await fileTypeFromBuffer(buf);
          const mimeType = detected?.mime ?? 'application/octet-stream';
          weoDocumentFiles.set(key, {
            base64: buf.toString('base64'),
            mimeType,
            sizeBytes: buf.length
          });
        } catch (error) {
          // Un document illisible est ignoré ; une archive trop volumineuse arrête tout l'import.
          if (error instanceof ArchiveTooLargeError) throw error;
        }
      }
    }

    weoDb = openWebosteoDatabase(sqliteBuffer);

    // L'identite est chiffree dans la sauvegarde : elle vient de la base elle-meme si elle est
    // dechiffree, sinon du second fichier (base dechiffree, ou liste patients a rapprocher).
    let patientListing = null;
    const lowerListingName = String(listingFileName || '').toLowerCase();
    const listingBuffer = Buffer.from((listingBase64 ?? '').slice((listingBase64 ?? '').indexOf(',') + 1), 'base64');
    if (isClearDatabase(weoDb)) {
      patientListing = createClearDatabaseMatcher(weoDb);
    } else if (listingBase64 && /\.(sqlite|db|data)$/.test(lowerListingName)) {
      try {
        clearDb = openWebosteoDatabase(listingBuffer);
      } catch {
        return res.status(400).json({ message: 'Base déchiffrée illisible. Utilisez le fichier créé par « Export base déchiffrée » dans WebOsteo.' });
      }
      if (!isClearDatabase(clearDb)) {
        return res.status(400).json({ message: 'Le second fichier est une base WebOsteo encore chiffrée. Utilisez le fichier créé par « Export base déchiffrée » dans WebOsteo (version 3.9.0 ou plus récente).' });
      }
      const matcher = createClearDatabaseMatcher(clearDb);
      if (!matcher.belongsTo(weoDb)) {
        return res.status(400).json({ message: 'La sauvegarde et la base déchiffrée ne contiennent pas les mêmes patients. Exportez les deux depuis le même WebOsteo, le même jour.' });
      }
      patientListing = matcher;
    } else if (listingBase64) {
      if (!lowerListingName.endsWith('.xlsx')) {
        return res.status(400).json({ message: 'Le second fichier doit être la base déchiffrée (.sqlite) ou la liste patients Excel (.xlsx) de WebOsteo.' });
      }
      let records = [];
      try {
        await assertZipExtractsWithinLimit(JSZip, listingBuffer, { label: 'Export « liste patients »' });
        records = await parseListingWorkbook(listingBuffer);
      } catch (error) {
        if (error instanceof ArchiveTooLargeError) throw error;
        return res.status(400).json({ message: 'Export « liste patients » illisible. Utilisez l\'export Excel de WebOsteo.' });
      }
      if (records.length === 0) {
        return res.status(400).json({ message: 'Aucun patient trouvé dans l\'export « liste patients ». Vérifiez le fichier.' });
      }
      patientListing = createListingMatcher(records);
    }

    // Contrôlé en dernier : la confirmation n'est demandée que pour des fichiers valables.
    const lostDocuments = mode === 'replace' ? countDocumentsLostByReplace({ weoDb, officeId, weoDocumentFiles }) : 0;
    if (lostDocuments > 0 && !confirmDocumentLoss) {
      return res.status(409).json({
        message: `Ce cabinet contient ${lostDocuments} document(s) et le fichier fourni n'apporte aucun document joint : le remplacement les effacerait. `
          + 'Ajoutez la sauvegarde .bck, ou choisissez « Compléter » pour ne rien effacer.',
        requiresDocumentConfirmation: true,
        existingDocuments: lostDocuments
      });
    }

    const result = await importWebOsteoDatabase({
      weoDb,
      officeId,
      userId: req.user.sub,
      weoDocumentFiles,
      patientListing,
      mode
    });

    writeAuditLog(req.user.sub, 'IMPORT', 'data-management-webosteo', String(officeId), {
      mode,
      ...(lostDocuments ? { lostDocuments } : {}),
      updatedPatients: result.updatedPatients,
      importedUsers: result.importedUsers,
      importedPatients: result.importedPatients,
      importedConsultations: result.importedConsultations,
      importedAppointments: result.importedAppointments,
      importedInvoices: result.importedInvoices,
      importedContacts: result.importedContacts,
      importedDeposits: result.importedDeposits,
      importedExpenses: result.importedExpenses,
      importedSettings: result.importedSettings,
      importedDocuments: result.importedDocuments,
      updatedRelatedPeople: result.updatedRelatedPeople,
      errorCount: result.errors.length,
      listingMatched: result.listing ? result.listing.matched : null
    });

    return res.json({
      importedUsers: result.importedUsers,
      importedPatients: result.importedPatients,
      importedConsultations: result.importedConsultations,
      importedAppointments: result.importedAppointments,
      importedInvoices: result.importedInvoices,
      importedContacts: result.importedContacts,
      importedDeposits: result.importedDeposits,
      importedExpenses: result.importedExpenses,
      importedSettings: result.importedSettings,
      importedDocuments: result.importedDocuments,
      updatedRelatedPeople: result.updatedRelatedPeople,
      updatedPatients: result.updatedPatients,
      // errorCount = total reel ; errors est tronque a 100 pour la reponse.
      errorCount: result.errors.length,
      errors: result.errors.slice(0, 100),
      tempPasswords: result.tempPasswords,
      listing: result.listing
    });
  } catch (error) {
    // Log the detail server-side; return a generic message so internal/SQLite
    // error text is never surfaced to the client.
    if (error instanceof ArchiveTooLargeError) {
      return res.status(413).json({ message: error.message });
    }
    console.error('WebOsteo import failed:', error);
    return res.status(400).json({ message: 'Echec de l\'import WebOsteo. Vérifiez le fichier fourni.' });
  } finally {
    weoDb?.close();
    clearDb?.close();
  }
});

app.get('/api/audit-logs', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const rawLimit = Number(req.query.limit ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 500) : 100;

  const rows = db
    .prepare(
      `SELECT l.id, l.created_at, l.action, l.entity, l.entity_id, l.metadata, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ORDER BY datetime(l.created_at) DESC, l.id DESC
       LIMIT ?`
    )
    .all(limit);

  const logs = rows.map(mapAuditLogRow);

  return res.json({ logs });
});

// Verify the audit-log tamper-evidence chain. Each hashed row is checked against
// its predecessor's stored hash; a mismatch means that row (or one before it) was
// edited or deleted. The very first hashed row has no predecessor to check.

app.get('/api/audit-logs/integrity', authMiddleware, adminOnlyMiddleware, (_req, res) => {
  return res.json(verifyAuditLogChain());
});

app.get('/api/audit-logs/security/setup', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const rawLimit = Number(req.query.limit ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 500) : 100;
  const eventFilter = String(req.query.event ?? '').trim();

  const rows = db
    .prepare(
      `SELECT l.id, l.created_at, l.action, l.entity, l.entity_id, l.metadata, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.action = 'SECURITY' AND l.entity = 'setup'
       ORDER BY datetime(l.created_at) DESC, l.id DESC
       LIMIT ?`
    )
    .all(Math.min(Math.max(limit * 5, 100), 2000));

  const filteredLogs = rows
    .map(mapAuditLogRow)
    .filter((log) => (eventFilter ? String(log.metadata?.event ?? '') === eventFilter : true))
    .slice(0, limit);

  return res.json({ logs: filteredLogs });
});

app.get('/api/patient-drafts/new-patient', authMiddleware, (req, res) => {
  const row = db
    .prepare(
      `SELECT step, draft_json, updated_at
       FROM draft
       WHERE user_id = ? AND flow_key = 'new_patient'`
    )
    .get(req.user.sub);

  if (!row) {
    return res.json({ draft: null });
  }

  let payload = null;
  try {
    payload = JSON.parse(safeDecryptField(row.draft_json));
  } catch {
    payload = null;
  }

  if (!payload) {
    return res.json({ draft: null });
  }

  return res.json({
    draft: {
      step: row.step,
      payload,
      updatedAt: row.updated_at
    }
  });
});

app.put('/api/patient-drafts/new-patient', authMiddleware, (req, res) => {
  const parsed = patientDraftSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  db.prepare(
    `INSERT INTO draft (user_id, flow_key, draft_json, step, updated_at)
     VALUES (?, 'new_patient', ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, flow_key)
     DO UPDATE SET draft_json = excluded.draft_json,
                   step = excluded.step,
                   updated_at = CURRENT_TIMESTAMP`
  ).run(req.user.sub, encryptSensitiveField(JSON.stringify(parsed.data.payload)), parsed.data.step);

  return res.status(204).send();
});

app.delete('/api/patient-drafts/new-patient', authMiddleware, (req, res) => {
  db.prepare(
    `DELETE FROM draft
     WHERE user_id = ? AND flow_key = 'new_patient'`
  ).run(req.user.sub);

  return res.status(204).send();
});

app.get('/api/office-drafts/new-office', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const row = db
    .prepare(
      `SELECT step, draft_json, updated_at
       FROM draft
       WHERE user_id = ? AND flow_key = 'new_office'`
    )
    .get(req.user.sub);

  if (!row) {
    return res.json({ draft: null });
  }

  let payload = null;
  try {
    payload = JSON.parse(safeDecryptField(row.draft_json));
  } catch {
    payload = null;
  }

  if (!payload || typeof payload !== 'object') {
    return res.json({ draft: null });
  }

  return res.json({
    draft: {
      step: row.step,
      payload,
      updatedAt: row.updated_at
    }
  });
});

app.put('/api/office-drafts/new-office', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const parsed = officeDraftSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  db.prepare(
    `INSERT INTO draft (user_id, flow_key, draft_json, step, updated_at)
     VALUES (?, 'new_office', ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, flow_key)
     DO UPDATE SET draft_json = excluded.draft_json,
                   step = excluded.step,
                   updated_at = CURRENT_TIMESTAMP`
  ).run(req.user.sub, encryptSensitiveField(JSON.stringify(parsed.data.payload)), parsed.data.step);

  return res.status(204).send();
});

app.delete('/api/office-drafts/new-office', authMiddleware, adminOnlyMiddleware, (req, res) => {
  db.prepare(
    `DELETE FROM draft
     WHERE user_id = ? AND flow_key = 'new_office'`
  ).run(req.user.sub);

  return res.status(204).send();
});

app.get('/api/patients/:id/consultation-drafts/new-consultation', authMiddleware, requirePermission('create-consultation'), (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'ID patient invalide' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patient.id, req.userAccess)) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const flowKey = `new_consultation_patient_${patientId}`;
  const row = db
    .prepare(
      `SELECT step, draft_json, updated_at
       FROM draft
       WHERE user_id = ? AND flow_key = ?`
    )
    .get(req.user.sub, flowKey);

  if (!row) {
    return res.json({ draft: null });
  }

  let payload = null;
  try {
    payload = JSON.parse(safeDecryptField(row.draft_json));
  } catch {
    payload = null;
  }

  if (!payload || typeof payload !== 'object') {
    return res.json({ draft: null });
  }

  return res.json({
    draft: {
      step: row.step,
      payload,
      updatedAt: row.updated_at
    }
  });
});

app.put('/api/patients/:id/consultation-drafts/new-consultation', authMiddleware, requirePermission('create-consultation'), parseLargeBody, (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'ID patient invalide' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patient.id, req.userAccess)) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const parsed = newConsultationDraftSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const flowKey = `new_consultation_patient_${patientId}`;
  db.prepare(
    `INSERT INTO draft (user_id, flow_key, draft_json, step, updated_at)
     VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, flow_key)
     DO UPDATE SET draft_json = excluded.draft_json,
                   step = excluded.step,
                   updated_at = CURRENT_TIMESTAMP`
  ).run(req.user.sub, flowKey, encryptSensitiveField(JSON.stringify(parsed.data.payload)), parsed.data.step);

  return res.status(204).send();
});

app.delete('/api/patients/:id/consultation-drafts/new-consultation', authMiddleware, requirePermission('create-consultation'), (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'ID patient invalide' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patient.id, req.userAccess)) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const flowKey = `new_consultation_patient_${patientId}`;
  db.prepare(
    `DELETE FROM draft
     WHERE user_id = ? AND flow_key = ?`
  ).run(req.user.sub, flowKey);

  return res.status(204).send();
});

app.get('/api/antecedent-types', authMiddleware, (_req, res) => {
  const rows = db
    .prepare('SELECT label FROM antecedent_types ORDER BY lower(label) ASC')
    .all();

  return res.json({ types: rows.map((row) => row.label) });
});

app.get('/api/patients/:id/antecedents', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const patient = db
    .prepare('SELECT id, cipher_medical_notes FROM patients WHERE id = ? AND is_deleted = 0')
    .get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patientId, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  let rows = db
    .prepare(
      `SELECT id, date_precision, date_display, category, description, important, sort_key
       FROM patient_antecedents
       WHERE patient_id = ?
       ORDER BY sort_key DESC, id DESC`
    )
    .all(patientId);

  if (rows.length === 0) {
    let notes = {};
    try {
      notes = JSON.parse(decryptSensitiveField(patient.cipher_medical_notes)) ?? {};
    } catch {
      notes = {};
    }

    const medicalHistory = String(notes.medicalHistory ?? '');
    if (parsePatientAntecedentsFromMedicalHistory(medicalHistory).length > 0) {
      replacePatientAntecedents(patientId, medicalHistory);
      rows = db
        .prepare(
          `SELECT id, date_precision, date_display, category, description, important, sort_key
           FROM patient_antecedents
           WHERE patient_id = ?
           ORDER BY sort_key DESC, id DESC`
        )
        .all(patientId);
    }
  }

  const antecedents = rows.map((row) => ({
    id: Number(row.id),
    datePrecision: String(row.date_precision ?? 'date').trim() || 'date',
    date: safeDecryptField(row.date_display).trim(),
    category: safeDecryptField(row.category ?? '').trim(),
    description: safeDecryptField(row.description).trim(),
    important: Boolean(row.important),
    sortKey: Number(row.sort_key) || 0
  }));

  return res.json({ antecedents });
});

app.get('/api/consultation-context', authMiddleware, requirePermission('create-consultation'), (req, res) => {
  const isAdmin = req.userAccess?.role === 'admin';
  const scopedOffices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const scopedOfficeIds = new Set(
    scopedOffices
      .map((office) => Number(office.id))
      .filter((id) => Number.isInteger(id) && id > 0)
  );

  const requestedOfficeId = Number(req.query.officeId);
  const selectedOfficeId = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 && scopedOfficeIds.has(requestedOfficeId)
    ? requestedOfficeId
    : (scopedOffices[0]?.id ?? null);

  if (!selectedOfficeId) {
    return res.json({
      officeId: null,
      officeName: null,
      practitioners: [],
      profiles: []
    });
  }

  const officeRow = db
    .prepare('SELECT id, name, consultation_profiles_json AS consultationProfilesJson FROM offices WHERE id = ? LIMIT 1')
    .get(selectedOfficeId);

  if (!officeRow) {
    return res.json({
      officeId: null,
      officeName: null,
      practitioners: [],
      profiles: []
    });
  }

  const practitionerRows = db
    .prepare(
      `SELECT DISTINCT u.id, u.username, u.role, u.last_name, u.first_name, u.invoice_mentions,
              p.rights_json AS rights_json, u.profile_id
       FROM users u
       LEFT JOIN user_offices uo ON uo.user_id = u.id
       LEFT JOIN office_user_delegations oud ON oud.user_id = u.id AND oud.office_id = ?
       LEFT JOIN access_profiles p ON p.id = coalesce(oud.profile_id, u.profile_id)
       WHERE u.is_active = 1
         AND (
           u.office_id = ?
           OR uo.office_id = ?
           OR oud.office_id = ?
         )
       ORDER BY lower(u.username) ASC, u.id ASC`
    )
    .all(selectedOfficeId, selectedOfficeId, selectedOfficeId, selectedOfficeId);

  const practitioners = practitionerRows
    .filter((row) => {
      if (String(row.role ?? '').trim() === 'admin') {
        return true;
      }

      let parsedRights;
      try {
        parsedRights = row.rights_json ? JSON.parse(row.rights_json) : {};
      } catch {
        parsedRights = {};
      }

      const normalized = normalizeAccessRights(parsedRights, false);
      // Peut consulter : le secrétariat crée des fiches patients mais n'est pas praticien.
      return hasPermission(normalized, 'create-consultation');
    })
    .map((row) => {
      const firstName = String(row.first_name ?? '').trim();
      const lastName = String(row.last_name ?? '').trim();
      const displayName = `${firstName} ${lastName}`.trim() || String(row.username ?? '').trim();

      return {
        id: Number(row.id),
        username: String(row.username ?? '').trim(),
        displayName,
        role: String(row.role ?? '').trim(),
        invoiceMentions: String(row.invoice_mentions ?? '')
      };
    });

  const serviceTypeRows = db
    .prepare(
      `SELECT label, amount_ht_cents, vat_rate, display_order, is_child
       FROM service_types
       WHERE office_id = ?
       ORDER BY display_order ASC, id ASC`
    )
    .all(selectedOfficeId);

  const serviceTypes = serviceTypeRows.map((row) => ({
    label: String(row.label ?? '').trim(),
    amountHt: Number(row.amount_ht_cents ?? 0) / 100,
    vatRate: Number(row.vat_rate ?? 0),
    displayOrder: Number(row.display_order ?? 0),
    isChild: Number(row.is_child ?? 0) === 1
  })).filter((item) => item.label.length > 0);

  const paymentMethodRows = db
    .prepare(
      `SELECT label, is_active, display_order
       FROM payment_methods
       WHERE office_id = ? AND is_active = 1
       ORDER BY display_order ASC, id ASC`
    )
    .all(selectedOfficeId);

  const paymentMethods = paymentMethodRows.map((row) => String(row.label ?? '').trim()).filter(Boolean);

  return res.json({
    officeId: Number(officeRow.id),
    officeName: String(officeRow.name ?? '').trim() || null,
    practitioners,
    profiles: parseOfficeConsultationProfiles(officeRow.consultationProfilesJson),
    serviceTypes,
    paymentMethods,
    // Prestation par défaut de l'utilisateur connecté (profil), proposée à la facturation.
    defaultService: String(db.prepare('SELECT default_service FROM users WHERE id = ?').get(req.user.sub)?.default_service ?? '').trim()
  });
});

/**
 * Comptes qu'une personne peut voir dans les listes de praticiens : les siens, ceux qui partagent l'un
 * de ses cabinets, et ceux qui ne sont rattachés à aucun cabinet ; tous pour le super administrateur.
 * Dans une installation à un seul cabinet, la liste est donc inchangée.
 * @param {any} access @param {string} alias alias SQL de la table users
 */
function colleaguesCondition(access, alias) {
  if (isApplicationSuperAdmin(access)) {
    return { clause: '1 = 1', params: [] };
  }
  const officeIds = getAccessibleBillingOfficeIds(access);
  const placeholders = officeIds.map(() => '?').join(', ') || 'NULL';
  return {
    clause: `(${alias}.id = ?
      OR (${alias}.office_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM user_offices uo WHERE uo.user_id = ${alias}.id)
        AND NOT EXISTS (SELECT 1 FROM office_user_delegations d WHERE d.user_id = ${alias}.id))
      OR ${alias}.office_id IN (${placeholders})
      OR EXISTS (SELECT 1 FROM user_offices uo WHERE uo.user_id = ${alias}.id AND uo.office_id IN (${placeholders}))
      OR EXISTS (SELECT 1 FROM office_user_delegations d WHERE d.user_id = ${alias}.id AND d.office_id IN (${placeholders})))`,
    params: [Number(access?.id), ...officeIds, ...officeIds, ...officeIds]
  };
}

app.get('/api/practitioners', authMiddleware, requirePermission('read-dashboard'), (req, res) => {
  // Seulement les praticiens de ses cabinets ; le taux de rétrocession n'est donné que pour soi
  // (l'administrateur le voit dans l'écran des utilisateurs).
  const visible = colleaguesCondition(req.userAccess, 'u');
  const isSuperAdmin = isApplicationSuperAdmin(req.userAccess);
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.first_name, u.last_name, u.role, u.retrocession_percent,
              (
                SELECT group_concat(o.name, ', ')
                FROM user_offices uo
                INNER JOIN offices o ON o.id = uo.office_id
                WHERE uo.user_id = u.id
              ) AS office_names,
              o.name AS office_name
       FROM users u
       LEFT JOIN offices o ON o.id = u.office_id
       WHERE ${visible.clause}
       ORDER BY lower(u.username) ASC`
    )
    .all(...visible.params);

  return res.json({
    practitioners: rows.map((row) => {
      const firstName = row.first_name ?? '';
      const lastName = row.last_name ?? '';
      const displayName = [firstName, lastName].filter(Boolean).join(' ') || row.username;
      return {
        id: row.id,
        username: row.username,
        firstName,
        lastName,
        displayName,
        role: row.role,
        cabinetName: row.office_names ?? row.office_name ?? '',
        retrocessionPercent: isSuperAdmin || Number(row.id) === Number(req.user.sub) ? Number(row.retrocession_percent ?? 0) : 0
      };
    })
  });
});

/**
 * Bénéficiaire d'une rétrocession : un autre praticien, d'un des cabinets donnés.
 * @returns {string | null} motif du refus
 */
function retrocessionRecipientError(ownerUserId, recipientUserId, officeIds) {
  if (recipientUserId == null) return null;
  if (Number(recipientUserId) === Number(ownerUserId)) {
    return 'Un praticien ne peut pas se reverser une rétrocession à lui-même.';
  }
  return getUserOfficeIds(recipientUserId).some((id) => officeIds.includes(id))
    ? null : 'Le bénéficiaire de la rétrocession doit être un praticien du même cabinet.';
}

/** Enregistre la rétrocession habituelle d'un praticien ; les champs absents ne changent rien. */
function saveUserRetrocession(userId, payload) {
  if (payload.retrocessionPercent !== undefined) {
    db.prepare('UPDATE users SET retrocession_percent = ? WHERE id = ?').run(payload.retrocessionPercent, userId);
  }
  if (payload.retrocessionUserId !== undefined) {
    db.prepare(
      `UPDATE users SET retrocession_user_id = ?,
         retrocession_recipient = COALESCE((SELECT trim(r.first_name || ' ' || r.last_name) FROM users r WHERE r.id = ?), '')
       WHERE id = ?`
    ).run(payload.retrocessionUserId, payload.retrocessionUserId, userId);
  }
}

function mapUserAccountRow(row) {
  let officeIds = [];
  try {
    const parsed = JSON.parse(row.office_ids_json ?? '[]');
    if (Array.isArray(parsed)) {
      officeIds = parsed
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0);
    }
  } catch {
    officeIds = [];
  }

  const fallbackOfficeId = row.office_id != null ? Number(row.office_id) : null;
  if (officeIds.length === 0 && fallbackOfficeId != null && Number.isInteger(fallbackOfficeId) && fallbackOfficeId > 0) {
    officeIds = [fallbackOfficeId];
  }

  try {
    const delegationOfficeIds = JSON.parse(row.delegation_office_ids_json ?? '[]');
    if (Array.isArray(delegationOfficeIds)) {
      officeIds = [...new Set([
        ...officeIds,
        ...delegationOfficeIds
          .map((value) => Number(value))
          .filter((value) => Number.isInteger(value) && value > 0)
      ])];
    }
  } catch {
    // Ignore invalid JSON payload and keep officeIds from user_offices/users.office_id only.
  }

  return {
    id: row.id,
    username: row.username,
    createdAt: row.created_at,
    role: row.role,
    isActive: Boolean(row.is_active),
    profileId: row.profile_id ?? null,
    profileLabel: row.profile_label ?? null,
    officeId: row.office_id != null ? Number(row.office_id) : null,
    officeIds,
    cabinetName: row.office_names ?? row.office_name ?? '',
    lastName: row.last_name ?? '',
    firstName: row.first_name ?? '',
    email: row.email ?? '',
    mobilePhone: row.mobile_phone ?? '',
    country: row.country ?? 'France',
    siret: row.siret ?? '',
    adeliCode: row.adeli_code ?? '',
    rppsCode: row.rpps_code ?? '',
    apeNafCode: row.ape_naf_code ?? '',
    nameSuffixText: row.name_suffix_text ?? '',
    letterHeader: row.letter_header ?? '',
    letterFooter: row.letter_footer ?? '',
    signatureText: row.signature_text ?? '',
    colorHex: row.color_hex ?? '#4d92d1',
    bankName: safeDecryptField(row.bank_name_cipher),
    iban: safeDecryptField(row.iban_cipher),
    retrocessionPercent: Number(row.retrocession_percent ?? 0),
    retrocessionRecipient: row.retrocession_recipient ?? '',
    retrocessionUserId: row.retrocession_user_id != null ? Number(row.retrocession_user_id) : resolveUserIdFromPractitionerText(row.retrocession_recipient),
    defaultAgendaView: row.default_agenda_view ?? 'Semaine',
    visibleCalendars: row.visible_calendars ?? 'Tous les calendriers',
    defaultService: row.default_service ?? 'Aucune prestation',
    invoiceMentions: row.invoice_mentions ?? '',
    includeFreeConsultations: Boolean(row.include_free_consultations ?? 1),
    showConsultationHour: Boolean(row.show_consultation_hour ?? 1)
  };
}

app.get('/api/users', authMiddleware, adminOnlyMiddleware, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.created_at, u.role, u.is_active, u.profile_id, p.label AS profile_label,
              u.office_id, o.name AS office_name, u.last_name, u.first_name, u.email, u.mobile_phone, u.country,
              u.siret, u.adeli_code, u.rpps_code, u.ape_naf_code, u.name_suffix_text,
              u.letter_header, u.letter_footer, u.signature_text, u.color_hex,
              u.bank_name_cipher, u.iban_cipher, u.retrocession_percent, u.retrocession_recipient, u.retrocession_user_id,
              u.default_agenda_view, u.visible_calendars, u.default_service, u.invoice_mentions,
              (
                SELECT json_group_array(uo.office_id)
                FROM user_offices uo
                WHERE uo.user_id = u.id
              ) AS office_ids_json,
              (
                SELECT json_group_array(oud.office_id)
                FROM office_user_delegations oud
                WHERE oud.user_id = u.id
              ) AS delegation_office_ids_json,
              (
                SELECT group_concat(o2.name, ', ')
                FROM user_offices uo2
                INNER JOIN offices o2 ON o2.id = uo2.office_id
                WHERE uo2.user_id = u.id
              ) AS office_names
       FROM users u
       LEFT JOIN access_profiles p ON p.id = u.profile_id
       LEFT JOIN offices o ON o.id = u.office_id
       ORDER BY lower(u.username) ASC`
    )
    .all();

  return res.json({
    users: rows.map((row) => mapUserAccountRow(row))
  });
});

app.post('/api/users', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const parsed = createUserAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const payload = parsed.data;
  const username = payload.username.trim();
  const invite = payload.sendInvitation;
  // Invitation : mot de passe aléatoire jamais montré, remplacé par celui que la personne choisit.
  const password = invite ? generateTemporaryPassword() : payload.password.trim();
  const profileId = payload.profileId.trim();

  if (!username || !password || !profileId) {
    return res.status(400).json({ message: 'Champs requis manquants' });
  }
  const officeIds = requireAccountOffices(normalizeOfficeIds(payload.officeIds, payload.officeId), profileId, (payload.role ?? '').trim(), null);
  if (!officeIds) {
    return res.status(400).json({ message: OFFICE_REQUIRED_MESSAGE, code: 'OFFICE_REQUIRED' });
  }
  const officeId = officeIds.length > 0 ? officeIds[0] : null;
  if (!isStrongPassword(password)) {
    return res.status(400).json({ message: WEAK_PASSWORD_MESSAGE });
  }
  if (invite && (!payload.isActive || !payload.email.trim() || !passwordLinksAvailable())) {
    return res.status(400).json({ message: 'Invitation impossible : le compte doit être actif, avoir une adresse e-mail, et l\'envoi d\'e-mails doit être configuré.' });
  }
  if (takesReservedAdminUsername(username)) {
    return res.status(403).json({ message: RESERVED_ADMIN_USERNAME_MESSAGE });
  }

  const existing = db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(username);
  if (existing) {
    return res.status(409).json({ message: 'Un utilisateur avec ce login existe deja' });
  }

  const profile = db.prepare('SELECT id FROM access_profiles WHERE id = ?').get(profileId);
  if (!profile) {
    return res.status(404).json({ message: 'Profil introuvable' });
  }

  for (const selectedOfficeId of officeIds) {
    const office = db.prepare('SELECT id FROM offices WHERE id = ?').get(selectedOfficeId);
    if (!office) {
      return res.status(404).json({ message: 'Cabinet introuvable' });
    }
  }

  const retrocessionError = retrocessionRecipientError(null, payload.retrocessionUserId, officeIds);
  if (retrocessionError) {
    return res.status(400).json({ message: retrocessionError });
  }

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 2 ** 16,
    timeCost: 3,
    parallelism: 1
  });

  const role = (payload.role ?? 'practitioner').trim() || 'practitioner';

  const result = db.prepare(
    `INSERT INTO users (
      username, password_hash, role, is_active, profile_id, office_id,
      last_name, first_name, email, mobile_phone, country,
      siret, adeli_code, rpps_code, ape_naf_code, name_suffix_text,
      letter_header, letter_footer, signature_text, color_hex,
      bank_name_cipher, iban_cipher,
      default_agenda_view, visible_calendars, default_service, invoice_mentions,
      include_free_consultations, show_consultation_hour
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    username,
    passwordHash,
    role,
    payload.isActive ? 1 : 0,
    profileId,
    officeId,
    payload.lastName.trim(),
    payload.firstName.trim(),
    payload.email.trim(),
    payload.mobilePhone.trim(),
    payload.country.trim() || 'France',
    payload.siret.trim(),
    payload.adeliCode.trim(),
    payload.rppsCode.trim(),
    payload.apeNafCode.trim(),
    payload.nameSuffixText.trim(),
    payload.letterHeader.trim(),
    payload.letterFooter.trim(),
    payload.signatureText.trim(),
    payload.colorHex.trim() || '#4d92d1',
    payload.bankName.trim() ? encryptSensitiveField(payload.bankName.trim()) : '',
    payload.iban.trim() ? encryptSensitiveField(payload.iban.trim()) : '',
    payload.defaultAgendaView.trim() || 'Semaine',
    payload.visibleCalendars.trim() || 'Tous les calendriers',
    payload.defaultService?.trim() || 'Aucune prestation',
    payload.invoiceMentions.trim(),
    payload.includeFreeConsultations ? 1 : 0,
    payload.showConsultationHour ? 1 : 0
  );

  const createdUserId = Number(result.lastInsertRowid);
  syncUserOffices(createdUserId, officeIds);
  saveUserRetrocession(createdUserId, payload);
  writeAuditLog(req.user.sub, 'CREATE', 'users', String(createdUserId), {
    username,
    profileId,
    officeIds
  });

  const createdUser = db
    .prepare(
      `SELECT u.id, u.username, u.created_at, u.role, u.is_active, u.profile_id, p.label AS profile_label,
              u.office_id, o.name AS office_name, u.last_name, u.first_name, u.email, u.mobile_phone, u.country,
              u.siret, u.adeli_code, u.rpps_code, u.ape_naf_code, u.name_suffix_text,
              u.letter_header, u.letter_footer, u.signature_text, u.color_hex,
              u.bank_name_cipher, u.iban_cipher, u.retrocession_percent, u.retrocession_recipient, u.retrocession_user_id,
              u.default_agenda_view, u.visible_calendars, u.default_service, u.invoice_mentions,
              (
                SELECT json_group_array(uo.office_id)
                FROM user_offices uo
                WHERE uo.user_id = u.id
              ) AS office_ids_json,
              (
                SELECT group_concat(o2.name, ', ')
                FROM user_offices uo2
                INNER JOIN offices o2 ON o2.id = uo2.office_id
                WHERE uo2.user_id = u.id
              ) AS office_names
       FROM users u
       LEFT JOIN access_profiles p ON p.id = u.profile_id
       LEFT JOIN offices o ON o.id = u.office_id
       WHERE u.id = ?`
    )
    .get(createdUserId);

  const invitationSent = invite ? await sendInvitation(createdUserId, req.user.sub) : false;
  return res.status(201).json({ user: mapUserAccountRow(createdUser), ...(invite ? { invitationSent } : {}) });
});

app.put('/api/users/:id', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ message: 'ID utilisateur invalide' });
  }

  const parsed = updateUserAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const payload = parsed.data;
  if (payload.password.trim() && !isStrongPassword(payload.password)) {
    return res.status(400).json({ message: WEAK_PASSWORD_MESSAGE });
  }
  const targetUser = db.prepare('SELECT id, username, role, profile_id, email FROM users WHERE id = ?').get(userId);
  if (!targetUser) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  // Sur son propre compte, comme dans « Mon profil » : une session laissée ouverte ne suffit pas pour
  // changer de mot de passe ou d'adresse e-mail (qui reçoit les liens de réinitialisation).
  const emailChanged = payload.email.trim().toLowerCase() !== String(targetUser.email ?? '').trim().toLowerCase();
  if (userId === Number(req.user.sub) && (payload.password.trim() || emailChanged)
    && !(await verifyOwnPassword(userId, payload.currentPassword))) {
    writeAuthSecurityLog(req, 'profile_change_password_rejected', { userId, passwordChange: Boolean(payload.password.trim()), emailChange: emailChanged, source: 'users' });
    return res.status(403).json({
      message: 'Mot de passe actuel incorrect : il est demandé pour changer de mot de passe ou d\'adresse e-mail.',
      code: 'CURRENT_PASSWORD_REQUIRED'
    });
  }

  const username = payload.username.trim();
  const profileId = payload.profileId.trim();
  if (!username || !profileId) {
    return res.status(400).json({ message: 'Champs requis manquants' });
  }
  if (takesReservedAdminUsername(username, targetUser.username)) {
    return res.status(403).json({ message: RESERVED_ADMIN_USERNAME_MESSAGE });
  }

  const usernameConflict = db
    .prepare('SELECT id FROM users WHERE lower(username) = lower(?) AND id <> ?')
    .get(username, userId);
  if (usernameConflict) {
    return res.status(409).json({ message: 'Un utilisateur avec ce login existe deja' });
  }

  const profile = db.prepare('SELECT id FROM access_profiles WHERE id = ?').get(profileId);
  if (!profile) {
    return res.status(404).json({ message: 'Profil introuvable' });
  }

  const officeIds = requireAccountOffices(normalizeOfficeIds(payload.officeIds, payload.officeId), profileId, (payload.role ?? targetUser.role).trim(), userId);
  if (!officeIds) {
    return res.status(400).json({ message: OFFICE_REQUIRED_MESSAGE, code: 'OFFICE_REQUIRED' });
  }
  const officeId = officeIds.length > 0 ? officeIds[0] : null;
  for (const selectedOfficeId of officeIds) {
    const office = db.prepare('SELECT id FROM offices WHERE id = ?').get(selectedOfficeId);
    if (!office) {
      return res.status(404).json({ message: 'Cabinet introuvable' });
    }
  }

  const retrocessionError = retrocessionRecipientError(userId, payload.retrocessionUserId, officeIds);
  if (retrocessionError) {
    return res.status(400).json({ message: retrocessionError });
  }

  if (targetUser.username === 'admin') {
    if (username !== 'admin') {
      return res.status(403).json({ message: 'Le login du compte admin ne peut pas être modifié' });
    }

    if (profileId !== 'super-admin') {
      return res.status(403).json({ message: 'Le compte admin doit rester Super Administrateur' });
    }

    if ((payload.role ?? targetUser.role).trim() !== 'admin') {
      return res.status(403).json({ message: 'Le compte admin doit conserver le role admin' });
    }

    if (!payload.isActive) {
      return res.status(403).json({ message: 'Le compte admin doit rester actif' });
    }
  }

  const role = (payload.role ?? targetUser.role).trim() || targetUser.role;

  db.prepare(
    `UPDATE users
     SET username = ?,
         role = ?,
         is_active = ?,
         profile_id = ?,
         office_id = ?,
         last_name = ?,
         first_name = ?,
         email = ?,
         mobile_phone = ?,
         country = ?,
         siret = ?,
         adeli_code = ?,
         rpps_code = ?,
         ape_naf_code = ?,
         name_suffix_text = ?,
         letter_header = ?,
         letter_footer = ?,
         signature_text = ?,
         color_hex = ?,
         bank_name_cipher = ?,
         iban_cipher = ?,
         default_agenda_view = ?,
         visible_calendars = ?,
         default_service = COALESCE(?, default_service),
         invoice_mentions = ?,
         include_free_consultations = ?,
         show_consultation_hour = ?
     WHERE id = ?`
  ).run(
    username,
    role,
    payload.isActive ? 1 : 0,
    profileId,
    officeId,
    payload.lastName.trim(),
    payload.firstName.trim(),
    payload.email.trim(),
    payload.mobilePhone.trim(),
    payload.country.trim() || 'France',
    payload.siret.trim(),
    payload.adeliCode.trim(),
    payload.rppsCode.trim(),
    payload.apeNafCode.trim(),
    payload.nameSuffixText.trim(),
    payload.letterHeader.trim(),
    payload.letterFooter.trim(),
    payload.signatureText.trim(),
    payload.colorHex.trim() || '#4d92d1',
    payload.bankName.trim() ? encryptSensitiveField(payload.bankName.trim()) : '',
    payload.iban.trim() ? encryptSensitiveField(payload.iban.trim()) : '',
    payload.defaultAgendaView.trim() || 'Semaine',
    payload.visibleCalendars.trim() || 'Tous les calendriers',
    payload.defaultService?.trim() || null,
    payload.invoiceMentions.trim(),
    payload.includeFreeConsultations ? 1 : 0,
    payload.showConsultationHour ? 1 : 0,
    userId
  );

  syncUserOffices(userId, officeIds);
  saveUserRetrocession(userId, payload);

  const nextPassword = payload.password.trim();
  if (nextPassword) {
    const passwordHash = await argon2.hash(nextPassword, {
      type: argon2.argon2id,
      memoryCost: 2 ** 16,
      timeCost: 3,
      parallelism: 1
    });

    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
  }

  // Mot de passe changé ou compte désactivé : ses sessions sont fermées.
  if (nextPassword || !payload.isActive) {
    sessions.revokeAllForUser(userId, userId === req.user.sub ? req.user.sid : undefined);
    revokeUserTokens(userId);
  } else if (role !== targetUser.role || profileId !== targetUser.profile_id) {
    closeSessionsAfterAccessChange(req, [userId]);
  }

  writeAuditLog(req.user.sub, 'UPDATE', 'users', String(userId), {
    username,
    profileId,
    officeIds,
    updatedPassword: Boolean(nextPassword)
  });

  return res.status(204).send();
});

app.delete('/api/users/:id', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ message: 'ID utilisateur invalide' });
  }

  const targetUser = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
  if (!targetUser) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  if (targetUser.username === 'admin') {
    return res.status(403).json({ message: 'Le compte admin ne peut pas être supprimé' });
  }

  if (req.user.sub === userId) {
    return res.status(403).json({ message: 'Vous ne pouvez pas supprimer votre propre compte' });
  }

  const removeUser = db.transaction(() => {
    // Le lien au compte disparaît, son nom reste dans le journal (actor_name) : « (compte supprimé) ».
    db.prepare('UPDATE audit_logs SET user_id = NULL WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM draft WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });

  removeUser();
  sessions.revokeAllForUser(userId);
  revokeUserTokens(userId);
  passwordTokens.revoke(userId);
  mfa.clearAll(userId);

  writeAuditLog(req.user.sub, 'DELETE', 'users', String(userId), {
    targetUsername: targetUser.username
  });

  return res.status(204).send();
});

app.post('/api/users/:id/reset-password', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ message: 'ID utilisateur invalide' });
  }

  const targetUser = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(userId);
  if (!targetUser) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  if (targetUser.username === 'admin') {
    return res.status(403).json({ message: 'Le mot de passe du compte admin ne peut pas être réinitialisé via cette interface' });
  }

  if (req.user.sub === userId) {
    return res.status(403).json({ message: 'Vous ne pouvez pas réinitialiser votre propre mot de passe via cette interface' });
  }

  const tempPassword = crypto.randomBytes(8).toString('hex');
  const hashedPassword = await argon2.hash(tempPassword, {
    type: argon2.argon2id,
    memoryCost: 2 ** 16,
    timeCost: 3,
    parallelism: 1
  });

  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(hashedPassword, userId);
  sessions.revokeAllForUser(userId);
  revokeUserTokens(userId);

  writeAuditLog(req.user.sub, 'UPDATE', 'users', String(userId), {
    action: 'admin_password_reset',
    targetUsername: targetUser.username,
  });

  return res.status(200).json({ tempPassword });
});

app.put('/api/users/:id/access-profile', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ message: 'ID utilisateur invalide' });
  }

  const parsed = updateUserAccessProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const targetUser = db
    .prepare('SELECT id, username, profile_id FROM users WHERE id = ?')
    .get(userId);
  if (!targetUser) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  if (targetUser.username === 'admin' && parsed.data.profileId !== 'super-admin') {
    return res.status(403).json({ message: 'Le compte admin doit rester Super Administrateur' });
  }

  const profile = db
    .prepare('SELECT id, label FROM access_profiles WHERE id = ?')
    .get(parsed.data.profileId);
  if (!profile) {
    return res.status(404).json({ message: 'Profil introuvable' });
  }

  db.prepare('UPDATE users SET profile_id = ? WHERE id = ?').run(profile.id, userId);
  if (profile.id !== targetUser.profile_id) {
    closeSessionsAfterAccessChange(req, [userId]);
  }
  writeAuditLog(req.user.sub, 'UPDATE', 'users', String(userId), {
    field: 'profile_id',
    profileId: profile.id,
    targetUsername: targetUser.username
  });

  return res.status(204).send();
});

app.get('/api/access-profiles', authMiddleware, adminOnlyMiddleware, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT id, label, description, rights_json, immutable
       FROM access_profiles
       ORDER BY immutable DESC, lower(label) ASC`
    )
    .all();

  const profiles = rows.map((row) => {
    let parsedRights;
    try {
      parsedRights = JSON.parse(row.rights_json);
    } catch {
      parsedRights = {};
    }

    return {
      id: row.id,
      label: row.label,
      description: row.description ?? '',
      immutable: Boolean(row.immutable),
      rights: normalizeAccessRights(parsedRights, false)
    };
  });

  return res.json({ profiles });
});

app.post('/api/access-profiles', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const parsed = createAccessProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const label = parsed.data.label.trim();
  const description = parsed.data.description.trim();

  const existing = db
    .prepare('SELECT id FROM access_profiles WHERE lower(label) = lower(?)')
    .get(label);

  if (existing) {
    return res.status(409).json({ message: 'Un profil avec ce nom existe deja' });
  }

  const profileId = createAccessProfileId(label);
  db.prepare(
    `INSERT INTO access_profiles (id, label, description, rights_json, immutable)
     VALUES (?, ?, ?, ?, 0)`
  ).run(profileId, label, description, JSON.stringify(buildAccessRights(false)));

  writeAuditLog(req.user.sub, 'CREATE', 'access_profiles', profileId, { label });

  return res.status(201).json({
    profile: {
      id: profileId,
      label,
      description,
      immutable: false,
      rights: buildAccessRights(false)
    }
  });
});

app.put('/api/access-profiles/:id/rights', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const profileId = String(req.params.id ?? '').trim();
  if (!profileId) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const parsed = updateAccessRightsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const profile = db
    .prepare('SELECT id, immutable FROM access_profiles WHERE id = ?')
    .get(profileId);

  if (!profile) {
    return res.status(404).json({ message: 'Profil introuvable' });
  }

  if (profile.immutable) {
    return res.status(403).json({ message: 'Profil systeme non modifiable' });
  }

  const normalizedRights = normalizeAccessRights(parsed.data.rights, false);

  db.prepare(
    `UPDATE access_profiles
     SET rights_json = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(JSON.stringify(normalizedRights), profileId);

  writeAuditLog(req.user.sub, 'UPDATE', 'access_profiles', profileId, {
    updatedRights: true
  });

  return res.status(204).send();
});

app.put('/api/auth/me/access-profile', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const parsed = updateCurrentUserAccessProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const profile = db
    .prepare('SELECT id, label FROM access_profiles WHERE id = ?')
    .get(parsed.data.profileId);

  if (!profile) {
    return res.status(404).json({ message: 'Profil introuvable' });
  }

  const currentUser = db
    .prepare('SELECT id, username FROM users WHERE id = ?')
    .get(req.user.sub);

  if (!currentUser) {
    return res.status(404).json({ message: 'Utilisateur introuvable' });
  }

  if (currentUser.username === 'admin' && parsed.data.profileId !== 'super-admin') {
    return res.status(403).json({ message: 'Le compte admin doit rester Super Administrateur' });
  }

  db.prepare('UPDATE users SET profile_id = ? WHERE id = ?').run(profile.id, req.user.sub);
  closeSessionsAfterAccessChange(req, [Number(req.user.sub)]);
  writeAuditLog(req.user.sub, 'UPDATE', 'users', String(req.user.sub), {
    field: 'profile_id',
    profileId: profile.id
  });

  return res.status(204).send();
});

// Empreinte d'un mot de passe aléatoire : vérifiée à la place de celle d'un compte inconnu ou bloqué,
// pour que la connexion prenne le même temps dans tous les cas.
const timingDecoyHash = argon2.hash(crypto.randomBytes(32).toString('hex'), { type: argon2.argon2id, memoryCost: 2 ** 16, timeCost: 3, parallelism: 1 });

/** @param {string | null} hash @param {string} password */
async function verifyLoginPassword(hash, password) {
  try {
    const valid = await argon2.verify(hash ?? await timingDecoyHash, password);
    return hash !== null && valid;
  } catch {
    return false;
  }
}

// Blocage d'un compte après des échecs de mot de passe (connexion ou mot de passe actuel redemandé).
const LOGIN_LOCK_THRESHOLD = 10;
const LOGIN_LOCK_DURATION_MINUTES = 15;

/**
 * locked_until vient de datetime('now') : heure UTC sans fuseau, à ne pas lire comme une heure
 * locale (sinon, sur un serveur à l'heure de Paris, le blocage expirait dès sa pose).
 * @param {unknown} lockedUntilValue
 */
function isLoginLocked(lockedUntilValue) {
  const lockedUntil = String(lockedUntilValue ?? '');
  const lockedUntilUtc = /(z|[+-]\d{2}:?\d{2})$/i.test(lockedUntil) ? lockedUntil : `${lockedUntil.replace(' ', 'T')}Z`;
  return Boolean(lockedUntil && new Date(lockedUntilUtc) > new Date());
}

/** Un échec de plus ; au LOGIN_LOCK_THRESHOLD-ième, le compte est bloqué. @param {number} userId */
function recordFailedPassword(userId) {
  db.prepare(
    `UPDATE users SET
       failed_login_attempts = failed_login_attempts + 1,
       locked_until = CASE
         WHEN failed_login_attempts + 1 >= ? THEN datetime('now', ?)
         ELSE locked_until
       END
     WHERE id = ?`
  ).run(LOGIN_LOCK_THRESHOLD, `+${LOGIN_LOCK_DURATION_MINUTES} minutes`, userId);
}

/** Mot de passe actuel essayé trop de fois : réponse 429 par le gestionnaire d'erreurs. */
class OwnPasswordLockedError extends Error {
  constructor() {
    super(`Trop d'essais de mot de passe : votre compte est bloqué ${LOGIN_LOCK_DURATION_MINUTES} minutes. Réessayez plus tard.`);
    this.statusCode = 429;
  }
}

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    writeAuthSecurityLog(req, 'login_attempt_rejected', {
      reason: 'invalid_payload',
      statusCode: 400,
      attemptedUsername: String(req.body?.username ?? '').trim().slice(0, 120) || null,
      issuesCount: parsed.error.issues.length
    });
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const attemptedUsername = parsed.data.username.trim().slice(0, 120);

  const user = db
    .prepare(
      `SELECT u.id, u.username, u.password_hash, u.role, u.is_active, u.profile_id, u.must_change_password,
              u.failed_login_attempts, u.locked_until,
              p.label AS profile_label
       FROM users u
       LEFT JOIN access_profiles p ON p.id = u.profile_id
       WHERE lower(u.username) = lower(?)`
    )
    .get(parsed.data.username);

  // Rien ne doit distinguer un compte inconnu, bloqué ou désactivé d'un mauvais mot de passe :
  // même réponse, et un mot de passe vérifié dans tous les cas (même durée de réponse).
  // Pendant un blocage, le mot de passe n'est pas jugé : la réponse ne peut pas servir à le deviner.
  const isLocked = isLoginLocked(user?.locked_until);
  const validPassword = await verifyLoginPassword(user && !isLocked ? user.password_hash : null, parsed.data.password);

  if (!user) {
    writeAuthSecurityLog(req, 'login_attempt_failed', {
      reason: 'unknown_user',
      statusCode: 401,
      attemptedUsername
    });
    return res.status(401).json({ message: 'Identifiants invalides' });
  }

  if (isLocked) {
    writeAuthSecurityLog(req, 'login_attempt_failed', {
      reason: 'account_locked',
      statusCode: 401,
      attemptedUsername,
      userId: Number(user.id),
      lockedUntil: user.locked_until
    });
    return res.status(401).json({ message: 'Identifiants invalides' });
  }

  if (validPassword && !user.is_active) {
    writeAuthSecurityLog(req, 'login_attempt_failed', {
      reason: 'inactive_user',
      statusCode: 403,
      attemptedUsername,
      userId: Number(user.id)
    });
    return res.status(403).json({ message: 'Compte desactive' });
  }

  // Compte d'amorçage avant la création du cabinet : son mot de passe d'origine est public. L'accepter
  // permettrait de prendre l'instance en main sans le code d'installation.
  if (validPassword && parsed.data.password === 'admin' && getSetupStatusSnapshot().requiresSetup) {
    writeAuthSecurityLog(req, 'login_attempt_failed', {
      reason: 'setup_required',
      statusCode: 403,
      attemptedUsername,
      userId: Number(user.id)
    });
    return res.status(403).json({ message: 'Terminez d\'abord l\'installation : ouvrez l\'application dans le navigateur, avec le code d\'installation.' });
  }

  if (!validPassword) {
    recordFailedPassword(user.id);

    writeAuthSecurityLog(req, 'login_attempt_failed', {
      reason: 'invalid_password',
      statusCode: 401,
      attemptedUsername,
      userId: Number(user.id)
    });
    return res.status(401).json({ message: 'Identifiants invalides' });
  }

  db.prepare('UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id);

  const remember = Boolean(parsed.data.remember);

  // Second facteur : la session n'est ouverte qu'après lui. Politique « désactivée » :
  // connexion comme avant, les facteurs enregistrés sont gardés mais pas demandés.
  const policy = mfaPolicy();
  if (policy !== 'disabled') {
    const factors = mfa.status(user.id);
    if (factors.enabled) {
      writeAuthSecurityLog(req, 'login_password_accepted', { reason: 'second_factor_required', statusCode: 200, attemptedUsername, userId: Number(user.id) });
      return res.json({
        mfaRequired: true,
        pendingToken: mfa.createPending(user.id, remember, 'verify'),
        methods: { totp: factors.totp, passkey: factors.passkeys.length > 0, recoveryCode: factors.recoveryCodesRemaining > 0 }
      });
    }
    if (policy === 'required') {
      writeAuthSecurityLog(req, 'login_password_accepted', { reason: 'second_factor_enrollment_required', statusCode: 200, attemptedUsername, userId: Number(user.id) });
      return res.json({ mfaEnrollmentRequired: true, pendingToken: mfa.createPending(user.id, remember, 'enroll') });
    }
  }

  return res.json(openSession(req, res, user, remember, attemptedUsername));
});

/**
 * Ouvre la session (cookies) une fois toutes les vérifications passées : mot de passe, et
 * second facteur s'il est demandé. Seuls la connexion et les routes de second facteur l'appellent.
 * @param {any} req @param {any} res @param {any} user @param {boolean} remember @param {string} attemptedUsername
 */
function openSession(req, res, user, remember, attemptedUsername) {
  // L'adresse des liens envoyés par e-mail n'est retenue qu'ici, une fois la connexion complète
  // (second facteur compris) : un mot de passe volé ne suffit pas à la détourner.
  const account = db.prepare('SELECT role, profile_id FROM users WHERE id = ?').get(user.id);
  if (account && (account.role === 'admin' || account.profile_id === SUPER_ADMIN_PROFILE_ID)) {
    rememberAdminOrigin(req);
  }

  const token = signTokenForSession(user, remember);
  const secureCookies = shouldUseSecureCookies(req);
  res.cookie(SESSION_COOKIE_NAME, token, buildSessionCookieOptions(remember, secureCookies));
  res.cookie(CSRF_COOKIE_NAME, generateCsrfToken(), buildCsrfCookieOptions(remember, secureCookies));

  writeAuditLog(user.id, 'LOGIN', 'auth', String(user.id));
  writeAuthSecurityLog(req, 'login_attempt_succeeded', {
    reason: 'authenticated',
    statusCode: 200,
    attemptedUsername,
    userId: Number(user.id)
  });

  const access = getUserAccessContext(user.id);

  return {
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      profileId: access?.profileId ?? null,
      profileLabel: access?.profileLabel ?? null,
      displayName: access?.displayName ?? user.username,
      officeIds: access?.officeIds ?? [],
      offices: access?.offices ?? [],
      rights: access?.rights ?? buildAccessRights(false),
      rightsByOffice: access?.rightsByOffice ?? {},
      mustChangePassword: user.must_change_password === 1
    }
  };
}

app.post('/api/auth/logout', authMiddleware, (req, res) => {
  sessions.revoke(req.user.sid);
  const secureCookies = shouldUseSecureCookies(req);
  clearSessionCookie(res, secureCookies);
  clearCsrfCookie(res, secureCookies);
  writeAuditLog(req.user.sub, 'LOGOUT', 'auth', String(req.user.sub));
  res.status(204).send();
});

// ---------------------------------------------------------------------------
// Double authentification (application TOTP, passkeys, codes de secours)
// ---------------------------------------------------------------------------

const MFA_POLICY_CONFIG_KEY = 'mfa_policy';
const MFA_STEP_EXPIRED_MESSAGE = 'Cette étape de connexion a expiré. Saisissez à nouveau votre identifiant et votre mot de passe.';
const MFA_WRONG_CODE_MESSAGE = 'Code incorrect. Vérifiez-le puis réessayez.';
const MFA_LOCKED_MESSAGE = `Trop d'essais : la connexion de ce compte est bloquée ${MFA_LOCK_MINUTES} minutes.`;
const PASSKEY_INSECURE_MESSAGE = 'Les passkeys et clés de sécurité ne fonctionnent qu\'en HTTPS (ou sur localhost). Utilisez une application d\'authentification.';

/** « facultative » tant qu'aucun administrateur n'a changé le réglage. */
function mfaPolicy() {
  const value = String(db.prepare('SELECT value FROM config WHERE key = ?').get(MFA_POLICY_CONFIG_KEY)?.value ?? '');
  return MFA_POLICIES.includes(/** @type {any} */ (value)) ? value : 'optional';
}

/** @param {number} userId @param {string} event @param {Record<string, unknown>} [details] @param {number | null} [actorId] */
function auditMfa(userId, event, details = {}, actorId = userId) {
  writeAuditLog(actorId, 'SECURITY', 'mfa', String(userId), { event, ...details });
}

/**
 * Site WebAuthn : OSTEOSOFT_PUBLIC_URL, sinon l'adresse réelle de connexion. null hors contexte
 * sécurisé (HTTP sur une adresse IP du réseau local) : les navigateurs y refusent les passkeys.
 * @param {any} req
 */
function webauthnContext(req) {
  let origin = publicUrl;
  if (!origin) {
    const host = String(req.get('host') ?? '').toLowerCase();
    if (!/^([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d{1,5})?$/.test(host)) return null;
    origin = `${req.protocol === 'https' ? 'https' : 'http'}://${host}`;
  }
  const url = new URL(origin);
  const secure = url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname.endsWith('.localhost');
  // Une adresse IP n'est jamais un identifiant de site WebAuthn valable.
  if (!secure || /^[\d.]+$/.test(url.hostname) || url.hostname.startsWith('[')) return null;
  return { origin: url.origin, rpID: url.hostname };
}

/** @param {number} userId */
function loadActiveLoginUser(userId) {
  /** @type {any} */
  const user = db.prepare('SELECT id, username, role, is_active, profile_id, must_change_password FROM users WHERE id = ?').get(userId);
  return user && user.is_active ? user : null;
}

/**
 * Mot de passe actuel redemandé dans une session ouverte (profil, double authentification, jetons…).
 * Ses échecs comptent comme des échecs de connexion : au 10e, le compte est bloqué 15 minutes, pour
 * ces vérifications comme pour la connexion. Pendant le blocage, lève OwnPasswordLockedError (429).
 * @param {number} userId @param {unknown} password
 */
async function verifyOwnPassword(userId, password) {
  /** @type {any} */
  const row = db.prepare('SELECT password_hash, locked_until FROM users WHERE id = ?').get(userId);
  if (!row) return false;
  if (isLoginLocked(row.locked_until)) throw new OwnPasswordLockedError();
  // Aucun mot de passe saisi : refusé, sans compter d'essai.
  if (typeof password !== 'string' || !password) return false;
  let valid = false;
  if (password.length <= 256) {
    try {
      valid = await argon2.verify(row.password_hash, password);
    } catch {
      valid = false;
    }
  }
  if (valid) {
    db.prepare('UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?').run(userId);
  } else {
    recordFailedPassword(userId);
  }
  return valid;
}

const mfaLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  handler: (req, res) => {
    writeAuthSecurityLog(req, 'mfa_rate_limit_blocked', { reason: 'rate_limit', statusCode: 429 });
    return res.status(429).json({ message: 'Trop de tentatives. Réessayez dans quelques minutes.' });
  }
});

/**
 * Second facteur réussi à la connexion : étape consommée, session ouverte.
 * @param {any} req @param {any} res @param {string} pendingToken @param {any} user @param {boolean} remember
 */
function completeMfaLogin(req, res, pendingToken, user, remember) {
  if (!mfa.consumePending(pendingToken)) {
    return res.status(401).json({ message: MFA_STEP_EXPIRED_MESSAGE });
  }
  mfa.resetFailures(user.id);
  return res.json(openSession(req, res, user, remember, String(user.username)));
}

/**
 * Échec de second facteur : compté pour le verrouillage du compte, journalisé sans le code.
 * @param {any} req @param {any} res @param {number} userId @param {string} method
 */
function failMfa(req, res, userId, method) {
  const locked = mfa.recordFailure(userId);
  auditMfa(userId, 'second_factor_failed', { method, locked }, null);
  writeAuthSecurityLog(req, 'mfa_attempt_failed', { reason: locked ? 'locked' : 'invalid_second_factor', method, userId, statusCode: locked ? 429 : 401 });
  return res.status(locked ? 429 : 401).json({ message: locked ? MFA_LOCKED_MESSAGE : MFA_WRONG_CODE_MESSAGE });
}

/** Lit l'étape « second facteur » de la connexion ; répond lui-même en cas de refus. */
function readVerifyStep(req, res) {
  const entry = mfa.getPending(req.body?.pendingToken, 'verify');
  const user = entry ? loadActiveLoginUser(entry.userId) : null;
  if (!entry || !user) {
    res.status(401).json({ message: MFA_STEP_EXPIRED_MESSAGE });
    return null;
  }
  if (mfa.isLocked(user.id)) {
    writeAuthSecurityLog(req, 'mfa_attempt_failed', { reason: 'locked', userId: Number(user.id), statusCode: 429 });
    res.status(429).json({ message: MFA_LOCKED_MESSAGE });
    return null;
  }
  return { entry, user };
}

// Connexion, étape 2 : code de l'application ou code de secours.
app.post('/api/auth/mfa/verify', mfaLimiter, (req, res) => {
  const step = readVerifyStep(req, res);
  if (!step) return;
  const { entry, user } = step;
  const method = req.body?.method === 'recovery' ? 'recovery' : 'totp';
  const ok = method === 'recovery' ? mfa.useRecoveryCode(user.id, req.body?.code) : mfa.verifyTotp(user.id, req.body?.code);
  if (!ok) return failMfa(req, res, Number(user.id), method);
  if (method === 'recovery') {
    auditMfa(Number(user.id), 'recovery_code_used', { remaining: mfa.remainingRecoveryCodes(user.id) });
  }
  return completeMfaLogin(req, res, req.body.pendingToken, user, entry.remember);
});

// Connexion, étape 2 : passkey. Le défi est propre à cette étape et ne sert qu'une fois.
app.post('/api/auth/mfa/passkey/options', mfaLimiter, async (req, res) => {
  const step = readVerifyStep(req, res);
  if (!step) return;
  const context = webauthnContext(req);
  if (!context) return res.status(400).json({ message: PASSKEY_INSECURE_MESSAGE });
  const options = await generateAuthenticationOptions({
    rpID: context.rpID,
    allowCredentials: mfa.passkeyDescriptors(step.user.id),
    userVerification: 'preferred'
  });
  step.entry.challenge = options.challenge;
  return res.json(options);
});

app.post('/api/auth/mfa/passkey/verify', mfaLimiter, async (req, res) => {
  const step = readVerifyStep(req, res);
  if (!step) return;
  const { entry, user } = step;
  const expectedChallenge = entry.challenge;
  delete entry.challenge;
  const context = webauthnContext(req);
  const passkey = typeof req.body?.response?.id === 'string' ? mfa.passkeyForUser(user.id, req.body.response.id) : null;
  if (!context || !expectedChallenge || !passkey) return failMfa(req, res, Number(user.id), 'passkey');
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: req.body.response,
      expectedChallenge,
      expectedOrigin: context.origin,
      expectedRPID: context.rpID,
      credential: passkey.credential,
      requireUserVerification: false
    });
  } catch {
    verification = null;
  }
  if (!verification?.verified) return failMfa(req, res, Number(user.id), 'passkey');
  mfa.touchPasskey(passkey.rowId, verification.authenticationInfo.newCounter);
  return completeMfaLogin(req, res, req.body.pendingToken, user, entry.remember);
});

/**
 * Activation d'un facteur : depuis le profil (session ouverte), ou pendant la connexion quand
 * le cabinet l'exige (étape « enroll » : pas encore de session, elle s'ouvre à la fin).
 */
function mfaSubject(req, res, next) {
  if (req.body?.pendingToken !== undefined) {
    const entry = mfa.getPending(req.body.pendingToken, 'enroll');
    const user = entry ? loadActiveLoginUser(entry.userId) : null;
    if (!entry || !user) return res.status(401).json({ message: MFA_STEP_EXPIRED_MESSAGE });
    req.mfaUser = user;
    req.mfaEnroll = { token: req.body.pendingToken, entry };
    return next();
  }
  return authMiddleware(req, res, () => {
    const user = loadActiveLoginUser(Number(req.user.sub));
    if (!user) return res.status(401).json({ message: 'Session expirée' });
    req.mfaUser = user;
    return next();
  });
}

/**
 * Un facteur vient d'être ajouté. Première activation : 10 codes de secours, montrés une seule
 * fois. Pendant la connexion : la session s'ouvre.
 */
function finishEnrollment(req, res) {
  const userId = Number(req.mfaUser.id);
  const recoveryCodes = mfa.remainingRecoveryCodes(userId) === 0 ? mfa.regenerateRecoveryCodes(userId) : null;
  if (recoveryCodes) auditMfa(userId, 'recovery_codes_generated');
  if (req.mfaEnroll) {
    if (!mfa.consumePending(req.mfaEnroll.token)) return res.status(401).json({ message: MFA_STEP_EXPIRED_MESSAGE });
    return res.json({ recoveryCodes, ...openSession(req, res, req.mfaUser, req.mfaEnroll.entry.remember, String(req.mfaUser.username)) });
  }
  return res.json({ recoveryCodes, status: mfa.status(userId) });
}

app.get('/api/profile/mfa', authMiddleware, (req, res) => {
  return res.json({ policy: mfaPolicy(), ...mfa.status(Number(req.user.sub)) });
});

/**
 * Ajout d'un facteur depuis le profil : mot de passe redemandé, pour qu'une session volée ne
 * suffise pas à enregistrer le facteur d'un attaquant. Pendant la connexion, le mot de passe
 * vient d'être vérifié.
 */
async function checkAddFactor(req, res) {
  if (mfaPolicy() === 'disabled') {
    res.status(403).json({ message: 'La double authentification est désactivée pour ce cabinet.' });
    return false;
  }
  if (!req.mfaEnroll && !(await verifyOwnPassword(Number(req.mfaUser.id), req.body?.password))) {
    auditMfa(Number(req.mfaUser.id), 'mfa_change_refused', { reason: 'wrong_password' });
    res.status(403).json({ message: 'Mot de passe incorrect : saisissez votre mot de passe actuel pour ajouter une méthode.' });
    return false;
  }
  return true;
}

app.post('/api/profile/mfa/totp/start', mfaLimiter, mfaSubject, async (req, res) => {
  if (!(await checkAddFactor(req, res))) return;
  const setup = await mfa.startTotp(Number(req.mfaUser.id), String(req.mfaUser.username));
  if (!setup) return res.status(409).json({ message: 'Une application d\'authentification est déjà active.' });
  return res.json(setup);
});

app.post('/api/profile/mfa/totp/confirm', mfaLimiter, mfaSubject, (req, res) => {
  const userId = Number(req.mfaUser.id);
  if (!mfa.confirmTotp(userId, req.body?.code)) {
    return res.status(400).json({ message: MFA_WRONG_CODE_MESSAGE });
  }
  auditMfa(userId, 'totp_enabled');
  return finishEnrollment(req, res);
});

app.post('/api/profile/mfa/passkeys/options', mfaLimiter, mfaSubject, async (req, res) => {
  if (!(await checkAddFactor(req, res))) return;
  const context = webauthnContext(req);
  if (!context) return res.status(400).json({ message: PASSKEY_INSECURE_MESSAGE });
  const userId = Number(req.mfaUser.id);
  const options = await generateRegistrationOptions({
    rpName: 'OsteoSoft',
    rpID: context.rpID,
    userName: String(req.mfaUser.username),
    userID: new TextEncoder().encode(`osteosoft-user-${userId}`),
    attestationType: 'none',
    excludeCredentials: mfa.passkeyDescriptors(userId),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' }
  });
  if (req.mfaEnroll) req.mfaEnroll.entry.challenge = options.challenge;
  else mfa.setRegistrationChallenge(userId, options.challenge);
  return res.json(options);
});

app.post('/api/profile/mfa/passkeys', mfaLimiter, mfaSubject, async (req, res) => {
  const userId = Number(req.mfaUser.id);
  let expectedChallenge;
  if (req.mfaEnroll) {
    expectedChallenge = req.mfaEnroll.entry.challenge;
    delete req.mfaEnroll.entry.challenge;
  } else {
    expectedChallenge = mfa.takeRegistrationChallenge(userId);
  }
  const context = webauthnContext(req);
  if (!context) return res.status(400).json({ message: PASSKEY_INSECURE_MESSAGE });
  const name = String(req.body?.name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Clé de sécurité';
  let verification;
  try {
    verification = expectedChallenge ? await verifyRegistrationResponse({
      response: req.body?.response,
      expectedChallenge,
      expectedOrigin: context.origin,
      expectedRPID: context.rpID,
      requireUserVerification: false
    }) : null;
  } catch {
    verification = null;
  }
  if (!verification?.verified || !verification.registrationInfo) {
    auditMfa(userId, 'passkey_registration_failed');
    return res.status(400).json({ message: 'La passkey n\'a pas pu être enregistrée. Réessayez.' });
  }
  try {
    mfa.addPasskey(userId, verification.registrationInfo.credential, name);
  } catch {
    return res.status(409).json({ message: 'Cette passkey est déjà enregistrée.' });
  }
  auditMfa(userId, 'passkey_added', { name });
  return finishEnrollment(req, res);
});

/**
 * Retrait d'un facteur ou nouveaux codes : mot de passe redemandé. En politique « obligatoire »,
 * le dernier facteur ne peut pas être retiré.
 */
async function checkSensitiveMfaChange(req, res, removing) {
  const userId = Number(req.user.sub);
  if (!(await verifyOwnPassword(userId, req.body?.password))) {
    auditMfa(userId, 'mfa_change_refused', { reason: 'wrong_password' });
    res.status(403).json({ message: 'Mot de passe incorrect.' });
    return null;
  }
  if (removing && mfaPolicy() === 'required') {
    const factors = mfa.status(userId);
    if ((factors.totp ? 1 : 0) + factors.passkeys.length <= 1) {
      res.status(409).json({ message: 'La double authentification est obligatoire dans ce cabinet : gardez au moins une méthode.' });
      return null;
    }
  }
  return userId;
}

app.post('/api/profile/mfa/totp/remove', mfaLimiter, authMiddleware, async (req, res) => {
  const userId = await checkSensitiveMfaChange(req, res, true);
  if (userId === null) return;
  if (!mfa.removeTotp(userId)) return res.status(404).json({ message: 'Aucune application d\'authentification active.' });
  mfa.dropRecoveryCodesIfNoFactor(userId);
  auditMfa(userId, 'totp_removed');
  return res.json({ status: mfa.status(userId) });
});

app.post('/api/profile/mfa/passkeys/:id/remove', mfaLimiter, authMiddleware, async (req, res) => {
  const passkeyId = Number(req.params.id);
  const userId = await checkSensitiveMfaChange(req, res, true);
  if (userId === null) return;
  if (!Number.isInteger(passkeyId) || !mfa.removePasskey(userId, passkeyId)) {
    return res.status(404).json({ message: 'Passkey introuvable.' });
  }
  mfa.dropRecoveryCodesIfNoFactor(userId);
  auditMfa(userId, 'passkey_removed', { passkeyId });
  return res.json({ status: mfa.status(userId) });
});

app.post('/api/profile/mfa/recovery-codes', mfaLimiter, authMiddleware, async (req, res) => {
  const userId = await checkSensitiveMfaChange(req, res, false);
  if (userId === null) return;
  if (!mfa.hasFactor(userId)) return res.status(409).json({ message: 'Activez d\'abord une méthode de double authentification.' });
  const recoveryCodes = mfa.regenerateRecoveryCodes(userId);
  auditMfa(userId, 'recovery_codes_regenerated');
  return res.json({ recoveryCodes, status: mfa.status(userId) });
});

// Politique du cabinet (administrateurs).
app.get('/api/settings/mfa-policy', authMiddleware, adminOnlyMiddleware, (_req, res) => {
  return res.json({ policy: mfaPolicy() });
});

app.put('/api/settings/mfa-policy', authMiddleware, adminOnlyMiddleware, (req, res) => {
  const policy = req.body?.policy;
  if (!MFA_POLICIES.includes(policy)) return res.status(400).json({ message: 'Réglage invalide' });
  const previous = mfaPolicy();
  db.prepare(
    `INSERT INTO config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(MFA_POLICY_CONFIG_KEY, policy);
  writeAuditLog(req.user.sub, 'SECURITY', 'mfa', null, { event: 'policy_changed', from: previous, to: policy });
  return res.json({ policy });
});

/**
 * Remise à zéro des seconds facteurs d'un compte : tout est supprimé, sessions fermées.
 * @param {number} userId @param {number | null} actorId @param {string} reason
 */
function resetUserMfa(userId, actorId, reason) {
  mfa.clearAll(userId);
  const sessionsClosed = sessions.revokeAllForUser(userId);
  revokeUserTokens(userId);
  auditMfa(userId, 'second_factor_reset', { reason, sessionsClosed }, actorId);
  return sessionsClosed;
}

// Un administrateur réinitialise le second facteur d'un autre compte, après son propre mot de passe.
app.post('/api/users/:id/mfa/reset', mfaLimiter, authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ message: 'ID utilisateur invalide' });
  if (userId === Number(req.user.sub)) {
    return res.status(403).json({ message: 'Vous ne pouvez pas réinitialiser votre propre double authentification.' });
  }
  if (!(await verifyOwnPassword(Number(req.user.sub), req.body?.password))) {
    auditMfa(userId, 'second_factor_reset_refused', { reason: 'wrong_admin_password' }, Number(req.user.sub));
    return res.status(403).json({ message: 'Mot de passe incorrect.' });
  }
  /** @type {any} */
  const target = db.prepare('SELECT id, username, email FROM users WHERE id = ?').get(userId);
  if (!target) return res.status(404).json({ message: 'Utilisateur introuvable' });
  const sessionsClosed = resetUserMfa(userId, Number(req.user.sub), 'admin');
  const email = String(target.email ?? '').trim();
  if (email && systemMailer.available()) {
    void sendSystemMail({
      to: email,
      subject: 'Votre double authentification OsteoSoft a été réinitialisée',
      text: [
        'Bonjour,',
        '',
        `Un administrateur de votre cabinet vient de réinitialiser la double authentification de votre compte OsteoSoft (identifiant : ${target.username}).`,
        'Vos sessions ouvertes ont été fermées. Vous pourrez réactiver la double authentification depuis votre profil.',
        '',
        'Si vous n\'étiez pas au courant, prévenez sans attendre l\'administrateur de votre cabinet.'
      ].join('\n')
    }).catch(() => {});
  }
  return res.json({ sessionsClosed });
});

/**
 * Dernier recours (script reset-admin-access.mjs, sur le serveur) : un administrateur qui a tout
 * perdu. Mot de passe temporaire, seconds facteurs supprimés, sessions fermées, trace d'audit,
 * alerte à l'adresse e-mail du cabinet si l'envoi est configuré.
 * @param {string} username
 */
export async function resetAdminAccess(username) {
  /** @type {any} */
  const user = db.prepare('SELECT id, username, role, profile_id, is_active FROM users WHERE lower(username) = lower(?)').get(String(username ?? '').trim());
  if (!user) throw new Error('Aucun compte ne porte cet identifiant.');
  if (!user.is_active) throw new Error('Ce compte est désactivé : rien n\'a été modifié.');
  if (user.role !== 'admin' && user.profile_id !== SUPER_ADMIN_PROFILE_ID) {
    throw new Error('Ce compte n\'est pas administrateur : un administrateur du cabinet peut le réinitialiser depuis Paramètres › Équipe.');
  }
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id, memoryCost: 2 ** 16, timeCost: 3, parallelism: 1 });
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_login_attempts = 0, locked_until = NULL WHERE id = ?')
    .run(passwordHash, user.id);
  passwordTokens.revoke(Number(user.id));
  const sessionsClosed = resetUserMfa(Number(user.id), null, 'server_script');
  writeAuditLog(null, 'SECURITY', 'users', String(user.id), { event: 'admin_access_reset_by_server_script', sessionsClosed });

  let alertSent = false;
  /** @type {any} */
  const office = db.prepare("SELECT email FROM offices WHERE trim(coalesce(email, '')) <> '' ORDER BY id LIMIT 1").get();
  const officeEmail = String(office?.email ?? '').trim();
  if (officeEmail && systemMailer.available()) {
    try {
      await sendSystemMail({
        to: officeEmail,
        subject: 'Alerte OsteoSoft : accès administrateur réinitialisé',
        text: [
          'Bonjour,',
          '',
          `L'accès du compte administrateur « ${user.username} » vient d'être réinitialisé directement sur le serveur OsteoSoft :`,
          'mot de passe temporaire, double authentification supprimée, sessions fermées.',
          '',
          'Si personne de votre cabinet n\'a demandé cette opération, contactez sans attendre la personne qui gère votre serveur.'
        ].join('\n')
      });
      alertSent = true;
    } catch {
      alertSent = false;
    }
  }
  return { username: String(user.username), temporaryPassword, alertSent };
}

// ---------------------------------------------------------------------------
// Mot de passe oublié et invitations (liens à usage unique envoyés par e-mail)
// ---------------------------------------------------------------------------

const PUBLIC_ORIGIN_CONFIG_KEY = 'public_origin';
const PASSWORD_RESET_GENERIC_MESSAGE = 'Si un compte correspond, un e-mail vient d\'être envoyé. Le lien est valable 15 minutes.';
const PASSWORD_LINK_INVALID_MESSAGE = 'Ce lien n\'est plus valable : il a expiré, a déjà servi ou a été remplacé par une demande plus récente.';
const PASSWORD_RESET_MAX_PER_ACCOUNT_PER_HOUR = 3;

/**
 * Adresse mise dans les liens des e-mails : OSTEOSOFT_PUBLIC_URL, sinon la dernière adresse
 * utilisée par un administrateur pour se connecter. Jamais l'en-tête Host de la demande de
 * réinitialisation : un attaquant pourrait y glisser son propre domaine et capter le lien.
 */
function publicOrigin() {
  if (publicUrl) return publicUrl;
  return String(db.prepare('SELECT value FROM config WHERE key = ?').get(PUBLIC_ORIGIN_CONFIG_KEY)?.value ?? '');
}

/** À la connexion d'un administrateur : l'adresse réelle de son navigateur. */
function rememberAdminOrigin(req) {
  const host = String(req.get('host') ?? '');
  if (!/^([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d{1,5})?$/i.test(host)) return;
  const origin = `${req.protocol === 'https' ? 'https' : 'http'}://${host.toLowerCase()}`;
  if (origin === publicOrigin()) return;
  db.prepare(
    `INSERT INTO config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(PUBLIC_ORIGIN_CONFIG_KEY, origin);
}

/** Un lien peut être envoyé : une boîte d'envoi existe et l'adresse publique est connue. */
function passwordLinksAvailable() {
  return Boolean(publicOrigin()) && systemMailer.available();
}

/**
 * Lien vers l'écran « choisir un mot de passe ». Le jeton est dans le fragment (#) : il
 * n'est jamais envoyé au serveur, ni écrit dans un journal d'accès, ni transmis en Referer.
 * @param {'jeton' | 'invitation'} kind @param {string} token
 */
function passwordLink(kind, token) {
  return `${publicOrigin()}/mot-de-passe#${kind}=${token}`;
}

/**
 * Invitation : lien de 72 heures pour choisir son mot de passe. Renvoie false si l'e-mail
 * n'est pas parti (l'administrateur peut alors réinitialiser le mot de passe à la main).
 * @param {number} userId @param {number | null} actorId
 */
async function sendInvitation(userId, actorId) {
  /** @type {any} */
  const user = db.prepare('SELECT u.id, u.username, u.email, u.first_name, (SELECT name FROM offices WHERE id = u.office_id) AS office_name FROM users u WHERE u.id = ?').get(userId);
  const email = String(user?.email ?? '').trim();
  if (!user || !email || !passwordLinksAvailable()) return false;
  const token = passwordTokens.issue(userId, 'invite', INVITE_TOKEN_TTL_MS);
  try {
    await sendSystemMail({
      to: email,
      subject: 'Invitation à OsteoSoft',
      text: [
        `Bonjour${user.first_name ? ` ${user.first_name}` : ''},`,
        '',
        `Un compte OsteoSoft vient d'être créé pour vous${user.office_name ? ` (${user.office_name})` : ''}.`,
        `Votre identifiant : ${user.username}`,
        '',
        'Pour choisir votre mot de passe, ouvrez ce lien dans les 72 heures :',
        '',
        passwordLink('invitation', token),
        '',
        'Le lien ne sert qu\'une fois. Passé ce délai, demandez une nouvelle invitation à l\'administrateur du cabinet.'
      ].join('\n')
    });
    writeAuditLog(actorId, 'SECURITY', 'users', String(userId), { event: 'invitation_sent' });
    return true;
  } catch {
    writeAuditLog(actorId, 'SECURITY', 'users', String(userId), { event: 'invitation_failed' });
    return false;
  }
}

/** Envoie un e-mail de l'application ; en cas d'échec, seul le code d'erreur est journalisé. */
async function sendSystemMail(mail) {
  try {
    return await systemMailer.send(mail);
  } catch (error) {
    console.warn('Envoi d\'un e-mail de l\'application impossible :', String(error?.code ?? error?.name ?? 'erreur'));
    throw error;
  }
}

function accountLabel(user) {
  return `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim();
}

const passwordResetRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  handler: (req, res) => {
    writeAuthSecurityLog(req, 'password_reset_rate_limit_blocked', { reason: 'rate_limit', statusCode: 429 });
    return res.status(429).json({ message: 'Trop de demandes. Réessayez dans un quart d\'heure.' });
  }
});

const passwordResetConfirmLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  handler: (req, res) => {
    writeAuthSecurityLog(req, 'password_reset_rate_limit_blocked', { reason: 'rate_limit', statusCode: 429 });
    return res.status(429).json({ message: 'Trop de tentatives. Réessayez dans un quart d\'heure.' });
  }
});

app.get('/api/auth/password-reset/available', publicEndpointLimiter, (_req, res) => {
  return res.json({ available: passwordLinksAvailable() });
});

/** Traite une demande après la réponse : même délai et même réponse, que le compte existe ou non. */
async function handlePasswordResetRequest(req, identifier) {
  const attemptedIdentifier = identifier.slice(0, 120);
  if (!passwordLinksAvailable()) {
    writeAuthSecurityLog(req, 'password_reset_requested', { reason: 'mail_unavailable', attemptedIdentifier, sent: false });
    return;
  }
  // Identifiant d'abord ; sinon une adresse e-mail portée par un seul compte actif.
  /** @type {any} */
  let user = db.prepare('SELECT id, username, email, first_name, last_name, is_active FROM users WHERE lower(username) = lower(?)').get(identifier);
  if (!user) {
    const byEmail = db.prepare('SELECT id, username, email, first_name, last_name, is_active FROM users WHERE lower(email) = lower(?) AND is_active = 1').all(identifier);
    user = byEmail.length === 1 ? byEmail[0] : null;
  }
  const email = String(user?.email ?? '').trim();
  if (!user || !user.is_active || !email) {
    writeAuthSecurityLog(req, 'password_reset_requested', {
      reason: !user ? 'unknown_account' : (!user.is_active ? 'inactive_account' : 'no_email'),
      attemptedIdentifier,
      userId: user ? Number(user.id) : null,
      sent: false
    });
    return;
  }
  if (passwordTokens.countRecent(user.id, 'reset', 60 * 60 * 1000) >= PASSWORD_RESET_MAX_PER_ACCOUNT_PER_HOUR) {
    writeAuthSecurityLog(req, 'password_reset_requested', { reason: 'account_rate_limited', attemptedIdentifier, userId: Number(user.id), sent: false });
    return;
  }
  const token = passwordTokens.issue(user.id, 'reset', RESET_TOKEN_TTL_MS);
  try {
    const via = await sendSystemMail({
      to: email,
      subject: 'Réinitialisation de votre mot de passe OsteoSoft',
      text: [
        'Bonjour,',
        '',
        `Une demande de nouveau mot de passe a été faite pour votre compte OsteoSoft (identifiant : ${user.username}).`,
        'Pour choisir votre nouveau mot de passe, ouvrez ce lien dans les 15 minutes :',
        '',
        passwordLink('jeton', token),
        '',
        'Le lien ne sert qu\'une fois.',
        'Si vous n\'êtes pas à l\'origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable.'
      ].join('\n')
    });
    writeAuthSecurityLog(req, 'password_reset_requested', { reason: 'link_sent', attemptedIdentifier, userId: Number(user.id), sent: true, via });
  } catch {
    writeAuthSecurityLog(req, 'password_reset_requested', { reason: 'mail_failed', attemptedIdentifier, userId: Number(user.id), sent: false });
  }
}

app.post('/api/auth/password-reset/request', passwordResetRequestLimiter, (req, res) => {
  const identifier = String(req.body?.identifier ?? '').trim().slice(0, 254);
  // Réponse envoyée avant tout traitement : identique et aussi rapide pour tout identifiant.
  res.status(202).json({ message: PASSWORD_RESET_GENERIC_MESSAGE });
  if (identifier) {
    void handlePasswordResetRequest(req, identifier).catch(() => {});
  }
});

/**
 * Choix du mot de passe depuis un lien (mot de passe oublié ou invitation).
 * Point d'accroche de la double authentification (phase 2b) : cette route n'ouvre JAMAIS de
 * session. Le nouveau mot de passe ne sert qu'à se connecter ensuite par l'écran de connexion,
 * qui demandera le second facteur : changer de mot de passe ne permet pas de le contourner.
 */
app.post('/api/auth/password-reset/confirm', passwordResetConfirmLimiter, async (req, res) => {
  const password = String(req.body?.password ?? '').trim();
  // Le mot de passe est vérifié avant d'utiliser le lien : une faute de saisie ne le gâche pas.
  if (!isStrongPassword(password)) {
    return res.status(400).json({ message: WEAK_PASSWORD_MESSAGE });
  }
  const consumed = passwordTokens.consume(req.body?.token);
  /** @type {any} */
  const user = consumed ? db.prepare('SELECT id, username, email, first_name, last_name, is_active FROM users WHERE id = ?').get(consumed.userId) : null;
  if (!consumed || !user || !user.is_active) {
    writeAuthSecurityLog(req, 'password_link_rejected', { reason: consumed ? 'inactive_account' : 'invalid_expired_or_used', statusCode: 400 });
    return res.status(400).json({ message: PASSWORD_LINK_INVALID_MESSAGE });
  }

  const passwordHash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 2 ** 16, timeCost: 3, parallelism: 1 });
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, failed_login_attempts = 0, locked_until = NULL WHERE id = ?')
    .run(passwordHash, user.id);
  const revoked = sessions.revokeAllForUser(user.id);
  revokeUserTokens(user.id);
  writeAuditLog(user.id, 'UPDATE', 'users', String(user.id), {
    action: consumed.purpose === 'invite' ? 'invitation_accepted' : 'password_reset_completed',
    revokedSessions: revoked
  });

  if (consumed.purpose === 'reset' && String(user.email ?? '').trim()) {
    void sendSystemMail({
      to: String(user.email).trim(),
      subject: 'Votre mot de passe OsteoSoft a été modifié',
      text: [
        'Bonjour,',
        '',
        `Le mot de passe de votre compte OsteoSoft (identifiant : ${user.username}) vient d'être modifié.`,
        'Par sécurité, toutes vos sessions ouvertes ont été fermées.',
        '',
        'Si vous n\'êtes pas à l\'origine de ce changement, prévenez sans attendre l\'administrateur de votre cabinet.'
      ].join('\n')
    }).catch(() => {});
  }
  return res.json({ purpose: consumed.purpose, username: user.username });
});

// « Déconnecter mes autres sessions » (profil) : ferme toutes les sessions du compte sauf celle-ci.
app.post('/api/auth/sessions/revoke-others', authMiddleware, (req, res) => {
  const revoked = sessions.revokeAllForUser(req.user.sub, req.user.sid);
  // Les jetons de l'extension Doctolib sont aussi des accès ouverts : ils tombent avec les autres sessions.
  const doctolibTokensRevoked = revokeUserTokens(Number(req.user.sub));
  writeAuditLog(req.user.sub, 'SECURITY', 'auth', String(req.user.sub), { event: 'other_sessions_revoked', revoked, doctolibTokensRevoked });
  return res.json({ revoked });
});

app.get('/api/auth/me', authMiddleware, (req, res) => {
  const user = getUserAccessContext(req.user.sub);

  if (!user) {
    return res.status(401).json({ message: 'Session invalide' });
  }

  return res.json({
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      profileId: user.profileId ?? null,
      profileLabel: user.profileLabel ?? null,
      displayName: user.displayName,
      officeIds: user.officeIds ?? [],
      // L'agenda propose « Trouver un créneau » aux cabinets qui n'utilisent pas Doctolib.
      offices: (user.offices ?? []).map((office) => ({ ...office, usesDoctolib: usesDoctolib(office.id) })),
      rights: user.rights,
      // Droits dans chaque cabinet : l'interface suit le cabinet en cours.
      rightsByOffice: user.rightsByOffice ?? {}
    }
  });
});

app.get('/api/directory/contacts', authMiddleware, requirePermission('read-directory'), (req, res) => {
  const isAdmin = req.userAccess?.role === 'admin';
  const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

  const requestedOfficeId = Number(req.query.officeId);
  const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;

  if (officeIdFilter != null && !allowedOfficeIds.has(officeIdFilter)) {
    return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
  }

  if (!isAdmin && allowedOfficeIds.size === 0) {
    return res.json({ contacts: [], offices, selectedOfficeId: officeIdFilter });
  }

  const search = String(req.query.search ?? '').trim().toLowerCase();
  const kindFilter = String(req.query.kind ?? '').trim().toLowerCase();

  const whereParts = [];
  const params = [];

  if (!isAdmin) {
    const placeholders = [...allowedOfficeIds].map(() => '?').join(', ');
    whereParts.push(`dc.office_id IN (${placeholders})`);
    params.push(...allowedOfficeIds);
  }

  if (officeIdFilter != null) {
    whereParts.push('dc.office_id = ?');
    params.push(officeIdFilter);
  }

  if (kindFilter === 'person' || kindFilter === 'company') {
    whereParts.push('dc.kind = ?');
    params.push(kindFilter);
  }

  if (search) {
    const searchLike = `%${search}%`;
    whereParts.push(`(
      lower(trim(dc.last_name || ' ' || dc.first_name)) LIKE ?
      OR lower(dc.first_name) LIKE ?
      OR lower(dc.last_name) LIKE ?
      OR lower(dc.organization) LIKE ?
      OR lower(dc.role) LIKE ?
      OR lower(dc.email) LIKE ?
      OR lower(dc.mobile_phone) LIKE ?
      OR lower(dc.landline_phone) LIKE ?
      OR lower(dc.city) LIKE ?
      OR lower(dc.postal_code) LIKE ?
      OR lower(o.name) LIKE ?
    )`);
    params.push(
      searchLike,
      searchLike,
      searchLike,
      searchLike,
      searchLike,
      searchLike,
      searchLike,
      searchLike,
      searchLike,
      searchLike,
      searchLike
    );
  }

  const rows = db
    .prepare(
      `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       ${whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : ''}
       ORDER BY lower(dc.last_name) ASC, lower(dc.first_name) ASC, lower(dc.organization) ASC, dc.id ASC`
    )
    .all(...params)
    .map(mapDirectoryContactRow);

  return res.json({ contacts: rows, offices, selectedOfficeId: officeIdFilter });
});

app.get('/api/directory/contacts/count', authMiddleware, requirePermission('read-directory'), (req, res) => {
  const isAdmin = req.userAccess?.role === 'admin';
  const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const allowedOfficeIds = offices
    .map((office) => Number(office.id))
    .filter((id) => Number.isInteger(id) && id > 0);

  if (!isAdmin && allowedOfficeIds.length === 0) {
    return res.json({ count: 0 });
  }

  if (isAdmin) {
    const totalCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM directory_contacts').get()?.count ?? 0
    );
    return res.json({ count: totalCount });
  }

  const placeholders = allowedOfficeIds.map(() => '?').join(', ');
  const scopedCount = Number(
    db
      .prepare(`SELECT COUNT(*) AS count FROM directory_contacts WHERE office_id IN (${placeholders})`)
      .get(...allowedOfficeIds)?.count ?? 0
  );

  return res.json({ count: scopedCount });
});

app.post('/api/directory/contacts', authMiddleware, requirePermission('create-directory-contact'), (req, res) => {
  const parsed = z
    .object({
      officeId: z.number().int().positive(),
      kind: z.enum(['person', 'company']).optional().default('person'),
      firstName: z.string().trim().max(120).optional().default(''),
      lastName: z.string().trim().max(120).optional().default(''),
      organization: z.string().trim().max(200).optional().default(''),
      role: z.string().trim().max(120).optional().default(''),
      email: z.string().trim().max(160).optional().default(''),
      mobilePhone: z.string().trim().max(50).optional().default(''),
      landlinePhone: z.string().trim().max(50).optional().default(''),
      address1: z.string().trim().max(200).optional().default(''),
      address2: z.string().trim().max(200).optional().default(''),
      postalCode: z.string().trim().max(20).optional().default(''),
      city: z.string().trim().max(120).optional().default(''),
      country: z.string().trim().max(80).optional().default('France'),
      notes: z.string().trim().max(4000).optional().default(''),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const isAdmin = req.userAccess?.role === 'admin';
  const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

  if (!allowedOfficeIds.has(parsed.data.officeId)) {
    return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
  }

  const officeExists = db.prepare('SELECT id FROM offices WHERE id = ?').get(parsed.data.officeId);
  if (!officeExists) {
    return res.status(404).json({ message: 'Cabinet introuvable' });
  }

  if (!parsed.data.firstName && !parsed.data.lastName && !parsed.data.organization) {
    return res.status(400).json({ message: 'Renseignez au moins un nom ou une organisation' });
  }

  const result = db
    .prepare(
      `INSERT INTO directory_contacts (
         office_id, kind, first_name, last_name, organization, role,
         email, mobile_phone, landline_phone,
         address_line1, address_line2, postal_code, city, country,
         notes, created_by, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      parsed.data.officeId,
      parsed.data.kind,
      parsed.data.firstName,
      parsed.data.lastName,
      parsed.data.organization,
      parsed.data.role,
      parsed.data.email,
      parsed.data.mobilePhone,
      parsed.data.landlinePhone,
      parsed.data.address1,
      parsed.data.address2,
      parsed.data.postalCode,
      parsed.data.city,
      parsed.data.country,
      parsed.data.notes,
      req.user.sub,
      req.user.sub
    );

  const row = db
    .prepare(
      `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       WHERE dc.id = ?`
    )
    .get(Number(result.lastInsertRowid));

  writeAuditLog(req.user.sub, 'CREATE', 'directory_contacts', String(result.lastInsertRowid), {
    officeId: parsed.data.officeId,
    kind: parsed.data.kind
  });

  return res.status(201).json({ contact: mapDirectoryContactRow(row) });
});

app.put('/api/directory/contacts/:id', authMiddleware, requirePermission('edit-directory-contact'), (req, res) => {
  const contactId = Number(req.params.id);
  if (!Number.isInteger(contactId) || contactId <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const parsed = z
    .object({
      officeId: z.number().int().positive(),
      kind: z.enum(['person', 'company']).optional().default('person'),
      firstName: z.string().trim().max(120).optional().default(''),
      lastName: z.string().trim().max(120).optional().default(''),
      organization: z.string().trim().max(200).optional().default(''),
      role: z.string().trim().max(120).optional().default(''),
      email: z.string().trim().max(160).optional().default(''),
      mobilePhone: z.string().trim().max(50).optional().default(''),
      landlinePhone: z.string().trim().max(50).optional().default(''),
      address1: z.string().trim().max(200).optional().default(''),
      address2: z.string().trim().max(200).optional().default(''),
      postalCode: z.string().trim().max(20).optional().default(''),
      city: z.string().trim().max(120).optional().default(''),
      country: z.string().trim().max(80).optional().default('France'),
      notes: z.string().trim().max(4000).optional().default(''),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const existing = db.prepare('SELECT id, office_id FROM directory_contacts WHERE id = ?').get(contactId);
  if (!existing) {
    return res.status(404).json({ message: 'Contact introuvable' });
  }

  const isAdmin = req.userAccess?.role === 'admin';
  const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

  if (!allowedOfficeIds.has(Number(existing.office_id)) || !allowedOfficeIds.has(parsed.data.officeId)) {
    return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
  }

  if (!parsed.data.firstName && !parsed.data.lastName && !parsed.data.organization) {
    return res.status(400).json({ message: 'Renseignez au moins un nom ou une organisation' });
  }

  db.prepare(
    `UPDATE directory_contacts
     SET office_id = ?, kind = ?, first_name = ?, last_name = ?, organization = ?, role = ?,
         email = ?, mobile_phone = ?, landline_phone = ?,
         address_line1 = ?, address_line2 = ?, postal_code = ?, city = ?, country = ?,
         notes = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(
    parsed.data.officeId,
    parsed.data.kind,
    parsed.data.firstName,
    parsed.data.lastName,
    parsed.data.organization,
    parsed.data.role,
    parsed.data.email,
    parsed.data.mobilePhone,
    parsed.data.landlinePhone,
    parsed.data.address1,
    parsed.data.address2,
    parsed.data.postalCode,
    parsed.data.city,
    parsed.data.country,
    parsed.data.notes,
    req.user.sub,
    contactId
  );

  const row = db
    .prepare(
      `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       WHERE dc.id = ?`
    )
    .get(contactId);

  writeAuditLog(req.user.sub, 'UPDATE', 'directory_contacts', String(contactId), {
    officeId: parsed.data.officeId,
    kind: parsed.data.kind
  });

  return res.json({ contact: mapDirectoryContactRow(row) });
});

app.delete('/api/directory/contacts/:id', authMiddleware, requirePermission('delete-directory-contact'), (req, res) => {
  const contactId = Number(req.params.id);
  if (!Number.isInteger(contactId) || contactId <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const existing = db.prepare('SELECT id, office_id FROM directory_contacts WHERE id = ?').get(contactId);
  if (!existing) {
    return res.status(404).json({ message: 'Contact introuvable' });
  }

  const isAdmin = req.userAccess?.role === 'admin';
  const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));
  if (!allowedOfficeIds.has(Number(existing.office_id))) {
    return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
  }

  db.prepare('DELETE FROM directory_contacts WHERE id = ?').run(contactId);
  writeAuditLog(req.user.sub, 'DELETE', 'directory_contacts', String(contactId));
  return res.status(204).send();
});

app.get('/api/directory/contacts/export', authMiddleware, requirePermission('export-directory'), (req, res) => {
  const isAdmin = req.userAccess?.role === 'admin';
  const offices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const allowedOfficeIds = new Set(offices.map((office) => Number(office.id)).filter((id) => Number.isInteger(id) && id > 0));

  if (!isAdmin && allowedOfficeIds.size === 0) {
    return res.status(403).json({ message: 'Aucun cabinet disponible pour export' });
  }

  const requestedOfficeId = Number(req.query.officeId);
  const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;
  if (officeIdFilter != null && !allowedOfficeIds.has(officeIdFilter)) {
    return res.status(403).json({ message: 'Acces refuse a ce cabinet' });
  }

  const whereParts = [];
  const params = [];

  if (!isAdmin) {
    const placeholders = [...allowedOfficeIds].map(() => '?').join(', ');
    whereParts.push(`dc.office_id IN (${placeholders})`);
    params.push(...allowedOfficeIds);
  }

  if (officeIdFilter != null) {
    whereParts.push('dc.office_id = ?');
    params.push(officeIdFilter);
  }

  const rows = db
    .prepare(
      `SELECT dc.id, dc.office_id, o.name AS office_name, dc.kind,
              dc.first_name, dc.last_name, dc.organization, dc.role,
              dc.email, dc.mobile_phone, dc.landline_phone,
              dc.address_line1, dc.address_line2, dc.postal_code, dc.city, dc.country,
              dc.notes, dc.created_at, dc.updated_at
       FROM directory_contacts dc
       INNER JOIN offices o ON o.id = dc.office_id
       ${whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : ''}
       ORDER BY lower(dc.last_name) ASC, lower(dc.first_name) ASC, lower(dc.organization) ASC, dc.id ASC`
    )
    .all(...params)
    .map(mapDirectoryContactRow);

  const header = [
    'id',
    'cabinet',
    'type',
    'nom',
    'prenom',
    'organisation',
    'fonction',
    'email',
    'mobile',
    'fixe',
    'adresse1',
    'adresse2',
    'code_postal',
    'ville',
    'pays'
  ];

  const lines = [header.join(';')];
  for (const row of rows) {
    lines.push([
      row.id,
      row.officeName,
      row.kind,
      row.lastName,
      row.firstName,
      row.organization,
      row.role,
      row.email,
      row.mobilePhone,
      row.landlinePhone,
      row.address1,
      row.address2,
      row.postalCode,
      row.city,
      row.country,
    ].map((value) => serializeCsvCell(value, ';')).join(';'));
  }

  const fileName = `repertoire-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  writeAuditLog(req.user.sub, 'EXPORT', 'directory_contacts', null, { count: rows.length });
  return res.status(200).send(lines.join('\n'));
});

app.get('/api/people/search', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
  const query = String(req.query.search ?? '').trim().toLowerCase();
  if (query.length < 2) {
    return res.json({ contacts: [] });
  }

  const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;

  // Seulement les comptes de ses cabinets (comme /api/practitioners).
  const visibleUsers = colleaguesCondition(req.userAccess, 'users');
  const userRows = db
    .prepare(
      `SELECT id, username, role, first_name, last_name
       FROM users
       WHERE is_active = 1 AND ${visibleUsers.clause}
       ORDER BY lower(last_name) ASC, lower(first_name) ASC, lower(username) ASC`
    )
    .all(...visibleUsers.params);

  const userContacts = userRows
    .map((row) => {
      const fullName = `${String(row.last_name ?? '').trim()} ${String(row.first_name ?? '').trim()}`.trim();
      const label = fullName || String(row.username ?? '').trim();
      return {
        id: Number(row.id),
        fullName: label,
        role: String(row.role ?? '').trim(),
        city: ''
      };
    })
    .filter((contact) =>
      [contact.fullName, contact.role]
        .map((value) => String(value ?? '').toLowerCase())
        .some((value) => value.includes(query))
    );
  const scopedOffices = getScopedOfficeOptions(req.userAccess, isAdmin);
  const allowedOfficeIds = scopedOffices
    .map((office) => Number(office.id))
    .filter((id) => Number.isInteger(id) && id > 0);

  let directoryRows = [];

  try {
    if (isAdmin) {
      directoryRows = db
        .prepare(
           `SELECT id, kind, first_name, last_name, organization, role, city, is_active
           FROM directory_contacts
           ORDER BY lower(last_name) ASC, lower(first_name) ASC, lower(organization) ASC, id ASC`
        )
        .all();
    } else if (allowedOfficeIds.length > 0) {
      const placeholders = allowedOfficeIds.map(() => '?').join(', ');
      directoryRows = db
        .prepare(
           `SELECT id, kind, first_name, last_name, organization, role, city, is_active
           FROM directory_contacts
           WHERE office_id IN (${placeholders})
           ORDER BY lower(last_name) ASC, lower(first_name) ASC, lower(organization) ASC, id ASC`
        )
        .all(...allowedOfficeIds);
    }
  } catch {
    // Keep suggestions working even if directory schema is not ready yet.
    directoryRows = [];
  }

  const directoryContacts = directoryRows
    .filter((row) => Number(row.is_active) === 1)
    .map((row) => {
      const firstName = String(row.first_name ?? '').trim();
      const lastName = String(row.last_name ?? '').trim();
      const organization = String(row.organization ?? '').trim();
      const fullName = `${lastName} ${firstName}`.trim() || organization;
      const role = String(row.role ?? '').trim() || (row.kind === 'company' ? 'Structure' : 'Contact');
      const city = String(row.city ?? '').trim();

      return {
        // Offset ids to avoid collisions with users in ng @for track contact.id.
        id: 1_000_000_000 + Number(row.id),
        fullName,
        role,
        city
      };
    })
    .filter((contact) =>
      [contact.fullName, contact.role, contact.city]
        .map((value) => String(value ?? '').toLowerCase())
        .some((value) => value.includes(query))
    );

  // scope=directory (champ médecin traitant) : le carnet seul, médecins en tête.
  const directoryOnly = req.query.scope === 'directory';
  const isDoctor = (/** @type {{ role: string }} */ contact) => /m[ée]decin|docteur/i.test(contact.role);
  const mergedContacts = directoryOnly
    ? [...directoryContacts.filter(isDoctor), ...directoryContacts.filter((contact) => !isDoctor(contact))]
    : [...directoryContacts, ...userContacts];
  const seenNames = new Set();
  const contacts = [];

  for (const contact of mergedContacts) {
    const key = `${contact.fullName.toLowerCase()}|${contact.role.toLowerCase()}`;
    if (seenNames.has(key)) {
      continue;
    }
    seenNames.add(key);
    contacts.push(contact);
    if (contacts.length >= 12) {
      break;
    }
  }

  return res.json({ contacts });
});

/**
 * Patients visibles par une personne, en condition SQL sur la table patients : tous pour le super
 * administrateur global, aucun sans cabinet autorisé, sinon ceux de ses cabinets et les patients
 * anciens rattachés à aucun cabinet (même règle que canUserAccessPatient).
 * @param {any} access
 * @returns {{ clause: string, params: number[] }}
 */
function accessiblePatientsCondition(access) {
  if (isApplicationSuperAdmin(access)) {
    return { clause: '1 = 1', params: [] };
  }
  const officeIds = getAccessibleBillingOfficeIds(access);
  if (officeIds.length === 0) {
    return { clause: '0 = 1', params: [] };
  }
  const placeholders = officeIds.map(() => '?').join(', ');
  return {
    clause: `(
      id IN (SELECT DISTINCT patient_id FROM consultations WHERE office_id IN (${placeholders}))
      OR id IN (SELECT DISTINCT patient_id FROM appointments WHERE office_id IN (${placeholders}))
      OR office_id IN (${placeholders})
      OR (
        office_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM consultations WHERE patient_id = patients.id AND office_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM appointments WHERE patient_id = patients.id AND office_id IS NOT NULL)
      )
    )`,
    params: [...officeIds, ...officeIds, ...officeIds]
  };
}

app.get('/api/patients/referrals', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
  const query = String(req.query.search ?? '').trim().toLowerCase();
  // Les suggestions viennent des fiches : seulement celles que la personne a le droit de voir.
  const visible = accessiblePatientsCondition(req.userAccess);
  const rows = db.prepare(`SELECT cipher_medical_notes FROM patients WHERE is_deleted = 0 AND ${visible.clause}`).all(...visible.params);

  const unique = new Set();
  const referrals = [];

  for (const row of rows) {
    let notes = {};
    try {
      notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {};
    } catch {
      notes = {};
    }

    const candidate = String(notes.referredBy ?? '').trim();
    if (!candidate) {
      continue;
    }

    if (query && !candidate.toLowerCase().includes(query)) {
      continue;
    }

    const key = candidate.toLowerCase();
    if (unique.has(key)) {
      continue;
    }

    unique.add(key);
    referrals.push(candidate);
  }

  referrals.sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
  return res.json({ referrals: referrals.slice(0, 20) });
});

/**
 * Enregistre une nouvelle fiche patient et la note au journal d'audit : écran de création et extension Doctolib.
 * @param {any} payload fiche validée par createPatientSchema @param {number | null} officeId @param {number} userId
 */
function insertPatientFile(payload, officeId, userId) {
  const lastName = payload.lastName.trim();
  const firstName = payload.firstName.trim();
  const fullName = `${lastName} ${firstName}`.trim();
  const mobilePhone = payload.mobilePhone.trim();
  const landlinePhone = payload.landlinePhone.trim();
  const mainPhone = mobilePhone || landlinePhone || 'Non renseigne';

  const normalizedRelatedPeople = formatRelatedPeople(parseRelatedPeople(payload.relatedPeople));

  const medicalRecord = {
    lastName,
    firstName,
    generalRemarks: payload.generalRemarks.trim(),
    medicalHistory: payload.medicalHistory.trim(),
    consultationNote: payload.consultationNote.trim(),
    relatedPeople: normalizedRelatedPeople,
    mobilePhone,
    landlinePhone,
    email: payload.email.trim(),
    address1: payload.address1.trim(),
    address2: payload.address2.trim(),
    postalCode: payload.postalCode.trim(),
    city: payload.city.trim(),
    country: payload.country.trim() || 'France',
    maritalStatus: payload.maritalStatus,
    childrenCount: payload.childrenCount,
    occupationOrSchool: payload.occupationOrSchool.trim(),
    hobbies: payload.hobbies.trim(),
    primaryDoctor: payload.primaryDoctor.trim(),
    socialSecurityNumber: payload.socialSecurityNumber.trim(),
    insuranceNumber: payload.insuranceNumber.trim(),
    referredBy: payload.referredBy.trim(),
    manualPreference: normalizeManualPreference(payload.manualPreference),
    isDeceased: Boolean(payload.isDeceased)
  };

  const birthDate = payload.birthDate.trim();
  const retentionUntil = computePatientRetentionDate(birthDate || null);
  // Honest consent capture: only record consent when the caller explicitly
  // signals it was signed. No more hardcoded consent_signed = 1 (RGPD Art. 7).
  const consentSigned = payload.consentSigned === true ? 1 : 0;
  const consentSignedAt = consentSigned ? new Date().toISOString() : null;
  const inserted = db
    .prepare(
      `INSERT INTO patients
       (cipher_full_name, cipher_phone, cipher_medical_notes, sex, birth_date, marital_status, children_count, last_visit, consent_signed, consent_signed_at, consent_form_version, retention_until, office_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      encryptSensitiveField(fullName),
      encryptSensitiveField(mainPhone),
      encryptSensitiveField(JSON.stringify(medicalRecord)),
      payload.sex === 'Femme' ? 'F' : payload.sex === 'Homme' ? 'M' : 'Non renseigne',
      birthDate || null,
      payload.maritalStatus,
      payload.childrenCount,
      null,
      consentSigned,
      consentSignedAt,
      CURRENT_CONSENT_FORM_VERSION,
      retentionUntil,
      officeId
    );

  writeAuditLog(userId, 'CREATE', 'patients', String(inserted.lastInsertRowid), {
    nameCipher: encryptSensitiveField(fullName),
    sex: payload.sex
  });
  return { patientId: Number(inserted.lastInsertRowid), fullName, primaryDoctor: medicalRecord.primaryDoctor };
}

app.post('/api/patients', authSessionOrToken, requirePermission('create-patient-record'), async (req, res) => {
  const parsed = createPatientSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const payload = parsed.data;

  // La consultation saisie avec la fiche peut nommer son cabinet : jamais un cabinet d'une autre personne.
  let noteOfficeId = null;
  try { noteOfficeId = Number(JSON.parse(String(payload.consultationNote ?? '')).officeId) || null; } catch { noteOfficeId = null; }
  const requestedOfficeId = payload.officeId ?? null;
  if (!isOfficeAccessible(req.userAccess, noteOfficeId) || !isOfficeAccessible(req.userAccess, requestedOfficeId)) {
    return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
  }
  // Une fiche sans cabinet n'appartiendrait à personne : aucune n'est créée ainsi.
  const homeOfficeId = requestedOfficeId ?? noteOfficeId ?? req.userAccess?.officeIds?.[0] ?? null;
  if (homeOfficeId === null || !db.prepare('SELECT 1 FROM offices WHERE id = ?').get(homeOfficeId)) {
    return res.status(403).json({ message: 'Votre compte n\'est rattaché à aucun cabinet : demandez à l\'administrateur de l\'y rattacher.', code: 'OFFICE_REQUIRED' });
  }

  let preValidatedDocuments = [];
  if (Array.isArray(payload.consultationDocuments) && payload.consultationDocuments.length > 0) {
    try {
      preValidatedDocuments = await normalizeConsultationDocumentsPayload(payload.consultationDocuments);
    } catch (err) {
      return res.status(415).json({ message: err.message || 'Type de fichier non autorisé' });
    }
  }

  const consultationScheduling = resolveConsultationSchedulingContextFromRaw(payload.consultationNote, {
    userId: req.user.sub,
    officeId: req.userAccess?.officeIds?.[0] ?? null,
    preferRequestedOffice: true
  });

  if (consultationScheduling && !payload.consultationLinkStrategy) {
    const overlappingAppointment = findOverlappingAppointmentForOffice(
      consultationScheduling.consultationOfficeId,
      consultationScheduling.localCalendarId,
      consultationScheduling.alignedStartIso,
      consultationScheduling.slotDurationMinutes
    );

    if (overlappingAppointment) {
      return res.status(409).json({
        message: 'Un rendez-vous existe deja sur ce creneau dans le cabinet actif.',
        conflict: {
          type: 'appointment-overlap',
          appointmentId: overlappingAppointment.id,
          startsAt: overlappingAppointment.startsAt,
          officeId: consultationScheduling.consultationOfficeId
        }
      });
    }
  }

  // Assign a home office so the patient is scoped by cabinet from creation
  // (cross-cabinet isolation). Prefer the office of the consultation being
  // created, else the requested office, else the creator's primary one. Never NULL.
  const patientOfficeId = consultationScheduling?.consultationOfficeId ?? homeOfficeId;
  const { patientId, fullName, primaryDoctor } = insertPatientFile(payload, patientOfficeId, req.user.sub);
  const antecedentCategories = extractAntecedentCategories(payload.medicalHistory);

  addPrimaryDoctorToDirectory(primaryDoctor, patientOfficeId, req.user.sub);

  storeAntecedentTypes(antecedentCategories);
  replacePatientAntecedents(patientId, payload.medicalHistory);
  const consultationCreation = insertConsultationFromNote(patientId, payload.consultationNote, {
    userId: req.user.sub,
    officeId: req.userAccess?.officeIds?.[0] ?? null,
    linkStrategy: payload.consultationLinkStrategy === 'create-new' ? 'create-new' : 'attach-existing'
  });

  const createdDocuments = insertNormalizedDocuments(
    patientId,
    consultationCreation?.consultationId ?? null,
    consultationCreation?.officeId ?? (req.userAccess?.officeIds?.[0] ?? null),
    req.user.sub,
    preValidatedDocuments
  );

  patientRelations.replace(
    patientId,
    (payload.relatedPatients ?? []).filter((entry) => canUserAccessPatient(entry.id, req.userAccess))
  );
  // Proches écrits en texte (brouillon d'avant les liens par fiche) : reliés s'ils désignent une seule fiche.
  patientRelations.linkTextEntries({ patientIds: [patientId] });

  db.prepare(
    `DELETE FROM draft
     WHERE user_id = ? AND flow_key = 'new_patient'`
  ).run(req.user.sub);

  return res.status(201).json({
    patient: {
      id: patientId,
      fullName
    },
    consultation: consultationCreation
      ? {
        id: consultationCreation.consultationId,
        officeId: consultationCreation.officeId,
        appointmentId: consultationCreation.appointmentId,
        linkedToExisting: consultationCreation.linkedToExisting
      }
      : null,
    documents: createdDocuments.map((doc) => ({
      ...doc,
      link: `/api/patient-documents/${encodeURIComponent(doc.documentRef)}`
    }))
  });
});

app.get('/api/patients/:id/documents', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'Identifiant patient invalide' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patientId, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  const rows = db.prepare(
    `SELECT id, document_ref, consultation_id, office_id, file_name, mime_type, size_bytes, title_cipher, comment_cipher, document_type, created_at
     FROM patient_documents
     WHERE patient_id = ?
     ORDER BY datetime(created_at) DESC, id DESC`
  ).all(patientId);

  const documents = rows.map((row) => ({
    id: Number(row.id),
    documentRef: row.document_ref,
    consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
    officeId: row.office_id != null ? Number(row.office_id) : null,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes) || 0,
    title: row.title_cipher ? decryptSensitiveField(row.title_cipher) : '',
    comment: row.comment_cipher ? decryptSensitiveField(row.comment_cipher) : '',
    documentType: row.document_type ?? 'document',
    createdAt: row.created_at,
    link: `/api/patient-documents/${encodeURIComponent(row.document_ref)}`
  }));

  return res.json({ documents });
});

app.get('/api/patient-documents/:documentRef', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
  const documentRef = String(req.params.documentRef ?? '').trim();
  if (!documentRef) {
    return res.status(400).json({ message: 'Reference document invalide' });
  }

  const row = db.prepare(
    `SELECT id, document_ref, patient_id, consultation_id, office_id, file_name, mime_type, size_bytes,
            title_cipher, comment_cipher, content_cipher, document_type, created_at
     FROM patient_documents
     WHERE document_ref = ?
     LIMIT 1`
  ).get(documentRef);

  if (!row) {
    return res.status(404).json({ message: 'Document introuvable' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(row.patient_id));
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(Number(row.patient_id), req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  return res.json({
    document: {
      id: Number(row.id),
      documentRef: row.document_ref,
      patientId: Number(row.patient_id),
      consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
      officeId: row.office_id != null ? Number(row.office_id) : null,
      fileName: row.file_name,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes) || 0,
      title: row.title_cipher ? decryptSensitiveField(row.title_cipher) : '',
      comment: row.comment_cipher ? decryptSensitiveField(row.comment_cipher) : '',
      documentType: row.document_type ?? 'document',
      contentBase64: decryptSensitiveField(row.content_cipher),
      createdAt: row.created_at
    }
  });
});

app.post('/api/patients/:id/documents', authMiddleware, requirePermission('create-patient-record'), parseLargeBody, async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'Identifiant patient invalide' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patientId, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  if (isPatientProcessingRestricted(patientId)) {
    return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
  }

  const fileName = String(req.body?.fileName ?? '').trim();
  const declaredSizeBytes = Math.max(0, Number(req.body?.sizeBytes) || 0);
  const title = String(req.body?.title ?? '').trim();
  const comment = String(req.body?.comment ?? '').trim();
  const contentBase64 = normalizeBase64Payload(req.body?.contentBase64);
  const officeIdRaw = Number(req.body?.officeId);
  const consultationIdRaw = Number(req.body?.consultationId);
  const requestedOfficeId = Number.isInteger(officeIdRaw) && officeIdRaw > 0 ? officeIdRaw : null;
  const consultationId = Number.isInteger(consultationIdRaw) && consultationIdRaw > 0 ? consultationIdRaw : null;
  const VALID_DOCUMENT_TYPES = ['document', 'invoice', 'letter'];
  const rawDocumentType = String(req.body?.documentType ?? '').trim();
  const documentType = VALID_DOCUMENT_TYPES.includes(rawDocumentType) ? rawDocumentType : 'document';

  if (!fileName || !contentBase64) {
    return res.status(400).json({ message: 'Fichier invalide' });
  }

  if (fileName.length > 255) {
    return res.status(400).json({ message: 'Nom de fichier invalide' });
  }

  const contentSizeBytes = getBase64DecodedByteLength(contentBase64);
  if (contentSizeBytes <= 0) {
    return res.status(400).json({ message: 'Contenu du fichier invalide' });
  }

  if (contentSizeBytes > MAX_PATIENT_DOCUMENT_BYTES) {
    return res.status(413).json({ message: `Fichier trop volumineux (max ${Math.floor(MAX_PATIENT_DOCUMENT_BYTES / (1024 * 1024))} Mo)` });
  }

  if (declaredSizeBytes > 0) {
    const delta = Math.abs(declaredSizeBytes - contentSizeBytes);
    if (delta > 2048) {
      return res.status(400).json({ message: 'Taille de fichier incoherente' });
    }
  }

  let mimeType;
  try {
    mimeType = await validateDocumentMimeType(contentBase64);
  } catch (err) {
    return res.status(415).json({ message: err.message || 'Type de fichier non autorisé' });
  }

  const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  if (requestedOfficeId !== null) {
    const scopedOffices = getScopedOfficeOptions(req.userAccess, isAdmin);
    const allowedOfficeIds = scopedOffices.map((o) => Number(o.id));
    if (!allowedOfficeIds.includes(requestedOfficeId)) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
  }
  const officeId = requestedOfficeId;

  if (consultationId !== null) {
    const consultation = db
      .prepare('SELECT id, patient_id FROM consultations WHERE id = ? LIMIT 1')
      .get(consultationId);

    if (!consultation || Number(consultation.patient_id) !== patientId) {
      return res.status(400).json({ message: 'Consultation invalide pour ce patient' });
    }
  }

  const documentRef = `doc-${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO patient_documents
      (document_ref, patient_id, consultation_id, office_id, created_by, file_name, mime_type, size_bytes, title_cipher, comment_cipher, content_cipher, document_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    documentRef,
    patientId,
    consultationId,
    officeId,
    req.user.sub,
    fileName,
    mimeType,
    contentSizeBytes,
    title ? encryptSensitiveField(title) : null,
    comment ? encryptSensitiveField(comment) : null,
    encryptSensitiveField(contentBase64),
    documentType
  );

  return res.status(201).json({
    document: {
      id: Number(db.prepare('SELECT id FROM patient_documents WHERE document_ref = ? LIMIT 1').get(documentRef)?.id ?? 0),
      documentRef,
      consultationId,
      officeId,
      fileName,
      mimeType,
      sizeBytes: contentSizeBytes,
      title,
      comment,
      documentType,
      createdAt: new Date().toISOString(),
      link: `/api/patient-documents/${encodeURIComponent(documentRef)}`
    }
  });
});

app.patch('/api/patient-documents/:documentRef', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
  const documentRef = String(req.params.documentRef ?? '').trim();
  if (!documentRef) {
    return res.status(400).json({ message: 'Reference document invalide' });
  }

  const row = db.prepare(
    `SELECT id, document_ref, patient_id, consultation_id, office_id, file_name, mime_type, size_bytes, created_at
     FROM patient_documents
     WHERE document_ref = ?
     LIMIT 1`
  ).get(documentRef);

  if (!row) {
    return res.status(404).json({ message: 'Document introuvable' });
  }

  const patient = db.prepare('SELECT id, office_id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(row.patient_id));
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(Number(row.patient_id), req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  const title = String(req.body?.title ?? '').trim();
  const comment = String(req.body?.comment ?? '').trim();

  db.prepare(
    `UPDATE patient_documents
     SET title_cipher = ?, comment_cipher = ?
     WHERE document_ref = ?`
  ).run(
    title ? encryptSensitiveField(title) : null,
    comment ? encryptSensitiveField(comment) : null,
    documentRef
  );

  return res.json({
    document: {
      id: Number(row.id),
      documentRef: row.document_ref,
      consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
      officeId: row.office_id != null ? Number(row.office_id) : null,
      fileName: row.file_name,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes) || 0,
      title,
      comment,
      createdAt: row.created_at,
      link: `/api/patient-documents/${encodeURIComponent(row.document_ref)}`
    }
  });
});

app.delete('/api/patient-documents/:documentRef', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
  const documentRef = String(req.params.documentRef ?? '').trim();
  if (!documentRef) {
    return res.status(400).json({ message: 'Reference document invalide' });
  }

  const existing = db
    .prepare('SELECT id, patient_id, office_id FROM patient_documents WHERE document_ref = ? LIMIT 1')
    .get(documentRef);
  if (!existing) {
    return res.status(404).json({ message: 'Document introuvable' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(existing.patient_id));
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(Number(existing.patient_id), req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  db.prepare('DELETE FROM patient_documents WHERE document_ref = ?').run(documentRef);
  return res.status(204).send();
});

app.get('/api/patients', authSessionOrToken, requireAnyPermission(['read-patient-list', 'manage-data-rgpd']), (req, res) => {
  // Même comparaison que la recherche avancée : « helene » trouve « Hélène ».
  const query = fold(req.query.search);
  // Recherche avancée (critères WebOsteo) : null si aucun critère n'est donné.
  const advanced = parsePatientSearchFilters(/** @type {Record<string, unknown>} */ (req.query));
  const requestedOfficeId = Number(req.query.officeId);

  const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  const accessibleOfficeIds = isAdmin ? null : getAccessibleBillingOfficeIds(req.userAccess);
  const advancedIds = advanced ? patientSearch.prefilter(advanced, accessibleOfficeIds) : null;
  const selectedOfficeId = Number.isInteger(requestedOfficeId)
    && requestedOfficeId > 0
    && (isAdmin || accessibleOfficeIds.includes(requestedOfficeId))
    ? requestedOfficeId
    : null;

  const scopedOfficeIds = selectedOfficeId !== null
    ? [selectedOfficeId]
    : (isAdmin ? null : accessibleOfficeIds);

  const activityCountByPatientId = new Map();
  // For non-admin users, tracks exactly which patient IDs are visible.
  // null means admin — all patients may be shown. No accessible office means an empty set: nothing.
  let visiblePatientIds = scopedOfficeIds === null ? null : new Set();

  if (scopedOfficeIds === null) {
    const rows = db
      .prepare(
        `SELECT patient_id, COUNT(*) AS consultation_count
         FROM appointments
         WHERE office_id IS NOT NULL
         GROUP BY patient_id`
      )
      .all();

    for (const row of rows) {
      const patientId = Number(row.patient_id);
      const appointmentCount = Number(row.consultation_count ?? 0);
      if (Number.isInteger(patientId) && patientId > 0 && appointmentCount > 0) {
        activityCountByPatientId.set(patientId, appointmentCount);
      }
    }
  } else if (scopedOfficeIds.length > 0) {
    const placeholders = scopedOfficeIds.map(() => '?').join(', ');

    // Count activity (appointments + consultations + patients.office_id) per
    // patient in accessible offices so we can both filter and display a count.
    const activityParams = [...scopedOfficeIds, ...scopedOfficeIds, ...scopedOfficeIds];
    const countRows = db
      .prepare(
        `SELECT patient_id, COUNT(*) AS activity_count
         FROM (
           SELECT patient_id FROM appointments WHERE office_id IN (${placeholders})
           UNION ALL
           SELECT patient_id FROM consultations WHERE office_id IN (${placeholders})
           UNION ALL
           SELECT id AS patient_id FROM patients WHERE office_id IN (${placeholders}) AND is_deleted = 0
         )
         GROUP BY patient_id`
      )
      .all(...activityParams);

    for (const row of countRows) {
      const patientId = Number(row.patient_id);
      const activityCount = Number(row.activity_count ?? 0);
      if (Number.isInteger(patientId) && patientId > 0) {
        activityCountByPatientId.set(patientId, activityCount);
        visiblePatientIds.add(patientId);
      }
    }

    // Backward compatibility: patients with no office affiliation anywhere
    // (legacy data before office tracking) remain visible to all practitioners.
    const legacyRows = db
      .prepare(
        `SELECT id FROM patients
         WHERE is_deleted = 0
           AND office_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM consultations WHERE patient_id = patients.id AND office_id IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM appointments  WHERE patient_id = patients.id AND office_id IS NOT NULL)`
      )
      .all();

    for (const row of legacyRows) {
      visiblePatientIds.add(Number(row.id));
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const rows = db
    .prepare(
      `SELECT p.id,
              p.cipher_full_name,
              p.cipher_phone,
              p.cipher_medical_notes,
              p.last_visit,
              p.sex,
              p.birth_date,
              p.marital_status,
              (SELECT MIN(a.starts_at) FROM appointments a
               WHERE a.patient_id = p.id AND date(a.starts_at) >= ?
               AND a.status NOT IN ('Annule','Absent','Termine')) AS next_appointment
       FROM patients p
       WHERE p.is_deleted = 0`
    )
    .all(today);

  const patients = [];
  for (const row of rows) {
    // For admins (visiblePatientIds === null): every patient is listed, including a
    // file created a moment ago that has no appointment or consultation yet.
    // For practitioners: only show patients in their accessible offices.
    if (visiblePatientIds !== null && !visiblePatientIds.has(Number(row.id))) {
      continue;
    }

    if (advancedIds && !advancedIds.has(Number(row.id))) {
      continue;
    }

    const consultationCount = Number(activityCountByPatientId.get(Number(row.id)) ?? 0);
    const fullName = decryptSensitiveField(row.cipher_full_name);

    // Short-circuit before additional expensive decryptions/parsing when searching.
    if (query && !fold(fullName).includes(query)) {
      continue;
    }

    let notes = {};
    try {
      notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {};
    } catch {
      // Ignore malformed notes payloads and keep city empty.
    }
    const city = String(notes?.city ?? '').trim();
    const phone = decryptSensitiveField(row.cipher_phone);
    const age = getAgeFromBirthDate(row.birth_date);

    if (advanced && !patientSearch.matches(advanced, {
      id: Number(row.id), fullName, phone, sex: row.sex, birthDate: row.birth_date, age, maritalStatus: row.marital_status, notes
    })) {
      continue;
    }

    patients.push({
      id: row.id,
      fullName,
      phone,
      lastVisit: row.last_visit ? formatDateFr(row.last_visit) : '',
      nextAppointment: row.next_appointment ? row.next_appointment.slice(0, 10) : '',
      sex: row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne',
      age,
      city,
      consultationCount
    });
  }

  writeAuditLog(req.user.sub, 'READ_LIST', 'patients', null, {
    count: patients.length,
    officeId: selectedOfficeId,
    advancedSearch: Boolean(advanced)
  });
  return res.json({ patients });
});

app.get('/api/patients/locations', authMiddleware, requirePermission('search-patient-list'), (req, res) => {
  const postalQuery = String(req.query.postalCode ?? '').trim().toLowerCase();
  const cityQuery = String(req.query.city ?? '').trim().toLowerCase();
  const requestedLimit = Number(req.query.limit ?? 100);
  const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(5000, Math.floor(requestedLimit))) : 100;

  const visible = accessiblePatientsCondition(req.userAccess);
  const rows = db
    .prepare(`SELECT cipher_medical_notes FROM patients WHERE is_deleted = 0 AND ${visible.clause}`)
    .all(...visible.params);

  const seen = new Set();
  const locations = [];

  for (const row of rows) {
    let notes;
    try {
      notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes));
    } catch {
      continue;
    }

    const postalCode = String(notes?.postalCode ?? '').trim();
    const city = String(notes?.city ?? '').trim();

    if (!postalCode || !city) {
      continue;
    }

    const postalNormalized = postalCode.toLowerCase();
    const cityNormalized = city.toLowerCase();

    if (postalQuery && !postalNormalized.includes(postalQuery)) {
      continue;
    }
    if (cityQuery && !cityNormalized.includes(cityQuery)) {
      continue;
    }

    const key = `${postalNormalized}|${cityNormalized}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    locations.push({ postalCode, city });
  }

  locations.sort((a, b) => {
    if (a.postalCode !== b.postalCode) {
      return a.postalCode.localeCompare(b.postalCode, 'fr');
    }
    return a.city.localeCompare(b.city, 'fr');
  });

  return res.json({ locations: locations.slice(0, limit) });
});

app.get('/api/patients/count', authMiddleware, requirePermission('read-patient-list'), (req, res) => {
  const visible = accessiblePatientsCondition(req.userAccess);
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM patients WHERE is_deleted = 0 AND ${visible.clause}`)
    .get(...visible.params);
  const count = Number(row?.cnt ?? 0);

  return res.json({ count });
});

/** Absences, retards et annulations d'un patient, dans les cabinets de la personne. @param {number} patientId @param {any} access */
function readPatientAttendance(patientId, access) {
  const appointments = db
    .prepare(
      `SELECT a.id, a.patient_id, a.office_id, a.starts_at, ${statusSql('a')} AS status, ${attendanceDetailSql('a')} AS attendance_detail
       FROM appointments a WHERE a.patient_id = ? AND a.is_private = 0`
    )
    .all(patientId)
    .filter((/** @type {any} */ appointment) => canUserAccessAppointment(appointment, access));
  const logs = db
    .prepare(
      // Nom actuel de la personne ; compte supprimé : le nom gardé par le journal.
      `SELECT l.entity_id, l.metadata, trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) AS full_name, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.entity = 'appointments' AND l.action = 'UPDATE' AND l.entity_id IN (SELECT value FROM json_each(?))
       ORDER BY l.id`
    )
    .all(JSON.stringify(appointments.map((/** @type {any} */ appointment) => String(appointment.id))))
    .map((/** @type {any} */ log) => ({ ...log, author: log.full_name || log.username }));
  return summarizeAttendance(appointments, cancellationOrigins(logs));
}

app.get('/api/patients/:id', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

  const row = db
    .prepare(
      `SELECT p.id, p.cipher_full_name, p.cipher_phone, p.cipher_medical_notes,
              p.sex, p.birth_date, p.marital_status, p.children_count, p.last_visit, p.office_id,
              p.consent_signed, p.consent_signed_at, p.consent_form_version, p.consent_withdrawn_at,
              COALESCE(a.consultation_count, 0) AS consultation_count
       FROM patients p
       LEFT JOIN (
         SELECT patient_id, COUNT(*) AS consultation_count
         FROM appointments
         GROUP BY patient_id
       ) a ON a.patient_id = p.id
       WHERE p.id = ? AND p.is_deleted = 0`
    )
    .get(id);

  if (!row) return res.status(404).json({ message: 'Patient introuvable' });

  if (!canUserAccessPatient(id, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  const fullName = decryptSensitiveField(row.cipher_full_name);
  const phone = decryptSensitiveField(row.cipher_phone);
  let notes = {};
  try { notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {}; } catch { notes = {}; }

  const { lastName, firstName } = splitPatientName(fullName, notes);

  writeAuditLog(req.user.sub, 'READ_DETAIL', 'patients', String(id));

  return res.json({
    patient: {
      id: row.id,
      fullName,
      lastName,
      firstName,
      sex: row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne',
      birthDate: row.birth_date ?? '',
      age: getAgeFromBirthDate(row.birth_date),
      lastVisit: row.last_visit ? formatDateFr(row.last_visit) : '',
      consultationCount: Number(row.consultation_count ?? 0),
      phone,
      mobilePhone: notes.mobilePhone ?? (phone !== 'Non renseigne' ? phone : ''),
      landlinePhone: notes.landlinePhone ?? '',
      email: notes.email ?? '',
      address1: notes.address1 ?? '',
      address2: notes.address2 ?? '',
      postalCode: notes.postalCode ?? '',
      city: notes.city ?? '',
      country: notes.country ?? 'France',
      maritalStatus: notes.maritalStatus ?? row.marital_status ?? 'Non renseigne',
      childrenCount: Number.isFinite(Number(notes.childrenCount))
        ? Math.max(0, Number(notes.childrenCount))
        : Math.max(0, Number(row.children_count ?? 0)),
      occupationOrSchool: notes.occupationOrSchool ?? '',
      hobbies: notes.hobbies ?? '',
      primaryDoctor: notes.primaryDoctor ?? '',
      // Fiche du médecin dans le carnet d'adresses (téléphone, e-mail), si l'utilisateur peut le consulter.
      primaryDoctorContact: hasPermission(req.userAccess?.rights, 'read-directory')
        ? findPrimaryDoctorContact(notes.primaryDoctor, row.office_id)
        : null,
      socialSecurityNumber: notes.socialSecurityNumber ?? '',
      insuranceNumber: notes.insuranceNumber ?? '',
      referredBy: notes.referredBy ?? '',
      manualPreference: normalizeManualPreference(notes.manualPreference),
      generalRemarks: notes.generalRemarks ?? '',
      medicalHistory: notes.medicalHistory ?? '',
      relatedPeople: notes.relatedPeople ?? '',
      relatedPatients: patientRelations.list(row.id).map(({ birthDate, ...person }) => ({ ...person, age: getAgeFromBirthDate(birthDate) })),
      isDeceased: Boolean(notes.isDeceased),
      consentSigned: Boolean(row.consent_signed),
      consentSignedAt: row.consent_signed_at ?? null,
      consentFormVersion: row.consent_form_version ?? '1.0',
      consentOutdated: Boolean(
        row.consent_signed &&
        !row.consent_withdrawn_at &&
        (row.consent_form_version ?? '1.0') !== CURRENT_CONSENT_FORM_VERSION
      ),
      consentWithdrawnAt: row.consent_withdrawn_at ?? null,
      attendance: readPatientAttendance(id, req.userAccess)
    }
  });
});

app.get('/api/patients/:id/consultations', authMiddleware, requirePermission('read-consultation-detail'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(id);
  if (!patient) return res.status(404).json({ message: 'Patient introuvable' });

  if (!canUserAccessPatient(id, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  let consultationRows = [];
  try {
    consultationRows = db
      .prepare(
        `SELECT c.id, c.started_at, c.practitioner, c.title, c.important, c.height_cm, c.weight_kg,
                eva_before, eva_after, profile, c.not_billable,
                (
                  SELECT i.id
                  FROM invoices i
                  WHERE i.consultation_id = c.id AND i.status <> 'annulee'
                  ORDER BY i.id DESC
                  LIMIT 1
                ) AS billing_invoice_id
         FROM consultations c
         WHERE c.patient_id = ?
         ORDER BY c.started_at DESC`
      )
      .all(id);
  } catch { consultationRows = []; }

  const appointmentRows = db
    .prepare('SELECT id, starts_at, reason_cipher, status FROM appointments WHERE patient_id = ? ORDER BY starts_at DESC')
    .all(id);
  const consultationReasonItemsById = buildConsultationReasonItemsMap(consultationRows);
  const consultationSectionsById = buildConsultationSectionsMap(consultationRows);

  const consultations = consultationRows.map((row) => {
    const sections = consultationSectionsById.get(Number(row.id)) ?? buildEmptyConsultationSections();

    return {
      reasonItems: consultationReasonItemsById.get(Number(row.id)) ?? [],
      id: row.id,
      type: 'consultation',
      startedAt: row.started_at,
      practitioner: row.practitioner ?? '',
      title: safeDecryptField(row.title ?? ''),
      important: Boolean(row.important),
      heightCm: row.height_cm ?? null,
      weightKg: row.weight_kg ?? null,
      evaBefore: row.eva_before ?? 0,
      evaAfter: row.eva_after ?? 0,
      profile: row.profile ?? 'Adulte',
      motifMainHtml: sections.motifMainHtml,
      testsHtml: sections.testsHtml,
      schemaHtml: sections.schemaHtml,
      treatmentsHtml: sections.treatmentsHtml,
      remarksHtml: sections.remarksHtml,
      status: 'Termine',
      billingInvoiceId: row.billing_invoice_id != null ? Number(row.billing_invoice_id) : null,
      notBillable: Boolean(row.not_billable)
    };
  });

  const consultationDates = new Set(consultations.map((c) => c.startedAt.slice(0, 10)));
  const appointments = appointmentRows
    .filter((row) => !consultationDates.has(row.starts_at.slice(0, 10)))
    .map((row) => ({
      reasonItems: [],
      id: row.id,
      type: 'appointment',
      startedAt: row.starts_at,
      practitioner: '',
      title: decryptSensitiveField(row.reason_cipher),
      important: false,
      heightCm: null,
      weightKg: null,
      evaBefore: 0,
      evaAfter: 0,
      profile: 'Adulte',
      motifMainHtml: '',
      testsHtml: '',
      schemaHtml: '',
      treatmentsHtml: '',
      remarksHtml: '',
      status: row.status,
      billingInvoiceId: null
    }));

  const all = [...consultations, ...appointments].sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );

  return res.json({ consultations: all });
});

// Marque une consultation comme gratuite / non facturable (ou la remet à facturer).
app.put('/api/consultations/:id/billable', authMiddleware, requirePermission('create-consultation'), (req, res) => {
  const consultationId = Number(req.params.id);
  const parsed = z.object({ notBillable: z.boolean() }).safeParse(req.body);
  if (!Number.isInteger(consultationId) || consultationId <= 0 || !parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }
  const consultation = db.prepare('SELECT id, patient_id FROM consultations WHERE id = ? LIMIT 1').get(consultationId);
  if (!consultation) {
    return res.status(404).json({ message: 'Consultation introuvable' });
  }
  if (!canUserAccessPatient(Number(consultation.patient_id), req.userAccess)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  db.prepare('UPDATE consultations SET not_billable = ? WHERE id = ?').run(parsed.data.notBillable ? 1 : 0, consultationId);
  writeAuditLog(req.user.sub, 'UPDATE_CONSULTATION_BILLABLE', 'consultation', consultationId, { notBillable: parsed.data.notBillable });
  return res.json({ notBillable: parsed.data.notBillable });
});

app.patch('/api/consultations/:id', authMiddleware, requirePermission('create-consultation'), (req, res) => {
  const consultationId = Number(req.params.id);
  if (!Number.isInteger(consultationId) || consultationId <= 0) {
    return res.status(400).json({ message: 'Identifiant consultation invalide' });
  }

  const parsed = updateConsultationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const consultation = db.prepare(
    `SELECT id, patient_id, practitioner, user_id
     FROM consultations
     WHERE id = ?
     LIMIT 1`
  ).get(consultationId);

  if (!consultation) {
    return res.status(404).json({ message: 'Consultation introuvable' });
  }

  if (!canUserAccessPatient(Number(consultation.patient_id), req.userAccess)) {
    return res.status(403).json({ error: 'Access denied' });
  }

  if (isPatientProcessingRestricted(Number(consultation.patient_id))) {
    return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
  }

  const payload = parsed.data;
  const refusal = invoicedPractitionerRefusal(consultation, payload.practitioner);
  if (refusal) return res.status(409).json(refusal);
  const normalizedReasonItems = normalizeConsultationReasonItems(payload.reasonItems);

  db.prepare(
    `UPDATE consultations
     SET started_at = ?,
         practitioner = ?,
         user_id = ?,
         title = ?,
         important = ?,
         height_cm = ?,
         weight_kg = ?,
         eva_before = ?,
         eva_after = ?,
         profile = ?
     WHERE id = ?`
  ).run(
    payload.startedAt,
    payload.practitioner.trim(),
    updatedPractitionerUserId(consultation, payload.practitioner),
    encryptSensitiveField(payload.title.trim()),
    payload.important ? 1 : 0,
    payload.heightCm,
    payload.weightKg,
    payload.evaBefore,
    payload.evaAfter,
    payload.profile.trim() || 'Adulte',
    consultationId
  );
  replaceConsultationReasonItems(consultationId, normalizedReasonItems);
  replaceConsultationSections(consultationId, {
    motifMainHtml: payload.motifMainHtml,
    testsHtml: payload.testsHtml,
    schemaHtml: payload.schemaHtml,
    treatmentsHtml: payload.treatmentsHtml,
    remarksHtml: payload.remarksHtml
  });

  writeAuditLog(req.user.sub, 'UPDATE', 'consultations', String(consultationId), {
    patientId: Number(consultation.patient_id)
  });

  return res.json({
    consultation: {
      id: consultationId,
      type: 'consultation',
      startedAt: payload.startedAt,
      practitioner: payload.practitioner.trim(),
      title: payload.title.trim(),
      important: payload.important,
      heightCm: payload.heightCm,
      weightKg: payload.weightKg,
      evaBefore: payload.evaBefore,
      evaAfter: payload.evaAfter,
      profile: payload.profile.trim() || 'Adulte',
      reasonItems: normalizedReasonItems,
      motifMainHtml: payload.motifMainHtml,
      testsHtml: payload.testsHtml,
      schemaHtml: payload.schemaHtml,
      treatmentsHtml: payload.treatmentsHtml,
      remarksHtml: payload.remarksHtml,
      status: 'Termine',
      billingInvoiceId: null
    }
  });
});

app.post('/api/patients/:id/consultations', authMiddleware, requirePermission('create-consultation'), parseLargeBody, async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'ID patient invalide' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patientId, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  if (isPatientProcessingRestricted(patientId)) {
    return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
  }

  const parsed = createPatientConsultationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const payload = parsed.data;

  let preValidatedDocuments = [];
  if (Array.isArray(payload.consultationDocuments) && payload.consultationDocuments.length > 0) {
    try {
      preValidatedDocuments = await normalizeConsultationDocumentsPayload(payload.consultationDocuments);
    } catch (err) {
      return res.status(415).json({ message: err.message || 'Type de fichier non autorisé' });
    }
  }

  const normalizedReasonItems = normalizeConsultationReasonItems(payload.reasonItems);

  const officeId = Number.isInteger(payload.officeId) && Number(payload.officeId) > 0
    ? Number(payload.officeId)
    : null;
  if (!isOfficeAccessible(req.userAccess, officeId)) {
    return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
  }

  // Tout ou rien : une séance n'est jamais écrite sans ses motifs, son texte et ses documents.
  const saved = db.transaction(() => {
    const existing = payload.creationKey
      ? db.prepare('SELECT id, practitioner, user_id FROM consultations WHERE patient_id = ? AND creation_key = ?').get(patientId, payload.creationKey)
      : undefined;
    const refusal = existing ? invoicedPractitionerRefusal(existing, payload.practitioner) : null;
    if (refusal) return { refusal };

    const values = [
      payload.startedAt,
      officeId,
      payload.practitioner.trim(),
      existing ? updatedPractitionerUserId(existing, payload.practitioner) : resolveUserIdFromPractitionerText(payload.practitioner),
      encryptSensitiveField(payload.title.trim()),
      payload.important ? 1 : 0,
      payload.heightCm,
      payload.weightKg,
      payload.evaBefore,
      payload.evaAfter,
      payload.profile.trim() || 'Adulte'
    ];
    // Même envoi reçu une seconde fois (réponse perdue) : la séance déjà créée prend la dernière saisie.
    if (existing) {
      db.prepare(
        `UPDATE consultations SET started_at = ?, office_id = ?, practitioner = ?, user_id = ?, title = ?, important = ?,
                height_cm = ?, weight_kg = ?, eva_before = ?, eva_after = ?, profile = ?
         WHERE id = ?`
      ).run(...values, existing.id);
    }
    const consultationId = existing ? Number(existing.id) : Number(db.prepare(
      `INSERT INTO consultations
        (started_at, office_id, practitioner, user_id, title, important,
         height_cm, weight_kg, eva_before, eva_after, profile, patient_id, creation_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...values, patientId, payload.creationKey ?? null).lastInsertRowid);

    replaceConsultationReasonItems(consultationId, normalizedReasonItems);
    replaceConsultationSections(consultationId, {
      motifMainHtml: payload.motifMainHtml,
      testsHtml: payload.testsHtml,
      schemaHtml: payload.schemaHtml,
      treatmentsHtml: payload.treatmentsHtml,
      remarksHtml: payload.remarksHtml
    });

    updatePatientRetentionFields(patientId, payload.startedAt);

    const knownRefs = new Set(existing
      ? db.prepare('SELECT document_ref FROM patient_documents WHERE consultation_id = ?').all(consultationId).map((row) => row.document_ref)
      : []);
    insertNormalizedDocuments(
      patientId,
      consultationId,
      officeId,
      req.user.sub,
      preValidatedDocuments.filter((doc) => !knownRefs.has(doc.documentRef))
    );

    writeAuditLog(req.user.sub, existing ? 'UPDATE' : 'CREATE', 'consultations', String(consultationId), {
      patientId
    });
    return { consultationId };
  })();
  if (saved.refusal) return res.status(409).json(saved.refusal);
  const { consultationId } = saved;

  return res.status(201).json({
    consultation: {
      id: consultationId,
      type: 'consultation',
      startedAt: payload.startedAt,
      practitioner: payload.practitioner.trim(),
      title: payload.title.trim(),
      important: payload.important,
      heightCm: payload.heightCm,
      weightKg: payload.weightKg,
      evaBefore: payload.evaBefore,
      evaAfter: payload.evaAfter,
      profile: payload.profile.trim() || 'Adulte',
      reasonItems: normalizedReasonItems,
      motifMainHtml: payload.motifMainHtml,
      testsHtml: payload.testsHtml,
      schemaHtml: payload.schemaHtml,
      treatmentsHtml: payload.treatmentsHtml,
      remarksHtml: payload.remarksHtml,
      status: 'Termine'
    }
  });
});

app.get('/api/patients/:id/audit-logs', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(id);
  if (!patient) return res.status(404).json({ message: 'Patient introuvable' });

  if (!canUserAccessPatient(id, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  const rows = db
    .prepare(
      `SELECT l.id, l.created_at, l.metadata, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.entity = 'patients' AND l.entity_id = ? AND l.action = 'UPDATE'
       ORDER BY datetime(l.created_at) ASC, l.id ASC`
    )
    .all(String(id));

  const logs = rows
    .map((row) => {
      let metadata = {};
      try {
        metadata = row.metadata ? JSON.parse(row.metadata) : {};
      } catch {
        metadata = {};
      }

      const changes = Array.isArray(metadata.changes)
        ? metadata.changes
            .map((change) => ({
              field: String(change?.field ?? '').trim(),
              before: safeDecryptField(
                String(change?.beforeCipher ?? change?.before ?? '')
              ),
              after: safeDecryptField(
                String(change?.afterCipher ?? change?.after ?? '')
              )
            }))
            .filter((change) => change.field.length > 0)
        : [];

      return {
        id: row.id,
        createdAt: row.created_at,
        username: row.username ?? 'system',
        changes
      };
    })
    .filter((entry) => entry.changes.length > 0);

  return res.json({ logs });
});

app.put('/api/patients/:id', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

  const parsed = updatePatientSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Payload invalide' });

  const existing = db
    .prepare('SELECT cipher_full_name, cipher_phone, cipher_medical_notes, sex, birth_date, marital_status, children_count, office_id FROM patients WHERE id = ? AND is_deleted = 0')
    .get(id);
  if (!existing) return res.status(404).json({ message: 'Patient introuvable' });

  if (!canUserAccessPatient(id, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  if (isPatientProcessingRestricted(id)) {
    return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
  }

  const existingFullName = decryptSensitiveField(existing.cipher_full_name);
  const existingPhone = decryptSensitiveField(existing.cipher_phone);
  let existingNotes = {};
  try { existingNotes = JSON.parse(decryptSensitiveField(existing.cipher_medical_notes)) ?? {}; } catch { existingNotes = {}; }

  const data = parsed.data;
  let fullName;
  /** @type {{ lastName: string, firstName: string } | null} */
  let nameParts = null;
  if (data.lastName !== undefined || data.firstName !== undefined) {
    const existingParts = splitPatientName(existingFullName, existingNotes);
    nameParts = {
      lastName: (data.lastName ?? existingParts.lastName).trim(),
      firstName: (data.firstName ?? existingParts.firstName).trim()
    };
    fullName = `${nameParts.lastName} ${nameParts.firstName}`.trim();
  } else {
    fullName = data.fullName !== undefined ? data.fullName.trim() : existingFullName;
  }

  const updatedNotes = {
    ...existingNotes,
    // Nom et prénom gardés séparément : un nom composé ne se recoupe pas au premier espace.
    ...(nameParts ?? {}),
    ...(data.mobilePhone !== undefined && { mobilePhone: data.mobilePhone.trim() }),
    ...(data.landlinePhone !== undefined && { landlinePhone: data.landlinePhone.trim() }),
    ...(data.email !== undefined && { email: data.email.trim() }),
    ...(data.address1 !== undefined && { address1: data.address1.trim() }),
    ...(data.address2 !== undefined && { address2: data.address2.trim() }),
    ...(data.postalCode !== undefined && { postalCode: data.postalCode.trim() }),
    ...(data.city !== undefined && { city: data.city.trim() }),
    ...(data.country !== undefined && { country: data.country.trim() }),
    ...(data.maritalStatus !== undefined && { maritalStatus: data.maritalStatus }),
    ...(data.childrenCount !== undefined && { childrenCount: data.childrenCount }),
    ...(data.occupationOrSchool !== undefined && { occupationOrSchool: data.occupationOrSchool.trim() }),
    ...(data.hobbies !== undefined && { hobbies: data.hobbies.trim() }),
    ...(data.primaryDoctor !== undefined && { primaryDoctor: data.primaryDoctor.trim() }),
    ...(data.socialSecurityNumber !== undefined && { socialSecurityNumber: data.socialSecurityNumber.trim() }),
    ...(data.insuranceNumber !== undefined && { insuranceNumber: data.insuranceNumber.trim() }),
    ...(data.referredBy !== undefined && { referredBy: data.referredBy.trim() }),
    ...(data.manualPreference !== undefined && { manualPreference: normalizeManualPreference(data.manualPreference) }),
    ...(data.generalRemarks !== undefined && { generalRemarks: data.generalRemarks.trim() }),
    ...(data.relatedPeople !== undefined && { relatedPeople: formatRelatedPeople(parseRelatedPeople(data.relatedPeople)) }),
    ...(data.medicalHistory !== undefined && { medicalHistory: data.medicalHistory.trim() })
  };

  // Même repli que l'affichage de la fiche : le numéro principal ne sert de portable que si la fiche n'en a pas la case.
  const existingMobilePhone = String(existingNotes.mobilePhone ?? (existingPhone !== 'Non renseigne' ? existingPhone : '')).trim();
  const beforeSnapshot = {
    fullName: existingFullName,
    sex: existing.sex === 'F' ? 'Femme' : existing.sex === 'M' ? 'Homme' : 'Non renseigne',
    birthDate: existing.birth_date ?? '',
    mobilePhone: existingMobilePhone,
    landlinePhone: String(existingNotes.landlinePhone ?? '').trim(),
    email: existingNotes.email ?? '',
    address1: existingNotes.address1 ?? '',
    address2: existingNotes.address2 ?? '',
    postalCode: existingNotes.postalCode ?? '',
    city: existingNotes.city ?? '',
    country: existingNotes.country ?? '',
    maritalStatus: existingNotes.maritalStatus ?? existing.marital_status ?? 'Non renseigne',
    childrenCount: Number.isFinite(Number(existingNotes.childrenCount))
      ? Math.max(0, Number(existingNotes.childrenCount))
      : Math.max(0, Number(existing.children_count ?? 0)),
    occupationOrSchool: existingNotes.occupationOrSchool ?? '',
    hobbies: existingNotes.hobbies ?? '',
    primaryDoctor: existingNotes.primaryDoctor ?? '',
    socialSecurityNumber: existingNotes.socialSecurityNumber ?? '',
    insuranceNumber: existingNotes.insuranceNumber ?? '',
    referredBy: existingNotes.referredBy ?? '',
    manualPreference: normalizeManualPreference(existingNotes.manualPreference),
    generalRemarks: existingNotes.generalRemarks ?? '',
    relatedPeople: existingNotes.relatedPeople ?? '',
    medicalHistory: existingNotes.medicalHistory ?? ''
  };

  const newSex =
    data.sex !== undefined
      ? data.sex === 'Femme' ? 'F' : data.sex === 'Homme' ? 'M' : 'Non renseigne'
      : existing.sex;

  const newBirthDate =
    data.birthDate !== undefined ? (data.birthDate.trim() || null) : existing.birth_date;

  const nextMobilePhone = data.mobilePhone !== undefined
    ? data.mobilePhone.trim()
    : existingMobilePhone;
  const nextLandlinePhone = data.landlinePhone !== undefined
    ? data.landlinePhone.trim()
    : String(existingNotes.landlinePhone ?? '').trim();
  // Les deux cases vidées : le numéro est effacé, il ne revient pas de l'ancienne valeur.
  const newMainPhone = data.mobilePhone === undefined && data.landlinePhone === undefined
    ? existingPhone
    : nextMobilePhone || nextLandlinePhone || 'Non renseigne';

  const afterSnapshot = {
    fullName,
    sex: newSex === 'F' ? 'Femme' : newSex === 'M' ? 'Homme' : 'Non renseigne',
    birthDate: newBirthDate ?? '',
    mobilePhone: nextMobilePhone,
    landlinePhone: nextLandlinePhone,
    email: updatedNotes.email ?? '',
    address1: updatedNotes.address1 ?? '',
    address2: updatedNotes.address2 ?? '',
    postalCode: updatedNotes.postalCode ?? '',
    city: updatedNotes.city ?? '',
    country: updatedNotes.country ?? '',
    maritalStatus: updatedNotes.maritalStatus ?? 'Non renseigne',
    childrenCount: Number.isFinite(Number(updatedNotes.childrenCount)) ? Math.max(0, Number(updatedNotes.childrenCount)) : 0,
    occupationOrSchool: updatedNotes.occupationOrSchool ?? '',
    hobbies: updatedNotes.hobbies ?? '',
    primaryDoctor: updatedNotes.primaryDoctor ?? '',
    socialSecurityNumber: updatedNotes.socialSecurityNumber ?? '',
    insuranceNumber: updatedNotes.insuranceNumber ?? '',
    referredBy: updatedNotes.referredBy ?? '',
    manualPreference: normalizeManualPreference(updatedNotes.manualPreference),
    generalRemarks: updatedNotes.generalRemarks ?? '',
    relatedPeople: updatedNotes.relatedPeople ?? '',
    medicalHistory: updatedNotes.medicalHistory ?? ''
  };

  let changes = [];
  try {
    changes = buildPatientUpdateChanges(beforeSnapshot, afterSnapshot);
  } catch (error) {
    console.warn('Unable to build encrypted patient audit changes:', error instanceof Error ? error.message : error);
    changes = [];
  }

  db.prepare(
    `UPDATE patients SET
       cipher_full_name = ?,
       cipher_phone = ?,
       cipher_medical_notes = ?,
       sex = ?,
       birth_date = ?,
         marital_status = ?,
         children_count = ?,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(
    encryptSensitiveField(fullName),
    encryptSensitiveField(newMainPhone),
    encryptSensitiveField(JSON.stringify(updatedNotes)),
    newSex,
    newBirthDate,
      String(updatedNotes.maritalStatus ?? 'Non renseigne').trim() || 'Non renseigne',
      Number.isFinite(Number(updatedNotes.childrenCount)) ? Math.max(0, Number(updatedNotes.childrenCount)) : 0,
    id
  );
  if (newBirthDate !== existing.birth_date) extendMinorRetention(id);

  if (data.relatedPatients !== undefined) {
    // Un proche déjà lié reste gardé même hors des cabinets de l'utilisateur ; un nouveau doit lui être accessible.
    const linkedIds = new Set(patientRelations.list(id).map((person) => person.id));
    patientRelations.replace(id, data.relatedPatients.filter((entry) => linkedIds.has(entry.id) || canUserAccessPatient(entry.id, req.userAccess)));
  }

  if (data.medicalHistory !== undefined) {
    storeAntecedentTypes(extractAntecedentCategories(data.medicalHistory));
  }
  // Reconstruits seulement si la liste a changé : une fiche dont les antécédents n'existent qu'en
  // lignes (reprise WebOsteo) et dont le texte est vide les perdrait à chaque enregistrement.
  if (String(updatedNotes.medicalHistory ?? '') !== String(existingNotes.medicalHistory ?? '')) {
    replacePatientAntecedents(id, String(updatedNotes.medicalHistory ?? ''));
  }
  if (updatedNotes.primaryDoctor !== existingNotes.primaryDoctor) {
    addPrimaryDoctorToDirectory(updatedNotes.primaryDoctor, existing.office_id, req.user.sub);
  }

  try {
    writeAuditLog(req.user.sub, 'UPDATE', 'patients', String(id), {
      changedFieldCount: changes.length,
      changes,
      ...(data.relatedPatients !== undefined && { relatedPatientIds: patientRelations.list(id).map((person) => person.id) })
    });
  } catch (error) {
    console.warn('Unable to write patient update audit log:', error instanceof Error ? error.message : error);
  }
  return res.status(204).send();
});

app.get('/api/patients/:id/export', authMiddleware, requireAnyPermission(['export-patient-record', 'manage-data-rgpd']), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const row = db
    .prepare(
      `SELECT id, cipher_full_name, cipher_phone, cipher_medical_notes,
              sex, birth_date, last_visit, consent_signed, consent_signed_at, consent_form_version, consent_withdrawn_at,
              retention_until, created_at, updated_at
       FROM patients WHERE id = ? AND is_deleted = 0`
    )
    .get(id);

  if (!row) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(id, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  const fullName = decryptSensitiveField(row.cipher_full_name);
  const phone = decryptSensitiveField(row.cipher_phone);

  let notes = {};
  try {
    notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {};
  } catch {
    notes = {};
  }

  let consultationRows = [];
  try {
    consultationRows = db
      .prepare(
        `SELECT id, started_at, practitioner, title, important, height_cm, weight_kg,
                eva_before, eva_after, profile
         FROM consultations WHERE patient_id = ? ORDER BY started_at DESC`
      )
      .all(id);
  } catch {
    consultationRows = [];
  }

  const appointmentRows = db
    .prepare(
      `SELECT a.id, a.starts_at, a.reason_cipher, ${statusSql('a')} AS status, ${attendanceDetailSql('a')} AS attendance_detail, a.created_at
       FROM appointments a WHERE a.patient_id = ? ORDER BY a.starts_at DESC`
    )
    .all(id);

  const consultationSectionsById = buildConsultationSectionsMap(consultationRows);
  const consultationReasonItemsById = buildConsultationReasonItemsMap(consultationRows);

  const antecedentRows = db
    .prepare(
      `SELECT id, date_precision, date_display, category, description, important, sort_key
       FROM patient_antecedents
       WHERE patient_id = ?
       ORDER BY sort_key DESC, id DESC`
    )
    .all(id);

  const antecedents = antecedentRows.map((row) => ({
    id: row.id,
    datePrecision: String(row.date_precision ?? 'date').trim() || 'date',
    date: safeDecryptField(row.date_display).trim(),
    category: safeDecryptField(row.category ?? '').trim(),
    description: safeDecryptField(row.description).trim(),
    important: Boolean(row.important)
  }));

  const consultations = consultationRows.map((consultation) => {
    const sections = consultationSectionsById.get(Number(consultation.id)) ?? buildEmptyConsultationSections();
    const reasonItems = consultationReasonItemsById.get(Number(consultation.id)) ?? [];

    return {
      id: consultation.id,
      startedAt: consultation.started_at,
      practitioner: consultation.practitioner ?? '',
      title: safeDecryptField(consultation.title ?? ''),
      important: Boolean(consultation.important),
      heightCm: consultation.height_cm ?? null,
      weightKg: consultation.weight_kg ?? null,
      evaBefore: consultation.eva_before ?? 0,
      evaAfter: consultation.eva_after ?? 0,
      profile: consultation.profile ?? 'Adulte',
      reasonItems,
      motifMain: sections.motifMainHtml,
      tests: sections.testsHtml,
      schema: sections.schemaHtml,
      treatments: sections.treatmentsHtml,
      remarks: sections.remarksHtml
    };
  });

  const appointments = appointmentRows.map((appointment) => ({
    id: appointment.id,
    startsAt: appointment.starts_at,
    reason: decryptSensitiveField(appointment.reason_cipher),
    status: appointment.status,
    attendanceDetail: appointment.attendance_detail,
    createdAt: appointment.created_at
  }));

  const auditRows = db
    .prepare(
      `SELECT l.id, l.created_at, l.action, l.metadata, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.entity = 'patients' AND l.entity_id = ?
       ORDER BY datetime(l.created_at) ASC, l.id ASC`
    )
    .all(String(id));

  const auditTrail = auditRows.map((entry) => {
    let metadata = null;
    try {
      metadata = entry.metadata ? JSON.parse(entry.metadata) : null;
    } catch {
      metadata = null;
    }

    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
      if (Object.prototype.hasOwnProperty.call(metadata, 'nameCipher')) {
        const { nameCipher, ...rest } = metadata;
        let fullName;
        try {
          fullName = decryptSensitiveField(String(nameCipher ?? ''));
        } catch {
          fullName = '[données non disponibles]';
        }
        metadata = { ...rest, fullName };
      }
    }

    return {
      id: entry.id,
      at: entry.created_at,
      action: entry.action,
      by: entry.username ?? 'system',
      metadata
    };
  });

  const paymentCreditRows = db
    .prepare(
      `SELECT id, paid_at, amount_cents, remaining_cents, currency, payment_method,
              bank_name_cipher, cheque_number, reference, notes, created_at
       FROM patient_payment_credits
       WHERE patient_id = ?
       ORDER BY paid_at ASC, id ASC`
    )
    .all(id);

  const paymentCredits = paymentCreditRows.map((credit) => ({
    id: credit.id,
    paidAt: credit.paid_at,
    amountCents: Number(credit.amount_cents ?? 0),
    remainingCents: Number(credit.remaining_cents ?? 0),
    currency: String(credit.currency ?? 'EUR').trim() || 'EUR',
    paymentMethod: String(credit.payment_method ?? '').trim(),
    bankName: safeDecryptField(credit.bank_name_cipher ?? '').trim(),
    chequeNumber: String(credit.cheque_number ?? '').trim(),
    reference: String(credit.reference ?? '').trim(),
    notes: String(credit.notes ?? '').trim(),
    createdAt: credit.created_at
  }));

  const invoiceRows = db
    // Toutes les factures du patient, annulées comprises (leur statut le dit) : la table n'a pas de
    // colonne is_deleted, dont l'ancien filtre faisait échouer tout l'export.
    .prepare('SELECT * FROM invoices WHERE patient_id = ?')
    .all(id);

  const invoices = invoiceRows.map((invoice) => {
    const lineItems = db
      .prepare('SELECT * FROM invoice_line_items WHERE invoice_id = ?')
      .all(invoice.id);
    const payments = db
      .prepare('SELECT * FROM invoice_payments WHERE invoice_id = ?')
      .all(invoice.id);
    let invoiceNotes = '';
    try {
      invoiceNotes = invoice.notes_cipher ? safeDecryptField(invoice.notes_cipher) : '';
    } catch {
      invoiceNotes = '';
    }
    const { notes_cipher: _nc, ...invoiceWithoutCipher } = invoice;
    return {
      ...invoiceWithoutCipher,
      notes: invoiceNotes,
      lineItems,
      payments
    };
  });

  // Colonnes réelles de patient_documents (titre et commentaire chiffrés) ; le contenu du fichier n'est pas exporté ici.
  const documentRows = db
    .prepare(
      `SELECT id, file_name, mime_type, size_bytes, title_cipher, comment_cipher, created_at
       FROM patient_documents
       WHERE patient_id = ?`
    )
    .all(id)
    .map((document) => ({
      id: document.id,
      title: safeDecryptField(document.title_cipher ?? ''),
      fileName: document.file_name,
      mimeType: document.mime_type,
      sizeBytes: document.size_bytes,
      comment: safeDecryptField(document.comment_cipher ?? ''),
      createdAt: document.created_at
    }));

  const rgpdPayload = {
    meta: {
      kind: 'rgpd-patient-export',
      exportedAt: new Date().toISOString(),
      patientId: row.id
    },
    patient: {
      id: row.id,
      fullName,
      sex: row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne',
      birthDate: row.birth_date ?? '',
      phone,
      mobilePhone: notes.mobilePhone ?? (phone !== 'Non renseigne' ? phone : ''),
      landlinePhone: notes.landlinePhone ?? '',
      email: notes.email ?? '',
      address1: notes.address1 ?? '',
      address2: notes.address2 ?? '',
      postalCode: notes.postalCode ?? '',
      city: notes.city ?? '',
      country: notes.country ?? 'France',
      generalRemarks: notes.generalRemarks ?? '',
      medicalHistory: notes.medicalHistory ?? '',
      consultationNote: notes.consultationNote ?? '',
      relatedPeople: notes.relatedPeople ?? '',
      relatedPatients: patientRelations.list(row.id).map(({ fullName, relation }) => ({ fullName, relation })),
      isDeceased: Boolean(notes.isDeceased),
      lastVisit: row.last_visit ? formatDateFr(row.last_visit) : '',
      consentSigned: Boolean(row.consent_signed),
      consentSignedAt: row.consent_signed_at ?? null,
      consentFormVersion: row.consent_form_version ?? '1.0',
      consentWithdrawnAt: row.consent_withdrawn_at ?? null,
      retentionUntil: row.retention_until ?? '',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    },
    appointments,
    antecedents,
    consultations,
    paymentCredits,
    invoices,
    documents: documentRows,
    auditTrail
  };

  writeAuditLog(req.user.sub, 'EXPORT', 'patients', String(id), {
    exportType: 'rgpd'
  });

  const safeName = fullName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || `patient-${id}`;

  const fileName = `rgpd-export-${safeName}-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.status(200).send(JSON.stringify(rgpdPayload, null, 2));
});

app.post('/api/patients/:id/withdraw-consent', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const patient = db.prepare('SELECT id, consent_withdrawn_at FROM patients WHERE id = ? AND is_deleted = 0').get(id);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(id, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  if (patient.consent_withdrawn_at) {
    return res.status(409).json({ message: 'Le consentement a déjà été retiré' });
  }

  const withdrawnAt = new Date().toISOString();
  // RGPD Art. 17.3.c & Code de la santé publique: le droit à l'effacement ne
  // s'applique pas lorsque le traitement est nécessaire au respect d'une
  // obligation légale (conservation des dossiers médicaux, 10 ans minimum).
  // La bonne réponse est une restriction de traitement (RGPD Art. 18): les
  // données sont conservées mais leur traitement est limité jusqu'à
  // l'expiration de la période de rétention légale.
  db.prepare(
    'UPDATE patients SET consent_withdrawn_at = ?, processing_restricted = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).run(withdrawnAt, id);

  writeAuditLog(req.user.sub, 'WITHDRAW_CONSENT', 'patients', String(id));

  return res.status(200).json({
    consentWithdrawnAt: withdrawnAt,
    processingRestricted: true,
    message: "Le traitement des données a été restreint conformément à l'Art. 18 RGPD. Les données seront anonymisées à l'expiration de la période de conservation légale."
  });
});

app.post('/api/patients/:id/update-consent', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const patient = db.prepare('SELECT id, consent_withdrawn_at FROM patients WHERE id = ? AND is_deleted = 0').get(id);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (patient.consent_withdrawn_at) {
    return res.status(409).json({ message: 'Impossible de mettre à jour le consentement d\'un patient dont le consentement a été retiré' });
  }

  if (!canUserAccessPatient(id, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  const signedAt = new Date().toISOString();
  db.prepare(
    `UPDATE patients
     SET consent_signed = 1,
         consent_signed_at = ?,
         consent_form_version = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(signedAt, CURRENT_CONSENT_FORM_VERSION, id);

  writeAuditLog(req.user.sub, 'UPDATE_CONSENT', 'patients', String(id), {
    consentFormVersion: CURRENT_CONSENT_FORM_VERSION
  });

  return res.status(200).json({ consentSignedAt: signedAt, consentFormVersion: CURRENT_CONSENT_FORM_VERSION });
});

app.post('/api/patients/:id/anonymize', heavyOperationLimiter, authMiddleware, adminOnlyMiddleware, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'Identifiant patient invalide' });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(id);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  anonymizePatientTx(id);

  writeAuditLog(req.user.sub, 'ANONYMIZE', 'patients', String(id));
  return res.status(204).send();
});








/**
 * Cabinet demandé par la requête (filtre ou cabinet d'écriture) : permis s'il n'y en a pas, au super
 * administrateur, ou si c'est un cabinet de la personne.
 * @param {any} access @param {number | null} officeId
 */
function isOfficeAccessible(access, officeId) {
  return officeId === null || isApplicationSuperAdmin(access) || getAccessibleBillingOfficeIds(access).includes(officeId);
}

/**
 * Cabinets où la route peut agir (ceux où la personne a le droit demandé), ou null pour le super
 * administrateur : sert à restreindre les agendas.
 * @param {any} access
 * @returns {number[] | null}
 */
function routeOfficeScope(access) {
  return isApplicationSuperAdmin(access) ? null : getAccessibleBillingOfficeIds(access);
}

/**
 * Agendas montrés à la personne : ceux de ses cabinets (et ceux sans cabinet). Les agendas des autres
 * cabinets, leurs noms et les personnes qui les voient restent hors de sa vue.
 * @param {any} access @param {Array<{ officeId: number | null }>} calendars
 */
function visibleLocalCalendars(access, calendars) {
  const officeIds = routeOfficeScope(access);
  return officeIds === null ? calendars : calendars.filter((calendar) => calendar.officeId == null || officeIds.includes(Number(calendar.officeId)));
}

/**
 * Premier agenda de chaque cabinet (même ordre que l'écran des agendas), et le cabinet unique de
 * l'installation s'il n'y en a qu'un.
 * @returns {{ byOffice: Map<number, number>, soleOfficeId: number | null }}
 */
function firstCalendarIdByOffice() {
  /** @type {Map<number, number>} */
  const byOffice = new Map();
  for (const row of db.prepare('SELECT id, office_id FROM local_calendars WHERE office_id IS NOT NULL ORDER BY display_order ASC, id ASC').all()) {
    if (!byOffice.has(Number(row.office_id))) byOffice.set(Number(row.office_id), Number(row.id));
  }
  /** @type {any[]} */
  const offices = db.prepare('SELECT id FROM offices LIMIT 2').all();
  return { byOffice, soleOfficeId: offices.length === 1 ? Number(offices[0].id) : null };
}

/**
 * Agenda d'un rendez-vous. Sans agenda enregistré : le premier agenda du cabinet du rendez-vous (à
 * défaut, celui de son patient), jamais celui d'un autre cabinet. Un ancien rendez-vous sans cabinet
 * ni patient rattaché va dans l'unique cabinet s'il n'y en a qu'un ; sinon il n'a pas d'agenda.
 * @param {{ local_calendar_id?: unknown, office_id?: unknown, patient_office_id?: unknown }} row
 * @param {ReturnType<typeof firstCalendarIdByOffice>} calendars
 * @returns {number | null}
 */
function resolveAppointmentCalendarId(row, calendars) {
  if (row.local_calendar_id != null) return Number(row.local_calendar_id);
  const officeId = row.office_id != null ? Number(row.office_id)
    : row.patient_office_id != null ? Number(row.patient_office_id)
      : calendars.soleOfficeId;
  return officeId !== null ? (calendars.byOffice.get(officeId) ?? null) : null;
}

/**
 * Période demandée par l'écran (?from=AAAA-MM-JJ&to=AAAA-MM-JJ, bornes comprises), en bornes de
 * starts_at. Un jour de marge de chaque côté : starts_at est en UTC, l'écran en heure locale.
 * Sans paramètre : tout l'historique. Date invalide : null.
 * @param {any} query
 */
function readAppointmentPeriod(query) {
  const bound = (/** @type {unknown} */ value, /** @type {number} */ days, /** @type {string} */ open) => {
    if (value === undefined) return open;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value)) || Number.isNaN(Date.parse(String(value)))) return null;
    const date = new Date(String(value));
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const from = bound(query.from, -1, '');
  const to = bound(query.to, 2, '9999');
  return from === null || to === null ? null : { from, to };
}

app.get('/api/appointments', authMiddleware, requirePermission('read-agenda'), (req, res) => {
  const period = readAppointmentPeriod(req.query);
  if (!period) return res.status(400).json({ message: 'Période invalide' });
  const requestedOfficeId = Number(req.query.officeId);
  const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;
  if (!isOfficeAccessible(req.userAccess, officeIdFilter)) {
    return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
  }
  const agendaConfig = readAgendaSettings(req.user.sub, officeIdFilter);
  const accessibleCalendarIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, officeIdFilter, routeOfficeScope(req.userAccess)));
  const userOffices = getUserOfficeOptions(req.user.sub);
  const firstCalendarByOffice = firstCalendarIdByOffice();

  // Les 30 derniers jours et aujourd'hui servent aux chiffres, même hors de la période demandée.
  const statsDay = (/** @type {number} */ days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const rows = db
    .prepare(
      // Même règle que le tableau de bord : « À confirmer » devient « Terminé » dès qu'une consultation existe.
      `SELECT a.id, a.starts_at, a.reason_cipher, a.local_calendar_id, a.office_id, p.office_id AS patient_office_id,
              CASE WHEN a.status = 'A confirmer' AND (a.consultation_id IS NOT NULL OR EXISTS (
                SELECT 1 FROM consultations c WHERE c.patient_id = a.patient_id AND date(c.started_at) = date(a.starts_at)
              )) THEN 'Termine' ELSE ${statusSql('a')} END AS status,
              a.is_private, a.private_label_cipher,
              p.cipher_full_name
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       WHERE (a.is_private = 1 OR (p.id IS NOT NULL AND p.is_deleted = 0))
         AND ((a.starts_at >= ? AND a.starts_at < ?) OR (a.starts_at >= ? AND a.starts_at < ?))
       ORDER BY a.starts_at ASC`
    )
    .all(period.from, period.to, statsDay(-32), statsDay(2));

  const currentUser = db.prepare('SELECT id, color_hex FROM users WHERE id = ?').get(req.user.sub);
  const practitionerColor = normalizeColorHex(currentUser?.color_hex, '#4d92d1');

  const appointments = rows
    .filter((row) => {
      if (row.starts_at < period.from || row.starts_at >= period.to) return false;
      const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
      if (effectiveCalendarId == null) {
        return false;
      }
      return accessibleCalendarIds.has(effectiveCalendarId);
    })
    .map((row) => ({
      isPrivate: Number(row.is_private) === 1,
      id: Number(row.id),
      time: new Intl.DateTimeFormat('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(new Date(row.starts_at)),
      startsAt: String(row.starts_at),
      calendarId: resolveAppointmentCalendarId(row, firstCalendarByOffice),
      patient: Number(row.is_private) === 1 ? 'Prive' : decryptSensitiveField(row.cipher_full_name),
      reason: decryptSensitiveField(row.reason_cipher),
      status: row.status
    }));

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const currentDay = now.getDate();
  const monthStart = new Date(currentYear, currentMonth, 1);
  const nextMonthStart = new Date(currentYear, currentMonth + 1, 1);
  const monthStartIso = monthStart.toISOString();
  const nextMonthStartIso = nextMonthStart.toISOString();

  const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  const accessibleOfficeIds = isAdmin ? [] : getAccessibleBillingOfficeIds(req.userAccess);

  const consultationsToday = rows
    .filter((row) => {
      const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
      if (effectiveCalendarId == null || !accessibleCalendarIds.has(effectiveCalendarId)) {
        return false;
      }

      const startsAt = new Date(row.starts_at);
      if (Number.isNaN(startsAt.getTime())) {
        return false;
      }

      return startsAt.getFullYear() === currentYear
        && startsAt.getMonth() === currentMonth
        && startsAt.getDate() === currentDay;
    })
    .length;

  let newPatients = 0;

  if (officeIdFilter !== null) {
    newPatients = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM patients
           WHERE is_deleted = 0
             AND office_id = ?
             AND created_at >= ?
             AND created_at < ?`
        )
        .get(officeIdFilter, monthStartIso, nextMonthStartIso)?.count ?? 0
    );
  } else if (isAdmin) {
    newPatients = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM patients
           WHERE is_deleted = 0
             AND created_at >= ?
             AND created_at < ?`
        )
        .get(monthStartIso, nextMonthStartIso)?.count ?? 0
    );
  } else if (accessibleOfficeIds.length > 0) {
    const placeholders = accessibleOfficeIds.map(() => '?').join(', ');
    newPatients = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM patients
           WHERE is_deleted = 0
             AND created_at >= ?
             AND created_at < ?
             AND (office_id IN (${placeholders}) OR office_id IS NULL)`
        )
        .get(monthStartIso, nextMonthStartIso, ...accessibleOfficeIds)?.count ?? 0
    );
  }

  const rollingWindowEnd = new Date();
  const rollingWindowStart = new Date(rollingWindowEnd);
  rollingWindowStart.setDate(rollingWindowStart.getDate() - 30);

  const calendarsById = new Map(agendaConfig.localCalendars.map((calendar) => [Number(calendar.id), calendar]));
  const scopedOfficeIds = Array.from(
    new Set(
      agendaConfig.localCalendars
        .filter((calendar) => accessibleCalendarIds.has(Number(calendar.id)))
        .map((calendar) => (calendar.officeId != null ? Number(calendar.officeId) : null))
        .filter((officeId) => Number.isInteger(officeId) && officeId > 0)
    )
  );

  const officeOpeningHoursById = new Map();
  if (scopedOfficeIds.length > 0) {
    const placeholders = scopedOfficeIds.map(() => '?').join(', ');
    const officeRows = db
      .prepare(`SELECT id, opening_hours_json FROM offices WHERE id IN (${placeholders})`)
      .all(...scopedOfficeIds);

    for (const officeRow of officeRows) {
      const officeId = Number(officeRow.id);
      if (!Number.isInteger(officeId) || officeId <= 0) {
        continue;
      }
      officeOpeningHoursById.set(officeId, parseOfficeOpeningHours(officeRow.opening_hours_json));
    }
  }

  const parseTimeToMinutes = (value) => {
    const match = /^(\d{2}):(\d{2})$/.exec(String(value ?? '').trim());
    if (!match) {
      return null;
    }

    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
      return null;
    }

    return (hours * 60) + minutes;
  };

  const getDayOpenIntervals = (date) => {
    const dayKey = OFFICE_OPENING_DAY_KEYS[(date.getDay() + 6) % 7];
    const startBound = (agendaConfig.settings.dayStartHour ?? 8) * 60;
    const endBound = (agendaConfig.settings.dayEndHour ?? 20) * 60;

    const intervals = [];
    for (const officeId of scopedOfficeIds) {
      const openingHours = officeOpeningHoursById.get(officeId);
      const ranges = Array.isArray(openingHours?.[dayKey]) ? openingHours[dayKey] : [];
      for (const range of ranges) {
        const start = parseTimeToMinutes(range.start);
        const end = parseTimeToMinutes(range.end);
        if (start == null || end == null || end <= start) {
          continue;
        }

        const clampedStart = Math.max(startBound, start);
        const clampedEnd = Math.min(endBound, end);
        if (clampedEnd <= clampedStart) {
          continue;
        }

        intervals.push({ start: clampedStart, end: clampedEnd });
      }
    }

    if (intervals.length === 0) {
      return [];
    }

    intervals.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const interval of intervals) {
      const last = merged[merged.length - 1];
      if (!last || interval.start > last.end) {
        merged.push({ ...interval });
      } else {
        last.end = Math.max(last.end, interval.end);
      }
    }

    return merged;
  };

  let consultationsRollingMonth = 0;
  for (const row of rows) {
    const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
    if (effectiveCalendarId == null || !accessibleCalendarIds.has(effectiveCalendarId)) {
      continue;
    }

    const startsAt = new Date(row.starts_at);
    if (Number.isNaN(startsAt.getTime())) {
      continue;
    }

    if (startsAt >= rollingWindowStart && startsAt <= rollingWindowEnd) {
      consultationsRollingMonth += 1;
    }
  }

  let openMinutesRollingMonth = 0;
  if (scopedOfficeIds.length > 0) {
    const dayCursor = new Date(rollingWindowStart);
    dayCursor.setHours(0, 0, 0, 0);
    const endDay = new Date(rollingWindowEnd);
    endDay.setHours(0, 0, 0, 0);

    while (dayCursor <= endDay) {
      const dayStart = new Date(dayCursor);
      const dayEnd = new Date(dayCursor);
      dayEnd.setDate(dayEnd.getDate() + 1);

      const sliceStart = new Date(Math.max(dayStart.getTime(), rollingWindowStart.getTime()));
      const sliceEnd = new Date(Math.min(dayEnd.getTime(), rollingWindowEnd.getTime()));

      if (sliceEnd > sliceStart) {
        const intervals = getDayOpenIntervals(dayCursor);
        for (const interval of intervals) {
          const intervalStart = new Date(dayCursor);
          intervalStart.setHours(0, 0, 0, 0);
          intervalStart.setMinutes(interval.start);

          const intervalEnd = new Date(dayCursor);
          intervalEnd.setHours(0, 0, 0, 0);
          intervalEnd.setMinutes(interval.end);

          const effectiveStart = new Date(Math.max(intervalStart.getTime(), sliceStart.getTime()));
          const effectiveEnd = new Date(Math.min(intervalEnd.getTime(), sliceEnd.getTime()));
          if (effectiveEnd > effectiveStart) {
            openMinutesRollingMonth += (effectiveEnd.getTime() - effectiveStart.getTime()) / 60000;
          }
        }
      }

      dayCursor.setDate(dayCursor.getDate() + 1);
    }
  }

  const defaultSessionDurationMinutes = Math.max(5, Number(agendaConfig.settings.defaultSessionDurationMinutes ?? 30));
  const theoreticalCapacity = openMinutesRollingMonth / defaultSessionDurationMinutes;
  const occupancyPercent = theoreticalCapacity > 0
    ? Math.max(0, Math.min(100, (consultationsRollingMonth / theoreticalCapacity) * 100))
    : 0;
  const occupancyRate = `${occupancyPercent.toFixed(1).replace('.', ',')}%`;

  const stats = {
    consultationsToday,
    newPatients,
    occupancyRate
  };

  writeAuditLog(req.user.sub, 'READ_LIST', 'appointments', null, { count: appointments.length });
  return res.json({
    appointments,
    stats,
    agendaSettings: agendaConfig.settings,
    localCalendars: visibleLocalCalendars(req.userAccess, agendaConfig.localCalendars),
    practitionerColor,
    offices: userOffices,
    selectedOfficeId: officeIdFilter
  });
});

// --- Intégration Microsoft 365 : envoi de documents depuis la boîte du praticien ---
// Le cabinet saisit l'identifiant de sa propre application Entra ID ; chaque praticien
// connecte ensuite son compte (code à saisir, ou redirection si l'instance est en HTTPS).
const MICROSOFT365_MESSAGES = {
  invalid_client_id: [400, 'Identifiant d\'application invalide : un identifiant de la forme xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx est attendu.'],
  invalid_tenant: [400, 'Identifiant d\'annuaire (locataire) invalide.'],
  invalid_origin: [400, 'Adresse d\'OsteoSoft invalide.'],
  https_required: [400, 'La connexion par redirection exige qu\'OsteoSoft soit servi en HTTPS. Utilisez la connexion par code.'],
  invalid_state: [400, 'Connexion Microsoft expirée ou invalide. Recommencez.'],
  not_configured: [409, 'Microsoft 365 n\'est pas configuré pour ce cabinet.'],
  not_connected: [409, 'Aucun compte Microsoft 365 connecté. Connectez-le dans Paramètres > Connexions.'],
  reconnect: [409, 'La connexion Microsoft 365 a expiré. Reconnectez votre compte dans Paramètres > Connexions.'],
  no_refresh_token: [502, 'Microsoft n\'a pas accordé de connexion durable. Vérifiez les autorisations de l\'application.'],
  too_large: [413, 'Pièces jointes trop volumineuses : 3 Mo au maximum par e-mail.'],
  network: [502, 'Microsoft 365 est injoignable depuis le serveur OsteoSoft.'],
  microsoft_refused: [502, 'Microsoft a refusé la demande.'],
  send_failed: [502, 'Microsoft n\'a pas accepté l\'envoi.']
};

/** @param {any} res @param {unknown} error */
function sendMicrosoft365Error(res, error) {
  if (!(error instanceof Microsoft365Error)) throw error;
  const [status, message] = MICROSOFT365_MESSAGES[/** @type {keyof typeof MICROSOFT365_MESSAGES} */ (error.code)] ?? [500, 'Erreur Microsoft 365'];
  // Le détail renvoyé par Microsoft aide à corriger l'inscription d'application.
  const detail = error.message && error.message !== error.code ? String(error.message).slice(0, 500) : undefined;
  return res.status(status).json({ message, code: error.code, detail });
}

// --- Intégration « Envoi d'e-mail (SMTP) » : la boîte du praticien, quel que soit son fournisseur ---
const SMTP_MESSAGES = {
  invalid_host: [400, 'Serveur d\'envoi invalide : un nom de serveur est attendu, par exemple smtp.gmail.com.'],
  invalid_port: [400, 'Port invalide : 465, 587, 2525 ou 25.'],
  invalid_security: [400, 'Choisissez un chiffrement : SSL/TLS ou STARTTLS.'],
  invalid_username: [400, 'Identifiant requis (souvent votre adresse e-mail).'],
  invalid_password: [400, 'Mot de passe requis.'],
  password_required: [400, 'Saisissez à nouveau le mot de passe : il est demandé dès que le serveur, le port, le chiffrement ou l\'identifiant change.'],
  invalid_email: [400, 'Adresse d\'expédition invalide.'],
  not_configured: [409, 'Aucune boîte d\'envoi configurée. Renseignez-la dans Paramètres > Connexions.'],
  too_large: [413, 'Pièces jointes trop volumineuses : 15 Mo au maximum par e-mail.'],
  auth_failed: [502, 'Le serveur d\'envoi refuse l\'identifiant ou le mot de passe. Chez Gmail, Yahoo ou iCloud, il faut un mot de passe d\'application.'],
  network: [502, 'Serveur d\'envoi injoignable depuis le serveur OsteoSoft : vérifiez le nom du serveur, le port et le chiffrement.'],
  recipient_refused: [502, 'Le serveur d\'envoi a refusé l\'adresse du destinataire ou celle de l\'expéditeur.'],
  smtp_refused: [502, 'Le serveur d\'envoi a refusé la demande.']
};

/** @param {any} res @param {unknown} error */
function sendSmtpError(res, error) {
  if (!(error instanceof SmtpMailError)) throw error;
  const [status, message] = SMTP_MESSAGES[/** @type {keyof typeof SMTP_MESSAGES} */ (error.code)] ?? [500, 'Erreur d\'envoi SMTP'];
  // La réponse du serveur d'envoi aide à corriger les réglages.
  const detail = error.message && error.message !== error.code ? String(error.message).slice(0, 500) : undefined;
  return res.status(status).json({ message, code: error.code, detail });
}

app.get('/api/integrations/smtp', authMiddleware, (req, res) => res.json({ account: smtpMail.getAccount(req.user.sub) }));

app.put('/api/integrations/smtp', authMiddleware, async (req, res) => {
  try {
    const account = await smtpMail.saveAccount(req.user.sub, req.body);
    // Ni mot de passe ni identifiant dans le journal.
    writeAuditLog(req.user.sub, 'UPDATE', 'smtp_accounts', String(req.user.sub), { host: account?.host, port: account?.port });
    return res.json({ account });
  } catch (error) {
    return sendSmtpError(res, error);
  }
});

app.delete('/api/integrations/smtp', authMiddleware, (req, res) => {
  if (smtpMail.disconnect(req.user.sub)) writeAuditLog(req.user.sub, 'DELETE', 'smtp_accounts', String(req.user.sub), {});
  return res.json({ account: null });
});

/** Cabinet demandé, s'il est accessible à l'utilisateur ; sinon null. @param {any} req @param {unknown} raw */
function resolveAccessibleOfficeId(req, raw) {
  const officeId = Number(raw);
  if (!Number.isInteger(officeId) || officeId <= 0) return null;
  // Les routes sans requirePermission n'ont pas encore chargé les droits de l'utilisateur.
  const access = req.userAccess ?? getUserAccessContext(req.user.sub);
  const isAdmin = access?.role === 'admin' || access?.profileId === SUPER_ADMIN_PROFILE_ID;
  const officeIds = Array.isArray(access?.officeIds) ? access.officeIds : [];
  return isAdmin || officeIds.includes(officeId) ? officeId : null;
}

app.get('/api/integrations/microsoft365', authMiddleware, (req, res) => {
  const officeId = resolveAccessibleOfficeId(req, req.query.officeId);
  return res.json({
    settings: officeId ? microsoft365.getSettings(officeId) : null,
    account: microsoft365.getAccount(req.user.sub)
  });
});

app.put('/api/integrations/microsoft365/settings', authMiddleware, requirePermission('update-office-settings'), (req, res) => {
  const officeId = resolveAccessibleOfficeId(req, req.body?.officeId);
  if (!officeId) return res.status(403).json({ message: 'Cabinet non accessible' });
  try {
    const settings = microsoft365.saveSettings(officeId, { clientId: req.body?.clientId, tenantId: req.body?.tenantId });
    writeAuditLog(req.user.sub, settings ? 'UPDATE' : 'DELETE', 'microsoft365_settings', String(officeId), {});
    return res.json({ settings });
  } catch (error) {
    return sendMicrosoft365Error(res, error);
  }
});

app.post('/api/integrations/microsoft365/device/start', authMiddleware, async (req, res) => {
  const officeId = resolveAccessibleOfficeId(req, req.body?.officeId);
  if (!officeId) return res.status(403).json({ message: 'Cabinet non accessible' });
  try {
    return res.json(await microsoft365.startDeviceFlow(req.user.sub, officeId));
  } catch (error) {
    return sendMicrosoft365Error(res, error);
  }
});

app.post('/api/integrations/microsoft365/device/poll', authMiddleware, async (req, res) => {
  try {
    const result = await microsoft365.pollDeviceFlow(req.user.sub);
    if (result.status === 'connected') writeAuditLog(req.user.sub, 'CREATE', 'microsoft365_accounts', String(req.user.sub), {});
    return res.json(result);
  } catch (error) {
    return sendMicrosoft365Error(res, error);
  }
});

app.post('/api/integrations/microsoft365/authorize', authMiddleware, (req, res) => {
  const officeId = resolveAccessibleOfficeId(req, req.body?.officeId);
  if (!officeId) return res.status(403).json({ message: 'Cabinet non accessible' });
  try {
    return res.json(microsoft365.buildAuthorizeUrl(req.user.sub, officeId, req.body?.origin));
  } catch (error) {
    return sendMicrosoft365Error(res, error);
  }
});

// Retour de Microsoft : navigation du navigateur, donc session par cookie et réponse par redirection.
app.get('/api/integrations/microsoft365/callback', authMiddleware, async (req, res) => {
  let outcome = 'connecte';
  try {
    await microsoft365.completeAuthorization(req.user.sub, req.query.state, req.query.code);
    writeAuditLog(req.user.sub, 'CREATE', 'microsoft365_accounts', String(req.user.sub), {});
  } catch (error) {
    if (!(error instanceof Microsoft365Error)) throw error;
    outcome = 'echec';
  }
  return res.redirect(`/parametres?section=integrations&microsoft365=${outcome}`);
});

app.delete('/api/integrations/microsoft365/account', authMiddleware, (req, res) => {
  if (microsoft365.disconnect(req.user.sub)) {
    writeAuditLog(req.user.sub, 'DELETE', 'microsoft365_accounts', String(req.user.sub), {});
  }
  return res.status(204).end();
});

// Envoi d'un ou plusieurs documents du dossier au patient, depuis la boîte du praticien connecté.
// Le PDF est fourni par le navigateur (factures et comptes rendus y sont générés).
app.post('/api/patients/:id/email', authMiddleware, requirePermission('read-patient-record'), parseLargeBody, async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'Identifiant patient invalide' });
  }
  if (!db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId)) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }
  if (!canUserAccessPatient(patientId, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }
  if (isPatientProcessingRestricted(patientId)) {
    return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
  }

  const to = String(req.body?.to ?? '').trim();
  const subject = String(req.body?.subject ?? '').replace(/[\r\n]+/g, ' ').trim();
  const body = String(req.body?.body ?? '');
  const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
  if (to.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(to)) {
    return res.status(400).json({ message: 'Adresse e-mail du destinataire invalide' });
  }
  if (!subject || subject.length > 200) {
    return res.status(400).json({ message: 'Objet requis (200 caractères au maximum)' });
  }
  if (body.length > 10000) {
    return res.status(400).json({ message: 'Message trop long (10 000 caractères au maximum)' });
  }
  if (rawAttachments.length === 0 || rawAttachments.length > 10) {
    return res.status(400).json({ message: 'Joignez entre 1 et 10 documents' });
  }
  const attachments = rawAttachments.map((/** @type {any} */ item) => ({
    fileName: String(item?.fileName ?? '').replace(/[\\/\r\n\0]/g, '_').trim().slice(0, 200),
    mimeType: String(item?.mimeType ?? ''),
    contentBase64: String(item?.contentBase64 ?? '')
  }));
  if (attachments.some((/** @type {any} */ a) => !a.fileName || !/^[\w.+-]+\/[\w.+-]+$/.test(a.mimeType)
    || !a.contentBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(a.contentBase64))) {
    return res.status(400).json({ message: 'Pièce jointe invalide' });
  }

  try {
    /** @type {any} */
    const sender = db.prepare('SELECT first_name, last_name, name_suffix_text, office_id FROM users WHERE id = ?').get(req.user.sub) ?? {};
    /** @type {any} */
    const office = db.prepare(`SELECT o.name, o.address_line1, o.address_line2, o.postal_code, o.city, o.phone_landline, o.phone_mobile, o.email
      FROM offices o WHERE o.id = coalesce((SELECT office_id FROM patients WHERE id = ?), ?)`).get(patientId, sender.office_id ?? null) ?? {};
    const html = renderPatientEmailHtml({
      subject, body, attachments,
      office: {
        name: office.name, addressLine1: office.address_line1, addressLine2: office.address_line2, postalCode: office.postal_code,
        city: office.city, phone: office.phone_landline || office.phone_mobile, email: office.email
      },
      practitioner: {
        name: `${sender.first_name ?? ''} ${sender.last_name ?? ''}`.trim() || microsoft365.getAccount(req.user.sub)?.displayName,
        title: sender.name_suffix_text
      }
    });
    // Microsoft 365 s'il est connecté ; sinon la boîte SMTP du praticien.
    const viaSmtp = !microsoft365.getAccount(req.user.sub) && Boolean(smtpMail.getAccount(req.user.sub));
    const sent = await (viaSmtp ? smtpMail : microsoft365).sendMail(req.user.sub, { to, subject, body, html, attachments });
    // Ni destinataire ni noms de fichiers dans le journal : ils peuvent nommer le patient.
    writeAuditLog(req.user.sub, 'SEND_EMAIL', 'patients', String(patientId), { attachments: attachments.length, via: viaSmtp ? 'smtp' : 'microsoft365' });
    return res.json({ sent: true, from: sent.from, via: viaSmtp ? 'smtp' : 'microsoft365' });
  } catch (error) {
    return error instanceof SmtpMailError ? sendSmtpError(res, error) : sendMicrosoft365Error(res, error);
  }
});

// --- Agenda sur le téléphone (server/lib/calendar-feed.mjs) ---
const CALENDAR_LINK_PROBLEMS = {
  missing: 'L\'adresse publique d\'OsteoSoft n\'est pas réglée : aucun lien ne peut être créé.',
  insecure: 'L\'adresse publique d\'OsteoSoft n\'est pas en HTTPS : aucun lien ne peut être créé.'
};

app.get('/api/agenda/phone-calendar', authMiddleware, requirePermission('read-agenda'), (req, res) => {
  const userId = Number(req.user.sub);
  return res.json({ link: calendarFeed.getLink(userId), linkProblem: calendarFeed.linkProblem(), unassigned: calendarFeed.countUnassigned(userId) });
});

app.get('/api/agenda/phone-calendar/file', authMiddleware, requirePermission('read-agenda'), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', 'attachment; filename="agenda-osteosoft.ics"');
  return res.type('text/calendar').send(calendarFeed.buildFile(Number(req.user.sub), req.query.initials === '1'));
});

app.post('/api/agenda/phone-calendar/link', authMiddleware, requirePermission('read-agenda'), async (req, res) => {
  const problem = calendarFeed.linkProblem();
  if (problem) {
    return res.status(409).json({ message: CALENDAR_LINK_PROBLEMS[problem] });
  }
  // Comme pour un jeton Doctolib : une session laissée ouverte ne suffit pas pour ouvrir un accès durable.
  if (!(await verifyOwnPassword(Number(req.user.sub), req.body?.password))) {
    writeAuthSecurityLog(req, 'calendar_link_password_rejected', { userId: req.user.sub });
    return res.status(403).json({ message: 'Mot de passe incorrect.', code: 'CURRENT_PASSWORD_REQUIRED' });
  }
  const showInitials = req.body?.showInitials === true;
  const url = calendarFeed.createLink(Number(req.user.sub), showInitials);
  writeAuditLog(req.user.sub, 'CREATE', 'calendar_feed_tokens', String(req.user.sub), { showInitials });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(201).json({ url, link: calendarFeed.getLink(Number(req.user.sub)) });
});

app.delete('/api/agenda/phone-calendar/link', authMiddleware, requirePermission('read-agenda'), (req, res) => {
  if (calendarFeed.removeLink(Number(req.user.sub))) {
    writeAuditLog(req.user.sub, 'DELETE', 'calendar_feed_tokens', String(req.user.sub), {});
  }
  return res.status(204).send();
});

const calendarFeedLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 60,
  handler: (_req, res) => res.status(429).json({ message: 'Trop de requêtes. Réessayez dans quelques minutes.' })
});

// Lecture par l'agenda du téléphone, sans session. Le jeton est dans l'adresse : la route ne pose pas
// req.user (sinon l'adresse irait au journal d'audit) et n'écrit rien en cas de refus. app.use plutôt
// que app.get('/:jeton') : Express mettrait une adresse mal encodée dans le journal d'erreurs.
app.use('/api/calendar-feed', calendarFeedLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const token = ['GET', 'HEAD'].includes(req.method) ? /^\/([^/]+)\.ics$/.exec(req.path)?.[1] : undefined;
  let calendar = null;
  try {
    calendar = calendarFeed.readFeed(token);
  } catch (error) {
    console.error('Lien d\'agenda :', error instanceof Error ? error.message : 'erreur');
  }
  if (calendar === null) {
    return res.status(404).json({ message: 'Calendrier introuvable' });
  }
  return res.type('text/calendar').send(calendar);
});

// --- Intégration Doctolib : gestion des jetons (auth session classique) ---
// Le praticien génère, liste et révoque ses jetons depuis les Réglages. Le
// clair du jeton n'est renvoyé qu'à la création.
app.post('/api/integrations/doctolib/tokens', authMiddleware, requirePermission('create-appointment'), async (req, res) => {
  // Un jeton ouvre un accès durable aux patients : une session laissée ouverte ne suffit pas pour en créer un.
  if (!(await verifyOwnPassword(Number(req.user.sub), req.body?.password))) {
    writeAuthSecurityLog(req, 'doctolib_token_password_rejected', { userId: req.user.sub });
    return res.status(403).json({ message: 'Mot de passe incorrect.', code: 'CURRENT_PASSWORD_REQUIRED' });
  }
  const label = String(req.body?.label ?? '').slice(0, 120);
  const rawOfficeId = Number(req.body?.officeId);
  const officeId = Number.isInteger(rawOfficeId) && rawOfficeId > 0 ? rawOfficeId : null;
  if (officeId !== null) {
    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    const officeIds = Array.isArray(req.userAccess?.officeIds) ? req.userAccess.officeIds : [];
    if (!isAdmin && !officeIds.includes(officeId)) {
      return res.status(403).json({ message: 'Cabinet non accessible' });
    }
  }
  const created = doctolibIntegration.issueToken({ userId: req.user.sub, officeId, label });
  writeAuditLog(req.user.sub, 'CREATE', 'doctolib_integration_tokens', String(created.id), { label });
  return res.status(201).json(created);
});

app.get('/api/integrations/doctolib/tokens', authMiddleware, requirePermission('create-appointment'), (req, res) => {
  return res.json({ tokens: doctolibIntegration.listTokens(req.user.sub) });
});

app.delete('/api/integrations/doctolib/tokens/:id', authMiddleware, requirePermission('create-appointment'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'Identifiant invalide' });
  }
  if (!doctolibIntegration.revokeToken({ id, userId: req.user.sub })) {
    return res.status(404).json({ message: 'Jeton introuvable' });
  }
  writeAuditLog(req.user.sub, 'DELETE', 'doctolib_integration_tokens', String(id), {});
  return res.json({ revoked: true });
});

// Anti-doublon de l'intégration : un RDV existe-t-il déjà pour ce patient à cet instant ?
// datetime() normalise le fuseau : « 13:00+01:00 » et « 12:00Z » sont le même RDV.
function findAppointmentAtInstant(patientId, startsAt) {
  return db
    .prepare(
      `SELECT id FROM appointments
       WHERE patient_id = ? AND (starts_at = ? OR datetime(starts_at) = datetime(?))
       LIMIT 1`
    )
    .get(patientId, startsAt, startsAt);
}

// Consultation correspondant à un RDV, selon la règle de l'agenda : celle liée au RDV
// OsteoSoft, sinon la plus récente du patient le même jour.
function findConsultationForAppointment(patientId, startsAt, appointmentId) {
  const row = db
    .prepare(
      `SELECT COALESCE(
         (SELECT c.id FROM appointments a JOIN consultations c ON c.id = a.consultation_id WHERE a.id = ?),
         (SELECT id FROM consultations
          WHERE patient_id = ? AND date(started_at) = date(?)
          ORDER BY datetime(started_at) DESC, id DESC LIMIT 1)
       ) AS id`
    )
    .get(appointmentId ?? null, patientId, startsAt);
  return row?.id ?? null;
}

// Pré-vérification de l'extension, à l'ouverture d'un RDV Doctolib.
app.get('/api/integrations/doctolib/appointment-exists', authSessionOrToken, requirePermission('create-appointment'), (req, res) => {
  const patientId = Number(req.query.patientId);
  const startsAt = typeof req.query.startsAt === 'string' ? req.query.startsAt : '';
  if (!Number.isInteger(patientId) || patientId <= 0 || !startsAt) {
    return res.status(400).json({ message: 'Paramètres invalides' });
  }
  // Seulement pour un patient que la personne a le droit de voir : sinon la réponse dirait si un
  // patient d'un autre cabinet a rendez-vous, et à quelle heure.
  if (!canUserAccessPatient(patientId, req.userAccess)) {
    return res.status(403).json({ message: 'Patient inaccessible' });
  }
  const appointment = findAppointmentAtInstant(patientId, startsAt);
  return res.json({
    exists: Boolean(appointment),
    consultationId: findConsultationForAppointment(patientId, startsAt, appointment?.id)
  });
});

/**
 * Cabinet et agenda d'un nouveau rendez-vous (seul ou en série), avec les droits de la personne.
 * @param {any} req @param {any} data corps validé @param {boolean} isPrivateAppointment
 * @returns {{ refusal: { status: number, body: any }, officeId?: undefined, calendarId?: undefined } | { refusal?: undefined, officeId: number | null, calendarId: number }}
 */
function resolveAppointmentPlace(req, { officeId, localCalendarId, patientId }, isPrivateAppointment) {
  const userOfficeIds = new Set(Array.isArray(req.userAccess?.officeIds) ? req.userAccess.officeIds : []);
  let effectiveOfficeId = Number.isInteger(Number(officeId)) && Number(officeId) > 0 ? Number(officeId) : null;
  // Aucun cabinet autorisé = aucun accès (seul le super administrateur global voit tout).
  if (!isApplicationSuperAdmin(req.userAccess)
    && (userOfficeIds.size === 0 || (effectiveOfficeId !== null && !userOfficeIds.has(effectiveOfficeId)))) {
    return { refusal: { status: 403, body: { error: 'Office access denied' } } };
  }

  let effectiveCalendarId = Number.isInteger(Number(localCalendarId)) && Number(localCalendarId) > 0 ? Number(localCalendarId) : null;

  if (effectiveCalendarId !== null) {
    const calendar = db
      .prepare('SELECT id, office_id FROM local_calendars WHERE id = ?')
      .get(effectiveCalendarId);
    if (!calendar) {
      return { refusal: { status: 404, body: { error: 'Calendar not found' } } };
    }

    const accessibleCalendarIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, effectiveOfficeId, routeOfficeScope(req.userAccess)));
    if (!accessibleCalendarIds.has(effectiveCalendarId)) {
      return { refusal: { status: 403, body: { error: 'Calendar access denied' } } };
    }

    const calendarOfficeId = calendar.office_id != null ? Number(calendar.office_id) : null;
    if (calendarOfficeId !== null) {
      effectiveOfficeId = calendarOfficeId;
    }
  } else {
    // Sans agenda choisi : le premier agenda du cabinet du rendez-vous (cabinet demandé, sinon celui
    // du patient choisi s'il est un cabinet de la personne), jamais celui d'un autre cabinet. Aucun
    // agenda : refus. (Patient d'un cabinet hors de portée : refusé plus bas, comme avant.)
    if (effectiveOfficeId === null && !isPrivateAppointment && Number.isInteger(Number(patientId)) && Number(patientId) > 0) {
      /** @type {any} */
      const patientOffice = db.prepare('SELECT office_id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(patientId));
      const patientOfficeId = patientOffice?.office_id != null ? Number(patientOffice.office_id) : null;
      if (patientOfficeId !== null && (isApplicationSuperAdmin(req.userAccess) || userOfficeIds.has(patientOfficeId))) {
        effectiveOfficeId = patientOfficeId;
      }
    }
    const fallbackCalendar = getDefaultCalendarForUser(req.user.sub, effectiveOfficeId, routeOfficeScope(req.userAccess));
    if (!fallbackCalendar) {
      return {
        refusal: {
          status: 400,
          body: {
            error: 'No calendar for office',
            message: 'Aucun agenda disponible pour ce cabinet : créez un agenda (Paramètres, Agenda) ou choisissez-en un avant de prendre le rendez-vous.'
          }
        }
      };
    }
    effectiveCalendarId = fallbackCalendar.id;
    if (fallbackCalendar.officeId != null) {
      effectiveOfficeId = Number(fallbackCalendar.officeId);
    }
  }

  return { officeId: effectiveOfficeId, calendarId: effectiveCalendarId };
}

/**
 * Patient d'un nouveau rendez-vous : choisi, créé par son nom, ou fiche technique d'un créneau personnel.
 * Un nom déjà porté par une fiche que la personne peut voir est refusé avec ces fiches : c'est à la personne de dire si c'est le même patient.
 * @param {any} req @param {any} data corps validé @param {boolean} isPrivateAppointment @param {number | null} effectiveOfficeId
 * @returns {{ refusal: { status: number, body: any }, patientId?: undefined } | { refusal?: undefined, patientId: number }}
 */
function resolveAppointmentPatient(req, { patientId, patientFirstName, patientLastName, createDespiteSameName }, isPrivateAppointment, effectiveOfficeId) {
  let effectivePatientId = null;
  if (isPrivateAppointment) {
    effectivePatientId = findOrCreatePrivatePlaceholderPatient(effectiveOfficeId);
  } else if (Number.isInteger(Number(patientId)) && Number(patientId) > 0) {
    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(patientId));
    if (!patient) {
      return { refusal: { status: 404, body: { error: 'Patient not found' } } };
    }
    effectivePatientId = Number(patientId);
  } else {
    const sameName = createDespiteSameName ? []
      : findPatientsBySameName(patientLastName, patientFirstName).filter((patient) => canUserAccessPatient(patient.id, req.userAccess));
    if (sameName.length > 0) {
      // Date de naissance et téléphone : seulement pour qui a le droit de consulter la liste des patients.
      const patientListAccess = restrictAccessToPermissions(req.userAccess, ['read-patient-list']);
      return {
        refusal: {
          status: 409,
          body: {
            code: 'SAME_NAME_PATIENT',
            message: 'Une fiche existe déjà à ce nom. Rien n\'a été créé : dites s\'il s\'agit de la même personne.',
            patients: sameName.map((patient) => canUserAccessPatient(patient.id, patientListAccess) ? patient : { ...patient, birthDate: '', phone: '' })
          }
        }
      };
    }
    const quickPatientId = createQuickPatientForAppointment(patientLastName, patientFirstName, effectiveOfficeId);
    if (!Number.isInteger(quickPatientId) || quickPatientId <= 0) {
      return { refusal: { status: 400, body: { error: 'Patient information required' } } };
    }
    effectivePatientId = quickPatientId;
  }

  // Un rendez-vous rattache le patient au cabinet de l'agenda : il ne se prend que pour un patient
  // que la personne a déjà le droit de voir (patient choisi, ou créé dans son cabinet).
  if (!isPrivateAppointment && !canUserAccessPatient(effectivePatientId, req.userAccess)) {
    return { refusal: { status: 403, body: { error: 'Patient access denied' } } };
  }

  return { patientId: effectivePatientId };
}

/**
 * @param {{ patientId: number, startsAt: string, status: string, reason: string, practitioner: string, calendarId: number,
 *   officeId: number | null, consultationId?: number | null, privateReason: string | null, seriesId?: string | null, attendanceDetail?: string | null }} appointment
 *   privateReason : libellé d'un créneau personnel, null pour un patient
 */
function insertAppointment({ patientId, startsAt, status, reason, practitioner, calendarId, officeId, consultationId = null, privateReason, seriesId = null, attendanceDetail = null }) {
  return db
    .prepare(
      `INSERT INTO appointments (
         patient_id, starts_at, reason_cipher, status, local_calendar_id, consultation_id, office_id,
         practitioner, user_id, is_private, private_label_cipher, series_id, attendance_detail
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      patientId,
      startsAt,
      encryptSensitiveField(reason.trim()),
      status,
      calendarId,
      consultationId,
      officeId,
      practitioner,
      resolveUserIdFromPractitionerText(practitioner),
      privateReason !== null ? 1 : 0,
      encryptSensitiveField(privateReason ?? ''),
      seriesId,
      attendanceDetail
    );
}

app.post('/api/appointments', authSessionOrToken, requirePermission('create-appointment'), (req, res) => {
  const parsed = createAppointmentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid payload', details: parsed.error.flatten() });
  }

  const { isPrivate, privateReason, practitioner, startsAt, reason, status, consultationId } = parsed.data;

  const isPrivateAppointment = isPrivate === true || isPrivate === 1 || isPrivate === '1';
  const trimmedPrivateReason = String(privateReason ?? '').trim();
  if (isPrivateAppointment && !trimmedPrivateReason) {
    return res.status(400).json({ error: 'Invalid privateReason' });
  }

  const place = resolveAppointmentPlace(req, parsed.data, isPrivateAppointment);
  if (place.refusal) {
    return res.status(place.refusal.status).json(place.refusal.body);
  }

  // Avant l'enregistrement d'un éventuel nouveau patient : un refus n'écrit rien.
  if (parsed.data.onlyIfFree && !freeSlots.isFree(place.officeId, place.calendarId, startsAt)) {
    return res.status(409).json({ code: 'SLOT_TAKEN', message: 'Ce créneau vient d\'être pris. Rien n\'a été créé.' });
  }

  const effectiveConsultationId = Number.isInteger(Number(consultationId)) && Number(consultationId) > 0 ? Number(consultationId) : null;

  const patient = resolveAppointmentPatient(req, parsed.data, isPrivateAppointment, place.officeId);
  if (patient.refusal) {
    return res.status(patient.refusal.status).json(patient.refusal.body);
  }
  const effectivePatientId = patient.patientId;

  // Intégration (extension Doctolib) : un re-clic ne doit pas recréer le même RDV.
  // Limité au jeton pour ne rien changer au comportement de l'agenda.
  const doctolibRef = req.user.integration ? parsed.data.doctolibRef : undefined;
  if (req.user.integration) {
    if (findAppointmentAtInstant(effectivePatientId, startsAt)
      || (doctolibRef && doctolibSync.findLink(doctolibRef, [Number(place.officeId)]))) {
      return res.status(409).json({ error: 'Ce rendez-vous existe déjà dans OsteoSoft pour ce patient.' });
    }
  }

  if (effectiveConsultationId !== null) {
    if (isPrivateAppointment) {
      return res.status(400).json({ error: 'Private appointment cannot link consultation' });
    }

    const consultation = db
      .prepare('SELECT id, patient_id FROM consultations WHERE id = ?')
      .get(effectiveConsultationId);
    if (!consultation) {
      return res.status(404).json({ error: 'Consultation not found' });
    }
    if (Number(consultation.patient_id) !== Number(effectivePatientId)) {
      return res.status(400).json({ error: 'Consultation does not belong to patient' });
    }
  }

  try {
    const result = insertAppointment({
      patientId: effectivePatientId,
      startsAt,
      status,
      reason,
      practitioner: String(practitioner ?? '').trim().slice(0, 120),
      calendarId: place.calendarId,
      officeId: place.officeId,
      consultationId: effectiveConsultationId,
      privateReason: isPrivateAppointment ? trimmedPrivateReason : null
    });
    if (doctolibRef && !isPrivateAppointment && place.officeId !== null) {
      doctolibSync.recordLink(place.officeId, doctolibRef, Number(result.lastInsertRowid));
    }

    const newAppointment = db
      .prepare(
        `SELECT a.id, a.starts_at, a.reason_cipher, a.status, a.local_calendar_id, a.is_private,
                p.cipher_full_name
         FROM appointments a
         LEFT JOIN patients p ON p.id = a.patient_id
         WHERE a.id = ?`
      )
      .get(result.lastInsertRowid);

    res.status(201).json({
      appointment: {
        id: Number(newAppointment.id),
        time: new Intl.DateTimeFormat('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        }).format(new Date(newAppointment.starts_at)),
        patient: Number(newAppointment.is_private) === 1 ? 'Prive' : decryptSensitiveField(newAppointment.cipher_full_name),
        reason: decryptSensitiveField(newAppointment.reason_cipher),
        status: newAppointment.status
      }
    });
  } catch (ex) {
    console.error('Failed to create appointment:', ex);
    return res.status(500).json({ error: 'Failed to create appointment' });
  }
});


// --- Rendez-vous récurrents (server/lib/appointment-series.mjs) ---
// Session seulement : le jeton de l'extension Doctolib ne crée ni ne modifie de série.
const appointmentSeries = createAppointmentSeries(db, { resolveAppointmentCalendarId, firstCalendarIdByOffice });

// --- Agenda Doctolib vers OsteoSoft (server/lib/doctolib-sync.mjs) ---
const doctolibSync = createDoctolibSync(db, {
  decrypt: decryptSensitiveField,
  canUserAccessPatient,
  resolveAppointmentCalendarId,
  firstCalendarIdByOffice,
  readOfficeSchedule: appointmentSeries.readOfficeSchedule,
  insertAppointment,
  insertPatient: ({ lastName, firstName, birthDate, contact }, officeId, userId) =>
    insertPatientFile(createPatientSchema.parse({ sex: 'Non renseigne', ...contact, lastName, firstName, birthDate }), officeId, userId).patientId,
  writeAuditLog
});

// Menu d'un rendez-vous Doctolib : même règle de reconnaissance que l'agenda. En POST, pour que le nom du
// patient ne soit jamais dans une adresse. Mêmes informations que la recherche de patients déjà ouverte au jeton.
app.post('/api/integrations/doctolib/match', authIntegrationToken, doctolibAgendaLimiter, requirePermission('read-patient-list'), (req, res) => {
  const parsed = doctolibMatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Ce rendez-vous Doctolib n\'a pas la forme attendue.' });
  }
  const { ref, startsAt, patient } = parsed.data;
  const link = ref ? doctolibSync.findLink(ref, routeOfficeScope(req.userAccess)) : undefined;
  const { patientId, check } = doctolibSync.matchPatient(patient, req.userAccess, link?.patient_id ?? null);
  if (patientId === null) {
    return res.json({ patientId, check, appointmentExists: false, consultationId: null, note: null });
  }
  const atInstant = findAppointmentAtInstant(patientId, startsAt);
  return res.json({
    patientId,
    check: null,
    appointmentExists: Boolean(atInstant || link),
    consultationId: findConsultationForAppointment(patientId, startsAt, atInstant?.id),
    note: atInstant || !link ? null
      : link.appointment_id === null ? 'RDV supprimé dans OsteoSoft : il n\'est pas recréé.'
        : link.patient_id !== patientId ? 'RDV déjà dans OsteoSoft, au nom d\'un autre patient : à vérifier dans l\'agenda.'
        : 'RDV déjà dans OsteoSoft, à une autre heure : mettez l\'agenda à jour depuis l\'agenda Doctolib.'
  });
});

/** Résumé ou application : mêmes contrôles, puis `action`. Aucun nom de patient dans les journaux. */
const doctolibAgendaRoute = (action) => [
  authIntegrationToken, doctolibAgendaLimiter, requireAnyPermission(['create-appointment', 'edit-appointment']), parseDoctolibAgendaBody,
  (req, res) => {
    const accessibleIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, null, routeOfficeScope(req.userAccess)));
    const calendars = db.prepare(
      `SELECT c.id, c.name, c.office_id, o.name AS office_name FROM local_calendars c JOIN offices o ON o.id = c.office_id
       ORDER BY o.display_order ASC, o.id ASC, c.display_order ASC, c.id ASC`
    ).all().filter((row) => accessibleIds.has(Number(row.id)))
      .map((row) => ({ id: Number(row.id), name: String(row.name ?? '').trim(), officeId: Number(row.office_id), officeName: String(row.office_name ?? '') }));
    const body = req.body ?? {};
    // Aucun agenda relié : l'extension demande la liste où choisir.
    if (action === 'preview' && Array.isArray(body.agendas) && body.agendas.length === 0) {
      return res.json({ calendars });
    }
    if (Array.isArray(body.appointments) && body.appointments.length > SYNC_MAX_APPOINTMENTS) {
      return res.status(400).json({
        code: 'TOO_MANY',
        message: `La période affichée contient ${body.appointments.length} rendez-vous : ${SYNC_MAX_APPOINTMENTS} au plus par mise à jour (et ${SYNC_MAX_DAYS} jours). Affichez une semaine.`
      });
    }
    const parsed = doctolibAgendaSchema.safeParse(body);
    if (!parsed.success || (action === 'apply' && typeof body.planId !== 'string')) {
      return res.status(400).json({ message: 'Les rendez-vous reçus n\'ont pas la forme attendue. Rien n\'a été écrit.' });
    }
    const user = {
      access: req.userAccess,
      userId: Number(req.user.sub),
      calendars,
      can: (permission, officeId) => isApplicationSuperAdmin(req.userAccess) || hasOfficePermission(req.userAccess, officeId, permission)
    };
    try {
      return res.json(action === 'preview' ? doctolibSync.preview(parsed.data, user) : doctolibSync.apply(parsed.data, user, body.planId));
    } catch (error) {
      if (error instanceof SyncRefusal) {
        return res.status(error.status).json(error.body);
      }
      console.error('Agenda Doctolib :', error instanceof Error ? error.message : error);
      return res.status(500).json({ message: 'La mise à jour n\'a pas pu être enregistrée. Rien n\'a été écrit.' });
    }
  }
];
app.post('/api/integrations/doctolib/agenda/preview', ...doctolibAgendaRoute('preview'));
app.post('/api/integrations/doctolib/agenda/apply', ...doctolibAgendaRoute('apply'));

// --- Premier créneau disponible (server/lib/free-slots.mjs) ---
const freeSlots = createFreeSlots(appointmentSeries);

// Session seulement : le jeton de l'extension Doctolib n'y a pas accès. La réponse ne contient que des
// dates et des agendas : ni patient, ni motif, ni intitulé de créneau personnel.
app.get('/api/appointments/free-slots', authMiddleware, requirePermission('create-appointment'), (req, res) => {
  const parsed = freeSlotsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Recherche invalide : vérifiez le cabinet, la date et les filtres.' });
  }
  const { officeId, calendars: scope, ...search } = parsed.data;
  if (!isOfficeAccessible(req.userAccess, officeId)) {
    return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
  }
  if (usesDoctolib(officeId)) {
    return res.status(409).json({
      code: 'OFFICE_USES_DOCTOLIB',
      message: 'Ce cabinet prend ses rendez-vous sur Doctolib : cherchez le créneau dans Doctolib. OsteoSoft ne connaît pas tous ses rendez-vous.'
    });
  }

  const accessibleIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, officeId, routeOfficeScope(req.userAccess)));
  const calendars = db
    .prepare('SELECT id, name, is_visible_to_all, visible_user_ids FROM local_calendars WHERE office_id = ? ORDER BY display_order ASC, id ASC')
    .all(officeId)
    .filter((row) => accessibleIds.has(Number(row.id)));
  if (calendars.length === 0) {
    return res.status(409).json({ message: 'Aucun agenda visible dans ce cabinet.' });
  }
  // Un agenda n'a pas de propriétaire. « Le mien » : celui que je suis seul à voir, sinon le premier du
  // cabinet, comme dans la fenêtre « Nouveau rendez-vous ».
  const mine = calendars.find((row) => {
    const viewers = parseVisibleUserIds(row.visible_user_ids);
    return Number(row.is_visible_to_all) !== 1 && viewers.length === 1 && viewers[0] === Number(req.user.sub);
  }) ?? calendars[0];
  return res.json({
    myCalendarId: Number(mine.id),
    calendars: calendars.map((row) => ({ id: Number(row.id), name: String(row.name ?? '').trim() })),
    ...freeSlots.find({ officeId, calendarIds: (scope === 'all' ? calendars : [mine]).map((row) => Number(row.id)), ...search })
  });
});

/** @param {any} req @param {number | null} officeId */
const seriesPlace = (req, officeId) => ({
  officeId, calendarIds: getAccessibleCalendarIdsForUser(req.user.sub, officeId, routeOfficeScope(req.userAccess))
});

/** Exécute une action sur une série ; un refus annule la transaction et devient la réponse. @param {any} res @param {() => any} action */
function answerSeries(res, action) {
  try {
    return res.json(action());
  } catch (error) {
    if (error instanceof SeriesRefusal) {
      return res.status(error.status).json(error.body);
    }
    console.error('Série de rendez-vous :', error instanceof Error ? error.message : error);
    return res.status(500).json({ message: 'La série n\'a pas pu être enregistrée. Rien n\'a été modifié.' });
  }
}

/** Contrôles communs à l'aperçu et à la création. @param {any} req @param {any} data */
function readNewSeries(req, data) {
  const isPrivateAppointment = [true, 1, '1'].includes(data.isPrivate);
  const place = resolveAppointmentPlace(req, data, isPrivateAppointment);
  if (place.refusal) throw new SeriesRefusal(place.refusal.status, place.refusal.body);
  // Patient choisi : droits vérifiés dès l'aperçu. Un nouveau patient n'est créé qu'à la validation.
  if (!isPrivateAppointment && data.patientId) {
    const patient = resolveAppointmentPatient(req, data, false, place.officeId);
    if (patient.refusal) throw new SeriesRefusal(patient.refusal.status, patient.refusal.body);
  }
  return { isPrivateAppointment, place, dates: buildSeriesDates(data) };
}

app.post('/api/appointments/series/preview', authMiddleware, requirePermission('create-appointment'), (req, res) => {
  const parsed = createSeriesSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Répétition invalide : vérifiez l\'intervalle et la fin de la série.' });
  }
  return answerSeries(res, () => {
    const { place, dates } = readNewSeries(req, parsed.data);
    return { occurrences: appointmentSeries.checkSlots(dates, seriesPlace(req, place.officeId)) };
  });
});

app.post('/api/appointments/series', authMiddleware, requirePermission('create-appointment'), (req, res) => {
  const parsed = createSeriesSchema.safeParse(req.body);
  const chosen = z.array(z.object({ startsAt: z.string().datetime({ offset: true }), ...seriesSlotSeenSchema })).max(SERIES_MAX_APPOINTMENTS)
    .safeParse(req.body?.occurrences);
  if (!parsed.success || !chosen.success) {
    return res.status(400).json({ message: 'Répétition invalide : vérifiez l\'intervalle et la fin de la série.' });
  }
  const data = parsed.data;
  const privateReason = String(data.privateReason ?? '').trim();
  return answerSeries(res, () => db.transaction(() => {
    const { isPrivateAppointment, place, dates } = readNewSeries(req, data);
    if (isPrivateAppointment && !privateReason) throw new SeriesRefusal(400, { message: 'Donnez un intitulé au créneau.' });
    const accepted = appointmentSeries.confirmCreation(dates, seriesPlace(req, place.officeId), chosen.data);
    const patient = resolveAppointmentPatient(req, data, isPrivateAppointment, place.officeId);
    if (patient.refusal) throw new SeriesRefusal(patient.refusal.status, patient.refusal.body);
    // Une seule date gardée : c'est un rendez-vous ordinaire.
    const seriesId = accepted.length > 1 ? crypto.randomUUID() : null;
    const ids = accepted.map((startsAt) => Number(insertAppointment({
      patientId: patient.patientId,
      startsAt,
      status: data.status,
      reason: data.reason,
      practitioner: String(data.practitioner ?? '').trim(),
      calendarId: place.calendarId,
      officeId: place.officeId,
      privateReason: isPrivateAppointment ? privateReason : null,
      seriesId
    }).lastInsertRowid));
    writeAuditLog(req.user.sub, 'CREATE', 'appointments', String(ids[0]), {
      résumé: `Série de ${ids.length} rendez-vous créée, toutes les ${data.everyWeeks > 1 ? `${data.everyWeeks} ` : ''}semaines, du ${formatSeriesDate(accepted[0])} au ${formatSeriesDate(accepted[accepted.length - 1])}`,
      source: 'agenda-serie',
      seriesId
    });
    return { created: ids.length };
  }).immediate());
});


app.get('/api/dashboard', authMiddleware, requirePermission('read-dashboard'), (req, res) => {
  const period = readAppointmentPeriod(req.query);
  if (!period) return res.status(400).json({ message: 'Période invalide' });
  const requestedOfficeId = Number(req.query.officeId);
  const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;
  // Cloisonnement : seulement les cabinets de la personne, et rien du tout sans cabinet.
  const isSuperAdmin = isApplicationSuperAdmin(req.userAccess);
  const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  if (!isSuperAdmin && accessibleOfficeIds.length === 0) {
    return res.status(403).json({ message: 'Vous n\'êtes rattaché à aucun cabinet.' });
  }
  if (!isOfficeAccessible(req.userAccess, officeIdFilter)) {
    return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
  }
  const agendaConfig = readAgendaSettings(req.user.sub, officeIdFilter);
  const accessibleCalendarIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, officeIdFilter, routeOfficeScope(req.userAccess)));

  const officeIds = Array.from(
    new Set(
      agendaConfig.localCalendars
        .map((calendar) => (calendar?.officeId != null ? Number(calendar.officeId) : null))
        .filter((officeId) => Number.isInteger(officeId) && officeId > 0)
    )
  );

  const officeOpeningHoursById = {};
  if (officeIds.length > 0) {
    const placeholders = officeIds.map(() => '?').join(', ');
    const officeRows = db
      .prepare(`SELECT id, opening_hours_json FROM offices WHERE id IN (${placeholders})`)
      .all(...officeIds);

    for (const row of officeRows) {
      const officeId = Number(row.id);
      if (!Number.isInteger(officeId) || officeId <= 0) {
        continue;
      }
      officeOpeningHoursById[officeId] = parseOfficeOpeningHours(row.opening_hours_json);
    }
  }

  const appointmentRows = db
    .prepare(
      // Un RDV « À confirmer » qui a sa consultation (liée, ou du même jour) est affiché « Terminé ».
      `SELECT a.id, a.starts_at, a.reason_cipher, a.local_calendar_id, a.office_id, p.office_id AS patient_office_id,
              CASE WHEN c.id IS NOT NULL AND a.status = 'A confirmer' THEN 'Termine' ELSE ${statusSql('a')} END AS status,
              a.is_private, a.private_label_cipher, a.practitioner, a.series_id, ${attendanceDetailSql('a')} AS attendance_detail,
              a.patient_id,
              p.cipher_full_name, p.cipher_phone, p.cipher_medical_notes, p.sex,
              c.id AS consultation_id, c.title AS consultation_title, c.practitioner AS consultation_practitioner,
              NOT EXISTS (
                SELECT 1 FROM appointments f
                WHERE f.patient_id = a.patient_id AND f.is_private = 0
                  AND (f.starts_at < a.starts_at OR (f.starts_at = a.starts_at AND f.id < a.id))
              ) AS is_first
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       LEFT JOIN consultations c ON c.id = COALESCE(
         a.consultation_id,
         (
           SELECT c2.id
           FROM consultations c2
           WHERE c2.patient_id = a.patient_id AND date(c2.started_at) = date(a.starts_at)
           ORDER BY datetime(c2.started_at) DESC, c2.id DESC
           LIMIT 1
         )
       )
       WHERE (a.is_private = 1 OR (p.id IS NOT NULL AND p.is_deleted = 0))
         AND a.starts_at >= ? AND a.starts_at < ?
       ORDER BY a.starts_at ASC, a.id ASC`
    )
    .all(period.from, period.to);

  const currentUser = db.prepare('SELECT id, color_hex FROM users WHERE id = ?').get(req.user.sub);
  const practitionerColor = normalizeColorHex(currentUser?.color_hex, '#4d92d1');
  const calendarById = new Map(agendaConfig.localCalendars.map((calendar) => [Number(calendar.id), calendar]));
  const firstCalendarByOffice = firstCalendarIdByOffice();
  const filteredAppointmentRows = appointmentRows.filter((row) => {
    const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
    if (effectiveCalendarId == null) {
      return false;
    }
    return accessibleCalendarIds.has(effectiveCalendarId);
  });

  const events = filteredAppointmentRows
    .map((row) => {
      const isPrivate = Number(row.is_private) === 1;
      const reason = decryptSensitiveField(row.reason_cipher);
      const privateReason = isPrivate ? decryptSensitiveField(row.private_label_cipher) : '';
      const patient = isPrivate ? 'Prive' : decryptSensitiveField(row.cipher_full_name);
      const patientPhone = !isPrivate && row.cipher_phone ? decryptSensitiveField(row.cipher_phone) : '';
      const notes = !isPrivate ? parsePatientNotesFromCipher(row.cipher_medical_notes) : {};
      const patientSex = isPrivate ? 'Non renseigne' : normalizePatientSexLabel(row.sex);
      const patientMobilePhone = String(notes.mobilePhone ?? patientPhone ?? '').trim();
      const patientLandlinePhone = String(notes.landlinePhone ?? '').trim();
      const patientRemarks = String(notes.generalRemarks ?? '').trim();
      const consultationType = agendaConfig.settings.autoConsultationType ? inferConsultationType(reason) : '';
      const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
      const calendar = effectiveCalendarId != null ? (calendarById.get(effectiveCalendarId) ?? null) : null;
      const patientId = Number(row.patient_id);
      const isNewPatient = !isPrivate
        && Number.isInteger(patientId)
        && patientId > 0
        && Number(row.is_first) === 1;

      return {
        id: Number(row.id),
        patientId,
        title: reason,
        start: row.starts_at,
        patient,
        isNewPatient,
        isPrivate,
        privateReason,
        reason,
        status: row.status,
        attendanceDetail: row.attendance_detail,
        calendarId: effectiveCalendarId,
        calendarColor: calendar?.colorHex ?? null,
        practitionerColor,
        patientSex,
        patientMobilePhone,
        patientLandlinePhone,
        appointmentComment: isPrivate ? privateReason : reason,
        patientRemarks,
        consultationType,
        isRecurring: row.series_id != null,
        consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
        consultationTitle: safeDecryptField(row.consultation_title ?? '').trim(),
        consultationPractitioner: String(row.consultation_practitioner ?? '').trim() || String(row.practitioner ?? '').trim()
      };
    });

  const monthFormatter = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit' });
  const monthSlots = [];
  const monthlyCounters = new Map();

  for (let offset = 11; offset >= 0; offset -= 1) {
    const slotDate = new Date();
    slotDate.setDate(1);
    slotDate.setHours(0, 0, 0, 0);
    slotDate.setMonth(slotDate.getMonth() - offset);
    const key = `${slotDate.getFullYear()}-${String(slotDate.getMonth() + 1).padStart(2, '0')}`;
    monthSlots.push({
      key,
      label: monthFormatter.format(slotDate).replace('.', '')
    });
    monthlyCounters.set(key, 0);
  }

  const visiblePatients = accessiblePatientsCondition(req.userAccess);
  const patientRows = db
    .prepare(
      `SELECT id, cipher_full_name, cipher_phone, sex, birth_date, last_visit
       FROM patients
       WHERE is_deleted = 0 AND ${visiblePatients.clause}`
    )
    .all(...visiblePatients.params);
  const visiblePatientIds = new Set(patientRows.map((row) => Number(row.id)));
  // Une facture ou une consultation est montrée si son cabinet est accessible (celui demandé, s'il y en a
  // un) ; sans cabinet, si son patient est visible.
  /** @param {{ office_id: any, patient_id: any }} row */
  const isRowVisible = (row) => {
    if (isSuperAdmin) return true;
    const rowOfficeId = row.office_id != null ? Number(row.office_id) : null;
    if (officeIdFilter !== null) return rowOfficeId === officeIdFilter;
    return rowOfficeId === null ? visiblePatientIds.has(Number(row.patient_id)) : accessibleOfficeIds.includes(rowOfficeId);
  };

  // Les consultations faites, comme dans les statistiques : ni les rendez-vous annules, ni ceux a venir.
  for (const row of db.prepare('SELECT started_at, office_id, patient_id FROM consultations').all()) {
    const date = new Date(row.started_at);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    if (monthlyCounters.has(key) && isRowVisible(row)) {
      monthlyCounters.set(key, Number(monthlyCounters.get(key)) + 1);
    }
  }
  const monthlyConsultations = monthSlots.map((slot) => ({
    month: slot.label,
    count: Number(monthlyCounters.get(slot.key) ?? 0)
  }));

  const sexMap = new Map([
    ['Femme', 0],
    ['Homme', 0],
    ['Non renseigne', 0]
  ]);
  const ageRanges = ['0-17', '18-29', '30-44', '45-59', '60+', 'Non renseigne'];
  const ageMap = new Map(ageRanges.map((label) => [label, 0]));
  const ageSexMap = new Map(
    ageRanges.map((label) => [
      label,
      {
        femaleCount: 0,
        maleCount: 0,
        unknownCount: 0
      }
    ])
  );

  for (const row of patientRows) {
    const normalizedSex = row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne';
    sexMap.set(normalizedSex, Number(sexMap.get(normalizedSex)) + 1);

    const ageRange = getAgeRangeFromBirthDate(row.birth_date);
    ageMap.set(ageRange, Number(ageMap.get(ageRange)) + 1);

    const rangeEntry = ageSexMap.get(ageRange);
    if (rangeEntry) {
      if (normalizedSex === 'Femme') {
        rangeEntry.femaleCount += 1;
      } else if (normalizedSex === 'Homme') {
        rangeEntry.maleCount += 1;
      } else {
        rangeEntry.unknownCount += 1;
      }
    }
  }

  const patientsBySex = Array.from(sexMap.entries()).map(([label, count]) => ({ label, count }));
  const patientsByAgeRange = Array.from(ageMap.entries()).map(([label, count]) => ({ label, count }));
  const patientsByAgeRangeAndSex = ageRanges.map((label) => {
    const counts = ageSexMap.get(label) ?? { femaleCount: 0, maleCount: 0, unknownCount: 0 };
    return {
      label,
      femaleCount: counts.femaleCount,
      maleCount: counts.maleCount,
      unknownCount: counts.unknownCount,
      totalCount: counts.femaleCount + counts.maleCount + counts.unknownCount
    };
  });

  const recentPatients = patientRows
    .filter((row) => Boolean(row.last_visit))
    .sort((a, b) => b.last_visit.localeCompare(a.last_visit))
    .slice(0, 10)
    .map((row) => ({
      id: row.id,
      fullName: decryptSensitiveField(row.cipher_full_name),
      phone: decryptSensitiveField(row.cipher_phone),
      lastVisit: formatDateFr(row.last_visit)
    }));

  const pendingPayments = db
    .prepare(
      // Reste a payer, regle en partie ou non ; une facture annulee n'attend plus rien.
      `SELECT i.invoice_number, i.due_at, i.status, i.office_id, i.patient_id, i.consultation_id, p.cipher_full_name,
              MAX(0, i.amount_cents - COALESCE((SELECT SUM(ip.amount_cents) FROM invoice_payments ip WHERE ip.invoice_id = i.id), 0)) AS amount_cents
       FROM invoices i
       INNER JOIN patients p ON p.id = i.patient_id
       WHERE p.is_deleted = 0 AND i.status NOT IN ('payee', 'annulee')
       ORDER BY i.due_at ASC`
    )
    .all()
    .filter(isRowVisible)
    .map((row) => ({
      invoiceNumber: row.invoice_number,
      patientId: Number(row.patient_id),
      consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
      patientName: decryptSensitiveField(row.cipher_full_name),
      amountEur: Number((row.amount_cents / 100).toFixed(2)),
      dueAt: formatDateFr(row.due_at),
      sortAt: String(row.due_at ?? ''),
      status: row.status
    }));

  const pendingConsultationsWithoutInvoice = db
    .prepare(
      `SELECT c.id AS consultation_id, c.started_at, c.office_id, p.id AS patient_id, p.cipher_full_name
       FROM consultations c
       INNER JOIN patients p ON p.id = c.patient_id
       WHERE p.is_deleted = 0
         AND c.not_billable = 0
         AND NOT EXISTS (
           SELECT 1
           FROM invoices i
           WHERE i.consultation_id = c.id AND i.status <> 'annulee'
         )
       ORDER BY datetime(c.started_at) DESC`
    )
    .all()
    .filter(isRowVisible)
    .map((row) => ({
      invoiceNumber: `CONS-${Number(row.consultation_id)}`,
      patientId: Number(row.patient_id),
      consultationId: Number(row.consultation_id),
      patientName: decryptSensitiveField(row.cipher_full_name),
      amountEur: 0,
      dueAt: formatDateFr(row.started_at),
      sortAt: String(row.started_at ?? ''),
      status: 'impayee'
    }));

  const allPendingPayments = [...pendingPayments, ...pendingConsultationsWithoutInvoice]
    .sort((left, right) => left.sortAt.localeCompare(right.sortAt))
    .map(({ sortAt, ...item }) => item);

  writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'dashboard', null, {
    events: events.length,
    recentPatients: recentPatients.length,
    pendingPayments: allPendingPayments.length
  });

  return res.json({
    events,
    monthlyConsultations,
    patientsBySex,
    patientsByAgeRange,
    patientsByAgeRangeAndSex,
    recentPatients,
    homeLayout: readHomeLayout(req.user.sub),
    pendingPayments: allPendingPayments,
    agendaSettings: agendaConfig.settings,
    localCalendars: visibleLocalCalendars(req.userAccess, agendaConfig.localCalendars),
    officeOpeningHoursById,
    lastBackupAt: getConfigValue('settings_last_backup_at', '') || null,
    backupReminderFrequency: getConfigValue('settings_backup_reminder_frequency', 'Tous les mois')
  });
});

/**
 * Un rendez-vous est accessible si son cabinet l'est ; sans cabinet (données anciennes), si son
 * patient l'est. Une personne sans cabinet n'accède à aucun rendez-vous rattaché à un cabinet.
 * @param {{ office_id?: unknown, patient_id?: unknown }} appointment
 * @param {any} access
 */
function canUserAccessAppointment(appointment, access) {
  if (isApplicationSuperAdmin(access)) {
    return true;
  }
  if (appointment.office_id != null) {
    return getAccessibleBillingOfficeIds(access).includes(Number(appointment.office_id));
  }
  return canUserAccessPatient(Number(appointment.patient_id), access);
}

app.get('/api/appointments/:id/patient', authMiddleware, requirePermission('read-dashboard'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID de rendez-vous invalide' });
  }

  const row = db.prepare('SELECT patient_id, office_id, is_private FROM appointments WHERE id = ?').get(id);
  if (!row) {
    return res.status(404).json({ message: 'Rendez-vous introuvable' });
  }

  if (Number(row.is_private) === 1) {
    return res.status(404).json({ message: 'Ce rendez-vous prive n\'est pas lie a une fiche patient.' });
  }

  if (!canUserAccessAppointment(row, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
  }

  return res.json({ patientId: Number(row.patient_id) });
});

app.patch('/api/appointments/:id/consultation-meta', authMiddleware, requirePermission('create-consultation'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID de rendez-vous invalide' });
  }

  const parsed = z
    .object({
      title: z.string().trim().max(255).optional(),
      practitioner: z.string().trim().max(255).optional(),
      linkStrategy: z.enum(['attach-existing', 'create-new']).optional()
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const appointment = db
    .prepare('SELECT id, patient_id, starts_at, consultation_id, office_id FROM appointments WHERE id = ?')
    .get(id);

  if (!appointment) {
    return res.status(404).json({ message: 'Rendez-vous introuvable' });
  }

  if (!canUserAccessAppointment(appointment, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
  }

  if (isPatientProcessingRestricted(appointment.patient_id)) {
    return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
  }

  const title = String(parsed.data.title ?? '').trim();
  const practitioner = String(parsed.data.practitioner ?? '').trim();
  const linkStrategy = parsed.data.linkStrategy;

  let existingConsultation = null;
  if (appointment.consultation_id != null) {
    existingConsultation = db
      .prepare('SELECT id, title, practitioner, user_id, started_at FROM consultations WHERE id = ?')
      .get(appointment.consultation_id);
  }

  if (!existingConsultation) {
    existingConsultation = db
      .prepare(
        `SELECT id, title, practitioner, user_id, started_at
         FROM consultations
         WHERE patient_id = ? AND date(started_at) = date(?)
         ORDER BY datetime(started_at) DESC, id DESC
         LIMIT 1`
      )
      .get(appointment.patient_id, appointment.starts_at);
  }

  if (existingConsultation && appointment.consultation_id == null && !linkStrategy) {
    return res.status(409).json({
      message: 'Une consultation existe deja sur ce creneau.',
      conflict: {
        existingConsultation: {
          id: Number(existingConsultation.id),
          title: safeDecryptField(String(existingConsultation.title ?? '')).trim(),
          practitioner: String(existingConsultation.practitioner ?? '').trim(),
          startedAt: String(existingConsultation.started_at ?? appointment.starts_at)
        }
      }
    });
  }

  let consultationId;
  let linkedToExisting = false;
  if (existingConsultation && (appointment.consultation_id != null || linkStrategy !== 'create-new')) {
    consultationId = Number(existingConsultation.id);
    const refusal = invoicedPractitionerRefusal(existingConsultation, practitioner);
    if (refusal) return res.status(409).json(refusal);
    db.prepare('UPDATE consultations SET title = ?, practitioner = ?, user_id = ? WHERE id = ?').run(
      encryptSensitiveField(title),
      practitioner,
      updatedPractitionerUserId(existingConsultation, practitioner),
      consultationId
    );
    linkedToExisting = true;
  } else {
    const created = db
      .prepare(
        `INSERT INTO consultations (
           patient_id, started_at, office_id, practitioner, user_id, title, important,
           eva_before, eva_after, profile
         ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'Adulte')`
      )
      .run(appointment.patient_id, appointment.starts_at, appointment.office_id ?? null, practitioner, resolveUserIdFromPractitionerText(practitioner), encryptSensitiveField(title));
    consultationId = Number(created.lastInsertRowid);
  }

  db.prepare('UPDATE appointments SET consultation_id = ? WHERE id = ?').run(consultationId, id);

  writeAuditLog(req.user.sub, 'UPDATE', 'consultations', String(consultationId), {
    source: 'agenda-modal',
    appointmentId: id,
    practitioner
  });

  return res.json({
    consultation: {
      id: consultationId,
      title,
      practitioner,
      linkedToExisting
    }
  });
});

app.patch('/api/appointments/:id/reschedule', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID de rendez-vous invalide' });
  }

  const parsed = z
    .object({
      startsAt: z.string().trim().min(1).max(64),
      note: z.string().trim().max(500).optional()
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }

  const parsedDate = new Date(parsed.data.startsAt);
  if (Number.isNaN(parsedDate.getTime())) {
    return res.status(400).json({ message: 'Date invalide' });
  }
  const startsAtIso = parsedDate.toISOString();

  const appointment = db
    .prepare('SELECT id, office_id, patient_id, starts_at FROM appointments WHERE id = ?')
    .get(id);
  if (!appointment) {
    return res.status(404).json({ message: 'Rendez-vous introuvable' });
  }

  if (!canUserAccessAppointment(appointment, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
  }

  db.prepare('UPDATE appointments SET starts_at = ? WHERE id = ?').run(startsAtIso, id);

  writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(id), {
    source: 'agenda-reschedule',
    previousStartsAt: String(appointment.starts_at ?? ''),
    newStartsAt: startsAtIso,
    note: String(parsed.data.note ?? '')
  });

  return res.json({ appointment: { id, startsAt: startsAtIso } });
});

/**
 * Note, corrige ou retire (null) la présence à un seul rendez-vous, même s'il fait partie d'une série.
 * @param {any} req @param {any} res @param {number} id @param {import('./lib/attendance.mjs').Attendance | null} attendance
 */
function noteAttendance(req, res, id, attendance) {
  /** @type {any} */
  const appointment = db
    .prepare('SELECT id, office_id, patient_id, starts_at, status, attendance_detail, is_private FROM appointments WHERE id = ?')
    .get(id);
  if (!appointment) {
    return res.status(404).json({ message: 'Rendez-vous introuvable' });
  }
  if (!canUserAccessAppointment(appointment, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
  }

  const hasConsultation = findConsultationForAppointment(appointment.patient_id, appointment.starts_at, id) !== null;
  const plan = planAttendance(appointment, hasConsultation, attendance, new Date());
  if (plan.refusal) {
    return res.status(plan.refusal.status).json({ message: plan.refusal.message });
  }

  const { label, status, detail } = plan;
  if (status !== appointment.status || detail !== appointment.attendance_detail) {
    db.prepare('UPDATE appointments SET status = ?, attendance_detail = ? WHERE id = ?').run(status, detail, id);
    writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(id), {
      résumé: `Présence : ${label}`,
      source: 'agenda-presence',
      previousStatus: appointment.status,
      newStatus: status,
      previousDetail: appointment.attendance_detail,
      newDetail: detail
    });
  }
  return res.json({ appointment: { id, status, attendanceDetail: detail } });
}

app.patch('/api/appointments/:id/attendance', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID de rendez-vous invalide' });
  }
  const parsed = z.object({ attendance: z.enum(ATTENDANCES).nullable() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }
  return noteAttendance(req, res, id, parsed.data.attendance);
});

app.patch('/api/appointments/:id/cancel', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID de rendez-vous invalide' });
  }

  const parsed = z
    .object({
      reason: z.string().trim().max(64).optional().default(''),
      notify: z.boolean().optional().default(false)
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }
  // Le motif « Absence (sans prévenir) » est la présence « Absent » : mêmes règles, même effet, même trace.
  if (parsed.data.reason === 'absence') {
    return noteAttendance(req, res, id, 'absent');
  }

  const appointment = db
    .prepare('SELECT id, office_id, patient_id, status FROM appointments WHERE id = ?')
    .get(id);
  if (!appointment) {
    return res.status(404).json({ message: 'Rendez-vous introuvable' });
  }

  if (!canUserAccessAppointment(appointment, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
  }

  const newStatus = 'Annule';
  db.prepare('UPDATE appointments SET status = ?, attendance_detail = NULL WHERE id = ?').run(newStatus, id);

  writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(id), {
    source: 'agenda-cancel',
    previousStatus: String(appointment.status ?? ''),
    newStatus,
    reason: String(parsed.data.reason ?? ''),
    notifyPatient: parsed.data.notify === true
  });

  return res.json({ appointment: { id, status: newStatus } });
});

/** Rendez-vous d'où part une action groupée, avec les droits de la personne. @param {any} req */
function readSeriesAnchor(req) {
  /** @type {any} */
  const anchor = db.prepare(
    `SELECT a.id, a.office_id, a.patient_id, a.starts_at, a.series_id, a.local_calendar_id, p.office_id AS patient_office_id
     FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id WHERE a.id = ?`
  ).get(Number(req.params.id));
  if (!anchor) throw new SeriesRefusal(404, { message: 'Rendez-vous introuvable' });
  const place = seriesPlace(req, anchor.office_id);
  if (!canUserAccessAppointment(anchor, req.userAccess)
    || !place.calendarIds.includes(Number(resolveAppointmentCalendarId(anchor, firstCalendarIdByOffice())))) {
    throw new SeriesRefusal(403, { message: 'Accès refusé - rendez-vous d\'un autre cabinet ou d\'un agenda non partagé' });
  }
  if (!anchor.series_id) throw new SeriesRefusal(400, { message: 'Ce rendez-vous ne fait pas partie d\'une série.' });
  return { anchor, place };
}

/** @param {'following' | 'upcoming'} scope @param {string} startsAt */
const describeSeriesScope = (scope, startsAt) => scope === 'following' ? `à partir du ${formatSeriesDate(startsAt)}` : 'tous ceux à venir';

app.post('/api/appointments/:id/series/preview', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
  // Avec startsAt : aperçu d'un déplacement. Sans : nombre de rendez-vous qu'une annulation toucherait.
  const parsed = z.object({ scope: seriesScopeSchema, startsAt: z.string().datetime({ offset: true }).optional() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }
  const { scope, startsAt } = parsed.data;
  return answerSeries(res, () => {
    const { anchor, place } = readSeriesAnchor(req);
    return startsAt
      ? appointmentSeries.planMove(anchor, scope, startsAt, place, new Date())
      : appointmentSeries.planCancel(anchor, scope, new Date());
  });
});

app.patch('/api/appointments/:id/series/reschedule', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
  const parsed = z.object({
    scope: seriesScopeSchema,
    startsAt: z.string().datetime({ offset: true }),
    occurrences: z.array(z.object({ id: z.number().int().positive(), ...seriesSlotSeenSchema })).min(1).max(SERIES_MAX_APPOINTMENTS)
  }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }
  const { scope, startsAt, occurrences: chosen } = parsed.data;
  return answerSeries(res, () => db.transaction(() => {
    const { anchor, place } = readSeriesAnchor(req);
    const { occurrences, kept } = appointmentSeries.planMove(anchor, scope, startsAt, place, new Date(), chosen);
    const moved = occurrences.filter((slot) => slot.selected);
    const update = db.prepare('UPDATE appointments SET starts_at = ? WHERE id = ?');
    for (const slot of moved) update.run(slot.startsAt, slot.id);
    const left = kept + occurrences.length - moved.length;
    writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(anchor.id), {
      résumé: `Série : ${moved.length} rendez-vous déplacé(s) (${describeSeriesScope(scope, anchor.starts_at)}), ${left} laissé(s)`,
      source: 'agenda-serie-deplacement',
      seriesId: anchor.series_id,
      previousStartsAt: String(anchor.starts_at),
      newStartsAt: startsAt
    });
    return { moved: moved.length, kept: left };
  }).immediate());
});

app.patch('/api/appointments/:id/series/cancel', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
  const parsed = z.object({
    scope: seriesScopeSchema,
    // « absence » ne vaut que pour un seul rendez-vous : on n'est pas absent d'avance à toute une série.
    reason: z.enum(['patient', 'reporte', 'autre']),
    ids: z.array(z.number().int().positive()).min(1).max(SERIES_MAX_APPOINTMENTS)
  }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Payload invalide' });
  }
  const { scope, reason } = parsed.data;
  return answerSeries(res, () => db.transaction(() => {
    const { anchor } = readSeriesAnchor(req);
    const { ids, kept } = appointmentSeries.planCancel(anchor, scope, new Date(), parsed.data.ids);
    const update = db.prepare("UPDATE appointments SET status = 'Annule' WHERE id = ?");
    for (const id of ids) update.run(id);
    writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(anchor.id), {
      résumé: `Série : ${ids.length} rendez-vous annulé(s) (${describeSeriesScope(scope, anchor.starts_at)}), ${kept} laissé(s)`,
      source: 'agenda-serie-annulation',
      ids,
      seriesId: anchor.series_id,
      reason
    });
    return { cancelled: ids.length, kept };
  }).immediate());
});

// Facturation (server/lib/billing.mjs) : fonctions pures importées ci-dessus ;
// opérations liées à la base instanciées via createBillingService. Chiffrement
// et lecture des méthodes de paiement injectés (définis plus haut).
const {
  allocateNextInvoiceNumber,
  getInvoiceDetail,
  appendInvoicePayment,
  refreshInvoicePaymentState,
  getBillingUsersForOfficeIds,
  getBillingOfficeOptions
} = createBillingService(db, { encryptSensitiveField, decryptSensitiveField, safeDecryptField, readOfficePaymentMethods });

// Comptabilité (server/lib/accounting.mjs) : agrégation du registre des
// opérations, réutilisée par les routes billing (relevé, aperçus, prévisions,
// alertes, dépôts, export). Instanciée avant les statistiques, qui en dépendent.
const { getBillingOperationsData, getRecettesJournal, resolveOwnerScope, practitionerFinder, invoiceOwnerFinder } = createAccountingService(db, {
  decryptSensitiveField,
  normalizePersonNameKey,
  getBillingOfficeOptions,
  getBillingUsersForOfficeIds
});

// Statistiques et graphiques personnels (server/lib/statistics.mjs).
const { computeStatistics, listCharts, saveChart, deleteChart } = createStatisticsService(db, {
  decryptSensitiveField,
  normalizePersonNameKey,
  parsePatientNotesFromCipher,
  normalizePatientSexLabel,
  getBillingOfficeOptions,
  buildPatientAntecedentsMap,
  buildConsultationSectionsMap,
  buildConsultationReasonItemsMap
});

const statisticsChartDefinitionSchema = z.object({
  measure: z.string(),
  dimension: z.string(),
  split: z.string().nullish(),
  display: z.string(),
  compare: z.boolean().optional()
}).refine(isValidChartDefinition, 'Ce graphique ne peut pas être calculé.');
const statisticsDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => !Number.isNaN(Date.parse(day)));
const statisticsQuerySchema = z.object({
  from: statisticsDaySchema,
  to: statisticsDaySchema,
  officeId: z.number().int().positive().nullable(),
  practitionerId: z.number().int().positive().nullable(),
  charts: z.array(statisticsChartDefinitionSchema).max(200)
}).refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 31 * 366 * 86_400_000, 'La date de fin doit suivre la date de début, sur 30 ans au plus.');
const statisticsChartSchema = z.object({
  title: z.string().trim().min(1).max(80),
  shared: z.boolean(),
  officeId: z.number().int().positive().nullable(),
  definition: statisticsChartDefinitionSchema
}).refine(({ shared, officeId }) => !shared || officeId != null, 'Choisissez le cabinet avec lequel partager ce graphique.');

/** Corps validé, ou null quand la réponse 400 est déjà envoyée. */
function parseStatisticsBody(schema, req, res) {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: 'Demande invalide', errors: parsed.error.issues });
    return null;
  }
  return parsed.data;
}

// POST : la liste des graphiques à calculer tient mal dans une adresse. La base n'est que lue.
app.post('/api/statistics/query', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => {
  const query = parseStatisticsBody(statisticsQuerySchema, req, res);
  if (!query) return undefined;
  const payload = computeStatistics({ userId: req.user.sub, access: req.userAccess, ...query });
  writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'statistics', null, {
    officeId: query.officeId, practitionerId: payload.scope.practitionerId, from: query.from, to: query.to
  });
  return res.json(payload);
});

app.get('/api/statistics/charts', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => {
  const officeId = Number(req.query.officeId);
  return res.json({ charts: listCharts(req.user.sub, req.userAccess, Number.isInteger(officeId) && officeId > 0 ? officeId : null) });
});

/** Crée ou modifie un graphique personnel. Le partage est limité à un cabinet de la personne. */
function saveStatisticsChart(req, res, id) {
  const chart = parseStatisticsBody(statisticsChartSchema, req, res);
  if (!chart) return undefined;
  if (chart.officeId != null && !getAccessibleBillingOfficeIds(req.userAccess).includes(chart.officeId)) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }
  const savedId = saveChart(req.user.sub, id, chart);
  if (savedId == null) return res.status(404).json({ message: 'Graphique introuvable' });
  writeAuditLog(req.user.sub, id == null ? 'CREATE' : 'UPDATE', 'statistics_charts', String(savedId), { shared: chart.shared, officeId: chart.officeId });
  return res.status(id == null ? 201 : 200).json({ id: savedId });
}

app.post('/api/statistics/charts', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => saveStatisticsChart(req, res, null));
app.put('/api/statistics/charts/:id', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => saveStatisticsChart(req, res, Number(req.params.id)));

app.delete('/api/statistics/charts/:id', authMiddleware, requirePermission('read-advanced-statistics'), (req, res) => {
  if (!deleteChart(req.user.sub, req.userAccess, Number(req.params.id))) return res.status(404).json({ message: 'Graphique introuvable' });
  writeAuditLog(req.user.sub, 'DELETE', 'statistics_charts', String(req.params.id), {});
  return res.status(204).end();
});

/**
 * Cabinets d'une lecture comptable. Un cabinet demandé mais inaccessible est refusé (403) au lieu
 * d'être ignoré ; sans cabinet demandé, ceux de la personne (aucun si elle n'en a pas).
 * @returns {number[] | null} null quand la réponse 403 est déjà envoyée
 */
function billingOfficeScopeOrRespond(req, res) {
  const officeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
  const asked = Number(req.query.officeId);
  if (Number.isInteger(asked) && asked > 0 && officeIds.length === 0) {
    res.status(403).json({ message: 'Cabinet inaccessible' });
    return null;
  }
  return officeIds;
}

/**
 * De quel praticien montrer les chiffres (paramètre userId : un numéro, « all », ou rien pour les siens).
 * @returns {{ ownerUserId: number | null, canViewPeers: boolean } | null} null quand la réponse 403 est déjà envoyée
 */
function billingOwnerOrRespond(req, res, officeIds) {
  const scope = resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds, requested: req.query.userId });
  if (scope.denied) {
    res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    return null;
  }
  return scope;
}

const PEER_ACCOUNTING_MESSAGE = 'La comptabilité d\'un autre praticien est réservée au responsable du cabinet.';

/**
 * Règle unique de toute action comptable : chacun agit sur ses opérations, le responsable du cabinet (et une
 * personne qui ne consulte pas, comme le secrétariat) sur celles de tous. Opération sans praticien : lui seul.
 * @param {any} req @param {any} officeId cabinet de l'opération @param {any} ownerUserId son praticien
 */
function canActOnBillingOf(req, officeId, ownerUserId) {
  return !resolveOwnerScope({
    userId: req.user.sub, access: req.userAccess, officeIds: officeId == null ? [] : [Number(officeId)], requested: ownerUserId ?? 'all'
  }).denied;
}

app.get('/api/billing/operations', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const range = buildBillingDateRange(req.query.from, req.query.to);
  const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  const filterOfficeIds = billingOfficeScopeOrRespond(req, res);
  if (!filterOfficeIds) {
    return;
  }
  const scope = billingOwnerOrRespond(req, res, filterOfficeIds);
  if (!scope) {
    return;
  }

  const payload = getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: range.fromIso,
    toIso: range.toIso,
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  });

  writeAuditLog(req.user.sub, 'READ_LIST', 'billing', null, {
    from: range.fromIso,
    to: range.toIso,
    operationCount: payload.operations.length
  });

  return res.json({
    ...payload,
    canViewPeers: scope.canViewPeers,
    from: range.fromIso,
    to: range.toIso
  });
});

app.get('/api/billing/insights', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const range = buildBillingDateRange(req.query.from, req.query.to);
  const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  const filterOfficeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
  const requestedOfficeId = Number(req.query.officeId);

  if (Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 && filterOfficeIds.length === 0) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }

  const effectiveOfficeIds = filterOfficeIds.length > 0 ? filterOfficeIds : availableOfficeIds;
  const scope = billingOwnerOrRespond(req, res, effectiveOfficeIds);
  if (!scope) {
    return;
  }
  const ownerOfInvoice = invoiceOwnerFinder();
  const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId;
  const currentPayload = getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: range.fromIso,
    toIso: range.toIso,
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  });

  const durationMs = Math.max(24 * 60 * 60 * 1000, range.to.getTime() - range.from.getTime() + 1);
  const previousFrom = new Date(range.from.getTime() - durationMs);
  const previousTo = new Date(range.to.getTime() - durationMs);
  const previousPayload = getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: previousFrom.toISOString(),
    toIso: previousTo.toISOString(),
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  });

  const computeTrendPercent = (current, previous) => {
    if (!Number.isFinite(previous) || previous <= 0) {
      return current > 0 ? 100 : 0;
    }
    return Number((((current - previous) / previous) * 100).toFixed(2));
  };

  const buckets = {
    current: { count: 0, amountCents: 0 },
    late1to30: { count: 0, amountCents: 0 },
    late31to60: { count: 0, amountCents: 0 },
    late61plus: { count: 0, amountCents: 0 }
  };
  const topDebtorsMap = new Map();

  if (effectiveOfficeIds.length > 0) {
    const placeholders = effectiveOfficeIds.map(() => '?').join(', ');
    const unpaidRows = db
      .prepare(
        `SELECT i.id, i.invoice_number, i.amount_cents, i.issued_at, i.due_at, i.office_id,
                p.cipher_full_name,
                COALESCE(pay.paid_cents, 0) AS paid_cents
         FROM invoices i
         INNER JOIN patients p ON p.id = i.patient_id
         LEFT JOIN (
           SELECT invoice_id, SUM(amount_cents) AS paid_cents
           FROM invoice_payments
           GROUP BY invoice_id
         ) pay ON pay.invoice_id = i.id
         WHERE i.office_id IN (${placeholders})
           AND i.status NOT IN ('payee', 'annulee')
         ORDER BY datetime(COALESCE(i.due_at, i.issued_at)) ASC, i.id ASC`
      )
      .all(...effectiveOfficeIds)
      .filter(isInScope);

    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    for (const row of unpaidRows) {
      const remainingAmountCents = Math.max(
        0,
        Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0)
      );
      if (remainingAmountCents <= 0) {
        continue;
      }

      const dueAtValue = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
      const isDueDateValid = Number.isFinite(dueAtValue);
      const daysLate = isDueDateValid ? Math.floor((nowMs - dueAtValue) / dayMs) : 0;

      if (!isDueDateValid || daysLate <= 0) {
        buckets.current.count += 1;
        buckets.current.amountCents += remainingAmountCents;
      } else if (daysLate <= 30) {
        buckets.late1to30.count += 1;
        buckets.late1to30.amountCents += remainingAmountCents;
      } else if (daysLate <= 60) {
        buckets.late31to60.count += 1;
        buckets.late31to60.amountCents += remainingAmountCents;
      } else {
        buckets.late61plus.count += 1;
        buckets.late61plus.amountCents += remainingAmountCents;
      }

      const patientName = decryptSensitiveField(row.cipher_full_name);
      const currentDebtor = topDebtorsMap.get(patientName) ?? {
        patientName,
        totalOutstandingCents: 0,
        invoiceCount: 0
      };
      currentDebtor.totalOutstandingCents += remainingAmountCents;
      currentDebtor.invoiceCount += 1;
      topDebtorsMap.set(patientName, currentDebtor);
    }
  }

  const topDebtors = [...topDebtorsMap.values()]
    .sort((left, right) => right.totalOutstandingCents - left.totalOutstandingCents || right.invoiceCount - left.invoiceCount)
    .slice(0, 10);

  const totalOutstandingCents =
    buckets.current.amountCents
    + buckets.late1to30.amountCents
    + buckets.late31to60.amountCents
    + buckets.late61plus.amountCents;
  const totalOutstandingCount =
    buckets.current.count
    + buckets.late1to30.count
    + buckets.late31to60.count
    + buckets.late61plus.count;

  writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'billing-insights', null, {
    from: range.fromIso,
    to: range.toIso,
    operationCount: currentPayload.stats.operationCount,
    outstandingCount: totalOutstandingCount
  });

  return res.json({
    range: {
      fromIso: range.fromIso,
      toIso: range.toIso,
      previousFromIso: previousFrom.toISOString(),
      previousToIso: previousTo.toISOString()
    },
    kpis: {
      current: {
        creditsCents: currentPayload.stats.creditCents,
        debitsCents: currentPayload.stats.debitCents,
        netCents: currentPayload.stats.netCents,
        operationCount: currentPayload.stats.operationCount
      },
      previous: {
        creditsCents: previousPayload.stats.creditCents,
        debitsCents: previousPayload.stats.debitCents,
        netCents: previousPayload.stats.netCents,
        operationCount: previousPayload.stats.operationCount
      },
      trends: {
        creditsPercent: computeTrendPercent(currentPayload.stats.creditCents, previousPayload.stats.creditCents),
        debitsPercent: computeTrendPercent(currentPayload.stats.debitCents, previousPayload.stats.debitCents),
        netPercent: computeTrendPercent(currentPayload.stats.netCents, previousPayload.stats.netCents),
        operationsPercent: computeTrendPercent(currentPayload.stats.operationCount, previousPayload.stats.operationCount)
      }
    },
    receivables: {
      totalOutstandingCents,
      totalOutstandingCount,
      aging: buckets,
      topDebtors
    },
    stats: currentPayload.stats
  });
});

app.get('/api/billing/forecast', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  const filterOfficeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
  const requestedOfficeId = Number(req.query.officeId);

  if (Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 && filterOfficeIds.length === 0) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }

  const effectiveOfficeIds = filterOfficeIds.length > 0 ? filterOfficeIds : availableOfficeIds;
  const scope = billingOwnerOrRespond(req, res, effectiveOfficeIds);
  if (!scope) {
    return;
  }
  const ownerOfInvoice = invoiceOwnerFinder();
  const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId;
  const now = new Date();
  const horizons = [30, 60, 90];

  const historicalFrom = new Date(now.getTime() - (90 * 24 * 60 * 60 * 1000)).toISOString();
  const historicalPayload = getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: historicalFrom,
    toIso: now.toISOString(),
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  });

  const dailyNetCents = historicalPayload.stats.netCents / 90;
  const dayMs = 24 * 60 * 60 * 1000;
  const perHorizon = {};

  let unpaidRows = [];
  if (effectiveOfficeIds.length > 0) {
    unpaidRows = db
      .prepare(
        `SELECT i.id, i.amount_cents, i.issued_at, i.due_at, i.office_id,
                COALESCE(pay.paid_cents, 0) AS paid_cents
         FROM invoices i
         LEFT JOIN (
           SELECT invoice_id, SUM(amount_cents) AS paid_cents
           FROM invoice_payments
           GROUP BY invoice_id
         ) pay ON pay.invoice_id = i.id
         WHERE i.status NOT IN ('payee', 'annulee')
         ORDER BY datetime(COALESCE(i.due_at, i.issued_at)) ASC, i.id ASC`
      )
      .all()
      .filter((row) => {
        const officeId = row.office_id != null ? Number(row.office_id) : null;
        return officeId != null && effectiveOfficeIds.includes(officeId) && isInScope(row);
      });
  }

  const overdueOutstandingCents = unpaidRows.reduce((sum, row) => {
    const remaining = Math.max(0, Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0));
    if (remaining <= 0) {
      return sum;
    }

    const dueAtMs = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
    if (!Number.isFinite(dueAtMs) || dueAtMs > now.getTime()) {
      return sum;
    }

    return sum + remaining;
  }, 0);

  for (const horizon of horizons) {
    const horizonEnd = new Date(now.getTime() + (horizon * dayMs));
    const expectedReceiptsCents = unpaidRows.reduce((sum, row) => {
      const remaining = Math.max(0, Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0));
      if (remaining <= 0) {
        return sum;
      }

      const dueAtMs = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
      if (!Number.isFinite(dueAtMs) || dueAtMs > horizonEnd.getTime()) {
        return sum;
      }

      return sum + remaining;
    }, 0);

    perHorizon[String(horizon)] = {
      expectedReceiptsCents,
      projectedNetRunRateCents: Math.round(dailyNetCents * horizon),
      horizonEndIso: horizonEnd.toISOString()
    };
  }

  writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'billing-forecast', null, {
    officeCount: effectiveOfficeIds.length,
    overdueOutstandingCents
  });

  return res.json({
    generatedAt: now.toISOString(),
    officeIds: effectiveOfficeIds,
    trailing90Days: {
      creditsCents: historicalPayload.stats.creditCents,
      debitsCents: historicalPayload.stats.debitCents,
      netCents: historicalPayload.stats.netCents,
      averageDailyNetCents: Math.round(dailyNetCents)
    },
    overdueOutstandingCents,
    horizons: perHorizon
  });
});

app.get('/api/billing/alerts', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const requestedCategories = String(req.query.categories ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const allowedCategories = new Set(['overdue', 'dueSoon', 'highExpenses', 'unassigned']);
  if (requestedCategories.some((category) => !allowedCategories.has(category))) {
    return res.status(400).json({ message: 'Categorie d\'alerte invalide' });
  }
  const includeAllCategories = requestedCategories.length === 0;
  const includeOverdue = includeAllCategories || requestedCategories.includes('overdue');
  const includeDueSoon = includeAllCategories || requestedCategories.includes('dueSoon');
  const includeHighExpenses = includeAllCategories || requestedCategories.includes('highExpenses');
  const includeUnassigned = includeAllCategories || requestedCategories.includes('unassigned');

  const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  const filterOfficeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
  const requestedOfficeId = Number(req.query.officeId);

  if (Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 && filterOfficeIds.length === 0) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }

  const effectiveOfficeIds = filterOfficeIds.length > 0 ? filterOfficeIds : availableOfficeIds;
  const scope = billingOwnerOrRespond(req, res, effectiveOfficeIds);
  if (!scope) {
    return;
  }
  const ownerOfInvoice = invoiceOwnerFinder();
  const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId;
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  let overdueCritical = [];
  let dueSoon = [];
  let highExpenses = [];

  if (effectiveOfficeIds.length > 0) {
    const unpaidRows = db
      .prepare(
        `SELECT i.id, i.invoice_number, i.amount_cents, i.issued_at, i.due_at, i.office_id,
                p.cipher_full_name,
                COALESCE(pay.paid_cents, 0) AS paid_cents
         FROM invoices i
         INNER JOIN patients p ON p.id = i.patient_id
         LEFT JOIN (
           SELECT invoice_id, SUM(amount_cents) AS paid_cents
           FROM invoice_payments
           GROUP BY invoice_id
         ) pay ON pay.invoice_id = i.id
         WHERE i.status NOT IN ('payee', 'annulee')
         ORDER BY datetime(COALESCE(i.due_at, i.issued_at)) ASC, i.id ASC`
      )
      .all()
      .filter((row) => {
        const officeId = row.office_id != null ? Number(row.office_id) : null;
        return officeId != null && effectiveOfficeIds.includes(officeId) && isInScope(row);
      });

    for (const row of unpaidRows) {
      const remainingAmountCents = Math.max(0, Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0));
      if (remainingAmountCents <= 0) {
        continue;
      }

      const dueAtMs = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
      if (!Number.isFinite(dueAtMs)) {
        continue;
      }

      const daysLate = Math.floor((now - dueAtMs) / dayMs);
      if (daysLate > 60) {
        overdueCritical.push({
          invoiceId: Number(row.id),
          invoiceNumber: String(row.invoice_number ?? '').trim(),
          patientName: decryptSensitiveField(row.cipher_full_name),
          dueAt: String(row.due_at ?? row.issued_at ?? ''),
          daysLate,
          remainingAmountCents,
          officeId: row.office_id != null ? Number(row.office_id) : null
        });
      } else if (daysLate <= 0 && dueAtMs <= now + (7 * dayMs)) {
        dueSoon.push({
          invoiceId: Number(row.id),
          invoiceNumber: String(row.invoice_number ?? '').trim(),
          patientName: decryptSensitiveField(row.cipher_full_name),
          dueAt: String(row.due_at ?? row.issued_at ?? ''),
          remainingAmountCents,
          officeId: row.office_id != null ? Number(row.office_id) : null
        });
      }
    }

    overdueCritical = overdueCritical
      .sort((left, right) => right.daysLate - left.daysLate || right.remainingAmountCents - left.remainingAmountCents)
      .slice(0, 20);
    dueSoon = dueSoon
      .sort((left, right) => new Date(left.dueAt).getTime() - new Date(right.dueAt).getTime() || right.remainingAmountCents - left.remainingAmountCents)
      .slice(0, 20);

    const expensesRows = db
      .prepare(
        `SELECT id, occurred_at, office_id, COALESCE(owner_user_id, created_by) AS owner_user_id, title, amount_cents, currency
         FROM accounting_expenses
         WHERE is_deleted = 0
           AND datetime(occurred_at) >= datetime(?)
         ORDER BY datetime(occurred_at) DESC, id DESC`
      )
      .all(new Date(now - (30 * dayMs)).toISOString())
      .filter((row) => {
        const officeId = row.office_id != null ? Number(row.office_id) : null;
        return officeId != null && effectiveOfficeIds.includes(officeId)
          && (scope.ownerUserId == null || Number(row.owner_user_id) === scope.ownerUserId);
      });

    const avgExpenseCents = expensesRows.length > 0
      ? Math.round(expensesRows.reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0) / expensesRows.length)
      : 0;
    const thresholdCents = avgExpenseCents > 0 ? Math.max(avgExpenseCents * 2, 50000) : 50000;

    highExpenses = expensesRows
      .filter((row) => Number(row.amount_cents ?? 0) >= thresholdCents)
      .slice(0, 20)
      .map((row) => ({
        expenseId: Number(row.id),
        occurredAt: String(row.occurred_at ?? ''),
        title: String(row.title ?? '').trim() || 'Depense',
        amountCents: Number(row.amount_cents ?? 0),
        currency: String(row.currency ?? 'EUR').trim() || 'EUR',
        officeId: row.office_id != null ? Number(row.office_id) : null
      }));
  }

  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const monthEnd = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0, 23, 59, 59, 999).toISOString();
  const operationsPayload = getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: monthStart,
    toIso: monthEnd,
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  });
  const unassignedOwnerOperations = operationsPayload.operations
    .filter((operation) => operation.ownerUserId == null)
    .slice(0, 30)
    .map((operation) => ({
      id: operation.id,
      sourceType: operation.sourceType,
      occurredAt: operation.occurredAt,
      title: operation.title,
      officeId: operation.officeId
    }));

  writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'billing-alerts', null, {
    overdueCriticalCount: includeOverdue ? overdueCritical.length : 0,
    dueSoonCount: includeDueSoon ? dueSoon.length : 0,
    highExpensesCount: includeHighExpenses ? highExpenses.length : 0,
    unassignedOwnerCount: includeUnassigned ? unassignedOwnerOperations.length : 0
  });

  return res.json({
    generatedAt: new Date().toISOString(),
    summary: {
      overdueCriticalCount: includeOverdue ? overdueCritical.length : 0,
      dueSoonCount: includeDueSoon ? dueSoon.length : 0,
      highExpensesCount: includeHighExpenses ? highExpenses.length : 0,
      unassignedOwnerCount: includeUnassigned ? unassignedOwnerOperations.length : 0
    },
    overdueCritical: includeOverdue ? overdueCritical : [],
    dueSoon: includeDueSoon ? dueSoon : [],
    highExpenses: includeHighExpenses ? highExpenses : [],
    unassignedOwnerOperations: includeUnassigned ? unassignedOwnerOperations : []
  });
});

app.get('/api/billing/alerts/export', authMiddleware, requirePermission('export-billing'), (req, res) => {
  const format = String(req.query.format ?? 'excel').trim().toLowerCase();
  if (!['json', 'excel'].includes(format)) {
    return res.status(400).json({ message: 'Format invalide' });
  }
  const requestedCategories = String(req.query.categories ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const allowedCategories = new Set(['overdue', 'dueSoon', 'highExpenses', 'unassigned']);
  if (requestedCategories.some((category) => !allowedCategories.has(category))) {
    return res.status(400).json({ message: 'Categorie d\'alerte invalide' });
  }
  const includeAllCategories = requestedCategories.length === 0;
  const includeOverdue = includeAllCategories || requestedCategories.includes('overdue');
  const includeDueSoon = includeAllCategories || requestedCategories.includes('dueSoon');
  const includeHighExpenses = includeAllCategories || requestedCategories.includes('highExpenses');
  const includeUnassigned = includeAllCategories || requestedCategories.includes('unassigned');

  const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  const filterOfficeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
  const requestedOfficeId = Number(req.query.officeId);

  if (Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 && filterOfficeIds.length === 0) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }

  const effectiveOfficeIds = filterOfficeIds.length > 0 ? filterOfficeIds : availableOfficeIds;
  const scope = billingOwnerOrRespond(req, res, effectiveOfficeIds);
  if (!scope) {
    return;
  }
  const ownerOfInvoice = invoiceOwnerFinder();
  const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId;
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  let overdueCritical = [];
  let dueSoon = [];
  let highExpenses = [];

  if (effectiveOfficeIds.length > 0) {
    const unpaidRows = db
      .prepare(
        `SELECT i.id, i.invoice_number, i.amount_cents, i.issued_at, i.due_at, i.office_id,
                p.cipher_full_name,
                COALESCE(pay.paid_cents, 0) AS paid_cents
         FROM invoices i
         INNER JOIN patients p ON p.id = i.patient_id
         LEFT JOIN (
           SELECT invoice_id, SUM(amount_cents) AS paid_cents
           FROM invoice_payments
           GROUP BY invoice_id
         ) pay ON pay.invoice_id = i.id
         WHERE i.status NOT IN ('payee', 'annulee')
         ORDER BY datetime(COALESCE(i.due_at, i.issued_at)) ASC, i.id ASC`
      )
      .all()
      .filter((row) => {
        const officeId = row.office_id != null ? Number(row.office_id) : null;
        return officeId != null && effectiveOfficeIds.includes(officeId) && isInScope(row);
      });

    for (const row of unpaidRows) {
      const remainingAmountCents = Math.max(0, Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0));
      if (remainingAmountCents <= 0) {
        continue;
      }

      const dueAtMs = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
      if (!Number.isFinite(dueAtMs)) {
        continue;
      }

      const daysLate = Math.floor((now - dueAtMs) / dayMs);
      if (daysLate > 60) {
        overdueCritical.push({
          invoiceId: Number(row.id),
          invoiceNumber: String(row.invoice_number ?? '').trim(),
          patientName: decryptSensitiveField(row.cipher_full_name),
          dueAt: String(row.due_at ?? row.issued_at ?? ''),
          daysLate,
          remainingAmountCents,
          officeId: row.office_id != null ? Number(row.office_id) : null
        });
      } else if (daysLate <= 0 && dueAtMs <= now + (7 * dayMs)) {
        dueSoon.push({
          invoiceId: Number(row.id),
          invoiceNumber: String(row.invoice_number ?? '').trim(),
          patientName: decryptSensitiveField(row.cipher_full_name),
          dueAt: String(row.due_at ?? row.issued_at ?? ''),
          remainingAmountCents,
          officeId: row.office_id != null ? Number(row.office_id) : null
        });
      }
    }

    overdueCritical = overdueCritical
      .sort((left, right) => right.daysLate - left.daysLate || right.remainingAmountCents - left.remainingAmountCents)
      .slice(0, 20);
    dueSoon = dueSoon
      .sort((left, right) => new Date(left.dueAt).getTime() - new Date(right.dueAt).getTime() || right.remainingAmountCents - left.remainingAmountCents)
      .slice(0, 20);

    const expensesRows = db
      .prepare(
        `SELECT id, occurred_at, office_id, COALESCE(owner_user_id, created_by) AS owner_user_id, title, amount_cents, currency
         FROM accounting_expenses
         WHERE is_deleted = 0
           AND datetime(occurred_at) >= datetime(?)
         ORDER BY datetime(occurred_at) DESC, id DESC`
      )
      .all(new Date(now - (30 * dayMs)).toISOString())
      .filter((row) => {
        const officeId = row.office_id != null ? Number(row.office_id) : null;
        return officeId != null && effectiveOfficeIds.includes(officeId)
          && (scope.ownerUserId == null || Number(row.owner_user_id) === scope.ownerUserId);
      });

    const avgExpenseCents = expensesRows.length > 0
      ? Math.round(expensesRows.reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0) / expensesRows.length)
      : 0;
    const thresholdCents = avgExpenseCents > 0 ? Math.max(avgExpenseCents * 2, 50000) : 50000;

    highExpenses = expensesRows
      .filter((row) => Number(row.amount_cents ?? 0) >= thresholdCents)
      .slice(0, 20)
      .map((row) => ({
        expenseId: Number(row.id),
        occurredAt: String(row.occurred_at ?? ''),
        title: String(row.title ?? '').trim() || 'Depense',
        amountCents: Number(row.amount_cents ?? 0),
        currency: String(row.currency ?? 'EUR').trim() || 'EUR',
        officeId: row.office_id != null ? Number(row.office_id) : null
      }));
  }

  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const monthEnd = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0, 23, 59, 59, 999).toISOString();
  const operationsPayload = getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: monthStart,
    toIso: monthEnd,
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  });
  const unassignedOwnerOperations = operationsPayload.operations
    .filter((operation) => operation.ownerUserId == null)
    .slice(0, 30)
    .map((operation) => ({
      id: operation.id,
      sourceType: operation.sourceType,
      occurredAt: operation.occurredAt,
      title: operation.title,
      officeId: operation.officeId
    }));

  const payload = {
    generatedAt: new Date().toISOString(),
    summary: {
      overdueCriticalCount: includeOverdue ? overdueCritical.length : 0,
      dueSoonCount: includeDueSoon ? dueSoon.length : 0,
      highExpensesCount: includeHighExpenses ? highExpenses.length : 0,
      unassignedOwnerCount: includeUnassigned ? unassignedOwnerOperations.length : 0
    },
    overdueCritical: includeOverdue ? overdueCritical : [],
    dueSoon: includeDueSoon ? dueSoon : [],
    highExpenses: includeHighExpenses ? highExpenses : [],
    unassignedOwnerOperations: includeUnassigned ? unassignedOwnerOperations : []
  };

  writeAuditLog(req.user.sub, 'EXPORT', 'billing-alerts', null, {
    format,
    overdueCriticalCount: overdueCritical.length,
    dueSoonCount: dueSoon.length,
    highExpensesCount: highExpenses.length,
    unassignedOwnerCount: unassignedOwnerOperations.length
  });

  const datePart = localDateKey(new Date());
  if (format === 'json') {
    const fileName = `billing-alerts-${datePart}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(JSON.stringify(payload, null, 2));
  }

  const header = ['Category', 'Id', 'Reference', 'Patient', 'Date', 'MetricA', 'AmountCents', 'OfficeId'];
  const rows = [];

  for (const item of payload.overdueCritical) {
    rows.push([
      'overdue-critical',
      String(item.invoiceId),
      item.invoiceNumber,
      item.patientName,
      item.dueAt,
      String(item.daysLate),
      String(item.remainingAmountCents),
      item.officeId != null ? String(item.officeId) : ''
    ]);
  }
  for (const item of payload.dueSoon) {
    rows.push([
      'due-soon',
      String(item.invoiceId),
      item.invoiceNumber,
      item.patientName,
      item.dueAt,
      '',
      String(item.remainingAmountCents),
      item.officeId != null ? String(item.officeId) : ''
    ]);
  }
  for (const item of payload.highExpenses) {
    rows.push([
      'high-expense',
      String(item.expenseId),
      '',
      '',
      item.occurredAt,
      item.title,
      String(item.amountCents),
      item.officeId != null ? String(item.officeId) : ''
    ]);
  }
  for (const item of payload.unassignedOwnerOperations) {
    rows.push([
      'unassigned-owner',
      String(item.id),
      item.sourceType,
      '',
      item.occurredAt,
      item.title,
      '',
      item.officeId != null ? String(item.officeId) : ''
    ]);
  }

  const csv = [header, ...rows]
    .map((line) => line.map((value) => serializeCsvCell(value, ';')).join(';'))
    .join('\n');

  const fileName = `billing-alerts-${datePart}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.status(200).send(`\ufeff${csv}`);
});

app.get('/api/billing/invoices/:id', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const invoice = getInvoiceDetail(id);
  if (!invoice) {
    return res.status(404).json({ message: 'Facture introuvable' });
  }

  const invoiceOfficeId = invoice.officeId;
  if (invoiceOfficeId !== null) {
    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    if (!isAdmin) {
      const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
      if (!accessibleOfficeIds.includes(invoiceOfficeId)) {
        return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
      }
    }
  }

  writeAuditLog(req.user.sub, 'READ', 'invoices', String(id), {});

  return res.json({ invoice: { ...invoice, retrocession: invoiceRetrocession(id), issuer: invoiceIssuer(id) } });
});

app.post('/api/billing/invoices', authMiddleware, requirePermission('invoice-consultation'), (req, res) => {
  const patientId = Number(req.body?.patientId);
  const consultationId = req.body?.consultationId != null ? Number(req.body.consultationId) : null;
  const officeId = req.body?.officeId != null ? Number(req.body.officeId) : null;
  // Le numéro de facture est attribué par le serveur (séquentiel, sans trou). Un
  // éventuel numéro envoyé par le client est ignoré.
  const amountCents = Math.round(Number(req.body?.amountCents ?? 0));
  const status = String(req.body?.status ?? 'payee').trim();
  const issuedAt = String(req.body?.issuedAt ?? new Date().toISOString()).trim();
  const notes = String(req.body?.notes ?? '').trim();
  const paymentMethod = String(req.body?.paymentMethod ?? '').trim();
  const currency = String(req.body?.currency ?? 'EUR').trim() || 'EUR';
  const lineItems = normalizeInvoiceLineItems(req.body?.lineItems, amountCents);
  const payments = normalizeInvoicePayments(req.body?.payments, paymentMethod, currency, amountCents, issuedAt);
  if (!isRealDate(issuedAt) || payments.some((payment) => !isRealDate(payment.paidAt))) {
    return res.status(400).json({ message: INVALID_DATE_MESSAGE });
  }
  if (payments.some((payment) => inferPaymentMethodSystemKey(payment.paymentMethod) === 'cheque' && (!String(payment.bankName ?? '').trim() || !String(payment.chequeNumber ?? '').trim()))) {
    return res.status(400).json({ message: 'La banque et le numero de chèque sont obligatoires pour un paiement par chèque.' });
  }

  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ message: 'Patient invalide' });
  }
  if (!Number.isFinite(amountCents) || amountCents < 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  const overpayment = describeOverpayment(payments, amountCents);
  if (overpayment) {
    return res.status(400).json({ message: overpayment });
  }

  const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
  if (!patient) {
    return res.status(404).json({ message: 'Patient introuvable' });
  }

  if (!canUserAccessPatient(patientId, req.userAccess)) {
    return res.status(403).json({ message: 'Accès refusé' });
  }

  const requestedOfficeId = Number.isInteger(officeId) && officeId > 0 ? officeId : null;
  if (requestedOfficeId !== null) {
    const scopedOfficeIds = getScopedBillingOfficeIds(req.userAccess, requestedOfficeId);
    if (!scopedOfficeIds.length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
  }

  // Determine the effective office for the invoice. Prefer the explicitly
  // requested office; otherwise use the user's first accessible office.
  // Reject the request if neither is available to avoid NULL orphaned invoices.
  const accessibleOfficeIdsForInvoice = getAccessibleBillingOfficeIds(req.userAccess);
  const effectiveOfficeId = requestedOfficeId
    ?? (accessibleOfficeIdsForInvoice.length > 0 ? accessibleOfficeIdsForInvoice[0] : null);
  if (effectiveOfficeId === null) {
    return res.status(400).json({ message: 'Cabinet requis pour la création d\'une facture' });
  }
  const effectiveConsultationId = Number.isInteger(consultationId) && consultationId > 0 ? consultationId : null;
  // La consultation facturée est celle de ce patient, dans un cabinet de la personne : sinon une facture
  // pourrait viser (et retirer de la liste « à facturer ») la consultation d'un autre cabinet.
  if (effectiveConsultationId !== null) {
    const consultation = db.prepare('SELECT patient_id, office_id, user_id, practitioner FROM consultations WHERE id = ?').get(effectiveConsultationId);
    if (!consultation || Number(consultation.patient_id) !== patientId
      || !isOfficeAccessible(req.userAccess, consultation.office_id != null ? Number(consultation.office_id) : null)) {
      writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, permissionId: 'invoice-consultation', consultationId: effectiveConsultationId, reason: 'consultation_scope_denied' });
      return res.status(403).json({ message: 'Cette consultation n\'est pas celle de ce patient dans vos cabinets.' });
    }
    const consultationOwnerId = consultation.user_id ?? practitionerFinder()(consultation.practitioner);
    if (consultationOwnerId != null && !canActOnBillingOf(req, effectiveOfficeId, consultationOwnerId)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
  }
  // Une seule facture en cours par séance : un second envoi (double clic, réponse perdue, autre écran) ne
  // refacture pas. Une facture annulée ne bloque pas.
  const activeInvoice = effectiveConsultationId === null ? undefined
    : db.prepare("SELECT id, invoice_number FROM invoices WHERE consultation_id = ? AND status <> 'annulee' ORDER BY id DESC LIMIT 1").get(effectiveConsultationId);
  if (activeInvoice) {
    return res.status(409).json({
      code: 'CONSULTATION_ALREADY_INVOICED',
      message: `Cette séance a déjà une facture (n° ${activeInvoice.invoice_number}) : aucune autre n'a été créée. Pour la refaire, annulez-la d'abord.`,
      invoiceId: Number(activeInvoice.id)
    });
  }
  // Une facture naît émise : l'annulation passe par sa route (règlements retirés, trace d'audit).
  const effectiveStatus = computeInvoiceStatusFromPayments(amountCents, payments, status === 'annulee' ? '' : status);
  const dueAt = issuedAt;
  const notesCipher = notes ? encryptSensitiveField(notes) : '';
  const officeNumberFormat = db
    .prepare('SELECT invoice_number_format FROM offices WHERE id = ?')
    .get(effectiveOfficeId)?.invoice_number_format ?? 'AAAA-XXXXXX';

  const createInvoice = db.transaction(() => {
    // Numéro attribué de façon atomique dans la transaction : séquentiel, sans
    // trou, jamais réutilisé pour ce cabinet et cette période.
    const invoiceNumber = allocateNextInvoiceNumber({
      officeId: effectiveOfficeId,
      format: officeNumberFormat,
      issuedAt
    });
    const inserted = db.prepare(
      `INSERT INTO invoices
        (patient_id, invoice_number, amount_cents, status, issued_at, due_at, notes_cipher, office_id, consultation_id, payment_method)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      patientId,
      invoiceNumber,
      amountCents,
      effectiveStatus,
      issuedAt,
      dueAt,
      notesCipher,
      effectiveOfficeId,
      effectiveConsultationId,
      paymentMethod
    );

    const invoiceId = Number(inserted.lastInsertRowid);
    const insertLineItem = db.prepare(
      `INSERT INTO invoice_line_items (invoice_id, label, quantity, unit_amount_ht_cents, vat_rate, display_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insertPayment = db.prepare(
      `INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, currency, payment_method, bank_name_cipher, cheque_number, reference, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const item of lineItems) {
      insertLineItem.run(
        invoiceId,
        item.label,
        item.quantity,
        item.unitAmountHtCents,
        item.vatRate,
        item.displayOrder
      );
    }

    for (const payment of payments) {
      insertPayment.run(
        invoiceId,
        payment.paidAt,
        payment.amountCents,
        payment.currency,
        payment.paymentMethod,
        payment.bankName ? encryptSensitiveField(payment.bankName) : '',
        payment.chequeNumber,
        payment.reference,
        payment.notes,
        req.user.sub
      );
    }

    // Rétrocession habituelle du praticien, figée sur la facture : changer son taux ne touche pas le passé.
    // Consultation sans praticien (ou pas de consultation) : la facture est à la personne qui l'émet, si elle consulte.
    const consultationOwnerId = invoiceOwnerFinder()(invoiceId);
    const ownerUserId = consultationOwnerId
      ?? resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds: [effectiveOfficeId] }).ownerUserId;
    db.prepare(
      `INSERT INTO accounting_operation_meta (source_type, source_id, owner_user_id, retrocession_percent, retrocession_recipient, retrocession_user_id)
       SELECT 'invoice', ?, ?, retrocession_percent, retrocession_recipient, retrocession_user_id FROM users WHERE id = ?`
    ).run(invoiceId, consultationOwnerId === null ? ownerUserId : null, ownerUserId);

    return { invoiceId, invoiceNumber };
  });

  const { invoiceId, invoiceNumber } = createInvoice();

  writeAuditLog(req.user.sub, 'CREATE', 'invoices', String(invoiceId), {
    patientId,
    invoiceNumber,
    amountCents,
    lineItemCount: lineItems.length,
    paymentCount: payments.length
  });

  return res.status(201).json({ invoiceId, invoiceNumber, retrocession: invoiceRetrocession(invoiceId), issuer: invoiceIssuer(invoiceId) });
});

// Rétrocession d'une facture : l'exception au taux habituel, choisie depuis la consultation.
const invoiceRetrocessionSchema = z.object({
  percent: z.number().min(0).max(100),
  userId: z.number().int().positive().nullable()
}).refine((value) => value.percent === 0 || value.userId !== null, 'Choisissez le praticien à qui reverser.');

app.put('/api/billing/invoices/:id/retrocession', authMiddleware, requirePermission('invoice-consultation'), (req, res) => {
  const parsed = invoiceRetrocessionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Indiquez un taux entre 0 et 100 et le praticien à qui reverser.' });
  }
  const invoice = db.prepare('SELECT id, office_id, status FROM invoices WHERE id = ?').get(Number(req.params.id));
  if (!invoice) {
    return res.status(404).json({ message: 'Facture introuvable' });
  }
  const officeIds = getScopedBillingOfficeIds(req.userAccess, invoice.office_id);
  if (invoice.office_id == null || officeIds.length === 0) {
    return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
  }
  if (invoice.status === 'annulee') {
    return res.status(409).json({ message: 'Cette facture est annulée.' });
  }
  const ownerUserId = invoiceOwnerFinder()(invoice.id);
  const scope = resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds, requested: ownerUserId ?? 'all' });
  if (scope.denied) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }
  const { percent, userId } = parsed.data;
  const recipientUserId = percent === 0 ? null : userId;
  const retrocessionError = retrocessionRecipientError(ownerUserId, recipientUserId, officeIds);
  if (retrocessionError) {
    return res.status(400).json({ message: retrocessionError });
  }
  db.prepare(
    `INSERT INTO accounting_operation_meta (source_type, source_id, retrocession_percent, retrocession_user_id, retrocession_recipient)
     VALUES ('invoice', @id, @percent, @recipient, COALESCE((SELECT trim(first_name || ' ' || last_name) FROM users WHERE id = @recipient), ''))
     ON CONFLICT(source_type, source_id) DO UPDATE SET retrocession_percent = excluded.retrocession_percent,
       retrocession_user_id = excluded.retrocession_user_id, retrocession_recipient = excluded.retrocession_recipient,
       updated_at = CURRENT_TIMESTAMP`
  ).run({ id: invoice.id, percent, recipient: recipientUserId });
  writeAuditLog(req.user.sub, 'UPDATE', 'invoices', String(invoice.id), { retrocessionPercent: percent, retrocessionUserId: recipientUserId });
  return res.json({ retrocession: invoiceRetrocession(invoice.id) });
});

function invoiceRetrocession(invoiceId) {
  const row = db.prepare(
    `SELECT m.retrocession_percent, m.retrocession_recipient, m.retrocession_user_id, trim(u.first_name || ' ' || u.last_name) AS name, u.username
     FROM accounting_operation_meta m LEFT JOIN users u ON u.id = m.retrocession_user_id
     WHERE m.source_type = 'invoice' AND m.source_id = ?`
  ).get(invoiceId);
  return {
    percent: Number(row?.retrocession_percent ?? 0),
    userId: row?.retrocession_user_id ?? null,
    recipient: row?.name || row?.username || row?.retrocession_recipient || ''
  };
}

// Praticien imprimé sur la facture (identité, codes, signature) : celui de la consultation, pas la
// personne connectée. Sans compte (praticien parti, reprise de WebOsteo) : le seul nom écrit dans la
// consultation. null si on ne sait pas qui c'est.
function invoiceIssuer(/** @type {number} */ invoiceId) {
  const ownerUserId = invoiceOwnerFinder()(invoiceId);
  const issuer = db.prepare(
    `SELECT CASE WHEN TRIM(COALESCE(last_name, '') || COALESCE(first_name, '')) = '' THEN username ELSE last_name END AS lastName,
            first_name AS firstName, name_suffix_text AS nameSuffixText, siret,
            rpps_code AS rppsCode, ape_naf_code AS apeNafCode, adeli_code AS adeliCode, signature_text AS signatureText
     FROM users WHERE id = ?`
  ).get(ownerUserId);
  if (issuer) return issuer;
  const row = db.prepare('SELECT c.practitioner FROM invoices i JOIN consultations c ON c.id = i.consultation_id WHERE i.id = ?').get(invoiceId);
  const lastName = String(row?.practitioner ?? '').trim();
  return lastName
    ? { lastName, firstName: '', nameSuffixText: '', siret: '', rppsCode: '', apeNafCode: '', adeliCode: '', signatureText: '' }
    : null;
}

function invoiceHasDepositedPayment(/** @type {number} */ invoiceId) {
  return Boolean(db.prepare(
    `SELECT 1
     FROM accounting_deposit_items di
     INNER JOIN accounting_deposits d ON d.id = di.deposit_id
     WHERE d.is_deleted = 0
       AND ((di.source_type = 'invoice' AND di.source_id = ?)
         OR (di.source_type = 'payment' AND di.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id = ?)))
     LIMIT 1`
  ).get(invoiceId, invoiceId));
}

app.delete('/api/billing/invoices/:id', authMiddleware, requirePermission('cancel-invoice'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const row = db.prepare('SELECT id, office_id, invoice_number FROM invoices WHERE id = ?').get(id);
  if (!row) {
    return res.status(404).json({ message: 'Facture introuvable' });
  }

  const invoiceOfficeId = row.office_id != null ? Number(row.office_id) : null;
  if (invoiceOfficeId !== null) {
    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    if (!isAdmin) {
      const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
      if (!accessibleOfficeIds.includes(invoiceOfficeId)) {
        return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
      }
    }
  }

  if (!canActOnBillingOf(req, invoiceOfficeId, invoiceOwnerFinder()(id))) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }

  // L'annulation efface les règlements : la remise garderait son montant sans la ligne du chèque,
  // et le bordereau ne correspondrait plus à la banque.
  if (invoiceHasDepositedPayment(id)) {
    return res.status(409).json({ message: 'Un règlement de cette facture figure dans une remise en banque : retirez d\'abord ce règlement de la remise, puis annulez la facture.' });
  }

  // Annulation conservatrice : une facture émise ne se supprime pas (obligation
  // comptable, numérotation continue). On la conserve avec le statut annulee, on
  // retire ses paiements (l'argent réellement encaissé est reporté sur la facture
  // de remplacement), ce qui garde les totaux encaissés justes sans double compte.
  // Le journal garde les paiements retirés, écrit dans la même transaction : pas d'effacement sans trace.
  const cancelInvoice = db.transaction(() => {
    const payments = db.prepare(
      `SELECT paid_at AS paidAt, amount_cents AS amountCents, currency, payment_method AS paymentMethod,
              cheque_number AS chequeNumber, reference
       FROM invoice_payments WHERE invoice_id = ? ORDER BY datetime(paid_at), id`
    ).all(id);
    db.prepare("UPDATE invoices SET status = 'annulee' WHERE id = ?").run(id);
    db.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?').run(id);
    // « résumé » est lu tel quel par l'écran du journal, « payments » garde le détail.
    const summary = payments.map((payment) => [
      formatEuroCents(payment.amountCents),
      String(payment.paymentMethod ?? '').trim() || 'mode non précisé',
      payment.chequeNumber ? `n° ${payment.chequeNumber}` : '',
      `le ${formatDateFr(payment.paidAt)}`
    ].filter(Boolean).join(' ')).join(' ; ');
    writeAuditLog(req.user.sub, 'CANCEL', 'invoices', String(id), {
      résumé: `Facture ${row.invoice_number} annulée, ${summary ? `règlement retiré : ${summary}` : 'sans règlement'}`,
      payments
    });
  });
  cancelInvoice();

  return res.json({ ok: true });
});

const formatEuroCents = (/** @type {number} */ cents) => `${(Number(cents ?? 0) / 100).toFixed(2).replace('.', ',')} €`;

// L'application ne gère pas de trop-perçu (ni avoir, ni solde patient) : un total réglé supérieur au
// montant de la facture est une faute de frappe, qui gonflerait le livre des recettes.
function describeOverpayment(/** @type {{ amountCents: number }[]} */ payments, /** @type {number} */ invoiceAmountCents) {
  const paidCents = payments.reduce((sum, payment) => sum + Number(payment.amountCents ?? 0), 0);
  if (paidCents <= invoiceAmountCents) {
    return null;
  }
  return `Le total réglé (${formatEuroCents(paidCents)}) dépasse le montant de la facture (${formatEuroCents(invoiceAmountCents)}). Vérifiez les montants saisis.`;
}

const CANCELLED_INVOICE_PAYMENT_MESSAGE = 'Facture annulée : elle ne peut plus recevoir de règlement.';

app.put('/api/billing/invoices/:id/payments', authMiddleware, requirePermission('mark-payment'), (req, res) => {
  const invoiceId = Number(req.params.id);
  if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
    return res.status(400).json({ message: 'ID invalide' });
  }

  const invoice = db.prepare(
    `SELECT id, amount_cents, status, office_id
     FROM invoices
     WHERE id = ?`
  ).get(invoiceId);

  if (!invoice) {
    return res.status(404).json({ message: 'Facture introuvable' });
  }

  const invoiceOfficeId = invoice.office_id != null ? Number(invoice.office_id) : null;
  if (invoiceOfficeId !== null) {
    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    if (!isAdmin) {
      const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
      if (!accessibleOfficeIds.includes(invoiceOfficeId)) {
        return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
      }
    }
  }

  if (!canActOnBillingOf(req, invoiceOfficeId, invoiceOwnerFinder()(invoiceId))) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }

  if (invoice.status === 'annulee') {
    return res.status(409).json({ message: CANCELLED_INVOICE_PAYMENT_MESSAGE });
  }
  // Remplacer les règlements les recrée : un règlement déjà remis en banque perdrait sa remise et
  // pourrait être remis une seconde fois.
  if (invoiceHasDepositedPayment(invoiceId)) {
    return res.status(409).json({ message: 'Un règlement de cette facture figure dans une remise en banque : retirez-le d\'abord de la remise.' });
  }

  const payments = normalizeInvoicePayments(
    req.body?.payments,
    '',
    'EUR',
    0,
    new Date().toISOString()
  );
  if (payments.some((payment) => !isRealDate(payment.paidAt))) {
    return res.status(400).json({ message: INVALID_DATE_MESSAGE });
  }
  if (payments.some((payment) => inferPaymentMethodSystemKey(payment.paymentMethod) === 'cheque' && (!String(payment.bankName ?? '').trim() || !String(payment.chequeNumber ?? '').trim()))) {
    return res.status(400).json({ message: 'La banque et le numero de chèque sont obligatoires pour un paiement par chèque.' });
  }
  const overpayment = describeOverpayment(payments, Number(invoice.amount_cents ?? 0));
  if (overpayment) {
    return res.status(400).json({ message: overpayment });
  }

  const replacePayments = db.transaction(() => {
    db.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?').run(invoiceId);

    for (const payment of payments) {
      appendInvoicePayment(invoiceId, payment, req.user.sub);
    }
    refreshInvoicePaymentState(invoiceId);
  });

  replacePayments();

  const detail = getInvoiceDetail(invoiceId);
  writeAuditLog(req.user.sub, 'UPDATE', 'invoices', String(invoiceId), {
    paymentCount: payments.length,
    status: detail?.status ?? String(invoice.status ?? '')
  });

  return res.json({ invoice: detail });
});

app.post('/api/billing/invoice-payments/grouped', authMiddleware, requirePermission('mark-payment'), (req, res) => {
  const invoiceIds = Array.isArray(req.body?.invoiceIds)
    ? [...new Set(req.body.invoiceIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
    : [];

  const amountCents = Math.round(Number(req.body?.payment?.amountCents ?? 0));
  const paidAt = String(req.body?.payment?.paidAt ?? new Date().toISOString()).trim() || new Date().toISOString();
  const currency = String(req.body?.payment?.currency ?? 'EUR').trim() || 'EUR';
  const paymentMethod = String(req.body?.payment?.paymentMethod ?? '').trim();
  const bankName = String(req.body?.payment?.bankName ?? '').trim();
  const chequeNumber = String(req.body?.payment?.chequeNumber ?? '').trim();
  const reference = String(req.body?.payment?.reference ?? '').trim();
  const notes = String(req.body?.payment?.notes ?? '').trim();

  if (invoiceIds.length === 0) {
    return res.status(400).json({ message: 'Selectionnez au moins une facture.' });
  }
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return res.status(400).json({ message: 'Montant invalide.' });
  }
  if (!paymentMethod) {
    return res.status(400).json({ message: 'Moyen de paiement requis.' });
  }
  if (inferPaymentMethodSystemKey(paymentMethod) === 'cheque' && (!bankName || !chequeNumber)) {
    return res.status(400).json({ message: 'La banque et le numero de chèque sont obligatoires pour un paiement par chèque.' });
  }

  const placeholders = invoiceIds.map(() => '?').join(', ');
  const invoices = db.prepare(
    `SELECT id, invoice_number, amount_cents, office_id, issued_at, status
     FROM invoices
     WHERE id IN (${placeholders})
     ORDER BY datetime(issued_at) ASC, id ASC`
  ).all(...invoiceIds);

  if (invoices.length !== invoiceIds.length) {
    return res.status(404).json({ message: 'Une ou plusieurs factures sont introuvables.' });
  }
  const cancelledInvoice = invoices.find((invoice) => invoice.status === 'annulee');
  if (cancelledInvoice) {
    return res.status(409).json({ message: `${CANCELLED_INVOICE_PAYMENT_MESSAGE} (${String(cancelledInvoice.invoice_number ?? '').trim()})` });
  }

  const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
  if (!isAdmin) {
    const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
    for (const invoice of invoices) {
      const officeId = invoice.office_id != null ? Number(invoice.office_id) : null;
      if (officeId !== null && !accessibleOfficeIds.includes(officeId)) {
        return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
      }
    }
  }

  const ownerOfInvoice = invoiceOwnerFinder();
  if (invoices.some((invoice) => !canActOnBillingOf(req, invoice.office_id, ownerOfInvoice(invoice.id)))) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }

  const groupRef = `GP-${Date.now()}`;
  const allocateGroupedPayment = db.transaction(() => {
    let remainingCents = amountCents;
    const allocations = [];

    for (const invoice of invoices) {
      if (remainingCents <= 0) {
        break;
      }

      const alreadyPaidCents = Number(db.prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS paid
         FROM invoice_payments
         WHERE invoice_id = ?`
      ).get(invoice.id)?.paid ?? 0);

      const invoiceAmountCents = Number(invoice.amount_cents ?? 0);
      const remainingForInvoice = Math.max(0, invoiceAmountCents - alreadyPaidCents);
      const allocatedAmountCents = Math.min(remainingForInvoice, remainingCents);

      if (allocatedAmountCents <= 0) {
        continue;
      }

      appendInvoicePayment(invoice.id, {
        paidAt,
        amountCents: allocatedAmountCents,
        currency,
        paymentMethod,
        bankName,
        chequeNumber,
        reference,
        notes: [notes, `[encaissement groupe ${groupRef}]`].filter(Boolean).join(' | ')
      }, req.user.sub);
      refreshInvoicePaymentState(invoice.id);

      allocations.push({
        invoiceId: Number(invoice.id),
        invoiceNumber: String(invoice.invoice_number ?? '').trim(),
        allocatedAmountCents
      });

      remainingCents -= allocatedAmountCents;
    }

    return {
      allocations,
      remainingCents
    };
  });

  const result = allocateGroupedPayment();
  const allocatedAmountCents = result.allocations.reduce((sum, item) => sum + Number(item.allocatedAmountCents ?? 0), 0);

  writeAuditLog(req.user.sub, 'CREATE', 'grouped-invoice-payment', groupRef, {
    invoiceCount: invoices.length,
    totalAmountCents: amountCents,
    allocatedAmountCents,
    unallocatedAmountCents: Math.max(0, result.remainingCents)
  });

  return res.status(201).json({
    groupedPayment: {
      reference: groupRef,
      totalAmountCents: amountCents,
      allocatedAmountCents,
      unallocatedAmountCents: Math.max(0, result.remainingCents),
      allocations: result.allocations
    }
  });
});

app.post('/api/billing/expenses', authMiddleware, requirePermission('mark-payment'), (req, res) => {
  const occurredAt = String(req.body?.occurredAt ?? '').trim() || new Date().toISOString();
  if (!isRealDate(occurredAt)) {
    return res.status(400).json({ message: INVALID_DATE_MESSAGE });
  }
  const title = String(req.body?.title ?? '').trim();
  const amount = Number(req.body?.amount ?? 0);
  const currency = String(req.body?.currency ?? 'EUR').trim() || 'EUR';
  const officeId = Number(req.body?.officeId);
  const ownerUserId = Number(req.body?.ownerUserId);
  const paymentMethod = String(req.body?.paymentMethod ?? '').trim();
  const notes = String(req.body?.notes ?? '').trim();

  if (!title) {
    return res.status(400).json({ message: 'Titre requis' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }

  const officeIds = getScopedBillingOfficeIds(req.userAccess, officeId);
  if (!officeIds.length) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }
  const effectiveOfficeId = officeIds[0];

  const validatedOwnerUserId = Number.isInteger(ownerUserId) && ownerUserId > 0 ? ownerUserId : null;
  if (!canActOnBillingOf(req, effectiveOfficeId, validatedOwnerUserId ?? req.user.sub)) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }
  const inserted = db.prepare(
    `INSERT INTO accounting_expenses
      (occurred_at, office_id, owner_user_id, title, amount_cents, currency, payment_method, notes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    occurredAt,
    effectiveOfficeId,
    validatedOwnerUserId,
    title,
    Math.round(amount * 100),
    currency,
    paymentMethod,
    notes,
    req.user.sub
  );

  writeAuditLog(req.user.sub, 'CREATE', 'billing-expense', String(inserted.lastInsertRowid), {
    officeId: effectiveOfficeId,
    amount
  });

  return res.status(201).json({
    expenseId: Number(inserted.lastInsertRowid)
  });
});

// Lignes d'une remise en banque (un règlement chacune ; une facture entière pour les remises
// d'avant) : elles existent, sont du cabinet de la remise et de son type (chèque ou espèces), la personne
// peut agir pour leur praticien (ou elles sont déjà dans la remise modifiée), et elles ne figurent dans
// aucune autre remise active. À appeler dans la transaction qui enregistre la remise.
// Renvoie le montant total des lignes, ou l'erreur à répondre.
function checkDepositItems(/** @type {{ sourceType: string, sourceId: number }[]} */ items, /** @type {{ officeId: number, type: string, req: any, excludeDepositId?: number | null }} */ { officeId, type, req, excludeDepositId = null }) {
  if (new Set(items.map((item) => `${item.sourceType}:${item.sourceId}`)).size !== items.length) {
    return { status: 400, message: 'Opérations en double dans la remise' };
  }
  const paymentIds = items.filter((item) => item.sourceType === 'payment').map((item) => item.sourceId);
  const invoiceIds = items.filter((item) => item.sourceType === 'invoice').map((item) => item.sourceId);
  let amountCents = 0;
  const paymentInvoiceIds = [];
  const ownerOfInvoice = invoiceOwnerFinder();
  /** @type {Map<string, number | null>} */
  const owners = new Map();

  if (paymentIds.length > 0) {
    const rows = db.prepare(
      `SELECT ip.amount_cents, ip.id, ip.payment_method, i.id AS invoice_id, i.office_id, i.status
       FROM invoice_payments ip
       INNER JOIN invoices i ON i.id = ip.invoice_id
       WHERE ip.id IN (SELECT value FROM json_each(?))`
    ).all(JSON.stringify(paymentIds));
    if (rows.length !== paymentIds.length) {
      return { status: 400, message: 'Operations de remise invalides' };
    }
    if (rows.some((row) => Number(row.office_id) !== Number(officeId))) {
      return { status: 403, message: 'Cabinet inaccessible' };
    }
    if (rows.some((row) => row.status === 'annulee' || !billingPaymentMethodMatchesDepositType(row.payment_method, type))) {
      return { status: 400, message: type === 'especes' ? 'Une remise d\'espèces ne contient que des règlements en espèces.' : 'Une remise de chèques ne contient que des règlements par chèque.' };
    }
    for (const row of rows) {
      amountCents += Number(row.amount_cents ?? 0);
      paymentInvoiceIds.push(Number(row.invoice_id));
      owners.set(`payment:${Number(row.id)}`, ownerOfInvoice(row.invoice_id));
    }
  }

  if (invoiceIds.length > 0) {
    const rows = db.prepare('SELECT office_id, amount_cents FROM invoices WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(invoiceIds));
    if (rows.length !== invoiceIds.length) {
      return { status: 400, message: 'Operations de remise invalides' };
    }
    if (rows.some((row) => Number(row.office_id) !== Number(officeId))) {
      return { status: 403, message: 'Cabinet inaccessible' };
    }
    amountCents += rows.reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0);
  }

  for (const id of invoiceIds) owners.set(`invoice:${id}`, ownerOfInvoice(id));
  const already = depositItemIds(excludeDepositId);
  if ([...owners].some(([item, owner]) => !already.has(item) && !canActOnBillingOf(req, officeId, owner))) {
    return { status: 403, message: PEER_ACCOUNTING_MESSAGE };
  }

  // Un règlement déjà remis, seul ou avec sa facture entière (remise d'avant), ne se remet pas deux fois.
  const conflict = db.prepare(
    `SELECT 1
     FROM accounting_deposit_items di
     INNER JOIN accounting_deposits d ON d.id = di.deposit_id
     WHERE d.is_deleted = 0
       AND (? IS NULL OR di.deposit_id <> ?)
       AND (
         (di.source_type = 'payment' AND (
           di.source_id IN (SELECT value FROM json_each(?))
           OR di.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id IN (SELECT value FROM json_each(?)))
         ))
         OR (di.source_type = 'invoice' AND di.source_id IN (SELECT value FROM json_each(?)))
       )
     LIMIT 1`
  ).get(
    excludeDepositId, excludeDepositId,
    JSON.stringify(paymentIds),
    JSON.stringify(invoiceIds),
    JSON.stringify([...invoiceIds, ...paymentInvoiceIds])
  );
  if (conflict) {
    return { status: 409, message: 'Certains règlements figurent déjà dans une autre remise en banque.' };
  }
  const distinctOwners = [...new Set(owners.values())];
  return { amountCents, ownerUserId: distinctOwners.length === 1 ? distinctOwners[0] : null };
}

/** Lignes d'une remise, telles que l'écran les nomme (« payment:12 »). */
function depositItemIds(/** @type {number | null} */ depositId) {
  return new Set(db.prepare('SELECT source_type, source_id FROM accounting_deposit_items WHERE deposit_id = ?').all(depositId)
    .map((row) => `${row.source_type}:${Number(row.source_id)}`));
}

app.post('/api/billing/deposits', authMiddleware, requirePermission('mark-payment'), (req, res) => {
  const occurredAt = String(req.body?.occurredAt ?? '').trim() || new Date().toISOString();
  if (!isRealDate(occurredAt)) {
    return res.status(400).json({ message: INVALID_DATE_MESSAGE });
  }
  const type = String(req.body?.type ?? 'cheque').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
  const title = type === 'especes' ? 'Remise d\'especes' : 'Remise de cheques';
  const amountRaw = Number(req.body?.amount ?? NaN);
  const currency = String(req.body?.currency ?? 'EUR').trim() || 'EUR';
  const officeId = Number(req.body?.officeId);
  const ownerUserId = Number(req.body?.ownerUserId);
  const notes = '';
  const operationIds = Array.isArray(req.body?.operationIds) ? req.body.operationIds : [];

  const userProfile = db
    .prepare(
      `SELECT username, last_name, first_name, bank_name_cipher, iban_cipher
       FROM users
       WHERE id = ?`
    )
    .get(req.user.sub);

  const trigramSeed = [
    String(userProfile?.last_name ?? ''),
    String(userProfile?.first_name ?? ''),
    String(userProfile?.username ?? '')
  ]
    .join('')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]/g, '');

  let trigram = 'USR';
  if (trigramSeed.length >= 3) {
    trigram = trigramSeed.slice(0, 3);
  } else if (trigramSeed.length === 2) {
    trigram = `${trigramSeed}X`;
  } else if (trigramSeed.length === 1) {
    trigram = `${trigramSeed}XX`;
  }

  const occurredAtDate = new Date(occurredAt);
  const safeDate = Number.isNaN(occurredAtDate.getTime()) ? new Date() : occurredAtDate;
  const yyyy = String(safeDate.getFullYear());
  const mm = String(safeDate.getMonth() + 1).padStart(2, '0');
  const dd = String(safeDate.getDate()).padStart(2, '0');
  const depositCode = `${trigram}-${yyyy}${mm}${dd}`;
  const bankNameCipher = String(userProfile?.bank_name_cipher ?? '');
  const accountLabel = safeDecryptField(String(userProfile?.iban_cipher ?? '')).trim();

  const officeIds = getScopedBillingOfficeIds(req.userAccess, officeId);
  if (!officeIds.length) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }
  const effectiveOfficeId = officeIds[0];

  const parsedOperationIds = operationIds.map((value) => parseDepositItemId(value));
  if (parsedOperationIds.some((item) => !item)) {
    return res.status(400).json({ message: 'Operations de remise invalides' });
  }
  const requestedAmountCents = Number.isFinite(amountRaw) && amountRaw > 0 ? Math.round(amountRaw * 100) : 0;
  if (requestedAmountCents <= 0 && parsedOperationIds.length === 0) {
    return res.status(400).json({ message: 'Montant de remise invalide' });
  }

  const validatedOwnerUserId = Number.isInteger(ownerUserId) && ownerUserId > 0 ? ownerUserId : null;
  if (!canActOnBillingOf(req, effectiveOfficeId, validatedOwnerUserId ?? req.user.sub)) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }
  const tx = db.transaction(() => {
    // Contrôle et enregistrement dans la même transaction : deux onglets ne déposent pas deux fois le même chèque.
    const checked = checkDepositItems(parsedOperationIds, { officeId: effectiveOfficeId, type, req });
    if (checked.message) {
      return checked;
    }
    const computedAmountCents = requestedAmountCents > 0 ? requestedAmountCents : checked.amountCents;
    if (computedAmountCents <= 0) {
      return { status: 400, message: 'Montant de remise invalide' };
    }
    // Remise faite pour un seul praticien (par le secrétariat, le responsable) : elle est à lui.
    const depositOwnerUserId = validatedOwnerUserId ?? checked.ownerUserId;
    const inserted = db.prepare(
      `INSERT INTO accounting_deposits
        (occurred_at, office_id, owner_user_id, type, deposit_code, bank_name_cipher, account_label, title, amount_cents, currency, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      occurredAt,
      effectiveOfficeId,
      depositOwnerUserId,
      type,
      depositCode,
      bankNameCipher,
      accountLabel,
      title,
      computedAmountCents,
      currency,
      notes,
      req.user.sub
    );

    const depositId = Number(inserted.lastInsertRowid);
    const insertItem = db.prepare(
      `INSERT OR IGNORE INTO accounting_deposit_items (deposit_id, source_type, source_id)
       VALUES (?, ?, ?)`
    );
    for (const item of parsedOperationIds) {
      insertItem.run(depositId, item.sourceType, item.sourceId);
    }

    return { depositId, computedAmountCents };
  });

  const created = tx();
  if ('message' in created) {
    return res.status(created.status).json({ message: created.message });
  }
  const { depositId, computedAmountCents } = created;

  writeAuditLog(req.user.sub, 'CREATE', 'billing-deposit', String(depositId), {
    officeId: effectiveOfficeId,
    amountCents: computedAmountCents,
    itemCount: parsedOperationIds.length
  });

  return res.status(201).json({ depositId });
});

app.get('/api/billing/deposits', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const type = String(req.query.type ?? 'cheque').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
  const officeId = Number(req.query.officeId);
  const scopedOfficeIds = getScopedBillingOfficeIds(req.userAccess, officeId);

  if (!scopedOfficeIds.length) {
    return res.json({ deposits: [] });
  }
  const scope = billingOwnerOrRespond(req, res, scopedOfficeIds);
  if (!scope) {
    return;
  }

  const placeholders = scopedOfficeIds.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT d.id, d.type, d.deposit_code, d.occurred_at, d.bank_name_cipher, d.account_label, d.title,
            d.amount_cents, d.currency, d.office_id, d.notes, o.name AS office_name,
            d.source_document_cipher <> '' AS has_source_document,
            (
              SELECT COUNT(*)
              FROM accounting_deposit_items di
              WHERE di.deposit_id = d.id
            ) AS cheque_count
     FROM accounting_deposits d
     LEFT JOIN offices o ON o.id = d.office_id
     WHERE d.is_deleted = 0
       AND d.type = ?
       AND d.office_id IN (${placeholders})
       AND (? IS NULL OR COALESCE(d.owner_user_id, d.created_by) = ?)
     ORDER BY datetime(d.occurred_at) DESC, d.id DESC`
  ).all(type, ...scopedOfficeIds, scope.ownerUserId, scope.ownerUserId);

  const itemRows = db.prepare(
    `SELECT deposit_id, source_type, source_id
     FROM accounting_deposit_items
     WHERE deposit_id IN (${rows.map(() => '?').join(', ') || 'NULL'})`
  ).all(...rows.map((row) => Number(row.id)));

  const itemMap = new Map();
  for (const row of itemRows) {
    const key = Number(row.deposit_id);
    if (!itemMap.has(key)) {
      itemMap.set(key, []);
    }
    itemMap.get(key).push(`${row.source_type}:${Number(row.source_id)}`);
  }

  return res.json({
    deposits: rows.map((row) => ({
      id: Number(row.id),
      type: row.type === 'especes' ? 'especes' : 'cheque',
      code: String(row.deposit_code ?? '').trim(),
      occurredAt: String(row.occurred_at),
      bankName: safeDecryptField(String(row.bank_name_cipher ?? '')).trim(),
      accountLabel: String(row.account_label ?? '').trim(),
      chequeCount: Number(row.cheque_count ?? 0),
      amountCents: Number(row.amount_cents ?? 0),
      currency: String(row.currency ?? 'EUR'),
      officeId: row.office_id != null ? Number(row.office_id) : null,
      officeName: String(row.office_name ?? '').trim(),
      title: String(row.title ?? '').trim(),
      notes: String(row.notes ?? '').trim(),
      hasSourceDocument: Number(row.has_source_document) === 1,
      operationIds: itemMap.get(Number(row.id)) ?? []
    }))
  });
});

app.get('/api/billing/deposit-candidates', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const type = String(req.query.type ?? 'cheque').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
  const officeId = Number(req.query.officeId);
  const currentDepositIdRaw = Number(req.query.currentDepositId);
  const currentDepositId = Number.isInteger(currentDepositIdRaw) && currentDepositIdRaw > 0
    ? currentDepositIdRaw
    : null;
  const scopedOfficeIds = getScopedBillingOfficeIds(req.userAccess, officeId);

  if (!scopedOfficeIds.length) {
    return res.json({ candidates: [] });
  }
  const scope = billingOwnerOrRespond(req, res, scopedOfficeIds);
  if (!scope) {
    return;
  }

  if (currentDepositId != null) {
    const currentDeposit = db.prepare(
      `SELECT id, office_id, type, COALESCE(owner_user_id, created_by) AS owner_user_id
       FROM accounting_deposits
       WHERE id = ? AND is_deleted = 0`
    ).get(currentDepositId);

    if (!currentDeposit) {
      return res.status(404).json({ message: 'Remise introuvable' });
    }

    if (!scopedOfficeIds.includes(Number(currentDeposit.office_id))) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }

    if (!canActOnBillingOf(req, currentDeposit.office_id, currentDeposit.owner_user_id)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }

    const currentType = String(currentDeposit.type ?? '').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
    if (currentType !== type) {
      return res.status(400).json({ message: 'Type de remise incoherent' });
    }
  }

  const placeholders = scopedOfficeIds.map(() => '?').join(', ');
  // Une ligne par règlement (montant et mode de ce règlement), pas par facture : une facture réglée
  // 40 € par chèque et 20 € en espèces donne un chèque de 40 €. Un règlement déjà remis, seul ou
  // avec sa facture entière (remise d'avant), n'est plus proposé.
  const rows = db.prepare(
    `SELECT i.id, i.patient_id, i.consultation_id, i.invoice_number, i.issued_at, i.office_id,
            p.cipher_full_name,
            ip.id AS payment_id, ip.amount_cents, ip.payment_method, ip.paid_at, ip.bank_name_cipher, ip.cheque_number, ip.notes AS payment_notes
     FROM invoice_payments ip
     INNER JOIN invoices i ON i.id = ip.invoice_id
     INNER JOIN patients p ON p.id = i.patient_id
     WHERE i.office_id IN (${placeholders})
       AND i.status <> 'annulee'
       AND NOT EXISTS (
         SELECT 1
         FROM accounting_deposit_items di
         INNER JOIN accounting_deposits d ON d.id = di.deposit_id
         WHERE d.is_deleted = 0
           AND (? IS NULL OR di.deposit_id <> ?)
           AND ((di.source_type = 'payment' AND di.source_id = ip.id) OR (di.source_type = 'invoice' AND di.source_id = i.id))
       )
     ORDER BY datetime(ip.paid_at) DESC, ip.id DESC`
  ).all(...scopedOfficeIds, currentDepositId, currentDepositId);

  const extractGroupRef = (notes) => {
    const match = String(notes ?? '').match(/\[encaissement groupe\s+([^\]]+)\]/);
    return match ? match[1] : null;
  };

  // Les lignes déjà dans la remise modifiée restent proposées, même celles d'un autre praticien (remise d'avant).
  const ownerOfInvoice = invoiceOwnerFinder();
  const already = depositItemIds(currentDepositId);
  const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId
    || already.has(`payment:${Number(row.payment_id)}`) || already.has(`invoice:${Number(row.id)}`);
  const candidates = rows
    .filter((row) => billingPaymentMethodMatchesDepositType(row.payment_method, type) && isInScope(row))
    .map((row) => ({
      operationId: `payment:${Number(row.payment_id)}`,
      sourceId: Number(row.id),
      patientId: row.patient_id != null ? Number(row.patient_id) : null,
      consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
      occurredAt: String(row.issued_at),
      patientName: decryptSensitiveField(row.cipher_full_name),
      invoiceNumber: String(row.invoice_number ?? '').trim(),
      amountCents: Number(row.amount_cents ?? 0),
      currency: 'EUR',
      paymentMethod: String(row.payment_method ?? '').trim(),
      officeId: row.office_id != null ? Number(row.office_id) : null,
      groupRef: extractGroupRef(row.payment_notes),
      bankName: safeDecryptField(String(row.bank_name_cipher ?? '')).trim(),
      chequeNumber: String(row.cheque_number ?? '').trim(),
      paidAt: row.paid_at != null ? String(row.paid_at) : null
    }));

  return res.json({ candidates });
});

app.patch('/api/billing/deposits/:id', authMiddleware, requirePermission('mark-payment'), (req, res) => {
  const depositId = Number(req.params.id);
  if (!Number.isInteger(depositId) || depositId <= 0) {
    return res.status(400).json({ message: 'ID de remise invalide' });
  }

  const existing = db.prepare('SELECT id, office_id, type, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_deposits WHERE id = ? AND is_deleted = 0').get(depositId);
  if (!existing) {
    return res.status(404).json({ message: 'Remise introuvable' });
  }

  const officeIds = getScopedBillingOfficeIds(req.userAccess, Number(existing.office_id));
  if (!officeIds.length) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }
  if (!canActOnBillingOf(req, existing.office_id, existing.owner_user_id)) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }

  const occurredAt = String(req.body?.occurredAt ?? '').trim() || new Date().toISOString();
  if (!isRealDate(occurredAt)) {
    return res.status(400).json({ message: INVALID_DATE_MESSAGE });
  }
  const code = String(req.body?.code ?? '').trim();
  const bankName = String(req.body?.bankName ?? '').trim();
  const accountLabel = String(req.body?.accountLabel ?? '').trim();
  const title = String(req.body?.title ?? '').trim() || 'Remise';
  const notes = String(req.body?.notes ?? '').trim();
  const amount = Number(req.body?.amount ?? 0);
  const operationIds = Array.isArray(req.body?.operationIds) ? req.body.operationIds : null;
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }

  /** @type {any[] | null} */
  const parsedOperationIds = operationIds ? operationIds.map((value) => parseDepositItemId(value)) : null;
  if (parsedOperationIds?.some((item) => !item)) {
    return res.status(400).json({ message: 'Operations de remise invalides' });
  }

  const tx = db.transaction(() => {
    if (parsedOperationIds) {
      const checked = checkDepositItems(parsedOperationIds, { officeId: Number(existing.office_id), type: existing.type === 'especes' ? 'especes' : 'cheque', req, excludeDepositId: depositId });
      if (checked.message) {
        return checked;
      }
    }
    db.prepare(
      `UPDATE accounting_deposits
       SET occurred_at = ?, deposit_code = ?, bank_name_cipher = ?, account_label = ?, title = ?, notes = ?, amount_cents = ?
       WHERE id = ?`
    ).run(
      occurredAt,
      code,
      bankName ? encryptSensitiveField(bankName) : '',
      accountLabel,
      title,
      notes,
      Math.round(amount * 100),
      depositId
    );

    if (parsedOperationIds) {
      db.prepare('DELETE FROM accounting_deposit_items WHERE deposit_id = ?').run(depositId);
      const insertItem = db.prepare(
        `INSERT OR IGNORE INTO accounting_deposit_items (deposit_id, source_type, source_id)
         VALUES (?, ?, ?)`
      );
      for (const item of parsedOperationIds) {
        insertItem.run(depositId, item.sourceType, item.sourceId);
      }
    }
    return null;
  });

  const refused = tx();
  if (refused) {
    return res.status(refused.status).json({ message: refused.message });
  }

  return res.status(204).send();
});

app.delete('/api/billing/deposits/:id', authMiddleware, requirePermission('mark-payment'), (req, res) => {
  const depositId = Number(req.params.id);
  if (!Number.isInteger(depositId) || depositId <= 0) {
    return res.status(400).json({ message: 'ID de remise invalide' });
  }

  const existing = db.prepare('SELECT id, office_id, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_deposits WHERE id = ? AND is_deleted = 0').get(depositId);
  if (!existing) {
    return res.status(404).json({ message: 'Remise introuvable' });
  }

  const officeIds = getScopedBillingOfficeIds(req.userAccess, Number(existing.office_id));
  if (!officeIds.length) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }
  if (!canActOnBillingOf(req, existing.office_id, existing.owner_user_id)) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }

  db.prepare('UPDATE accounting_deposits SET is_deleted = 1 WHERE id = ?').run(depositId);
  return res.status(204).send();
});

app.get('/api/billing/deposits/:id/source-document', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const row = db.prepare(
    'SELECT office_id, deposit_code, source_document_cipher, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_deposits WHERE id = ? AND is_deleted = 0'
  ).get(Number(req.params.id) || 0);
  if (!row || !row.source_document_cipher) {
    return res.status(404).json({ message: 'Bordereau d\'origine introuvable' });
  }
  if (!getScopedBillingOfficeIds(req.userAccess, Number(row.office_id)).length) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }
  if (!canActOnBillingOf(req, row.office_id, row.owner_user_id)) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="bordereau-origine-${String(row.deposit_code || req.params.id).replace(/[^\w.-]/g, '_')}.pdf"`);
  return res.send(Buffer.from(safeDecryptField(row.source_document_cipher), 'base64'));
});

app.get('/api/billing/deposits/:id/detail', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const depositId = Number(req.params.id);
  if (!Number.isInteger(depositId) || depositId <= 0) {
    return res.status(400).json({ message: 'ID de remise invalide' });
  }

  const row = db.prepare(
    `SELECT d.id, d.type, d.deposit_code, d.occurred_at, d.bank_name_cipher, d.account_label, d.title,
            d.amount_cents, d.currency, d.office_id, d.notes, COALESCE(d.owner_user_id, d.created_by) AS owner_user_id,
            o.name AS office_name, o.address_line1, o.address_line2, o.postal_code, o.city, o.country, o.phone_landline, o.email
     FROM accounting_deposits d
     LEFT JOIN offices o ON o.id = d.office_id
     WHERE d.id = ? AND d.is_deleted = 0`
  ).get(depositId);

  if (!row) {
    return res.status(404).json({ message: 'Remise introuvable' });
  }

  const officeIds = getScopedBillingOfficeIds(req.userAccess, Number(row.office_id));
  if (!officeIds.length) {
    return res.status(403).json({ message: 'Cabinet inaccessible' });
  }

  if (!canActOnBillingOf(req, row.office_id, row.owner_user_id)) {
    return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
  }

  // Une ligne par règlement remis, à son montant. Remise d'avant (facture entière) : une ligne par
  // facture, au montant de la facture, avec son premier règlement pour la banque et le numéro.
  const items = db.prepare(
    `SELECT di.source_type, di.source_id, i.invoice_number, i.issued_at, p.cipher_full_name,
            ip.amount_cents, ip.bank_name_cipher, ip.cheque_number, ip.notes AS payment_notes, ip.paid_at
     FROM accounting_deposit_items di
     INNER JOIN invoice_payments ip ON ip.id = di.source_id
     INNER JOIN invoices i ON i.id = ip.invoice_id
     INNER JOIN patients p ON p.id = i.patient_id
     WHERE di.deposit_id = ? AND di.source_type = 'payment'
     UNION ALL
     SELECT di.source_type, di.source_id, i.invoice_number, i.issued_at, p.cipher_full_name,
            i.amount_cents, ip.bank_name_cipher, ip.cheque_number, ip.notes AS payment_notes, ip.paid_at
     FROM accounting_deposit_items di
     INNER JOIN invoices i ON i.id = di.source_id
     INNER JOIN patients p ON p.id = i.patient_id
     LEFT JOIN invoice_payments ip ON ip.id = (SELECT MIN(id) FROM invoice_payments WHERE invoice_id = i.id)
     WHERE di.deposit_id = ? AND di.source_type = 'invoice'
     ORDER BY 4 DESC, 2 DESC`
  ).all(depositId, depositId);

  const extractGroupRef = (notes) => {
    const match = String(notes ?? '').match(/\[encaissement groupe\s+([^\]]+)\]/);
    return match ? match[1] : null;
  };

  return res.json({
    detail: {
      deposit: {
        id: Number(row.id),
        type: row.type === 'especes' ? 'especes' : 'cheque',
        code: String(row.deposit_code ?? '').trim(),
        occurredAt: String(row.occurred_at),
        bankName: safeDecryptField(String(row.bank_name_cipher ?? '')).trim(),
        accountLabel: String(row.account_label ?? '').trim(),
        chequeCount: items.length,
        amountCents: Number(row.amount_cents ?? 0),
        currency: String(row.currency ?? 'EUR'),
        officeId: row.office_id != null ? Number(row.office_id) : null,
        officeName: String(row.office_name ?? '').trim(),
        title: String(row.title ?? '').trim(),
        notes: String(row.notes ?? '').trim(),
        operationIds: items.map((item) => `${item.source_type}:${Number(item.source_id)}`)
      },
      office: {
        id: row.office_id != null ? Number(row.office_id) : null,
        name: String(row.office_name ?? '').trim(),
        address1: String(row.address_line1 ?? '').trim(),
        address2: String(row.address_line2 ?? '').trim(),
        postalCode: String(row.postal_code ?? '').trim(),
        city: String(row.city ?? '').trim(),
        phone: String(row.phone_landline ?? '').trim(),
        email: String(row.email ?? '').trim()
      },
      items: items.map((item) => ({
        operationId: `${item.source_type}:${Number(item.source_id)}`,
        occurredAt: String(item.issued_at),
        patientName: decryptSensitiveField(item.cipher_full_name),
        invoiceNumber: String(item.invoice_number ?? '').trim(),
        amountCents: Number(item.amount_cents ?? 0),
        currency: 'EUR',
        groupRef: extractGroupRef(item.payment_notes),
        bankName: safeDecryptField(String(item.bank_name_cipher ?? '')).trim(),
        chequeNumber: String(item.cheque_number ?? '').trim(),
        paidAt: item.paid_at != null ? String(item.paid_at) : null
      }))
    }
  });
});

// Pointage : le praticien coche les opérations retrouvées sur son relevé de compte. Aucun montant ne change.
app.put('/api/billing/operations/:id/pointage', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const operation = parseBillingOperationId(req.params.id);
  if (!operation || typeof req.body?.pointed !== 'boolean') {
    return res.status(400).json({ message: 'Opération invalide' });
  }
  const table = { invoice: 'invoices', expense: 'accounting_expenses', deposit: 'accounting_deposits' }[operation.sourceType];
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(operation.sourceId);
  const officeIds = getScopedBillingOfficeIds(req.userAccess, row?.office_id);
  if (!row || row.office_id == null || officeIds.length === 0) {
    return res.status(404).json({ message: 'Opération introuvable' });
  }
  const ownerUserId = operation.sourceType === 'invoice' ? invoiceOwnerFinder()(row.id) : row.owner_user_id ?? row.created_by;
  if (resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds, requested: ownerUserId ?? 'all' }).denied) {
    return res.status(404).json({ message: 'Opération introuvable' });
  }
  db.prepare(
    `INSERT INTO accounting_operation_meta (source_type, source_id, pointed_at) VALUES (@type, @id, @at)
     ON CONFLICT(source_type, source_id) DO UPDATE SET pointed_at = excluded.pointed_at`
  ).run({ type: operation.sourceType, id: operation.sourceId, at: req.body.pointed ? new Date().toISOString() : null });
  writeAuditLog(req.user.sub, 'UPDATE', 'billing-operations', String(req.params.id), { pointed: req.body.pointed });
  return res.status(204).end();
});

app.patch('/api/billing/operations/bulk', authMiddleware, requirePermission('mark-payment'), (req, res) => {
  const operationIds = Array.isArray(req.body?.operationIds) ? req.body.operationIds : [];
  const parsed = operationIds
    .map((value) => parseBillingOperationId(value))
    .filter(Boolean);

  if (parsed.length === 0) {
    return res.status(400).json({ message: 'Aucune operation selectionnee' });
  }

  const ownerUserId = req.body?.ownerUserId == null ? undefined : Number(req.body.ownerUserId);
  const retrocessionPercent = req.body?.retrocessionPercent == null ? undefined : Number(req.body.retrocessionPercent);
  const retrocessionRecipient = req.body?.retrocessionRecipient == null ? undefined : String(req.body.retrocessionRecipient ?? '').trim();
  const shouldDelete = req.body?.delete === true;
  if (ownerUserId !== undefined && !(Number.isInteger(ownerUserId) && ownerUserId > 0)) {
    return res.status(400).json({ message: 'Praticien invalide' });
  }
  if (retrocessionPercent !== undefined && !(retrocessionPercent >= 0 && retrocessionPercent <= 100)) {
    return res.status(400).json({ message: 'Indiquez un taux de rétrocession entre 0 et 100.' });
  }
  // Une facture émise ne se supprime pas (obligation comptable) : la voie légale est l'annulation.
  if (shouldDelete && parsed.some((item) => item.sourceType === 'invoice')) {
    return res.status(400).json({ message: 'Une facture émise ne peut pas être supprimée : annulez-la depuis la fiche du patient. Décochez les factures pour supprimer les autres opérations.' });
  }

  // Les réglages d'une facture vivent dans accounting_operation_meta : la ligne est créée au besoin.
  const ensureInvoiceMeta = db.prepare(
    `INSERT OR IGNORE INTO accounting_operation_meta (source_type, source_id) VALUES ('invoice', ?)`
  );

  const tx = db.transaction(() => {
    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    const accessibleOfficeIds = isAdmin ? null : getAccessibleBillingOfficeIds(req.userAccess);
    const ownerOfInvoice = invoiceOwnerFinder();
    const newOwnerOfficeIds = ownerUserId === undefined ? [] : getUserOfficeIds(ownerUserId);

    for (const item of parsed) {
      let row = null;
      if (item.sourceType === 'invoice') {
        row = db.prepare('SELECT office_id FROM invoices WHERE id = ?').get(item.sourceId);
      } else if (item.sourceType === 'expense') {
        row = db.prepare('SELECT office_id, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_expenses WHERE id = ?').get(item.sourceId);
      } else {
        row = db.prepare('SELECT office_id, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_deposits WHERE id = ?').get(item.sourceId);
      }

      if (!row) {
        throw new Error('Operation introuvable');
      }

      const officeId = row.office_id != null ? Number(row.office_id) : null;
      if (!isAdmin && (officeId == null || !accessibleOfficeIds.includes(officeId))) {
        throw new Error('Cabinet inaccessible');
      }

      // Même règle que le reste de la comptabilité : seul le responsable du cabinet agit pour un autre
      // praticien, que l'opération soit à lui ou qu'on la lui attribue.
      const currentOwner = item.sourceType === 'invoice' ? ownerOfInvoice(item.sourceId) : row.owner_user_id;
      for (const requested of [currentOwner ?? 'all', ...(ownerUserId === undefined ? [] : [ownerUserId])]) {
        if (resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds: officeId == null ? [] : [officeId], requested }).denied) {
          throw new Error('Praticien reserve');
        }
      }
      if (ownerUserId !== undefined && !newOwnerOfficeIds.includes(officeId)) {
        throw new Error('Praticien hors cabinet');
      }

      // Seuls les champs envoyés changent : changer le propriétaire ne remet pas la rétrocession à zéro.
      const updates = [];
      const params = [];

      if (Number.isInteger(ownerUserId) && ownerUserId > 0) {
        updates.push('owner_user_id = ?');
        params.push(ownerUserId);
      }
      if (Number.isFinite(retrocessionPercent)) {
        updates.push('retrocession_percent = ?');
        params.push(retrocessionPercent);
      }
      if (typeof retrocessionRecipient === 'string') {
        updates.push('retrocession_recipient = ?');
        params.push(retrocessionRecipient);
        if (item.sourceType === 'invoice') {
          updates.push('retrocession_user_id = NULL');
        }
      }
      if (shouldDelete) {
        updates.push('is_deleted = 1');
      }

      if (updates.length === 0) {
        continue;
      }

      if (item.sourceType === 'invoice') {
        ensureInvoiceMeta.run(item.sourceId);
        updates.push('updated_at = CURRENT_TIMESTAMP');
        params.push(item.sourceId);
        db.prepare(`UPDATE accounting_operation_meta SET ${updates.join(', ')} WHERE source_type = 'invoice' AND source_id = ?`).run(...params);
        continue;
      }
      const tableName = item.sourceType === 'expense' ? 'accounting_expenses' : 'accounting_deposits';
      params.push(item.sourceId);
      db.prepare(`UPDATE ${tableName} SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }
  });

  try {
    tx();
  } catch (error) {
    const message = String(error?.message ?? '');
    if (message === 'Operation introuvable') {
      return res.status(404).json({ message: 'Operation introuvable' });
    }
    if (message === 'Cabinet inaccessible') {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    if (message === 'Praticien reserve') {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
    if (message === 'Praticien hors cabinet') {
      return res.status(400).json({ message: 'Choisissez un praticien du même cabinet que l\'opération.' });
    }
    throw error;
  }

  writeAuditLog(req.user.sub, 'UPDATE', 'billing-operations', null, {
    count: parsed.length,
    delete: shouldDelete
  });

  return res.status(204).send();
});

app.get('/api/billing/export', authMiddleware, requirePermission('export-billing'), (req, res) => {
  const format = String(req.query.format ?? 'json').trim().toLowerCase();
  if (!['json', 'excel'].includes(format)) {
    return res.status(400).json({ message: 'Format invalide' });
  }

  const mode = String(req.query.mode ?? 'standard').trim().toLowerCase();
  if (!['standard', 'analytical'].includes(mode)) {
    return res.status(400).json({ message: 'Mode d\'export invalide' });
  }

  const range = buildBillingDateRange(req.query.from, req.query.to);
  const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  const filterOfficeIds = billingOfficeScopeOrRespond(req, res);
  if (!filterOfficeIds) {
    return;
  }
  const scope = billingOwnerOrRespond(req, res, filterOfficeIds);
  if (!scope) {
    return;
  }

  const payload = getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: range.fromIso,
    toIso: range.toIso,
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  });

  const datePart = localDateKey(new Date());
  if (format === 'json') {
    const fileName = `comptabilite-${mode}-${datePart}.json`;
    const officeNameById = new Map((payload.offices ?? []).map((office) => [Number(office.id), String(office.name ?? '').trim()]));
    const ownerNameById = new Map((payload.users ?? []).map((user) => [Number(user.id), String(user.displayName ?? '').trim()]));
    const operations = mode === 'analytical'
      ? payload.operations.map((row) => ({
        ...row,
        officeName: row.officeId != null ? String(officeNameById.get(Number(row.officeId)) ?? '') : '',
        ownerDisplayName: row.ownerUserId != null ? String(ownerNameById.get(Number(row.ownerUserId)) ?? '') : ''
      }))
      : payload.operations;

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(JSON.stringify({
      meta: {
        exportedAt: new Date().toISOString(),
        from: range.fromIso,
        to: range.toIso,
        count: payload.operations.length,
        mode
      },
      stats: payload.stats,
      operations
    }, null, 2));
  }

  const fileName = `comptabilite-${mode}-${datePart}.csv`;
  const officeNameById = new Map((payload.offices ?? []).map((office) => [Number(office.id), String(office.name ?? '').trim()]));
  const ownerNameById = new Map((payload.users ?? []).map((user) => [Number(user.id), String(user.displayName ?? '').trim()]));

  const header = mode === 'analytical'
    ? ['Date', 'Titre', 'Debit', 'Credit', 'Devise', 'Retrocession', 'Montant retrocession', 'Facture', 'Type', 'SourceId', 'Cabinet', 'CabinetId', 'Praticien', 'PraticienId', 'Remise en banque']
    : ['Date', 'Titre', 'Debit', 'Credit', 'Devise', 'Retrocession', 'Montant retrocession', 'Facture', 'Type', 'Remise en banque'];

  const rows = payload.operations.map((row) => [
    row.occurredAt,
    row.title,
    (row.debitCents / 100).toFixed(2),
    (row.creditCents / 100).toFixed(2),
    row.currency,
    `${Number(row.retrocessionPercent ?? 0).toFixed(2)}% ${String(row.retrocessionRecipient ?? '').trim()}`.trim(),
    (row.retrocessionCents / 100).toFixed(2),
    row.invoiceNumber,
    row.sourceType,
    ...(mode === 'analytical'
      ? [
        String(row.sourceId),
        row.officeId != null ? String(officeNameById.get(Number(row.officeId)) ?? '') : '',
        row.officeId != null ? String(row.officeId) : '',
        row.ownerUserId != null ? String(ownerNameById.get(Number(row.ownerUserId)) ?? '') : '',
        row.ownerUserId != null ? String(row.ownerUserId) : ''
      ]
      : []),
    // Mouvement de banque, hors recettes : l'argent est déjà compté avec les factures.
    row.bankDepositCents ? (row.bankDepositCents / 100).toFixed(2) : ''
  ]);
  const csv = [header, ...rows]
    .map((line) => line.map((value) => serializeCsvCell(value, ';')).join(';'))
    .join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.status(200).send(`\ufeff${csv}`);
});

// Livre des recettes (micro-BNC) : journal chronologique des recettes encaiss\u00e9es
// (tr\u00e9sorerie), pour une p\u00e9riode et les cabinets accessibles. format=json (d\u00e9faut,
// pour l'affichage) ou csv (livre t\u00e9l\u00e9chargeable, avec ligne de total).
app.get('/api/billing/recettes', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const format = String(req.query.format ?? 'json').trim().toLowerCase();
  if (!['json', 'csv'].includes(format)) {
    return res.status(400).json({ message: 'Format invalide' });
  }
  if (format === 'csv') {
    // L'export ne couvre que les cabinets où la personne a aussi le droit d'exporter.
    req.userAccess = restrictAccessToPermissions(req.userAccess, ['export-billing']);
    if (!hasPermission(req.userAccess?.rights, 'export-billing') && !isApplicationSuperAdmin(req.userAccess)) {
      return res.status(403).json({ message: 'Droit d\'export insuffisant' });
    }
  }

  const range = buildBillingDateRange(req.query.from, req.query.to);
  const scopedOfficeIds = billingOfficeScopeOrRespond(req, res);
  if (!scopedOfficeIds) {
    return;
  }
  const scope = billingOwnerOrRespond(req, res, scopedOfficeIds);
  if (!scope) {
    return;
  }

  const journal = getRecettesJournal({
    fromIso: range.fromIso,
    toIso: range.toIso,
    scopedOfficeIds,
    ownerUserId: scope.ownerUserId
  });

  if (format === 'json') {
    return res.status(200).json({
      meta: { from: range.fromIso, to: range.toIso, count: journal.count },
      totalCents: journal.totalCents,
      entries: journal.entries
    });
  }

  const datePart = localDateKey(new Date());
  const fileName = `livre-recettes-${datePart}.csv`;
  const header = ['Date encaissement', 'Client', 'Numero facture', 'Mode de reglement', 'Montant', 'Devise'];
  const rows = journal.entries.map((entry) => [
    localDateKey(String(entry.paidAt ?? '')),
    entry.patientName,
    entry.invoiceNumber,
    entry.paymentMethod,
    (Number(entry.amountCents ?? 0) / 100).toFixed(2),
    entry.currency
  ]);
  const totalRow = ['', '', '', 'TOTAL', (journal.totalCents / 100).toFixed(2), 'EUR'];
  const csv = [header, ...rows, totalRow]
    .map((line) => line.map((value) => serializeCsvCell(value, ';')).join(';'))
    .join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.status(200).send(`\ufeff${csv}`);
});

app.get('/api/billing/monthly-revenue', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
  const ranges = buildMonthToDateRanges(new Date());
  const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
  const filterOfficeIds = billingOfficeScopeOrRespond(req, res);
  if (!filterOfficeIds) {
    return;
  }

  const scope = billingOwnerOrRespond(req, res, filterOfficeIds);
  if (!scope) {
    return;
  }

  // Ce qui revient au praticien : ses consultations, moins ce qu'il reverse, plus ce qu'il reçoit.
  const statsOf = (/** @type {{ fromIso: string, toIso: string }} */ range) => getBillingOperationsData({
    userId: req.user.sub,
    access: req.userAccess,
    fromIso: range.fromIso,
    toIso: range.toIso,
    availableOfficeIds,
    filterOfficeIds,
    ownerUserId: scope.ownerUserId
  }).stats;
  const revenueCents = (range) => {
    const stats = statsOf(range);
    return stats.creditCents - stats.retrocessionGivenCents + stats.retrocessionReceivedCents;
  };

  return res.json({
    amountCents: revenueCents(ranges.current),
    // Encaissé du 1er au même jour du mois précédent, pour une comparaison à date.
    previousToDateCents: revenueCents(ranges.previousToDate),
    previousToDateDay: ranges.previousToDate.day,
    previousToDateMonth: ranges.previousToDate.month,
    currency: 'EUR'
  });
});

await ensureSeedData();

// ── Frontend statique (déploiement mono-service) ─────────────────────────────
// Si le build Angular est présent, l'API le sert directement : plus besoin d'un
// serveur web séparé (nginx) ni de `ng serve`. En dev (build absent), ce bloc est
// inactif et le frontend reste servi par `ng serve` comme avant.
const staticDir = process.env.OSTEOSOFT_STATIC_DIR
  || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'OsteoSoft', 'browser');
if (fs.existsSync(path.join(staticDir, 'index.html'))) {
  app.use(express.static(staticDir));
  // Fallback SPA : toute route GET hors /api renvoie index.html (routing Angular).
  // NB: on utilise app.use (et non app.get('*')) car Express 5 rejette le motif '*'.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api')) return next();
    return res.sendFile(path.join(staticDir, 'index.html'));
  });
  // eslint-disable-next-line no-console
  console.log(`Serving frontend from ${staticDir}`);
}

app.use((err, req, res, _next) => {
  if (err instanceof OwnPasswordLockedError) {
    writeAuthSecurityLog(req, 'own_password_locked', { reason: 'account_locked', statusCode: 429, userId: req.user?.sub ?? null });
    return res.status(429).json({ message: err.message, code: 'ACCOUNT_LOCKED' });
  }

  if (err?.type === 'entity.too.large') {
    // Le reste du corps n'est pas reçu : la connexion est fermée avec la réponse.
    res.setHeader('Connection', 'close');
    if (req.path === '/api/data-management/webosteo-import') {
      return res.status(413).json({
        message: `Les fichiers WebOsteo sont trop volumineux pour un seul envoi (limite : environ ${Math.floor((limitToBytes(largeRequestBodyLimit) * 3) / 4 / 1024 / 1024)} Mo en tout). `
          + 'Importez d\'abord la sauvegarde seule, puis la base déchiffrée seule en choisissant « Compléter ».'
      });
    }
    return res.status(413).json({
      message: `Payload trop volumineux. Reduisez la taille des pieces jointes (limite API: ${req.bodyLimit ?? requestBodyLimit}).`
    });
  }

  if (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    return res.status(500).json({ message: 'Erreur interne du serveur.' });
  }

  return res.status(500).json({ message: 'Erreur interne du serveur.' });
});

// Chargé par un script d'exploitation (server/scripts/provision-office.mjs) : base et
// fonctions prêtes, mais ni écoute du port ni tâches planifiées.
if (process.env.OSTEOSOFT_SCRIPT_MODE !== '1') {
  // Express 5 passe l'échec d'écoute au rappel : sans ce contrôle, un port déjà pris laissait le
  // processus tourner en annonçant « ready » alors que personne ne lui répondait.
  app.listen(port, (/** @type {any} */ error) => {
    if (error) {
      console.error(error.code === 'EADDRINUSE'
        ? `Démarrage impossible : le port ${port} est déjà utilisé par un autre programme (un autre OsteoSoft est-il lancé ?). `
          + 'Arrêtez-le, ou choisissez un autre port (API_PORT).'
        : `Démarrage impossible : écoute du port ${port} refusée (${error.code ?? error.message}).`);
      process.exit(1);
    }
    if (deployment !== 'hosted') {
      if (getSetupStatusSnapshot().requiresSetup) announceSetupCode({ always: true });
      else setupCode.clear();
    }
    // eslint-disable-next-line no-console
    console.log(`Secure SQLite API ready on http://localhost:${port} (fuseau des dates : ${OFFICE_TIME_ZONE})`);
  });

  // Les dossiers patients ne sont PLUS anonymises automatiquement : l'anonymisation
  // (irreversible) n'a lieu qu'apres confirmation humaine explicite, via l'apercu
  // et l'action confirmee de la section RGPD (voir /api/data-management/retention-*).
  // Les purges non destructives de PII (brouillons orphelins, journal d'audit
  // au-dela de la retention) restent automatiques.
  processExpiredDrafts();
  processExpiredAuditLogs();
  sessions.purgeExpired();
  passwordTokens.purge();
  // Sessions expirées et vieux liens de mot de passe retirés toutes les heures.
  setInterval(() => {
    sessions.purgeExpired();
    passwordTokens.purge();
  }, 60 * 60 * 1000).unref();

  const retentionCheckIntervalMs = 24 * 60 * 60 * 1000;
  const draftPurgeInterval = setInterval(processExpiredDrafts, retentionCheckIntervalMs);
  const auditLogPurgeInterval = setInterval(processExpiredAuditLogs, retentionCheckIntervalMs);
}
