// Ce que la fenêtre a le droit d'afficher : OsteoSoft et ses PDF. Le reste part dans le navigateur, ou nulle part.

/**
 * @param {string} target
 * @param {string} origin Adresse d'OsteoSoft (http://localhost:4199).
 * @returns {'inside' | 'outside' | 'refused'}
 */
export function classifyUrl(target, origin) {
  if (target === 'about:blank' || target === '') return 'inside';
  let url;
  try {
    url = new URL(target);
  } catch {
    return 'refused';
  }
  // Les PDF sont des blob: créés par la page elle-même ; leur origine est celle de la page.
  if (url.protocol === 'blob:' || url.protocol === 'http:' || url.protocol === 'https:') {
    if (url.origin === origin) return 'inside';
    return url.protocol === 'blob:' ? 'refused' : 'outside';
  }
  return ['mailto:', 'tel:'].includes(url.protocol) ? 'outside' : 'refused';
}
