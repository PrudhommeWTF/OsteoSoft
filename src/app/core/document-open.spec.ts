import { canOpenInBrowser } from './document-open';

describe('canOpenInBrowser', () => {
  it('ouvre les PDF et les images matricielles', () => {
    for (const mime of ['application/pdf', 'image/png', 'IMAGE/JPEG', 'image/webp; charset=binary']) {
      expect(canOpenInBrowser(mime)).withContext(mime).toBeTrue();
    }
  });

  it('télécharge tout le reste, y compris SVG, HTML et XML', () => {
    for (const mime of ['image/svg+xml', 'text/html', 'text/plain', 'application/xml', 'text/xml', 'application/octet-stream', '', null, undefined]) {
      expect(canOpenInBrowser(mime)).withContext(String(mime)).toBeFalse();
    }
  });
});
