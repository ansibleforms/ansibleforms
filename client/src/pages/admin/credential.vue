<script setup>
/******************************************************************/
/*                                                                */
/*  A credential's page (/settings/credentials/<id>), opened from    */
/*  the credentials' list : the steps of its dialog as tabs, the  */
/*  tab kept in the url -                                         */
/*    Details     its name and description                        */
/*    Type        what it is for (SSH, Git, LDAP, SSO ...)        */
/*    Login       where it connects (SSH, a database : the host   */
/*                and port, a database's type and name ; a user   */
/*                and password or an api one : an optional host   */
/*                and port handed to the playbook), its user      */
/*                and password (a CyberArk's AppID, client        */
/*                certificate and key ; an Entra ID one's tenant, */
/*                its secret or a certificate and key, for mail)  */
/*                ; the password masked : left empty kept, typed  */
/*                replaced ; an SSH one's private key and its     */
/*                passphrase, kept the same way                   */
/*    Store       where the user and password are kept : the app's*/
/*                database, or a secret store (not a CyberArk's)  */
/*  Test connection (a database), Delete and Save top right. A    */
/*  credential of the config seed is read only.                   */
/*                                                                */
/******************************************************************/
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Profile from '@/lib/Profile';
import TokenStorage from '@/lib/TokenStorage';
import Helpers from '@/lib/Helpers';
import { useAppStore } from '@/stores/app';
import {
  CREDENTIAL_TYPES,
  SERVER_CREDENTIAL_TYPES,
  needsServer,
  TOKEN_CREDENTIAL_TYPES,
  HOST_CREDENTIAL_TYPES,
  OPTIONAL_HOST_CREDENTIAL_TYPES,
  CREDENTIAL_SERVER_EXAMPLE,
  credentialLabels,
  secretRefText,
  entraAuthOptionList,
  sshAuthOptionList,
  awxAuthOptionList,
  gitAuthOptionList,
  smtpAuthOptionList,
  AWX_CREDENTIAL_TYPES,
  secretActionOptionList,
  signInOffered,
  keepSignInWritable,
  keepWritableStore,
} from '@/config/settings';
import { formRows, dynamicFormRows, joinRowsByLink } from '@/lib/formUseRows';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { useRouteTab } from '@/composables/useRouteTab';
import { ssoCallbackUrl, SSO_EXAMPLE_BASE } from '@/lib/ssoCallback';
import { useRecordSearch } from '@/composables/useRecordSearch';
import BsRadioChoice from '@/components/BsRadioChoice.vue';
import { isEnabled } from '@/lib/enabledRecords';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const authenticated = ref(false);
const loaded = ref(false);

// ─── the credential ───────────────────────────────────────────────────────────
const credentialId = computed(() => String(route.params.id || ''));
const credential = ref(null); // as saved
const edit = ref(null); // as edited
const secretStores = ref([]); // the stores a credential can read from
// what this page edits : the password has its own dialog ; a CyberArk's client key, and an SSH
// one's private key and its passphrase, are typed on the Login tab, left empty to keep the stored
// ones (or removed when it logs in with its password again)
const EDITED = [
  'name',
  'description',
  'credential_type',
  'user',
  'client_cert',
  'client_key',
  'entra_auth',
  'key_passphrase',
  'ssh_auth',
  'awx_auth',
  'git_auth',
  'smtp_auth',
  'with_host',
  'tenant_id',
  'issuer',
  'redirect_uri',
  'token_header',
  'secret_source',
  'secret_action',
  'secret_store',
  'secret_ref',
  'host',
  'port',
  'secure',
  'url',
  'ignore_certs',
  'ca_bundle',
  'db_type',
  'db_name',
  // on or off : at the end of its Details, written by Save
  'enabled',
];
const DB_TYPES = [
  { value: 'mysql', label: 'MySQL' },
  { value: 'mssql', label: 'MSSQL' },
  { value: 'postgres', label: 'PostgreSQL' },
  { value: 'oracle', label: 'Oracle' },
  { value: 'mongodb', label: 'MongoDB' },
];

/**
 * The fields of a credential as this page edits them : its type (from is_database for an old
 * one), where its secret is kept, the client key (an SSH one's private key) and the key's
 * passphrase always empty (the stored ones are never sent).
 *
 * Args:
 *   record (object): the credential.
 *
 * Returns:
 *   object: the edited fields.
 */
function editable(record) {
  return {
    name: record.name ?? '',
    description: record.description ?? '',
    credential_type: CREDENTIAL_TYPES.includes(record.credential_type)
      ? record.credential_type
      : record.is_database
        ? 'database'
        : 'userpass',
    user: record.user ?? '',
    client_cert: record.client_cert ?? '',
    client_key: '',
    // an Entra ID one : its client secret, or the certificate it keeps (mail through Microsoft 365)
    entra_auth: record.client_cert ? 'certificate' : 'secret',
    // an SSH one's passphrase, never sent back either
    key_passphrase: '',
    // an SSH one : its password, or the private key it keeps
    ssh_auth: record.client_key ? 'key' : 'password',
    // an AWX, AAP or Ascender one : a token, or the user it signs in as with its password
    awx_auth: record.user ? 'password' : 'token',
    // a git one : a token without a user, or the user it signs in as with its password
    git_auth: record.user ? 'password' : 'token',
    // an smtp one : a relay without a login, or the user it signs in as with its password
    smtp_auth: record.user ? 'password' : 'none',
    tenant_id: record.tenant_id ?? '',
    issuer: record.issuer ?? '',
    redirect_uri: record.redirect_uri ?? '',
    token_header: record.token_header ?? '',
    secret_source: record.secret_store ? 'store' : 'local',
    // in a secret store : point to what is there (as saved), or write a new secret on Save
    secret_action: 'point',
    // written to a store : replacing a secret there is asked each time, never remembered
    secret_overwrite: false,
    secret_store: record.secret_store ?? '',
    secret_ref: record.secret_ref ?? '',
    host: record.host ?? '',
    // a user and password or an api one : its host and port shown, once this is on
    with_host: !!String(record.host ?? '').trim(),
    port: record.port ?? '',
    secure: !!record.secure,
    url: record.url ?? '',
    ignore_certs: !!record.ignore_certs,
    ca_bundle: record.ca_bundle ?? '',
    db_type: record.db_type || 'mysql',
    db_name: record.db_name ?? '',
    // on for one from before the flag
    enabled: isEnabled(record),
    // a custom one : its type, its plain values, and the secret ones typed here (never sent back)
    custom_type: record.custom_type ?? '',
    inputs: { ...(record.inputs || {}) },
    secret_inputs: {},
  };
}

