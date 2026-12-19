// A Slack channel delivered by a Slack app : the wizard asks its Delivery first, then for a Slack
// app its bot and app-level tokens (api credentials) and its channel's ID instead of a webhook
// address ; its page shows the same as tabs, with its Socket Mode connection read only ; the list
// names its channel ; every language says it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import getSettings, {
  SLACK_DELIVERIES,
  isSlackApp,
  tokenKind,
  slackDeliveryOptionList,
  slackConnectionPill,
  channelAddress,
} from '@/config/settings';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];
const t = (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key);
const settings = getSettings(t).notificationChannels;
const field = (key) => settings.fields.find((f) => f.key === key);
const stepsOf = (item) => settings.steps.filter((s) => !s.when || s.when(item)).map((s) => s.label);

const app = { type: 'slack', delivery: 'app' };
const hook = { type: 'slack', delivery: 'webhook' };

describe('a Slack channel : an incoming webhook or a Slack app', () => {
  it('the deliveries, webhook first ; a Slack app is a Slack channel with delivery app', () => {
    expect(SLACK_DELIVERIES).toEqual(['webhook', 'app']);
    expect(isSlackApp(app)).toBe(true);
    expect(isSlackApp(hook)).toBe(false);
    expect(isSlackApp({ type: 'slack' })).toBe(false);
    expect(isSlackApp({ type: 'teams', delivery: 'app' })).toBe(false);
    expect(slackDeliveryOptionList(t)).toEqual([
      {
        value: 'webhook',
        label: 'settings.notificationChannels.delivery_webhook',
        hint: 'settings.notificationChannels.deliveryHint_webhook',
      },
      {
        value: 'app',
        label: 'settings.notificationChannels.delivery_app',
        hint: 'settings.notificationChannels.deliveryHint_app',
      },
    ]);
  });

  it('the wizard : Delivery, then a webhook address, or Credentials and the Slack app', () => {
    expect(stepsOf(hook)).toEqual([
      'settings.notificationChannels.stepChannel',
      'settings.notificationChannels.stepType',
      'settings.notificationChannels.stepDelivery',
      'settings.notificationChannels.stepWebhook',
    ]);
    expect(stepsOf(app)).toEqual([
      'settings.notificationChannels.stepChannel',
      'settings.notificationChannels.stepType',
      'settings.notificationChannels.stepDelivery',
      'settings.common.tabCredentials',
      'settings.notificationChannels.stepSlackApp',
    ]);
    // Teams and Telegram as they were
    expect(stepsOf({ type: 'teams' })).not.toContain('settings.notificationChannels.stepDelivery');
    expect(stepsOf({ type: 'telegram' })).toContain('settings.notificationChannels.stepBot');
  });

  it('Delivery : radios, a webhook by default, for Slack only', () => {
    const delivery = field('delivery');
    expect(delivery.type).toBe('radio');
    expect(delivery.options.map((o) => o.value)).toEqual(SLACK_DELIVERIES);
    expect(delivery.initial({})).toBe('webhook');
    expect(delivery.initial({ delivery: 'app' })).toBe('app');
    expect(delivery.initial({ delivery: 'bogus' })).toBe('webhook');
    expect(delivery.showWhen(hook)).toBe(true);
    expect(delivery.showWhen({ type: 'teams' })).toBe(false);
  });

  it('the webhook address for a webhook only', () => {
    expect(field('webhook_url').showWhen(hook)).toBe(true);
    expect(field('webhook_url').showWhen({ type: 'teams' })).toBe(true);
    expect(field('webhook_url').showWhen(app)).toBe(false);
  });

  it('a Slack app : its bot token and app-level token, api credentials, both needed', () => {
    const bot = field('token_credential');
    expect(bot.showWhen(app)).toBe(true);
    expect(bot.showWhen(hook)).toBe(false);
    expect(bot.requiredWhen(app)).toBe(true);
    expect(bot.requiredWhen({ type: 'webhook' })).toBe(false);
    expect(bot.dialogLabel(app)).toBe('settings.notificationChannels.tokenCredential_slack');
    expect(bot.help(app)).toBe('settings.notificationChannels.tokenCredentialHelp_slack');
    expect(bot.help({ type: 'telegram' })).toBe('settings.notificationChannels.tokenCredentialHelp_telegram');
    expect(bot.help({ type: 'webhook' })).toBe('settings.notificationChannels.tokenCredentialHelp_webhook');
    expect([app, { type: 'telegram' }, { type: 'webhook' }].map(tokenKind)).toEqual(['slack', 'telegram', 'webhook']);
    const appToken = field('app_token_credential');
    expect(appToken.showWhen(app)).toBe(true);
    expect(appToken.showWhen(hook)).toBe(false);
    expect(appToken.requiredWhen(app)).toBe(true);
    expect(appToken.createDefaults).toEqual({ credential_type: 'api' });
    expect(appToken.choicesWhen({ name: 'x', credential_type: 'api' })).toBe(true);
    expect(appToken.choicesWhen({ name: 'x', credential_type: 'smtp' })).toBe(false);
  });

  it("a Slack app : its channel's ID, its own label, help and placeholder", () => {
    const chat = field('chat_id');
    expect(chat.showWhen(app)).toBe(true);
    expect(chat.showWhen(hook)).toBe(false);
    expect(chat.showWhen({ type: 'telegram' })).toBe(true);
    expect(chat.dialogLabel(app)).toBe('settings.notificationChannels.chatId_slack');
    expect(chat.help(app)).toBe('settings.notificationChannels.chatIdHelp_slack');
    expect(chat.placeholder(app)).toBe('C0123456789');
    expect(chat.dialogLabel({ type: 'telegram' })).toBe('settings.notificationChannels.chatId');
    expect(chat.placeholder({ type: 'telegram' })).toBe('-1001234567890');
  });

  it('the list : a Slack app names its channel, a webhook says so', () => {
    expect(channelAddress(t, { ...app, chat_id: 'C1' })).toBe(
      'settings.notificationChannels.addressSlackApp {"chat":"C1"}',
    );
    expect(channelAddress(t, hook)).toBe('settings.notificationChannels.addressWebhook');
  });

  it('its connection as a pill : connected, connecting, not connected with why, off ; a dash unknown', () => {
    expect(slackConnectionPill(t, { state: 'connected' })).toContain('connection_connected');
    expect(slackConnectionPill(t, { state: 'connected' })).toContain('af-pill');
    expect(slackConnectionPill(t, { state: 'connecting' })).toContain('connection_connecting');
    expect(slackConnectionPill(t, { state: 'off' })).toContain('connection_off');
    const error = slackConnectionPill(t, { state: 'error', message: 'invalid_auth' });
    expect(error).toContain('connection_closed');
    expect(error).toContain('invalid_auth');
    expect(slackConnectionPill(t, { state: 'error', message: '<b>' })).not.toContain('<b>');
    expect(slackConnectionPill(t, null)).toBe('-');
    expect(slackConnectionPill(t, { state: 'weird' })).toBe('-');
  });
});

