/**
 * Sanitizes a cell value before writing it to an Excel/CSV export.
 * Prefixes values starting with =, +, -, or @ with a single quote to prevent
 * formula injection (CSV injection) when the file is opened in a spreadsheet application.
 */
export function sanitizeCellValue(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  if (/^[=+\-@]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/** Charge exceljs à la demande : le navigateur reçoit ce module sous « default », sans « Workbook » à la racine. */
export async function loadExcelJs(): Promise<typeof import('exceljs')> {
  const module = await import('exceljs');
  return (module as { default?: typeof import('exceljs') }).default ?? module;
}
