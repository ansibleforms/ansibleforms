// The collectors each job's OpenTelemetry trace is sent to (Settings > Connections > Tracing) :
// several can be kept, each enabled or not, each getting a share of the jobs. A change applies to
// every process (lib/tracing.js) : here at once, on the other nodes through the epochs. A collector
// holds no secret : its token is its credential's.
import CrudModel from './crud.model.js';
import Credential from './credential.model.v2.js';
import Errors from '../lib/errors.js';
import { isCollectorUrl } from '../lib/traceCollectors.js';

class TraceCollector extends CrudModel {
  static modelName = 'tracecollector';

  /**
   * Checks and shapes the fields being saved : an http or https address without a login in it, a
   * credential of type tracing or none, a percentage from 1 to 100. A field not sent is
   * left as it is.
   *
   * Args:
   *   data (object): the fields being saved.
   *   creating (boolean): a new collector (its address is required, its defaults written).
   *
   * Raises:
   *   BadRequestError: a field is not valid.
   */
  static async normalise(data, creating = false) {
    const text = (value) => String(value ?? '').trim();
    if (creating || data.name !== undefined) {
      data.name = text(data.name);
      if (!data.name) throw new Errors.BadRequestError('A trace collector needs its name');
    }
    if (creating || data.url !== undefined) {
      const url = text(data.url);
      if (!isCollectorUrl(url)) throw new Errors.BadRequestError(`A trace collector's url starts with http:// or https://: '${url}' does not`);
      const { username, password } = new URL(url);
      // it is shown and logged : a login goes in a credential
      if (username || password) throw new Errors.BadRequestError("A trace collector's url holds no user nor password: choose a credential");
      data.url = url;
    }
    if (data.credential !== undefined) {
      data.credential = text(data.credential) || null;
      if (data.credential) {
        const credential = await Credential.findRowByName(data.credential);
        if (!credential) throw new Errors.BadRequestError(`No credential named '${data.credential}'`);
        if (credential.credential_type !== 'tracing') {
          throw new Errors.BadRequestError(`A trace collector needs a tracing credential: '${data.credential}' is not one`);
        }
      }
    }
    if (data.service_name !== undefined) data.service_name = text(data.service_name) || null;
    if (data.sample_percent !== undefined || creating) {
      const percent = text(data.sample_percent) === '' ? 100 : Number(data.sample_percent);
      if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
        throw new Errors.BadRequestError(`A trace collector's percentage is a whole number from 1 to 100: '${data.sample_percent}' is not`);
      }
      data.sample_percent = percent;
    }
    if (creating && data.enabled === undefined) data.enabled = 1;
  }

  // opts carries { fromSeed:true } for the declarative config seed only
  static async create(data, opts = {}) {
    await this.normalise(data, true);
    const id = await super.create(this.modelName, data, opts);
    await this.applied();
    return id;
  }

  static async update(data, id, opts = {}) {
    await this.normalise(data);
    const res = await super.update(this.modelName, data, id, opts);
    await this.applied();
    return res;
  }

  static async delete(id, opts = {}) {
    const res = await super.delete(this.modelName, id, opts);
    await this.applied();
    return res;
  }

  static async findAll() {
    return super.findAll(this.modelName);
  }

  static async findById(id) {
    return super.findById(this.modelName, id);
  }

  static async findByName(name) {
    return super.findByName(this.modelName, name);
  }

  /**
   * The collectors changed : this process follows now (the others on the epoch CrudModel bumped).
   * Never fails the save.
   */
  static async applied() {
    const { reloadTraceCollectors } = await import('../lib/tracing.js');
    await reloadTraceCollectors();
  }
}

export default TraceCollector;