describe("the channel's page", () => {
  const page = read('src/pages/admin/notification-channel.vue');

  it('Delivery, Credentials and Slack app tabs for a Slack app ; Delivery and Webhook else', () => {
    expect(page).toMatch(/key: 'delivery', label: 'stepDelivery'/);
    expect(page).toMatch(/key: 'connection', label: 'stepSlackApp'/);
    expect(page).toMatch(/webhook: \['delivery', 'webhook_url'\]/);
    expect(page).toMatch(/app: \['delivery', 'token_credential', 'app_token_credential', 'chat_id'\]/);
  });

  it('the radios, both token selects, the channel ID with its icon, the connection read only', () => {
    expect(page).toMatch(/name="af-delivery"/);
    expect(page).toMatch(/v-model="edit\.app_token_credential"/);
    expect(page).toMatch(/tokenCredentialHelp_slack/);
    expect(page).toMatch(/icon="hashtag"\s+placeholder="C0123456789"/);
    expect(page).toMatch(/v-html="connectionPill"/);
    // the webhook's address for a webhook only
    expect(page).toMatch(/\(type === 'slack' \|\| type === 'teams'\) && !slackApp && tabShown\('connection'\)/);
  });
});

describe('every language', () => {
  const KEYS = [
    'stepDelivery',
    'delivery',
    'delivery_webhook',
    'deliveryHint_webhook',
    'delivery_app',
    'deliveryHint_app',
    'stepSlackApp',
    'chatId_slack',
    'chatIdHelp_slack',
    'tokenCredential_slack',
    'tokenCredentialHelp_slack',
    'appTokenCredential',
    'appTokenCredentialHelp',
    'connection',
    'connection_connected',
    'connection_connecting',
    'connection_error',
    'connection_closed',
    'connection_off',
    'addressSlackApp',
  ];

  it.each(LANGS)('%s says every one, the placeholders kept, the ellipsis one character', async (lang) => {
    const nc = (await import(`../src/locales/${lang}.js`)).default.settings.notificationChannels;
    for (const key of KEYS) expect(nc[key], `${lang} ${key}`).toBeTruthy();
    expect(nc.connection_error).toContain('{message}');
    expect(nc.addressSlackApp).toContain('{chat}');
    expect(nc.connection_connecting).toMatch(/…$/);
    expect(nc.connection_connecting).not.toContain('...');
  });
});
