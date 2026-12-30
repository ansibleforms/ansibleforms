/******************************************************************/
/*                                                                */
/*  The jobs list's search, filters and order in SQL : the page   */
/*  (client pages/jobs.vue) reads the list a page at a time, so   */
/*  the database finds, sorts and counts, over every job kept.    */
/*                                                                */
/*  It works on what the list shows, not on what is stored : a    */
/*  template job by the product it ran on, a duration in minutes  */
/*  and seconds, a time on the user's clock. Each column has the  */
/*  text it shows and what it sorts by, as SQL. What only the     */
/*  page knows comes with the request : its words (the statuses   */
/*  whose name holds the search, the word for a check run), its   */
/*  time zone and its date format.                                */
/*                                                                */
/*  Nothing of a request is ever put in the SQL : a column is a   */
/*  key of COLUMNS, everything else a value.                      */
/*                                                                */
/******************************************************************/
import { anywhere, clockOf, shownTime, timePattern } from './clockSql.js';

// ─── the columns ─────────────────────────────────────────────────────────────

// the type a job shows (client lib/jobTypes.js jobTypeLabel) : a template job's product, playbook
// for the form type ansible, else its own
const TYPE_SQL =
  "CASE WHEN job_type='awx' THEN COALESCE(NULLIF(runner_kind,''),'awx') WHEN COALESCE(job_type,'') IN ('','ansible') THEN 'playbook' ELSE job_type END";
// the end a job shows (client lib/jobTime.js shownEnd) : a paused one's is its pause
const END_SQL = "(CASE WHEN status='paused' AND paused_at IS NOT NULL THEN paused_at ELSE `end` END)";
// the seconds a job ran (client lib/jobTime.js durationSeconds) : up to its pause, to its end, or to
// now (its one value) while it runs ; NULL while it has none
const SECONDS_SQL =
  "(CASE WHEN start IS NULL THEN NULL" +
  ' WHEN paused_at IS NOT NULL THEN GREATEST(0, TIMESTAMPDIFF(SECOND, start, paused_at) - COALESCE(paused_seconds,0))' +
  " WHEN `end` IS NULL AND COALESCE(status,'')<>'running' THEN NULL" +
  ' ELSE NULLIF(GREATEST(-1, TIMESTAMPDIFF(SECOND, start, COALESCE(`end`, ?)) - COALESCE(paused_seconds,0)), -1) END)';

const plain = (sql) => () => ({ sql, vars: [] });
const shown = (column) => (ask) => shownTime(column, ask.clock, ask.pattern);
const seconds = (ask) => ({ sql: SECONDS_SQL, vars: [ask.now] });

/**
 * A duration as the list writes it (client lib/jobTime.js formatDuration) : 6s, 2m 05s, 1h 02m 05s.
 *
 * Args:
 *   ask (object): the question (readJobsQuery).
 *
 * Returns:
 *   object: { sql, vars }.
 */
function durationText(ask) {
  const s = SECONDS_SQL;
  const two = (n) => `LPAD(${n},2,'0')`;
  const sql =
    `(CASE WHEN ${s} < 60 THEN CONCAT(${s},'s')` +
    ` WHEN ${s} < 3600 THEN CONCAT(${s} DIV 60,'m ',${two(`${s} MOD 60`)},'s')` +
    ` ELSE CONCAT(${s} DIV 3600,'h ',${two(`${s} MOD 3600 DIV 60`)},'m ',${two(`${s} MOD 60`)},'s') END)`;
  // now, each time the seconds are said
  return { sql, vars: Array(sql.split('?').length - 1).fill(ask.now) };
}

// each column : the text it shows, what it sorts by, and how its menu filters it
export const COLUMNS = new Map([
  ['id', { text: plain('CAST(id AS CHAR)'), sort: plain('id'), filter: 'number' }],
  ['form', { text: plain("COALESCE(form,'')"), sort: plain('form'), filter: 'values' }],
  [
    'job_type',
    {
      text: (ask) => ({ sql: `CONCAT(${TYPE_SQL}, IF(COALESCE(check_mode,0)=0,'',CONCAT(' (',?,')')))`, vars: [ask.check] }),
      sort: plain(`CONCAT(${TYPE_SQL}, IF(COALESCE(check_mode,0)=0,'',' ('))`),
      filter: 'values',
    },
  ],
  ['start', { text: shown('start'), sort: plain('start'), filter: 'date' }],
  ['end', { text: shown(END_SQL), sort: plain(END_SQL), filter: 'date' }],
  // filtered in minutes, as the list's menu asks
  ['duration', { text: durationText, sort: seconds, filter: 'number', factor: 60 }],
  // its words are the page's : searched and filtered by the statuses the page names
  ['status', { text: plain("COALESCE(status,'')"), sort: plain('status'), filter: 'values' }],
  [
    'user',
    {
      text: plain("CONCAT(COALESCE(user,''), IF(COALESCE(user_type,'')='','',CONCAT(' (',user_type,')')))"),
      sort: plain("CONCAT(COALESCE(user,''), ' ', COALESCE(user_type,''))"),
      filter: 'values',
    },
  ],
]);