const managed = computed(() => !!credential.value?.managed);
// A credential a runner, a connection or a sign-in takes its address and secret from is an
// admin's to change, as the runner itself is (runner.vue) : the server refuses the others
// (controllers/v2/credential.controller.js assertMayChange). The kinds that carry the address
// of the one server they log in to, the sign-in kinds, and any credential a runner names.
const ADMIN_ONLY_TYPES = [
  'registry',
  'tracing',
  'signing_key',
  'rte',
  'awx',
  'aap',
  'ascender',
  'semaphore',
  'rundeck',
  'jenkins',
  'vault',
  'cyberark',
  'oidc',
  'entraid',
  'ldap',
];
const appStore = useAppStore();
const adminOnly = computed(() => {
  if (appStore.isAdmin || !credential.value) return false;
  if (ADMIN_ONLY_TYPES.includes(credential.value.credential_type)) return true;
  // a runner naming it, as its Used by tab lists (load)
  return users.value.some((u) => u.kind === 'runner' && u.credential === credential.value.name);
});
// read only : one of the config seed, or one only an admin changes
const readOnly = computed(() => managed.value || adminOnly.value);
// which secret it reads from a secret store (its store and its reference) : only an admin chooses
// or changes it, on any credential (the server refuses the others) ; a connections user may still
// turn a credential back to keeping its own password, which drops the reference
const secretRefLocked = computed(() => !appStore.isAdmin);
// the From a secret store choice, for who may not choose one : open only while it already reads one
const storeSourceLocked = computed(() => secretRefLocked.value && !credential.value?.secret_store);
const type = computed(() => edit.value?.credential_type);
const isCyberark = computed(() => type.value === 'cyberark');
// an Entra ID one signing in with a certificate (mail through Microsoft 365) : its certificate and
// key instead of its client secret
const isEntra = computed(() => type.value === 'entraid');
const entraCert = computed(() => isEntra.value && edit.value?.entra_auth === 'certificate');
// a certificate and its key asked : a CyberArk one's, an Entra ID one's with Certificate chosen
const hasClientKey = computed(() => isCyberark.value || entraCert.value);
// Secret or Certificate, each its label and a few words
const entraAuthOptions = computed(() => entraAuthOptionList(t));
// in a secret store : point to what is there, or write a new secret on Save
const secretActionOptions = computed(() => secretActionOptionList(t));
// an SSH one may log in with a private key (and its passphrase), kept in the app whatever reads
// its user and password ; whether one is stored (the api sends it masked)
const isSsh = computed(() => type.value === 'ssh');
const keyStored = computed(() => !!credential.value?.client_key);
// an SSH one logging in with a private key : its key and passphrase asked, not its password
const sshKey = computed(() => isSsh.value && edit.value?.ssh_auth === 'key');
const sshAuthOptions = computed(() => sshAuthOptionList(t));
const isDatabase = computed(() => type.value === 'database');
// a custom one : the fields of its credential type (the Designer's), as AppCredentialInputs reads them
const isCustom = computed(() => type.value === 'custom');
const customFields = ref([]);
// the secrets it has : left empty, each stays
const customStored = computed(() => Object.keys(credential.value?.secret_inputs || {}));
// its secrets typed here, those left empty out
const customTyped = computed(() =>
  Object.fromEntries(Object.entries(edit.value?.secret_inputs || {}).filter(([, v]) => v !== '')),
);
// changed : a value that is not the stored one, or a secret typed
const customChanged = computed(() => {
  if (!isCustom.value) return false;
  const was = credential.value?.inputs || {};
  const now = edit.value?.inputs || {};
  return (
    Object.keys(customTyped.value).length > 0 || Object.keys(now).some((k) => String(now[k]) !== String(was[k] ?? ''))
  );
});
// a secret store's login never comes from a secret store (it would read a store to find it) ; a
// custom one keeps its own values
const noStore = computed(() => ['cyberark', 'vault', 'custom'].includes(type.value));
// the type of the store the reference is in (vault, cyberark_ccp) ; '' while none is chosen
const chosenStoreType = computed(
  () => secretStores.value.find((s) => s.name && s.name === edit.value?.secret_store)?.type || '',
);
// read from a secret store : the user and password typed here are not kept
const fromStore = computed(
  () => !noStore.value && edit.value?.secret_source === 'store' && edit.value?.secret_action !== 'write',
);
// typed here and written to a secret store on Save (a new secret, or a new password for the one
// it reads) : the stores that allow writing only
const writesToStore = computed(
  () => !noStore.value && edit.value?.secret_source === 'store' && edit.value?.secret_action === 'write',
);
const storeChoices = computed(() =>
  writesToStore.value ? secretStores.value.filter((s) => !s.name || s.write_enabled) : secretStores.value,
);
// written to a secret store : a sign-in with no password (a private key, an smtp relay, a
// certificate) is set back to its password, and a store that does not allow writing (chosen while
// it pointed to a secret) is replaced by the only one that does, or cleared ; as the dialog does
watch(
  () => [
    writesToStore.value,
    type.value,
    edit.value?.ssh_auth,
    edit.value?.smtp_auth,
    edit.value?.entra_auth,
    edit.value?.secret_store,
    secretStores.value,
  ],
  () => {
    if (!edit.value) return;
    keepSignInWritable(edit.value, writesToStore.value);
    keepWritableStore(edit.value, secretStores.value, writesToStore.value);
  },
);
/**
 * Whether a sign-in choice is offered : written to a secret store, only one with a password
 * (signInOffered).
 *
 * Args:
 *   key (string): the sign-in field (ssh_auth, smtp_auth, entra_auth).
 *   opt (object): the choice ({ value, label, hint }).
 *
 * Returns:
 *   boolean: true when the choice is offered.
 */
const signInShown = (key, opt) => signInOffered(key, opt.value, writesToStore.value);
// a Vault, an RTE, a Semaphore and a Rundeck log in with a token only : no user
// an AWX, AAP or Ascender one : what it signs in with, a token or a user and its password
const isAwx = computed(() => AWX_CREDENTIAL_TYPES.includes(type.value));
const awxAuthOptions = computed(() => awxAuthOptionList(t));
// a user to type : not for the types that sign in with a token only, nor an AWX one with a token
const hasUser = computed(
  () =>
    !TOKEN_CREDENTIAL_TYPES.includes(type.value) &&
    !isCustom.value &&
    !(isAwx.value && edit.value?.awx_auth !== 'password') &&
    !(type.value === 'smtp' && edit.value?.smtp_auth === 'none') &&
    !(type.value === 'git' && edit.value?.git_auth !== 'password'),
);
// what is read from its secret store : a tracing one's user is typed all the same
const fromStoreNote = computed(() =>
  t(type.value === 'tracing' ? 'settings.credentials.tokenFromStore' : 'settings.credentials.loginFromStore'),
);
// what the user is, for the types where its label doesn't say
const userHelp = computed(() => {
  if (isCyberark.value) return t('settings.secretStores.appIdHelp');
  return type.value === 'tracing' ? t('settings.credentials.tracingUserHelp') : '';
});
// the types in the order of their names, in the language shown, as the dialog's
const sortedTypes = computed(() =>
  [...CREDENTIAL_TYPES].sort((a, b) =>
    t(`settings.credentials.type_${a}`).localeCompare(t(`settings.credentials.type_${b}`)),
  ),
);
// what its fields are called for its type
const labels = computed(() => credentialLabels(t, type.value, edit.value?.awx_auth, edit.value?.git_auth));
// a git one : what its user signs in with, a token or its password
const isGit = computed(() => type.value === 'git');
const gitAuthOptions = computed(() => gitAuthOptionList(t));
// an smtp one : a relay without a login, or a user and its password
const smtpAuthOptions = computed(() => smtpAuthOptionList(t));
const smtpRelay = computed(() => type.value === 'smtp' && edit.value?.smtp_auth === 'none');
// what its type chooses to sign in with : an SSH one's password or key, an smtp one's relay or
// login, an Entra ID one's secret or certificate, an AWX, AAP, Ascender or git one's token or
// password ; '' for the others (one way only)
const SIGN_IN_FIELD = {
  ssh: 'ssh_auth',
  smtp: 'smtp_auth',
  entraid: 'entra_auth',
  awx: 'awx_auth',
  aap: 'awx_auth',
  ascender: 'awx_auth',
  git: 'git_auth',
};
// its sign-in changed from the one stored (Private key to Password, No login to Login, Certificate
// to Secret, a token to a password) : nothing stored is its new secret, so it is asked, never
// kept from before (a token is no password, a key no secret)
const signInChanged = computed(() => {
  const key = SIGN_IN_FIELD[type.value];
  if (!key || !credential.value || !edit.value) return false;
  return edit.value[key] !== editable(credential.value)[key];
});
// its password (a secret, a token) typed here : not read from a store, nor replaced by a key
// an Entra ID one signing in with a certificate : its client secret still, optional, for the SSO
// sign-in (which always signs in with the secret ; mail uses the certificate)
const passwordShown = computed(
  () =>
    !fromStore.value &&
    !isCustom.value &&
    (!hasClientKey.value || entraCert.value) &&
    !sshKey.value &&
    !smtpRelay.value,
);
// the sign-in changed : the new password needed (marked required, Save asks for it) ; an Entra ID
// one changed to Certificate : its certificate and key
const passwordRequired = computed(() => passwordShown.value && signInChanged.value && !entraCert.value);
const clientKeyRequired = computed(() => entraCert.value && signInChanged.value);
const dirty = computed(
  () =>
    !!credential.value &&
    (EDITED.some((k) => String(edit.value[k] ?? '') !== String(editable(credential.value)[k] ?? '')) ||
      customChanged.value ||
      !!newPassword.value),
);
// leaving with the credential changed and unsaved asks first
useUnsavedGuard(dirty, () => save());

/**
 * Loads the credential and the secret stores it can read from.
 */
