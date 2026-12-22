// Seuls les PDF et les images matricielles s'ouvrent dans l'onglet : un HTML, un SVG ou un XML ouvert
// depuis un blob s'exécute dans l'origine de l'application. Tout le reste est téléchargé.
const OPENABLE_MIME_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']);

export function canOpenInBrowser(mimeType: string | null | undefined): boolean {
  return OPENABLE_MIME_TYPES.has(String(mimeType ?? '').split(';')[0].trim().toLowerCase());
}
