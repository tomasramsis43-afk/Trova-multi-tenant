import { writeXlsx } from './table';

/** Hands the user an Excel file of text cells. */
export function saveXlsx(name: string, sheet: string, rows: string[][]): void {
  const url = URL.createObjectURL(
    new Blob([writeXlsx(sheet, rows) as BlobPart], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
