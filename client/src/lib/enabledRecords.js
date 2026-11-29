/******************************************************************/
/*                                                                */
/*  The connections turned on or off (a repository, a database,   */
/*  a secret store, a credential, a registry) : their enabled     */
/*  flag as the server keeps it (server/src/lib/enabledRecords.js)*/
/*  : on by default, a record from before it on too. One turned   */
/*  off is kept, its uses refused, saying it is disabled.         */
/*                                                                */
/******************************************************************/

/**
 * Whether a record is turned on : its enabled flag, on when it has none (a record from before it,
 * one not saved yet).
 *
 * Args:
 *   record (object): the record, as the api lists it.
 *
 * Returns:
 *   boolean: true when it is used.
 */
export function isEnabled(record) {
  const v = record?.enabled;
  if (v === undefined || v === null || v === '') return true;
  if (typeof v === 'string') return !['0', 'false', 'off', 'no'].includes(v.trim().toLowerCase());
  return !!Number(v);
}

export default { isEnabled };
