import { Routes } from '@angular/router';

import { adminGuard, authGuard, guestGuard, permissionGuard, setupRequiredGuard } from './core/auth.guard';

// Un cabinet modifié mais non enregistré : la page des paramètres demande confirmation avant d'être quittée.
const confirmSettingsLeave = (page: { confirmLeave(): boolean }) => page.confirmLeave();

export const routes: Routes = [
  {
    path: 'installation',
    title: 'Installation',
    canActivate: [setupRequiredGuard],
    loadComponent: () => import('./features/setup/installation.page').then((m) => m.InstallationPage)
  },
  {
    path: 'login',
    title: 'Connexion',
    canActivate: [guestGuard],
    loadComponent: () => import('./features/login/login.page').then((m) => m.LoginPage)
  },
  {
    path: 'mot-de-passe-oublie',
    title: 'Mot de passe oublié',
    canActivate: [guestGuard],
    data: { mode: 'request' },
    loadComponent: () => import('./features/login/password-reset.page').then((m) => m.PasswordResetPage)
  },
  {
    // Lien reçu par e-mail : le jeton est dans le fragment (#jeton=… ou #invitation=…).
    path: 'mot-de-passe',
    title: 'Choisir un mot de passe',
    data: { mode: 'choose' },
    loadComponent: () => import('./features/login/password-reset.page').then((m) => m.PasswordResetPage)
  },
  {
    path: '',
    canActivate: [authGuard],
    loadComponent: () => import('./layout/shell.page').then((m) => m.ShellPage),
    children: [
      {
        path: '',
        pathMatch: 'full',
        redirectTo: 'accueil'
      },
      {
        path: 'accueil',
        title: 'Accueil',
        loadComponent: () => import('./features/pages/home.page').then((m) => m.HomePage)
      },
      {
        path: 'agenda',
        title: 'Agenda',
        canActivate: [permissionGuard('read-agenda')],
        loadComponent: () => import('./features/pages/agenda.page').then((m) => m.AgendaPage)
      },
      {
        path: 'repertoire',
        title: 'Répertoire',
        canActivate: [permissionGuard('read-directory')],
        loadComponent: () => import('./features/pages/directory.page').then((m) => m.DirectoryPage)
      },
      {
        path: 'mon-profil',
        title: 'Mon profil',
        loadComponent: () => import('./features/pages/profile.page').then((m) => m.ProfilePage)
      },
      {
        path: 'aide',
        title: 'Aide',
        loadComponent: () => import('./features/pages/help-index.page').then((m) => m.HelpIndexPage)
      },
      {
        path: 'aide/:slug',
        title: 'Aide détaillée',
        loadComponent: () => import('./features/pages/help-detail.page').then((m) => m.HelpDetailPage)
      },
      {
        path: 'patients/nouveau',
        title: 'Nouveau patient',
        canActivate: [permissionGuard('create-patient-record')],
        loadComponent: () => import('./features/pages/patient-create.page').then((m) => m.PatientCreatePage)
      },
      {
        path: 'patients/:patientId/consultations/nouvelle',
        title: 'Nouvelle consultation',
        canActivate: [permissionGuard('create-consultation')],
        canDeactivate: [(component: { confirmLeave?: () => boolean }) => component.confirmLeave?.() ?? true],
        loadComponent: () => import('./features/pages/consultation-workspace.page').then((m) => m.ConsultationWorkspacePage)
      },
      {
        path: 'patients/:patientId/consultations/:consultationId',
        title: 'Modifier la consultation',
        canActivate: [permissionGuard('create-consultation')],
        canDeactivate: [(component: { confirmLeave?: () => boolean }) => component.confirmLeave?.() ?? true],
        loadComponent: () => import('./features/pages/consultation-workspace.page').then((m) => m.ConsultationWorkspacePage)
      },
      {
        path: 'patients/:id',
        title: 'Fiche patient',
        canActivate: [permissionGuard('read-patient-record')],
        canDeactivate: [(component: { confirmLeave?: () => boolean }) => component.confirmLeave?.() ?? true],
        loadComponent: () => import('./features/pages/patient-detail.page').then((m) => m.PatientDetailPage)
      },
      {
        path: 'patients',
        title: 'Patients',
        canActivate: [permissionGuard('read-patient-list')],
        loadComponent: () => import('./features/pages/patients.page').then((m) => m.PatientsPage)
      },
      {
        path: 'facturation',
        title: 'Comptabilité',
        canActivate: [permissionGuard('read-billing-kpis')],
        loadComponent: () => import('./features/pages/billing.page').then((m) => m.BillingPage)
      },
      {
        path: 'statistiques',
        title: 'Statistiques',
        canActivate: [permissionGuard('read-advanced-statistics')],
        loadComponent: () => import('./features/pages/statistiques.page').then((m) => m.StatistiquesPage)
      },
      {
        path: 'parametres',
        title: 'Paramètres',
        canActivate: [adminGuard],
        canDeactivate: [confirmSettingsLeave],
        loadComponent: () => import('./features/pages/settings.page').then((m) => m.SettingsPage)
      },
      {
        path: 'administration-cabinet',
        title: 'Administration cabinet',
        canActivate: [permissionGuard('read-office-settings')],
        data: { officeAdminOnly: true },
        canDeactivate: [confirmSettingsLeave],
        loadComponent: () => import('./features/pages/settings.page').then((m) => m.SettingsPage)
      }
    ]
  },
  {
    path: '**',
    redirectTo: ''
  }
];