async function load() {
  const auth = TokenStorage.getAuthentication();
  try {
    const res = await axios.get(`/api/v2/credential/${encodeURIComponent(credentialId.value)}`, auth);
    const record = res.data.records ? res.data.records[0] : res.data;
    credential.value = record?.id ? record : null;
    edit.value = credential.value ? editable(record) : null;
  } catch {
    credential.value = null;
  }
  const [
    stores,
    mails,
    repos,
    directories,
    providers,
    chat,
    runners,
    databases,
    registries,
    collectors,
    forms,
    workflows,
  ] = await Promise.all([
    axios.get('/api/v2/secretstore/', auth).catch(() => null),
    axios.get('/api/v2/notificationchannel/', auth).catch(() => null),
    axios.get('/api/v2/repository/', auth).catch(() => null),
    axios.get('/api/v2/ldapdirectory/', auth).catch(() => null),
    axios.get('/api/v2/oauth2/', auth).catch(() => null),
    axios.get('/api/v2/chatsettings/', auth).catch(() => null),
    axios.get('/api/v2/runner/', auth).catch(() => null),
    axios.get('/api/v2/database/', auth).catch(() => null),
    axios.get('/api/v2/registry/', auth).catch(() => null),
    axios.get('/api/v2/tracecollector/', auth).catch(() => null),
    axios.get('/api/v2/config/formscredentials', auth).catch(() => null),
    axios.get('/api/v2/config/workflowscredentials', auth).catch(() => null),
  ]);
  // with their type : the reference's example and help follow the store chosen (a Vault path, a
  // CyberArk account)
  // and whether each allows writing : Write to a key lists only those
  secretStores.value = [
    { name: '' },
    ...(stores?.data?.records || []).map((s) => ({
      name: s.name,
      type: s.type,
      write_enabled: !!Number(s.write_enabled),
    })),
  ];
  // what names a credential : a secret store (its token or login), a notification channel (a
  // mail server's smtp login, a bot's or a webhook's token), a repository (its git login), an LDAP
  // directory (its bind account), an SSO provider (its client), a runner (its token or login), a
  // database of Connections > Databases (its connection), a registry of Connections > Registries
  // (its login), a trace collector (its token), the chat assistant (its key), a form (in
  // its yaml) and a workflow of the designer (its nodes) : one row per credential a form or a
  // workflow names, where it names it ; the Used by tab keeps those naming this one
  users.value = [
    ...(stores?.data?.records || []).map((r) => ({ ...r, kind: 'secretStore', to: `/settings/secret-stores/${r.id}` })),
    ...(mails?.data?.records || []).map((r) => ({
      ...r,
      kind: 'notificationChannel',
      to: `/settings/notifications/${r.id}`,
    })),
    ...(repos?.data?.records || []).map((r) => ({ ...r, kind: 'repository', to: `/settings/repositories/${r.id}` })),
    ...(directories?.data?.records || []).map((r) => ({ ...r, kind: 'ldapDirectory', to: `/settings/ldap/${r.id}` })),
    ...(providers?.data?.records || []).map((r) => ({ ...r, kind: 'ssoProvider', to: `/settings/sso/${r.id}` })),
    ...(runners?.data?.records || []).map((r) => ({ ...r, kind: 'runner', to: `/settings/runners/${r.id}` })),
    ...(databases?.data?.records || []).map((r) => ({ ...r, kind: 'database', to: `/settings/databases/${r.id}` })),
    ...(registries?.data?.records || []).map((r) => ({ ...r, kind: 'registry', to: `/settings/registries/${r.id}` })),
    ...(collectors?.data?.records || []).map((r) => ({
      ...r,
      kind: 'traceCollector',
      to: `/settings/tracing/${r.id}`,
    })),
    ...(chat?.data?.credential
      ? [{ name: t('sidebar.chat'), credential: chat.data.credential, kind: 'chat', to: '/settings/chat' }]
      : []),
    ...formRows(forms?.data?.records || []),
    ...formRows(workflows?.data?.records || [], 'workflow'),
  ];
  dynamicForms.value = (forms?.data?.records || []).filter((f) => f.dynamic?.length);
  loaded.value = true;
}

/**
 * Saves fields of the credential.
 *
 * Args:
 *   data (object): the fields.
 *
 * Returns:
 *   Promise<boolean>: whether they were saved.
 */
async function update(data) {
  try {
    await axios.put(`/api/v2/credential/${encodeURIComponent(credentialId.value)}`, data);
    return true;
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
    return false;
  }
}

// ─── Used by ──────────────────────────────────────────────────────────────────
// the secret stores, notification channels, repositories, LDAP directories, SSO providers,
// runners, the chat assistant, the forms and the designer's workflows that name the credential (a
// channel as its login or its token, a CyberArk store as its PVWA API user too) ; a row opens it
const users = ref([]);
// the forms that build a credential's name when they run ($(field) in it) : they may use this one
// when its name fits their pattern
const dynamicForms = ref([]);

// what names it, and the forms whose built name fits it (#1620) : rows of the same table, counted
// in the tab's badge, a form doing both one row
const usedBy = computed(() =>
  credential.value
    ? joinRowsByLink([
        ...users.value.filter((u) =>
          [u.credential, u.token_credential, u.pvwa_credential].includes(credential.value.name),
        ),
        ...dynamicFormRows(dynamicForms.value, credential.value.name),
      ])
    : [],
);
const usedByColumns = computed(() => [
  { key: 'name', label: t('settings.fields.name') },
  { key: 'type', label: t('settings.linked.type'), value: (u) => t(`settings.linked.${u.kind}`) },
  { key: 'description', label: t('settings.fields.description') },
  // where a form names it ; the other records name it in their own credential field
  { key: 'how', label: t('settings.linked.usesItAs'), value: (u) => u.how || '' },
]);

// ─── tabs ─────────────────────────────────────────────────────────────────────
// the dialog's steps : Store not for a CyberArk's ; then what uses it. Where an SSH or a database
// credential connects is in its Login tab, with its user and password
const tabs = computed(() =>
  [
    { key: 'details', label: t('settings.common.tabDetails'), icon: 'sliders' },
    { key: 'type', label: t('settings.credentials.stepType'), icon: 'shapes' },
    // a custom one's are its type's fields, not always a login
    isCustom.value
      ? { key: 'login', label: t('designer.credentialTypes.fields'), icon: 'list' }
      : { key: 'login', label: t('settings.credentials.stepLogin'), icon: 'user' },
    !noStore.value && { key: 'store', label: t('settings.credentials.stepStore'), icon: 'vault' },
    { key: 'used-by', label: t('settings.linked.usedBy'), icon: 'link', count: usedBy.value.length },
  ].filter(Boolean),
);
const { activeTab, tabLink } = useRouteTab('details', (key) =>
  ['details', 'type', 'login', 'store', 'connection', 'used-by'].includes(key),
);
// a tab the type does not have (Store of a CyberArk credential) : its first ; the Connection tab of
// before (a link kept) is the Login tab now
const shownTab = computed(() => {
  const key = activeTab.value === 'connection' ? 'login' : activeTab.value;
  return tabs.value.some((x) => x.key === key) ? key : 'details';
});
// an SSH, a database or an smtp credential connects somewhere : its host and port in its Login
// tab (an smtp one's the mail server, and its TLS)
// an ldap one's its directory's servers (in failover order), TLS and certificates
// a user and password or an api one : an optional host and port, handed to the playbook and the
// expressions with the credential (issue #1326)
const hasConnection = computed(() => HOST_CREDENTIAL_TYPES.includes(type.value));
const optionalHost = computed(() => OPTIONAL_HOST_CREDENTIAL_TYPES.includes(type.value));
const isSmtp = computed(() => type.value === 'smtp');
const isLdap = computed(() => type.value === 'ldap');
/**
 * TLS turned on or off : an ldap one's standard port follows it (389 plain, 636 with TLS), as the
 * directory's page did.
 */
function onTlsSwitch() {
  if (!isLdap.value) return;
  const port = Number(edit.value.port);
  if (!edit.value.port || port === 389 || port === 636) edit.value.port = edit.value.secure ? 636 : 389;
}
// an api, userpass or cyberark one : the one server it logs in to (a Vault, a CyberArk, a runner),
// optional, and its TLS once it has one
const hasServer = computed(() => SERVER_CREDENTIAL_TYPES.includes(type.value));
const serverTls = computed(() => hasServer.value && !!String(edit.value?.url || '').trim());
// an ldap one's servers' certificates : checked against these unless told not to
const ldapCerts = computed(() => isLdap.value && edit.value?.secure && !edit.value?.ignore_certs);
// an Entra ID or Open ID one : the app registration of an SSO provider, its redirect URL too
const isSso = computed(() => ['entraid', 'oidc'].includes(type.value));
// the redirect URL it gets when left empty : the app's address (Settings > URL) and the callback
const appUrl = ref('');
const defaultRedirect = computed(
  () => ssoCallbackUrl(type.value, appUrl.value) || ssoCallbackUrl(type.value, SSO_EXAMPLE_BASE),
);

// the title : Credentials › <name>, each step a link
const pageCrumbs = computed(() => [
  { title: t('sidebar.credentials'), icon: 'lock', to: '/settings/credentials' },
  {
    title: credential.value?.name || (loaded.value ? credentialId.value : null),
    icon: 'lock',
    to: `/settings/credentials/${credentialId.value}`,
  },
]);
// and the open tab last, as every page in tabs names it : Users › admin › Groups
const crumbs = computed(() => {
  const tab = tabs.value.find((x) => x.key === shownTab.value);
  return tab ? [...pageCrumbs.value, { title: tab.label, icon: tab.icon, to: tabLink(tab.key) }] : pageCrumbs.value;
});

// ─── actions ──────────────────────────────────────────────────────────────────
/**
 * Saves the fields of every tab, as the dialog saves them : read from a secret store, no user
 * and password are kept ; kept in the app's database, no secret store.
 */
