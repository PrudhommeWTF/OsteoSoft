# Modules `server/lib/`

Chaque module a ete extrait de `server/index.mjs` sans changement de comportement,
avec des tests. Les routes HTTP sont dans `index.mjs`, ou dans `server/lib/routes/`
pour les domaines deja decoupes.

## Routes par domaine (`server/lib/routes/`)

| Fichier | Routes |
| --- | --- |
| `patients.mjs` | Fiches, documents, consultations d'un patient, export et droits RGPD. |
| `appointments.mjs` | Rendez-vous, series, absences, presence, mise a jour depuis Doctolib. |
| `billing.mjs` | Factures, reglements, depenses, remises en banque, pointage, exports. |
| `dashboard.mjs` | Accueil. |
| `directory.mjs` | Repertoire et recherche de personnes. |
| `drafts.mjs` | Brouillons (fiche, cabinet, consultation). |
| `integrations.mjs` | Microsoft 365, SMTP, agenda du telephone, jetons Doctolib. |
| `statistics.mjs` | Statistiques. |

Chaque fichier exporte une fonction `register…Routes(app, deps)`, appelee par `index.mjs`
a l'endroit ou se trouvaient ses routes. Une aide utilisee par un seul domaine vit dans son
fichier ; une aide partagee reste dans `index.mjs` et passe par `deps`. Une valeur de `deps`
est lue une fois, a l'appel : ne pas y mettre une variable reaffectee ensuite (`dataKey`).
Restent dans `index.mjs` : installation, comptes et connexion, cabinets et reglages,
imports, sauvegardes, schema et migrations.

## Modules metier

| Module | Role | Forme |
| --- | --- | --- |
| `crypto.mjs` | Chiffrement de champs au repos (AES-256-GCM) : `encryptSensitiveField`, `decryptSensitiveField`, `safeDecryptField`, `restoreCipherField`. | Fabrique `createFieldCrypto(getKey)` |
| `migrations.mjs` | Migrations de schema versionnees : `markBaselineIfEmpty`, `runMigrations`, `getAppliedVersions`. | Fonctions pures |
| `audit.mjs` | Journal d'audit inviolable (chaine HMAC) : `mapAuditLogRow`, et `writeAuditLog` / `writeAuthSecurityLog` / `verifyAuditLogChain`. | Pur + fabrique `createAuditLog(db, getKey)` |
| `access.mjs` | Modele de permissions et cloisonnement : catalogue des droits, grilles, `hasPermission`, `getAccessibleBillingOfficeIds`, et contexte d'acces, middlewares d'autorisation, `canUserAccessPatient`. | Pur + fabrique `createAccessControl(db, deps)` |
| `config.mjs` | Configuration serveur depuis l'environnement : `loadServerConfig`, `assertConfigUsable`, constantes de session. | Fonctions pures |
| `backup.mjs` | Sauvegarde/restauration : constantes de format, empreinte stable, filtrage par cabinet, chiffrement d'archive ; construction du snapshot et restauration. | Pur + fabrique `createBackupService(db, deps)` |
| `webosteo-import.mjs` | Import d'une base WebOsteo (.bck / .data / .sqlite dechiffree) vers le schema OsteoSoft. | Pur + fabrique `createWebOsteoImport(db, deps)` |
| `webosteo-listing.mjs` | Lecture de l'export « liste patients » WebOsteo (.xlsx) et rapprochement avec les patients de la base (identite chiffree dans la sauvegarde, en clair dans l'export). | Pur + `parseListingWorkbook` (exceljs a la demande) |
| `webosteo-clear-database.mjs` | Export « base dechiffree » de WebOsteo 3.9.0 (.sqlite) : ouverture en memoire, detection clair/chiffre, identite lue par numero de patient. | `better-sqlite3` en memoire |
| `billing.mjs` | Coeur facturation : identifiants d'operation, normalisation lignes/paiements, statut, numerotation des factures, detail/paiements. | Pur + fabrique `createBillingService(db, deps)` |
| `statistics.mjs` | Statistiques : catalogue (mesures, repartitions), calcul d'un graphique a partir de sa definition, graphiques personnels (table `statistics_charts`, definition seule, jamais de donnees ; un graphique partage est recalcule avec les droits de qui le regarde). | Pur + fabrique `createStatisticsService(db, deps)` |
| `accounting.mjs` | Comptabilite : registre des operations, livre de recettes micro-BNC. | Fabrique `createAccountingService(db, deps)` |
| `appointment-series.mjs` | Rendez-vous recurrents : dates d'une serie en heure du cabinet, creneaux occupes et jours fermes, deplacement et annulation groupes. Une serie est un `series_id` commun, sans table. | Pur + fabrique `createAppointmentSeries(db, deps)` |
| `personal-absences.mjs` | Creneaux personnels : absence de plusieurs creneaux (`appointments.absence_id` commun, sans table), modification d'un bloc sans toucher aux rendez-vous presents, suppression definitive. Reprise des absences d'avant ce lien (`linkEarlierAbsences`, migration 11). | Pur + fabrique `createPersonalAbsences(db, deps)` |
| `free-slots.mjs` | Premier creneau disponible : creneaux libres d'un cabinet sur six mois au plus, agenda par agenda, en une seule lecture des rendez-vous. « Libre » a la meme regle que les series (`readBusy` et `overlaps` d'`appointment-series.mjs`), aussi pour la reverification a la creation (`isFree`). Refuse par la route si le cabinet prend ses rendez-vous sur Doctolib (`offices.uses_doctolib`). | Pur + fabrique `createFreeSlots(deps)` |
| `doctolib-sync.mjs` | Agenda Doctolib vers OsteoSoft (extension) : reconnaissance d'un patient (`recognise`, seule regle, aussi pour le menu d'un rendez-vous) et d'un rendez-vous, resume sans ecriture (`preview`), application tout ou rien du resume confirme (`apply`). Garde le lien dans `doctolib_appointment_links` (empreinte de l'identifiant Doctolib ; il survit a la suppression du rendez-vous, pour ne pas le recreer). | Pur + fabrique `createDoctolibSync(db, deps)` |
| `agenda.mjs` | Agenda : preferences, calendriers accessibles, creneaux et chevauchements. | Pur + fabrique `createAgendaService(db, deps)` |
| `attendance.mjs` | Presence a un rendez-vous : regles (`planAttendance`) et bilan d'un patient. Le statut reste `Termine` ou `Absent` ; la precision (retard, excuse) est dans `appointments.attendance_detail`. | Fonctions pures |
| `calendar-feed.mjs` | Agenda sur le telephone : fichier iCalendar (`buildIcs`) et lien prive en lecture seule (un jeton par personne, garde en empreinte ; droits relus a chaque lecture). | Pur + fabrique `createCalendarFeed(db, deps)` |
| `patients.mjs` | Fonctions pures patients/consultations : profils, antecedents, motifs et sections, retention, type de consultation. | Fonctions pures |
| `patient-records.mjs` | Operations patients/consultations liees a la base : insertion de consultation, remplacement des antecedents/motifs/sections, cartes dechiffrees, notes, retention effective, purge des dossiers expires. | Fabrique `createPatientRecords(db, deps)` |
| `office-settings.mjs` | Parametres cabinet (fonctions pures) : horaires, devise, formats et numerotation de facture, methodes de paiement, identifiants de cabinet. | Fonctions pures |
| `releases.mjs` | Releases GitHub : `fetchRelease` par canal (stable / preversions, repli sur les tags), `semverCmp` (preversions comprises), `normalizeUpdateChannel`. Fetch et base d'API injectables. | Fonctions pures |
| `self-update.mjs` | Mise a jour en un clic : `isValidReleaseTag` (frontiere de privilege), `selfUpdateCapability` (script root constate), `freshUpdateStatus` / `readUpdateStatus` (statut perime), `writeUpdateTrigger`. | Fonctions (acces disque) |