// the columns whose menu lists their values
export const VALUE_COLUMNS = [...COLUMNS].filter(([, column]) => column.filter === 'values').map(([key]) => key);

// ─── the question ────────────────────────────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// the values of a menu a filter may name : more than any list has
const MAX_VALUES = 5000;

// a parameter given twice arrives as a list : its first value, as text
const one = (value) => {
  const picked = Array.isArray(value) ? value[0] : value;
  return typeof picked === 'string' ? picked : picked === undefined || picked === null ? '' : String(picked);
};
const list = (value) => one(value).split(',').map((word) => word.trim()).filter(Boolean);
const texts = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string').slice(0, MAX_VALUES) : []);
const number = (value) => {
  const text = String(value ?? '').trim();
  return text !== '' && Number.isFinite(Number(text)) ? Number(text) : null;
};

/**
 * The columns' filters of a request, checked.
 *
 * Args:
 *   text (string): a JSON object by column : { hidden, only, text, from, to }.
 *
 * Returns:
 *   Map|null: by column, those known ; null for a text that is no such object.
 */
function filtersOf(text) {
  if (!text) return new Map();
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return new Map(Object.entries(parsed).filter(([key, filter]) => COLUMNS.has(key) && filter && typeof filter === 'object'));
  } catch {
    return null;
  }
}

/**
 * What a request asks of the jobs list, read once and checked.
 *
 * Args:
 *   query (object): the request's query : status (one status) ; search, the text typed, with
 *     columns (those shown, it looks in them) and statuses (those whose name holds it) ; filters
 *     (JSON, by column) ; sort and dir (asc, desc) ; check (the word of a check run), timezone and
 *     dateFormat, how the page shows a job.
 *   now (Date): what a running job's duration is counted to.
 *
 * Returns:
 *   object|null: the question ; null when its sort, its direction or its filters are none.
 */
export function readJobsQuery(query = {}, now = new Date()) {
  const sort = one(query.sort);
  const dir = one(query.dir);
  const filters = filtersOf(one(query.filters));
  if (!filters || (sort && !COLUMNS.has(sort)) || !['', 'asc', 'desc'].includes(dir)) return null;
  return {
    now,
    status: one(query.status),
    search: one(query.search).trim(),
    columns: list(query.columns).filter((key) => COLUMNS.has(key)),
    statuses: list(query.statuses),
    filters,
    sort,
    dir: dir === 'desc' ? 'DESC' : 'ASC',
    check: one(query.check) || 'check',
    clock: clockOf(one(query.timezone)),
    pattern: timePattern(one(query.dateFormat)),
  };
}

// ─── the conditions ──────────────────────────────────────────────────────────

// a text searched in an expression : the columns are utf8mb3, which an emoji typed cannot be compared
// with, so the column's side is converted
const holds = (sql) => `CONVERT(${sql} USING utf8mb4) LIKE ?`;
// a number no bigger than the database takes, also once in the column's unit
const within = (value) => Math.min(Number.MAX_VALUE, Math.max(-Number.MAX_VALUE, value));

/**
 * A column's filter as conditions.
 *
 * Args:
 *   key (string): the column.
 *   filter (object): hidden or only (values), text (one they hold), from and to (numbers or days).
 *   ask (object): the question.
 *   add (Function): (sql, values) => adds a condition, its values apart from its text.
 */
function filterWhere(key, filter, ask, add) {
  const column = COLUMNS.get(key);
  if (column.filter === 'values') {
    const { sql, vars } = column.text(ask);
    // as they are written : Deploy is not deploy, as the menu lists them
    const exact = `CONVERT(${sql} USING utf8mb4) COLLATE utf8mb4_bin`;
    const hidden = texts(filter.hidden);
    if (hidden.length) add(`${exact} NOT IN (?)`, [...vars, hidden]);
    if (Array.isArray(filter.only)) {
      const only = texts(filter.only);
      if (only.length) add(`${exact} IN (?)`, [...vars, only]);
      else add('1=0', []);
    }
    const text = typeof filter.text === 'string' ? filter.text.trim() : '';
    if (text) add(holds(sql), [...vars, anywhere(text)]);
    return;
  }
  const bounds = [
    ['>=', filter.from],
    ['<=', filter.to],
  ];
  for (const [than, bound] of bounds) {
    if (column.filter === 'date') {
      // the day it was on the page's clock
      const day = shownTime(key === 'end' ? END_SQL : key, ask.clock, '%Y-%m-%d');
      if (DAY.test(String(bound ?? ''))) add(`${day.sql} ${than} ?`, [...day.vars, String(bound)]);
    } else {
      const value = number(bound);
      const { sql, vars } = column.sort(ask);
      if (value !== null) add(`${sql} ${than} ?`, [...vars, within(value * (column.factor || 1))]);
    }
  }
}

