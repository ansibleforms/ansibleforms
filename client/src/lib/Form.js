import axios from 'axios';
import i18n from '@/plugins/i18n';

// the error's opening line in the user's language (lib files have no component, so the global
// i18n instance), the server's own message below it
const t = (key, params) => i18n.global.t(key, params);

const Form = {
  // index : each form summarized (its name, type, icon, categories, order, file), never its fields ;
  // a file's forms are read whole when one is opened (loadFile)
  async loadAll(index = false) {
    try {
      const result = await axios.get(`/api/v2/config?${index ? 'index=1&' : ''}timestamp=${new Date().getTime()}`);
      return result.data;
    } catch (err) {
      if (err.response?.status == 401) {
        throw new Error(err.message, { cause: err });
      }
      const error = err.response?.data?.error || err.message;
      const details = err.response?.data?.details;
      const errorMessage = details ? `${error}\n\n${details}` : error;
      throw new Error(`${t('errors.formsLoadFailed')}\n\n${errorMessage}`, { cause: err });
    }
  },

  /**
   * The forms of one forms file, whole, with the file's hash (the Designer reads a file when one of
   * its forms is opened).
   *
   * Args:
   *   repository (string|null): the forms repository, none for the local forms folder.
   *   source (string): the file, relative to its forms folder.
   *
   * Returns:
   *   Promise<object>: { forms, hash }.
   */
  async loadFile(repository, source) {
    try {
      const result = await axios.get('/api/v2/config/formsfile', {
        params: { ...(repository ? { repository } : {}), source, timestamp: new Date().getTime() },
      });
      return result.data;
    } catch (err) {
      if (err.response?.status == 401) {
        throw new Error(err.message, { cause: err });
      }
      const error = err.response?.data?.error || err.message;
      const details = err.response?.data?.details;
      const errorMessage = details ? `${error}\n\n${details}` : error;
      throw new Error(`${t('errors.formsLoadFailed')}\n\n${errorMessage}`, { cause: err });
    }
  },

  async load(name) {
    try {
      const result = await axios.get(
        `/api/v2/config/form?name=${encodeURIComponent(name)}&timestamp=${new Date().getTime()}`,
      );
      return result.data;
    } catch (err) {
      if (err.response?.status == 401) {
        throw new Error(err.message, { cause: err });
      }
      const error = err.response?.data?.error || err.message;
      const details = err.response?.data?.details;
      const errorMessage = details ? `${error}\n\n${details}` : error;
      throw new Error(`${t('errors.formLoadFailed')}\n\n${errorMessage}`, { cause: err });
    }
  },

  async list() {
    try {
      const result = await axios.get(`/api/v2/config/formlist?timestamp=${new Date().getTime()}`);
      return result.data;
    } catch (err) {
      if (err.response?.status == 401) {
        throw new Error(err.message, { cause: err });
      }
      const error = err.response?.data?.error || err.message;
      const details = err.response?.data?.details;
      const errorMessage = details ? `${error}\n\n${details}` : error;
      throw new Error(`${t('errors.formListLoadFailed')}\n\n${errorMessage}`, { cause: err });
    }
  },

  // homes : the file of its repository each category and constant goes to (pages/designer.vue) ;
  // hashes : each forms file's hash as it was read (loadAll's fileHashes), a file changed
  // meanwhile refused ; files : the files whose forms are sent ([{ repository, source }]), every
  // other file's forms kept as they are on disk (none : the forms sent are all of them)
  async save(forms, homes = undefined, hashes = undefined, files = undefined) {
    try {
      await axios.post(`/api/v2/config`, {
        forms,
        ...(homes ? { homes } : {}),
        ...(hashes ? { hashes } : {}),
        ...(files ? { files } : {}),
      });
      return true;
    } catch (err) {
      if (err.response?.status == 401) {
        throw new Error(err.message, { cause: err });
      }
      const error = err.response?.data?.error || err.message;
      const details = err.response?.data?.details;
      const errorMessage = details ? `${error}\n\n${details}` : error;
      throw new Error(`${t('errors.formsSaveFailed')}\n\n${errorMessage}`, { cause: err });
    }
  },
  async validate(forms) {
    try {
      await axios.post(`/api/v2/config/check`, { forms });
      return true;
    } catch (err) {
      if (err.response?.status == 401) {
        throw new Error(err.message, { cause: err });
      }
      const error = err.response?.data?.error || err.message;
      const details = err.response?.data?.details;
      const errorMessage = details ? `${error}\n\n${details}` : error;
      throw new Error(`${t('errors.formsValidateFailed')}\n\n${errorMessage}`, { cause: err });
    }
  },
};

export default Form;
