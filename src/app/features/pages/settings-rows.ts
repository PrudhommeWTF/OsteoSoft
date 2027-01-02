import { ACCOUNT_ROWS } from './profile.page';

/**
 * Plan de la page Paramètres : six onglets, des blocs, et une ligne par réglage. Une ligne montre la
 * valeur enregistrée ; « Modifier » ouvre son formulaire juste dessous. Tout ce qui se règle est ici :
 * la recherche, l'affichage et les adresses (?section=…&reglage=…) lisent cette seule liste.
 */
export type SettingsSectionId =
  | 'account'
  | 'data-management'
  | 'audit-logs'
  | 'user-management'
  | 'roles-and-access'
  | 'offices'
  | 'integrations'
  | 'updates';

export type SettingsTabId = 'cabinet' | 'equipe' | 'compte' | 'connexions' | 'donnees' | 'versions';

export type OfficeModalTabId =
  | 'general'
  | 'contact-details'
  | 'billing'
  | 'agendas'
  | 'users-profiles'
  | 'consultation-reasons'
  | 'patient-letters';

export type DataManagementTabId = 'backup-restore' | 'rgpd' | 'import' | 'cleanup';

export type SettingRow = {
  id: string;
  label: string;
  keywords: string;
  section: SettingsSectionId;
  /** Texte du bouton : « Modifier » pour un réglage, « Ouvrir » pour une action. */
  action?: string;
  /** Réglage du cabinet choisi : ouvre le formulaire du cabinet sur cette partie. */
  officeTab?: OfficeModalTabId;
  /** Faux : le formulaire a ses propres boutons (agenda) ou n'enregistre rien (fiche RGPD). */
  ownButtons?: boolean;
  dataTab?: DataManagementTabId;
  integration?: string;
};

export type SettingGroup = {
  id: string;
  tab: SettingsTabId;
  title: string;
  summary: string;
  /** Recherche des blocs affichés d'emblée, sans ligne à ouvrir (liste des comptes, des cabinets, version). */
  keywords?: string;
  section: SettingsSectionId;
  rows: SettingRow[];
};

export const TAB_LABELS: Record<SettingsTabId, string> = {
  cabinet: 'Cabinet',
  equipe: 'Équipe',
  compte: 'Mon compte',
  connexions: 'Connexions',
  donnees: 'Données',
  versions: 'Mises à jour'
};

export const TAB_SECTION: Record<SettingsTabId, SettingsSectionId> = {
  cabinet: 'offices',
  equipe: 'user-management',
  compte: 'account',
  connexions: 'integrations',
  donnees: 'data-management',
  versions: 'updates'
};

export const SECTION_TAB: Record<SettingsSectionId, SettingsTabId> = {
  offices: 'cabinet',
  'user-management': 'equipe',
  'roles-and-access': 'equipe',
  'audit-logs': 'equipe',
  account: 'compte',
  integrations: 'connexions',
  'data-management': 'donnees',
  updates: 'versions'
};

const office = (id: string, label: string, officeTab: OfficeModalTabId, keywords: string, extra: Partial<SettingRow> = {}): SettingRow =>
  ({ id, label, officeTab, keywords, section: 'offices', ...extra });
const data = (id: string, label: string, dataTab: DataManagementTabId, keywords: string): SettingRow =>
  ({ id, label, dataTab, keywords, section: 'data-management', action: 'Ouvrir' });

