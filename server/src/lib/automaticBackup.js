// The backups the app makes on its own : the nightly one, and the one before an upgrade changes
// the database. NIGHTLY_BACKUP_RETENTION rotates them together ; a backup somebody asked for,
// and the one before a restore, are never removed by it.

export const NIGHTLY_BACKUP = 'Automated nightly backup';
export const UPGRADE_BACKUP_PREFIX = 'Before the upgrade to ';
// the prefix and a release, nothing else : a backup somebody named "Before the upgrade to the new
// server" is theirs to keep
const UPGRADE_BACKUP = new RegExp(`^${UPGRADE_BACKUP_PREFIX}\\d+\\.\\d+\\.\\d+\\S*$`);

/**
 * Tells whether a backup is one the retention rotates.
 *
 * Args:
 *   backup (object): a backup as BackupModel.listBackups describes it.
 *
 * Returns:
 *   boolean: true for a nightly backup and for one made before an upgrade.
 */
export function isAutomaticBackup(backup) {
  const description = String(backup?.description ?? '');
  return description === NIGHTLY_BACKUP || UPGRADE_BACKUP.test(description);
}
