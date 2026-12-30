// A table's download as CSV : its cells, its lines and their sending (the user log's and the server log's).

/**
 * Sends a part of a download, waiting for the client when its buffer is full. One that has left is
 * waited for no more : its buffer never empties.
 *
 * Args:
 *   res (object): the response.
 *   text (string): the part.
 *
 * Returns:
 *   Promise<boolean>: false when the client is gone, so the reading stops.
 */
export async function sendPart(res, text) {
  if (res.destroyed) return false;
  if (!res.write(text) && !res.destroyed)
    await new Promise((resolve) => {
      const done = () => {
        res.off('drain', done);
        res.off('close', done);
        resolve();
      };
      res.once('drain', done);
      res.once('close', done);
    });
  return !res.destroyed;
}

/**
 * One cell of the download : quoted (every cell, so a comma, a quote or a line break inside
 * stays in it, the quotes doubled), and a text that a spreadsheet would run as a formula (one
 * starting with = + - @, a tab or a carriage return) given a leading quote, so it shows as text.
 *
 * Args:
 *   value (any): the value ; null and undefined are empty.
 *
 * Returns:
 *   string: the cell.
 */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

/**
 * One line of the download, ended by CRLF (RFC 4180).
 *
 * Args:
 *   values (Array): the row's values, in the columns' order.
 *
 * Returns:
 *   string: the line.
 */
export function csvLine(values) {
  return values.map(csvCell).join(',') + '\r\n';
}