async function save() {
  const e = edit.value;
  if (!e.name.trim()) {
    toast.warning(t('settings.credentials.fieldsRequired'));
    return;
  }
  const data = {
    name: e.name.trim(),
    description: e.description.trim(),
    enabled: e.enabled ? 1 : 0,
    credential_type: e.credential_type,
    // a user and password or an api one with its switch off : none
    host: hasConnection.value && (!optionalHost.value || e.with_host) ? e.host.trim() : '',
    port:
      hasConnection.value && (!optionalHost.value || e.with_host) && String(e.port ?? '').trim() !== '' ? e.port : null,
    // an api, userpass or cyberark one's server
    url: hasServer.value ? e.url.trim() : '',
    // an ldap one's, or a server's : certificates not checked, the CA bundle (an ldap one's client
    // certificate below)
    ignore_certs: (isLdap.value || serverTls.value) && e.ignore_certs ? 1 : 0,
    ca_bundle: isLdap.value || (serverTls.value && !e.ignore_certs) ? e.ca_bundle : '',
    // an smtp or an ldap one's TLS
    secure: ['smtp', 'ldap'].includes(e.credential_type) && e.secure ? 1 : 0,
    db_type: isDatabase.value ? e.db_type : '',
    db_name: isDatabase.value ? e.db_name.trim() : '',
  };
  // an Entra ID one's tenant, an Open ID one's issuer, and their redirect URL (empty : the app's
  // address and the callback path) : the provider's settings, kept here wherever its client id and
  // secret are (read from a store too)
  data.tenant_id = e.credential_type === 'entraid' ? e.tenant_id.trim() : '';
  data.issuer = e.credential_type === 'oidc' ? e.issuer.trim() : '';
  data.redirect_uri = isSso.value ? e.redirect_uri.trim() : '';
  // the header a tracing one's token is sent in (empty : Authorization)
  data.token_header = e.credential_type === 'tracing' ? e.token_header.trim() : '';
  // its sign-in changed (Private key to Password, No login to Login, Certificate to Secret, a token
  // to a password) : nothing stored is its new secret, so it is typed, never kept from before
  if (passwordRequired.value && !newPassword.value) {
    toast.warning(t('settings.credentials.signInSecretRequired', { field: passwordLabel.value }));
    return;
  }
  if (clientKeyRequired.value && (!e.client_cert.trim() || !e.client_key.trim())) {
    const missing = e.client_cert.trim() ? t('settings.secretStores.clientKey') : t('settings.fields.certificate');
    toast.warning(t('settings.credentials.signInSecretRequired', { field: missing }));
    return;
  }
  if (fromStore.value) {
    Object.assign(data, { secret_store: e.secret_store, secret_ref: e.secret_ref.trim() });
    // a tracing one's user stays on the credential, wherever its token is
    if (type.value === 'tracing') data.user = e.user.trim();
  } else if (writesToStore.value) {
    // written to the store by the server, which then keeps the reference only
    Object.assign(data, {
      secret_store: e.secret_store,
      secret_ref: e.secret_ref.trim(),
      user: hasUser.value ? e.user.trim() : '',
      password: newPassword.value,
      secret_write: true,
      secret_overwrite: !!e.secret_overwrite,
    });
  } else {
    Object.assign(data, { secret_store: '', secret_ref: '', user: hasUser.value ? e.user.trim() : '' });
    // its new password, typed in its Login tab
    // an Entra ID one with a certificate : its optional client secret, for the SSO sign-in
    if (newPassword.value && (!hasClientKey.value || entraCert.value)) data.password = newPassword.value;
  }
  // a custom one's values : a secret only when typed (the stored ones stay)
  if (isCustom.value) Object.assign(data, { inputs: e.inputs, secret_inputs: customTyped.value });
  // an ldap one's client certificate, checked by its servers
  if (isLdap.value) data.client_cert = e.client_cert;
  if (hasClientKey.value) {
    data.client_cert = e.client_cert;
    // left empty, the stored key stays
    if (e.client_key.trim()) data.client_key = e.client_key;
  } else if (isEntra.value && credential.value?.client_cert) {
    // an Entra ID one back to its secret : its certificate and key dropped
    data.client_cert = '';
    data.client_key = null;
  }
  // a git one with a token : no user kept ; with a password, the user it signs in as
  if (type.value === 'git' && e.git_auth !== 'password') {
    data.user = '';
  } else if (type.value === 'git' && !e.user.trim()) {
    toast.warning(t('settings.credentials.smtpUserRequired'));
    return;
  }
  // an smtp relay : no login kept ; with a password, the user it signs in as
  if (type.value === 'smtp' && e.smtp_auth === 'none') {
    data.user = '';
    data.password = null;
  } else if (type.value === 'smtp' && !e.user.trim()) {
    toast.warning(t('settings.credentials.smtpUserRequired'));
    return;
  }
  // an AWX, AAP or Ascender one signing in with a password : the user it signs in as
  if (isAwx.value && e.awx_auth === 'password' && !e.user.trim()) {
    toast.warning(t('settings.credentials.awxUserRequired'));
    return;
  }
  // an SSH one logs in with its password or with a private key, never both : a key chosen drops
  // its password, the password chosen drops the stored key and passphrase ; left empty, the
  // stored key and passphrase stay
  if (isSsh.value) {
    if (e.ssh_auth === 'key') {
      // Step 1 : a key to log in with : typed, or the one stored
      if (!e.client_key.trim() && !keyStored.value) {
        toast.warning(t('settings.credentials.privateKeyRequired'));
        return;
      }
      // a new key pasted : its passphrase typed, or none (an empty one cleared, so the old key's
      // passphrase never stays with a key that has none) ; the stored key : left empty, the
      // stored passphrase stays
      if (e.client_key.trim()) {
        data.client_key = e.client_key;
        data.key_passphrase = e.key_passphrase || null;
      } else if (e.key_passphrase) data.key_passphrase = e.key_passphrase;
      // Step 2 : no password kept beside it
      data.password = null;
    } else if (keyStored.value) {
      data.client_key = null;
      data.key_passphrase = null;
    }
  }
  if (await update(data)) {
    toast.success(t('settings.common.nameUpdated', { name: data.name }));
    newPassword.value = '';
    await load();
  }
}

// Test connection : a database credential, one at a time
const testing = ref(false);

/**
 * Logs in to the database with the credential, and says how it went.
 */
async function testConnection() {
  testing.value = true;
  try {
    const result = await axios.get(`/api/v2/credential/testdb/${encodeURIComponent(credentialId.value)}`);
    toast.success(result.data.message);
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, t('admin.connectionFailed')));
  } finally {
    testing.value = false;
  }
}

// its password, typed in its Login tab ; empty, the stored one is kept
const newPassword = ref('');
// the user and the password as its type names them : an LDAP one's bind DN and password, an SSO
// one's (Entra ID, Open ID) client id and secret, a CyberArk one's AppID
const userLabel = computed(() => labels.value.user || t('settings.fields.user'));
const passwordLabel = computed(() => labels.value.password || t('settings.fields.password'));
// what its password says : left empty, the stored one is kept ; not once its sign-in changed
// (nothing stored to keep : it is needed)
const passwordHelp = computed(() => {
  // an Entra ID one with a certificate : the secret only for the SSO sign-in
  const own = entraCert.value ? t('settings.credentials.entraCertSecretHelp') : labels.value.passwordHelp || '';
  if (passwordRequired.value) return own;
  // called what its label calls it
  const secret = ['entraid', 'oidc'].includes(type.value);
  const token = [t('settings.fields.token'), t('settings.credentials.apiToken')].includes(passwordLabel.value);
  const keep = t(`settings.common.${secret ? 'secretKeep' : token ? 'tokenKeep' : 'passwordKeep'}`);
  return own ? `${own} ${keep}` : keep;
});
// what a client key says : left empty, the stored one is kept ; an Entra ID one changed to
// Certificate has none stored, so what it is
const clientKeyHelp = computed(() =>
  clientKeyRequired.value ? t('settings.secretStores.clientKeyHelp') : t('settings.credentials.clientKeyKeep'),
);
// what an SSH one's passphrase says : left empty, the stored one is kept while its key is ; a new
// key pasted takes the passphrase typed, or none
const keepsPassphrase = computed(() => keyStored.value && !String(edit.value?.client_key ?? '').trim());

