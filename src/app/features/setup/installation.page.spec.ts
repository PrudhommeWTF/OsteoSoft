import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { ApiService } from '../../core/api.service';
import { WebosteoImportResult } from '../../core/api.types';
import { AuthService } from '../../core/auth.service';
import { ConfigService } from '../../core/config.service';
import { SetupService } from '../../core/setup.service';
import { InstallationPage } from './installation.page';

// Installation depuis une sauvegarde WebOsteo : les comptes repris reçoivent un mot de passe
// temporaire. Il doit être affiché, comme après un import WebOsteo depuis les réglages, avant de
// quitter l'écran d'installation.
describe('InstallationPage, installation depuis WebOsteo', () => {
  let apiSpy: jasmine.SpyObj<ApiService>;
  let router: Router;

  async function install(tempPasswords: Record<string, string>) {
    apiSpy.importWebosteoData.and.resolveTo({ tempPasswords } as unknown as WebosteoImportResult);
    const fixture = TestBed.createComponent(InstallationPage);
    const page = fixture.componentInstance;
    page.startWebOsteoInstallation();
    page.onWebosteoFileSelected({ target: { files: { item: () => new File(['x'], 'sauvegarde.bck') } } } as unknown as Event, 'backup');
    spyOn(page, 'isStepValid').and.returnValue(true);
    await page.installFromWebOsteo();
    fixture.detectChanges();
    return { page, element: fixture.nativeElement as HTMLElement };
  }

  beforeEach(async () => {
    apiSpy = jasmine.createSpyObj<ApiService>('ApiService', ['createSetupOffice', 'importWebosteoData', 'getSetupStatus']);
    apiSpy.createSetupOffice.and.resolveTo(1);
    const authSpy = jasmine.createSpyObj<AuthService>('AuthService', ['login']);
    authSpy.login.and.resolveTo('success');
    const setupSpy = jasmine.createSpyObj<SetupService>('SetupService', ['markComplete'], { hasEncryptionKey: signal(true) });

    await TestBed.configureTestingModule({
      imports: [InstallationPage],
      providers: [
        provideRouter([]),
        { provide: ApiService, useValue: apiSpy },
        { provide: AuthService, useValue: authSpy },
        { provide: SetupService, useValue: setupSpy },
        { provide: ConfigService, useValue: { config: signal({ large_body_limit_bytes: 10_000 }) } }
      ]
    }).compileComponents();
    router = TestBed.inject(Router);
    spyOn(router, 'navigateByUrl').and.resolveTo(true);
  });

  it('affiche les mots de passe temporaires et ne part qu\'au clic sur Continuer', async () => {
    const { page, element } = await install({ 'Dr Test': 'a1b2c3d4e5f60708' });

    expect(page.flowMode()).toBe('webosteo-done');
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    expect(element.textContent).toContain('Dr Test');
    expect(element.textContent).toContain('a1b2c3d4e5f60708');

    await page.continueAfterWebOsteo();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/');
    expect(page.webosteoTempPasswords()).toEqual([]);
  });

  it('fichiers trop gros ensemble : refusés avant de créer le cabinet', async () => {
    const page = TestBed.createComponent(InstallationPage).componentInstance;
    page.startWebOsteoInstallation();
    for (const [kind, name] of [['backup', 'sauvegarde.bck'], ['listing', 'base.sqlite']] as const) {
      page.onWebosteoFileSelected({ target: { files: { item: () => new File(['x'.repeat(4000)], name) } } } as unknown as Event, kind);
    }
    spyOn(page, 'isStepValid').and.returnValue(true);
    await page.installFromWebOsteo();

    expect(page.error()).toContain('trop volumineux pour un seul envoi');
    expect(apiSpy.createSetupOffice).not.toHaveBeenCalled();
  });

  it('sans compte repris, va directement à l\'accueil', async () => {
    const { page } = await install({});

    expect(page.flowMode()).not.toBe('webosteo-done');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/');
  });
});
