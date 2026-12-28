import { webosteoUploadSizeError } from './webosteo-upload-size';

const MB = 1024 * 1024;
const file = (name: string, megabytes: number) => ({ name, size: megabytes * MB });

describe('webosteoUploadSizeError', () => {
  it('accepte deux fichiers qui tiennent ensemble', () => {
    expect(webosteoUploadSizeError({ backup: file('a.bck', 95), listing: file('b.sqlite', 54) }, 200 * MB)).toBe('');
  });

  it('refuse un total trop gros : tailles, limite et import en deux temps', () => {
    const message = webosteoUploadSizeError({ backup: file('a.bck', 100), listing: file('b.sqlite', 60) }, 200 * MB).replace(/\u00a0/g, ' ');
    expect(message).toContain('sauvegarde 100 Mo et base déchiffrée 60 Mo, soit 160 Mo');
    expect(message).toContain('environ 149,9 Mo');
    expect(message).toContain('« Compléter »');
  });

  it('taille déduite de l\'encodage, à deux octets près : même affichage', () => {
    const almost = { name: 'a.bck', size: 80 * MB + 2 };
    expect(webosteoUploadSizeError({ backup: almost, listing: almost }, 200 * MB).replace(/\u00a0/g, ' ')).toContain('sauvegarde 80 Mo et base déchiffrée 80 Mo, soit 160 Mo');
  });

  it('un fichier trop gros à lui seul : l\'import en deux temps n\'est pas proposé', () => {
    const message = webosteoUploadSizeError({ backup: file('a.bck', 160), listing: file('b.sqlite', 1) }, 200 * MB);
    expect(message).toContain('« a.bck »');
    expect(message).not.toContain('Compléter');
  });

  it('suit la limite du serveur, ou 200 Mo s\'il ne l\'annonce pas', () => {
    const files = { backup: file('a.bck', 100), listing: file('b.xlsx', 20) };
    expect(webosteoUploadSizeError(files, 100 * MB)).not.toBe('');
    expect(webosteoUploadSizeError(files, undefined)).toBe('');
  });
});