// ─── search ───────────────────────────────────────────────────────────────────
// A word typed in the title line's search narrows every tab at once, as Settings > General's :
// the fields of Details, Type, Login and Store whose label or help has it (a type or a store
// option by its name and grey words), what uses it with it in one of its cells (AppLinkedTable's
// search), each under its tab's name, the tabs set aside meanwhile.
const { search, searching, matchingKeys, tableMatches, shownTabs, tabShown, searchHead } = useRecordSearch({
  tabs: () => tabs.value,
  activeTab: () => shownTab.value,
  tabMatch: (key) => (key === 'used-by' ? usedByMatch.value : fieldsMatch(key)),
});
// each tab's fields : [key, label, help], only those its type shows (as the template's v-if)
const tabFields = computed(() => {
  const e = edit.value || {};
  const conn = hasConnection.value;
  const typed = !fromStore.value;
  return {
    details: [
      ['name', t('settings.fields.name')],
      ['description', t('settings.fields.description')],
      ['enabled', t('settings.common.enabled'), t('settings.credentials.enabledHelp')],
    ],
    type: [
      ...sortedTypes.value.map((kind) => [
        `type-${kind}`,
        t(`settings.credentials.type_${kind}`),
        t(`settings.credentials.type_${kind}Hint`),
      ]),
      isCustom.value && ['custom_type', t('settings.credentials.customType'), e.custom_type],
    ].filter(Boolean),
    login: [
      ...(isCustom.value ? customFields.value.map((f) => [`custom-${f.id}`, f.label || f.id, f.help_text || '']) : []),
      conn && isDatabase.value && ['db_type', t('settings.credentials.databaseType')],
      conn && isLdap.value && ['servers', t('settings.ldap.servers'), t('settings.ldap.serversHelp')],
      conn &&
        !isLdap.value &&
        !optionalHost.value && [
          'host',
          isSmtp.value ? t('settings.mail.mailServer') : t('settings.fields.host'),
          isSmtp.value
            ? t('settings.mail.mailServerHelp')
            : optionalHost.value
              ? t('settings.credentials.optionalHostHelp')
              : '',
        ],
      conn &&
        !optionalHost.value && [
          'port',
          isSmtp.value ? t('settings.mail.mailPort') : t('settings.fields.port'),
          isSmtp.value
            ? t('settings.mail.mailPortHelp')
            : optionalHost.value
              ? t('settings.credentials.optionalPortHelp')
              : '',
        ],
      conn &&
        (isSmtp.value || isLdap.value) && [
          'tls',
          isLdap.value ? t('settings.ldap.enableTls') : t('settings.mail.useTls'),
          isLdap.value ? t('settings.ldap.enableTlsDesc') : t('settings.mail.useTlsHelp'),
        ],
      conn &&
        isLdap.value &&
        e.secure && ['ldap_ignore_certs', t('settings.ldap.ignoreCerts'), t('settings.ldap.ignoreCertsDesc')],
      conn && ldapCerts.value && ['ldap_client_cert', t('settings.fields.certificate')],
      conn && ldapCerts.value && ['ldap_ca_bundle', t('settings.fields.caBundle')],
      conn && isDatabase.value && ['db_name', t('settings.credentials.database')],
      hasServer.value && ['url', t('settings.credentials.server'), labels.value.serverHelp],
      serverTls.value && ['skip_verify', t('settings.runners.skipVerify')],
      serverTls.value &&
        !e.ignore_certs && ['ca_bundle', t('settings.fields.caBundle'), t('settings.secretStores.caBundleHelp')],
      !typed && ['from_store', fromStoreNote.value],
      e.credential_type === 'entraid' && ['tenant_id', t('settings.oauth2.tenantId')],
      e.credential_type === 'oidc' && ['issuer', t('settings.oauth2.issuer')],
      isSso.value && ['redirect_uri', t('settings.oauth2.redirectUrl'), t('settings.oauth2.redirectHelp')],
      e.credential_type === 'tracing' && [
        'token_header',
        t('settings.credentials.tokenHeader'),
        t('settings.credentials.tokenHeaderHelp'),
      ],
      ...(typed && type.value === 'smtp'
        ? smtpAuthOptions.value.map((opt) => [`smtp_auth-${opt.value}`, opt.label, opt.hint])
        : []),
      ...(typed && isGit.value
        ? gitAuthOptions.value.map((opt) => [`git_auth-${opt.value}`, opt.label, opt.hint])
        : []),
      ...(typed && isAwx.value
        ? awxAuthOptions.value.map((opt) => [`awx_auth-${opt.value}`, opt.label, opt.hint])
        : []),
      (typed || type.value === 'tracing') && hasUser.value && ['user', userLabel.value, userHelp.value],
      ...(isEntra.value ? entraAuthOptions.value.map((opt) => [`entra_auth-${opt.value}`, opt.label, opt.hint]) : []),
      hasClientKey.value && [
        'client_cert',
        isEntra.value ? t('settings.fields.certificate') : t('settings.secretStores.clientCert'),
        isEntra.value ? t('settings.credentials.entraCertHelp') : t('settings.secretStores.clientCertHelp'),
      ],
      hasClientKey.value && ['client_key', t('settings.secretStores.clientKey'), clientKeyHelp.value],
      optionalHost.value && [
        'with_host',
        t('settings.credentials.addHostPort'),
        t('settings.credentials.addHostPortHelp'),
      ],
      optionalHost.value && e.with_host && ['host', t('settings.fields.host'), ''],
      optionalHost.value && e.with_host && ['port', t('settings.fields.port'), ''],
      ...(isSsh.value ? sshAuthOptions.value.map((opt) => [`ssh_auth-${opt.value}`, opt.label, opt.hint]) : []),
      passwordShown.value && ['password', passwordLabel.value, passwordHelp.value],
      // an SSH one's private key and its passphrase, when it logs in with one
      sshKey.value && [
        'private_key',
        t('settings.credentials.privateKey'),
        keyStored.value ? t('settings.credentials.privateKeyKeep') : t('settings.credentials.privateKeyHelp'),
      ],
      sshKey.value && [
        'key_passphrase',
        t('settings.credentials.keyPassphrase'),
        keepsPassphrase.value
          ? t('settings.credentials.keyPassphraseKeep')
          : t('settings.credentials.keyPassphraseHelp'),
      ],
    ].filter(Boolean),
    store: [
      ['source-local', t('settings.credentials.secretLocal'), t('settings.credentials.secretLocalHint')],
      ['source-store', t('settings.credentials.secretFromStore'), t('settings.credentials.secretFromStoreHint')],
      fromStore.value && [
        'secret_store',
        t('settings.credentials.secretStore'),
        t('settings.credentials.secretStoreHelp'),
      ],
      // what to read in the store : only once a store is chosen
      fromStore.value &&
        edit.value?.secret_store && [
          'secret_ref',
          t('settings.credentials.secretRef'),
          secretRefText(t, chosenStoreType.value, 'help'),
        ],
    ].filter(Boolean),
  };
});
// the fields shown : those of a tab shown whose label or help has the text
const shownFields = computed(() => matchingKeys(Object.values(tabFields.value).flat()));
const fieldShown = (key) => shownFields.value.includes(key);
// a tab of fields with one of them shown
const fieldsMatch = (key) => (tabFields.value[key] || []).some(([k]) => fieldShown(k));
// a row of Used by with the text in one of the cells its table shows (lib/recordSearch.js)
const usedByMatch = computed(() => tableMatches(usedBy.value, usedByColumns.value));

// Delete asks first
const confirmDelete = ref(false);

/**
 * Deletes the credential, then goes back to the credentials.
 */