### Autres modules

| Module | Role |
| --- | --- |
| `backup-rekey.mjs` | Rechiffrement d'une sauvegarde vers la cle de l'instance qui la recoit. |
| `setup-code.mjs` | Code d'installation exige au premier demarrage (fichier `.setup-code` du dossier des donnees). |
| `free-consultation.mjs` | Motif et commentaire d'une consultation gratuite, chiffres ensemble. |
| `retrocession.mjs` | Retrocession retiree ou remise sur une facture, et retrocession habituelle d'un praticien. |
| `doctolib-absences.mjs` | Absences Doctolib reprises en creneaux personnels (table `doctolib_absence_slots`). |
| `demo-instance.mjs` | Marqueur « instance de demonstration », pose une seule fois a la creation. |
| `doctolib-integration.mjs` | Jetons d'acces de l'extension Doctolib. |
| `mfa.mjs` | Double authentification : TOTP, passkeys, codes de secours, verrouillage apres echecs. |
| `microsoft365.mjs` | Envoi d'e-mails depuis la boite du praticien (Microsoft Graph). |
| `smtp-mail.mjs` | Envoi d'e-mails depuis la boite du praticien (SMTP). |
| `system-mail.mjs` | E-mails envoyes par l'application (mot de passe oublie, confirmation, invitation). |
| `patient-email-template.mjs` | Mise en page des e-mails aux patients (en-tete du cabinet, aucune ressource distante). |
| `password-tokens.mjs` | Liens a usage unique pour choisir un mot de passe (oubli, invitation). |
| `sessions.mjs` | Sessions revocables cote serveur. |
| `patient-csv-import.mjs` | Import de patients depuis un fichier CSV ou Excel. |
| `patient-duplicates.mjs` | Detection des fiches patients en double. |
| `patient-relations.mjs` | Liens de parente entre fiches, tenus dans les deux sens. |
| `patient-search.mjs` | Recherche avancee de la liste des patients, sur les fiches dechiffrees. |
| `primary-doctor-directory.mjs` | Ajout des medecins traitants au repertoire du cabinet. |
| `time-zone.mjs` | Fuseau horaire du cabinet pour les dates de facturation et de comptabilite. |
| `webosteo-reconciliation.mjs` | Assistant de reconciliation apres une reprise WebOsteo. |
| `zip-limits.mjs` | Garde-fous contre les archives piegees. |

## Convention d'injection

Les fabriques recoivent en dependances ce qui est defini ailleurs (chiffrement,
journal d'audit, aides transverses) et qui doit rester unique. Cela evite la
duplication et rend les dependances explicites. Voir architecture.md pour l'ordre
d'instanciation impose par ces injections.
