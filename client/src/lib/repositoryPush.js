/******************************************************************/
/*                                                                */
/*  A designer section's Push : the repository its files are in   */
/*  committed and pushed, said in the same words in every         */
/*  section ("Pushed to <repository>"). The caller keeps its own  */
/*  busy flag and says a refusal its own way.                     */
/*                                                                */
/******************************************************************/
import axios from 'axios';
import { toast } from 'vue-sonner';
import i18n from '@/plugins/i18n';

/**
 * Pushes a repository (POST), then says so.
 *
 * Args:
 *   url (string): the section's push address (/api/v2/files/<kind>/push, /api/v2/ee-images/push,
 *     /api/v2/forms-repos/sync/<name>).
 *   repository (string, optional): the repository, as the message names it ; none : the one the
 *     server's answer names.
 *
 * Returns:
 *   Promise<object>: the server's answer.
 *
 * Raises:
 *   Error: the push refused (axios's error, as it came).
 */
export async function pushRepository(url, repository = '') {
  const res = await axios.post(url, {});
  const name = repository || res.data?.repository || '';
  toast.success(i18n.global.t('designer.files.pushed', { repository: name }));
  return res;
}

export default pushRepository;