export const SETTING_GROUPS: SettingGroup[] = [
  // Cabinet, dans l'ordre d'une consultation.
  {
    id: 'recevoir', tab: 'cabinet', title: 'Recevoir', summary: 'Horaires, rendez-vous et agenda', section: 'offices',
    rows: [
      office('horaires', 'Horaires d\'ouverture', 'agendas', 'jours heures ouverture fermeture planning semaine créneau'),
      office('duree', 'Durée d\'une séance', 'general', 'minutes rendez-vous consultation'),
      office('rendez-vous', 'Prise de rendez-vous', 'agendas', 'doctolib trouver un créneau absence note masquer'),
      office('agenda', 'Agenda', 'agendas', 'calendrier couleur nom visibilité qui peut voir', { ownButtons: true })
    ]
  },
  {
    id: 'consulter', tab: 'cabinet', title: 'Consulter', summary: 'Motifs et antécédents proposés', section: 'offices',
    rows: [
      office('motifs', 'Motifs de consultation', 'consultation-reasons', 'motif profil patient adulte enfant nourrisson prestation par défaut'),
      office('antecedents', 'Antécédents à cocher', 'consultation-reasons', 'antécédent groupe ligne liste case allergie chirurgie traumatisme')
    ]
  },
  {
    id: 'facturer', tab: 'cabinet', title: 'Facturer', summary: 'Tarifs, paiements et factures', section: 'offices',
    rows: [
      office('prestations', 'Prestations et tarifs', 'billing', 'tarif prix montant tva séance tarif enfant'),
      office('paiements', 'Moyens de paiement', 'billing', 'chèque espèces carte virement'),
      office('numeros', 'Numéros de facture', 'billing', 'numérotation format numéro praticien'),
      office('presentation', 'Présentation des factures', 'billing', 'couleur tva mutuelle sécurité sociale numéro de tva mention')
    ]
  },
  {
    id: 'ecrire', tab: 'cabinet', title: 'Écrire', summary: 'Lettres et relances', section: 'offices',
    rows: [
      office('lettres', 'Lettres types', 'patient-letters', 'courrier modèle champs automatiques'),
      office('relance', 'Relance de paiement', 'patient-letters', 'lettre impayé courrier champs automatiques')
    ]
  },
  {
    id: 'presenter', tab: 'cabinet', title: 'Se présenter', summary: 'Nom, logo et coordonnées', section: 'offices',
    rows: [
      office('nom', 'Nom et logo', 'general', 'identité image'),
      office('adresse', 'Adresse', 'contact-details', 'ville code postal rue pays devise euro'),
      office('contact', 'Téléphones, e-mail et site', 'contact-details', 'mobile fixe fax email mail internet web'),
      office('fiche-rgpd', 'Fiche RGPD à remettre', 'contact-details', 'données personnelles information patients cnil affichage salle d\'attente', { ownButtons: true, action: 'Ouvrir' })
    ]
  },
  {
    id: 'acces', tab: 'cabinet', title: 'Travailler à plusieurs', summary: 'Qui a accès à ce cabinet', section: 'offices',
    rows: [office('acces-cabinet', 'Accès à ce cabinet', 'users-profiles', 'utilisateur délégation praticien secrétariat remplaçant droits')]
  },
  {
    id: 'mes-cabinets', tab: 'cabinet', title: 'Mes cabinets', summary: 'Ajouter, ranger ou supprimer', section: 'offices',
    keywords: 'cabinet créer nouveau lieu ordre supprimer ajouter', rows: []
  },
  // Équipe
  {
    id: 'personnes', tab: 'equipe', title: 'Personnes', summary: 'Comptes et cabinets de chacun', section: 'user-management',
    keywords: 'utilisateur compte mot de passe réinitialiser praticien secrétariat ajouter supprimer', rows: []
  },
  // Les lignes de ce bloc sont les profils existants (voir SettingsPage.settingGroups).
  {
    id: 'profils', tab: 'equipe', title: 'Profils d\'accès', summary: 'Ce que chaque profil peut faire', section: 'roles-and-access',
    keywords: 'droits rôle permission profil', rows: []
  },
  {
    id: 'securite', tab: 'equipe', title: 'Sécurité', summary: 'Connexion et historique', section: 'user-management',
    rows: [
      { id: 'administrateurs', label: 'Administrateurs', keywords: 'administrateur second accès dépannage', section: 'user-management', action: 'Ajouter' },
      { id: 'double-authentification', label: 'Double authentification', keywords: 'mfa code téléphone passkey obligatoire', section: 'user-management' },
      { id: 'historique', label: 'Historique des actions', keywords: 'journal audit sécurité connexions traçabilité incidents', section: 'audit-logs', action: 'Ouvrir' }
    ]
  },
  // Connexions
  {
    id: 'connexion-agenda', tab: 'connexions', title: 'Agenda', summary: 'Doctolib', section: 'integrations',
    rows: [{ id: 'doctolib', label: 'Extension Doctolib', keywords: 'jeton navigateur chrome firefox safari rendez-vous intégration', section: 'integrations', integration: 'doctolib', action: 'Ouvrir' }]
  },
  {
    id: 'envoi', tab: 'connexions', title: 'Envoi des e-mails', summary: 'Une seule messagerie suffit', section: 'integrations',
    rows: [
      { id: 'microsoft365', label: 'Microsoft 365', keywords: 'outlook email mail envoi facture intégration', section: 'integrations', integration: 'microsoft365' },
      { id: 'smtp', label: 'Autre messagerie (SMTP)', keywords: 'gmail orange ovh email mail envoi serveur mot de passe d\'application intégration', section: 'integrations', integration: 'smtp' }
    ]
  },
  // Données
  {
    id: 'sauvegarder', tab: 'donnees', title: 'Sauvegarder', summary: 'Copier ou restaurer vos données', section: 'data-management',
    rows: [
      data('sauvegarde', 'Télécharger une sauvegarde', 'backup-restore', 'copie export chiffrée phrase de passe'),
      data('mon-cabinet', 'Télécharger mon cabinet', 'backup-restore', 'export partir chez soi fichier chiffré'),
      { ...data('rappel', 'Rappel de sauvegarde', 'backup-restore', 'fréquence semaine mois'), action: 'Modifier' },
      data('restauration', 'Restaurer une sauvegarde', 'backup-restore', 'restauration récupérer panne changement ordinateur')
    ]
  },
  {
    id: 'reprendre', tab: 'donnees', title: 'Reprendre', summary: 'Importer depuis un autre logiciel', section: 'data-management',
    rows: [
      data('webosteo', 'Depuis WebOsteo', 'import', 'migration import reprise réconciliation rapprocher'),
      data('excel', 'Depuis Excel ou CSV', 'import', 'import fichier modèle patients consultations contacts')
    ]
  },
  {
    id: 'corriger', tab: 'donnees', title: 'Corriger', summary: 'Fautes de saisie et doublons', section: 'data-management',
    rows: [
      data('fautes', 'Fautes de saisie', 'cleanup', 'nettoyage villes banques médecins traitants envoyés par majuscules'),
      data('doublons', 'Patients en double', 'cleanup', 'doublon fusionner homonyme')
    ]
  },
  {
    id: 'vie-privee', tab: 'donnees', title: 'Vie privée', summary: 'Obligations RGPD', section: 'data-management',
    rows: [
      data('dossier-patient', 'Dossier d\'un patient', 'rgpd', 'export rgpd droit d\'accès copie données personnelles'),
      data('conservation', 'Durées de conservation', 'rgpd', 'anonymisation anonymiser légal échéance rgpd')
    ]
  },
  {
    id: 'demonstration', tab: 'donnees', title: 'Démonstration', summary: 'Repartir des données d\'exemple', section: 'data-management',
    rows: [data('demo', 'Réinitialiser la démonstration', 'cleanup', 'démo exemple')]
  },
  // Mises à jour
  { id: 'version', tab: 'versions', title: 'Version', summary: 'OsteoSoft sur votre serveur', section: 'updates', keywords: 'mise à jour version installer canal préversion', rows: [] },
  // Mon compte : les lignes et leurs formulaires sont ceux de ProfilePage, listées ici pour la recherche.
  { id: 'compte', tab: 'compte', title: 'Mon compte', summary: '', section: 'account', rows: ACCOUNT_ROWS.map(({ id, label, keywords }) => ({ id, label, keywords, section: 'account' as const })) }
];

/** Ligne qui contient un champ du formulaire du cabinet : sert à y mener quand un champ est refusé. */
export const OFFICE_CONTROL_ROW: Record<string, string> = {
  name: 'nom', defaultSessionDurationMinutes: 'duree', country: 'adresse', devise: 'adresse',
  addressLine1: 'adresse', addressLine2: 'adresse', postalCode: 'adresse', city: 'adresse',
  phoneMobile: 'contact', phoneLandline: 'contact', phoneFax: 'contact', email: 'contact', website: 'contact',
  invoiceNumberFormat: 'numeros', numberingConfiguration: 'numeros', vatNumber: 'presentation',
  paymentReminderLetterTitle: 'relance', paymentReminderLetterContent: 'relance'
};

export const normalizeSearchText = (value: string): string =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
