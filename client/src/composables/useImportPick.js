/******************************************************************/
/*                                                                */
/*  useImportPick : the first step of the designer's imports of   */
/*  entries (the forms, the categories, the constants, the        */
/*  execution environments) : the YAML file picked in the hidden    */
/*  file input, read. Each section then reads its entries out of  */
/*  it and offers them in the shared dialog (AppImportPickDialog).*/
/*                                                                */
/******************************************************************/
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import { fileAccepted } from '@/lib/importEntries';

/**
 * The read of the YAML file an import picks.
 *
 * Returns:
 *   object: { readYamlFile }.
 */
export function useImportPick() {
  const { t } = useI18n();

  /**
   * Reads the file picked : a YAML file's name and text ; anything else said in a toast. The input
   * is cleared, so the very same file picked again fires a change.
   *
   * Args:
   *   event (Event): the file input's change.
   *
   * Returns:
   *   Promise<object|null>: { name, text } : the file's name and text, or null (none picked, not a
   *     YAML file, not read).
   */
  async function readYamlFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return null;
    if (!fileAccepted(file.name, ['yaml', 'yml'])) {
      toast.error(t('designer.importNotYaml'));
      return null;
    }
    try {
      return { name: file.name, text: await file.text() };
    } catch {
      toast.error(t('designer.importReadFailed'));
      return null;
    }
  }

  return { readYamlFile };
}

export default useImportPick;
