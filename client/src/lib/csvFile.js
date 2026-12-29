/******************************************************************/
/*                                                                */
/*  A table saved as a CSV file by the browser : its Export CSV   */
/*  button. CSV rather than .xlsx : no library, and Excel opens   */
/*  it ; the byte order mark makes Excel read it as UTF-8.        */
/*                                                                */
/******************************************************************/
import { csvCell } from '@/lib/dataTable';

/**
 * Saves rows as a CSV file.
 *
 * Args:
 *   name (string): the file's name, without its extension.
 *   labels (string[]): the columns' names.
 *   rows (string[][]): each row's cells, as plain text, in the columns' order.
 */
export function saveCsv(name, labels, rows) {
  const lines = [labels, ...rows].map((cells) => cells.map(csvCell).join(','));
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name || 'export'}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(a.href);
}