/**
 * The steps a search finds, by their number or what they ran on : a multistep job is listed for them.
 *
 * Args:
 *   ask (object): the question.
 *   alias (string): the prefix of the steps' columns.
 *
 * Returns:
 *   object: { sql, vars } ; never without a search.
 */
export function stepFound(ask, alias = '') {
  return { sql: `(CAST(${alias}id AS CHAR) LIKE ? OR ${holds(`${alias}target`)})`, vars: [anywhere(ask.search), anywhere(ask.search)] };
}

/**
 * The conditions of a question on the main jobs.
 *
 * Args:
 *   ask (object): the question (readJobsQuery).
 *   options (object): { visibleSteps ({ sql, params } : the steps the user sees, as c.), except (a
 *     column whose own filter is left aside : what its menu offers) }.
 *
 * Returns:
 *   object: { sql, vars }, joined with AND.
 */
export function jobsWhere(ask, { visibleSteps = { sql: '1=1', params: [] }, except = '' } = {}) {
  const where = ['parent_id IS NULL'];
  const vars = [];
  const add = (sql, values) => {
    where.push(sql);
    vars.push(...values);
  };
  // step 1 : the left menu's status
  if (ask.status) add('status=?', [ask.status]);
  // step 2 : the search, in the text of any column shown, or of a step
  if (ask.search) {
    const any = [];
    const values = [];
    for (const key of ask.columns) {
      if (key === 'status') {
        if (ask.statuses.length) {
          any.push('status IN (?)');
          values.push(ask.statuses);
        }
        continue;
      }
      const text = COLUMNS.get(key).text(ask);
      any.push(holds(text.sql));
      values.push(...text.vars, anywhere(ask.search));
    }
    const step = stepFound(ask, 'c.');
    any.push(`id IN (SELECT c.parent_id FROM AnsibleForms.\`jobs\` c WHERE c.parent_id IS NOT NULL AND ${step.sql} AND ${visibleSteps.sql})`);
    values.push(...step.vars, ...visibleSteps.params);
    add(`(${any.join(' OR ')})`, values);
  }
  // step 3 : the columns' own filters
  for (const [key, filter] of ask.filters) if (key !== except) filterWhere(key, filter, ask, add);
  return { sql: where.join(' AND '), vars };
}

/**
 * The order of a question : its column, the newest first among equals and without one.
 *
 * Args:
 *   ask (object): the question.
 *
 * Returns:
 *   object: { sql, vars }.
 */
export function jobsOrder(ask) {
  if (!ask.sort) return { sql: 'id DESC', vars: [] };
  if (ask.sort === 'id') return { sql: `id ${ask.dir}`, vars: [] };
  const { sql, vars } = COLUMNS.get(ask.sort).sort(ask);
  return { sql: `${sql} ${ask.dir}, id DESC`, vars };
}

/**
 * The jobs listed before one of them, as a condition : how many there are is its place in the list.
 *
 * Args:
 *   ask (object): the question.
 *   id (number): the job.
 *   value (any): what the list sorts it by (null for none), as the database gave it.
 *
 * Returns:
 *   object: { sql, vars }.
 */
export function jobsBefore(ask, id, value) {
  if (!ask.sort) return { sql: 'id > ?', vars: [id] };
  if (ask.sort === 'id') return { sql: ask.dir === 'DESC' ? 'id > ?' : 'id < ?', vars: [id] };
  const { sql, vars } = COLUMNS.get(ask.sort).sort(ask);
  // no value comes first going up, last going down, as the database sorts it
  const up = ask.dir === 'ASC';
  if (value === null || value === undefined) {
    const same = { sql: `(${sql} IS NULL AND id > ?)`, vars: [...vars, id] };
    return up ? same : { sql: `(${sql} IS NOT NULL OR ${same.sql})`, vars: [...vars, ...same.vars] };
  }
  const nulls = up ? `${sql} IS NULL OR ` : '';
  return {
    sql: `(${nulls}${sql} ${up ? '<' : '>'} ? OR (${sql} = ? AND id > ?))`,
    vars: [...(up ? vars : []), ...vars, value, ...vars, value, id],
  };
}