async function deleteCredential() {
  confirmDelete.value = false;
  try {
    const name = credential.value?.name;
    await axios.delete(`/api/v2/credential/${encodeURIComponent(credentialId.value)}`);
    credential.value = null;
    toast.success(t('settings.common.nameDeleted', { name }));
    router.push('/settings/credentials');
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
  }
}

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
  if (!authenticated.value) return;
  await load();
  // the app's address : an SSO credential's redirect URL when left empty
  axios
    .get('/api/v2/settings')
    .then((res) => (appUrl.value = res.data?.url || ''))
    .catch(() => {});
});
</script>
<template>
  <BsModal v-if="confirmDelete" size="md" @close="confirmDelete = false" icon="trash">
    <template #title> {{ t('common.delete') }} {{ credential?.name }} </template>
    <template #default>
      <p class="mb-0 fs-6 user-select-none">
        <i18n-t keypath="settings.common.deleteConfirm" scope="global">
          <template #name
            ><strong>{{ credential?.name }}</strong></template
          >
        </i18n-t>
      </p>
    </template>
    <template #footer>
      <BsButton icon="trash" @click="deleteCredential()">{{ t('common.delete') }}</BsButton>
    </template>
  </BsModal>
  <AppSettingsPage>
    <AppSettings
      v-if="authenticated && (loaded || credential)"
      icon="lock"
      :title="credential?.name || credentialId"
      :crumbs="crumbs"
      :description="t('settings.credentials.description')"
    >
      <!-- narrows every tab at once ; the search box of the other pages -->
      <template v-if="credential" #headerActions>
        <BsSearch v-model="search" />
      </template>
      <template v-if="credential && !searching" #tabs>
        <ul class="nav nav-tabs mb-0">
          <li v-for="tab in tabs" :key="tab.key" class="nav-item">
            <a class="nav-link" :class="{ active: shownTab === tab.key }" href="#" @click.prevent="activeTab = tab.key">
              <FaIcon :icon="tab.icon" class="me-1" />
              {{ tab.label }}
              <span v-if="tab.count !== undefined" class="badge af-tab-count ms-1">{{ tab.count }}</span>
            </a>
          </li>
        </ul>
      </template>
      <template #default>
        <div v-if="loaded && !credential" class="empty-state">
          <FaIcon icon="lock" class="empty-state-icon" />
          <span>{{ t('settings.credentials.notFound', { id: credentialId }) }}</span>
        </div>
        <div
          v-if="credential && edit && ['details', 'type', 'login', 'store'].some(tabShown)"
          class="af-credential-tab"
        >
          <!-- a credential of the config seed : read only here -->
          <div v-if="managed" class="alert alert-secondary py-2">
            <FaIcon icon="lock" class="me-2" />{{ t('settings.common.seedManagedNotice') }}
          </div>
          <!-- one only an admin changes : read only for the others -->
          <div v-else-if="adminOnly" class="alert alert-secondary py-2">
            <FaIcon icon="lock" class="me-2" />{{ t('settings.credentials.adminOnlyNotice') }}
          </div>
          <fieldset :disabled="readOnly">
            <!-- Details : what it is called -->
            <template v-if="tabShown('details')">
              <template v-if="searching && searchHead('details')">
                <hr v-if="!searchHead('details').first" class="mt-4 mb-0 af-search-line" />
                <h6
                  class="fw-bold text-body-secondary af-search-tab"
                  :class="{ 'af-search-first': searchHead('details').first }"
                >
                  <FaIcon :icon="searchHead('details').tab.icon" class="me-1" />{{ searchHead('details').tab.label }}
                </h6>
              </template>
              <BsInput
                class="af-credential-field"
                v-model="edit.name"
                v-show="fieldShown('name')"
                icon="heading"
                :isFloating="false"
                :required="true"
                :label="t('settings.fields.name')"
              />
              <BsInput
                class="af-credential-field"
                v-model="edit.description"
                v-show="fieldShown('description')"
                icon="info-circle"
                :isFloating="false"
                :label="t('settings.fields.description')"
              />
              <!-- on or off, last : turned off, it is resolved for no use ; written by Save -->
              <AppEnabledSwitch
                v-show="fieldShown('enabled')"
                id="af-credential-enabled"
                v-model="edit.enabled"
                :help="t('settings.credentials.enabledHelp')"
                :disabled="readOnly"
              />
            </template>
            <!-- Type : what it is for, each its label and a few grey words ; set when it was made (what
                 uses it expects it) -->
            <template v-if="tabShown('type')">
              <template v-if="searching && searchHead('type')">
                <hr v-if="!searchHead('type').first" class="mt-4 mb-0 af-search-line" />
                <h6
                  class="fw-bold text-body-secondary af-search-tab"
                  :class="{ 'af-search-first': searchHead('type').first }"
                >
                  <FaIcon :icon="searchHead('type').tab.icon" class="me-1" />{{ searchHead('type').tab.label }}
                </h6>
              </template>
              <AppTypeOptions
                :options="
                  sortedTypes.map((kind) => ({
                    value: kind,
                    label: t(`settings.credentials.type_${kind}`),
                    hint: t(`settings.credentials.type_${kind}Hint`),
                  }))
                "
                :selected="edit.credential_type"
                name="credential-type"
                :shown="(kind) => fieldShown(`type-${kind}`)"
              />
              <!-- a custom one : the credential type it was made from, which it keeps -->
              <BsInput
                v-if="isCustom"
                class="af-credential-field mt-3"
                :modelValue="edit.custom_type"
                v-show="fieldShown('custom_type')"
                icon="id-card"
                :readonly="true"
                :isFloating="false"
                :label="t('settings.credentials.customType')"
              />
            </template>
            <!-- Login : its user (read from a store : nothing here) ; a CyberArk's AppID,
               client certificate and key -->
            <template v-if="tabShown('login')">
              <template v-if="searching && searchHead('login')">
                <hr v-if="!searchHead('login').first" class="mt-4 mb-0 af-search-line" />
                <h6
                  class="fw-bold text-body-secondary af-search-tab"
                  :class="{ 'af-search-first': searchHead('login').first }"
                >
                  <FaIcon :icon="searchHead('login').tab.icon" class="me-1" />{{ searchHead('login').tab.label }}
                </h6>
              </template>
              <!-- a custom one : the fields of its credential type -->
              <AppCredentialInputs
                v-if="isCustom"
                :typeName="edit.custom_type"
                v-model:inputs="edit.inputs"
                v-model:secrets="edit.secret_inputs"
                :stored="customStored"
                :disabled="readOnly"
                :shown="(f) => fieldShown(`custom-${f.id}`)"
                @fields="(list) => (customFields = list)"
              />
              <!-- where it connects (SSH, a database, a mail server) : a database's type, the host
                   and port, a database's name, a mail server's TLS ; a user and password or an api
                   one's optional host and port ; then the user and password -->
              <template v-if="hasConnection">
                <BsInput
                  v-if="isDatabase"
                  class="af-credential-field"
                  v-model="edit.db_type"
                  v-show="fieldShown('db_type')"
                  type="select"
                  icon="database"
                  :isFloating="false"
                  :values="DB_TYPES"
                  valueKey="value"
                  labelKey="label"
                  :required="true"
                  :label="t('settings.credentials.databaseType')"
                />
                <!-- an ldap one's servers : one per input, tried in order (Add server) -->
                <BsInputList
                  v-if="isLdap"
                  class="af-credential-field"
                  v-model="edit.host"
                  v-show="fieldShown('servers')"
                  icon="server"
                  placeholder="dc1.corp.example"
                  :required="true"
                  :addLabel="t('settings.ldap.addServer')"
                  :help="t('settings.ldap.serversHelp')"
                  :label="t('settings.ldap.servers')"
                />
                <BsInput
                  v-else-if="!optionalHost"
                  class="af-credential-field"
                  v-model="edit.host"
                  v-show="fieldShown('host')"
                  icon="server"
                  :placeholder="isSmtp ? 'smtp.example.com' : ''"
                  :isFloating="false"
                  :required="isSmtp"
                  :help="
                    isSmtp
                      ? t('settings.mail.mailServerHelp')
                      : optionalHost
                        ? t('settings.credentials.optionalHostHelp')
                        : ''
                  "
                  :label="isSmtp ? t('settings.mail.mailServer') : t('settings.fields.host')"
                />
                <BsInput
                  v-if="!optionalHost"
                  class="af-credential-field"
                  v-model="edit.port"
                  v-show="fieldShown('port')"
                  type="number"
                  icon="arrows-alt-v"
                  :isFloating="false"
                  :help="
                    isSmtp
                      ? t('settings.mail.mailPortHelp')
                      : optionalHost
                        ? t('settings.credentials.optionalPortHelp')
                        : ''
                  "
                  :label="isSmtp ? t('settings.mail.mailPort') : t('settings.fields.port')"
                />
                <!-- an smtp or an ldap one : TLS -->
                <div v-if="isSmtp || isLdap" v-show="fieldShown('tls')" class="form-check form-switch mb-3">
                  <input
                    id="af-credential-tls"
                    v-model="edit.secure"
                    class="form-check-input"
                    type="checkbox"
                    role="switch"
                    @change="onTlsSwitch"
                  />
                  <label class="form-check-label" for="af-credential-tls">{{
                    isLdap ? t('settings.ldap.enableTls') : t('settings.mail.useTls')
                  }}</label>
                  <div class="form-text mt-1">
                    {{ isLdap ? t('settings.ldap.enableTlsDesc') : t('settings.mail.useTlsHelp') }}
                  </div>
                </div>
                <!-- an ldap one with TLS : whether its servers' certificates are checked, and against
                     which -->
                <template v-if="isLdap && edit.secure">
                  <div v-show="fieldShown('ldap_ignore_certs')" class="form-check form-switch mb-3">
                    <input
                      id="af-credential-ignore-certs"
                      v-model="edit.ignore_certs"
                      class="form-check-input"
                      type="checkbox"
                      role="switch"
                    />
                    <label class="form-check-label" for="af-credential-ignore-certs">{{
                      t('settings.ldap.ignoreCerts')
                    }}</label>
                    <div class="form-text mt-1">{{ t('settings.ldap.ignoreCertsDesc') }}</div>
                  </div>
                  <template v-if="ldapCerts">
                    <BsInput
                      class="af-credential-field"
                      v-model="edit.client_cert"
                      v-show="fieldShown('ldap_client_cert')"
                      type="textarea"
                      icon="certificate"
                      placeholder="-----BEGIN CERTIFICATE-----"
                      :isFloating="false"
                      :label="t('settings.fields.certificate')"
                    />
                    <BsInput
                      class="af-credential-field"
                      v-model="edit.ca_bundle"
                      v-show="fieldShown('ldap_ca_bundle')"
                      type="textarea"
                      icon="certificate"
                      placeholder="-----BEGIN CERTIFICATE-----"
                      :isFloating="false"
                      :label="t('settings.fields.caBundle')"
                    />
                  </template>
                </template>
                <BsInput
                  v-if="isDatabase"
                  class="af-credential-field"
                  v-model="edit.db_name"
                  v-show="fieldShown('db_name')"
                  icon="database"
                  :isFloating="false"
                  :label="t('settings.credentials.database')"
                />
              </template>
              <!-- a secret store's or a runner's : the one server it logs in to, and how its
                   certificate is checked -->
              <template v-if="hasServer">
                <BsInput
                  class="af-credential-field"
                  v-model="edit.url"
                  v-show="fieldShown('url')"
                  icon="globe"
                  :placeholder="CREDENTIAL_SERVER_EXAMPLE[type]"
                  :isFloating="false"
                  :required="needsServer(type)"
                  :help="labels.serverHelp"
                  :label="t('settings.credentials.server')"
                />
                <template v-if="serverTls">
                  <div v-show="fieldShown('skip_verify')" class="form-check form-switch mb-3">
                    <input
                      id="af-credential-skip-verify"
                      v-model="edit.ignore_certs"
                      class="form-check-input"
                      type="checkbox"
                      role="switch"
                    />
                    <label class="form-check-label" for="af-credential-skip-verify">{{
                      t('settings.runners.skipVerify')
                    }}</label>
                  </div>
                  <BsInput
                    v-if="!edit.ignore_certs"
                    class="af-credential-field"
                    v-model="edit.ca_bundle"
                    v-show="fieldShown('ca_bundle')"
                    type="textarea"
                    icon="certificate"
                    placeholder="-----BEGIN CERTIFICATE-----"
                    :isFloating="false"
                    :help="t('settings.secretStores.caBundleHelp')"
                    :label="t('settings.fields.caBundle')"
                  />
                </template>
              </template>
              <p v-if="fromStore" v-show="fieldShown('from_store')" class="form-text">
                {{ fromStoreNote }}
              </p>
              <!-- typed here, written to the store on Save -->
              <p v-else-if="writesToStore" class="form-text">
                {{
                  t('settings.credentials.loginWriteNew', {
                    store: edit.secret_store || '…',
                    ref: edit.secret_ref || '…',
                  })
                }}
              </p>
              <!-- an Entra ID one's tenant : the tenant id the app is in, first as in the Entra admin
                   center (tenant, client id, secret) ; the provider's settings, kept here wherever
                   its client id and secret are (read from a store too, as the dialog) -->
              <BsInput
                v-if="edit.credential_type === 'entraid'"
                class="af-credential-field"
                v-model="edit.tenant_id"
                v-show="fieldShown('tenant_id')"
                icon="building"
                :isFloating="false"
                :required="true"
                :label="t('settings.oauth2.tenantId')"
              />
              <!-- an Open ID one's issuer : the provider's address, first as the tenant -->
              <BsInput
                v-if="edit.credential_type === 'oidc'"
                class="af-credential-field"
                v-model="edit.issuer"
                v-show="fieldShown('issuer')"
                icon="globe"
                placeholder="https://id.example.com/realms/main"
                :isFloating="false"
                :required="true"
                :label="t('settings.oauth2.issuer')"
              />
              <!-- an Entra ID or Open ID one's redirect URL, as registered with its client -->
              <BsInput
                v-if="isSso"
                class="af-credential-field"
                v-model="edit.redirect_uri"
                v-show="fieldShown('redirect_uri')"
                icon="link"
                :placeholder="defaultRedirect"
                :isFloating="false"
                :help="t('settings.oauth2.redirectHelp')"
                :label="t('settings.oauth2.redirectUrl')"
              />
              <!-- the header a tracing one's token is sent in -->
              <BsInput
                v-if="type === 'tracing'"
                class="af-credential-field"
                v-model="edit.token_header"
                v-show="fieldShown('token_header')"
                icon="tag"
                placeholder="Authorization"
                :isFloating="false"
                :help="t('settings.credentials.tokenHeaderHelp')"
                :label="t('settings.credentials.tokenHeader')"
              />
              <!-- its user, on the credential even when its token is read from a store -->
              <BsInput
                v-if="type === 'tracing' && fromStore"
                class="af-credential-field"
                v-model="edit.user"
                v-show="fieldShown('user')"
                icon="user"
                :isFloating="false"
                :help="userHelp"
                :label="userLabel"
              />
              <!-- its user and how it signs in : typed here, not read from a store -->
              <template v-if="!fromStore">
                <!-- an smtp one : a relay without a login, or a user and its password ; written to
                     a store, only Login (a relay has nothing to write) -->
                <BsRadioChoice
                  v-if="type === 'smtp'"
                  v-show="smtpAuthOptions.some((opt) => fieldShown(`smtp_auth-${opt.value}`))"
                  v-model="edit.smtp_auth"
                  name="smtp-auth"
                  :title="t('settings.credentials.smtpSignIn')"
                  :options="smtpAuthOptions"
                  :shown="(opt) => fieldShown(`smtp_auth-${opt.value}`) && signInShown('smtp_auth', opt)"
                  :disabled="readOnly"
                />
                <!-- a git one : its user's token or password -->
                <BsRadioChoice
                  v-if="isGit"
                  v-show="gitAuthOptions.some((opt) => fieldShown(`git_auth-${opt.value}`))"
                  v-model="edit.git_auth"
                  name="git-auth"
                  :title="t('settings.credentials.gitSignIn')"
                  :options="gitAuthOptions"
                  :shown="(opt) => fieldShown(`git_auth-${opt.value}`)"
                  :disabled="readOnly"
                />
                <!-- an AWX, AAP or Ascender one : a token, or a user and its password -->
                <BsRadioChoice
                  v-if="isAwx"
                  v-show="awxAuthOptions.some((opt) => fieldShown(`awx_auth-${opt.value}`))"
                  v-model="edit.awx_auth"
                  name="awx-auth"
                  :title="t('settings.credentials.awxSignIn')"
                  :options="awxAuthOptions"
                  :shown="(opt) => fieldShown(`awx_auth-${opt.value}`)"
                  :disabled="readOnly"
                />
                <BsInput
                  v-if="hasUser"
                  class="af-credential-field"
                  v-model="edit.user"
                  v-show="fieldShown('user')"
                  icon="user"
                  :isFloating="false"
                  :help="userHelp"
                  :label="userLabel"
                />
              </template>
              <!-- an Entra ID one : its client secret, or a certificate (mail through Microsoft 365),
                   kept here even when its client id and secret are read from a store ; written to a
                   store, only Secret (a certificate has nothing to write) -->
              <BsRadioChoice
                v-if="isEntra"
                v-show="entraAuthOptions.some((opt) => fieldShown(`entra_auth-${opt.value}`))"
                v-model="edit.entra_auth"
                name="entra-auth"
                :title="t('settings.credentials.entraSignIn')"
                :options="entraAuthOptions"
                :shown="(opt) => fieldShown(`entra_auth-${opt.value}`) && signInShown('entra_auth', opt)"
                :disabled="readOnly"
              />
              <template v-if="hasClientKey">
                <BsInput
                  class="af-credential-field"
                  v-model="edit.client_cert"
                  v-show="fieldShown('client_cert')"
                  type="textarea"
                  icon="certificate"
                  placeholder="-----BEGIN CERTIFICATE-----"
                  :isFloating="false"
                  :required="clientKeyRequired"
                  :help="isEntra ? t('settings.credentials.entraCertHelp') : t('settings.secretStores.clientCertHelp')"
                  :label="isEntra ? t('settings.fields.certificate') : t('settings.secretStores.clientCert')"
                />
                <BsInput
                  class="af-credential-field"
                  v-model="edit.client_key"
                  v-show="fieldShown('client_key')"
                  type="textarea"
                  icon="key"
                  placeholder="-----BEGIN PRIVATE KEY-----"
                  :isFloating="false"
                  :required="clientKeyRequired"
                  :help="clientKeyHelp"
                  :label="t('settings.secretStores.clientKey')"
                />
              </template>
              <!-- its password, masked : left empty, the stored one is kept ; typed, replaced ; an
                   SSH one logging in with a private key has none ; its sign-in changed, needed -->
              <BsInput
                v-if="passwordShown"
                class="af-credential-field"
                v-model="newPassword"
                v-show="fieldShown('password')"
                type="password"
                icon="lock"
                placeholder="**********"
                :isFloating="false"
                :disabled="readOnly"
                :required="passwordRequired"
                :help="passwordHelp"
                :label="passwordLabel"
              />
              <!-- a user and password or an api one : a host and a port handed with it, once on -->
              <template v-if="optionalHost">
                <div v-show="fieldShown('with_host')" class="form-check form-switch mb-1">
                  <input
                    id="af-credential-with-host"
                    v-model="edit.with_host"
                    class="form-check-input"
                    type="checkbox"
                    role="switch"
                    :disabled="readOnly"
                  />
                  <label class="form-check-label" for="af-credential-with-host">{{
                    t('settings.credentials.addHostPort')
                  }}</label>
                </div>
                <div v-show="fieldShown('with_host')" class="form-text mb-3">
                  {{ t('settings.credentials.addHostPortHelp') }}
                </div>
                <template v-if="edit.with_host">
                  <BsInput
                    class="af-credential-field"
                    v-model="edit.host"
                    v-show="fieldShown('host')"
                    icon="server"
                    :isFloating="false"
                    :label="t('settings.fields.host')"
                  />
                  <BsInput
                    class="af-credential-field"
                    v-model="edit.port"
                    v-show="fieldShown('port')"
                    type="number"
                    icon="arrows-alt-v"
                    :isFloating="false"
                    :label="t('settings.fields.port')"
                  />
                </template>
              </template>
              <!-- an SSH one : what it logs in with, its password or a private key -->
              <BsRadioChoice
                v-if="isSsh"
                v-show="sshAuthOptions.some((opt) => fieldShown(`ssh_auth-${opt.value}`))"
                v-model="edit.ssh_auth"
                name="ssh-auth"
                :title="t('settings.credentials.sshSignIn')"
                :options="sshAuthOptions"
                :shown="(opt) => fieldShown(`ssh_auth-${opt.value}`) && signInShown('ssh_auth', opt)"
                :disabled="readOnly"
              >
                <div v-if="keyStored && edit.ssh_auth === 'password'" class="form-text">
                  {{ t('settings.credentials.sshKeyDropped') }}
                </div>
              </BsRadioChoice>
              <!-- an SSH one's private key and its passphrase : kept in the app (encrypted) ; left
                   empty, the stored ones stay -->
              <template v-if="sshKey">
                <BsInput
                  class="af-credential-field"
                  v-model="edit.client_key"
                  v-show="fieldShown('private_key')"
                  type="textarea"
                  icon="key"
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  :isFloating="false"
                  :disabled="readOnly"
                  :help="
                    keyStored ? t('settings.credentials.privateKeyKeep') : t('settings.credentials.privateKeyHelp')
                  "
                  :label="t('settings.credentials.privateKey')"
                />
                <BsInput
                  class="af-credential-field"
                  v-model="edit.key_passphrase"
                  v-show="fieldShown('key_passphrase')"
                  type="password"
                  icon="lock"
                  :placeholder="keepsPassphrase ? '**********' : ''"
                  :isFloating="false"
                  :disabled="readOnly"
                  :help="
                    keepsPassphrase
                      ? t('settings.credentials.keyPassphraseKeep')
                      : t('settings.credentials.keyPassphraseHelp')
                  "
                  :label="t('settings.credentials.keyPassphrase')"
                />
              </template>
            </template>
            <!-- Store : the app's database, or a secret store and the place in it -->
            <template v-if="tabShown('store')">
              <template v-if="searching && searchHead('store')">
                <hr v-if="!searchHead('store').first" class="mt-4 mb-0 af-search-line" />
                <h6
                  class="fw-bold text-body-secondary af-search-tab"
                  :class="{ 'af-search-first': searchHead('store').first }"
                >
                  <FaIcon :icon="searchHead('store').tab.icon" class="me-1" />{{ searchHead('store').tab.label }}
                </h6>
              </template>
              <div
                v-for="opt in [
                  {
                    value: 'local',
                    label: t('settings.credentials.secretLocal'),
                    hint: t('settings.credentials.secretLocalHint'),
                  },
                  {
                    value: 'store',
                    label: t('settings.credentials.secretFromStore'),
                    hint: t('settings.credentials.secretFromStoreHint'),
                  },
                ]"
                v-show="fieldShown(`source-${opt.value}`)"
                :key="opt.value"
                class="form-check af-short-check"
              >
                <input
                  :id="'af-source-' + opt.value"
                  v-model="edit.secret_source"
                  class="form-check-input"
                  type="radio"
                  name="af-credential-source"
                  :value="opt.value"
                  :disabled="opt.value === 'store' && storeSourceLocked"
                />
                <label class="form-check-label" :for="'af-source-' + opt.value">
                  <span class="af-short-label">{{ opt.label }}</span>
                  <span class="text-body-secondary small">{{ opt.hint }}</span>
                </label>
              </div>
              <!-- in a secret store : point to what is there, or write a new secret on Save -->
              <div v-if="edit.secret_source === 'store' && !noStore" class="ms-4 mt-2">
                <div v-for="opt in secretActionOptions" :key="opt.value" class="form-check af-short-check">
                  <input
                    :id="'af-action-' + opt.value"
                    v-model="edit.secret_action"
                    class="form-check-input"
                    type="radio"
                    name="af-credential-action"
                    :value="opt.value"
                    :disabled="opt.value === 'write' && secretRefLocked"
                  />
                  <label class="form-check-label" :for="'af-action-' + opt.value">
                    <span class="af-short-label">{{ opt.label }}</span>
                    <span class="text-body-secondary small">{{ opt.hint }}</span>
                  </label>
                </div>
              </div>
              <template v-if="fromStore || writesToStore">
                <BsInput
                  class="af-credential-field mt-3"
                  v-model="edit.secret_store"
                  v-show="fieldShown('secret_store')"
                  type="select"
                  icon="vault"
                  :disabled="secretRefLocked"
                  :isFloating="false"
                  :values="storeChoices"
                  valueKey="name"
                  labelKey="name"
                  :help="t('settings.credentials.secretStoreHelp')"
                  :label="t('settings.credentials.secretStore')"
                />
                <!-- what to read in the store : only once a store is chosen -->
                <BsInput
                  v-if="edit.secret_store"
                  class="af-credential-field"
                  v-model="edit.secret_ref"
                  v-show="fieldShown('secret_ref')"
                  icon="shield-alt"
                  :readonly="secretRefLocked"
                  :placeholder="secretRefText(t, chosenStoreType, 'placeholder')"
                  :isFloating="false"
                  :help="secretRefText(t, chosenStoreType, 'help')"
                  :label="t('settings.credentials.secretRef')"
                />
                <!-- written to the store : a secret already there replaced only when ticked -->
                <div v-if="writesToStore && edit.secret_store" class="form-check mb-3">
                  <input
                    id="af-credential-overwrite"
                    v-model="edit.secret_overwrite"
                    class="form-check-input"
                    type="checkbox"
                  />
                  <label class="form-check-label" for="af-credential-overwrite">{{
                    t('settings.credentials.secretOverwrite')
                  }}</label>
                  <div class="form-text">{{ t('settings.credentials.secretOverwriteHelp') }}</div>
                </div>
              </template>
            </template>
          </fieldset>
        </div>
        <!-- Used by : what names the credential ; a row opens it. Under it, the forms that build a
             credential's name when they run and may use this one -->
        <div v-if="credential && tabShown('used-by')">
          <template v-if="searching && searchHead('used-by')">
            <hr v-if="!searchHead('used-by').first" class="mt-4 mb-0 af-search-line" />
            <h6
              class="fw-bold text-body-secondary af-search-tab"
              :class="{ 'af-search-first': searchHead('used-by').first }"
            >
              <FaIcon :icon="searchHead('used-by').tab.icon" class="me-1" />{{ searchHead('used-by').tab.label }}
            </h6>
          </template>
          <AppLinkedTable
            :search="search"
            :exportName="`${credential.name}-used-by`"
            :columns="usedByColumns"
            :rows="usedBy"
            rowKey="to"
            :to="(u) => u.to"
            :empty="t('settings.linked.noUse')"
          />
        </div>
        <div v-if="searching && !shownTabs.length" class="text-body-secondary fst-italic">
          {{ t('settings.settingsPage.searchNone') }}
        </div>
      </template>
      <template v-if="credential" #actions>
        <BsButton
          v-if="credential.is_database"
          icon="plug"
          cssClass="text-nowrap"
          :disabled="testing"
          @click="testConnection()"
          >{{ t('settings.common.testConnection') }}</BsButton
        >
        <template v-if="!readOnly">
          <BsButton icon="trash" @click="confirmDelete = true">{{ t('common.delete') }}</BsButton>
          <BsButton icon="save" :disabled="!dirty" @click="save()">{{ t('settings.common.save') }}</BsButton>
        </template>
      </template>
    </AppSettings>
    <!-- the record not read yet : the page as the start-up screen draws it from its address (its
         buttons, tabs, table or fields and pager as it was left), so nothing moves meanwhile -->
    <AppPageSkeleton v-else :tabs="tabs" :activeTab="activeTab" />
  </AppSettingsPage>
</template>
<style scoped>
/* the wide fields' width of the settings pages, as a runner's and a secret store's */
.af-credential-field :deep(.input-group) {
  max-width: 40rem;
}
/* the tab ends a little above the card's edge, as every record's page (24px in all) */
.af-credential-tab {
  padding-bottom: 0.5rem;
}
/* the fields sit in a fieldset (read only for the config seed's credentials) : the card cannot
   reach its last field's margin to zero it, so it is zeroed here */
.af-credential-tab fieldset > :last-child,
.af-credential-tab fieldset > :last-child :deep(.mb-3:last-child) {
  margin-bottom: 0 !important;
}
/* the radio buttons : their labels one width, so the grey hints line up, as in the dialog */
.af-short-check {
  margin-bottom: 0.6rem;
}
.af-short-label {
  display: inline-block;
  min-width: 12rem;
}
</style>
<route lang="yaml">
meta:
  layout: settings
</route>
